#define _DEFAULT_SOURCE

#include "server_internal.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t query_u64(const char *query, const char *key, uint64_t def) {
    if (query == NULL || key == NULL) return def;
    char needle[64];
    snprintf(needle, sizeof(needle), "%s=", key);
    const char *p = strstr(query, needle);
    if (p == NULL) return def;
    if (p != query && p[-1] != '&') return def;
    return (uint64_t)strtoull(p + strlen(needle), NULL, 10);
}

/* Parses `"fields":[{"key":"...","value":"..."}, ...]` safely. */
static size_t parse_kv_array(const char *json, inject_kv_t *out, size_t max_items) {
    if (json == NULL) return 0;
    const char *arr = strstr(json, "\"fields\"");
    if (arr == NULL) return 0;
    arr = strchr(arr, '[');
    if (arr == NULL) return 0;
    const char *p = arr + 1;
    size_t n = 0;
    while (*p != '\0' && *p != ']' && n < max_items) {
        const char *obj = strchr(p, '{');
        if (obj == NULL) break;
        const char *end = strchr(obj, '}');
        if (end == NULL) break;
        char chunk[512];
        size_t clen = (size_t)(end - obj + 1);
        if (clen >= sizeof(chunk)) clen = sizeof(chunk) - 1;
        memcpy(chunk, obj, clen);
        chunk[clen] = '\0';
        if (json_get_string(chunk, "key", out[n].key, sizeof(out[n].key))) {
            json_get_string(chunk, "value", out[n].value, sizeof(out[n].value));
            n++;
        }
        p = end + 1;
    }
    return n;
}

/* Parses `"vars":[{"name":"x","values":["a","b"]}, ...]` safely. */
static size_t parse_var_array(const char *json, inject_var_t *out, size_t max_vars) {
    if (json == NULL) return 0;
    const char *arr = strstr(json, "\"vars\"");
    if (arr == NULL) return 0;
    arr = strchr(arr, '[');
    if (arr == NULL) return 0;
    const char *p = arr + 1;
    size_t nv = 0;
    while (*p != '\0' && *p != ']' && nv < max_vars) {
        const char *obj = strchr(p, '{');
        if (obj == NULL) break;
        const char *end = strchr(obj, '}');
        if (end == NULL) break;
        char chunk[2048];
        size_t clen = (size_t)(end - obj + 1);
        if (clen >= sizeof(chunk)) clen = sizeof(chunk) - 1;
        memcpy(chunk, obj, clen);
        chunk[clen] = '\0';

        memset(&out[nv], 0, sizeof(out[nv]));
        if (json_get_string(chunk, "name", out[nv].name, sizeof(out[nv].name)) &&
            out[nv].name[0] != '\0') {
            const char *va = strstr(chunk, "\"values\"");
            va = (va != NULL) ? strchr(va, '[') : NULL;
            if (va != NULL) {
                const char *vp = va + 1;
                while (*vp != '\0' && *vp != ']' && out[nv].value_count < NH_MAX_VAR_VALUES) {
                    while (*vp != '\0' && *vp != '"' && *vp != ']') vp++;
                    if (*vp != '"') break;
                    vp++;
                    size_t o = 0;
                    char *dst = out[nv].values[out[nv].value_count];
                    while (*vp != '\0' && *vp != '"') {
                        char ch = *vp++;
                        if (ch == '\\' && *vp != '\0') ch = *vp++;
                        if (o + 1 < 128) dst[o++] = ch;
                    }
                    dst[o] = '\0';
                    if (*vp == '"') vp++;
                    out[nv].value_count++;
                }
            }
            nv++;
        }
        p = end + 1;
    }
    return nv;
}

static void send_jobs(int fd, inject_mgr_t *inject) {
    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"ok\":true,\"jobs\":");
    inject_mgr_serialize_jobs_json(inject, &sb);
    sb_append_char(&sb, '}');
    nh_send_json(fd, 200, "OK", &sb);
    sb_free(&sb);
}

int handle_inject_route(int fd,
                        const char *method,
                        const char *target,
                        const char *query,
                        const char *body,
                        inject_mgr_t *inject,
                        pthread_mutex_t *bedins_lock,
                        bedins_engine_t **bedins_ref) {
    if (strncmp(target, "/api/inject", 11) != 0) {
        return 0;
    }

    if (strcmp(method, "GET") == 0 && strcmp(target, "/api/inject/schemas") == 0) {
        char *json = NULL;
        char err[128] = "";
        pthread_mutex_lock(bedins_lock);
        int rc = bedins_list_schemas_json(*bedins_ref, &json, err, sizeof(err));
        pthread_mutex_unlock(bedins_lock);
        if (rc != 0 || json == NULL) {
            nh_send_json_error(fd, 500, "Internal Server Error", err[0] ? err : "schema list failed");
        } else {
            nh_send_response(fd, 200, "OK", "application/json; charset=utf-8", json, strlen(json));
            free(json);
        }
        return 1;
    }

    if (strcmp(method, "GET") == 0 && strcmp(target, "/api/inject/schema") == 0) {
        uint32_t bid = (uint32_t)query_u64(query, "id", 0);
        char *json = NULL;
        char err[128] = "";
        pthread_mutex_lock(bedins_lock);
        int rc = bedins_schema_json(*bedins_ref, bid, &json, err, sizeof(err));
        pthread_mutex_unlock(bedins_lock);
        if (rc != 0 || json == NULL) {
            nh_send_json_error(fd, 404, "Not Found", err[0] ? err : "schema not found");
        } else {
            nh_send_response(fd, 200, "OK", "application/json; charset=utf-8", json, strlen(json));
            free(json);
        }
        return 1;
    }

    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/inject/build") == 0) {
        int bid = 0;
        json_get_int(body, "bedcode_id", &bid);
        inject_kv_t kvs[NH_MAX_INJECT_KVS];
        size_t kv_n = parse_kv_array(body, kvs, NH_MAX_INJECT_KVS);
        uint8_t *bytes = NULL;
        size_t len = 0;
        char err[256] = "";
        if (inject_mgr_build_hex(inject, (uint32_t)bid, kvs, kv_n,
                                 &bytes, &len, err, sizeof(err)) != 0) {
            nh_send_json_error(fd, 400, "Bad Request", err);
            return 1;
        }
        strbuf_t sb;
        sb_init(&sb);
        sb_append_fmt(&sb, "{\"ok\":true,\"length\":%zu,\"hex\":\"", len);
        for (size_t i = 0; i < len; i++) sb_append_fmt(&sb, "%02x", bytes[i]);
        sb_append_str(&sb, "\"}");
        free(bytes);
        nh_send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
        return 1;
    }

    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/inject/send") == 0) {
        char iface[32] = "";
        char raw_hex[4096] = "";
        int bid = 0;
        json_get_string(body, "interface", iface, sizeof(iface));
        if (iface[0] == '\0') json_get_string(body, "iface", iface, sizeof(iface));
        json_get_int(body, "bedcode_id", &bid);
        json_get_string(body, "hex", raw_hex, sizeof(raw_hex));

        inject_kv_t kvs[NH_MAX_INJECT_KVS];
        size_t kv_n = parse_kv_array(body, kvs, NH_MAX_INJECT_KVS);
        size_t sent_len = 0;
        char hex_out[1025] = "";
        char err[256] = "";
        if (inject_mgr_send_once(inject, iface, (uint32_t)bid, kvs, kv_n, raw_hex,
                                 &sent_len, hex_out, sizeof(hex_out), err, sizeof(err)) != 0) {
            nh_send_json_error(fd, 400, "Bad Request", err);
            return 1;
        }
        strbuf_t sb;
        sb_init(&sb);
        sb_append_fmt(&sb, "{\"ok\":true,\"length\":%zu,\"hex\":", sent_len);
        sb_append_json_str(&sb, hex_out);
        sb_append_char(&sb, '}');
        nh_send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
        return 1;
    }

    if (strcmp(method, "GET") == 0 && strcmp(target, "/api/inject/jobs") == 0) {
        send_jobs(fd, inject);
        return 1;
    }

    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/inject/jobs") == 0) {
        int id = 0, bid = 0, use_raw = 0, interval_ms = 1000, count = 0;
        char name[48] = "";
        char iface[32] = "";
        char raw_hex[4096] = "";
        json_get_int(body, "id", &id);
        json_get_string(body, "name", name, sizeof(name));
        json_get_string(body, "iface", iface, sizeof(iface));
        if (iface[0] == '\0') json_get_string(body, "interface", iface, sizeof(iface));
        json_get_int(body, "bedcode_id", &bid);
        json_get_int(body, "use_raw_hex", &use_raw);
        json_get_string(body, "raw_hex", raw_hex, sizeof(raw_hex));
        json_get_int(body, "interval_ms", &interval_ms);
        json_get_int(body, "count", &count);

        uint32_t jid = (id > 0) ? (uint32_t)id : inject_mgr_create_job(inject, name);
        if (jid == 0) {
            nh_send_json_error(fd, 409, "Conflict", "maximum number of injection windows reached");
            return 1;
        }
        inject_kv_t kvs[NH_MAX_INJECT_KVS];
        inject_var_t vars[NH_MAX_INJECT_VARS];
        size_t kv_n = parse_kv_array(body, kvs, NH_MAX_INJECT_KVS);
        size_t var_n = parse_var_array(body, vars, NH_MAX_INJECT_VARS);
        inject_mgr_update_job(inject, jid, name, iface, (uint32_t)bid,
                              use_raw, raw_hex, kvs, kv_n, vars, var_n,
                              interval_ms, count);
        strbuf_t sb;
        sb_init(&sb);
        sb_append_fmt(&sb, "{\"ok\":true,\"id\":%u,\"jobs\":", (unsigned)jid);
        inject_mgr_serialize_jobs_json(inject, &sb);
        sb_append_char(&sb, '}');
        nh_send_json(fd, 200, "OK", &sb);
        sb_free(&sb);
        return 1;
    }

    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/inject/jobs/start") == 0) {
        int id = 0;
        json_get_int(body, "id", &id);
        char err[256] = "";
        if (inject_mgr_start_job(inject, (uint32_t)id, err, sizeof(err)) != 0) {
            nh_send_json_error(fd, 400, "Bad Request", err);
            return 1;
        }
        send_jobs(fd, inject);
        return 1;
    }

    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/inject/jobs/stop") == 0) {
        int id = 0;
        json_get_int(body, "id", &id);
        inject_mgr_stop_job(inject, (uint32_t)id);
        send_jobs(fd, inject);
        return 1;
    }

    if (strcmp(method, "POST") == 0 && strcmp(target, "/api/inject/jobs/delete") == 0) {
        int id = 0;
        json_get_int(body, "id", &id);
        inject_mgr_delete_job(inject, (uint32_t)id);
        send_jobs(fd, inject);
        return 1;
    }

    nh_send_json_error(fd, 404, "Not Found", "inject endpoint not found");
    return 1;
}
