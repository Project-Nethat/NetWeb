#define _DEFAULT_SOURCE

#include "server_internal.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

static int is_safe_rel_path(const char *rel) {
    if (rel == NULL || rel[0] == '\0') return 0;
    if (rel[0] == '/' || rel[0] == '\\') return 0;

    const char *seg = rel;
    size_t len = strlen(rel);
    for (size_t i = 0; i <= len; i++) {
        char c = rel[i];
        if (c == '/' || c == '\0') {
            size_t slen = (size_t)((rel + i) - seg);
            if (slen == 0) return 0;
            if (slen == 1 && seg[0] == '.') return 0;
            if (slen == 2 && seg[0] == '.' && seg[1] == '.') return 0;
            seg = rel + i + 1;
            continue;
        }
        unsigned char uc = (unsigned char)c;
        if (!((uc >= 'a' && uc <= 'z') || (uc >= 'A' && uc <= 'Z') ||
              (uc >= '0' && uc <= '9') || c == '.' || c == '_' || c == '-')) {
            return 0;
        }
    }
    return 1;
}

const char *static_mime_type(const char *rel_path) {
    const char *dot = strrchr(rel_path, '.');
    if (dot == NULL) return "application/octet-stream";
    if (strcmp(dot, ".html") == 0) return "text/html; charset=utf-8";
    if (strcmp(dot, ".css") == 0)  return "text/css; charset=utf-8";
    if (strcmp(dot, ".js") == 0 || strcmp(dot, ".mjs") == 0) {
        return "application/javascript; charset=utf-8";
    }
    if (strcmp(dot, ".json") == 0) return "application/json; charset=utf-8";
    if (strcmp(dot, ".svg") == 0)  return "image/svg+xml";
    if (strcmp(dot, ".png") == 0)  return "image/png";
    if (strcmp(dot, ".jpg") == 0 || strcmp(dot, ".jpeg") == 0) return "image/jpeg";
    if (strcmp(dot, ".ico") == 0)  return "image/x-icon";
    if (strcmp(dot, ".woff2") == 0) return "font/woff2";
    if (strcmp(dot, ".txt") == 0 || strcmp(dot, ".md") == 0) return "text/plain; charset=utf-8";
    return "application/octet-stream";
}

int static_load_file(const char *web_dir,
                     const char *req_target,
                     char **out_buf,
                     size_t *out_len,
                     const char **out_mime) {
    if (web_dir == NULL || req_target == NULL || out_buf == NULL || out_len == NULL) {
        return -1;
    }
    *out_buf = NULL;
    *out_len = 0;

    const char *rel = req_target;
    if (rel[0] == '/') rel++;
    if (rel[0] == '\0') rel = "index.html";
    if (!is_safe_rel_path(rel)) {
        return -1;
    }

    char path[768];
    int n = snprintf(path, sizeof(path), "%s/%s", web_dir, rel);
    if (n < 0 || (size_t)n >= sizeof(path)) {
        return -1;
    }

    struct stat st;
    if (stat(path, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size < 0 || st.st_size > 8 * 1024 * 1024) {
        return -1;
    }

    FILE *fp = fopen(path, "rb");
    if (fp == NULL) {
        return -1;
    }

    char *buf = malloc((size_t)st.st_size + 1);
    if (buf == NULL) {
        fclose(fp);
        return -1;
    }

    size_t got = fread(buf, 1, (size_t)st.st_size, fp);
    fclose(fp);
    buf[got] = '\0';

    *out_buf = buf;
    *out_len = got;
    if (out_mime != NULL) {
        *out_mime = static_mime_type(rel);
    }
    return 0;
}
