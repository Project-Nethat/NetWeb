#define _DEFAULT_SOURCE

#include "server_internal.h"

#include <libgen.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/* ---------------- Kernel & Link-Layer TX Guardrails ---------------- */

static int read_sysfs_str(const char *path, char *out, size_t out_sz) {
    FILE *f = fopen(path, "r");
    if (!f) return -1;
    if (!fgets(out, (int)out_sz, f)) {
        fclose(f);
        return -1;
    }
    fclose(f);
    size_t n = strlen(out);
    while (n > 0 && (out[n - 1] == '\n' || out[n - 1] == '\r' || out[n - 1] == ' ')) {
        out[--n] = '\0';
    }
    return 0;
}

static int get_iface_arp_type(const char *iface) {
    char p[128], buf[32];
    snprintf(p, sizeof(p), "/sys/class/net/%s/type", iface);
    if (read_sysfs_str(p, buf, sizeof(buf)) != 0) return -1;
    return atoi(buf);
}

static void get_iface_driver(const char *iface, char *out, size_t out_sz) {
    out[0] = '\0';
    char p[128], link[256];
    snprintf(p, sizeof(p), "/sys/class/net/%s/device/driver", iface);
    ssize_t n = readlink(p, link, sizeof(link) - 1);
    if (n <= 0) return;
    link[n] = '\0';
    const char *base = strrchr(link, '/');
    snprintf(out, out_sz, "%.60s", base ? base + 1 : link);
}

/* Validates frame structure before passing bytes to AF_PACKET/mac80211 to prevent
   malformed Radiotap/802.11 frames and rtw89_ops_tx NULL-vif kernel panics. */
static int validate_tx_guardrails(const char *iface,
                                  const uint8_t *bytes,
                                  size_t len,
                                  int *interval_ms_io,
                                  char *errbuf,
                                  size_t errbuf_size) {
    if (!iface || !iface[0] || !bytes || len == 0) {
        if (errbuf && errbuf_size) snprintf(errbuf, errbuf_size, "empty interface or packet");
        return -1;
    }

    int arp_type = get_iface_arp_type(iface);
    if (arp_type == 803) { /* ARPHRD_IEEE80211_RADIOTAP */
        if (len < 18) {
            if (errbuf && errbuf_size) {
                snprintf(errbuf, errbuf_size, "802.11 monitor frame too short (%zu bytes; need >= 18)", len);
            }
            return -1;
        }
        if (bytes[0] != 0) {
            if (errbuf && errbuf_size) {
                snprintf(errbuf, errbuf_size, "invalid Radiotap version %u (must be 0)", (unsigned)bytes[0]);
            }
            return -1;
        }
        uint16_t rt_len = (uint16_t)bytes[2] | ((uint16_t)bytes[3] << 8);
        if (rt_len < 8 || (size_t)rt_len + 10 > len) {
            if (errbuf && errbuf_size) {
                snprintf(errbuf, errbuf_size,
                         "invalid Radiotap rt_len=%u for %zu-byte frame (kernel TX blocked)",
                         (unsigned)rt_len, len);
            }
            return -1;
        }
        char drv[64];
        get_iface_driver(iface, drv, sizeof(drv));
        if (strncmp(drv, "rtw89", 5) == 0 && interval_ms_io && *interval_ms_io < 50) {
            /* Guard against high-rate monitor TX races in rtw89_ops_tx (mac80211 NULL vif). */
            *interval_ms_io = 50;
        }
    } else if (arp_type == 1) { /* ARPHRD_ETHER */
        if (len < 14) {
            if (errbuf && errbuf_size) {
                snprintf(errbuf, errbuf_size, "Ethernet frame too short (%zu bytes; need >= 14)", len);
            }
            return -1;
        }
    }
    return 0;
}

/* ---------------- Small Hex & Template Helpers ---------------- */

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static int decode_hex_alloc(const char *s, uint8_t **out, size_t *out_len) {
    *out = NULL;
    *out_len = 0;
    if (s == NULL) return -1;
    size_t slen = strlen(s);
    uint8_t *buf = malloc((slen / 2) + 2);
    if (buf == NULL) return -1;
    size_t n = 0;
    const char *p = s;
    if (p[0] == '0' && (p[1] == 'x' || p[1] == 'X')) p += 2;
    while (*p != '\0') {
        if (*p == ' ' || *p == ':' || *p == '-' || *p == '_' || *p == '\t' || *p == '\n') {
            p++;
            continue;
        }
        int hi = hex_nibble(*p++);
        if (hi < 0 || *p == '\0') { free(buf); return -1; }
        int lo = hex_nibble(*p++);
        if (lo < 0) { free(buf); return -1; }
        buf[n++] = (uint8_t)((hi << 4) | lo);
    }
    *out = buf;
    *out_len = n;
    return 0;
}

static void encode_hex(const uint8_t *data, size_t len, char *out, size_t out_sz) {
    if (out == NULL || out_sz == 0) return;
    size_t max_bytes = (out_sz - 1) / 2;
    size_t n = (len < max_bytes) ? len : max_bytes;
    for (size_t i = 0; i < n; i++) {
        snprintf(out + i * 2, 3, "%02x", data[i]);
    }
    out[n * 2] = '\0';
}

/* Replaces {varName} placeholders using each variable's current tick index:
   tick % value_count — so multiple variables cycle independently and simultaneously. */
static void expand_template(const char *tmpl,
                            const inject_var_t *vars,
                            size_t var_count,
                            uint64_t tick,
                            char *out,
                            size_t out_sz) {
    size_t op = 0;
    for (size_t i = 0; tmpl[i] != '\0' && op + 1 < out_sz; i++) {
        if (tmpl[i] == '{') {
            const char *end = strchr(tmpl + i + 1, '}');
            if (end != NULL) {
                char key[32];
                size_t klen = (size_t)(end - (tmpl + i + 1));
                if (klen >= sizeof(key)) klen = sizeof(key) - 1;
                memcpy(key, tmpl + i + 1, klen);
                key[klen] = '\0';

                const char *rep = NULL;
                for (size_t vi = 0; vi < var_count; vi++) {
                    if (strcmp(vars[vi].name, key) == 0 && vars[vi].value_count > 0) {
                        size_t idx = (size_t)(tick % vars[vi].value_count);
                        rep = vars[vi].values[idx];
                        break;
                    }
                }
                if (rep != NULL) {
                    int w = snprintf(out + op, out_sz - op, "%s", rep);
                    if (w > 0) op += (size_t)w;
                    if (op >= out_sz) op = out_sz - 1;
                    i = (size_t)(end - tmpl);
                    continue;
                }
            }
        }
        out[op++] = tmpl[i];
    }
    out[op] = '\0';
}

/* ---------------- Driver Core: Bedcode Build + Bedrock Send ---------------- */

int inject_mgr_init(inject_mgr_t *im, pthread_mutex_t *bedins_lock, bedins_engine_t **bedins_ref) {
    memset(im, 0, sizeof(*im));
    pthread_mutex_init(&im->pool_lock, NULL);
    im->next_id = 1;
    im->bedins_lock = bedins_lock;
    im->bedins_ref = bedins_ref;
    return 0;
}

static void job_stop_internal(inject_job_t *j) {
    if (j == NULL) return;
    pthread_mutex_lock(&j->lock);
    j->stop_req = 1;
    int active = j->thread_active;
    pthread_mutex_unlock(&j->lock);
    for (int i = 0; i < 60 && active; i++) {
        usleep(15000);
        pthread_mutex_lock(&j->lock);
        active = j->thread_active;
        pthread_mutex_unlock(&j->lock);
    }
}

void inject_mgr_destroy(inject_mgr_t *im) {
    if (im == NULL) return;
    pthread_mutex_lock(&im->pool_lock);
    inject_job_t *list[NH_MAX_INJECT_JOBS];
    for (int i = 0; i < NH_MAX_INJECT_JOBS; i++) {
        list[i] = im->jobs[i];
        im->jobs[i] = NULL;
    }
    pthread_mutex_unlock(&im->pool_lock);
    for (int i = 0; i < NH_MAX_INJECT_JOBS; i++) {
        if (list[i] != NULL) {
            job_stop_internal(list[i]);
            pthread_mutex_destroy(&list[i]->lock);
            free(list[i]);
        }
    }
    pthread_mutex_destroy(&im->pool_lock);
}

static inject_job_t *find_job(inject_mgr_t *im, uint32_t id) {
    pthread_mutex_lock(&im->pool_lock);
    inject_job_t *found = NULL;
    for (int i = 0; i < NH_MAX_INJECT_JOBS; i++) {
        if (im->jobs[i] != NULL && im->jobs[i]->in_use && im->jobs[i]->id == id) {
            found = im->jobs[i];
            break;
        }
    }
    pthread_mutex_unlock(&im->pool_lock);
    return found;
}

int inject_mgr_build_hex(inject_mgr_t *im, uint32_t bedcode_id,
                         const inject_kv_t *kvs, size_t kv_count,
                         uint8_t **out_bytes, size_t *out_len,
                         char *errbuf, size_t errbuf_size) {
    bedins_kv_t bkvs[NH_MAX_INJECT_KVS];
    size_t n = (kv_count < NH_MAX_INJECT_KVS) ? kv_count : NH_MAX_INJECT_KVS;
    for (size_t i = 0; i < n; i++) {
        bkvs[i].key = kvs[i].key;
        bkvs[i].value = kvs[i].value;
    }

    pthread_mutex_lock(im->bedins_lock);
    int rc = bedins_build_packet(*im->bedins_ref, bedcode_id, bkvs, n,
                                 out_bytes, out_len, errbuf, errbuf_size);
    pthread_mutex_unlock(im->bedins_lock);
    return rc;
}

int inject_mgr_send_once(inject_mgr_t *im, const char *iface,
                         uint32_t bedcode_id, const inject_kv_t *kvs, size_t kv_count,
                         const char *raw_hex,
                         size_t *out_len, char *out_hex, size_t out_hex_sz,
                         char *errbuf, size_t errbuf_size) {
    if (iface == NULL || iface[0] == '\0') {
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "target interface is required");
        return -1;
    }

    uint8_t *bytes = NULL;
    size_t len = 0;
    if (raw_hex != NULL && raw_hex[0] != '\0') {
        if (decode_hex_alloc(raw_hex, &bytes, &len) != 0 || len == 0) {
            free(bytes);
            if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "invalid raw hex bytes");
            return -1;
        }
    } else {
        if (inject_mgr_build_hex(im, bedcode_id, kvs, kv_count, &bytes, &len, errbuf, errbuf_size) != 0) {
            return -1;
        }
    }

    if (validate_tx_guardrails(iface, bytes, len, NULL, errbuf, errbuf_size) != 0) {
        free(bytes);
        return -1;
    }

    if (validate_tx_guardrails(iface, bytes, len, NULL, errbuf, errbuf_size) != 0) {
        free(bytes);
        return -1;
    }

    bedrock_session_t *sess = NULL;
    char berr[BEDROCK_ERRBUF_SIZE];
    bedrock_status_t st = bedrock_open(iface, NULL, &sess, berr, sizeof(berr));
    if (st != BEDROCK_OK) {
        free(bytes);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "%s", berr);
        return -1;
    }

    st = bedrock_send(sess, bytes, len, berr, sizeof(berr));
    bedrock_close(sess);
    if (st != BEDROCK_OK) {
        free(bytes);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "%s", berr);
        return -1;
    }

    if (out_len) *out_len = len;
    if (out_hex && out_hex_sz > 0) encode_hex(bytes, len, out_hex, out_hex_sz);
    free(bytes);
    return 0;
}

/* ---------------- Scheduled Multi-Window Sender Thread ---------------- */

static void *inject_thread_main(void *arg) {
    inject_job_t *j = (inject_job_t *)arg;

    pthread_mutex_lock(&j->lock);
    char iface[32];
    snprintf(iface, sizeof(iface), "%s", j->iface);
    pthread_mutex_unlock(&j->lock);

    bedrock_session_t *sess = NULL;
    char berr[BEDROCK_ERRBUF_SIZE];
    if (bedrock_open(iface, NULL, &sess, berr, sizeof(berr)) != BEDROCK_OK) {
        pthread_mutex_lock(&j->lock);
        snprintf(j->last_error, sizeof(j->last_error), "%s", berr);
        j->error_count++;
        j->running = 0;
        j->thread_active = 0;
        pthread_mutex_unlock(&j->lock);
        return NULL;
    }

    for (;;) {
        pthread_mutex_lock(&j->lock);
        int stop = j->stop_req;
        int target = j->target_count;
        uint64_t sent = j->sent_count;
        uint64_t tick = j->tick;
        int interval_ms = (j->interval_ms < 10) ? 10 : j->interval_ms;
        uint32_t bid = j->bedcode_id;
        int use_raw = j->use_raw_hex;
        char raw_tmpl[4096];
        snprintf(raw_tmpl, sizeof(raw_tmpl), "%s", j->raw_hex);
        inject_kv_t kvs_copy[NH_MAX_INJECT_KVS];
        size_t kv_n = j->kv_count;
        memcpy(kvs_copy, j->kvs, kv_n * sizeof(inject_kv_t));
        inject_var_t vars_copy[NH_MAX_INJECT_VARS];
        size_t var_n = j->var_count;
        memcpy(vars_copy, j->vars, var_n * sizeof(inject_var_t));
        pthread_mutex_unlock(&j->lock);

        if (stop || (target > 0 && sent >= (uint64_t)target)) break;

        uint8_t *bytes = NULL;
        size_t len = 0;
        char err[256] = "";
        int ok = 0;

        if (use_raw) {
            char expanded[4096];
            expand_template(raw_tmpl, vars_copy, var_n, tick, expanded, sizeof(expanded));
            if (decode_hex_alloc(expanded, &bytes, &len) == 0 && len > 0) ok = 1;
            else snprintf(err, sizeof(err), "invalid raw hex after variable expansion");
        } else {
            inject_kv_t expanded_kvs[NH_MAX_INJECT_KVS];
            bedins_kv_t bkvs[NH_MAX_INJECT_KVS];
            for (size_t i = 0; i < kv_n; i++) {
                memcpy(expanded_kvs[i].key, kvs_copy[i].key, sizeof(expanded_kvs[i].key));
                expanded_kvs[i].key[sizeof(expanded_kvs[i].key) - 1] = '\0';
                expand_template(kvs_copy[i].value, vars_copy, var_n, tick,
                                expanded_kvs[i].value, sizeof(expanded_kvs[i].value));
                bkvs[i].key = expanded_kvs[i].key;
                bkvs[i].value = expanded_kvs[i].value;
            }
            pthread_mutex_lock(j->bedins_lock);
            int rc = bedins_build_packet(*j->bedins_ref, bid, bkvs, kv_n,
                                         &bytes, &len, err, sizeof(err));
            pthread_mutex_unlock(j->bedins_lock);
            ok = (rc == 0 && len > 0);
        }

        if (ok) {
            if (validate_tx_guardrails(iface, bytes, len, &interval_ms, err, sizeof(err)) != 0) {
                pthread_mutex_lock(&j->lock);
                j->error_count++;
                j->tick++;
                snprintf(j->last_error, sizeof(j->last_error), "%s", err);
                pthread_mutex_unlock(&j->lock);
            } else if (bedrock_send(sess, bytes, len, berr, sizeof(berr)) == BEDROCK_OK) {
                pthread_mutex_lock(&j->lock);
                j->sent_count++;
                j->tick++;
                j->last_len = len;
                j->last_error[0] = '\0';
                encode_hex(bytes, len, j->last_hex, sizeof(j->last_hex));
                pthread_mutex_unlock(&j->lock);
            } else {
                pthread_mutex_lock(&j->lock);
                j->error_count++;
                j->tick++;
                snprintf(j->last_error, sizeof(j->last_error), "%s", berr);
                pthread_mutex_unlock(&j->lock);
            }
        } else {
            pthread_mutex_lock(&j->lock);
            j->error_count++;
            j->tick++;
            snprintf(j->last_error, sizeof(j->last_error), "%s", err);
            pthread_mutex_unlock(&j->lock);
        }
        free(bytes);

        int slept = 0;
        while (slept < interval_ms) {
            pthread_mutex_lock(&j->lock);
            int st = j->stop_req;
            pthread_mutex_unlock(&j->lock);
            if (st) break;
            int chunk = (interval_ms - slept > 50) ? 50 : (interval_ms - slept);
            usleep((useconds_t)chunk * 1000U);
            slept += chunk;
        }
    }

    bedrock_close(sess);
    pthread_mutex_lock(&j->lock);
    j->running = 0;
    j->thread_active = 0;
    pthread_mutex_unlock(&j->lock);
    return NULL;
}

uint32_t inject_mgr_create_job(inject_mgr_t *im, const char *name) {
    pthread_mutex_lock(&im->pool_lock);
    int slot = -1;
    for (int i = 0; i < NH_MAX_INJECT_JOBS; i++) {
        if (im->jobs[i] == NULL) { slot = i; break; }
    }
    if (slot < 0) {
        pthread_mutex_unlock(&im->pool_lock);
        return 0;
    }
    inject_job_t *j = calloc(1, sizeof(*j));
    if (j == NULL) {
        pthread_mutex_unlock(&im->pool_lock);
        return 0;
    }
    pthread_mutex_init(&j->lock, NULL);
    j->in_use = 1;
    j->id = im->next_id++;
    j->interval_ms = 1000;
    j->target_count = 0;
    j->bedcode_id = 1010; /* ARP default */
    j->bedins_lock = im->bedins_lock;
    j->bedins_ref = im->bedins_ref;
    if (name && name[0]) snprintf(j->name, sizeof(j->name), "%s", name);
    else snprintf(j->name, sizeof(j->name), "inject-%u", (unsigned)j->id);
    im->jobs[slot] = j;
    uint32_t out_id = j->id;
    pthread_mutex_unlock(&im->pool_lock);
    return out_id;
}

int inject_mgr_update_job(inject_mgr_t *im, uint32_t id,
                          const char *name, const char *iface,
                          uint32_t bedcode_id, int use_raw_hex, const char *raw_hex,
                          const inject_kv_t *kvs, size_t kv_count,
                          const inject_var_t *vars, size_t var_count,
                          int interval_ms, int target_count) {
    inject_job_t *j = find_job(im, id);
    if (j == NULL) return -1;
    pthread_mutex_lock(&j->lock);
    if (name && name[0]) snprintf(j->name, sizeof(j->name), "%s", name);
    if (iface) snprintf(j->iface, sizeof(j->iface), "%s", iface);
    if (bedcode_id > 0) j->bedcode_id = bedcode_id;
    j->use_raw_hex = use_raw_hex ? 1 : 0;
    if (raw_hex) snprintf(j->raw_hex, sizeof(j->raw_hex), "%s", raw_hex);
    if (kvs != NULL) {
        size_t n = (kv_count < NH_MAX_INJECT_KVS) ? kv_count : NH_MAX_INJECT_KVS;
        memcpy(j->kvs, kvs, n * sizeof(inject_kv_t));
        j->kv_count = n;
    }
    if (vars != NULL) {
        size_t n = (var_count < NH_MAX_INJECT_VARS) ? var_count : NH_MAX_INJECT_VARS;
        memcpy(j->vars, vars, n * sizeof(inject_var_t));
        j->var_count = n;
    }
    if (interval_ms > 0) j->interval_ms = (interval_ms < 10) ? 10 : interval_ms;
    j->target_count = (target_count < 0) ? 0 : target_count;
    pthread_mutex_unlock(&j->lock);
    return 0;
}

int inject_mgr_start_job(inject_mgr_t *im, uint32_t id, char *errbuf, size_t errbuf_size) {
    inject_job_t *j = find_job(im, id);
    if (j == NULL) {
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "injection window not found");
        return -1;
    }
    job_stop_internal(j);
    pthread_mutex_lock(&j->lock);
    if (j->iface[0] == '\0') {
        pthread_mutex_unlock(&j->lock);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "select an interface first");
        return -1;
    }
    j->stop_req = 0;
    j->running = 1;
    j->sent_count = 0;
    j->error_count = 0;
    j->tick = 0;
    j->last_error[0] = '\0';
    j->thread_active = 1;
    if (pthread_create(&j->thread, NULL, inject_thread_main, j) != 0) {
        j->running = 0;
        j->thread_active = 0;
        pthread_mutex_unlock(&j->lock);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "failed to create sender thread");
        return -1;
    }
    pthread_detach(j->thread);
    pthread_mutex_unlock(&j->lock);
    return 0;
}

int inject_mgr_stop_job(inject_mgr_t *im, uint32_t id) {
    inject_job_t *j = find_job(im, id);
    if (j == NULL) return -1;
    job_stop_internal(j);
    return 0;
}

int inject_mgr_delete_job(inject_mgr_t *im, uint32_t id) {
    pthread_mutex_lock(&im->pool_lock);
    inject_job_t *target = NULL;
    for (int i = 0; i < NH_MAX_INJECT_JOBS; i++) {
        if (im->jobs[i] != NULL && im->jobs[i]->id == id) {
            target = im->jobs[i];
            im->jobs[i] = NULL;
            break;
        }
    }
    pthread_mutex_unlock(&im->pool_lock);
    if (target == NULL) return -1;
    job_stop_internal(target);
    pthread_mutex_destroy(&target->lock);
    free(target);
    return 0;
}

void inject_mgr_serialize_jobs_json(inject_mgr_t *im, strbuf_t *sb) {
    sb_append_char(sb, '[');
    pthread_mutex_lock(&im->pool_lock);
    int first = 1;
    for (int i = 0; i < NH_MAX_INJECT_JOBS; i++) {
        inject_job_t *j = im->jobs[i];
        if (j == NULL || !j->in_use) continue;
        if (!first) sb_append_char(sb, ',');
        first = 0;

        pthread_mutex_lock(&j->lock);
        sb_append_fmt(sb, "{\"id\":%u,\"name\":", (unsigned)j->id);
        sb_append_json_str(sb, j->name);
        sb_append_str(sb, ",\"iface\":");
        sb_append_json_str(sb, j->iface);
        sb_append_fmt(sb, ",\"bedcode_id\":%u,\"use_raw_hex\":%s,\"raw_hex\":",
                      (unsigned)j->bedcode_id, j->use_raw_hex ? "true" : "false");
        sb_append_json_str(sb, j->raw_hex);
        sb_append_fmt(sb, ",\"interval_ms\":%d,\"count\":%d,\"running\":%s,"
                          "\"sent\":%llu,\"errors\":%llu,\"last_len\":%zu,\"last_error\":",
                      j->interval_ms, j->target_count, j->running ? "true" : "false",
                      (unsigned long long)j->sent_count, (unsigned long long)j->error_count,
                      j->last_len);
        sb_append_json_str(sb, j->last_error);
        sb_append_str(sb, ",\"last_hex\":");
        sb_append_json_str(sb, j->last_hex);
        sb_append_str(sb, ",\"fields\":[");
        for (size_t k = 0; k < j->kv_count; k++) {
            if (k > 0) sb_append_char(sb, ',');
            sb_append_str(sb, "{\"key\":");
            sb_append_json_str(sb, j->kvs[k].key);
            sb_append_str(sb, ",\"value\":");
            sb_append_json_str(sb, j->kvs[k].value);
            sb_append_char(sb, '}');
        }
        sb_append_str(sb, "],\"vars\":[");
        for (size_t v = 0; v < j->var_count; v++) {
            if (v > 0) sb_append_char(sb, ',');
            sb_append_str(sb, "{\"name\":");
            sb_append_json_str(sb, j->vars[v].name);
            sb_append_str(sb, ",\"values\":[");
            for (size_t vi = 0; vi < j->vars[v].value_count; vi++) {
                if (vi > 0) sb_append_char(sb, ',');
                sb_append_json_str(sb, j->vars[v].values[vi]);
            }
            sb_append_str(sb, "]}");
        }
        sb_append_str(sb, "]}");
        pthread_mutex_unlock(&j->lock);
    }
    pthread_mutex_unlock(&im->pool_lock);
    sb_append_char(sb, ']');
}
