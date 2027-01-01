#define _DEFAULT_SOURCE

#include "server_internal.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>

static const char k_b64_enc[] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static size_t b64_encode(const uint8_t *in, size_t len, char *out) {
    size_t i = 0, o = 0;
    while (i + 2 < len) {
        uint32_t v = ((uint32_t)in[i] << 16) | ((uint32_t)in[i + 1] << 8) | in[i + 2];
        out[o++] = k_b64_enc[(v >> 18) & 0x3f];
        out[o++] = k_b64_enc[(v >> 12) & 0x3f];
        out[o++] = k_b64_enc[(v >> 6) & 0x3f];
        out[o++] = k_b64_enc[v & 0x3f];
        i += 3;
    }
    if (i < len) {
        uint32_t v = (uint32_t)in[i] << 16;
        if (i + 1 < len) v |= (uint32_t)in[i + 1] << 8;
        out[o++] = k_b64_enc[(v >> 18) & 0x3f];
        out[o++] = k_b64_enc[(v >> 12) & 0x3f];
        out[o++] = (i + 1 < len) ? k_b64_enc[(v >> 6) & 0x3f] : '=';
        out[o++] = '=';
    }
    out[o] = '\0';
    return o;
}

static int b64_val(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

static size_t b64_decode(const char *in, uint8_t *out, size_t max_out) {
    size_t o = 0;
    int vals[4];
    int n = 0;
    for (const char *p = in; *p != '\0'; p++) {
        if (*p == '=') {
            if (n >= 2 && o < max_out) out[o++] = (uint8_t)((vals[0] << 2) | (vals[1] >> 4));
            if (n >= 3 && o < max_out && p[-1] != '=') {
                out[o++] = (uint8_t)(((vals[1] & 0xf) << 4) | (vals[2] >> 2));
            }
            break;
        }
        int v = b64_val(*p);
        if (v < 0) continue;
        vals[n++] = v;
        if (n == 4) {
            if (o + 3 > max_out) break;
            out[o++] = (uint8_t)((vals[0] << 2) | (vals[1] >> 4));
            out[o++] = (uint8_t)(((vals[1] & 0xf) << 4) | (vals[2] >> 2));
            out[o++] = (uint8_t)(((vals[2] & 0x3) << 6) | vals[3]);
            n = 0;
        }
    }
    return o;
}

static uint64_t query_u64(const char *query, const char *key, uint64_t def) {
    if (query == NULL || key == NULL) return def;
    char needle[64];
    snprintf(needle, sizeof(needle), "%s=", key);
    const char *p = strstr(query, needle);
    if (p == NULL) return def;
    if (p != query && p[-1] != '&') return def;
    return (uint64_t)strtoull(p + strlen(needle), NULL, 10);
}

static void send_terminal_status(int fd, alpine_mgr_t *alpine, pty_mgr_t *pty, uint32_t focus_id) {
    pty_session_t *s = pty_mgr_find(pty, focus_id);
    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"ok\":true,\"alpine\":");
    alpine_mgr_serialize_json(alpine, &sb);
    sb_append_str(&sb, ",\"pty\":");
    pty_mgr_serialize_session_json(s, &sb);
    sb_append_str(&sb, ",\"sessions\":");
    pty_mgr_serialize_sessions_json(pty, &sb);
    sb_append_char(&sb, '}');
    nh_send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

static void handle_terminal_stream(int fd,
                                   const char *query,
                                   pty_mgr_t *pty,
                                   const volatile sig_atomic_t *stop_flag) {
    uint32_t sid = (uint32_t)query_u64(query, "id", 0);
    pty_session_t *s = pty_mgr_find(pty, sid);
    if (s == NULL) {
        nh_send_json_error(fd, 404, "Not Found", "terminal session not found");
        return;
    }

    const char *hdr =
        "HTTP/1.1 200 OK\r\n"
        "Content-Type: text/event-stream; charset=utf-8\r\n"
        "Cache-Control: no-cache\r\n"
        "Connection: close\r\n"
        "X-Accel-Buffering: no\r\n"
        "\r\n";
    if (nh_send_all(fd, hdr, strlen(hdr)) != 0) return;

    uint64_t cursor = query_u64(query, "since", 0);
    int last_running = -1;
    uint8_t chunk[8192];
    char b64[12000];
    strbuf_t sb;
    sb_init(&sb);

    while (!(*stop_flag)) {
        /* Re-verify session wasn't closed/freed before locking it. */
        if (pty_mgr_find(pty, s->id) == NULL) {
            const char *gone = "event: closed\ndata: {}\n\n";
            nh_send_all(fd, gone, strlen(gone));
            break;
        }

        struct timespec ts;
        clock_gettime(CLOCK_REALTIME, &ts);
        ts.tv_nsec += 120000000L;
        if (ts.tv_nsec >= 1000000000L) {
            ts.tv_sec += 1;
            ts.tv_nsec -= 1000000000L;
        }

        pthread_mutex_lock(&s->lock);
        if (cursor < s->min_seq) cursor = s->min_seq;
        if (cursor > s->write_seq) cursor = 0;

        if (cursor == s->write_seq && s->running == last_running && !s->stop_req) {
            pthread_cond_timedwait(&s->cond, &s->lock, &ts);
            if (cursor < s->min_seq) cursor = s->min_seq;
            if (cursor > s->write_seq) cursor = 0;
        }

        size_t avail = (size_t)(s->write_seq - cursor);
        if (avail > sizeof(chunk)) avail = sizeof(chunk);
        for (size_t i = 0; i < avail; i++) {
            chunk[i] = s->buf[(size_t)((cursor + i) % NH_PTY_BUF_SIZE)];
        }
        cursor += avail;
        int running = s->running;
        int exit_code = s->exit_code;
        int stop_req = s->stop_req;
        uint32_t cur_id = s->id;
        pthread_mutex_unlock(&s->lock);

        if (avail > 0) {
            b64_encode(chunk, avail, b64);
            sb.len = 0;
            if (sb.data) sb.data[0] = '\0';
            sb_append_fmt(&sb, "event: output\ndata: {\"id\":%u,\"seq\":%llu,\"b64\":\"%s\"}\n\n",
                          (unsigned)cur_id, (unsigned long long)cursor, b64);
            if (nh_send_all(fd, sb.data, sb.len) != 0) break;
        } else if (running != last_running) {
            sb.len = 0;
            if (sb.data) sb.data[0] = '\0';
            sb_append_fmt(&sb, "event: state\ndata: {\"id\":%u,\"running\":%s,\"exit_code\":%d}\n\n",
                          (unsigned)cur_id, running ? "true" : "false", exit_code);
            if (nh_send_all(fd, sb.data, sb.len) != 0) break;
            last_running = running;
        } else if (stop_req) {
            break;
        } else {
            const char *ping = ": ping\n\n";
            if (nh_send_all(fd, ping, strlen(ping)) != 0) break;
        }
        last_running = running;
    }

    sb_free(&sb);
}

static void query_str(const char *query, const char *key, char *out, size_t out_sz) {
    out[0] = '\0';
    if (!query || !key) return;
    size_t klen = strlen(key);
    const char *p = query;
    while (*p) {
        if (strncmp(p, key, klen) == 0 && p[klen] == '=') {
            const char *v = p + klen + 1;
            size_t i = 0;
            while (*v && *v != '&' && i + 1 < out_sz) {
                if (*v == '%' && v[1] && v[2]) {
                    char hex[3] = { v[1], v[2], '\0' };
                    out[i++] = (char)strtol(hex, NULL, 16);
                    v += 3;
                } else if (*v == '+') {
                    out[i++] = ' ';
                    v++;
                } else {
                    out[i++] = *v++;
                }
            }
            out[i] = '\0';
            return;
        }
        p = strchr(p, '&');
        if (!p) break;
        p++;
    }
}

int handle_terminal_route(int fd,
                          const char *method,
                          const char *target,
                          const char *query,
                          const char *body,
                          size_t body_len,
                          alpine_mgr_t *alpine,
                          pty_mgr_t *pty,
                          capture_mgr_t *mgr,
                          const volatile sig_atomic_t *stop_flag) {
    if (strncmp(target, "/api/terminal", 13) != 0) {
        return 0;
    }

    if (strcmp(method, "GET") == 0 &&
        (strcmp(target, "/api/terminal/status") == 0 || strcmp(target, "/api/terminal/sessions") == 0)) {
        uint32_t sid = (uint32_t)query_u64(query, "id", 0);
        send_terminal_status(fd, alpine, pty, sid);
        return 1;
    }
    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/terminal/alpine/bootstrap") == 0) {
        char errbuf[256];
        if (alpine_mgr_start_bootstrap(alpine, errbuf, sizeof(errbuf)) != 0) {
            nh_send_json_error(fd, 500, "Internal Server Error", errbuf);
        } else {
            send_terminal_status(fd, alpine, pty, 0);
        }
        return 1;
    }
    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/terminal/sync-packets") == 0) {
        alpine_mgr_sync_packets_file(alpine, mgr);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"ok\":true,\"path\":\"/nethat/packets/latest.json\"}");
        nh_send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
        return 1;
    }
    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/terminal/upload") == 0) {
        char req_path[256];
        query_str(query, "path", req_path, sizeof(req_path));
        if (req_path[0] == '\0') {
            nh_send_json_error(fd, 400, "Bad Request", "missing 'path' query parameter");
            return 1;
        }
        if (strstr(req_path, "..") != NULL) {
            nh_send_json_error(fd, 400, "Bad Request", "path traversal ('..') is not allowed");
            return 1;
        }
        char host_path[768];
        if (strncmp(req_path, "/workspace/", 11) == 0) {
            snprintf(host_path, sizeof(host_path), "%s/%s", alpine->workspace_dir, req_path + 11);
        } else if (req_path[0] == '/') {
            snprintf(host_path, sizeof(host_path), "%s%s", alpine->rootfs_dir, req_path);
        } else {
            snprintf(host_path, sizeof(host_path), "%s/%s", alpine->workspace_dir, req_path);
        }
        FILE *fp = fopen(host_path, "wb");
        if (!fp) {
            nh_send_json_error(fd, 400, "Bad Request", "cannot open destination path in Alpine filesystem (ensure parent directory exists)");
            return 1;
        }
        if (body_len > 0 && body != NULL && fwrite(body, 1, body_len, fp) != body_len) {
            fclose(fp);
            nh_send_json_error(fd, 500, "Internal Server Error", "failed to write uploaded file");
            return 1;
        }
        fclose(fp);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"ok\":true,\"path\":");
        sb_append_json_str(&sb, (req_path[0] == '/') ? req_path : "/workspace");
        sb_append_fmt(&sb, ",\"bytes\":%zu}", body_len);
        nh_send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
        return 1;
    }
    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/terminal/start") == 0) {
        char mode[16] = "alpine";
        char name[48] = "";
        int cols = 100, rows = 28;
        json_get_string(body, "mode", mode, sizeof(mode));
        json_get_string(body, "name", name, sizeof(name));
        json_get_int(body, "cols", &cols);
        json_get_int(body, "rows", &rows);
        alpine_mgr_sync_packets_file(alpine, mgr);
        uint32_t new_id = 0;
        char errbuf[256];
        if (pty_mgr_create_session(pty, mode, name, cols, rows, &new_id, errbuf, sizeof(errbuf)) != 0) {
            nh_send_json_error(fd, 409, "Conflict", errbuf);
        } else {
            send_terminal_status(fd, alpine, pty, new_id);
        }
        return 1;
    }
    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/terminal/stop") == 0) {
        int id = 0;
        json_get_int(body, "id", &id);
        pty_mgr_stop_session(pty, (uint32_t)(id > 0 ? id : 0));
        send_terminal_status(fd, alpine, pty, (uint32_t)(id > 0 ? id : 0));
        return 1;
    }
    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/terminal/close") == 0) {
        int id = 0;
        json_get_int(body, "id", &id);
        if (id > 0) pty_mgr_close_session(pty, (uint32_t)id);
        send_terminal_status(fd, alpine, pty, 0);
        return 1;
    }
    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/terminal/rename") == 0) {
        int id = 0;
        char name[48] = "";
        json_get_int(body, "id", &id);
        json_get_string(body, "name", name, sizeof(name));
        pty_mgr_rename_session(pty, (uint32_t)(id > 0 ? id : 0), name);
        send_terminal_status(fd, alpine, pty, (uint32_t)(id > 0 ? id : 0));
        return 1;
    }
    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/terminal/input") == 0) {
        int id = 0;
        json_get_int(body, "id", &id);
        char b64_in[16384];
        if (!json_get_string(body, "b64", b64_in, sizeof(b64_in))) {
            nh_send_json_error(fd, 400, "Bad Request", "missing 'b64' field");
            return 1;
        }
        uint8_t raw[12288];
        size_t n = b64_decode(b64_in, raw, sizeof(raw));
        if (n > 0 && pty_mgr_write_session(pty, (uint32_t)(id > 0 ? id : 0), (const char *)raw, n) != 0) {
            nh_send_json_error(fd, 409, "Conflict", "terminal session is not running");
            return 1;
        }
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"ok\":true}");
        nh_send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
        return 1;
    }
    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/terminal/resize") == 0) {
        int id = 0, cols = 100, rows = 28;
        json_get_int(body, "id", &id);
        json_get_int(body, "cols", &cols);
        json_get_int(body, "rows", &rows);
        pty_mgr_resize_session(pty, (uint32_t)(id > 0 ? id : 0), cols, rows);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"ok\":true}");
        nh_send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
        return 1;
    }
    if (strcmp(method, "GET") == 0 && strcmp(target, "/api/terminal/stream") == 0) {
        handle_terminal_stream(fd, query, pty, stop_flag);
        return 1;
    }

    nh_send_json_error(fd, 404, "Not Found", "terminal endpoint not found");
    return 1;
}
