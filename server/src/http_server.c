#define _DEFAULT_SOURCE

#include "bedins.h"
#include "server_internal.h"

#include <arpa/inet.h>
#include <errno.h>
#include <netdb.h>
#include <netinet/in.h>
#include <pcap/pcap.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/types.h>
#include <unistd.h>

#define NH_MAX_REQ_HEADER 16384
#define NH_MAX_REQ_BODY   262144

struct nethat_server {
    nethat_server_config_t cfg;
    int listen_fd;
    uint16_t bound_port;
    volatile sig_atomic_t stop_flag;
    capture_mgr_t mgr;
    viface_mgr_t vm;
    alpine_mgr_t alpine;
    pty_mgr_t pty;
    inject_mgr_t inject;
    pthread_mutex_t bedins_lock;
    bedins_engine_t *bedins;
    char bedins_path[256];
    bedpy_t *py;
};

typedef struct conn_task {
    nethat_server_t *server;
    int fd;
} conn_task_t;

typedef struct filter_preset {
    const char *label;
    const char *expr;
    const char *description;
} filter_preset_t;

static const filter_preset_t k_filter_presets[] = {
    {"All Traffic",               "",                               "Capture every packet on the interface"},
    {"HTTP (port 80)",            "tcp port 80",                    "Unencrypted web requests and responses"},
    {"HTTPS / TLS (port 443)",    "tcp port 443",                   "Encrypted web & TLS sessions"},
    {"Web Traffic (80 or 443)",   "tcp port 80 or tcp port 443",    "Combined HTTP and HTTPS traffic"},
    {"DNS (port 53)",             "port 53",                        "Domain name lookups (UDP & TCP)"},
    {"SSH (port 22)",             "tcp port 22",                    "Secure Shell remote sessions"},
    {"TCP Only",                  "tcp",                            "All Transmission Control Protocol packets"},
    {"UDP Only",                  "udp",                            "All User Datagram Protocol packets"},
    {"ICMP / Ping",               "icmp or icmp6",                  "Ping requests, replies, and diagnostics"},
    {"ARP",                       "arp",                            "Address Resolution Protocol frames"},
    {"EAPOL / Wi-Fi Handshakes",  "ether proto 0x888e",             "802.1X authentication and WPA 4-way handshakes"},
    {"Wi-Fi Beacons",             "type mgt subtype beacon",        "Access point beacon broadcasts (monitor mode)"},
    {"Wi-Fi Probe Requests",      "type mgt subtype probe-req",     "Client network discovery probes (monitor mode)"},
    {"Wi-Fi Deauth / Disassoc",   "type mgt subtype deauth or type mgt subtype disassoc", "Disconnect management frames"},
    {"TCP SYN (New Connections)", "tcp[tcpflags] & tcp-syn != 0",   "Connection initiation handshakes"},
    {"TCP RST (Resets)",          "tcp[tcpflags] & tcp-rst != 0",   "Aborted or refused TCP connections"},
    {"IPv4 Only",                 "ip",                             "IPv4 packets only"},
    {"IPv6 Only",                 "ip6",                            "IPv6 packets only"},
    {"Exclude SSH",               "not port 22",                    "Hide SSH traffic (useful on remote hosts)"}
};

nethat_server_config_t nethat_server_config_default(void) {
    nethat_server_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    snprintf(cfg.host, sizeof(cfg.host), "%s", NETHAT_DEFAULT_HOST);
    cfg.port = NETHAT_DEFAULT_PORT;
    snprintf(cfg.web_dir, sizeof(cfg.web_dir), "%s", NETHAT_DEFAULT_WEB_DIR);
    return cfg;
}

static int send_all(int fd, const char *data, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        ssize_t n = send(fd, data + sent, len - sent, MSG_NOSIGNAL);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        if (n == 0) {
            return -1;
        }
        sent += (size_t)n;
    }
    return 0;
}

static int send_response(int fd,
                         int status_code,
                         const char *reason,
                         const char *content_type,
                         const char *body,
                         size_t body_len) {
    char header[512];
    int hlen = snprintf(header, sizeof(header),
                        "HTTP/1.1 %d %s\r\n"
                        "Content-Type: %s\r\n"
                        "Content-Length: %zu\r\n"
                        "Cache-Control: no-store\r\n"
                        "Connection: close\r\n"
                        "\r\n",
                        status_code, reason, content_type, body_len);
    if (hlen < 0 || (size_t)hlen >= sizeof(header)) {
        return -1;
    }
    if (send_all(fd, header, (size_t)hlen) != 0) {
        return -1;
    }
    if (body_len > 0 && body != NULL) {
        return send_all(fd, body, body_len);
    }
    return 0;
}

static void send_json(int fd, int status_code, const char *reason, const strbuf_t *sb) {
    const char *body = (sb->data != NULL) ? sb->data : "{}";
    send_response(fd, status_code, reason, "application/json; charset=utf-8",
                  body, (sb->data != NULL) ? sb->len : 2);
}

static void send_json_error(int fd, int status_code, const char *reason, const char *msg) {
    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"ok\":false,\"error\":");
    sb_append_json_str(&sb, msg);
    sb_append_char(&sb, '}');
    send_json(fd, status_code, reason, &sb);
    sb_free(&sb);
}

int nh_send_all(int fd, const char *data, size_t len) {
    return send_all(fd, data, len);
}

int nh_send_response(int fd, int status_code, const char *reason,
                     const char *content_type, const char *body, size_t body_len) {
    return send_response(fd, status_code, reason, content_type, body, body_len);
}

void nh_send_json(int fd, int status_code, const char *reason, const strbuf_t *sb) {
    send_json(fd, status_code, reason, sb);
}

void nh_send_json_error(int fd, int status_code, const char *reason, const char *msg) {
    send_json_error(fd, status_code, reason, msg);
}

static void serve_static_file(int fd,
                              const char *web_dir,
                              const char *target) {
    char *buf = NULL;
    size_t len = 0;
    const char *mime = NULL;
    if (static_load_file(web_dir, target, &buf, &len, &mime) != 0) {
        send_json_error(fd, 404, "Not Found", "static asset not found");
        return;
    }
    send_response(fd, 200, "OK", mime, buf, len);
    free(buf);
}

static void handle_get_interfaces(int fd) {
    bedrock_iface_list_t list;
    char errbuf[BEDROCK_ERRBUF_SIZE];
    bedrock_status_t st = bedrock_list_interfaces(&list, errbuf, sizeof(errbuf));
    if (st != BEDROCK_OK) {
        send_json_error(fd, 500, "Internal Server Error", errbuf);
        return;
    }

    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"interfaces\":[");
    for (size_t i = 0; i < list.count; i++) {
        const bedrock_iface_t *iface = &list.items[i];
        if (i > 0) sb_append_char(&sb, ',');
        sb_append_str(&sb, "{\"name\":");
        sb_append_json_str(&sb, iface->name);
        sb_append_str(&sb, ",\"description\":");
        sb_append_json_str(&sb, (iface->description != NULL) ? iface->description : "");
        sb_append_fmt(&sb, ",\"loopback\":%s,\"up\":%s,\"running\":%s,\"addresses\":[",
                      iface->is_loopback ? "true" : "false",
                      iface->is_up ? "true" : "false",
                      iface->is_running ? "true" : "false");
        for (size_t j = 0; j < iface->address_count; j++) {
            if (j > 0) sb_append_char(&sb, ',');
            sb_append_json_str(&sb, iface->addresses[j]);
        }
        sb_append_str(&sb, "]}");
    }
    sb_append_str(&sb, "]}");

    bedrock_free_interfaces(&list);
    send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static void handle_get_presets(int fd) {
    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"presets\":[");
    size_t n = sizeof(k_filter_presets) / sizeof(k_filter_presets[0]);
    for (size_t i = 0; i < n; i++) {
        if (i > 0) sb_append_char(&sb, ',');
        sb_append_str(&sb, "{\"label\":");
        sb_append_json_str(&sb, k_filter_presets[i].label);
        sb_append_str(&sb, ",\"filter\":");
        sb_append_json_str(&sb, k_filter_presets[i].expr);
        sb_append_str(&sb, ",\"description\":");
        sb_append_json_str(&sb, k_filter_presets[i].description);
        sb_append_char(&sb, '}');
    }
    sb_append_str(&sb, "]}");
    send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static void handle_validate_filter(int fd, const char *body) {
    char expr[256];
    expr[0] = '\0';
    json_get_string(body, "filter", expr, sizeof(expr));

    char errbuf[BEDROCK_ERRBUF_SIZE];
    bedrock_status_t st = bedrock_validate_filter(expr, errbuf, sizeof(errbuf));
    if (st != BEDROCK_OK && expr[0] != '\0') {
        pcap_t *wl = pcap_open_dead(DLT_IEEE802_11_RADIO, 65535);
        if (wl != NULL) {
            struct bpf_program prog;
            if (pcap_compile(wl, &prog, expr, 1, PCAP_NETMASK_UNKNOWN) == 0) {
                pcap_freecode(&prog);
                st = BEDROCK_OK;
                errbuf[0] = '\0';
            }
            pcap_close(wl);
        }
    }

    strbuf_t sb;
    sb_init(&sb);
    if (st == BEDROCK_OK) {
        sb_append_str(&sb, "{\"valid\":true,\"filter\":");
        sb_append_json_str(&sb, expr);
        sb_append_str(&sb, ",\"error\":\"\"}");
    } else {
        sb_append_str(&sb, "{\"valid\":false,\"filter\":");
        sb_append_json_str(&sb, expr);
        sb_append_str(&sb, ",\"error\":");
        sb_append_json_str(&sb, errbuf);
        sb_append_char(&sb, '}');
    }
    send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static void handle_capture_start(int fd, capture_mgr_t *mgr, const char *body) {
    char mode[16];
    char source[256];
    char filter[256];
    mode[0] = '\0';
    source[0] = '\0';
    filter[0] = '\0';

    json_get_string(body, "mode", mode, sizeof(mode));
    json_get_string(body, "source", source, sizeof(source));
    if (source[0] == '\0') {
        json_get_string(body, "interface", source, sizeof(source));
    }
    json_get_string(body, "filter", filter, sizeof(filter));

    int is_offline = (strcmp(mode, "file") == 0);
    if (source[0] == '\0') {
        send_json_error(fd, 400, "Bad Request", "missing 'source' (interface or .pcap path)");
        return;
    }

    char errbuf[BEDROCK_ERRBUF_SIZE];
    if (capture_mgr_start(mgr, source, is_offline, filter, errbuf, sizeof(errbuf)) != 0) {
        send_json_error(fd, 400, "Bad Request", errbuf);
        return;
    }

    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"ok\":true,\"status\":");
    capture_mgr_serialize_status_json(mgr, &sb);
    sb_append_char(&sb, '}');
    send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static void handle_capture_apply_filter(int fd, capture_mgr_t *mgr, const char *body) {
    char filter[256];
    filter[0] = '\0';
    json_get_string(body, "filter", filter, sizeof(filter));

    char errbuf[BEDROCK_ERRBUF_SIZE];
    if (capture_mgr_apply_filter(mgr, filter, errbuf, sizeof(errbuf)) != 0) {
        send_json_error(fd, 400, "Bad Request", errbuf);
        return;
    }

    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"ok\":true,\"filter\":");
    sb_append_json_str(&sb, filter);
    sb_append_str(&sb, ",\"status\":");
    capture_mgr_serialize_status_json(mgr, &sb);
    sb_append_str(&sb, ",\"stats\":");
    capture_mgr_serialize_stats_json(mgr, &sb);
    sb_append_str(&sb, ",\"packets\":");
    capture_mgr_serialize_packets_json(mgr, 0, NH_RING_SIZE, &sb);
    sb_append_char(&sb, '}');
    send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static void handle_viface_create(int fd, viface_mgr_t *vm, const char *body) {
    viface_spec_t spec;
    memset(&spec, 0, sizeof(spec));
    spec.bring_up = 1;

    json_get_string(body, "name", spec.name, sizeof(spec.name));
    json_get_string(body, "type", spec.type, sizeof(spec.type));
    json_get_string(body, "parent", spec.parent, sizeof(spec.parent));
    json_get_string(body, "peer", spec.peer, sizeof(spec.peer));
    json_get_string(body, "ip_cidr", spec.ip_cidr, sizeof(spec.ip_cidr));
    json_get_int(body, "vlan_id", &spec.vlan_id);
    json_get_int(body, "channel", &spec.channel);
    json_get_int(body, "mtu", &spec.mtu);
    json_get_int(body, "bring_up", &spec.bring_up);

    char errbuf[BEDROCK_ERRBUF_SIZE];
    if (viface_mgr_create(vm, &spec, errbuf, sizeof(errbuf)) != 0) {
        send_json_error(fd, 400, "Bad Request", errbuf);
        return;
    }

    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"ok\":true,\"name\":");
    sb_append_json_str(&sb, spec.name);
    sb_append_str(&sb, ",\"state\":");
    viface_mgr_serialize_json(vm, &sb);
    sb_append_char(&sb, '}');
    send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static void serialize_bedins_state(nethat_server_t *server, strbuf_t *sb) {
    pthread_mutex_lock(&server->bedins_lock);
    size_t files = bedins_file_count(server->bedins);
    size_t entries = bedins_index_count(server->bedins);
    sb_append_str(sb, "{\"path\":");
    sb_append_json_str(sb, server->bedins_path);
    sb_append_fmt(sb, ",\"file_count\":%zu,\"index_count\":%zu,\"entries\":[", files, entries);
    for (size_t i = 0; i < entries; i++) {
        char cond[96], proto[48], file[256];
        if (bedins_index_entry_info(server->bedins, i, cond, sizeof(cond),
                                    proto, sizeof(proto), file, sizeof(file)) != 0) {
            continue;
        }
        if (i > 0) sb_append_char(sb, ',');
        uint32_t bid = bedins_index_entry_id(server->bedins, i);
        sb_append_fmt(sb, "{\"bedcode_id\":%u,\"condition\":", (unsigned)bid);
        sb_append_json_str(sb, cond);
        sb_append_str(sb, ",\"protocol\":");
        sb_append_json_str(sb, proto);
        sb_append_str(sb, ",\"file\":");
        sb_append_json_str(sb, file);
        sb_append_char(sb, '}');
    }
    sb_append_str(sb, "]}");
    pthread_mutex_unlock(&server->bedins_lock);
}

static void handle_bedins_load(int fd, nethat_server_t *server, const char *body) {
    char path[256];
    path[0] = '\0';
    json_get_string(body, "path", path, sizeof(path));
    if (path[0] == '\0') {
        send_json_error(fd, 400, "Bad Request", "missing 'path' to .trs file or folder");
        return;
    }

    struct stat st;
    if (stat(path, &st) != 0) {
        send_json_error(fd, 400, "Bad Request", "path does not exist");
        return;
    }

    bedins_engine_t *next = bedins_create();
    if (next == NULL) {
        send_json_error(fd, 500, "Internal Server Error", "out of memory");
        return;
    }

    char errbuf[256];
    int rc = S_ISDIR(st.st_mode)
             ? bedins_add_dir(next, path, errbuf, sizeof(errbuf))
             : ((bedins_add_file(next, path, errbuf, sizeof(errbuf)) == 0) ? 1 : -1);
    if (rc < 0) {
        bedins_destroy(next);
        send_json_error(fd, 400, "Bad Request", errbuf);
        return;
    }

    pthread_mutex_lock(&server->bedins_lock);
    bedins_destroy(server->bedins);
    server->bedins = next;
    snprintf(server->bedins_path, sizeof(server->bedins_path), "%s", path);
    pthread_mutex_unlock(&server->bedins_lock);

    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"ok\":true,\"state\":");
    serialize_bedins_state(server, &sb);
    sb_append_char(&sb, '}');
    send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static char *py_stats_callback(void *user_data) {
    capture_mgr_t *mgr = (capture_mgr_t *)user_data;
    strbuf_t sb;
    sb_init(&sb);
    capture_mgr_serialize_stats_json(mgr, &sb);
    if (sb.data == NULL) {
        sb_free(&sb);
        return NULL;
    }
    return sb.data; /* caller (bedpy) frees */
}

static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static void parse_query_str(const char *query, const char *key, char *out, size_t out_size) {
    if (out == NULL || out_size == 0) return;
    out[0] = '\0';
    if (query == NULL || key == NULL) return;
    size_t klen = strlen(key);
    const char *p = query;
    while (*p != '\0') {
        if (strncmp(p, key, klen) == 0 && p[klen] == '=') {
            const char *v = p + klen + 1;
            size_t o = 0;
            while (*v != '\0' && *v != '&' && o + 1 < out_size) {
                if (*v == '+') {
                    out[o++] = ' ';
                    v++;
                } else if (*v == '%' && v[1] != '\0' && v[2] != '\0') {
                    int hi = hex_val(v[1]);
                    int lo = hex_val(v[2]);
                    if (hi >= 0 && lo >= 0) {
                        out[o++] = (char)((hi << 4) | lo);
                        v += 3;
                    } else {
                        out[o++] = *v++;
                    }
                } else {
                    out[o++] = *v++;
                }
            }
            out[o] = '\0';
            return;
        }
        const char *amp = strchr(p, '&');
        if (amp == NULL) break;
        p = amp + 1;
    }
}

static void sanitize_py_filename(const char *raw, char *out, size_t out_size) {
    if (out == NULL || out_size == 0) return;
    const char *base = (raw != NULL) ? raw : "script.py";
    const char *slash = strrchr(base, '/');
    if (slash != NULL) base = slash + 1;
    const char *bslash = strrchr(base, '\\');
    if (bslash != NULL) base = bslash + 1;

    size_t o = 0;
    for (size_t i = 0; base[i] != '\0' && o + 1 < out_size; i++) {
        unsigned char c = (unsigned char)base[i];
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
            (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-') {
            out[o++] = (char)c;
        }
    }
    out[o] = '\0';
    if (o == 0) {
        snprintf(out, out_size, "script.py");
    }
}

static void serialize_python_state(nethat_server_t *server,
                                   uint64_t since_seq,
                                   int include_script,
                                   strbuf_t *sb) {
    char filename[128];
    bedpy_get_filename(server->py, filename, sizeof(filename));

    bedpy_console_line_t lines[BEDPY_CONSOLE_MAX];
    size_t n = bedpy_read_console(server->py, since_seq, lines, BEDPY_CONSOLE_MAX);
    sb_append_fmt(sb, "{\"active\":%s,\"filename\":",
                  bedpy_is_active(server->py) ? "true" : "false");
    sb_append_json_str(sb, filename);
    if (include_script) {
        char *script = calloc(131072, 1);
        if (script != NULL) {
            bedpy_get_script(server->py, script, 131072);
            sb_append_str(sb, ",\"script\":");
            sb_append_json_str(sb, script);
            free(script);
        }
    }
    sb_append_str(sb, ",\"console\":[");
    for (size_t i = 0; i < n; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_fmt(sb, "{\"seq\":%llu,\"level\":", (unsigned long long)lines[i].seq);
        sb_append_json_str(sb, lines[i].level);
        sb_append_str(sb, ",\"text\":");
        sb_append_json_str(sb, lines[i].text);
        sb_append_char(sb, '}');
    }
    sb_append_str(sb, "]}");
}

static void serialize_python_instances(nethat_server_t *server, strbuf_t *sb) {
    bedpy_inst_info_t infos[BEDPY_MAX_INSTANCES];
    size_t n = bedpy_inst_list(server->py, infos, BEDPY_MAX_INSTANCES);
    sb_append_char(sb, '[');
    for (size_t i = 0; i < n; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_fmt(sb, "{\"id\":%u,\"active\":%s,\"name\":",
                      (unsigned)infos[i].id,
                      infos[i].active ? "true" : "false");
        sb_append_json_str(sb, infos[i].name);
        sb_append_str(sb, ",\"filename\":");
        sb_append_json_str(sb, infos[i].filename);
        sb_append_char(sb, '}');
    }
    sb_append_char(sb, ']');
}

static void serialize_python_inst_state(nethat_server_t *server,
                                        uint32_t inst_id,
                                        uint64_t since_seq,
                                        int include_script,
                                        strbuf_t *sb) {
    bedpy_inst_info_t info;
    if (bedpy_inst_get_info(server->py, inst_id, &info) != 0) {
        sb_append_str(sb, "{\"id\":0,\"active\":false,\"name\":\"\",\"filename\":\"\",\"console\":[],\"instances\":");
        serialize_python_instances(server, sb);
        sb_append_char(sb, '}');
        return;
    }

    bedpy_console_line_t lines[BEDPY_CONSOLE_MAX];
    size_t n = bedpy_inst_read_console(server->py, info.id, since_seq, lines, BEDPY_CONSOLE_MAX);
    sb_append_fmt(sb, "{\"id\":%u,\"active\":%s,\"name\":",
                  (unsigned)info.id, info.active ? "true" : "false");
    sb_append_json_str(sb, info.name);
    sb_append_str(sb, ",\"filename\":");
    sb_append_json_str(sb, info.filename);
    if (include_script) {
        char *script = calloc(131072, 1);
        if (script != NULL) {
            bedpy_inst_get_script(server->py, info.id, script, 131072);
            sb_append_str(sb, ",\"script\":");
            sb_append_json_str(sb, script);
            free(script);
        }
    }
    sb_append_str(sb, ",\"console\":[");
    for (size_t i = 0; i < n; i++) {
        if (i > 0) sb_append_char(sb, ',');
        sb_append_fmt(sb, "{\"seq\":%llu,\"level\":", (unsigned long long)lines[i].seq);
        sb_append_json_str(sb, lines[i].level);
        sb_append_str(sb, ",\"text\":");
        sb_append_json_str(sb, lines[i].text);
        sb_append_char(sb, '}');
    }
    sb_append_str(sb, "],\"instances\":");
    serialize_python_instances(server, sb);
    sb_append_char(sb, '}');
}

static void handle_python_load(int fd, nethat_server_t *server, const char *body) {
    char *script = calloc(131072, 1);
    if (script == NULL) {
        send_json_error(fd, 500, "Internal Server Error", "out of memory");
        return;
    }
    int id = 0;
    json_get_int(body, "id", &id);
    char raw_name[128];
    char clean_name[128];
    raw_name[0] = '\0';
    json_get_string(body, "filename", raw_name, sizeof(raw_name));
    sanitize_py_filename(raw_name, clean_name, sizeof(clean_name));
    json_get_string(body, "script", script, 131072);

    char errbuf[512];
    int rc = bedpy_inst_load_script(server->py, (uint32_t)(id > 0 ? id : 0),
                                    script, clean_name, errbuf, sizeof(errbuf));
    free(script);

    strbuf_t sb;
    sb_init(&sb);
    sb_append_fmt(&sb, "{\"ok\":%s,\"error\":", (rc == 0) ? "true" : "false");
    sb_append_json_str(&sb, (rc == 0) ? "" : errbuf);
    sb_append_str(&sb, ",\"state\":");
    serialize_python_inst_state(server, (uint32_t)(id > 0 ? id : 0), 0, 0, &sb);
    sb_append_char(&sb, '}');
    send_json(fd, (rc == 0) ? 200 : 400, (rc == 0) ? "OK" : "Bad Request", &sb);
    sb_free(&sb);
}

static void handle_python_upload(int fd,
                                 nethat_server_t *server,
                                 const char *query,
                                 const char *body) {
    char raw_name[128];
    char clean_name[128];
    parse_query_str(query, "filename", raw_name, sizeof(raw_name));
    sanitize_py_filename(raw_name, clean_name, sizeof(clean_name));

    const char *src = (body != NULL) ? body : "";
    char errbuf[512];
    int rc = bedpy_load_script(server->py, src, clean_name, errbuf, sizeof(errbuf));

    strbuf_t sb;
    sb_init(&sb);
    sb_append_fmt(&sb, "{\"ok\":%s,\"filename\":", (rc == 0) ? "true" : "false");
    sb_append_json_str(&sb, clean_name);
    sb_append_str(&sb, ",\"error\":");
    sb_append_json_str(&sb, (rc == 0) ? "" : errbuf);
    sb_append_str(&sb, ",\"state\":");
    serialize_python_state(server, 0, 1, &sb);
    sb_append_char(&sb, '}');
    send_json(fd, (rc == 0) ? 200 : 400, (rc == 0) ? "OK" : "Bad Request", &sb);
    sb_free(&sb);
}

static void handle_python_exec(int fd, nethat_server_t *server, const char *body) {
    int id = 0;
    json_get_int(body, "id", &id);
    char input[1024];
    input[0] = '\0';
    json_get_string(body, "input", input, sizeof(input));
    char errbuf[512];
    int rc = bedpy_inst_eval(server->py, (uint32_t)(id > 0 ? id : 0), input, errbuf, sizeof(errbuf));

    strbuf_t sb;
    sb_init(&sb);
    sb_append_fmt(&sb, "{\"ok\":%s,\"error\":", (rc == 0) ? "true" : "false");
    sb_append_json_str(&sb, (rc == 0) ? "" : errbuf);
    sb_append_str(&sb, ",\"state\":");
    serialize_python_inst_state(server, (uint32_t)(id > 0 ? id : 0), 0, 0, &sb);
    sb_append_char(&sb, '}');
    send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static void handle_viface_delete(int fd, viface_mgr_t *vm, const char *body) {
    char name[24];
    name[0] = '\0';
    json_get_string(body, "name", name, sizeof(name));

    char errbuf[BEDROCK_ERRBUF_SIZE];
    if (viface_mgr_delete(vm, name, errbuf, sizeof(errbuf)) != 0) {
        send_json_error(fd, 400, "Bad Request", errbuf);
        return;
    }

    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"ok\":true,\"state\":");
    viface_mgr_serialize_json(vm, &sb);
    sb_append_char(&sb, '}');
    send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static void extract_query_param_decoded(const char *query, const char *key, char *out, size_t out_size) {
    out[0] = '\0';
    if (query == NULL || key == NULL || out_size == 0) return;
    size_t klen = strlen(key);
    const char *p = query;
    while (*p != '\0') {
        if ((p == query || p[-1] == '&') && strncmp(p, key, klen) == 0 && p[klen] == '=') {
            const char *v = p + klen + 1;
            size_t o = 0;
            while (*v != '\0' && *v != '&' && o + 1 < out_size) {
                if (*v == '%' && v[1] != '\0' && v[2] != '\0') {
                    char hex[3] = { v[1], v[2], '\0' };
                    char *end = NULL;
                    long ch = strtol(hex, &end, 16);
                    if (end == hex + 2) {
                        out[o++] = (char)ch;
                        v += 3;
                        continue;
                    }
                } else if (*v == '+') {
                    out[o++] = ' ';
                    v++;
                    continue;
                }
                out[o++] = *v++;
            }
            out[o] = '\0';
            return;
        }
        p++;
    }
}

static uint64_t parse_query_u64(const char *query, const char *key, uint64_t fallback) {
    if (query == NULL) {
        return fallback;
    }
    size_t klen = strlen(key);
    const char *p = query;
    while (*p != '\0') {
        if (strncmp(p, key, klen) == 0 && p[klen] == '=') {
            return (uint64_t)strtoull(p + klen + 1, NULL, 10);
        }
        const char *amp = strchr(p, '&');
        if (amp == NULL) {
            break;
        }
        p = amp + 1;
    }
    return fallback;
}

static void handle_sse_stream(int fd, nethat_server_t *server, const char *query) {
    const char *sse_hdr =
        "HTTP/1.1 200 OK\r\n"
        "Content-Type: text/event-stream; charset=utf-8\r\n"
        "Cache-Control: no-cache\r\n"
        "Connection: keep-alive\r\n"
        "X-Accel-Buffering: no\r\n"
        "\r\n";
    if (send_all(fd, sse_hdr, strlen(sse_hdr)) != 0) {
        return;
    }

    capture_mgr_t *mgr = &server->mgr;
    uint64_t last_id = parse_query_u64(query, "since", 0);

    strbuf_t sb;
    sb_init(&sb);

    /* Send initial stats snapshot right away. */
    sb_append_str(&sb, "event: stats\ndata: ");
    capture_mgr_serialize_stats_json(mgr, &sb);
    sb_append_str(&sb, "\n\n");
    if (send_all(fd, sb.data, sb.len) != 0) {
        sb_free(&sb);
        return;
    }

    struct timeval tv;
    gettimeofday(&tv, NULL);
    uint64_t last_stats_us = (uint64_t)tv.tv_sec * 1000000ULL + (uint64_t)tv.tv_usec;

    while (!server->stop_flag) {
        sb_free(&sb);
        sb_init(&sb);

        /* Collect up to 64 new packets per flush without holding the lock during send(). */
        int sent_any = 0;
        pthread_mutex_lock(&mgr->lock);

        uint64_t newest = mgr->next_id - 1;
        if (newest < last_id) {
            /* Stats were cleared/restarted — reset cursor. */
            last_id = 0;
        }

        if (mgr->ring_count > 0 && newest > last_id) {
            uint64_t oldest = (newest >= mgr->ring_count) ? (newest - mgr->ring_count + 1) : 1;
            uint64_t start = (last_id + 1 > oldest) ? (last_id + 1) : oldest;
            size_t batch = 0;
            for (uint64_t id = start; id <= newest && batch < 32; id++, batch++) {
                size_t idx = (size_t)((id - 1) % NH_RING_SIZE);
                sb_append_fmt(&sb, "id: %llu\nevent: packet\ndata: ", (unsigned long long)id);
                serialize_stored_packet_json(&mgr->ring[idx], &sb);
                sb_append_str(&sb, "\n\n");
                last_id = id;
                sent_any = 1;
            }
        }

        if (!sent_any && !server->stop_flag) {
            struct timespec ts;
            gettimeofday(&tv, NULL);
            ts.tv_sec = tv.tv_sec;
            ts.tv_nsec = (long)tv.tv_usec * 1000L + 500000000L; /* 500ms */
            if (ts.tv_nsec >= 1000000000L) {
                ts.tv_sec += 1;
                ts.tv_nsec -= 1000000000L;
            }
            pthread_cond_timedwait(&mgr->cond, &mgr->lock, &ts);
        }

        pthread_mutex_unlock(&mgr->lock);

        if (server->stop_flag) {
            break;
        }

        if (sent_any && sb.len > 0) {
            if (send_all(fd, sb.data, sb.len) != 0) {
                break;
            }
        }

        gettimeofday(&tv, NULL);
        uint64_t now = (uint64_t)tv.tv_sec * 1000000ULL + (uint64_t)tv.tv_usec;
        if (now - last_stats_us >= 1000000ULL) {
            last_stats_us = now;
            sb_free(&sb);
            sb_init(&sb);
            sb_append_str(&sb, "event: stats\ndata: ");
            capture_mgr_serialize_stats_json(mgr, &sb);
            sb_append_str(&sb, "\n\n");
            if (send_all(fd, sb.data, sb.len) != 0) {
                break;
            }
        } else if (!sent_any) {
            const char *ping = ": keepalive\n\n";
            if (send_all(fd, ping, strlen(ping)) != 0) {
                break;
            }
        }
    }

    sb_free(&sb);
}

static size_t parse_content_length(const char *headers) {
    const char *p = headers;
    while (*p != '\0') {
        if (strncasecmp(p, "Content-Length:", 15) == 0) {
            return (size_t)strtoull(p + 15, NULL, 10);
        }
        const char *nl = strchr(p, '\n');
        if (nl == NULL) break;
        p = nl + 1;
    }
    return 0;
}

static int read_http_request(int fd,
                             char *method, size_t method_sz,
                             char *target, size_t target_sz,
                             char **out_body,
                             size_t *out_body_len) {
    *out_body = NULL;
    if (out_body_len) *out_body_len = 0;
    char buf[NH_MAX_REQ_HEADER];
    size_t total = 0;
    char *hdr_end = NULL;

    while (total + 1 < sizeof(buf)) {
        ssize_t n = recv(fd, buf + total, sizeof(buf) - 1 - total, 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (n == 0) return -1;
        total += (size_t)n;
        buf[total] = '\0';
        hdr_end = strstr(buf, "\r\n\r\n");
        if (hdr_end != NULL) {
            break;
        }
    }
    if (hdr_end == NULL) {
        return -1;
    }

    /* Parse request line: METHOD /path?query HTTP/1.1 */
    char *line_end = strstr(buf, "\r\n");
    if (line_end == NULL) {
        return -1;
    }
    *line_end = '\0';

    char *sp1 = strchr(buf, ' ');
    if (sp1 == NULL) return -1;
    *sp1 = '\0';
    char *sp2 = strchr(sp1 + 1, ' ');
    if (sp2 == NULL) return -1;
    *sp2 = '\0';

    if (strlen(buf) >= method_sz || strlen(sp1 + 1) >= target_sz) {
        return -1;
    }
    memcpy(method, buf, strlen(buf) + 1);
    memcpy(target, sp1 + 1, strlen(sp1 + 1) + 1);

    *hdr_end = '\0';
    size_t content_len = parse_content_length(line_end + 2);
    if (content_len > NH_MAX_REQ_BODY) {
        return -1;
    }

    char *body_start = hdr_end + 4;
    size_t already = total - (size_t)(body_start - buf);

    char *body = calloc(content_len + 1, 1);
    if (body == NULL) {
        return -1;
    }
    size_t to_copy = (already < content_len) ? already : content_len;
    if (to_copy > 0) {
        memcpy(body, body_start, to_copy);
    }

    size_t got = to_copy;
    while (got < content_len) {
        ssize_t n = recv(fd, body + got, content_len - got, 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            free(body);
            return -1;
        }
        if (n == 0) break;
        got += (size_t)n;
    }
    body[got] = '\0';
    *out_body = body;
    if (out_body_len) *out_body_len = got;
    return 0;
}

static void *conn_thread_main(void *arg) {
    conn_task_t *task = (conn_task_t *)arg;
    nethat_server_t *server = task->server;
    int fd = task->fd;
    free(task);

    struct timeval tv;
    tv.tv_sec = 5;
    tv.tv_usec = 0;
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

    char method[16];
    char target[1024];
    char *body = NULL;
    size_t body_len = 0;

    if (read_http_request(fd, method, sizeof(method), target, sizeof(target), &body, &body_len) != 0) {
        close(fd);
        return NULL;
    }

    char *query = strchr(target, '?');
    if (query != NULL) {
        *query = '\0';
        query++;
    }

    if (handle_terminal_route(fd, method, target, query, body, body_len,
                              &server->alpine, &server->pty, &server->mgr,
                              &server->stop_flag)) {
        /* handled */
    } else if (handle_inject_route(fd, method, target, query, body,
                                   &server->inject, &server->bedins_lock, &server->bedins)) {
        /* handled */
    } else if (strcmp(method, "GET") == 0 &&
               (strcmp(target, "/") == 0 || strcmp(target, "/index.html") == 0)) {
        serve_static_file(fd, server->cfg.web_dir, "index.html");
    } else if (strcmp(method, "GET") == 0 && strncmp(target, "/api/", 5) != 0) {
        serve_static_file(fd, server->cfg.web_dir, target);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/python") == 0) {
        uint32_t id = (uint32_t)parse_query_u64(query, "id", 0);
        uint64_t since = parse_query_u64(query, "since", 0);
        uint64_t inc_s = parse_query_u64(query, "include_script", 0);
        strbuf_t sb;
        sb_init(&sb);
        serialize_python_inst_state(server, id, since, (inc_s != 0), &sb);
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/python/instances") == 0) {
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"instances\":");
        serialize_python_instances(server, &sb);
        sb_append_char(&sb, '}');
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/python/instances") == 0) {
        char name[48];
        name[0] = '\0';
        json_get_string(body, "name", name, sizeof(name));
        uint32_t new_id = bedpy_inst_create(server->py, name);
        if (new_id == 0) {
            send_json_error(fd, 409, "Conflict", "maximum number of Bedpy instances reached");
        } else {
            strbuf_t sb;
            sb_init(&sb);
            sb_append_str(&sb, "{\"ok\":true,\"state\":");
            serialize_python_inst_state(server, new_id, 0, 1, &sb);
            sb_append_char(&sb, '}');
            send_json(fd, 200, "OK", &sb);
            sb_free(&sb);
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/python/close") == 0) {
        int id = 0;
        json_get_int(body, "id", &id);
        if (id > 0) bedpy_inst_close(server->py, (uint32_t)id);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"ok\":true,\"instances\":");
        serialize_python_instances(server, &sb);
        sb_append_char(&sb, '}');
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/python/rename") == 0) {
        int id = 0;
        char name[48];
        name[0] = '\0';
        json_get_int(body, "id", &id);
        json_get_string(body, "name", name, sizeof(name));
        bedpy_inst_rename(server->py, (uint32_t)(id > 0 ? id : 0), name);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"ok\":true,\"instances\":");
        serialize_python_instances(server, &sb);
        sb_append_char(&sb, '}');
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/python/load") == 0) {
        handle_python_load(fd, server, body);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/python/upload") == 0) {
        handle_python_upload(fd, server, query, body);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/python/stop") == 0) {
        int id = 0;
        json_get_int(body, "id", &id);
        bedpy_inst_stop(server->py, (uint32_t)(id > 0 ? id : 0));
        strbuf_t sb;
        sb_init(&sb);
        serialize_python_inst_state(server, (uint32_t)(id > 0 ? id : 0), 0, 0, &sb);
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/python/exec") == 0) {
        handle_python_exec(fd, server, body);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/python/clear") == 0) {
        int id = 0;
        json_get_int(body, "id", &id);
        bedpy_inst_clear_console(server->py, (uint32_t)(id > 0 ? id : 0));
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"ok\":true}");
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/bedins") == 0) {
        strbuf_t sb;
        sb_init(&sb);
        serialize_bedins_state(server, &sb);
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/bedins/load") == 0) {
        handle_bedins_load(fd, server, body);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/interfaces") == 0) {
        handle_get_interfaces(fd);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/interfaces/virtual") == 0) {
        strbuf_t sb;
        sb_init(&sb);
        viface_mgr_serialize_json(&server->vm, &sb);
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/interfaces/virtual") == 0) {
        handle_viface_create(fd, &server->vm, body);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/interfaces/delete") == 0) {
        handle_viface_delete(fd, &server->vm, body);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/interfaces/state") == 0) {
        char name[32] = "";
        int up = 1;
        json_get_string(body, "name", name, sizeof(name));
        json_get_int(body, "up", &up);
        char err[256] = "";
        if (viface_mgr_set_state(&server->vm, name, up, err, sizeof(err)) != 0) {
            send_json_error(fd, 400, "Bad Request", err);
        } else {
            strbuf_t sb; sb_init(&sb);
            sb_append_str(&sb, "{\"ok\":true}");
            send_json(fd, 200, "OK", &sb);
            sb_free(&sb);
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/interfaces/rename") == 0) {
        char old_n[32] = "", new_n[32] = "";
        json_get_string(body, "name", old_n, sizeof(old_n));
        json_get_string(body, "new_name", new_n, sizeof(new_n));
        char err[256] = "";
        if (viface_mgr_rename(&server->vm, old_n, new_n, err, sizeof(err)) != 0) {
            send_json_error(fd, 400, "Bad Request", err);
        } else {
            strbuf_t sb; sb_init(&sb);
            sb_append_str(&sb, "{\"ok\":true}");
            send_json(fd, 200, "OK", &sb);
            sb_free(&sb);
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/interfaces/channel") == 0) {
        char name[32] = "";
        int ch = 0;
        json_get_string(body, "name", name, sizeof(name));
        json_get_int(body, "channel", &ch);
        char err[256] = "";
        if (viface_mgr_set_channel(&server->vm, name, ch, err, sizeof(err)) != 0) {
            send_json_error(fd, 400, "Bad Request", err);
        } else {
            strbuf_t sb; sb_init(&sb);
            sb_append_str(&sb, "{\"ok\":true}");
            send_json(fd, 200, "OK", &sb);
            sb_free(&sb);
        }
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/interfaces/rfkill") == 0) {
        strbuf_t sb;
        sb_init(&sb);
        viface_mgr_serialize_rfkill_json(&sb);
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/interfaces/rfkill") == 0) {
        char rtarget[32] = "";
        int block = 0;
        if (json_get_string(body, "target", rtarget, sizeof(rtarget)) != 0 || !rtarget[0]) {
            int id_num = -1;
            if (json_get_int(body, "id", &id_num) == 0 && id_num >= 0) {
                snprintf(rtarget, sizeof(rtarget), "%d", id_num);
            }
        }
        json_get_int(body, "block", &block);
        char err[256] = "";
        if (viface_mgr_set_rfkill(rtarget, block, err, sizeof(err)) != 0) {
            send_json_error(fd, 400, "Bad Request", err);
        } else {
            strbuf_t sb; sb_init(&sb);
            sb_append_str(&sb, "{\"ok\":true}");
            send_json(fd, 200, "OK", &sb);
            sb_free(&sb);
        }
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/filters/presets") == 0) {
        handle_get_presets(fd);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/filter/validate") == 0) {
        handle_validate_filter(fd, body);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/status") == 0) {
        strbuf_t sb;
        sb_init(&sb);
        capture_mgr_serialize_status_json(&server->mgr, &sb);
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/stats") == 0) {
        strbuf_t sb;
        sb_init(&sb);
        capture_mgr_serialize_stats_json(&server->mgr, &sb);
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/packets") == 0) {
        uint64_t since = parse_query_u64(query, "since", 0);
        uint64_t limit = parse_query_u64(query, "limit", 200);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"packets\":");
        capture_mgr_serialize_packets_json(&server->mgr, since, (size_t)limit, &sb);
        sb_append_char(&sb, '}');
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/packets/page") == 0) {
        uint64_t offset = parse_query_u64(query, "offset", 0);
        uint64_t limit = parse_query_u64(query, "limit", 50);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"packets\":");
        char err[256] = "";
        if (capture_mgr_serialize_page_json(&server->mgr, offset, (size_t)limit, &sb, err, sizeof(err)) != 0) {
            sb_free(&sb);
            send_json_error(fd, 500, "Internal Server Error", err);
        } else {
            sb_append_char(&sb, '}');
            send_json(fd, 200, "OK", &sb);
            sb_free(&sb);
        }
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/capture/conversation") == 0) {
        char a[64] = "", b[64] = "";
        extract_query_param_decoded(query, "a", a, sizeof(a));
        extract_query_param_decoded(query, "b", b, sizeof(b));
        uint64_t limit = parse_query_u64(query, "limit", 300);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"packets\":");
        char err[256] = "";
        if (capture_mgr_serialize_conversation_json(&server->mgr, a, b, (size_t)limit, &sb, err, sizeof(err)) != 0) {
            sb_free(&sb);
            send_json_error(fd, 500, "Internal Server Error", err);
        } else {
            sb_append_char(&sb, '}');
            send_json(fd, 200, "OK", &sb);
            sb_free(&sb);
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/capture/save") == 0) {
        char path[256] = "";
        json_get_string(body, "path", path, sizeof(path));
        char err[256] = "";
        if (capture_mgr_save_pcap(&server->mgr, path, err, sizeof(err)) != 0) {
            send_json_error(fd, 400, "Bad Request", err);
        } else {
            strbuf_t sb; sb_init(&sb);
            sb_append_str(&sb, "{\"ok\":true,\"path\":");
            sb_append_json_str(&sb, path);
            sb_append_char(&sb, '}');
            send_json(fd, 200, "OK", &sb);
            sb_free(&sb);
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/capture/upload") == 0) {
        if (body == NULL || body_len < 24) {
            send_json_error(fd, 400, "Bad Request", "invalid or empty .pcap file");
        } else {
            char up_path[256];
            snprintf(up_path, sizeof(up_path), "/tmp/nethat_upload_%ld.pcap", (long)getpid());
            FILE *fp = fopen(up_path, "wb");
            if (!fp || fwrite(body, 1, body_len, fp) != body_len) {
                if (fp) fclose(fp);
                send_json_error(fd, 500, "Internal Server Error", "failed to write uploaded .pcap");
            } else {
                fclose(fp);
                char err[256] = "";
                if (capture_mgr_start(&server->mgr, up_path, 1, "", err, sizeof(err)) != 0) {
                    send_json_error(fd, 400, "Bad Request", err);
                } else {
                    strbuf_t sb; sb_init(&sb);
                    sb_append_str(&sb, "{\"ok\":true,\"path\":");
                    sb_append_json_str(&sb, up_path);
                    sb_append_str(&sb, ",\"status\":");
                    capture_mgr_serialize_status_json(&server->mgr, &sb);
                    sb_append_char(&sb, '}');
                    send_json(fd, 200, "OK", &sb);
                    sb_free(&sb);
                }
            }
        }
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/capture/download") == 0) {
        char src_path[256] = "";
        if (capture_mgr_get_pcap_path(&server->mgr, src_path, sizeof(src_path)) != 0) {
            send_json_error(fd, 404, "Not Found", "no recorded capture session yet");
        } else {
            FILE *fp = fopen(src_path, "rb");
            if (!fp) {
                send_json_error(fd, 404, "Not Found", "session pcap file missing");
            } else {
                fseek(fp, 0, SEEK_END);
                long sz = ftell(fp);
                fseek(fp, 0, SEEK_SET);
                if (sz < 0) sz = 0;
                char *buf = malloc((size_t)sz + 1);
                size_t rd = (buf && sz > 0) ? fread(buf, 1, (size_t)sz, fp) : 0;
                fclose(fp);
                if (buf) {
                    send_response(fd, 200, "OK", "application/vnd.tcpdump.pcap", buf, rd);
                    free(buf);
                } else {
                    send_json_error(fd, 500, "Internal Server Error", "out of memory");
                }
            }
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/capture/start") == 0) {
        handle_capture_start(fd, &server->mgr, body);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/capture/stop") == 0) {
        capture_mgr_stop(&server->mgr);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"ok\":true,\"status\":");
        capture_mgr_serialize_status_json(&server->mgr, &sb);
        sb_append_char(&sb, '}');
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/capture/filter") == 0) {
        handle_capture_apply_filter(fd, &server->mgr, body);
    } else if (strcmp(method, "POST") == 0 && strcmp(target, "/api/capture/clear") == 0) {
        capture_mgr_clear(&server->mgr);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"ok\":true}");
        send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
    } else if (strcmp(method, "GET") == 0 && strcmp(target, "/api/stream") == 0) {
        handle_sse_stream(fd, server, query);
    } else {
        send_json_error(fd, 404, "Not Found", "endpoint not found");
    }

    free(body);
    close(fd);
    return NULL;
}

int nethat_server_create(const nethat_server_config_t *config,
                         nethat_server_t **out_server,
                         char *errbuf,
                         size_t errbuf_size) {
    if (out_server == NULL) {
        if (errbuf != NULL && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size, "out_server must not be NULL");
        }
        return -1;
    }
    *out_server = NULL;

    nethat_server_config_t cfg = (config != NULL) ? *config : nethat_server_config_default();
    if (cfg.host[0] == '\0') {
        snprintf(cfg.host, sizeof(cfg.host), "%s", NETHAT_DEFAULT_HOST);
    }
    if (cfg.port == 0) {
        cfg.port = NETHAT_DEFAULT_PORT;
    }
    if (cfg.web_dir[0] == '\0') {
        snprintf(cfg.web_dir, sizeof(cfg.web_dir), "%s", NETHAT_DEFAULT_WEB_DIR);
    }

    /* Ignore SIGPIPE so closed browser tabs never terminate the server. */
    signal(SIGPIPE, SIG_IGN);

    char port_str[16];
    snprintf(port_str, sizeof(port_str), "%u", (unsigned)cfg.port);

    struct addrinfo hints;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_flags = AI_PASSIVE;

    struct addrinfo *res = NULL;
    int gai = getaddrinfo(cfg.host, port_str, &hints, &res);
    if (gai != 0) {
        if (errbuf != NULL && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size, "invalid bind address '%s': %s",
                     cfg.host, gai_strerror(gai));
        }
        return -1;
    }

    int fd = -1;
    for (struct addrinfo *ai = res; ai != NULL; ai = ai->ai_next) {
        fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (fd < 0) continue;

        int yes = 1;
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

        if (bind(fd, ai->ai_addr, ai->ai_addrlen) == 0 && listen(fd, 32) == 0) {
            break;
        }
        close(fd);
        fd = -1;
    }
    freeaddrinfo(res);

    if (fd < 0) {
        if (errbuf != NULL && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size, "failed to bind %s:%u: %s",
                     cfg.host, (unsigned)cfg.port, strerror(errno));
        }
        return -1;
    }

    nethat_server_t *server = calloc(1, sizeof(*server));
    if (server == NULL) {
        close(fd);
        if (errbuf != NULL && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size, "out of memory");
        }
        return -1;
    }

    if (capture_mgr_init(&server->mgr) != 0) {
        close(fd);
        free(server);
        if (errbuf != NULL && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size, "failed to initialize capture manager");
        }
        return -1;
    }
    if (viface_mgr_init(&server->vm) != 0) {
        capture_mgr_destroy(&server->mgr);
        close(fd);
        free(server);
        if (errbuf != NULL && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size, "failed to initialize virtual interface manager");
        }
        return -1;
    }
    pthread_mutex_init(&server->bedins_lock, NULL);
    server->bedins = bedins_create();
    if (server->bedins != NULL) {
        char berr[128];
        char bpath[600] = "trs_lib";
        if (access(bpath, R_OK) != 0) {
            char exe[512];
            ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
            if (n > 0) {
                exe[n] = '\0';
                char *slash = strrchr(exe, '/');
                if (slash) {
                    *slash = '\0';
                    snprintf(bpath, sizeof(bpath), "%s/../trs_lib", exe);
                    if (access(bpath, R_OK) != 0) {
                        snprintf(bpath, sizeof(bpath), "%s/trs_lib", exe);
                    }
                }
            }
        }
        if (bedins_add_dir(server->bedins, bpath, berr, sizeof(berr)) >= 0) {
            snprintf(server->bedins_path, sizeof(server->bedins_path), "%s", bpath);
        }
    }
    server->py = bedpy_create();
    bedpy_set_stats_cb(server->py, py_stats_callback, &server->mgr);
    server->mgr.bedins_lock = &server->bedins_lock;
    server->mgr.bedins_ref = &server->bedins;
    server->mgr.py = server->py;

    char api_url[128];
    const char *url_host = (strcmp(cfg.host, "0.0.0.0") == 0 || strcmp(cfg.host, "::") == 0)
                               ? "127.0.0.1"
                               : cfg.host;
    snprintf(api_url, sizeof(api_url), "http://%s:%u", url_host, (unsigned)cfg.port);
    alpine_mgr_init(&server->alpine, NULL, api_url);
    pty_mgr_init(&server->pty, &server->alpine);
    inject_mgr_init(&server->inject, &server->bedins_lock, &server->bedins);

    server->cfg = cfg;
    server->listen_fd = fd;
    server->bound_port = cfg.port;
    *out_server = server;
    return 0;
}

uint16_t nethat_server_port(const nethat_server_t *server) {
    return (server != NULL) ? server->bound_port : 0;
}

const char *nethat_server_host(const nethat_server_t *server) {
    return (server != NULL) ? server->cfg.host : NULL;
}

int nethat_server_run(nethat_server_t *server) {
    if (server == NULL || server->listen_fd < 0) {
        return -1;
    }

    while (!server->stop_flag) {
        struct pollfd pfd;
        pfd.fd = server->listen_fd;
        pfd.events = POLLIN;
        pfd.revents = 0;

        int prc = poll(&pfd, 1, 250);
        if (prc < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (prc == 0 || (pfd.revents & POLLIN) == 0) {
            continue;
        }

        int client_fd = accept(server->listen_fd, NULL, NULL);
        if (client_fd < 0) {
            if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
            return -1;
        }

        conn_task_t *task = malloc(sizeof(*task));
        if (task == NULL) {
            close(client_fd);
            continue;
        }
        task->server = server;
        task->fd = client_fd;

        pthread_t th;
        if (pthread_create(&th, NULL, conn_thread_main, task) == 0) {
            pthread_detach(th);
        } else {
            free(task);
            close(client_fd);
        }
    }

    return 0;
}

void nethat_server_stop(nethat_server_t *server) {
    if (server == NULL) {
        return;
    }
    server->stop_flag = 1;
    pthread_cond_broadcast(&server->mgr.cond);
}

void nethat_server_destroy(nethat_server_t *server) {
    if (server == NULL) {
        return;
    }
    nethat_server_stop(server);
    inject_mgr_destroy(&server->inject);
    pty_mgr_destroy(&server->pty);
    alpine_mgr_destroy(&server->alpine);
    capture_mgr_destroy(&server->mgr);
    viface_mgr_destroy(&server->vm);
    bedpy_destroy(server->py);
    bedins_destroy(server->bedins);
    pthread_mutex_destroy(&server->bedins_lock);
    if (server->listen_fd >= 0) {
        close(server->listen_fd);
    }
    free(server);
}
