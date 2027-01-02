#ifndef NETHAT_SERVER_H
#define NETHAT_SERVER_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define NETHAT_DEFAULT_HOST    "127.0.0.1"
#define NETHAT_DEFAULT_PORT    8080
#define NETHAT_DEFAULT_WEB_DIR "web"

/**
 * Configuration for the Readwire local HTTP streaming server.
 */
typedef struct nethat_server_config {
    char host[64];         /* Bind IPv4/IPv6 address, default "127.0.0.1" */
    uint16_t port;         /* TCP port (1..65535), default 8080 */
    char web_dir[256];     /* Directory containing index.html, styles.css, app.js */
} nethat_server_config_t;

/**
 * Opaque server handle.
 */
typedef struct nethat_server nethat_server_t;

/**
 * Returns a config initialized to localhost defaults (127.0.0.1:8080, "web").
 */
nethat_server_config_t nethat_server_config_default(void);

/**
 * Creates a server bound to `config->host:config->port`.
 * Does not start accepting connections until nethat_server_run() is called.
 * Returns 0 on success, or -1 on error (details in `errbuf`).
 */
int nethat_server_create(const nethat_server_config_t *config,
                         nethat_server_t **out_server,
                         char *errbuf,
                         size_t errbuf_size);

/**
 * Returns the actual TCP port the server is bound to.
 */
uint16_t nethat_server_port(const nethat_server_t *server);

/**
 * Returns the bind address string configured on `server`.
 */
const char *nethat_server_host(const nethat_server_t *server);

/**
 * Blocks while accepting and serving HTTP & SSE requests until
 * nethat_server_stop() is called.
 * Returns 0 on graceful shutdown, or -1 on fatal error.
 */
int nethat_server_run(nethat_server_t *server);

/**
 * Signals the server loop to stop accepting new connections and shut down.
 * Safe to call from a signal handler or another thread.
 */
void nethat_server_stop(nethat_server_t *server);

/**
 * Stops any active capture, closes the listening socket, and frees memory.
 * Safe to call on NULL.
 */
void nethat_server_destroy(nethat_server_t *server);

#ifdef __cplusplus
}
#endif

#endif /* NETHAT_SERVER_H */
