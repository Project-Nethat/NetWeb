#define _GNU_SOURCE

#include "server_internal.h"

#include <errno.h>
#include <pcap/pcap.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static uint64_t now_us(void) {
    struct timeval tv;
    gettimeofday(&tv, NULL);
    return (uint64_t)tv.tv_sec * 1000000ULL + (uint64_t)tv.tv_usec;
}

static void record_kv(kv_count_t *table,
                      size_t *count,
                      size_t max_items,
                      const char *name,
                      uint64_t bytes) {
    if (name == NULL || name[0] == '\0') {
        return;
    }
    for (size_t i = 0; i < *count; i++) {
        if (strcmp(table[i].name, name) == 0) {
            table[i].count++;
            table[i].bytes += bytes;
            return;
        }
    }
    if (*count < max_items) {
        snprintf(table[*count].name, sizeof(table[*count].name), "%s", name);
        table[*count].count = 1;
        table[*count].bytes = bytes;
        (*count)++;
    }
}

static void record_port(port_count_t *table,
                        size_t *count,
                        size_t max_items,
                        uint16_t port,
                        const char *proto) {
    if (port == 0) {
        return;
    }
    for (size_t i = 0; i < *count; i++) {
        if (table[i].port == port && strcmp(table[i].proto, proto) == 0) {
            table[i].count++;
            return;
        }
    }
    if (*count < max_items) {
        table[*count].port = port;
        snprintf(table[*count].proto, sizeof(table[*count].proto), "%s", proto);
        table[*count].count = 1;
        (*count)++;
    }
}

static void record_time_bucket(capture_mgr_t *mgr, uint64_t sec, uint64_t bytes) {
    size_t slot = (size_t)(sec % NH_TIME_BUCKETS);
    if (mgr->buckets[slot].sec != sec) {
        mgr->buckets[slot].sec = sec;
        mgr->buckets[slot].packets = 0;
        mgr->buckets[slot].bytes = 0;
    }
    mgr->buckets[slot].packets++;
    mgr->buckets[slot].bytes += bytes;
}

static void free_ring_json_locked(capture_mgr_t *mgr) {
    for (size_t i = 0; i < NH_RING_SIZE; i++) {
        free(mgr->ring[i].bedins_json);
        mgr->ring[i].bedins_json = NULL;
    }
}

static void reset_stats_locked(capture_mgr_t *mgr) {
    free_ring_json_locked(mgr);
    mgr->next_id = 1;
    mgr->ring_count = 0;
    mgr->total_packets = 0;
    mgr->total_bytes = 0;
    mgr->truncated_count = 0;
    mgr->proto_count = 0;
    mgr->talker_count = 0;
    mgr->port_count = 0;
    memset(mgr->buckets, 0, sizeof(mgr->buckets));
    mgr->start_time_us = now_us();
}

static void on_captured_packet(const bedrock_packet_t *raw, void *user_data) {
    capture_mgr_t *mgr = (capture_mgr_t *)user_data;

    bedcode_packet_t decoded;
    bedcode_decode(raw->data, raw->captured_len, mgr->link_type, &decoded);

    /* Run .trs engine to attach numeric bedcode-id(s), exact nested JSON tree, and Python hooks. */
    bedins_parsed_t bp;
    memset(&bp, 0, sizeof(bp));
    char *bedins_json = NULL;
    int has_bedins = 0;
    if (mgr->bedins_lock != NULL && mgr->bedins_ref != NULL) {
        pthread_mutex_lock(mgr->bedins_lock);
        if (*mgr->bedins_ref != NULL) {
            char berr[128];
            if (bedins_parse_packet(*mgr->bedins_ref, raw->data, raw->captured_len,
                                    mgr->datalink, &bp) == 0) {
                has_bedins = 1;
            }
            bedins_parse_to_json(*mgr->bedins_ref, raw->data, raw->captured_len,
                                 mgr->datalink, &bedins_json, berr, sizeof(berr));
        }
        pthread_mutex_unlock(mgr->bedins_lock);
    }

    if (has_bedins && bp.bedcode_id != 0) {
        bedcode_add_field(&decoded, "META", "bedcode-id", "%u (%s)",
                          (unsigned)bp.bedcode_id, bp.protocol);
    }

    /* Add a friendly automatic Service hint for well-known ports. */
    if (decoded.has_ports) {
        uint16_t p = (decoded.dst_port < 1024) ? decoded.dst_port : decoded.src_port;
        const char *svc = NULL;
        switch (p) {
            case 22:   svc = "SSH"; break;
            case 53:   svc = "DNS"; break;
            case 67:
            case 68:   svc = "DHCP"; break;
            case 80:   svc = "HTTP"; break;
            case 123:  svc = "NTP"; break;
            case 443:  svc = "HTTPS/TLS"; break;
            case 3306: svc = "MySQL"; break;
            case 5432: svc = "PostgreSQL"; break;
            case 8080: svc = "HTTP-Alt"; break;
            default:   break;
        }
        if (svc != NULL) {
            bedcode_add_field(&decoded, "META", "Service Hint", "%s", svc);
        }
    }

    char *py_tree_copy = NULL;
    if (mgr->py != NULL && bedpy_is_active(mgr->py) && bedins_json != NULL) {
        py_tree_copy = strdup(bedins_json);
    }

    pthread_mutex_lock(&mgr->lock);

    /* Persist every captured packet to the session PCAP file so nothing is lost. */
    if (mgr->recorder != NULL) {
        char werr[BEDROCK_ERRBUF_SIZE];
        (void)bedrock_writer_write(mgr->recorder, raw, werr, sizeof(werr));
    }

    uint64_t id = mgr->next_id++;
    size_t idx = (size_t)((id - 1) % NH_RING_SIZE);
    stored_packet_t *sp = &mgr->ring[idx];

    sp->id = id;
    sp->timestamp_us = raw->timestamp_us;
    sp->captured_len = raw->captured_len;
    sp->wire_len = raw->wire_len;
    sp->bedcode_id = has_bedins ? bp.bedcode_id : 0;
    sp->bedcode_id_count = has_bedins ? bp.bedcode_id_count : 0;
    if (sp->bedcode_id_count > 0) {
        memcpy(sp->bedcode_ids, bp.bedcode_ids, sp->bedcode_id_count * sizeof(uint32_t));
    }

    uint32_t preview = (raw->captured_len < NH_RAW_PREVIEW_MAX)
                       ? raw->captured_len
                       : NH_RAW_PREVIEW_MAX;
    if (preview > 0 && raw->data != NULL) {
        memcpy(sp->raw_preview, raw->data, preview);
    }
    sp->raw_preview_len = (uint16_t)preview;
    sp->decoded = decoded;
    free(sp->bedins_json);
    sp->bedins_json = bedins_json;

    if (mgr->ring_count < NH_RING_SIZE) {
        mgr->ring_count++;
    }

    mgr->total_packets++;
    mgr->total_bytes += raw->wire_len;
    if (decoded.truncated) {
        mgr->truncated_count++;
    }

    record_kv(mgr->protos, &mgr->proto_count, NH_MAX_PROTO_ITEMS,
              decoded.protocol, raw->wire_len);
    if (decoded.src_addr[0] != '\0') {
        record_kv(mgr->talkers, &mgr->talker_count, NH_MAX_TALKERS,
                  decoded.src_addr, raw->wire_len);
    }
    if (decoded.has_ports) {
        uint16_t port = (decoded.dst_port < decoded.src_port && decoded.dst_port > 0)
                        ? decoded.dst_port
                        : decoded.src_port;
        record_port(mgr->ports, &mgr->port_count, NH_MAX_PORTS,
                    port, decoded.protocol);
    }

    /* Bucket live traffic by wall-clock second for a smooth 60s chart. */
    record_time_bucket(mgr, now_us() / 1000000ULL, raw->wire_len);

    pthread_cond_broadcast(&mgr->cond);
    pthread_mutex_unlock(&mgr->lock);

    /* Dispatch to embedded Python 3 runner outside mgr->lock. */
    if (mgr->py != NULL && bedpy_is_active(mgr->py)) {
        bedins_flat_field_t fallback_fields[BEDCODE_MAX_FIELDS];
        const bedins_flat_field_t *f_ptr = bp.fields;
        size_t f_cnt = bp.field_count;
        if (!has_bedins || f_cnt == 0) {
            f_cnt = (decoded.field_count < BEDCODE_MAX_FIELDS) ? decoded.field_count : BEDCODE_MAX_FIELDS;
            for (size_t i = 0; i < f_cnt; i++) {
                snprintf(fallback_fields[i].layer, sizeof(fallback_fields[i].layer), "%s", decoded.fields[i].layer);
                snprintf(fallback_fields[i].key, sizeof(fallback_fields[i].key), "%s", decoded.fields[i].key);
                snprintf(fallback_fields[i].value, sizeof(fallback_fields[i].value), "%s", decoded.fields[i].value);
                fallback_fields[i].offset = decoded.fields[i].offset;
                fallback_fields[i].length = decoded.fields[i].length;
            }
            f_ptr = fallback_fields;
        }
        bedpy_packet_t pp;
        memset(&pp, 0, sizeof(pp));
        pp.seq_id = id;
        pp.ts_us = raw->timestamp_us;
        pp.length = raw->wire_len;
        pp.truncated = decoded.truncated;
        pp.bedcode_id = has_bedins ? bp.bedcode_id : 0;
        pp.bedcode_ids = has_bedins ? bp.bedcode_ids : NULL;
        pp.bedcode_id_count = has_bedins ? bp.bedcode_id_count : 0;
        pp.protocol = decoded.protocol;
        pp.summary = decoded.summary;
        pp.raw = raw->data;
        pp.raw_len = raw->captured_len;
        pp.fields = f_ptr;
        pp.field_count = f_cnt;
        pp.bedins_json = py_tree_copy;
        bedpy_dispatch(mgr->py, &pp);
    }
    free(py_tree_copy);
}

static void *capture_thread_main(void *arg) {
    capture_mgr_t *mgr = (capture_mgr_t *)arg;
    char errbuf[BEDROCK_ERRBUF_SIZE];

    bedrock_session_t *session = NULL;
    pthread_mutex_lock(&mgr->lock);
    session = mgr->session;
    pthread_mutex_unlock(&mgr->lock);

    bedrock_status_t st = bedrock_capture(session, 0, on_captured_packet, mgr,
                                          errbuf, sizeof(errbuf));

    pthread_mutex_lock(&mgr->lock);
    if (st != BEDROCK_OK) {
        mgr->has_error = 1;
        snprintf(mgr->last_error, sizeof(mgr->last_error), "%s: %s",
                 bedrock_strerror(st), errbuf);
    }
    mgr->running = 0;
    pthread_cond_broadcast(&mgr->cond);
    pthread_mutex_unlock(&mgr->lock);

    return NULL;
}

int capture_mgr_init(capture_mgr_t *mgr) {
    memset(mgr, 0, sizeof(*mgr));
    if (pthread_mutex_init(&mgr->lock, NULL) != 0) {
        return -1;
    }
    if (pthread_cond_init(&mgr->cond, NULL) != 0) {
        pthread_mutex_destroy(&mgr->lock);
        return -1;
    }
    mgr->next_id = 1;
    return 0;
}

void capture_mgr_destroy(capture_mgr_t *mgr) {
    capture_mgr_stop(mgr);
    pthread_mutex_lock(&mgr->lock);
    free_ring_json_locked(mgr);
    pthread_mutex_unlock(&mgr->lock);
    pthread_cond_destroy(&mgr->cond);
    pthread_mutex_destroy(&mgr->lock);
}

void capture_mgr_stop(capture_mgr_t *mgr) {
    pthread_mutex_lock(&mgr->lock);
    int had_thread = mgr->thread_active;
    pthread_t th = mgr->thread;
    if (mgr->session != NULL) {
        bedrock_stop(mgr->session);
    }
    mgr->running = 0;
    pthread_cond_broadcast(&mgr->cond);
    pthread_mutex_unlock(&mgr->lock);

    if (had_thread) {
#ifdef __linux__
        struct timespec ts;
        clock_gettime(CLOCK_REALTIME, &ts);
        ts.tv_nsec += 800000000L;
        if (ts.tv_nsec >= 1000000000L) {
            ts.tv_sec += 1;
            ts.tv_nsec -= 1000000000L;
        }
        int jrc = pthread_timedjoin_np(th, NULL, &ts);
        if (jrc == ETIMEDOUT) {
            /* Some libpcap backends (bluetooth0, dbus) block in recvmsg/poll
               and ignore pcap_breakloop(); cancel the blocked thread cleanly. */
            pthread_cancel(th);
            pthread_join(th, NULL);
        }
#else
        pthread_join(th, NULL);
#endif
    }

    pthread_mutex_lock(&mgr->lock);
    mgr->thread_active = 0;
    if (mgr->recorder != NULL) {
        bedrock_writer_close(mgr->recorder);
        mgr->recorder = NULL;
    }
    if (mgr->session != NULL) {
        bedrock_close(mgr->session);
        mgr->session = NULL;
    }
    pthread_cond_broadcast(&mgr->cond);
    pthread_mutex_unlock(&mgr->lock);
}

void capture_mgr_clear(capture_mgr_t *mgr) {
    pthread_mutex_lock(&mgr->lock);
    reset_stats_locked(mgr);
    pthread_cond_broadcast(&mgr->cond);
    pthread_mutex_unlock(&mgr->lock);
}

int capture_mgr_start(capture_mgr_t *mgr,
                      const char *source,
                      int is_offline,
                      const char *filter,
                      char *errbuf,
                      size_t errbuf_size) {
    if (source == NULL || source[0] == '\0') {
        snprintf(errbuf, errbuf_size, "interface or file path must not be empty");
        return -1;
    }

    /* Stop any existing capture first so we cleanly replace it. */
    capture_mgr_stop(mgr);

    bedrock_session_t *session = NULL;
    bedrock_status_t st;
    if (is_offline) {
        st = bedrock_open_file(source, &session, errbuf, errbuf_size);
    } else {
        st = bedrock_open(source, NULL, &session, errbuf, errbuf_size);
    }
    if (st != BEDROCK_OK) {
        return -1;
    }

    const char *applied_filter = (filter != NULL) ? filter : "";
    if (applied_filter[0] != '\0') {
        st = bedrock_set_filter(session, applied_filter, errbuf, errbuf_size);
        if (st != BEDROCK_OK) {
            if (errbuf != NULL && errbuf_size > 0 &&
                strstr(errbuf, "DLT_EN10MB") != NULL &&
                strstr(applied_filter, "wlan") != NULL) {
                size_t cur = strlen(errbuf);
                snprintf(errbuf + cur, (errbuf_size > cur) ? (errbuf_size - cur) : 0,
                         " (hint: use a monitor-mode interface such as mon0 for 802.11 wlan filters)");
            }
            bedrock_close(session);
            return -1;
        }
    }

    const char *dl = bedrock_session_datalink_name(session);
    bedrock_writer_t *recorder = NULL;
    char rec_path[256] = "";
    if (!is_offline) {
        snprintf(rec_path, sizeof(rec_path), "/tmp/readwire_session_%ld.pcap", (long)getpid());
        char werr[BEDROCK_ERRBUF_SIZE];
        if (bedrock_writer_open(session, rec_path, &recorder, werr, sizeof(werr)) != BEDROCK_OK) {
            recorder = NULL;
            rec_path[0] = '\0';
        }
    }

    pthread_mutex_lock(&mgr->lock);
    reset_stats_locked(mgr);
    mgr->session = session;
    mgr->recorder = recorder;
    snprintf(mgr->session_pcap, sizeof(mgr->session_pcap), "%s", rec_path);
    mgr->saved_pcap[0] = '\0';
    mgr->link_type = bedcode_link_from_name(dl);
    mgr->is_offline = is_offline ? 1 : 0;
    snprintf(mgr->source, sizeof(mgr->source), "%s", source);
    snprintf(mgr->filter, sizeof(mgr->filter), "%s", applied_filter);
    snprintf(mgr->datalink, sizeof(mgr->datalink), "%s", (dl != NULL) ? dl : "unknown");
    mgr->last_error[0] = '\0';
    mgr->has_error = 0;
    mgr->running = 1;

    if (pthread_create(&mgr->thread, NULL, capture_thread_main, mgr) != 0) {
        mgr->running = 0;
        mgr->session = NULL;
        pthread_mutex_unlock(&mgr->lock);
        bedrock_close(session);
        snprintf(errbuf, errbuf_size, "failed to create capture thread");
        return -1;
    }
    mgr->thread_active = 1;
    pthread_cond_broadcast(&mgr->cond);
    pthread_mutex_unlock(&mgr->lock);
    return 0;
}

static void rebuild_analytics_from_ring_locked(capture_mgr_t *mgr) {
    mgr->total_packets = 0;
    mgr->total_bytes = 0;
    mgr->truncated_count = 0;
    mgr->proto_count = 0;
    mgr->talker_count = 0;
    mgr->port_count = 0;
    memset(mgr->buckets, 0, sizeof(mgr->buckets));

    for (size_t i = 0; i < mgr->ring_count; i++) {
        const stored_packet_t *sp = &mgr->ring[i];
        const bedcode_packet_t *d = &sp->decoded;
        mgr->total_packets++;
        mgr->total_bytes += sp->wire_len;
        if (d->truncated) mgr->truncated_count++;
        record_kv(mgr->protos, &mgr->proto_count, NH_MAX_PROTO_ITEMS, d->protocol, sp->wire_len);
        record_kv(mgr->talkers, &mgr->talker_count, NH_MAX_TALKERS, d->src_addr, sp->wire_len);
        record_kv(mgr->talkers, &mgr->talker_count, NH_MAX_TALKERS, d->dst_addr, sp->wire_len);
        if (d->has_ports) {
            record_port(mgr->ports, &mgr->port_count, NH_MAX_PORTS, d->dst_port, d->protocol);
            record_port(mgr->ports, &mgr->port_count, NH_MAX_PORTS, d->src_port, d->protocol);
        }
        record_time_bucket(mgr, sp->timestamp_us / 1000000ULL, sp->wire_len);
    }
}

static int filter_existing_ring_locked(capture_mgr_t *mgr,
                                       const char *expr,
                                       char *errbuf,
                                       size_t errbuf_size) {
    if (expr == NULL || expr[0] == '\0' || mgr->ring_count == 0) {
        return 0;
    }

    int dlt = DLT_EN10MB;
    if (mgr->datalink[0] != '\0') {
        int parsed = pcap_datalink_name_to_val(mgr->datalink);
        if (parsed >= 0) dlt = parsed;
    }

    pcap_t *dead = pcap_open_dead(dlt, 65535);
    if (dead == NULL) {
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "failed to open BPF compiler");
        return -1;
    }

    struct bpf_program prog;
    if (pcap_compile(dead, &prog, expr, 1, PCAP_NETMASK_UNKNOWN) != 0) {
        if (errbuf && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size, "%s", pcap_geterr(dead));
        }
        pcap_close(dead);
        return -1;
    }

    uint64_t newest = mgr->next_id - 1;
    uint64_t oldest = (newest >= mgr->ring_count) ? (newest - mgr->ring_count + 1) : 1;

    stored_packet_t *kept = calloc(mgr->ring_count, sizeof(*kept));
    if (kept == NULL) {
        pcap_freecode(&prog);
        pcap_close(dead);
        return -1;
    }

    size_t kept_n = 0;
    for (uint64_t id = oldest; id <= newest; id++) {
        size_t idx = (size_t)((id - 1) % NH_RING_SIZE);
        stored_packet_t *sp = &mgr->ring[idx];

        struct pcap_pkthdr hdr;
        memset(&hdr, 0, sizeof(hdr));
        hdr.caplen = sp->raw_preview_len;
        hdr.len = sp->wire_len;

        if (pcap_offline_filter(&prog, &hdr, sp->raw_preview) != 0) {
            kept[kept_n] = *sp;
            sp->bedins_json = NULL; /* ownership transferred */
            kept_n++;
        } else {
            free(sp->bedins_json);
            sp->bedins_json = NULL;
        }
    }

    pcap_freecode(&prog);
    pcap_close(dead);

    memset(mgr->ring, 0, sizeof(mgr->ring));
    for (size_t i = 0; i < kept_n; i++) {
        mgr->ring[i] = kept[i];
        mgr->ring[i].id = (uint64_t)(i + 1);
    }
    free(kept);

    mgr->ring_count = kept_n;
    mgr->next_id = (uint64_t)(kept_n + 1);
    rebuild_analytics_from_ring_locked(mgr);
    return 0;
}

static int validate_filter_any_common_dlt(const char *expr, char *errbuf, size_t errbuf_size) {
    if (expr == NULL || expr[0] == '\0') return 0;
    if (bedrock_validate_filter(expr, errbuf, errbuf_size) == BEDROCK_OK) {
        return 0;
    }
    pcap_t *wl = pcap_open_dead(DLT_IEEE802_11_RADIO, 65535);
    if (wl != NULL) {
        struct bpf_program prog;
        if (pcap_compile(wl, &prog, expr, 1, PCAP_NETMASK_UNKNOWN) == 0) {
            pcap_freecode(&prog);
            pcap_close(wl);
            if (errbuf && errbuf_size > 0) errbuf[0] = '\0';
            return 0;
        }
        pcap_close(wl);
    }
    return -1;
}

int capture_mgr_apply_filter(capture_mgr_t *mgr,
                             const char *filter,
                             char *errbuf,
                             size_t errbuf_size) {
    const char *expr = (filter != NULL) ? filter : "";

    pthread_mutex_lock(&mgr->lock);
    /* If a live capture is active, compile/apply directly against the session's real DLT
       (so 802.11/Radiotap `wlan ...` filters work on monitor interfaces instead of DLT_EN10MB). */
    if (mgr->running && !mgr->is_offline && mgr->session != NULL) {
        bedrock_status_t st = bedrock_set_filter(mgr->session, expr, errbuf, errbuf_size);
        if (st != BEDROCK_OK) {
            if (errbuf != NULL && errbuf_size > 0 &&
                strstr(errbuf, "DLT_EN10MB") != NULL &&
                strstr(expr, "wlan") != NULL) {
                size_t cur = strlen(errbuf);
                snprintf(errbuf + cur, (errbuf_size > cur) ? (errbuf_size - cur) : 0,
                         " (hint: switch to a monitor-mode interface such as mon0 for 802.11 wlan filters)");
            }
            pthread_mutex_unlock(&mgr->lock);
            return -1;
        }
    } else if (expr[0] != '\0' && mgr->datalink[0] == '\0') {
        if (validate_filter_any_common_dlt(expr, errbuf, errbuf_size) != 0) {
            pthread_mutex_unlock(&mgr->lock);
            return -1;
        }
    }

    /* Immediately filter already-captured packets in the ring buffer using the session's DLT. */
    if (filter_existing_ring_locked(mgr, expr, errbuf, errbuf_size) != 0) {
        pthread_mutex_unlock(&mgr->lock);
        return -1;
    }

    snprintf(mgr->filter, sizeof(mgr->filter), "%s", expr);
    pthread_cond_broadcast(&mgr->cond);
    pthread_mutex_unlock(&mgr->lock);
    return 0;
}

static int cmp_kv_desc(const void *a, const void *b) {
    const kv_count_t *ka = (const kv_count_t *)a;
    const kv_count_t *kb = (const kv_count_t *)b;
    if (kb->count > ka->count) return 1;
    if (kb->count < ka->count) return -1;
    return 0;
}

static int cmp_port_desc(const void *a, const void *b) {
    const port_count_t *pa = (const port_count_t *)a;
    const port_count_t *pb = (const port_count_t *)b;
    if (pb->count > pa->count) return 1;
    if (pb->count < pa->count) return -1;
    return 0;
}

void serialize_stored_packet_json(const stored_packet_t *sp, strbuf_t *sb) {
    const bedcode_packet_t *d = &sp->decoded;

    sb_append_str(sb, "{\"id\":");
    sb_append_fmt(sb, "%llu", (unsigned long long)sp->id);
    sb_append_str(sb, ",\"ts_us\":");
    sb_append_fmt(sb, "%llu", (unsigned long long)sp->timestamp_us);
    sb_append_fmt(sb, ",\"cap_len\":%u,\"wire_len\":%u,\"bedcode_id\":%u,\"bedcode_ids\":[",
                  sp->captured_len, sp->wire_len, (unsigned)sp->bedcode_id);
    for (size_t i = 0; i < sp->bedcode_id_count; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_fmt(sb, "%u", (unsigned)sp->bedcode_ids[i]);
    }
    sb_append_str(sb, "],\"protocol\":");
    sb_append_json_str(sb, d->protocol);
    sb_append_str(sb, ",\"src\":");
    sb_append_json_str(sb, d->src_addr);
    sb_append_str(sb, ",\"dst\":");
    sb_append_json_str(sb, d->dst_addr);
    sb_append_fmt(sb, ",\"has_ports\":%s,\"src_port\":%u,\"dst_port\":%u",
                  d->has_ports ? "true" : "false",
                  (unsigned)d->src_port, (unsigned)d->dst_port);
    sb_append_fmt(sb, ",\"payload_offset\":%zu,\"payload_len\":%zu,\"truncated\":%s",
                  d->payload_offset, d->payload_len, d->truncated ? "true" : "false");
    sb_append_str(sb, ",\"summary\":");
    sb_append_json_str(sb, d->summary);

    sb_append_str(sb, ",\"fields\":[");
    for (size_t i = 0; i < d->field_count; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_str(sb, "{\"layer\":");
        sb_append_json_str(sb, d->fields[i].layer);
        sb_append_str(sb, ",\"key\":");
        sb_append_json_str(sb, d->fields[i].key);
        sb_append_str(sb, ",\"value\":");
        sb_append_json_str(sb, d->fields[i].value);
        sb_append_fmt(sb, ",\"offset\":%u,\"length\":%u}",
                      (unsigned)d->fields[i].offset,
                      (unsigned)d->fields[i].length);
    }
    sb_append_str(sb, "],\"bedins_tree\":");
    sb_append_str(sb, (sp->bedins_json != NULL) ? sp->bedins_json : "null");
    sb_append_str(sb, ",\"hex\":\"");
    for (uint16_t i = 0; i < sp->raw_preview_len; i++) {
        sb_append_fmt(sb, "%02x", sp->raw_preview[i]);
    }
    sb_append_str(sb, "\"}");
}

void capture_mgr_serialize_status_json(capture_mgr_t *mgr, strbuf_t *sb) {
    pthread_mutex_lock(&mgr->lock);
    sb_append_str(sb, "{\"running\":");
    sb_append_str(sb, mgr->running ? "true" : "false");
    sb_append_str(sb, ",\"mode\":");
    sb_append_json_str(sb, mgr->is_offline ? "file" : "live");
    sb_append_str(sb, ",\"source\":");
    sb_append_json_str(sb, mgr->source);
    sb_append_str(sb, ",\"filter\":");
    sb_append_json_str(sb, mgr->filter);
    sb_append_str(sb, ",\"datalink\":");
    sb_append_json_str(sb, mgr->datalink);
    sb_append_fmt(sb, ",\"total_packets\":%llu,\"total_bytes\":%llu,\"truncated\":%llu",
                  (unsigned long long)mgr->total_packets,
                  (unsigned long long)mgr->total_bytes,
                  (unsigned long long)mgr->truncated_count);
    sb_append_str(sb, ",\"saved_pcap\":");
    sb_append_json_str(sb, mgr->saved_pcap);
    sb_append_str(sb, ",\"has_recording\":");
    sb_append_str(sb, (mgr->session_pcap[0] != '\0' || mgr->is_offline) ? "true" : "false");
    sb_append_str(sb, ",\"error\":");
    sb_append_json_str(sb, mgr->has_error ? mgr->last_error : "");
    sb_append_char(sb, '}');
    pthread_mutex_unlock(&mgr->lock);
}

void capture_mgr_serialize_stats_json(capture_mgr_t *mgr, strbuf_t *sb) {
    uint64_t cur_us = now_us();
    uint64_t cur_sec = cur_us / 1000000ULL;

    pthread_mutex_lock(&mgr->lock);

    kv_count_t protos[NH_MAX_PROTO_ITEMS];
    size_t proto_n = mgr->proto_count;
    memcpy(protos, mgr->protos, proto_n * sizeof(kv_count_t));

    kv_count_t talkers[NH_MAX_TALKERS];
    size_t talker_n = mgr->talker_count;
    memcpy(talkers, mgr->talkers, talker_n * sizeof(kv_count_t));

    port_count_t ports[NH_MAX_PORTS];
    size_t port_n = mgr->port_count;
    memcpy(ports, mgr->ports, port_n * sizeof(port_count_t));

    uint64_t series_pkts[NH_TIME_BUCKETS];
    uint64_t series_bytes[NH_TIME_BUCKETS];
    for (size_t i = 0; i < NH_TIME_BUCKETS; i++) {
        uint64_t target_sec = cur_sec - (NH_TIME_BUCKETS - 1 - i);
        size_t slot = (size_t)(target_sec % NH_TIME_BUCKETS);
        if (mgr->buckets[slot].sec == target_sec) {
            series_pkts[i] = mgr->buckets[slot].packets;
            series_bytes[i] = mgr->buckets[slot].bytes;
        } else {
            series_pkts[i] = 0;
            series_bytes[i] = 0;
        }
    }

    uint64_t pps = series_pkts[NH_TIME_BUCKETS - 1];
    uint64_t bps = series_bytes[NH_TIME_BUCKETS - 1];
    double elapsed_sec = (mgr->start_time_us > 0 && cur_us > mgr->start_time_us)
                         ? ((double)(cur_us - mgr->start_time_us) / 1000000.0)
                         : 0.0;

    int running = mgr->running;
    int is_offline = mgr->is_offline;
    uint64_t total_packets = mgr->total_packets;
    uint64_t total_bytes = mgr->total_bytes;
    uint64_t truncated = mgr->truncated_count;
    uint64_t last_id = mgr->next_id - 1;
    char source[256], filter[256], datalink[32], err[sizeof(mgr->last_error)];
    snprintf(source, sizeof(source), "%s", mgr->source);
    snprintf(filter, sizeof(filter), "%s", mgr->filter);
    snprintf(datalink, sizeof(datalink), "%s", mgr->datalink);
    snprintf(err, sizeof(err), "%s", mgr->has_error ? mgr->last_error : "");

    pthread_mutex_unlock(&mgr->lock);

    qsort(protos, proto_n, sizeof(kv_count_t), cmp_kv_desc);
    qsort(talkers, talker_n, sizeof(kv_count_t), cmp_kv_desc);
    qsort(ports, port_n, sizeof(port_count_t), cmp_port_desc);

    sb_append_str(sb, "{\"running\":");
    sb_append_str(sb, running ? "true" : "false");
    sb_append_str(sb, ",\"mode\":");
    sb_append_json_str(sb, is_offline ? "file" : "live");
    sb_append_str(sb, ",\"source\":");
    sb_append_json_str(sb, source);
    sb_append_str(sb, ",\"filter\":");
    sb_append_json_str(sb, filter);
    sb_append_str(sb, ",\"datalink\":");
    sb_append_json_str(sb, datalink);
    sb_append_str(sb, ",\"error\":");
    sb_append_json_str(sb, err);
    sb_append_fmt(sb,
                  ",\"total_packets\":%llu,\"total_bytes\":%llu,\"truncated\":%llu"
                  ",\"pps\":%llu,\"bps\":%llu,\"elapsed_sec\":%.1f,\"last_id\":%llu",
                  (unsigned long long)total_packets,
                  (unsigned long long)total_bytes,
                  (unsigned long long)truncated,
                  (unsigned long long)pps,
                  (unsigned long long)bps,
                  elapsed_sec,
                  (unsigned long long)last_id);

    sb_append_str(sb, ",\"protocols\":[");
    for (size_t i = 0; i < proto_n; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_str(sb, "{\"name\":");
        sb_append_json_str(sb, protos[i].name);
        sb_append_fmt(sb, ",\"count\":%llu,\"bytes\":%llu}",
                      (unsigned long long)protos[i].count,
                      (unsigned long long)protos[i].bytes);
    }
    sb_append_str(sb, "],\"top_talkers\":[");
    size_t max_t = (talker_n < 8) ? talker_n : 8;
    for (size_t i = 0; i < max_t; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_str(sb, "{\"addr\":");
        sb_append_json_str(sb, talkers[i].name);
        sb_append_fmt(sb, ",\"count\":%llu,\"bytes\":%llu}",
                      (unsigned long long)talkers[i].count,
                      (unsigned long long)talkers[i].bytes);
    }
    sb_append_str(sb, "],\"top_ports\":[");
    size_t max_p = (port_n < 8) ? port_n : 8;
    for (size_t i = 0; i < max_p; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_fmt(sb, "{\"port\":%u,\"proto\":", (unsigned)ports[i].port);
        sb_append_json_str(sb, ports[i].proto);
        sb_append_fmt(sb, ",\"count\":%llu}", (unsigned long long)ports[i].count);
    }
    sb_append_str(sb, "],\"timeseries\":{\"packets\":[");
    for (size_t i = 0; i < NH_TIME_BUCKETS; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_fmt(sb, "%llu", (unsigned long long)series_pkts[i]);
    }
    sb_append_str(sb, "],\"bytes\":[");
    for (size_t i = 0; i < NH_TIME_BUCKETS; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_fmt(sb, "%llu", (unsigned long long)series_bytes[i]);
    }
    sb_append_str(sb, "]}}");
}

void capture_mgr_serialize_packets_json(capture_mgr_t *mgr,
                                        uint64_t since_id,
                                        size_t max_count,
                                        strbuf_t *sb) {
    sb_append_char(sb, '[');
    pthread_mutex_lock(&mgr->lock);

    if (mgr->ring_count > 0) {
        uint64_t newest = mgr->next_id - 1;
        uint64_t oldest = (newest >= mgr->ring_count) ? (newest - mgr->ring_count + 1) : 1;
        uint64_t start = (since_id + 1 > oldest) ? (since_id + 1) : oldest;
        if (max_count > 0 && newest >= start && (newest - start + 1) > max_count) {
            start = newest - max_count + 1;
        }
        int first = 1;
        for (uint64_t id = start; id <= newest; id++) {
            size_t idx = (size_t)((id - 1) % NH_RING_SIZE);
            if (!first) sb_append_char(sb, ',');
            serialize_stored_packet_json(&mgr->ring[idx], sb);
            first = 0;
        }
    }

    pthread_mutex_unlock(&mgr->lock);
    sb_append_char(sb, ']');
}

int capture_mgr_get_pcap_path(capture_mgr_t *mgr, char *out_path, size_t out_sz) {
    if (!mgr || !out_path || out_sz == 0) return -1;
    pthread_mutex_lock(&mgr->lock);
    const char *src = mgr->is_offline ? mgr->source : mgr->session_pcap;
    snprintf(out_path, out_sz, "%s", (src != NULL) ? src : "");
    pthread_mutex_unlock(&mgr->lock);
    return (out_path[0] != '\0') ? 0 : -1;
}

int capture_mgr_save_pcap(capture_mgr_t *mgr,
                          const char *dest_path,
                          char *errbuf,
                          size_t errbuf_size) {
    if (!mgr || !dest_path || !dest_path[0]) {
        if (errbuf && errbuf_size) snprintf(errbuf, errbuf_size, "destination path is required");
        return -1;
    }
    char src_path[256];
    if (capture_mgr_get_pcap_path(mgr, src_path, sizeof(src_path)) != 0) {
        if (errbuf && errbuf_size) snprintf(errbuf, errbuf_size, "no recorded capture session yet");
        return -1;
    }
    FILE *in = fopen(src_path, "rb");
    if (!in) {
        if (errbuf && errbuf_size) snprintf(errbuf, errbuf_size, "cannot open session pcap '%s'", src_path);
        return -1;
    }
    FILE *out = fopen(dest_path, "wb");
    if (!out) {
        fclose(in);
        if (errbuf && errbuf_size) snprintf(errbuf, errbuf_size, "cannot write '%s'", dest_path);
        return -1;
    }
    uint8_t buf[16384];
    size_t n;
    while ((n = fread(buf, 1, sizeof(buf), in)) > 0) {
        if (fwrite(buf, 1, n, out) != n) {
            fclose(in);
            fclose(out);
            if (errbuf && errbuf_size) snprintf(errbuf, errbuf_size, "write failed for '%s'", dest_path);
            return -1;
        }
    }
    fclose(in);
    fclose(out);

    pthread_mutex_lock(&mgr->lock);
    snprintf(mgr->saved_pcap, sizeof(mgr->saved_pcap), "%s", dest_path);
    pthread_mutex_unlock(&mgr->lock);
    return 0;
}

typedef struct page_ctx {
    uint64_t offset;
    size_t limit;
    uint64_t seen;
    size_t emitted;
    bedcode_link_t link_type;
    const char *datalink;
    pthread_mutex_t *bedins_lock;
    bedins_engine_t **bedins_ref;
    strbuf_t *sb;
} page_ctx_t;

static void on_page_packet(const bedrock_packet_t *raw, void *ud) {
    page_ctx_t *ctx = (page_ctx_t *)ud;
    uint64_t idx = ctx->seen++;
    if (idx < ctx->offset) return;
    if (ctx->emitted >= ctx->limit) return;

    stored_packet_t sp;
    memset(&sp, 0, sizeof(sp));
    sp.id = idx + 1;
    sp.timestamp_us = raw->timestamp_us;
    sp.captured_len = raw->captured_len;
    sp.wire_len = raw->wire_len;
    uint32_t preview = (raw->captured_len < NH_RAW_PREVIEW_MAX) ? raw->captured_len : NH_RAW_PREVIEW_MAX;
    if (preview > 0 && raw->data) memcpy(sp.raw_preview, raw->data, preview);
    sp.raw_preview_len = (uint16_t)preview;
    bedcode_decode(raw->data, raw->captured_len, ctx->link_type, &sp.decoded);

    if (ctx->bedins_lock && ctx->bedins_ref) {
        pthread_mutex_lock(ctx->bedins_lock);
        if (*ctx->bedins_ref) {
            bedins_parsed_t bp;
            memset(&bp, 0, sizeof(bp));
            if (bedins_parse_packet(*ctx->bedins_ref, raw->data, raw->captured_len, ctx->datalink, &bp) == 0) {
                sp.bedcode_id = bp.bedcode_id;
                sp.bedcode_id_count = bp.bedcode_id_count;
                if (sp.bedcode_id_count > 0) memcpy(sp.bedcode_ids, bp.bedcode_ids, sp.bedcode_id_count * sizeof(uint32_t));
            }
            char berr[128];
            bedins_parse_to_json(*ctx->bedins_ref, raw->data, raw->captured_len, ctx->datalink, &sp.bedins_json, berr, sizeof(berr));
        }
        pthread_mutex_unlock(ctx->bedins_lock);
    }

    if (ctx->emitted > 0) sb_append_char(ctx->sb, ',');
    serialize_stored_packet_json(&sp, ctx->sb);
    free(sp.bedins_json);
    ctx->emitted++;
}

int capture_mgr_serialize_page_json(capture_mgr_t *mgr,
                                    uint64_t offset,
                                    size_t limit,
                                    strbuf_t *sb,
                                    char *errbuf,
                                    size_t errbuf_size) {
    char src_path[256];
    if (capture_mgr_get_pcap_path(mgr, src_path, sizeof(src_path)) != 0) {
        sb_append_str(sb, "[]");
        return 0;
    }
    bedrock_session_t *sess = NULL;
    if (bedrock_open_file(src_path, &sess, errbuf, errbuf_size) != BEDROCK_OK) {
        return -1;
    }
    const char *dl = bedrock_session_datalink_name(sess);
    page_ctx_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.offset = offset;
    ctx.limit = (limit == 0 || limit > 250) ? 50 : limit;
    ctx.link_type = bedcode_link_from_name(dl);
    ctx.datalink = dl ? dl : "EN10MB";
    ctx.bedins_lock = mgr->bedins_lock;
    ctx.bedins_ref = mgr->bedins_ref;
    ctx.sb = sb;

    sb_append_char(sb, '[');
    bedrock_capture(sess, (int)(offset + ctx.limit), on_page_packet, &ctx, errbuf, errbuf_size);
    sb_append_char(sb, ']');
    bedrock_close(sess);
    return 0;
}

typedef struct conv_ctx {
    char addr_a[64];
    char addr_b[64];
    size_t max_count;
    uint64_t seen;
    size_t emitted;
    bedcode_link_t link_type;
    const char *datalink;
    pthread_mutex_t *bedins_lock;
    bedins_engine_t **bedins_ref;
    strbuf_t *sb;
} conv_ctx_t;

static int conv_matches(const bedcode_packet_t *d, const char *a, const char *b) {
    if (!a || !a[0]) return 0;
    if (!b || !b[0]) {
        return (strcasecmp(d->src_addr, a) == 0 || strcasecmp(d->dst_addr, a) == 0) ? 1 : 0;
    }
    if ((strcasecmp(d->src_addr, a) == 0 && strcasecmp(d->dst_addr, b) == 0) ||
        (strcasecmp(d->src_addr, b) == 0 && strcasecmp(d->dst_addr, a) == 0)) {
        return 1;
    }
    return 0;
}

static void on_conv_packet(const bedrock_packet_t *raw, void *ud) {
    conv_ctx_t *ctx = (conv_ctx_t *)ud;
    uint64_t idx = ++ctx->seen;
    if (ctx->emitted >= ctx->max_count) return;

    stored_packet_t sp;
    memset(&sp, 0, sizeof(sp));
    sp.id = idx;
    sp.timestamp_us = raw->timestamp_us;
    sp.captured_len = raw->captured_len;
    sp.wire_len = raw->wire_len;
    bedcode_decode(raw->data, raw->captured_len, ctx->link_type, &sp.decoded);

    if (!conv_matches(&sp.decoded, ctx->addr_a, ctx->addr_b)) {
        return;
    }

    uint32_t preview = (raw->captured_len < NH_RAW_PREVIEW_MAX) ? raw->captured_len : NH_RAW_PREVIEW_MAX;
    if (preview > 0 && raw->data) memcpy(sp.raw_preview, raw->data, preview);
    sp.raw_preview_len = (uint16_t)preview;

    if (ctx->bedins_lock && ctx->bedins_ref) {
        pthread_mutex_lock(ctx->bedins_lock);
        if (*ctx->bedins_ref) {
            bedins_parsed_t bp;
            memset(&bp, 0, sizeof(bp));
            if (bedins_parse_packet(*ctx->bedins_ref, raw->data, raw->captured_len, ctx->datalink, &bp) == 0) {
                sp.bedcode_id = bp.bedcode_id;
                sp.bedcode_id_count = bp.bedcode_id_count;
                if (sp.bedcode_id_count > 0) memcpy(sp.bedcode_ids, bp.bedcode_ids, sp.bedcode_id_count * sizeof(uint32_t));
            }
            char berr[128];
            bedins_parse_to_json(*ctx->bedins_ref, raw->data, raw->captured_len, ctx->datalink, &sp.bedins_json, berr, sizeof(berr));
        }
        pthread_mutex_unlock(ctx->bedins_lock);
    }

    if (ctx->emitted > 0) sb_append_char(ctx->sb, ',');
    serialize_stored_packet_json(&sp, ctx->sb);
    free(sp.bedins_json);
    ctx->emitted++;
}

int capture_mgr_serialize_conversation_json(capture_mgr_t *mgr,
                                            const char *addr_a,
                                            const char *addr_b,
                                            size_t max_count,
                                            strbuf_t *sb,
                                            char *errbuf,
                                            size_t errbuf_size) {
    char src_path[256];
    size_t cap = (max_count == 0 || max_count > 500) ? 300 : max_count;
    if (capture_mgr_get_pcap_path(mgr, src_path, sizeof(src_path)) != 0) {
        /* Fallback to in-memory ring if no session PCAP exists yet. */
        sb_append_char(sb, '[');
        pthread_mutex_lock(&mgr->lock);
        if (mgr->ring_count > 0) {
            uint64_t newest = mgr->next_id - 1;
            uint64_t oldest = (newest >= mgr->ring_count) ? (newest - mgr->ring_count + 1) : 1;
            int first = 1;
            size_t emitted = 0;
            for (uint64_t id = oldest; id <= newest && emitted < cap; id++) {
                size_t idx = (size_t)((id - 1) % NH_RING_SIZE);
                if (conv_matches(&mgr->ring[idx].decoded, addr_a, addr_b)) {
                    if (!first) sb_append_char(sb, ',');
                    serialize_stored_packet_json(&mgr->ring[idx], sb);
                    first = 0;
                    emitted++;
                }
            }
        }
        pthread_mutex_unlock(&mgr->lock);
        sb_append_char(sb, ']');
        return 0;
    }

    bedrock_session_t *sess = NULL;
    if (bedrock_open_file(src_path, &sess, errbuf, errbuf_size) != BEDROCK_OK) {
        return -1;
    }
    const char *dl = bedrock_session_datalink_name(sess);
    conv_ctx_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    snprintf(ctx.addr_a, sizeof(ctx.addr_a), "%s", addr_a ? addr_a : "");
    snprintf(ctx.addr_b, sizeof(ctx.addr_b), "%s", addr_b ? addr_b : "");
    ctx.max_count = cap;
    ctx.link_type = bedcode_link_from_name(dl);
    ctx.datalink = dl ? dl : "EN10MB";
    ctx.bedins_lock = mgr->bedins_lock;
    ctx.bedins_ref = mgr->bedins_ref;
    ctx.sb = sb;

    sb_append_char(sb, '[');
    bedrock_capture(sess, 0, on_conv_packet, &ctx, errbuf, errbuf_size);
    sb_append_char(sb, ']');
    bedrock_close(sess);
    return 0;
}
