#define _DEFAULT_SOURCE

#include "server_internal.h"

#include <ctype.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void sb_init(strbuf_t *sb) {
    sb->data = NULL;
    sb->len = 0;
    sb->cap = 0;
    sb->oom = 0;
}

void sb_free(strbuf_t *sb) {
    free(sb->data);
    sb->data = NULL;
    sb->len = 0;
    sb->cap = 0;
    sb->oom = 0;
}

static int sb_reserve(strbuf_t *sb, size_t extra) {
    if (sb->oom) {
        return 0;
    }
    size_t needed = sb->len + extra + 1;
    if (needed <= sb->cap) {
        return 1;
    }
    size_t new_cap = (sb->cap == 0) ? 512 : sb->cap;
    while (new_cap < needed) {
        new_cap *= 2;
    }
    char *resized = realloc(sb->data, new_cap);
    if (resized == NULL) {
        sb->oom = 1;
        return 0;
    }
    sb->data = resized;
    sb->cap = new_cap;
    return 1;
}

void sb_append_mem(strbuf_t *sb, const char *s, size_t n) {
    if (n == 0 || !sb_reserve(sb, n)) {
        return;
    }
    memcpy(sb->data + sb->len, s, n);
    sb->len += n;
    sb->data[sb->len] = '\0';
}

void sb_append_str(strbuf_t *sb, const char *s) {
    if (s == NULL) {
        return;
    }
    sb_append_mem(sb, s, strlen(s));
}

void sb_append_char(strbuf_t *sb, char c) {
    sb_append_mem(sb, &c, 1);
}

void sb_append_fmt(strbuf_t *sb, const char *fmt, ...) {
    if (sb->oom) {
        return;
    }
    va_list args;
    va_start(args, fmt);
    int needed = vsnprintf(NULL, 0, fmt, args);
    va_end(args);

    if (needed < 0 || !sb_reserve(sb, (size_t)needed)) {
        return;
    }

    va_start(args, fmt);
    vsnprintf(sb->data + sb->len, (size_t)needed + 1, fmt, args);
    va_end(args);
    sb->len += (size_t)needed;
}

void sb_append_json_str(strbuf_t *sb, const char *s) {
    sb_append_char(sb, '"');
    if (s != NULL) {
        for (const unsigned char *p = (const unsigned char *)s; *p != '\0'; p++) {
            switch (*p) {
                case '"':  sb_append_str(sb, "\\\""); break;
                case '\\': sb_append_str(sb, "\\\\"); break;
                case '\b': sb_append_str(sb, "\\b"); break;
                case '\f': sb_append_str(sb, "\\f"); break;
                case '\n': sb_append_str(sb, "\\n"); break;
                case '\r': sb_append_str(sb, "\\r"); break;
                case '\t': sb_append_str(sb, "\\t"); break;
                default:
                    if (*p < 0x20) {
                        sb_append_fmt(sb, "\\u%04x", *p);
                    } else {
                        sb_append_char(sb, (char)*p);
                    }
                    break;
            }
        }
    }
    sb_append_char(sb, '"');
}

static const char *find_json_value(const char *json, const char *key) {
    if (json == NULL || key == NULL) {
        return NULL;
    }
    char needle[128];
    snprintf(needle, sizeof(needle), "\"%s\"", key);
    const char *p = json;
    while ((p = strstr(p, needle)) != NULL) {
        const char *after = p + strlen(needle);
        while (*after != '\0' && isspace((unsigned char)*after)) {
            after++;
        }
        if (*after == ':') {
            after++;
            while (*after != '\0' && isspace((unsigned char)*after)) {
                after++;
            }
            return after;
        }
        p = after;
    }
    return NULL;
}

int json_get_string(const char *json, const char *key, char *out, size_t out_size) {
    if (out == NULL || out_size == 0) {
        return 0;
    }
    out[0] = '\0';

    const char *v = find_json_value(json, key);
    if (v == NULL || *v != '"') {
        return 0;
    }
    v++; /* skip opening quote */

    size_t idx = 0;
    while (*v != '\0' && *v != '"') {
        char ch = *v++;
        if (ch == '\\' && *v != '\0') {
            char esc = *v++;
            switch (esc) {
                case 'n':  ch = '\n'; break;
                case 'r':  ch = '\r'; break;
                case 't':  ch = '\t'; break;
                case '"':  ch = '"'; break;
                case '\\': ch = '\\'; break;
                case '/':  ch = '/'; break;
                default:   ch = esc; break;
            }
        }
        if (idx + 1 < out_size) {
            out[idx++] = ch;
        }
    }
    out[idx] = '\0';
    return 1;
}

int json_get_int(const char *json, const char *key, int *out_val) {
    if (out_val == NULL) {
        return 0;
    }
    const char *v = find_json_value(json, key);
    if (v == NULL) {
        return 0;
    }
    if (strncmp(v, "true", 4) == 0) {
        *out_val = 1;
        return 1;
    }
    if (strncmp(v, "false", 5) == 0) {
        *out_val = 0;
        return 1;
    }
    char *end = NULL;
    long val = strtol(v, &end, 10);
    if (end == v) {
        return 0;
    }
    *out_val = (int)val;
    return 1;
}
