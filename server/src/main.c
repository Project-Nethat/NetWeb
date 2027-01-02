#define _DEFAULT_SOURCE

#include "nethat_server.h"

#include <ctype.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static nethat_server_t *g_server = NULL;

static void handle_signal(int sig) {
    (void)sig;
    nethat_server_stop(g_server);
}

static void trim_whitespace(char *s) {
    size_t len = strlen(s);
    while (len > 0 && isspace((unsigned char)s[len - 1])) {
        s[--len] = '\0';
    }
    size_t start = 0;
    while (s[start] != '\0' && isspace((unsigned char)s[start])) {
        start++;
    }
    if (start > 0) {
        memmove(s, s + start, strlen(s + start) + 1);
    }
}

static int parse_port(const char *s, uint16_t *out_port) {
    char *end = NULL;
    long val = strtol(s, &end, 10);
    if (s[0] == '\0' || end == NULL || *end != '\0' || val < 1 || val > 65535) {
        return 0;
    }
    *out_port = (uint16_t)val;
    return 1;
}

static void prompt_line(const char *prompt, char *out, size_t out_size) {
    printf("%s", prompt);
    fflush(stdout);
    if (fgets(out, (int)out_size, stdin) == NULL) {
        out[0] = '\0';
        return;
    }
    trim_whitespace(out);
}

static void print_usage(const char *prog) {
    printf("Usage: %s [options]\n\n"
           "Options:\n"
           "  -H, --host <addr>    Bind address (default: 127.0.0.1)\n"
           "  -p, --port <port>    TCP port 1..65535 (default: 8080)\n"
           "  -w, --web-dir <dir>  Path to static web UI assets (default: web)\n"
           "      --no-prompt      Skip interactive host/port prompts\n"
           "  -h, --help           Show this help message\n",
           prog);
}

int main(int argc, char **argv) {
    nethat_server_config_t cfg = nethat_server_config_default();
    int host_set = 0;
    int port_set = 0;
    int no_prompt = 0;

    for (int i = 1; i < argc; i++) {
        if ((strcmp(argv[i], "-H") == 0 || strcmp(argv[i], "--host") == 0) && i + 1 < argc) {
            snprintf(cfg.host, sizeof(cfg.host), "%s", argv[++i]);
            host_set = 1;
        } else if ((strcmp(argv[i], "-p") == 0 || strcmp(argv[i], "--port") == 0) && i + 1 < argc) {
            if (!parse_port(argv[++i], &cfg.port)) {
                fprintf(stderr, "Error: invalid port '%s' (must be 1..65535).\n", argv[i]);
                return 1;
            }
            port_set = 1;
        } else if ((strcmp(argv[i], "-w") == 0 || strcmp(argv[i], "--web-dir") == 0) && i + 1 < argc) {
            snprintf(cfg.web_dir, sizeof(cfg.web_dir), "%s", argv[++i]);
        } else if (strcmp(argv[i], "--no-prompt") == 0) {
            no_prompt = 1;
        } else if (strcmp(argv[i], "-h") == 0 || strcmp(argv[i], "--help") == 0) {
            print_usage(argv[0]);
            return 0;
        } else {
            fprintf(stderr, "Error: unknown argument '%s'.\n", argv[i]);
            print_usage(argv[0]);
            return 1;
        }
    }

    if (!no_prompt && isatty(STDIN_FILENO)) {
        char line[64];
        if (!host_set) {
            prompt_line("Bind address [127.0.0.1]: ", line, sizeof(line));
            if (line[0] != '\0') {
                snprintf(cfg.host, sizeof(cfg.host), "%s", line);
            }
        }
        if (!port_set) {
            while (1) {
                prompt_line("Port [8080]: ", line, sizeof(line));
                if (line[0] == '\0') {
                    cfg.port = NETHAT_DEFAULT_PORT;
                    break;
                }
                if (parse_port(line, &cfg.port)) {
                    break;
                }
                printf("Please enter a valid port number between 1 and 65535.\n");
            }
        }
    }

    if (cfg.host[0] == '\0') {
        snprintf(cfg.host, sizeof(cfg.host), "%s", NETHAT_DEFAULT_HOST);
    }

    /* If default relative 'web' isn't in CWD (e.g. launched via $PATH), resolve next to binary. */
    if (access(cfg.web_dir, R_OK) != 0) {
        char exe[512];
        ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
        if (n > 0) {
            exe[n] = '\0';
            char *slash = strrchr(exe, '/');
            if (slash) {
                *slash = '\0';
                char cand[600];
                snprintf(cand, sizeof(cand), "%s/../web", exe);
                if (access(cand, R_OK) == 0) {
                    snprintf(cfg.web_dir, sizeof(cfg.web_dir), "%s", cand);
                } else {
                    snprintf(cand, sizeof(cand), "%s/web", exe);
                    if (access(cand, R_OK) == 0) {
                        snprintf(cfg.web_dir, sizeof(cfg.web_dir), "%s", cand);
                    }
                }
            }
        }
    }

    char errbuf[256];
    nethat_server_t *server = NULL;
    if (nethat_server_create(&cfg, &server, errbuf, sizeof(errbuf)) != 0) {
        fprintf(stderr, "Failed to start Readwire server: %s\n", errbuf);
        return 1;
    }

    g_server = server;
    signal(SIGINT, handle_signal);
    signal(SIGTERM, handle_signal);

    printf("\n"
           "  ____                _          _          \n"
           " |  _ \\ ___  __ _  __| |_      _(_)_ __ ___ \n"
           " | |_) / _ \\/ _` |/ _` \\ \\ /\\ / / | '__/ _ \\\n"
           " |  _ <  __/ (_| | (_| |\\ V  V /| | | |  __/\n"
           " |_| \\_\\___|\\__,_|\\__,_| \\_/\\_/ |_|_|  \\___|\n"
           "\n"
           "  Readwire Packet Analysis Server is running!\n"
           "  Open in browser: http://%s:%u\n"
           "  Press Ctrl+C to stop.\n\n",
           nethat_server_host(server),
           (unsigned)nethat_server_port(server));

    int rc = nethat_server_run(server);
    printf("\nShutting down Readwire server...\n");

    g_server = NULL;
    nethat_server_destroy(server);
    return (rc == 0) ? 0 : 1;
}
