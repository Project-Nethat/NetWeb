#define _DEFAULT_SOURCE

#include "server_internal.h"

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static int is_valid_ifname(const char *name) {
    if (name == NULL || name[0] == '\0') {
        return 0;
    }
    size_t len = strlen(name);
    if (len > 15) { /* Linux IFNAMSIZ - 1 */
        return 0;
    }
    if (strcmp(name, ".") == 0 || strcmp(name, "..") == 0) {
        return 0;
    }
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)name[i];
        if (!isalnum(c) && c != '_' && c != '-' && c != '.') {
            return 0;
        }
    }
    return 1;
}

static int is_valid_cidr(const char *cidr) {
    if (cidr == NULL || cidr[0] == '\0') {
        return 1; /* optional */
    }
    size_t len = strlen(cidr);
    if (len > 64) {
        return 0;
    }
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)cidr[i];
        if (!isxdigit(c) && c != '.' && c != ':' && c != '/') {
            return 0;
        }
    }
    return 1;
}

static int tool_available(const char *name) {
    const char *path_env = getenv("PATH");
    if (path_env == NULL) {
        path_env = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
    }
    char copy[1024];
    snprintf(copy, sizeof(copy), "%s", path_env);

    char *save = NULL;
    for (char *dir = strtok_r(copy, ":", &save); dir != NULL; dir = strtok_r(NULL, ":", &save)) {
        char candidate[512];
        int n = snprintf(candidate, sizeof(candidate), "%s/%s", dir, name);
        if (n > 0 && (size_t)n < sizeof(candidate) && access(candidate, X_OK) == 0) {
            return 1;
        }
    }
    return 0;
}

static void trim_trailing_ws(char *s) {
    size_t len = strlen(s);
    while (len > 0 && (s[len - 1] == '\n' || s[len - 1] == '\r' || s[len - 1] == ' ')) {
        s[--len] = '\0';
    }
}

/* Executes a binary directly (no shell) and captures stderr/stdout on failure. */
static int run_cmd(char *const argv[], char *errbuf, size_t errbuf_size) {
    int pipefd[2];
    if (pipe(pipefd) != 0) {
        snprintf(errbuf, errbuf_size, "pipe failed: %s", strerror(errno));
        return -1;
    }

    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        snprintf(errbuf, errbuf_size, "fork failed: %s", strerror(errno));
        return -1;
    }

    if (pid == 0) {
        /* Child: redirect stdout & stderr into pipe, close stdin. */
        close(pipefd[0]);
        int devnull = open("/dev/null", O_RDONLY);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            close(devnull);
        }
        dup2(pipefd[1], STDOUT_FILENO);
        dup2(pipefd[1], STDERR_FILENO);
        close(pipefd[1]);
        execvp(argv[0], argv);
        dprintf(STDERR_FILENO, "failed to execute '%s': %s", argv[0], strerror(errno));
        _exit(127);
    }

    close(pipefd[1]);
    char output[512];
    size_t total = 0;
    while (total + 1 < sizeof(output)) {
        ssize_t n = read(pipefd[0], output + total, sizeof(output) - 1 - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    output[total] = '\0';
    close(pipefd[0]);

    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) {
            snprintf(errbuf, errbuf_size, "waitpid failed: %s", strerror(errno));
            return -1;
        }
    }

    if (WIFEXITED(status) && WEXITSTATUS(status) == 0) {
        return 0;
    }

    trim_trailing_ws(output);
    if (output[0] != '\0') {
        snprintf(errbuf, errbuf_size, "%s", output);
    } else if (WIFEXITED(status)) {
        snprintf(errbuf, errbuf_size, "'%s' exited with code %d", argv[0], WEXITSTATUS(status));
    } else {
        snprintf(errbuf, errbuf_size, "'%s' terminated unexpectedly", argv[0]);
    }
    return -1;
}

static void record_created(viface_mgr_t *vm, const viface_record_t *rec) {
    pthread_mutex_lock(&vm->lock);
    for (size_t i = 0; i < vm->count; i++) {
        if (strcmp(vm->items[i].name, rec->name) == 0) {
            vm->items[i] = *rec;
            pthread_mutex_unlock(&vm->lock);
            return;
        }
    }
    if (vm->count < NH_MAX_VIFACES) {
        vm->items[vm->count++] = *rec;
    }
    pthread_mutex_unlock(&vm->lock);
}

static void remove_recorded(viface_mgr_t *vm, const char *name) {
    pthread_mutex_lock(&vm->lock);
    for (size_t i = 0; i < vm->count; i++) {
        if (strcmp(vm->items[i].name, name) == 0) {
            for (size_t j = i + 1; j < vm->count; j++) {
                vm->items[j - 1] = vm->items[j];
            }
            vm->count--;
            break;
        }
    }
    pthread_mutex_unlock(&vm->lock);
}

int viface_mgr_init(viface_mgr_t *vm) {
    memset(vm, 0, sizeof(*vm));
    return pthread_mutex_init(&vm->lock, NULL);
}

void viface_mgr_destroy(viface_mgr_t *vm) {
    pthread_mutex_destroy(&vm->lock);
}

static int apply_common_opts(const char *name,
                             const char *ip_cidr,
                             int mtu,
                             int bring_up,
                             char *errbuf,
                             size_t errbuf_size) {
    if (ip_cidr != NULL && ip_cidr[0] != '\0') {
        char *cmd[] = {"ip", "addr", "add", (char *)ip_cidr, "dev", (char *)name, NULL};
        if (run_cmd(cmd, errbuf, errbuf_size) != 0) {
            return -1;
        }
    }

    if (mtu > 0) {
        char mtu_str[16];
        snprintf(mtu_str, sizeof(mtu_str), "%d", mtu);
        char *cmd[] = {"ip", "link", "set", "dev", (char *)name, "mtu", mtu_str, NULL};
        if (run_cmd(cmd, errbuf, errbuf_size) != 0) {
            return -1;
        }
    }

    if (bring_up) {
        char *cmd[] = {"ip", "link", "set", "dev", (char *)name, "up", NULL};
        if (run_cmd(cmd, errbuf, errbuf_size) != 0) {
            return -1;
        }
    }

    return 0;
}

int viface_mgr_create(viface_mgr_t *vm,
                      const viface_spec_t *spec,
                      char *errbuf,
                      size_t errbuf_size) {
    if (spec == NULL || !is_valid_ifname(spec->name)) {
        snprintf(errbuf, errbuf_size,
                 "invalid interface name (use 1-15 letters, digits, '_', '-', or '.')");
        return -1;
    }
    if (!is_valid_cidr(spec->ip_cidr)) {
        snprintf(errbuf, errbuf_size, "invalid IP/CIDR format (e.g. 10.10.0.1/24)");
        return -1;
    }
    if (spec->mtu != 0 && (spec->mtu < 68 || spec->mtu > 9000)) {
        snprintf(errbuf, errbuf_size, "MTU must be between 68 and 9000 (or 0 for default)");
        return -1;
    }

    int has_ip = tool_available("ip");
    int has_iw = tool_available("iw");

    if (!has_ip) {
        snprintf(errbuf, errbuf_size, "'ip' (iproute2) command not found on this system");
        return -1;
    }

    int is_monitor = (strcmp(spec->type, "monitor") == 0);
    int is_dummy = (strcmp(spec->type, "dummy") == 0);
    int is_veth = (strcmp(spec->type, "veth") == 0);
    int is_vlan = (strcmp(spec->type, "vlan") == 0);

    if (!is_monitor && !is_dummy && !is_veth && !is_vlan) {
        snprintf(errbuf, errbuf_size,
                 "unsupported interface type '%s' (choose dummy, veth, vlan, or monitor)",
                 spec->type);
        return -1;
    }

    viface_record_t rec;
    memset(&rec, 0, sizeof(rec));
    snprintf(rec.name, sizeof(rec.name), "%s", spec->name);
    snprintf(rec.type, sizeof(rec.type), "%s", spec->type);
    snprintf(rec.parent, sizeof(rec.parent), "%s", spec->parent);
    snprintf(rec.peer, sizeof(rec.peer), "%s", spec->peer);
    snprintf(rec.ip_cidr, sizeof(rec.ip_cidr), "%s", spec->ip_cidr);
    rec.vlan_id = spec->vlan_id;
    rec.channel = spec->channel;
    rec.mtu = spec->mtu;
    rec.is_up = spec->bring_up ? 1 : 0;

    if (is_dummy) {
        char *cmd[] = {"ip", "link", "add", (char *)spec->name, "type", "dummy", NULL};
        if (run_cmd(cmd, errbuf, errbuf_size) != 0) {
            return -1;
        }
        if (apply_common_opts(spec->name, spec->ip_cidr, spec->mtu, spec->bring_up,
                              errbuf, errbuf_size) != 0) {
            char *del[] = {"ip", "link", "del", (char *)spec->name, NULL};
            char ignore[64];
            run_cmd(del, ignore, sizeof(ignore));
            return -1;
        }
    } else if (is_veth) {
        char peer_name[sizeof(spec->peer)];
        if (spec->peer[0] != '\0') {
            snprintf(peer_name, sizeof(peer_name), "%s", spec->peer);
        } else {
            snprintf(peer_name, sizeof(peer_name), "%.11s-p", spec->name);
        }
        if (!is_valid_ifname(peer_name) || strcmp(peer_name, spec->name) == 0) {
            snprintf(errbuf, errbuf_size, "invalid peer interface name '%s'", peer_name);
            return -1;
        }
        snprintf(rec.peer, sizeof(rec.peer), "%s", peer_name);

        char *cmd[] = {"ip", "link", "add", (char *)spec->name, "type", "veth",
                       "peer", "name", peer_name, NULL};
        if (run_cmd(cmd, errbuf, errbuf_size) != 0) {
            return -1;
        }
        if (apply_common_opts(spec->name, spec->ip_cidr, spec->mtu, spec->bring_up,
                              errbuf, errbuf_size) != 0) {
            char *del[] = {"ip", "link", "del", (char *)spec->name, NULL};
            char ignore[64];
            run_cmd(del, ignore, sizeof(ignore));
            return -1;
        }
        if (spec->bring_up) {
            char *up_peer[] = {"ip", "link", "set", "dev", peer_name, "up", NULL};
            char ignore[64];
            run_cmd(up_peer, ignore, sizeof(ignore));
        }
    } else if (is_vlan) {
        if (!is_valid_ifname(spec->parent)) {
            snprintf(errbuf, errbuf_size, "VLAN requires a valid parent interface name");
            return -1;
        }
        if (spec->vlan_id < 1 || spec->vlan_id > 4094) {
            snprintf(errbuf, errbuf_size, "VLAN ID must be between 1 and 4094");
            return -1;
        }
        char vlan_str[16];
        snprintf(vlan_str, sizeof(vlan_str), "%d", spec->vlan_id);
        char *cmd[] = {"ip", "link", "add", "link", (char *)spec->parent,
                       "name", (char *)spec->name, "type", "vlan", "id", vlan_str, NULL};
        if (run_cmd(cmd, errbuf, errbuf_size) != 0) {
            return -1;
        }
        if (apply_common_opts(spec->name, spec->ip_cidr, spec->mtu, spec->bring_up,
                              errbuf, errbuf_size) != 0) {
            char *del[] = {"ip", "link", "del", (char *)spec->name, NULL};
            char ignore[64];
            run_cmd(del, ignore, sizeof(ignore));
            return -1;
        }
    } else if (is_monitor) {
        if (!has_iw) {
            snprintf(errbuf, errbuf_size,
                     "'iw' tool is required for Wi-Fi monitor interfaces (install with: sudo pacman -S iw)");
            return -1;
        }
        if (!is_valid_ifname(spec->parent)) {
            snprintf(errbuf, errbuf_size, "monitor interface requires a valid Wi-Fi parent (e.g. wlan0)");
            return -1;
        }
        if (spec->channel != 0 && (spec->channel < 1 || spec->channel > 196)) {
            snprintf(errbuf, errbuf_size, "Wi-Fi channel must be between 1 and 196 (or 0 for default)");
            return -1;
        }

        char *cmd[] = {"iw", "dev", (char *)spec->parent, "interface", "add",
                       (char *)spec->name, "type", "monitor", NULL};
        if (run_cmd(cmd, errbuf, errbuf_size) != 0) {
            if (strstr(errbuf, "(-23)") != NULL ||
                strstr(errbuf, "Too many open files") != NULL) {
                snprintf(errbuf, errbuf_size,
                         "Wi-Fi radio reached its maximum virtual interface limit (kernel -ENFILE / -23). "
                         "Your adapter already has active interfaces (e.g. wlp1s0 + mon0); "
                         "use the existing monitor interface or delete an unused virtual interface first.");
            }
            return -1;
        }

        if (spec->mtu > 0 || spec->bring_up) {
            if (apply_common_opts(spec->name, "", spec->mtu, spec->bring_up,
                                  errbuf, errbuf_size) != 0) {
                char *del[] = {"iw", "dev", (char *)spec->name, "del", NULL};
                char ignore[64];
                run_cmd(del, ignore, sizeof(ignore));
                return -1;
            }
        }

        if (spec->channel > 0) {
            char ch_str[16];
            snprintf(ch_str, sizeof(ch_str), "%d", spec->channel);
            char *ch_cmd[] = {"iw", "dev", (char *)spec->name, "set", "channel", ch_str, NULL};
            if (run_cmd(ch_cmd, errbuf, errbuf_size) != 0) {
                /* Keep monitor interface created, just report channel warning via error. */
                record_created(vm, &rec);
                return -1;
            }
        }
    }

    record_created(vm, &rec);
    return 0;
}

int viface_mgr_delete(viface_mgr_t *vm,
                      const char *name,
                      char *errbuf,
                      size_t errbuf_size) {
    if (!is_valid_ifname(name)) {
        snprintf(errbuf, errbuf_size, "invalid interface name");
        return -1;
    }

    /* Check if this interface was recorded as a Wi-Fi monitor interface. */
    int was_monitor = 0;
    pthread_mutex_lock(&vm->lock);
    for (size_t i = 0; i < vm->count; i++) {
        if (strcmp(vm->items[i].name, name) == 0 &&
            strcmp(vm->items[i].type, "monitor") == 0) {
            was_monitor = 1;
            break;
        }
    }
    pthread_mutex_unlock(&vm->lock);

    if (was_monitor && tool_available("iw")) {
        char *cmd[] = {"iw", "dev", (char *)name, "del", NULL};
        if (run_cmd(cmd, errbuf, errbuf_size) == 0) {
            remove_recorded(vm, name);
            return 0;
        }
    }

    if (!tool_available("ip")) {
        snprintf(errbuf, errbuf_size, "'ip' command not found");
        return -1;
    }

    char *cmd[] = {"ip", "link", "del", (char *)name, NULL};
    if (run_cmd(cmd, errbuf, errbuf_size) != 0) {
        if (tool_available("iw")) {
            char *iwcmd[] = {"iw", "dev", (char *)name, "del", NULL};
            if (run_cmd(iwcmd, errbuf, errbuf_size) == 0) {
                remove_recorded(vm, name);
                return 0;
            }
        }
        return -1;
    }

    remove_recorded(vm, name);
    return 0;
}

static int is_pseudo_capture_iface(const char *name) {
    if (name == NULL) return 0;
    if (strcmp(name, "any") == 0 ||
        strcmp(name, "nflog") == 0 ||
        strcmp(name, "nfqueue") == 0 ||
        strcmp(name, "dbus-system") == 0 ||
        strcmp(name, "dbus-session") == 0 ||
        strcmp(name, "bluetooth-monitor") == 0) {
        return 1;
    }
    if (strncmp(name, "bluetooth", 9) == 0 && isdigit((unsigned char)name[9])) {
        return 1;
    }
    return 0;
}

static int is_pseudo_capture_device(const char *name) {
    if (name == NULL) return 0;
    if (strcmp(name, "dbus-system") == 0 ||
        strcmp(name, "dbus-session") == 0 ||
        strcmp(name, "bluetooth-monitor") == 0 ||
        strcmp(name, "nflog") == 0 ||
        strcmp(name, "nfqueue") == 0 ||
        strcmp(name, "any") == 0) {
        return 1;
    }
    if (strncmp(name, "bluetooth", 9) == 0 && isdigit((unsigned char)name[9])) {
        return 1;
    }
    return 0;
}

int viface_mgr_set_state(viface_mgr_t *vm,
                         const char *name,
                         int up,
                         char *errbuf,
                         size_t errbuf_size) {
    if (!is_valid_ifname(name)) {
        snprintf(errbuf, errbuf_size, "invalid interface name");
        return -1;
    }
    if (is_pseudo_capture_device(name)) {
        snprintf(errbuf, errbuf_size,
                 "'%s' is a capture-only bus/pseudo-device, not an 'ip link' network interface — start capture directly on it.",
                 name);
        return -1;
    }
    if (is_pseudo_capture_iface(name)) {
        snprintf(errbuf, errbuf_size,
                 "'%s' is a capture-only bus/pseudo-device, not an 'ip link' network interface. "
                 "Start capture directly on it from the Capture tab.", name);
        return -1;
    }
    if (!tool_available("ip")) {
        snprintf(errbuf, errbuf_size, "'ip' command not found");
        return -1;
    }
    char *cmd[] = {"ip", "link", "set", "dev", (char *)name, up ? "up" : "down", NULL};
    if (run_cmd(cmd, errbuf, errbuf_size) != 0) return -1;

    pthread_mutex_lock(&vm->lock);
    for (size_t i = 0; i < vm->count; i++) {
        if (strcmp(vm->items[i].name, name) == 0) {
            vm->items[i].is_up = up ? 1 : 0;
            break;
        }
    }
    pthread_mutex_unlock(&vm->lock);
    return 0;
}

int viface_mgr_rename(viface_mgr_t *vm,
                      const char *old_name,
                      const char *new_name,
                      char *errbuf,
                      size_t errbuf_size) {
    if (!is_valid_ifname(old_name) || !is_valid_ifname(new_name)) {
        snprintf(errbuf, errbuf_size, "invalid interface name (1-15 alphanumeric/._- chars)");
        return -1;
    }
    if (is_pseudo_capture_device(old_name)) {
        snprintf(errbuf, errbuf_size,
                 "'%s' is a capture-only bus/pseudo-device and cannot be renamed.",
                 old_name);
        return -1;
    }
    if (is_pseudo_capture_iface(old_name)) {
        snprintf(errbuf, errbuf_size,
                 "'%s' is a capture-only bus/pseudo-device and cannot be renamed with 'ip link'.",
                 old_name);
        return -1;
    }
    if (!tool_available("ip")) {
        snprintf(errbuf, errbuf_size, "'ip' command not found");
        return -1;
    }
    char *down_cmd[] = {"ip", "link", "set", "dev", (char *)old_name, "down", NULL};
    (void)run_cmd(down_cmd, errbuf, errbuf_size);

    char *ren_cmd[] = {"ip", "link", "set", "dev", (char *)old_name, "name", (char *)new_name, NULL};
    if (run_cmd(ren_cmd, errbuf, errbuf_size) != 0) return -1;

    char *up_cmd[] = {"ip", "link", "set", "dev", (char *)new_name, "up", NULL};
    (void)run_cmd(up_cmd, errbuf, errbuf_size);

    pthread_mutex_lock(&vm->lock);
    for (size_t i = 0; i < vm->count; i++) {
        if (strcmp(vm->items[i].name, old_name) == 0) {
            snprintf(vm->items[i].name, sizeof(vm->items[i].name), "%s", new_name);
            break;
        }
    }
    pthread_mutex_unlock(&vm->lock);
    return 0;
}

int viface_mgr_set_channel(viface_mgr_t *vm,
                           const char *name,
                           int channel,
                           char *errbuf,
                           size_t errbuf_size) {
    if (!is_valid_ifname(name)) {
        snprintf(errbuf, errbuf_size, "invalid interface name");
        return -1;
    }
    if (channel < 1 || channel > 196) {
        snprintf(errbuf, errbuf_size, "channel must be between 1 and 196");
        return -1;
    }
    if (!tool_available("iw")) {
        snprintf(errbuf, errbuf_size, "'iw' command not found");
        return -1;
    }
    char ch_buf[16];
    snprintf(ch_buf, sizeof(ch_buf), "%d", channel);
    char *cmd[] = {"iw", "dev", (char *)name, "set", "channel", ch_buf, NULL};
    if (run_cmd(cmd, errbuf, errbuf_size) != 0) return -1;

    pthread_mutex_lock(&vm->lock);
    for (size_t i = 0; i < vm->count; i++) {
        if (strcmp(vm->items[i].name, name) == 0) {
            vm->items[i].channel = channel;
            break;
        }
    }
    pthread_mutex_unlock(&vm->lock);
    return 0;
}

void viface_mgr_serialize_json(viface_mgr_t *vm, strbuf_t *sb) {
    int has_ip = tool_available("ip");
    int has_iw = tool_available("iw");
    int is_root = (geteuid() == 0);

    sb_append_fmt(sb, "{\"capabilities\":{\"ip\":%s,\"iw\":%s,\"root\":%s},\"virtual\":[",
                  has_ip ? "true" : "false",
                  has_iw ? "true" : "false",
                  is_root ? "true" : "false");

    pthread_mutex_lock(&vm->lock);
    for (size_t i = 0; i < vm->count; i++) {
        const viface_record_t *r = &vm->items[i];
        if (i > 0) sb_append_char(sb, ',');
        sb_append_str(sb, "{\"name\":");
        sb_append_json_str(sb, r->name);
        sb_append_str(sb, ",\"type\":");
        sb_append_json_str(sb, r->type);
        sb_append_str(sb, ",\"parent\":");
        sb_append_json_str(sb, r->parent);
        sb_append_str(sb, ",\"peer\":");
        sb_append_json_str(sb, r->peer);
        sb_append_str(sb, ",\"ip_cidr\":");
        sb_append_json_str(sb, r->ip_cidr);
        sb_append_fmt(sb, ",\"vlan_id\":%d,\"channel\":%d,\"mtu\":%d,\"up\":%s}",
                      r->vlan_id, r->channel, r->mtu, r->is_up ? "true" : "false");
    }
    pthread_mutex_unlock(&vm->lock);

    sb_append_str(sb, "]}");
}

/* ---------- RFKill manager (delegated to Bedrock) ---------- */

void viface_mgr_serialize_rfkill_json(strbuf_t *sb) {
    bedrock_rfkill_list_t list;
    char err[BEDROCK_ERRBUF_SIZE] = "";
    bedrock_status_t st = bedrock_list_rfkill(&list, err, sizeof(err));

    if (st == BEDROCK_ERR_UNSUPPORTED) {
        sb_append_str(sb, "{\"ok\":true,\"supported\":false,\"error\":");
        sb_append_json_str(sb, err[0] ? err : bedrock_strerror(st));
        sb_append_str(sb, ",\"devices\":[]}");
        return;
    }
    if (st != BEDROCK_OK) {
        sb_append_str(sb, "{\"ok\":true,\"supported\":true,\"error\":");
        sb_append_json_str(sb, err[0] ? err : bedrock_strerror(st));
        sb_append_str(sb, ",\"devices\":[]}");
        return;
    }

    sb_append_str(sb, "{\"ok\":true,\"supported\":true,\"devices\":[");
    for (size_t i = 0; i < list.count; i++) {
        const bedrock_rfkill_device_t *d = &list.items[i];
        if (i > 0) sb_append_char(sb, ',');
        sb_append_fmt(sb, "{\"id\":%d,\"name\":", d->id);
        sb_append_json_str(sb, d->name ? d->name : "");
        sb_append_str(sb, ",\"type\":");
        sb_append_json_str(sb, d->type ? d->type : "unknown");
        sb_append_fmt(sb, ",\"soft\":%s,\"hard\":%s}",
                      d->soft_blocked ? "true" : "false",
                      d->hard_blocked ? "true" : "false");
    }
    sb_append_str(sb, "]}");
    bedrock_free_rfkill(&list);
}

int viface_mgr_set_rfkill(const char *target,
                          int block,
                          char *errbuf,
                          size_t errbuf_size) {
    bedrock_status_t st = bedrock_set_rfkill(target, block, errbuf, errbuf_size);
    if (st != BEDROCK_OK) {
        if (errbuf && errbuf_size > 0 && errbuf[0] == '\0') {
            snprintf(errbuf, errbuf_size, "%s", bedrock_strerror(st));
        }
        return -1;
    }
    return 0;
}
