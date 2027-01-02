/*
 * wpa2_hs_watch.c — Alpine-ready C11 client for Readwire's HTTP API.
 *
 * Polls $NETHAT_API/api/packets, logs every unique upcoming 802.11 Beacon,
 * correlates WPA2 4-way handshake Message 1 (ANonce) + Message 2 (SNonce,
 * EAPOL-Key frame, MIC) belonging to any captured Beacon, and returns a
 * populated `wpa2_handshake_vars_t` structure.
 *
 * Build on Alpine Linux:
 *   apk add --no-cache build-base
 *   gcc -std=c11 -Wall -Wextra -Wpedantic -O2 wpa2_hs_watch.c -o wpa2_hs_watch
 *
 * Run inside Alpine Terminal:
 *   ./wpa2_hs_watch [passphrase]
 */

#define _POSIX_C_SOURCE 200809L

#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <netdb.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#define WPA2_EAPOL_MIC_LEN 16
#define MAX_BEACONS        256
#define MAX_SESSIONS       256
#define MAX_EAPOL_LEN      512
#define MAX_FRAME_LEN      4096

/* ---------------- Pure C11 SHA-1 / HMAC-SHA1 / PBKDF2 / PRF-512 ---------------- */

static uint32_t rol32(uint32_t v, int n) {
    return (v << n) | (v >> (32 - n));
}

typedef struct {
    uint32_t state[5];
    uint64_t count;
    uint8_t  buf[64];
} sha1_ctx_t;

static void sha1_transform(uint32_t state[5], const uint8_t block[64]) {
    uint32_t w[80];
    for (int i = 0; i < 16; i++) {
        w[i] = ((uint32_t)block[i * 4] << 24) |
               ((uint32_t)block[i * 4 + 1] << 16) |
               ((uint32_t)block[i * 4 + 2] << 8) |
               ((uint32_t)block[i * 4 + 3]);
    }
    for (int i = 16; i < 80; i++) {
        w[i] = rol32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }
    uint32_t a = state[0], b = state[1], c = state[2], d = state[3], e = state[4];
    for (int i = 0; i < 80; i++) {
        uint32_t f, k;
        if (i < 20)      { f = (b & c) | ((~b) & d);           k = 0x5A827999u; }
        else if (i < 40) { f = b ^ c ^ d;                      k = 0x6ED9EBA1u; }
        else if (i < 60) { f = (b & c) | (b & d) | (c & d);    k = 0x8F1BBCDCu; }
        else             { f = b ^ c ^ d;                      k = 0xCA62C1D6u; }
        uint32_t tmp = rol32(a, 5) + f + e + k + w[i];
        e = d; d = c; c = rol32(b, 30); b = a; a = tmp;
    }
    state[0] += a; state[1] += b; state[2] += c; state[3] += d; state[4] += e;
}

static void sha1_init(sha1_ctx_t *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xC3D2E1F0u;
    ctx->count = 0;
}

static void sha1_update(sha1_ctx_t *ctx, const uint8_t *data, size_t len) {
    size_t idx = (size_t)(ctx->count & 63u);
    ctx->count += len;
    size_t i = 0;
    if (idx > 0 && idx + len >= 64) {
        memcpy(ctx->buf + idx, data, 64 - idx);
        sha1_transform(ctx->state, ctx->buf);
        i = 64 - idx;
        idx = 0;
    }
    while (i + 64 <= len) {
        sha1_transform(ctx->state, data + i);
        i += 64;
    }
    if (i < len) {
        memcpy(ctx->buf + idx, data + i, len - i);
    }
}

static void sha1_final(sha1_ctx_t *ctx, uint8_t digest[20]) {
    uint64_t total_bits = ctx->count * 8u;
    uint8_t pad = 0x80;
    sha1_update(ctx, &pad, 1);
    uint8_t zero = 0;
    while ((ctx->count & 63u) != 56u) {
        sha1_update(ctx, &zero, 1);
    }
    uint8_t len_be[8];
    for (int i = 0; i < 8; i++) {
        len_be[i] = (uint8_t)((total_bits >> ((7 - i) * 8)) & 0xFFu);
    }
    sha1_update(ctx, len_be, 8);
    for (int i = 0; i < 5; i++) {
        digest[i * 4]     = (uint8_t)((ctx->state[i] >> 24) & 0xFFu);
        digest[i * 4 + 1] = (uint8_t)((ctx->state[i] >> 16) & 0xFFu);
        digest[i * 4 + 2] = (uint8_t)((ctx->state[i] >> 8) & 0xFFu);
        digest[i * 4 + 3] = (uint8_t)(ctx->state[i] & 0xFFu);
    }
}

static void hmac_sha1(const uint8_t *key, size_t key_len,
                      const uint8_t *msg, size_t msg_len,
                      uint8_t out[20]) {
    uint8_t k_pad[64];
    memset(k_pad, 0, sizeof(k_pad));
    if (key_len > 64) {
        sha1_ctx_t c;
        sha1_init(&c);
        sha1_update(&c, key, key_len);
        sha1_final(&c, k_pad);
    } else if (key_len > 0) {
        memcpy(k_pad, key, key_len);
    }

    uint8_t ipad[64], opad[64];
    for (int i = 0; i < 64; i++) {
        ipad[i] = k_pad[i] ^ 0x36u;
        opad[i] = k_pad[i] ^ 0x5Cu;
    }

    uint8_t inner[20];
    sha1_ctx_t ctx;
    sha1_init(&ctx);
    sha1_update(&ctx, ipad, 64);
    sha1_update(&ctx, msg, msg_len);
    sha1_final(&ctx, inner);

    sha1_init(&ctx);
    sha1_update(&ctx, opad, 64);
    sha1_update(&ctx, inner, 20);
    sha1_final(&ctx, out);
}

static void pbkdf2_sha1_pmk(const char *pass, size_t pass_len,
                            const uint8_t *ssid, size_t ssid_len,
                            uint8_t pmk[32]) {
    uint8_t salt[36];
    if (ssid_len > 32) ssid_len = 32;
    memcpy(salt, ssid, ssid_len);

    for (uint32_t block = 1; block <= 2; block++) {
        salt[ssid_len]     = 0;
        salt[ssid_len + 1] = 0;
        salt[ssid_len + 2] = 0;
        salt[ssid_len + 3] = (uint8_t)block;

        uint8_t u[20], t[20];
        hmac_sha1((const uint8_t *)pass, pass_len, salt, ssid_len + 4, u);
        memcpy(t, u, 20);
        for (int iter = 1; iter < 4096; iter++) {
            hmac_sha1((const uint8_t *)pass, pass_len, u, 20, u);
            for (int j = 0; j < 20; j++) t[j] ^= u[j];
        }
        if (block == 1) memcpy(pmk, t, 20);
        else memcpy(pmk + 20, t, 12);
    }
}

/* IEEE 802.11i PRF-512 to derive PTK (first 16 bytes = KCK). */
static void wpa2_prf_kck(const uint8_t pmk[32],
                         const uint8_t aa[6], const uint8_t spa[6],
                         const uint8_t anonce[32], const uint8_t snonce[32],
                         uint8_t kck[16]) {
    static const char label[] = "Pairwise key expansion";
    uint8_t data[23 + 76 + 1];
    memcpy(data, label, sizeof(label)); /* includes NUL terminator (23 bytes) */

    uint8_t *p = data + sizeof(label);
    if (memcmp(aa, spa, 6) < 0) {
        memcpy(p, aa, 6); memcpy(p + 6, spa, 6);
    } else {
        memcpy(p, spa, 6); memcpy(p + 6, aa, 6);
    }
    p += 12;

    if (memcmp(anonce, snonce, 32) < 0) {
        memcpy(p, anonce, 32); memcpy(p + 32, snonce, 32);
    } else {
        memcpy(p, snonce, 32); memcpy(p + 32, anonce, 32);
    }
    p += 64;

    *p = 0; /* counter = 0 yields first 20 bytes (covers 16-byte KCK) */
    uint8_t digest[20];
    hmac_sha1(pmk, 32, data, sizeof(data), digest);
    memcpy(kck, digest, 16);
}

bool wpa2_verify_mic(const char    *passphrase,     size_t passphrase_len,
                     const uint8_t *ssid,           size_t ssid_len,
                     const uint8_t  aa[6],
                     const uint8_t  spa[6],
                     const uint8_t  anonce[32],
                     const uint8_t  snonce[32],
                     const uint8_t *eapol_msg2,     size_t eapol_msg2_len,
                     const uint8_t  expected_mic[WPA2_EAPOL_MIC_LEN]) {
    if (!passphrase || !ssid || ssid_len == 0 || !eapol_msg2 || eapol_msg2_len < 99 || !expected_mic) {
        return false;
    }

    uint8_t pmk[32];
    pbkdf2_sha1_pmk(passphrase, passphrase_len, ssid, ssid_len, pmk);

    uint8_t kck[16];
    wpa2_prf_kck(pmk, aa, spa, anonce, snonce, kck);

    /* Ensure MIC bytes [81..96] are zeroed on a local copy before HMAC-SHA1-128. */
    uint8_t frame[MAX_EAPOL_LEN];
    if (eapol_msg2_len > sizeof(frame)) return false;
    memcpy(frame, eapol_msg2, eapol_msg2_len);
    memset(frame + 81, 0, WPA2_EAPOL_MIC_LEN);

    uint8_t full_mic[20];
    hmac_sha1(kck, sizeof(kck), frame, eapol_msg2_len, full_mic);

    uint8_t diff = 0;
    for (size_t i = 0; i < WPA2_EAPOL_MIC_LEN; i++) {
        diff |= (uint8_t)(full_mic[i] ^ expected_mic[i]);
    }
    return diff == 0;
}

/* Exact target variable structure requested by caller. */
typedef struct {
    const char    *passphrase;
    size_t         passphrase_len;
    const uint8_t *ssid;
    size_t         ssid_len;
    uint8_t        aa[6];
    uint8_t        spa[6];
    uint8_t        anonce[32];
    uint8_t        snonce[32];
    const uint8_t *eapol_msg2;
    size_t         eapol_msg2_len;
    uint8_t        expected_mic[WPA2_EAPOL_MIC_LEN];
} wpa2_handshake_vars_t;

/* Backing storage so `vars.ssid` and `vars.eapol_msg2` remain valid after return. */
typedef struct {
    int                   found;
    wpa2_handshake_vars_t vars;
    uint8_t               ssid_buf[33];
    uint8_t               eapol_msg2_buf[MAX_EAPOL_LEN];
} wpa2_handshake_result_t;

typedef struct {
    uint8_t bssid[6];
    uint8_t ssid[33];
    size_t  ssid_len;
    uint8_t channel;
} beacon_entry_t;

typedef struct {
    uint8_t aa[6];
    uint8_t spa[6];
    uint8_t anonce[32];
    uint8_t snonce[32];
    uint8_t eapol_msg2[MAX_EAPOL_LEN];
    size_t  eapol_msg2_len;
    uint8_t expected_mic[WPA2_EAPOL_MIC_LEN];
    int     has_m1;
    int     has_m2;
} hs_session_t;

static void print_mac(const uint8_t m[6]) {
    printf("%02x:%02x:%02x:%02x:%02x:%02x", m[0], m[1], m[2], m[3], m[4], m[5]);
}

static void print_hex(const uint8_t *buf, size_t len) {
    for (size_t i = 0; i < len; i++) printf("%02x", buf[i]);
}

static uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

static uint16_t read_be16(const uint8_t *p) {
    return ((uint16_t)p[0] << 8) | (uint16_t)p[1];
}

static int hex_nibble(char ch) {
    if (ch >= '0' && ch <= '9') return ch - '0';
    if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
    if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
    return -1;
}

static size_t decode_hex(const char *hex, uint8_t *out, size_t max_out) {
    size_t n = 0;
    for (size_t i = 0; hex[i] && hex[i + 1] && n < max_out; i += 2) {
        int hi = hex_nibble(hex[i]);
        int lo = hex_nibble(hex[i + 1]);
        if (hi < 0 || lo < 0) break;
        out[n++] = (uint8_t)((hi << 4) | lo);
    }
    return n;
}

static int is_zero(const uint8_t *p, size_t n) {
    for (size_t i = 0; i < n; i++) {
        if (p[i] != 0) return 0;
    }
    return 1;
}

/* Minimal HTTP/1.0 GET client (no external libraries required). */
static int http_get(const char *host, const char *port, const char *path, char **out_body) {
    *out_body = NULL;
    struct addrinfo hints, *res = NULL;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    if (getaddrinfo(host, port, &hints, &res) != 0 || res == NULL) return -1;

    int fd = -1;
    for (struct addrinfo *rp = res; rp != NULL; rp = rp->ai_next) {
        fd = socket(rp->ai_family, rp->ai_socktype, rp->ai_protocol);
        if (fd < 0) continue;
        if (connect(fd, rp->ai_addr, rp->ai_addrlen) == 0) break;
        close(fd);
        fd = -1;
    }
    freeaddrinfo(res);
    if (fd < 0) return -1;

    char req[512];
    int rlen = snprintf(req, sizeof(req),
                        "GET %s HTTP/1.0\r\nHost: %s:%s\r\nConnection: close\r\n\r\n",
                        path, host, port);
    if (rlen <= 0 || send(fd, req, (size_t)rlen, 0) < 0) {
        close(fd);
        return -1;
    }

    size_t cap = 65536, len = 0;
    char *buf = malloc(cap);
    if (!buf) { close(fd); return -1; }
    for (;;) {
        if (len + 4096 >= cap) {
            if (cap >= 8 * 1024 * 1024) break;
            cap *= 2;
            char *nb = realloc(buf, cap);
            if (!nb) { free(buf); close(fd); return -1; }
            buf = nb;
        }
        ssize_t n = recv(fd, buf + len, cap - len - 1, 0);
        if (n <= 0) break;
        len += (size_t)n;
    }
    close(fd);
    buf[len] = '\0';

    char *hdr_end = strstr(buf, "\r\n\r\n");
    if (!hdr_end) { free(buf); return -1; }
    char *body = strdup(hdr_end + 4);
    free(buf);
    *out_body = body;
    return body ? 0 : -1;
}

static void parse_api_url(const char *url, char *host, size_t host_sz, char *port, size_t port_sz) {
    snprintf(host, host_sz, "127.0.0.1");
    snprintf(port, port_sz, "8080");
    if (!url || !*url) return;
    const char *p = strstr(url, "://");
    p = p ? (p + 3) : url;
    const char *colon = strchr(p, ':');
    const char *slash = strchr(p, '/');
    if (colon && (!slash || colon < slash)) {
        size_t hlen = (size_t)(colon - p);
        if (hlen > 0 && hlen < host_sz) { memcpy(host, p, hlen); host[hlen] = '\0'; }
        size_t plen = slash ? (size_t)(slash - (colon + 1)) : strlen(colon + 1);
        if (plen > 0 && plen < port_sz) { memcpy(port, colon + 1, plen); port[plen] = '\0'; }
    } else {
        size_t hlen = slash ? (size_t)(slash - p) : strlen(p);
        if (hlen > 0 && hlen < host_sz) { memcpy(host, p, hlen); host[hlen] = '\0'; }
    }
}

/* ---------------- 802.11 Beacon & EAPOL-Key Parsing ---------------- */

static int try_record_beacon(const uint8_t *raw, size_t len,
                             beacon_entry_t *beacons, size_t *beacon_count) {
    if (len < 4) return 0;
    uint16_t rt_len = read_le16(raw + 2);
    if (rt_len < 4 || (size_t)rt_len + 36 > len) return 0;

    uint16_t fc = read_le16(raw + rt_len);
    if ((fc & 0x00FC) != 0x0080) return 0; /* Management Beacon */

    const uint8_t *bssid = raw + rt_len + 16;
    uint8_t ssid[33] = {0};
    size_t ssid_len = 0;
    uint8_t channel = 0;

    size_t pos = (size_t)rt_len + 36;
    while (pos + 2 <= len) {
        uint8_t tag = raw[pos];
        uint8_t elen = raw[pos + 1];
        pos += 2;
        if (pos + elen > len) break;
        if (tag == 0 && elen <= 32) {
            memcpy(ssid, raw + pos, elen);
            ssid_len = elen;
        } else if (tag == 3 && elen >= 1) {
            channel = raw[pos];
        }
        pos += elen;
    }
    if (ssid_len == 0) return 0;

    for (size_t i = 0; i < *beacon_count; i++) {
        if (memcmp(beacons[i].bssid, bssid, 6) == 0 &&
            beacons[i].ssid_len == ssid_len &&
            memcmp(beacons[i].ssid, ssid, ssid_len) == 0) {
            return 0; /* Already logged */
        }
    }
    if (*beacon_count < MAX_BEACONS) {
        beacon_entry_t *b = &beacons[(*beacon_count)++];
        memcpy(b->bssid, bssid, 6);
        memcpy(b->ssid, ssid, ssid_len);
        b->ssid[ssid_len] = '\0';
        b->ssid_len = ssid_len;
        b->channel = channel;

        printf("[BEACON #%zu] BSSID=", *beacon_count);
        print_mac(b->bssid);
        printf(" ch=%u SSID=\"%.*s\"\n", (unsigned)b->channel, (int)b->ssid_len, (const char *)b->ssid);
        fflush(stdout);
    }
    return 1;
}

static const beacon_entry_t *find_beacon_by_bssid(const beacon_entry_t *beacons,
                                                  size_t beacon_count,
                                                  const uint8_t bssid[6]) {
    for (size_t i = 0; i < beacon_count; i++) {
        if (memcmp(beacons[i].bssid, bssid, 6) == 0) return &beacons[i];
    }
    return NULL;
}

static hs_session_t *get_or_create_session(hs_session_t *sessions, size_t *count,
                                           const uint8_t aa[6], const uint8_t spa[6]) {
    for (size_t i = 0; i < *count; i++) {
        if (memcmp(sessions[i].aa, aa, 6) == 0 && memcmp(sessions[i].spa, spa, 6) == 0) {
            return &sessions[i];
        }
    }
    if (*count >= MAX_SESSIONS) return NULL;
    hs_session_t *s = &sessions[(*count)++];
    memset(s, 0, sizeof(*s));
    memcpy(s->aa, aa, 6);
    memcpy(s->spa, spa, 6);
    return s;
}

static int try_process_eapol(const uint8_t *raw, size_t len,
                             const beacon_entry_t *beacons, size_t beacon_count,
                             hs_session_t *sessions, size_t *session_count,
                             wpa2_handshake_result_t *out_res) {
    const uint8_t *eapol = NULL;
    size_t eapol_len = 0;
    uint8_t aa[6], spa[6];

    /* Case 1: Plain Ethernet II EAPOL (0x888e) */
    if (len >= 14 && read_be16(raw + 12) == 0x888E) {
        eapol = raw + 14;
        eapol_len = len - 14;
        memcpy(aa, raw + 6, 6);
        memcpy(spa, raw + 0, 6);
    } else if (len >= 4) {
        /* Case 2: Radiotap + 802.11 Data/QoS-Data + LLC/SNAP (0x888e) */
        uint16_t rt_len = read_le16(raw + 2);
        if (rt_len < 4 || (size_t)rt_len + 24 > len) return 0;
        uint16_t fc = read_le16(raw + rt_len);
        uint8_t ftype = (uint8_t)((fc >> 2) & 0x03);
        uint8_t subtype = (uint8_t)((fc >> 4) & 0x0F);
        if (ftype != 2) return 0;

        int to_ds = (fc & 0x0100) != 0;
        int from_ds = (fc & 0x0200) != 0;
        size_t hdr_len = 24 + (to_ds && from_ds ? 6 : 0) + ((subtype & 0x08) ? 2 : 0);
        if ((size_t)rt_len + hdr_len + 8 > len) return 0;

        const uint8_t *addr1 = raw + rt_len + 4;
        const uint8_t *addr2 = raw + rt_len + 10;
        const uint8_t *addr3 = raw + rt_len + 16;
        if (from_ds && !to_ds) {
            memcpy(aa, addr2, 6); memcpy(spa, addr1, 6);
        } else if (to_ds && !from_ds) {
            memcpy(aa, addr1, 6); memcpy(spa, addr2, 6);
        } else {
            memcpy(aa, addr3, 6); memcpy(spa, addr2, 6);
        }

        const uint8_t *llc = raw + rt_len + hdr_len;
        static const uint8_t snap_hdr[6] = {0xAA, 0xAA, 0x03, 0x00, 0x00, 0x00};
        if (memcmp(llc, snap_hdr, 6) != 0 || read_be16(llc + 6) != 0x888E) return 0;
        eapol = llc + 8;
        eapol_len = len - (size_t)rt_len - hdr_len - 8;
    } else {
        return 0;
    }

    if (eapol_len < 99 || eapol[1] != 3) return 0; /* EAPOL-Key only */
    uint16_t body_len = read_be16(eapol + 2);
    size_t full_eapol_len = 4u + (size_t)body_len;
    if (full_eapol_len > eapol_len || full_eapol_len < 99 || full_eapol_len > MAX_EAPOL_LEN) {
        return 0;
    }

    uint16_t key_info = read_be16(eapol + 5);
    int has_pw  = (key_info & 0x0008) != 0;
    int has_ack = (key_info & 0x0080) != 0;
    int has_mic = (key_info & 0x0100) != 0;
    int has_sec = (key_info & 0x0200) != 0;

    hs_session_t *s = get_or_create_session(sessions, session_count, aa, spa);
    if (!s) return 0;

    if (has_pw && has_ack && !has_mic && !is_zero(eapol + 17, 32)) {
        /* Message 1 (AP -> STA): ANonce */
        memcpy(s->anonce, eapol + 17, 32);
        s->has_m1 = 1;
        printf("[EAPOL M1] AA="); print_mac(aa); printf(" SPA="); print_mac(spa); printf("\n");
        fflush(stdout);
    } else if (has_pw && has_mic && !has_ack && !has_sec &&
               !is_zero(eapol + 17, 32) && !is_zero(eapol + 81, WPA2_EAPOL_MIC_LEN)) {
        /* Message 2 (STA -> AP): SNonce + MIC + EAPOL frame (MIC field zeroed for verification) */
        memcpy(s->snonce, eapol + 17, 32);
        memcpy(s->expected_mic, eapol + 81, WPA2_EAPOL_MIC_LEN);
        memcpy(s->eapol_msg2, eapol, full_eapol_len);
        memset(s->eapol_msg2 + 81, 0, WPA2_EAPOL_MIC_LEN);
        s->eapol_msg2_len = full_eapol_len;
        s->has_m2 = 1;
        printf("[EAPOL M2] AA="); print_mac(aa); printf(" SPA="); print_mac(spa);
        printf(" len=%zu\n", full_eapol_len);
        fflush(stdout);
    }

    if (s->has_m1 && s->has_m2) {
        const beacon_entry_t *b = find_beacon_by_bssid(beacons, beacon_count, s->aa);
        if (b != NULL) {
            out_res->found = 1;
            memcpy(out_res->ssid_buf, b->ssid, b->ssid_len + 1);
            memcpy(out_res->eapol_msg2_buf, s->eapol_msg2, s->eapol_msg2_len);

            out_res->vars.ssid = out_res->ssid_buf;
            out_res->vars.ssid_len = b->ssid_len;
            memcpy(out_res->vars.aa, s->aa, 6);
            memcpy(out_res->vars.spa, s->spa, 6);
            memcpy(out_res->vars.anonce, s->anonce, 32);
            memcpy(out_res->vars.snonce, s->snonce, 32);
            out_res->vars.eapol_msg2 = out_res->eapol_msg2_buf;
            out_res->vars.eapol_msg2_len = s->eapol_msg2_len;
            memcpy(out_res->vars.expected_mic, s->expected_mic, WPA2_EAPOL_MIC_LEN);
            return 1;
        }
    }
    return 0;
}

/* Watch Readwire API until a Beacon + M1 + M2 handshake is correlated. */
wpa2_handshake_result_t watch_for_wpa2_handshake(const char *api_url,
                                                 const char *passphrase,
                                                 size_t passphrase_len) {
    wpa2_handshake_result_t res;
    memset(&res, 0, sizeof(res));
    res.vars.passphrase = passphrase;
    res.vars.passphrase_len = passphrase_len;

    char host[128], port[16];
    parse_api_url(api_url, host, sizeof(host), port, sizeof(port));

    beacon_entry_t *beacons = calloc(MAX_BEACONS, sizeof(beacon_entry_t));
    hs_session_t *sessions = calloc(MAX_SESSIONS, sizeof(hs_session_t));
    size_t beacon_count = 0, session_count = 0;
    unsigned long long since_id = 0;

    printf("Watching Readwire API at http://%s:%s/api/packets ...\n", host, port);
    fflush(stdout);

    while (!res.found) {
        char path[128];
        snprintf(path, sizeof(path), "/api/packets?since=%llu&limit=100", since_id);
        char *json = NULL;
        if (http_get(host, port, path, &json) == 0 && json != NULL) {
            const char *cur = json;
            while ((cur = strstr(cur, "\"id\":")) != NULL) {
                unsigned long long pid = strtoull(cur + 5, NULL, 10);
                if (pid > since_id) since_id = pid;

                const char *hex_key = strstr(cur, "\"hex\":\"");
                const char *next_id = strstr(cur + 5, "\"id\":");
                if (hex_key && (!next_id || hex_key < next_id)) {
                    const char *hstart = hex_key + 7;
                    const char *hend = strchr(hstart, '"');
                    if (hend && hend > hstart) {
                        size_t hlen = (size_t)(hend - hstart);
                        char *hbuf = malloc(hlen + 1);
                        if (hbuf) {
                            memcpy(hbuf, hstart, hlen);
                            hbuf[hlen] = '\0';
                            uint8_t raw[MAX_FRAME_LEN];
                            size_t rlen = decode_hex(hbuf, raw, sizeof(raw));
                            free(hbuf);
                            try_record_beacon(raw, rlen, beacons, &beacon_count);
                            if (try_process_eapol(raw, rlen, beacons, beacon_count,
                                                  sessions, &session_count, &res)) {
                                break;
                            }
                        }
                    }
                }
                cur += 5;
            }
            free(json);
        }
        if (!res.found) {
            struct timespec ts = {0, 250000000L};
            nanosleep(&ts, NULL);
        }
    }

    free(beacons);
    free(sessions);
    return res;
}

int main(void) {
    const char *api = getenv("NETHAT_API");
    if (!api || !*api) api = "http://127.0.0.1:8080";

    wpa2_handshake_result_t res = watch_for_wpa2_handshake(api, "", 0);
    const wpa2_handshake_vars_t *v = &res.vars;

    printf("\n=== Captured WPA2 4-Way Handshake Structure ===\n");
    printf("ssid           : %.*s (len=%zu)\n", (int)v->ssid_len, (const char *)v->ssid, v->ssid_len);
    printf("aa (BSSID)     : "); print_mac(v->aa); printf("\n");
    printf("spa (STA MAC)  : "); print_mac(v->spa); printf("\n");
    printf("anonce (32B)   : "); print_hex(v->anonce, 32); printf("\n");
    printf("snonce (32B)   : "); print_hex(v->snonce, 32); printf("\n");
    printf("eapol_msg2_len : %zu\n", v->eapol_msg2_len);
    printf("expected_mic   : "); print_hex(v->expected_mic, WPA2_EAPOL_MIC_LEN); printf("\n\n");

    char pass_buf[256];
    for (;;) {
        printf("Enter passphrase to verify (or 'exit' to quit): ");
        fflush(stdout);
        if (fgets(pass_buf, sizeof(pass_buf), stdin) == NULL) {
            printf("\nExiting.\n");
            break;
        }
        size_t plen = strlen(pass_buf);
        while (plen > 0 && (pass_buf[plen - 1] == '\n' || pass_buf[plen - 1] == '\r')) {
            pass_buf[--plen] = '\0';
        }
        if (strcmp(pass_buf, "exit") == 0) {
            printf("Exiting.\n");
            break;
        }

        bool ok = wpa2_verify_mic(pass_buf, plen,
                                  v->ssid,       v->ssid_len,
                                  v->aa,
                                  v->spa,
                                  v->anonce,
                                  v->snonce,
                                  v->eapol_msg2, v->eapol_msg2_len,
                                  v->expected_mic);
        if (ok) {
            printf("[OK] wpa2_verify_mic() succeeded!\n");
            break;
        }
        printf("[FAIL] wpa2_verify_mic() returned false. Try again or type 'exit' to quit.\n");
    }

    return 0;
}
