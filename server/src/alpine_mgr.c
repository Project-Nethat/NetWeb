#define _DEFAULT_SOURCE

#include "server_internal.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#define ALPINE_VERSION_DEFAULT "3.21.3"
#define ALPINE_URL_DEFAULT \
    "https://dl-cdn.alpinelinux.org/alpine/v3.21/releases/x86_64/alpine-minirootfs-3.21.3-x86_64.tar.gz"

static int ensure_dir(const char *path) {
    char tmp[512];
    int n = snprintf(tmp, sizeof(tmp), "%s", path);
    if (n < 0 || (size_t)n >= sizeof(tmp)) return -1;
    size_t start = (tmp[0] == '/') ? 1 : 0;
    for (char *p = tmp + start; *p != '\0'; p++) {
        if (*p == '/') {
            *p = '\0';
            if (mkdir(tmp, 0755) != 0 && errno != EEXIST) return -1;
            *p = '/';
        }
    }
    if (mkdir(tmp, 0755) != 0 && errno != EEXIST) return -1;
    return 0;
}

static int file_exists(const char *path) {
    struct stat st;
    return stat(path, &st) == 0;
}

static int run_cmd(char *const argv[]) {
    pid_t pid = fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        execvp(argv[0], argv);
        _exit(127);
    }
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    return (WIFEXITED(status) && WEXITSTATUS(status) == 0) ? 0 : -1;
}

static int copy_file(const char *src, const char *dst) {
    FILE *in = fopen(src, "rb");
    if (in == NULL) return -1;
    FILE *out = fopen(dst, "wb");
    if (out == NULL) {
        fclose(in);
        return -1;
    }
    char buf[4096];
    size_t n;
    while ((n = fread(buf, 1, sizeof(buf), in)) > 0) {
        if (fwrite(buf, 1, n, out) != n) {
            fclose(in);
            fclose(out);
            return -1;
        }
    }
    fclose(in);
    fclose(out);
    return 0;
}

static int write_text_file(const char *path, const char *content, mode_t mode) {
    FILE *fp = fopen(path, "wb");
    if (fp == NULL) return -1;
    size_t len = strlen(content);
    int ok = (fwrite(content, 1, len, fp) == len);
    fclose(fp);
    if (!ok) return -1;
    chmod(path, mode);
    return 0;
}

static int detect_bwrap(void) {
    return (access("/usr/bin/bwrap", X_OK) == 0 || access("/bin/bwrap", X_OK) == 0);
}

static void alpine_install_helpers(const alpine_mgr_t *am, const char *api_url) {
    char p[640];

    /* /etc/resolv.conf so apk update / apk add can resolve DNS */
    snprintf(p, sizeof(p), "%s/etc/resolv.conf", am->rootfs_dir);
    if (file_exists("/etc/resolv.conf")) {
        copy_file("/etc/resolv.conf", p);
    }

    /* /etc/profile.d/nethat.sh sets prompt, env vars, and quick hint */
    snprintf(p, sizeof(p), "%s/etc/profile.d", am->rootfs_dir);
    ensure_dir(p);
    snprintf(p, sizeof(p), "%s/etc/profile.d/nethat.sh", am->rootfs_dir);
    char profile_buf[1024];
    snprintf(profile_buf, sizeof(profile_buf),
             "export NETHAT_API=\"%s\"\n"
             "export TERM=\"xterm-256color\"\n"
             "export PATH=\"/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\"\n"
             "export PS1='\\[\\033[1;37m\\]nethat@alpine\\[\\033[0m\\]:\\[\\033[0;37m\\]\\w\\[\\033[0m\\]# '\n"
             "if [ -z \"$NETHAT_BANNER_SHOWN\" ]; then\n"
             "  export NETHAT_BANNER_SHOWN=1\n"
             "  echo \"Readwire Alpine Linux Environment (apk enabled, root in userns)\"\n"
             "  echo \"API: $NETHAT_API  |  Helper: nethat-api  |  Workspace: /workspace\"\n"
             "fi\n",
             api_url);
    write_text_file(p, profile_buf, 0644);

    /* /usr/local/bin/nethat-api — pure sh + wget/curl helper (works on stock BusyBox!) */
    snprintf(p, sizeof(p), "%s/usr/local/bin", am->rootfs_dir);
    ensure_dir(p);
    snprintf(p, sizeof(p), "%s/usr/local/bin/nethat-api", am->rootfs_dir);
    const char *cli_script =
        "#!/bin/sh\n"
        "API=\"${NETHAT_API:-http://127.0.0.1:8080}\"\n"
        "cmd=\"${1:-help}\"\n"
        "shift 2>/dev/null || true\n"
        "get() {\n"
        "  if command -v curl >/dev/null 2>&1; then curl -fsS \"$API$1\";\n"
        "  else wget -qO- \"$API$1\"; fi\n"
        "  echo\n"
        "}\n"
        "post() {\n"
        "  if command -v curl >/dev/null 2>&1; then\n"
        "    curl -fsS -X POST -H 'Content-Type: application/json' -d \"$2\" \"$API$1\";\n"
        "  else\n"
        "    wget -qO- --header='Content-Type: application/json' --post-data=\"$2\" \"$API$1\";\n"
        "  fi\n"
        "  echo\n"
        "}\n"
        "case \"$cmd\" in\n"
        "  status)     get /api/status ;;\n"
        "  stats)      get /api/stats ;;\n"
        "  interfaces) get /api/interfaces ;;\n"
        "  presets)    get /api/filters/presets ;;\n"
        "  bedins)     get /api/bedins ;;\n"
        "  packets)    get \"/api/packets?since=${1:-0}&limit=${2:-50}\" ;;\n"
        "  start)      post /api/capture/start \"{\\\"source\\\":\\\"$1\\\",\\\"mode\\\":\\\"${2:-live}\\\",\\\"filter\\\":\\\"$3\\\"}\" ;;\n"
        "  stop)       post /api/capture/stop '{}' ;;\n"
        "  clear)      post /api/capture/clear '{}' ;;\n"
        "  filter)     post /api/capture/filter \"{\\\"filter\\\":\\\"$*\\\"}\" ;;\n"
        "  py-state)   get /api/python ;;\n"
        "  py-exec)    post /api/python/exec \"{\\\"input\\\":\\\"$*\\\"}\" ;;\n"
        "  inject-schemas) get /api/inject/schemas ;;\n"
        "  inject-schema)  get \"/api/inject/schema?id=${1:-1010}\" ;;\n"
        "  inject-jobs)    get /api/inject/jobs ;;\n"
        "  inject-build)   post /api/inject/build \"$1\" ;;\n"
        "  inject-send)    post /api/inject/send \"$1\" ;;\n"
        "  raw-get)    get \"$1\" ;;\n"
        "  raw-post)   post \"$1\" \"$2\" ;;\n"
        "  *) cat <<'EOF'\n"
        "Usage: nethat-api <command> [args]\n"
        "  status                          Show capture status\n"
        "  stats                           Show traffic analytics\n"
        "  interfaces                      List network interfaces\n"
        "  presets                         List BPF filter presets\n"
        "  bedins                          List loaded .trs rules & IDs\n"
        "  packets [since_id] [limit]      Fetch decoded packets JSON\n"
        "  start <iface|file> [live|file] [filter]\n"
        "  stop                            Stop active capture\n"
        "  clear                           Clear packet ring buffer\n"
        "  filter <bpf expr>               Apply BPF filter live\n"
        "  py-state                        Inspect Bedpy status & console\n"
        "  raw-get <path>                  GET arbitrary /api/... endpoint\n"
        "  raw-post <path> <json>          POST JSON to /api/... endpoint\n"
        "EOF\n"
        "  ;;\n"
        "esac\n";
    write_text_file(p, cli_script, 0755);

    /* /workspace/nethat_sdk.py — Python SDK for Alpine scripts (once python3 is installed via apk) */
    snprintf(p, sizeof(p), "%s/nethat_sdk.py", am->workspace_dir);
    if (!file_exists(p)) {
        const char *sdk =
            "\"\"\"Readwire Platform API SDK for the Alpine Linux terminal.\"\"\"\n"
            "import json\n"
            "import os\n"
            "import urllib.request\n\n"
            "BASE = os.environ.get('NETHAT_API', 'http://127.0.0.1:8080').rstrip('/')\n\n"
            "def _req(method, path, body=None):\n"
            "    data = json.dumps(body).encode('utf-8') if body is not None else None\n"
            "    headers = {'Content-Type': 'application/json'} if data is not None else {}\n"
            "    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)\n"
            "    with urllib.request.urlopen(req, timeout=10) as resp:\n"
            "        return json.loads(resp.read().decode('utf-8'))\n\n"
            "def status(): return _req('GET', '/api/status')\n"
            "def stats(): return _req('GET', '/api/stats')\n"
            "def interfaces(): return _req('GET', '/api/interfaces')\n"
            "def bedins(): return _req('GET', '/api/bedins')\n"
            "def packets(since=0, limit=100): return _req('GET', f'/api/packets?since={since}&limit={limit}')\n"
            "def start_capture(source, mode='live', bpf=''): return _req('POST', '/api/capture/start', {'source': source, 'mode': mode, 'filter': bpf})\n"
            "def stop_capture(): return _req('POST', '/api/capture/stop', {})\n"
            "def set_filter(bpf): return _req('POST', '/api/capture/filter', {'filter': bpf})\n"
            "def clear_packets(): return _req('POST', '/api/capture/clear', {})\n"
            "def py_exec(code): return _req('POST', '/api/python/exec', {'input': code})\n"
            "def inject_schemas(): return _req('GET', '/api/inject/schemas')\n"
            "def inject_schema(bid): return _req('GET', f'/api/inject/schema?id={bid}')\n"
            "def inject_build(bid, fields): return _req('POST', '/api/inject/build', {'bedcode_id': bid, 'fields': [{'key': k, 'value': str(v)} for k, v in fields.items()]})\n"
            "def inject_send(iface, bid=0, fields=None, hex_str=''): return _req('POST', '/api/inject/send', {'iface': iface, 'bedcode_id': bid, 'fields': [{'key': k, 'value': str(v)} for k, v in (fields or {}).items()], 'hex': hex_str})\n"
            "def inject_jobs(): return _req('GET', '/api/inject/jobs')\n";
        write_text_file(p, sdk, 0644);
    }
}

int alpine_mgr_init(alpine_mgr_t *am, const char *base_dir, const char *api_url) {
    memset(am, 0, sizeof(*am));
    pthread_mutex_init(&am->lock, NULL);

    if (base_dir != NULL && base_dir[0] != '\0') {
        snprintf(am->base_dir, sizeof(am->base_dir), "%s", base_dir);
    } else {
        const char *env = getenv("NETHAT_ALPINE_DIR");
        if (env != NULL && env[0] != '\0') {
            snprintf(am->base_dir, sizeof(am->base_dir), "%s", env);
        } else {
            /* Store Alpine rootfs/workspace inside the Readwire project directory rather than
               $HOME, so running with `sudo` uses the same workspace as the normal user. */
            char exe[512];
            ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
            int resolved = 0;
            if (n > 0) {
                exe[n] = '\0';
                char *slash = strrchr(exe, '/');
                if (slash) {
                    *slash = '\0';
                    char parent[512];
                    snprintf(parent, sizeof(parent), "%s", exe);
                    char *pslash = strrchr(parent, '/');
                    if (pslash && strcmp(pslash + 1, "bin") == 0) {
                        *pslash = '\0';
                    }
                    snprintf(am->base_dir, sizeof(am->base_dir), "%s/.readwire/alpine", parent);
                    resolved = 1;
                }
            }
            if (!resolved) {
                snprintf(am->base_dir, sizeof(am->base_dir), ".readwire/alpine");
            }
        }
    }

    snprintf(am->rootfs_dir, sizeof(am->rootfs_dir), "%s/rootfs", am->base_dir);
    snprintf(am->workspace_dir, sizeof(am->workspace_dir), "%s/workspace", am->base_dir);
    snprintf(am->packets_dir, sizeof(am->packets_dir), "%s/packets", am->base_dir);
    snprintf(am->version, sizeof(am->version), "%s", ALPINE_VERSION_DEFAULT);
    snprintf(am->api_url, sizeof(am->api_url), "%s",
             (api_url != NULL && api_url[0] != '\0') ? api_url : "http://127.0.0.1:8080");

    am->has_bwrap = detect_bwrap();
    ensure_dir(am->workspace_dir);
    ensure_dir(am->packets_dir);

    char sh_path[640];
    snprintf(sh_path, sizeof(sh_path), "%s/bin/sh", am->rootfs_dir);
    char apk_path[640];
    snprintf(apk_path, sizeof(apk_path), "%s/sbin/apk", am->rootfs_dir);
    if (file_exists(sh_path) && file_exists(apk_path)) {
        am->state = ALPINE_READY;
        alpine_install_helpers(am, am->api_url);
    } else {
        am->state = ALPINE_MISSING;
    }
    return 0;
}

void alpine_mgr_destroy(alpine_mgr_t *am) {
    if (am == NULL) return;
    pthread_mutex_destroy(&am->lock);
}

static void *bootstrap_thread_main(void *arg) {
    alpine_mgr_t *am = (alpine_mgr_t *)arg;

    char tar_path[640];
    snprintf(tar_path, sizeof(tar_path), "%s/alpine-minirootfs.tar.gz", am->base_dir);

    pthread_mutex_lock(&am->lock);
    am->state = ALPINE_BOOTSTRAPPING;
    snprintf(am->message, sizeof(am->message), "Downloading Alpine Linux %s minirootfs…", am->version);
    am->last_error[0] = '\0';
    pthread_mutex_unlock(&am->lock);

    ensure_dir(am->base_dir);
    ensure_dir(am->rootfs_dir);
    ensure_dir(am->workspace_dir);
    ensure_dir(am->packets_dir);

    char *curl_argv[] = {
        "curl", "-fsSL", "--max-time", "120",
        "--output", tar_path,
        ALPINE_URL_DEFAULT,
        NULL
    };
    if (run_cmd(curl_argv) != 0) {
        unlink(tar_path);
        pthread_mutex_lock(&am->lock);
        am->state = ALPINE_ERROR;
        snprintf(am->last_error, sizeof(am->last_error),
                 "Failed to download Alpine minirootfs (check internet connectivity / curl).");
        snprintf(am->message, sizeof(am->message), "Bootstrap failed");
        am->thread_active = 0;
        pthread_mutex_unlock(&am->lock);
        return NULL;
    }

    pthread_mutex_lock(&am->lock);
    snprintf(am->message, sizeof(am->message), "Extracting rootfs into %.200s…", am->rootfs_dir);
    pthread_mutex_unlock(&am->lock);

    char *tar_argv[] = {
        "tar", "-xzf", tar_path, "-C", am->rootfs_dir, NULL
    };
    int trc = run_cmd(tar_argv);
    unlink(tar_path);
    if (trc != 0) {
        pthread_mutex_lock(&am->lock);
        am->state = ALPINE_ERROR;
        snprintf(am->last_error, sizeof(am->last_error),
                 "Failed to extract Alpine minirootfs archive.");
        snprintf(am->message, sizeof(am->message), "Bootstrap failed");
        am->thread_active = 0;
        pthread_mutex_unlock(&am->lock);
        return NULL;
    }

    alpine_install_helpers(am, am->api_url);

    pthread_mutex_lock(&am->lock);
    snprintf(am->message, sizeof(am->message),
             "Installing base tools (build-base, python3, curl, tcpdump, iproute2, iw)…");
    pthread_mutex_unlock(&am->lock);

    char *apk_argv[24];
    int ai = 0;
    apk_argv[ai++] = "bwrap";
    if (geteuid() != 0) {
        apk_argv[ai++] = "--unshare-user";
        apk_argv[ai++] = "--uid";
        apk_argv[ai++] = "0";
        apk_argv[ai++] = "--gid";
        apk_argv[ai++] = "0";
    }
    apk_argv[ai++] = "--share-net";
    apk_argv[ai++] = "--bind"; apk_argv[ai++] = am->rootfs_dir; apk_argv[ai++] = "/";
    apk_argv[ai++] = "--dev";  apk_argv[ai++] = "/dev";
    apk_argv[ai++] = "--proc"; apk_argv[ai++] = "/proc";
    apk_argv[ai++] = "--bind"; apk_argv[ai++] = am->workspace_dir; apk_argv[ai++] = "/workspace";
    apk_argv[ai++] = "/sbin/apk";
    apk_argv[ai++] = "add";
    apk_argv[ai++] = "--no-cache";
    apk_argv[ai++] = "build-base";
    apk_argv[ai++] = "python3";
    apk_argv[ai++] = "curl";
    apk_argv[ai++] = "tcpdump";
    apk_argv[ai++] = "iproute2";
    apk_argv[ai++] = "iw";
    apk_argv[ai++] = NULL;
    int apk_rc = run_cmd(apk_argv);

    pthread_mutex_lock(&am->lock);
    am->state = ALPINE_READY;
    if (apk_rc == 0) {
        snprintf(am->message, sizeof(am->message),
                 "Alpine Linux %s ready (build-base, python3, curl, tcpdump, iproute2, iw installed)",
                 am->version);
    } else {
        snprintf(am->message, sizeof(am->message),
                 "Alpine Linux %s ready (apk enabled; base tools install skipped/offline)",
                 am->version);
    }
    am->last_error[0] = '\0';
    am->thread_active = 0;
    pthread_mutex_unlock(&am->lock);
    return NULL;
}

int alpine_mgr_start_bootstrap(alpine_mgr_t *am, char *errbuf, size_t errbuf_size) {
    if (am == NULL) return -1;
    pthread_mutex_lock(&am->lock);
    if (!am->has_bwrap) {
        pthread_mutex_unlock(&am->lock);
        if (errbuf && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size, "bubblewrap (bwrap) is not installed on the host");
        }
        return -1;
    }
    if (am->state == ALPINE_BOOTSTRAPPING || am->thread_active) {
        pthread_mutex_unlock(&am->lock);
        return 0;
    }
    if (am->state == ALPINE_READY) {
        alpine_install_helpers(am, am->api_url);
        pthread_mutex_unlock(&am->lock);
        return 0;
    }
    am->thread_active = 1;
    am->state = ALPINE_BOOTSTRAPPING;
    snprintf(am->message, sizeof(am->message), "Starting Alpine bootstrap…");
    pthread_t th;
    if (pthread_create(&th, NULL, bootstrap_thread_main, am) != 0) {
        am->thread_active = 0;
        am->state = ALPINE_ERROR;
        pthread_mutex_unlock(&am->lock);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "failed to create bootstrap thread");
        return -1;
    }
    pthread_detach(th);
    pthread_mutex_unlock(&am->lock);
    return 0;
}

int alpine_mgr_is_ready(alpine_mgr_t *am) {
    if (am == NULL) return 0;
    pthread_mutex_lock(&am->lock);
    int r = (am->state == ALPINE_READY && am->has_bwrap);
    pthread_mutex_unlock(&am->lock);
    return r;
}

void alpine_mgr_sync_packets_file(alpine_mgr_t *am, capture_mgr_t *mgr) {
    if (am == NULL || mgr == NULL) return;
    char out_path[640];
    snprintf(out_path, sizeof(out_path), "%s/latest.json", am->packets_dir);

    strbuf_t sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"packets\":");
    capture_mgr_serialize_packets_json(mgr, 0, NH_RING_SIZE, &sb);
    sb_append_char(&sb, '}');

    if (!sb.oom && sb.data != NULL) {
        char tmp_path[672];
        snprintf(tmp_path, sizeof(tmp_path), "%s.tmp", out_path);
        FILE *fp = fopen(tmp_path, "wb");
        if (fp != NULL) {
            fwrite(sb.data, 1, sb.len, fp);
            fclose(fp);
            rename(tmp_path, out_path);
        }
    }
    sb_free(&sb);
}

void alpine_mgr_serialize_json(alpine_mgr_t *am, strbuf_t *sb) {
    pthread_mutex_lock(&am->lock);
    const char *st_str = "missing";
    if (am->state == ALPINE_BOOTSTRAPPING) st_str = "bootstrapping";
    else if (am->state == ALPINE_READY) st_str = "ready";
    else if (am->state == ALPINE_ERROR) st_str = "error";

    sb_append_str(sb, "{\"state\":");
    sb_append_json_str(sb, st_str);
    sb_append_fmt(sb, ",\"has_bwrap\":%s", am->has_bwrap ? "true" : "false");
    sb_append_str(sb, ",\"version\":");
    sb_append_json_str(sb, am->version);
    sb_append_str(sb, ",\"rootfs\":");
    sb_append_json_str(sb, am->rootfs_dir);
    sb_append_str(sb, ",\"workspace\":");
    sb_append_json_str(sb, am->workspace_dir);
    sb_append_str(sb, ",\"message\":");
    sb_append_json_str(sb, am->message);
    sb_append_str(sb, ",\"error\":");
    sb_append_json_str(sb, am->last_error);
    sb_append_char(sb, '}');
    pthread_mutex_unlock(&am->lock);
}
