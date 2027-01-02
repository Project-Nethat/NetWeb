#ifndef NETHAT_SERVER_INTERNAL_H
#define NETHAT_SERVER_INTERNAL_H

#include "bedcode.h"
#include "bedins.h"
#include "bedpy.h"
#include "bedrock.h"
#include "nethat_server.h"

#include <pthread.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

#define NH_RING_SIZE       50
#define NH_RAW_PREVIEW_MAX 512
#define NH_TIME_BUCKETS    60
#define NH_MAX_PROTO_ITEMS 16
#define NH_MAX_TALKERS     64
#define NH_MAX_PORTS       64

/* ---------- Dynamic string / JSON builder (json_util.c) ---------- */

typedef struct strbuf {
    char *data;
    size_t len;
    size_t cap;
    int oom;
} strbuf_t;

void sb_init(strbuf_t *sb);
void sb_free(strbuf_t *sb);
void sb_append_mem(strbuf_t *sb, const char *s, size_t n);
void sb_append_str(strbuf_t *sb, const char *s);
void sb_append_char(strbuf_t *sb, char c);
void sb_append_fmt(strbuf_t *sb, const char *fmt, ...);
void sb_append_json_str(strbuf_t *sb, const char *s);

/* Minimal JSON body string extractor (handles escapes cleanly). */
int json_get_string(const char *json, const char *key, char *out, size_t out_size);
int json_get_int(const char *json, const char *key, int *out_val);

/* ---------- Capture manager & live analytics (capture_mgr.c) ---------- */

typedef struct stored_packet {
    uint64_t id;
    uint64_t timestamp_us;
    uint32_t captured_len;
    uint32_t wire_len;
    uint32_t bedcode_id;
    uint32_t bedcode_ids[BEDINS_MAX_STACK_IDS];
    size_t bedcode_id_count;
    uint8_t raw_preview[NH_RAW_PREVIEW_MAX];
    uint16_t raw_preview_len;
    bedcode_packet_t decoded;
    char *bedins_json;      /* Exact nested JSON tree supplied by bedcode/bedins */
} stored_packet_t;

typedef struct kv_count {
    char name[48];
    uint64_t count;
    uint64_t bytes;
} kv_count_t;

typedef struct port_count {
    uint16_t port;
    char proto[BEDCODE_PROTO_LEN];
    uint64_t count;
} port_count_t;

typedef struct time_bucket {
    uint64_t sec;
    uint64_t packets;
    uint64_t bytes;
} time_bucket_t;

typedef struct capture_mgr {
    pthread_mutex_t lock;
    pthread_cond_t cond;
    pthread_t thread;
    int thread_active;

    int running;
    int is_offline;
    char source[256];       /* Interface name or .pcap file path */
    char filter[256];
    char datalink[32];
    char last_error[BEDROCK_ERRBUF_SIZE + 64];
    int has_error;

    bedrock_session_t *session;
    bedrock_writer_t *recorder;
    char session_pcap[256];
    char saved_pcap[256];
    bedcode_link_t link_type;
    uint64_t start_time_us;

    /* Optional shared .trs engine & Python runner hooks (set by server) */
    pthread_mutex_t *bedins_lock;
    bedins_engine_t **bedins_ref;
    bedpy_t *py;

    /* Ring buffer of recent decoded packets */
    stored_packet_t ring[NH_RING_SIZE];
    uint64_t next_id;       /* Monotonically increasing packet ID (starts at 1) */
    size_t ring_count;

    /* Cumulative & rolling analytics */
    uint64_t total_packets;
    uint64_t total_bytes;
    uint64_t truncated_count;
    uint64_t last_stats_broadcast_us;

    kv_count_t protos[NH_MAX_PROTO_ITEMS];
    size_t proto_count;

    kv_count_t talkers[NH_MAX_TALKERS];
    size_t talker_count;

    port_count_t ports[NH_MAX_PORTS];
    size_t port_count;

    time_bucket_t buckets[NH_TIME_BUCKETS];
} capture_mgr_t;

int capture_mgr_init(capture_mgr_t *mgr);
void capture_mgr_destroy(capture_mgr_t *mgr);

int capture_mgr_start(capture_mgr_t *mgr,
                      const char *source,
                      int is_offline,
                      const char *filter,
                      char *errbuf,
                      size_t errbuf_size);

void capture_mgr_stop(capture_mgr_t *mgr);
void capture_mgr_clear(capture_mgr_t *mgr);

int capture_mgr_apply_filter(capture_mgr_t *mgr,
                             const char *filter,
                             char *errbuf,
                             size_t errbuf_size);

int capture_mgr_save_pcap(capture_mgr_t *mgr,
                          const char *dest_path,
                          char *errbuf,
                          size_t errbuf_size);
int capture_mgr_get_pcap_path(capture_mgr_t *mgr, char *out_path, size_t out_sz);
int capture_mgr_serialize_page_json(capture_mgr_t *mgr,
                                    uint64_t offset,
                                    size_t limit,
                                    strbuf_t *sb,
                                    char *errbuf,
                                    size_t errbuf_size);
int capture_mgr_serialize_conversation_json(capture_mgr_t *mgr,
                                            const char *addr_a,
                                            const char *addr_b,
                                            size_t max_count,
                                            strbuf_t *sb,
                                            char *errbuf,
                                            size_t errbuf_size);

void capture_mgr_serialize_status_json(capture_mgr_t *mgr, strbuf_t *sb);
void capture_mgr_serialize_stats_json(capture_mgr_t *mgr, strbuf_t *sb);
void capture_mgr_serialize_packets_json(capture_mgr_t *mgr,
                                        uint64_t since_id,
                                        size_t max_count,
                                        strbuf_t *sb);
void serialize_stored_packet_json(const stored_packet_t *sp, strbuf_t *sb);

/* ---------- Virtual / Pseudo interface manager (viface_mgr.c) ---------- */

#define NH_MAX_VIFACES 32

typedef struct viface_spec {
    char name[24];
    char type[16];     /* "dummy", "veth", "vlan", "monitor" */
    char parent[24];   /* For vlan / monitor */
    char peer[24];     /* For veth */
    char ip_cidr[64];  /* Optional IP/CIDR, e.g. 10.10.0.1/24 */
    int vlan_id;       /* 1..4094 for vlan */
    int channel;       /* 1..196 for monitor (0 = leave default) */
    int mtu;           /* 68..9000 (0 = leave default) */
    int bring_up;      /* Non-zero to set interface UP */
} viface_spec_t;

typedef struct viface_record {
    char name[24];
    char type[16];
    char parent[24];
    char peer[24];
    char ip_cidr[64];
    int vlan_id;
    int channel;
    int mtu;
    int is_up;
} viface_record_t;

typedef struct viface_mgr {
    pthread_mutex_t lock;
    viface_record_t items[NH_MAX_VIFACES];
    size_t count;
} viface_mgr_t;

int viface_mgr_init(viface_mgr_t *vm);
void viface_mgr_destroy(viface_mgr_t *vm);
int viface_mgr_create(viface_mgr_t *vm,
                      const viface_spec_t *spec,
                      char *errbuf,
                      size_t errbuf_size);
int viface_mgr_delete(viface_mgr_t *vm,
                      const char *name,
                      char *errbuf,
                      size_t errbuf_size);
int viface_mgr_set_state(viface_mgr_t *vm,
                         const char *name,
                         int up,
                         char *errbuf,
                         size_t errbuf_size);
int viface_mgr_rename(viface_mgr_t *vm,
                      const char *old_name,
                      const char *new_name,
                      char *errbuf,
                      size_t errbuf_size);
int viface_mgr_set_channel(viface_mgr_t *vm,
                           const char *name,
                           int channel,
                           char *errbuf,
                           size_t errbuf_size);
void viface_mgr_serialize_json(viface_mgr_t *vm, strbuf_t *sb);
void viface_mgr_serialize_rfkill_json(strbuf_t *sb);
int viface_mgr_set_rfkill(const char *target,
                          int block,
                          char *errbuf,
                          size_t errbuf_size);

/* ---------- Static file server (static_fs.c) ---------- */

const char *static_mime_type(const char *rel_path);
int static_load_file(const char *web_dir,
                     const char *req_target,
                     char **out_buf,
                     size_t *out_len,
                     const char **out_mime);

/* ---------- Alpine Linux rootfs manager (alpine_mgr.c) ---------- */

typedef enum alpine_state {
    ALPINE_MISSING = 0,
    ALPINE_BOOTSTRAPPING,
    ALPINE_READY,
    ALPINE_ERROR
} alpine_state_t;

typedef struct alpine_mgr {
    pthread_mutex_t lock;
    alpine_state_t state;
    int has_bwrap;
    int thread_active;
    char version[32];
    char base_dir[256];
    char rootfs_dir[320];
    char workspace_dir[320];
    char packets_dir[320];
    char api_url[128];
    char message[256];
    char last_error[256];
} alpine_mgr_t;

int alpine_mgr_init(alpine_mgr_t *am, const char *base_dir, const char *api_url);
void alpine_mgr_destroy(alpine_mgr_t *am);
int alpine_mgr_start_bootstrap(alpine_mgr_t *am, char *errbuf, size_t errbuf_size);
int alpine_mgr_is_ready(alpine_mgr_t *am);
void alpine_mgr_sync_packets_file(alpine_mgr_t *am, capture_mgr_t *mgr);
void alpine_mgr_serialize_json(alpine_mgr_t *am, strbuf_t *sb);

/* ---------- Interactive PTY manager (pty_mgr.c) ---------- */

#define NH_PTY_BUF_SIZE     (256 * 1024)
#define NH_MAX_PTY_SESSIONS 12

typedef struct pty_session {
    int in_use;
    uint32_t id;
    char name[48];
    pthread_mutex_t lock;
    pthread_cond_t cond;
    int master_fd;
    pid_t child_pid;
    int running;
    int stop_req;
    int thread_active;
    int exit_code;
    int cols;
    int rows;
    char mode[16];
    alpine_mgr_t *alpine;
    uint8_t buf[NH_PTY_BUF_SIZE];
    uint64_t write_seq;
    uint64_t min_seq;
} pty_session_t;

typedef struct pty_mgr {
    pthread_mutex_t pool_lock;
    uint32_t next_id;
    alpine_mgr_t *alpine;
    pty_session_t *sessions[NH_MAX_PTY_SESSIONS];
} pty_mgr_t;

int pty_mgr_init(pty_mgr_t *pm, alpine_mgr_t *alpine);
void pty_mgr_destroy(pty_mgr_t *pm);
int pty_mgr_create_session(pty_mgr_t *pm,
                           const char *mode,
                           const char *name,
                           int cols,
                           int rows,
                           uint32_t *out_id,
                           char *errbuf,
                           size_t errbuf_size);
int pty_mgr_stop_session(pty_mgr_t *pm, uint32_t id);
int pty_mgr_close_session(pty_mgr_t *pm, uint32_t id);
int pty_mgr_rename_session(pty_mgr_t *pm, uint32_t id, const char *name);
int pty_mgr_write_session(pty_mgr_t *pm, uint32_t id, const char *data, size_t len);
int pty_mgr_resize_session(pty_mgr_t *pm, uint32_t id, int cols, int rows);
pty_session_t *pty_mgr_find(pty_mgr_t *pm, uint32_t id);
void pty_mgr_serialize_session_json(pty_session_t *s, strbuf_t *sb);
void pty_mgr_serialize_sessions_json(pty_mgr_t *pm, strbuf_t *sb);
void pty_mgr_serialize_status_json(pty_mgr_t *pm, strbuf_t *sb);

/* ---------- Terminal HTTP/SSE handlers (http_terminal.c) ---------- */

int nh_send_all(int fd, const char *data, size_t len);
int nh_send_response(int fd, int status, const char *reason,
                     const char *ctype, const char *body, size_t body_len);
void nh_send_json(int fd, int status, const char *reason, const strbuf_t *sb);
void nh_send_json_error(int fd, int status, const char *reason, const char *msg);

int handle_terminal_route(int fd,
                          const char *method,
                          const char *target,
                          const char *query,
                          const char *body,
                          size_t body_len,
                          alpine_mgr_t *alpine,
                          pty_mgr_t *pty,
                          capture_mgr_t *mgr,
                          const volatile sig_atomic_t *stop_flag);

/* ---------- Packet injection & scheduler driver (inject_mgr.c) ---------- */

#define NH_MAX_INJECT_JOBS 16
#define NH_MAX_INJECT_KVS  32
#define NH_MAX_INJECT_VARS 12
#define NH_MAX_VAR_VALUES  64

typedef struct inject_kv {
    char key[48];
    char value[256];
} inject_kv_t;

typedef struct inject_var {
    char name[32];
    char values[NH_MAX_VAR_VALUES][128];
    size_t value_count;
} inject_var_t;

typedef struct inject_job {
    int in_use;
    uint32_t id;
    char name[48];
    char iface[32];
    uint32_t bedcode_id;
    char raw_hex[4096];
    int use_raw_hex;

    inject_kv_t kvs[NH_MAX_INJECT_KVS];
    size_t kv_count;
    inject_var_t vars[NH_MAX_INJECT_VARS];
    size_t var_count;

    int interval_ms;       /* Delay between transmissions (min 10ms) */
    int target_count;      /* 0 = infinite until stopped */

    pthread_mutex_t lock;
    pthread_t thread;
    int thread_active;
    int running;
    int stop_req;

    uint64_t sent_count;
    uint64_t error_count;
    uint64_t tick;
    char last_error[256];
    char last_hex[1025];
    size_t last_len;

    pthread_mutex_t *bedins_lock;
    bedins_engine_t **bedins_ref;
} inject_job_t;

typedef struct inject_mgr {
    pthread_mutex_t pool_lock;
    uint32_t next_id;
    pthread_mutex_t *bedins_lock;
    bedins_engine_t **bedins_ref;
    inject_job_t *jobs[NH_MAX_INJECT_JOBS];
} inject_mgr_t;

int inject_mgr_init(inject_mgr_t *im, pthread_mutex_t *bedins_lock, bedins_engine_t **bedins_ref);
void inject_mgr_destroy(inject_mgr_t *im);
int inject_mgr_build_hex(inject_mgr_t *im, uint32_t bedcode_id,
                         const inject_kv_t *kvs, size_t kv_count,
                         uint8_t **out_bytes, size_t *out_len,
                         char *errbuf, size_t errbuf_size);
int inject_mgr_send_once(inject_mgr_t *im, const char *iface,
                         uint32_t bedcode_id, const inject_kv_t *kvs, size_t kv_count,
                         const char *raw_hex,
                         size_t *out_len, char *out_hex, size_t out_hex_sz,
                         char *errbuf, size_t errbuf_size);
uint32_t inject_mgr_create_job(inject_mgr_t *im, const char *name);
int inject_mgr_update_job(inject_mgr_t *im, uint32_t id,
                          const char *name, const char *iface,
                          uint32_t bedcode_id, int use_raw_hex, const char *raw_hex,
                          const inject_kv_t *kvs, size_t kv_count,
                          const inject_var_t *vars, size_t var_count,
                          int interval_ms, int target_count);
int inject_mgr_start_job(inject_mgr_t *im, uint32_t id, char *errbuf, size_t errbuf_size);
int inject_mgr_stop_job(inject_mgr_t *im, uint32_t id);
int inject_mgr_delete_job(inject_mgr_t *im, uint32_t id);
void inject_mgr_serialize_jobs_json(inject_mgr_t *im, strbuf_t *sb);

/* ---------- Injection HTTP API (http_inject.c) ---------- */

int handle_inject_route(int fd,
                        const char *method,
                        const char *target,
                        const char *query,
                        const char *body,
                        inject_mgr_t *inject,
                        pthread_mutex_t *bedins_lock,
                        bedins_engine_t **bedins_ref);

#endif /* NETHAT_SERVER_INTERNAL_H */
