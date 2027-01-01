#define _XOPEN_SOURCE 700
#define _DEFAULT_SOURCE

#include "server_internal.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/select.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

static void ring_push_locked(pty_session_t *s, const uint8_t *data, size_t n) {
    for (size_t i = 0; i < n; i++) {
        size_t pos = (size_t)(s->write_seq % NH_PTY_BUF_SIZE);
        s->buf[pos] = data[i];
        s->write_seq++;
    }
    if (s->write_seq > NH_PTY_BUF_SIZE) {
        s->min_seq = s->write_seq - NH_PTY_BUF_SIZE;
    }
    pthread_cond_broadcast(&s->cond);
}

static void *pty_reader_main(void *arg) {
    pty_session_t *s = (pty_session_t *)arg;
    uint8_t tmp[4096];

    for (;;) {
        pthread_mutex_lock(&s->lock);
        int fd = s->master_fd;
        int stop = s->stop_req;
        pthread_mutex_unlock(&s->lock);
        if (stop || fd < 0) break;

        fd_set rfds;
        FD_ZERO(&rfds);
        FD_SET(fd, &rfds);
        struct timeval tv;
        tv.tv_sec = 0;
        tv.tv_usec = 100000;
        int rc = select(fd + 1, &rfds, NULL, NULL, &tv);
        if (rc < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (rc == 0) continue;

        ssize_t n = read(fd, tmp, sizeof(tmp));
        if (n > 0) {
            pthread_mutex_lock(&s->lock);
            ring_push_locked(s, tmp, (size_t)n);
            pthread_mutex_unlock(&s->lock);
        } else if (n < 0 && errno == EINTR) {
            continue;
        } else {
            break;
        }
    }

    pthread_mutex_lock(&s->lock);
    pid_t pid = s->child_pid;
    int status = 0;
    if (pid > 0) {
        waitpid(pid, &status, 0);
        s->exit_code = WIFEXITED(status) ? WEXITSTATUS(status) : -1;
        s->child_pid = -1;
    }
    if (s->master_fd >= 0) {
        close(s->master_fd);
        s->master_fd = -1;
    }
    s->running = 0;
    s->thread_active = 0;
    pthread_cond_broadcast(&s->cond);
    pthread_mutex_unlock(&s->lock);
    return NULL;
}

static void session_stop_internal(pty_session_t *s) {
    if (s == NULL) return;
    pthread_mutex_lock(&s->lock);
    s->stop_req = 1;
    pid_t pid = s->child_pid;
    pthread_cond_broadcast(&s->cond);
    pthread_mutex_unlock(&s->lock);

    if (pid > 0) {
        kill(pid, SIGHUP);
        kill(pid, SIGTERM);
    }
    for (int i = 0; i < 40; i++) {
        pthread_mutex_lock(&s->lock);
        int active = s->thread_active;
        pthread_mutex_unlock(&s->lock);
        if (!active) break;
        usleep(15000);
    }
}

static void session_free(pty_session_t *s) {
    if (s == NULL) return;
    session_stop_internal(s);
    pthread_cond_destroy(&s->cond);
    pthread_mutex_destroy(&s->lock);
    free(s);
}

int pty_mgr_init(pty_mgr_t *pm, alpine_mgr_t *alpine) {
    memset(pm, 0, sizeof(*pm));
    pthread_mutex_init(&pm->pool_lock, NULL);
    pm->next_id = 1;
    pm->alpine = alpine;
    return 0;
}

void pty_mgr_destroy(pty_mgr_t *pm) {
    if (pm == NULL) return;
    pthread_mutex_lock(&pm->pool_lock);
    pty_session_t *to_free[NH_MAX_PTY_SESSIONS];
    for (int i = 0; i < NH_MAX_PTY_SESSIONS; i++) {
        to_free[i] = pm->sessions[i];
        pm->sessions[i] = NULL;
    }
    pthread_mutex_unlock(&pm->pool_lock);

    for (int i = 0; i < NH_MAX_PTY_SESSIONS; i++) {
        session_free(to_free[i]);
    }
    pthread_mutex_destroy(&pm->pool_lock);
}

pty_session_t *pty_mgr_find(pty_mgr_t *pm, uint32_t id) {
    if (pm == NULL) return NULL;
    pthread_mutex_lock(&pm->pool_lock);
    pty_session_t *found = NULL;
    for (int i = 0; i < NH_MAX_PTY_SESSIONS; i++) {
        pty_session_t *s = pm->sessions[i];
        if (s != NULL && s->in_use && (id == 0 || s->id == id)) {
            found = s;
            break;
        }
    }
    pthread_mutex_unlock(&pm->pool_lock);
    return found;
}

int pty_mgr_create_session(pty_mgr_t *pm,
                           const char *mode,
                           const char *name,
                           int cols,
                           int rows,
                           uint32_t *out_id,
                           char *errbuf,
                           size_t errbuf_size) {
    if (pm == NULL) return -1;
    if (cols < 20) cols = 80;
    if (cols > 320) cols = 320;
    if (rows < 6) rows = 24;
    if (rows > 120) rows = 120;

    const char *use_mode = (mode != NULL && strcmp(mode, "host") == 0) ? "host" : "alpine";
    if (strcmp(use_mode, "alpine") == 0 && !alpine_mgr_is_ready(pm->alpine)) {
        if (errbuf && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size,
                     "Alpine Linux rootfs is not bootstrapped yet. Click 'Bootstrap Alpine' first.");
        }
        return -1;
    }

    int slot = -1;
    uint32_t new_id = 0;
    pthread_mutex_lock(&pm->pool_lock);
    for (int i = 0; i < NH_MAX_PTY_SESSIONS; i++) {
        if (pm->sessions[i] == NULL) {
            slot = i;
            break;
        }
    }
    if (slot < 0) {
        pthread_mutex_unlock(&pm->pool_lock);
        if (errbuf && errbuf_size > 0) {
            snprintf(errbuf, errbuf_size, "Maximum of %d terminal sessions reached.", NH_MAX_PTY_SESSIONS);
        }
        return -1;
    }

    pty_session_t *s = calloc(1, sizeof(*s));
    if (s == NULL) {
        pthread_mutex_unlock(&pm->pool_lock);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "out of memory");
        return -1;
    }
    new_id = pm->next_id++;
    s->in_use = 1;
    s->id = new_id;
    s->master_fd = -1;
    s->child_pid = -1;
    s->cols = cols;
    s->rows = rows;
    s->alpine = pm->alpine;
    snprintf(s->mode, sizeof(s->mode), "%s", use_mode);
    if (name != NULL && name[0] != '\0') {
        snprintf(s->name, sizeof(s->name), "%s", name);
    } else {
        snprintf(s->name, sizeof(s->name), "%s-%u", use_mode, (unsigned)new_id);
    }
    pthread_mutex_init(&s->lock, NULL);
    pthread_cond_init(&s->cond, NULL);
    pm->sessions[slot] = s;
    pthread_mutex_unlock(&pm->pool_lock);

    int mfd = posix_openpt(O_RDWR | O_NOCTTY);
    if (mfd < 0) {
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "posix_openpt failed: %s", strerror(errno));
        goto fail;
    }
    if (grantpt(mfd) != 0 || unlockpt(mfd) != 0) {
        close(mfd);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "grantpt/unlockpt failed");
        goto fail;
    }
    char *sname = ptsname(mfd);
    if (sname == NULL) {
        close(mfd);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "ptsname failed");
        goto fail;
    }
    char slave_path[128];
    snprintf(slave_path, sizeof(slave_path), "%s", sname);

    struct winsize ws;
    memset(&ws, 0, sizeof(ws));
    ws.ws_col = (unsigned short)cols;
    ws.ws_row = (unsigned short)rows;
    ioctl(mfd, TIOCSWINSZ, &ws);

    pid_t pid = fork();
    if (pid < 0) {
        close(mfd);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "fork failed: %s", strerror(errno));
        goto fail;
    }

    if (pid == 0) {
        close(mfd);
        setsid();
        int sfd = open(slave_path, O_RDWR);
        if (sfd < 0) _exit(126);
        ioctl(sfd, TIOCSCTTY, 0);
        ioctl(sfd, TIOCSWINSZ, &ws);
        dup2(sfd, STDIN_FILENO);
        dup2(sfd, STDOUT_FILENO);
        dup2(sfd, STDERR_FILENO);
        if (sfd > 2) close(sfd);

        setenv("TERM", "xterm-256color", 1);
        setenv("NETHAT_API", pm->alpine->api_url, 1);

        if (strcmp(use_mode, "alpine") == 0) {
            char *argv[36];
            int ai = 0;
            argv[ai++] = "bwrap";
            if (geteuid() != 0) {
                argv[ai++] = "--unshare-user";
                argv[ai++] = "--uid";
                argv[ai++] = "0";
                argv[ai++] = "--gid";
                argv[ai++] = "0";
            }
            argv[ai++] = "--bind"; argv[ai++] = pm->alpine->rootfs_dir; argv[ai++] = "/";
            argv[ai++] = "--dev";  argv[ai++] = "/dev";
            argv[ai++] = "--proc"; argv[ai++] = "/proc";
            argv[ai++] = "--tmpfs"; argv[ai++] = "/tmp";
            argv[ai++] = "--bind"; argv[ai++] = pm->alpine->workspace_dir; argv[ai++] = "/workspace";
            argv[ai++] = "--bind"; argv[ai++] = pm->alpine->packets_dir; argv[ai++] = "/nethat/packets";
            argv[ai++] = "--share-net";
            argv[ai++] = "--die-with-parent";
            argv[ai++] = "--chdir"; argv[ai++] = "/workspace";
            argv[ai++] = "--setenv"; argv[ai++] = "TERM"; argv[ai++] = "xterm-256color";
            argv[ai++] = "--setenv"; argv[ai++] = "HOME"; argv[ai++] = "/root";
            argv[ai++] = "--setenv"; argv[ai++] = "PATH"; argv[ai++] = "/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
            argv[ai++] = "--setenv"; argv[ai++] = "NETHAT_API"; argv[ai++] = pm->alpine->api_url;
            argv[ai++] = "/bin/sh";
            argv[ai++] = "-l";
            argv[ai++] = NULL;
            execvp("bwrap", argv);
            _exit(127);
        } else {
            const char *shell = getenv("SHELL");
            if (shell == NULL || shell[0] == '\0') shell = "/bin/sh";
            char *argv[] = { (char *)shell, "-l", NULL };
            execvp(shell, argv);
            _exit(127);
        }
    }

    pthread_mutex_lock(&s->lock);
    s->master_fd = mfd;
    s->child_pid = pid;
    s->running = 1;
    s->thread_active = 1;
    pthread_t th;
    if (pthread_create(&th, NULL, pty_reader_main, s) != 0) {
        s->thread_active = 0;
        s->running = 0;
        close(mfd);
        s->master_fd = -1;
        kill(pid, SIGTERM);
        waitpid(pid, NULL, 0);
        s->child_pid = -1;
        pthread_mutex_unlock(&s->lock);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "failed to create PTY reader thread");
        goto fail;
    }
    pthread_detach(th);
    pthread_cond_broadcast(&s->cond);
    pthread_mutex_unlock(&s->lock);

    if (out_id != NULL) *out_id = new_id;
    return 0;

fail:
    pthread_mutex_lock(&pm->pool_lock);
    pm->sessions[slot] = NULL;
    pthread_mutex_unlock(&pm->pool_lock);
    session_free(s);
    return -1;
}

int pty_mgr_stop_session(pty_mgr_t *pm, uint32_t id) {
    pty_session_t *s = pty_mgr_find(pm, id);
    if (s == NULL) return -1;
    session_stop_internal(s);
    return 0;
}

int pty_mgr_close_session(pty_mgr_t *pm, uint32_t id) {
    if (pm == NULL) return -1;
    pthread_mutex_lock(&pm->pool_lock);
    pty_session_t *target = NULL;
    for (int i = 0; i < NH_MAX_PTY_SESSIONS; i++) {
        if (pm->sessions[i] != NULL && pm->sessions[i]->id == id) {
            target = pm->sessions[i];
            pm->sessions[i] = NULL;
            break;
        }
    }
    pthread_mutex_unlock(&pm->pool_lock);
    if (target == NULL) return -1;
    session_free(target);
    return 0;
}

int pty_mgr_rename_session(pty_mgr_t *pm, uint32_t id, const char *name) {
    pty_session_t *s = pty_mgr_find(pm, id);
    if (s == NULL || name == NULL || name[0] == '\0') return -1;
    pthread_mutex_lock(&s->lock);
    snprintf(s->name, sizeof(s->name), "%s", name);
    pthread_mutex_unlock(&s->lock);
    return 0;
}

int pty_mgr_write_session(pty_mgr_t *pm, uint32_t id, const char *data, size_t len) {
    if (data == NULL || len == 0) return -1;
    pty_session_t *s = pty_mgr_find(pm, id);
    if (s == NULL) return -1;
    pthread_mutex_lock(&s->lock);
    int fd = s->master_fd;
    int running = s->running;
    pthread_mutex_unlock(&s->lock);
    if (!running || fd < 0) return -1;

    size_t sent = 0;
    while (sent < len) {
        ssize_t n = write(fd, data + sent, len - sent);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        sent += (size_t)n;
    }
    return 0;
}

int pty_mgr_resize_session(pty_mgr_t *pm, uint32_t id, int cols, int rows) {
    pty_session_t *s = pty_mgr_find(pm, id);
    if (s == NULL) return -1;
    if (cols < 20) cols = 20;
    if (cols > 320) cols = 320;
    if (rows < 6) rows = 6;
    if (rows > 120) rows = 120;
    pthread_mutex_lock(&s->lock);
    s->cols = cols;
    s->rows = rows;
    int fd = s->master_fd;
    pthread_mutex_unlock(&s->lock);
    if (fd < 0) return 0;
    struct winsize ws;
    memset(&ws, 0, sizeof(ws));
    ws.ws_col = (unsigned short)cols;
    ws.ws_row = (unsigned short)rows;
    return ioctl(fd, TIOCSWINSZ, &ws);
}

void pty_mgr_serialize_session_json(pty_session_t *s, strbuf_t *sb) {
    if (s == NULL) {
        sb_append_str(sb, "{\"running\":false,\"id\":0,\"pid\":-1,\"cols\":100,\"rows\":28,\"exit_code\":0,\"seq\":0,\"mode\":\"alpine\",\"name\":\"\"}");
        return;
    }
    pthread_mutex_lock(&s->lock);
    sb_append_fmt(sb,
                  "{\"id\":%u,\"running\":%s,\"pid\":%d,\"cols\":%d,\"rows\":%d,\"exit_code\":%d,\"seq\":%llu,\"mode\":",
                  (unsigned)s->id,
                  s->running ? "true" : "false",
                  (int)s->child_pid,
                  s->cols,
                  s->rows,
                  s->exit_code,
                  (unsigned long long)s->write_seq);
    sb_append_json_str(sb, s->mode);
    sb_append_str(sb, ",\"name\":");
    sb_append_json_str(sb, s->name);
    sb_append_char(sb, '}');
    pthread_mutex_unlock(&s->lock);
}

void pty_mgr_serialize_sessions_json(pty_mgr_t *pm, strbuf_t *sb) {
    sb_append_char(sb, '[');
    pthread_mutex_lock(&pm->pool_lock);
    int first = 1;
    for (int i = 0; i < NH_MAX_PTY_SESSIONS; i++) {
        pty_session_t *s = pm->sessions[i];
        if (s != NULL && s->in_use) {
            if (!first) sb_append_char(sb, ',');
            pty_mgr_serialize_session_json(s, sb);
            first = 0;
        }
    }
    pthread_mutex_unlock(&pm->pool_lock);
    sb_append_char(sb, ']');
}

void pty_mgr_serialize_status_json(pty_mgr_t *pm, strbuf_t *sb) {
    pty_session_t *first = pty_mgr_find(pm, 0);
    pty_mgr_serialize_session_json(first, sb);
}
