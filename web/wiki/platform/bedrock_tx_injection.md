# Bedrock Raw Frame Transmission & TX Guardrails

**Bedrock** provides raw link-layer packet injection through [`bedrock_send()`](file:///home/psycatwrist/Readwire/bedrock/include/bedrock.h#L258-L262), implemented in [`src/capture/send.c`](file:///home/psycatwrist/Readwire/bedrock/src/capture/send.c). True to Bedrock's zero-decoder design, `bedrock_send()` does not inspect, parse, or rewrite protocol headers—it hands your exact byte buffer to `libpcap`'s `pcap_inject()`, which transmits it directly through the kernel's `AF_PACKET` socket onto the wire or airwaves.

Because raw injection bypasses the kernel's normal TCP/IP stack, sending malformed link-layer frames—especially on Wi-Fi monitor interfaces backed by `mac80211` and Realtek's `rtw89` driver—can trigger driver assertions or even kernel panics. This page documents `bedrock_send()`, Radiotap TX headers, `mac80211`/`rtw89` monitor TX internals, and the pre-flight guardrails in [`inject_mgr.c`](file:///home/psycatwrist/Readwire/readwire-http/server/src/inject_mgr.c#L45-L95) that keep raw transmission safe.

> **Note:** Earlier drafts of Readwire documentation referred to this function as `bedrock_send_packet()`. The canonical public symbol in [`bedrock.h`](file:///home/psycatwrist/Readwire/bedrock/include/bedrock.h#L258-L262) is `bedrock_send()`.

---

## 1. Architecture: From Application Bytes to the Wire

When your application transmits a raw frame through Bedrock, the buffer travels through four distinct layers:

```
  Application / Trail (bedins_build_packet) / Raw Hex
                          │
                          ▼
        [ Pre-flight TX Guardrails (optional) ]
        (inject_mgr.c: validate_tx_guardrails)
                          │
                          ▼
       bedrock_send(session, data, len, err, errsz)
        (bedrock/src/capture/send.c -> pcap_inject)
                          │
                          ▼
      Linux AF_PACKET (SOCK_RAW) -> NIC / mac80211
```

In `readwire-http`, [`inject_mgr.c`](file:///home/psycatwrist/Readwire/readwire-http/server/src/inject_mgr.c) sits above Bedrock and performs two jobs before calling `bedrock_send()`:

1. **Frame synthesis:** Either decodes user-supplied hex strings (`decode_hex_alloc()`) or invokes Trail's `bedins_build_packet()` to compile a `.trs` protocol schema into raw wire bytes.
2. **Kernel & link-layer guardrails:** Calls `validate_tx_guardrails()` to inspect `/sys/class/net/<iface>/type` and `/sys/class/net/<iface>/device/driver`, blocking malformed Radiotap/Ethernet frames and clamping TX rates on `rtw89` monitor interfaces.

If you link `libbedrock` directly in your own C program, `bedrock_send()` performs basic argument and session-state validation, so implementing similar guardrails in your caller is strongly recommended when targeting `IEEE802_11_RADIO` interfaces.

---

## 2. `bedrock_send()` API & `capture/send.c` Internals

### Function Signature

```c
bedrock_status_t bedrock_send(bedrock_session_t *session,
                              const uint8_t *data,
                              size_t len,
                              char *errbuf,
                              size_t errbuf_size);
```

### Step-by-Step Execution in `src/capture/send.c`

Inside [`send.c`](file:///home/psycatwrist/Readwire/bedrock/src/capture/send.c#L8-L39), `bedrock_send()` executes a strict sequence of checks before touching the kernel socket:

1. **Session handle check:** If `session == NULL` or `session->handle == NULL`, it writes `"session must not be NULL"` into `errbuf` and returns `BEDROCK_ERR_INVALID_ARG` (`-1`).
2. **Live-session enforcement:** If `session->is_offline` is non-zero (meaning the handle was opened via `bedrock_open_file()`), it writes `"cannot inject packets onto an offline .pcap session"` and returns `BEDROCK_ERR_INVALID_ARG` (`-1`).
3. **Buffer validation:** If `data == NULL` or `len == 0`, it writes `"packet data must not be NULL or empty"` and returns `BEDROCK_ERR_INVALID_ARG` (`-1`).
4. **Kernel injection via `pcap_inject()`:** Calls `int sent = pcap_inject(session->handle, data, len);`.
   - If `sent == PCAP_ERROR` or `sent < 0`, it copies `pcap_geterr(session->handle)` into `errbuf` and returns `BEDROCK_ERR_PCAP` (`-3`).
   - If `(size_t)sent != len` (a short write), it formats `"short packet inject: sent %d of %zu bytes"` into `errbuf` and returns `BEDROCK_ERR_PCAP` (`-3`).
5. **Success:** Returns `BEDROCK_OK` (`0`) only when all `len` bytes have been accepted by the kernel.

### Return Codes for `bedrock_send()`

| Status Code | Integer | Meaning | Typical Cause |
| :--- | :---: | :--- | :--- |
| `BEDROCK_OK` | `0` | All `len` bytes transmitted | Kernel `AF_PACKET` socket accepted the full frame. |
| `BEDROCK_ERR_INVALID_ARG` | `-1` | Invalid session or buffer | `session` is `NULL`, `session` is an offline `.pcap`, or `data == NULL` / `len == 0`. |
| `BEDROCK_ERR_PCAP` | `-3` | `pcap_inject()` failed or short write | Interface down, `EMSGSIZE` (exceeds MTU), `EPERM`, or `any` (`LINUX_SLL`) device. |

> **Tip:** You do not need to open a separate socket for TX if you already have a live capture session on the target interface. Any `bedrock_session_t *` opened with `bedrock_open()` supports both capture (`bedrock_capture()` / `bedrock_next()`) and transmission (`bedrock_send()`).

---

## 3. Link-Layer TX Formats: Ethernet II vs. Wi-Fi Monitor Mode

The exact bytes you pass to `bedrock_send()` depend entirely on the session's **datalink type (DLT)**, which you can query at runtime with `bedrock_session_datalink_name(session)` or via Linux sysfs `/sys/class/net/<iface>/type`.

| Interface Type | `bedrock_session_datalink_name()` | Sysfs `type` (`ARPHRD_*`) | First Byte of `data` | Minimum Safe Length |
| :--- | :--- | :---: | :--- | :---: |
| Ethernet / `veth` / `dummy` / Managed Wi-Fi | `EN10MB` | `1` (`ARPHRD_ETHER`) | 6-byte Destination MAC | 14 bytes (Eth II header) |
| Wi-Fi Monitor Mode (`mon0`, `wlan0mon`) | `IEEE802_11_RADIO` | `803` (`ARPHRD_IEEE80211_RADIOTAP`) | Radiotap Version (`0x00`) | 18 bytes (8 B Radiotap + 10 B 802.11) |
| Linux Cooked Capture (`any`) | `LINUX_SLL` | N/A | **TX Not Supported** | N/A |

### Ethernet II (`EN10MB`)

On wired Ethernet, `veth`, `dummy`, or `tap` interfaces, `data` begins directly at the 14-byte Ethernet II header:

```
+-------------------+-------------------+------------+---------------------+
| Dst MAC (6 bytes) | Src MAC (6 bytes) | EtherType  | Payload (0..1500 B) |
| ff:ff:ff:ff:ff:ff | 02:ca:fe:ba:be:01 | (2 B, BE)  |                     |
+-------------------+-------------------+------------+---------------------+
```

- **FCS:** Do **not** append the 4-byte Ethernet Frame Check Sequence (CRC-32). The NIC hardware or virtual driver computes and appends it automatically.
- **Minimum frame size:** While IEEE 802.3 pads frames on the wire to 60 bytes (64 with FCS), `AF_PACKET` accepts frames as small as 14 bytes (`inject_mgr.c` enforces `len >= 14`). If your payload is shorter than 46 bytes, padding to 60 bytes in userspace ensures consistent behavior across virtual and physical NICs.

### Wi-Fi Monitor Mode (`IEEE802_11_RADIO`)

On a monitor-mode interface, `data` must begin with a **Radiotap TX header**, immediately followed by the raw **802.11 MAC frame** (Frame Control, Duration/ID, Addresses, Sequence Control, and Frame Body):

```
+-----------------------------------+--------------------------------------+
| Radiotap TX Header (8..N bytes)   | 802.11 MAC Frame (10..2304+ bytes)   |
| ver=0, pad=0, it_len(LE), present | FC (2B), Dur (2B), Addr1..3, Body    |
+-----------------------------------+--------------------------------------+
```

> **Important:** Just like Ethernet, do **not** include the 4-byte 802.11 FCS at the end of an injected monitor frame unless you explicitly set Radiotap FCS flags that your driver supports. The Wi-Fi radio firmware appends the 4-byte CRC-32 automatically on transmit.

---

## 4. Radiotap TX Header Internals

When injecting on `IEEE802_11_RADIO`, the Radiotap header is **not** transmitted over the air—it is a local metadata envelope consumed by the Linux `mac80211` subsystem to configure per-packet TX parameters (such as rate, MCS, or TX flags).

### Minimal 8-Byte Radiotap TX Header

The smallest valid Radiotap header is 8 bytes long with `it_present = 0x00000000`:

| Offset | Field | Size | Endianness | Value | Notes |
| :---: | :--- | :---: | :---: | :--- | :--- |
| `0` | `it_version` | 1 byte | — | `0x00` | Must always be `0`. Non-zero versions are rejected. |
| `1` | `it_pad` | 1 byte | — | `0x00` | Reserved padding byte. |
| `2` | `it_len` | 2 bytes | Little-Endian | `0x08, 0x00` (`8`) | Total length of the Radiotap header. |
| `4` | `it_present` | 4 bytes | Little-Endian | `0x00, 0x00, 0x00, 0x00` | Bitmask of present fields (`0` = use driver defaults). |

In C:

```c
static const uint8_t RADIOTAP_TX_MIN[8] = {
    0x00,                   /* it_version = 0 */
    0x00,                   /* it_pad = 0 */
    0x08, 0x00,             /* it_len = 8 (little-endian) */
    0x00, 0x00, 0x00, 0x00  /* it_present = 0 (no optional TX fields) */
};
```

### Extended Radiotap TX Header (with Rate & TX Flags)

Many tools (such as `aireplay-ng` or custom OTA injectors) include `IEEE80211_RADIOTAP_RATE` (bit 2, `0x04`) and `IEEE80211_RADIOTAP_TX_FLAGS` (bit 15, `0x8000`) to disable hardware retries (`IEEE80211_RADIOTAP_F_TX_NOACK = 0x0008`) or force a 1 Mbps legacy rate (`rate = 2`, in 500 kbps units):

| Offset | Field | Size | Value | Meaning |
| :---: | :--- | :---: | :--- | :--- |
| `0..1` | `it_version`, `it_pad` | 2 B | `0x00, 0x00` | Radiotap v0 |
| `2..3` | `it_len` | 2 B | `0x0c, 0x00` (`12`) | Total header length = 12 bytes |
| `4..7` | `it_present` | 4 B | `0x04, 0x80, 0x00, 0x00` | `RATE` (bit 2) + `TX_FLAGS` (bit 15) |
| `8` | `rate` | 1 B | `0x02` | `2 * 500 kbps = 1 Mbps` |
| `9` | alignment pad | 1 B | `0x00` | `TX_FLAGS` requires 2-byte alignment (offset 10) |
| `10..11` | `tx_flags` | 2 B | `0x08, 0x00` | `F_TX_NOACK` (don't wait for ACK) |

> **Warning:** Radiotap fields **must** follow strict natural alignment rules (e.g., 2-byte fields on 2-byte boundaries, 4-byte fields on 4-byte boundaries) and appear in ascending bit-index order of `it_present`. Misaligned Radiotap headers cause `mac80211`'s `ieee80211_parse_tx_radiotap()` to reject the frame with `-EINVAL`.

---

## 5. `mac80211` & `rtw89` Monitor TX Internals

Understanding what happens inside the Linux kernel when `pcap_inject()` writes to a monitor interface explains why TX guardrails are essential.

### The Kernel TX Path

1. **`AF_PACKET` (`packet_snd`):** `pcap_inject()` issues a `sendto()` / `write()` on the raw socket bound to `mon0`.
2. **`ieee80211_monitor_start_xmit()` (`net/mac80211/tx.c`):**
   - Checks that `skb->len >= sizeof(struct ieee80211_radiotap_header)` (8 bytes).
   - Reads `rt_len = get_unaligned_le16(&rthdr->it_len)` and verifies `rt_len <= skb->len`.
   - Calls `ieee80211_parse_tx_radiotap()` to extract rate/flag hints, then **pulls (`skb_pull`) `rt_len` bytes** off the front of the `sk_buff`.
   - Verifies that the remaining 802.11 MAC header is at least 10 bytes (e.g., a 10-byte CTS/ACK control frame) or 24 bytes for management/data frames.
3. **Driver Dispatch (`drv_tx` -> `rtw89_ops_tx`):**
   - `mac80211` attaches TX info (`IEEE80211_SKB_CB(skb)`) and passes the `sk_buff` to the hardware driver's `ops->tx()` callback.

### Why `rtw89` Needs Rate Guardrails (`rtw89_ops_tx` NULL-`vif` Race)

On Realtek Wi-Fi 6/6E chipsets using the `rtw89` driver family (e.g., `rtw89_8852ae`, `rtw89_8852be`, `rtw89_8852ce`), monitor-mode TX operates without an associated station/AP virtual interface (`vif`) in certain state transitions, or shares a transient `vif` pointer during channel/interface state changes.

Under high-rate monitor injection (intervals `< 50 ms`, i.e., `> 20` frames/sec), rapid `sk_buff` submission can race with `mac80211` TX-queue teardown or vif lookup inside `rtw89_ops_tx()`, resulting in a **NULL `vif` dereference** and an immediate kernel panic / oops.

To prevent this without requiring kernel patches, `readwire-http` inspects the interface's sysfs driver symlink and automatically clamps the injection interval on `rtw89*` drivers to at least **50 ms**.

---

## 6. Kernel-Panic Avoidance & Rate/MTU Guardrails (`inject_mgr.c`)

In [`readwire-http/server/src/inject_mgr.c`](file:///home/psycatwrist/Readwire/readwire-http/server/src/inject_mgr.c#L13-L95), every single-shot (`inject_mgr_send_once()`) and scheduled (`inject_thread_main()`) transmission passes through `validate_tx_guardrails()` before `bedrock_send()` is ever called.

### How `validate_tx_guardrails()` Works

| Check | Sysfs / Byte Inspection | Rule Enforced | Error Returned / Action |
| :--- | :--- | :--- | :--- |
| **Non-empty input** | `iface`, `bytes`, `len` | `iface[0] != '\0'`, `bytes != NULL`, `len > 0` | `"empty interface or packet"` (`-1`) |
| **Interface type** | `/sys/class/net/<iface>/type` | Parsed as integer `arp_type` | `803` = Radiotap, `1` = Ethernet |
| **Monitor min length** | `arp_type == 803` | `len >= 18` (8 B Radiotap + 10 B 802.11) | `"802.11 monitor frame too short (%zu bytes; need >= 18)"` |
| **Radiotap version** | `bytes[0]` | `bytes[0] == 0` | `"invalid Radiotap version %u (must be 0)"` |
| **Radiotap `rt_len`** | `bytes[2] \| (bytes[3] << 8)` | `rt_len >= 8 && (size_t)rt_len + 10 <= len` | `"invalid Radiotap rt_len=%u for %zu-byte frame (kernel TX blocked)"` |
| **`rtw89` rate clamp** | `/sys/class/net/<iface>/device/driver` | `strncmp(drv, "rtw89", 5) == 0` and `*interval_ms_io < 50` | Clamps `*interval_ms_io = 50` (50 ms minimum) |
| **Ethernet min length** | `arp_type == 1` | `len >= 14` | `"Ethernet frame too short (%zu bytes; need >= 14)"` |

Additionally, in `inject_thread_main()`, the global minimum loop interval across all interfaces is floored at **10 ms** (`(j->interval_ms < 10) ? 10 : j->interval_ms`), ensuring even non-`rtw89` interfaces cannot spin in a zero-delay busy loop.

### MTU Guardrails

`libpcap`'s `pcap_inject()` does not fragment frames. If `len` exceeds the interface's configured MTU plus its link-layer header:

- **Ethernet (`EN10MB`):** Standard MTU is `1500` bytes, so the maximum standard Ethernet II frame is `1514` bytes (or `1518` with an 802.1Q VLAN tag). Exceeding it causes `pcap_inject()` to fail with `Message too long` (`EMSGSIZE`), mapped to `BEDROCK_ERR_PCAP`.
- **Wi-Fi Monitor (`IEEE802_11_RADIO`):** Maximum 802.11 MSDU is `2304` bytes plus the 802.11 MAC header (typically `24`–`30` bytes) and Radiotap header (`8`+ bytes). Keep injected monitor frames under `2346` bytes total unless the driver explicitly advertises A-MSDU/jumbo support.

---

## 7. Permissions, Capabilities & Unsupported Interfaces

On Linux, `pcap_inject()` requires `CAP_NET_RAW` (and `CAP_NET_ADMIN` when putting interfaces into promiscuous or monitor mode).

```bash
# Grant raw capture and injection capabilities to a compiled binary
sudo setcap cap_net_raw,cap_net_admin=eip ./my_injector
```

### When `bedrock_send()` Will Always Fail

- **Offline `.pcap` sessions:** Explicitly blocked by `session->is_offline` in `send.c` (`BEDROCK_ERR_INVALID_ARG`).
- **The `any` pseudo-interface (`LINUX_SLL`):** The Linux cooked-mode pseudo-device aggregates RX across all NICs and has no single outbound hardware queue.
- **Administratively down interfaces:** If `ip link show <iface>` does not show `UP`, `pcap_inject()` fails with `ENETDOWN` (`Network is down`).
- **Managed-mode Wi-Fi for 802.11 frames:** Sending a Radiotap-prefixed 802.11 frame on a managed `wlp1s0` (`EN10MB`) interface will **not** inject an 802.11 frame—the kernel treats byte 0 as a Destination MAC address. Always use a monitor interface (`mon0`).

---

## 8. Complete Copy-Pasteable C Examples

### Example 1: Minimal Ethernet II Frame Injection (`EN10MB`)

This program opens a live Ethernet or `veth` interface, builds a 60-byte experimental frame (`EtherType 0x88b5`), transmits it via `bedrock_send()`, and prints the result.

```c
#include "bedrock.h"
#include <stdint.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    const char *iface = (argc >= 2) ? argv[1] : "veth0";
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;

    bedrock_status_t st = bedrock_open(iface, NULL, &sess, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open(%s) [%s]: %s\n",
                iface, bedrock_strerror(st), err);
        return 1;
    }

    uint8_t frame[60];
    memset(frame, 0, sizeof(frame));

    /* Destination MAC: ff:ff:ff:ff:ff:ff (broadcast) */
    memset(frame + 0, 0xff, 6);
    /* Source MAC: 02:ca:fe:ba:be:01 (locally administered) */
    frame[6] = 0x02; frame[7] = 0xca; frame[8] = 0xfe;
    frame[9] = 0xba; frame[10] = 0xbe; frame[11] = 0x01;
    /* EtherType: 0x88b5 (IEEE Local Experimental) */
    frame[12] = 0x88; frame[13] = 0xb5;
    /* Payload */
    const char *msg = "BEDROCK_ETH_TX_TEST";
    memcpy(frame + 14, msg, strlen(msg));

    st = bedrock_send(sess, frame, sizeof(frame), err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "bedrock_send [%s]: %s\n", bedrock_strerror(st), err);
        bedrock_close(sess);
        return 1;
    }

    printf("Transmitted %zu bytes on %s (DLT=%s)\n",
           sizeof(frame), bedrock_session_iface(sess),
           bedrock_session_datalink_name(sess));

    bedrock_close(sess);
    return 0;
}
```

### Example 2: Raw 802.11 Beacon Injection on Monitor Mode (`mon0`)

This example constructs a valid 8-byte Radiotap TX header followed by an 802.11 Management Beacon frame advertising SSID `"BedrockLab"` on channel 6, and injects it on `mon0`.

```c
#include "bedrock.h"
#include <stdint.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    const char *iface = (argc >= 2) ? argv[1] : "mon0";
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;

    if (bedrock_open(iface, NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open(%s): %s\n", iface, err);
        return 1;
    }

    const char *dlt = bedrock_session_datalink_name(sess);
    if (strcmp(dlt, "IEEE802_11_RADIO") != 0) {
        fprintf(stderr, "Warning: %s has DLT=%s (expected IEEE802_11_RADIO)\n",
                iface, dlt);
    }

    uint8_t pkt[128];
    size_t pos = 0;

    /* 1. Minimal 8-byte Radiotap TX header */
    const uint8_t rt[8] = { 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00 };
    memcpy(pkt + pos, rt, sizeof(rt));
    pos += sizeof(rt);

    /* 2. 802.11 MAC Header (24 bytes): Management Beacon (0x80, 0x00) */
    pkt[pos++] = 0x80; pkt[pos++] = 0x00; /* Frame Control: Beacon */
    pkt[pos++] = 0x00; pkt[pos++] = 0x00; /* Duration */
    memset(pkt + pos, 0xff, 6); pos += 6; /* Addr1 (DA): Broadcast */
    const uint8_t bssid[6] = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x55 };
    memcpy(pkt + pos, bssid, 6); pos += 6; /* Addr2 (SA) */
    memcpy(pkt + pos, bssid, 6); pos += 6; /* Addr3 (BSSID) */
    pkt[pos++] = 0x00; pkt[pos++] = 0x00;  /* Sequence Control */

    /* 3. Fixed Parameters (12 bytes): Timestamp (8B), Beacon Interval (2B), Cap (2B) */
    memset(pkt + pos, 0x00, 8); pos += 8;
    pkt[pos++] = 0x64; pkt[pos++] = 0x00; /* 100 TU (102.4 ms) */
    pkt[pos++] = 0x01; pkt[pos++] = 0x00; /* ESS capability */

    /* 4. Tagged Parameter: SSID (Tag 0) */
    const char *ssid = "BedrockLab";
    size_t slen = strlen(ssid);
    pkt[pos++] = 0x00;
    pkt[pos++] = (uint8_t)slen;
    memcpy(pkt + pos, ssid, slen);
    pos += slen;

    /* 5. Tagged Parameter: DS Parameter Set (Channel 6) */
    pkt[pos++] = 0x03; pkt[pos++] = 0x01; pkt[pos++] = 0x06;

    bedrock_status_t st = bedrock_send(sess, pkt, pos, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "bedrock_send failed (%s): %s\n", bedrock_strerror(st), err);
        bedrock_close(sess);
        return 1;
    }

    printf("Injected %zu-byte 802.11 Beacon on %s\n", pos, iface);
    bedrock_close(sess);
    return 0;
}
```

### Example 3: Standalone Pre-Flight TX Guardrail Helper in C

You can embed the same guardrail logic used by `inject_mgr.c` directly in standalone C tools:

```c
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int read_sysfs_int(const char *path, int *out) {
    FILE *f = fopen(path, "r");
    if (!f) return -1;
    int val = 0;
    int ok = (fscanf(f, "%d", &val) == 1) ? 0 : -1;
    fclose(f);
    if (ok == 0) *out = val;
    return ok;
}

static void read_driver_name(const char *iface, char *out, size_t out_sz) {
    out[0] = '\0';
    char p[128], link[256];
    snprintf(p, sizeof(p), "/sys/class/net/%s/device/driver", iface);
    ssize_t n = readlink(p, link, sizeof(link) - 1);
    if (n <= 0) return;
    link[n] = '\0';
    const char *base = strrchr(link, '/');
    snprintf(out, out_sz, "%s", base ? base + 1 : link);
}

int check_tx_guardrails(const char *iface,
                        const uint8_t *bytes,
                        size_t len,
                        int *interval_ms_io,
                        char *err,
                        size_t errsz) {
    if (!iface || !iface[0] || !bytes || len == 0) {
        snprintf(err, errsz, "empty interface or frame");
        return -1;
    }

    char sys_type_path[128];
    snprintf(sys_type_path, sizeof(sys_type_path), "/sys/class/net/%s/type", iface);
    int arp_type = -1;
    if (read_sysfs_int(sys_type_path, &arp_type) != 0) {
        snprintf(err, errsz, "cannot read sysfs type for %s", iface);
        return -1;
    }

    if (arp_type == 803) { /* ARPHRD_IEEE80211_RADIOTAP */
        if (len < 18) {
            snprintf(err, errsz, "802.11 monitor frame too short (%zu < 18)", len);
            return -1;
        }
        if (bytes[0] != 0) {
            snprintf(err, errsz, "invalid Radiotap version %u (must be 0)", bytes[0]);
            return -1;
        }
        uint16_t rt_len = (uint16_t)bytes[2] | ((uint16_t)bytes[3] << 8);
        if (rt_len < 8 || (size_t)rt_len + 10 > len) {
            snprintf(err, errsz, "invalid Radiotap rt_len=%u for %zu-byte frame", rt_len, len);
            return -1;
        }
        char drv[64];
        read_driver_name(iface, drv, sizeof(drv));
        if (strncmp(drv, "rtw89", 5) == 0 && interval_ms_io && *interval_ms_io < 50) {
            *interval_ms_io = 50; /* Prevent rtw89_ops_tx NULL-vif race */
        }
    } else if (arp_type == 1) { /* ARPHRD_ETHER */
        if (len < 14) {
            snprintf(err, errsz, "Ethernet frame too short (%zu < 14)", len);
            return -1;
        }
    }
    return 0;
}
```

---

## 9. Multi-Window & Template Injection via `readwire-http`

In `readwire-http`, [`inject_mgr.c`](file:///home/psycatwrist/Readwire/readwire-http/server/src/inject_mgr.c) manages a pool of concurrent injection jobs (`inject_job_t`). Each job supports:

- **Scheduled interval & count:** `interval_ms` (minimum `10` ms, or `50` ms on `rtw89` monitor interfaces) and `target_count` (`0` = continuous until stopped).
- **`{varName}` template expansion:** On every tick, `expand_template()` replaces `{varName}` placeholders in either raw hex or `.trs` key-value fields using `tick % value_count`, allowing independent cycling of MAC addresses, channels, or payloads.

### Equivalent `curl` & Python Usage

```bash
# Single-shot raw hex injection (validated by validate_tx_guardrails + bedrock_send)
curl -s -X POST http://127.0.0.1:8080/api/inject/send \
  -H "Content-Type: application/json" \
  -d '{
    "iface": "veth0",
    "raw_hex": "ffffffffffff02cafebabe0188b5424544524f434b"
  }' | jq .
```

```python
import nethat_sdk as rw

# Single-shot Ethernet injection via readwire-http
res = rw.inject_send(
    iface="veth0",
    hex_str="ffffffffffff02cafebabe0188b5424544524f434b"
)
print(res)
```

---

## 10. Troubleshooting TX Failures

| Symptom / Error | Likely Cause | Fix |
| :--- | :--- | :--- |
| `cannot inject packets onto an offline .pcap session` | `bedrock_send()` was called on a handle from `bedrock_open_file()`. | Open a live interface with `bedrock_open()`. |
| `invalid Radiotap rt_len=...` | Radiotap header is shorter than 8 bytes, or `rt_len + 10 > len`. | Verify little-endian `it_len` at bytes `[2..3]` and include at least 10 bytes of 802.11 MAC header after it. |
| `invalid Radiotap version ... (must be 0)` | Raw 802.11 frame was passed without a Radiotap prefix on `mon0`. | Prepend `00 00 08 00 00 00 00 00` before the 802.11 Frame Control bytes. |
| `Message too long` (`BEDROCK_ERR_PCAP`) | Frame exceeds interface MTU (e.g., `> 1514` B on 1500-MTU Ethernet). | Trim payload to fit MTU or raise interface MTU (`ip link set dev eth0 mtu 9000`). |
| `Operation not permitted` | Binary lacks `CAP_NET_RAW`. | Run with `sudo` or apply `setcap cap_net_raw,cap_net_admin=eip`. |
| `rtw89` TX interval clamped to 50 ms | Interface uses `rtw89` driver in monitor mode (`ARPHRD_IEEE80211_RADIOTAP`). | Intentional guardrail in `inject_mgr.c` to prevent `rtw89_ops_tx` NULL-`vif` kernel panics. |
