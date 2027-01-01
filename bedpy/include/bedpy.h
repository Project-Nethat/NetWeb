#ifndef BEDPY_H
#define BEDPY_H

#include "bedins.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define BEDPY_CONSOLE_MAX 512
#define BEDPY_LINE_LEN    512

/**
 * Opaque handle for the embedded Python 3 packet scripting engine.
 * Exposes the built-in `nethat` module with hooks, console I/O, stats,
 * and networking helpers alongside the full Python standard library.
 */
typedef struct bedpy bedpy_t;

typedef struct bedpy_console_line {
    uint64_t seq;
    char level[12];           /* "out", "alert", "err", "in" */
    char text[BEDPY_LINE_LEN];
} bedpy_console_line_t;

typedef struct bedpy_packet {
    uint64_t seq_id;
    uint64_t ts_us;
    uint32_t length;
    int truncated;
    uint32_t bedcode_id;
    const uint32_t *bedcode_ids;
    size_t bedcode_id_count;
    const char *protocol;
    const char *summary;
    const uint8_t *raw;
    size_t raw_len;
    const bedins_flat_field_t *fields;
    size_t field_count;
    const char *bedins_json;  /* Optional nested JSON string -> pkt["tree"] */
} bedpy_packet_t;

/**
 * Optional callback returning a JSON snapshot string (caller must free)
 * for `nethat.stats()`.
 */
typedef char *(*bedpy_stats_cb)(void *user_data);

bedpy_t *bedpy_create(void);
void bedpy_destroy(bedpy_t *bp);

/**
 * Registers an optional stats provider callback for `nethat.stats()`.
 */
void bedpy_set_stats_cb(bedpy_t *bp, bedpy_stats_cb cb, void *user_data);

/**
 * Loads and executes a full Python script, clearing previous packet hooks
 * while keeping persistent console history.
 */
int bedpy_load_script(bedpy_t *bp,
                      const char *script,
                      const char *filename,
                      char *errbuf,
                      size_t errbuf_size);

/**
 * Clears all registered packet hooks and marks script execution inactive.
 */
void bedpy_stop(bedpy_t *bp);

/**
 * Evaluates a single interactive Python console expression or statement
 * against the persistent globals dictionary (REPL semantics).
 */
int bedpy_eval(bedpy_t *bp, const char *input, char *errbuf, size_t errbuf_size);

/**
 * Dispatches a parsed packet to matching `@nethat.on_id` / `@nethat.on_packet`
 * hooks. Fast no-op when no hooks are registered.
 */
void bedpy_dispatch(bedpy_t *bp, const bedpy_packet_t *pkt);

/**
 * Clears the console output ring buffer.
 */
void bedpy_clear_console(bedpy_t *bp);

/**
 * Copies console lines with seq > `since_seq` into `out_lines`.
 */
size_t bedpy_read_console(bedpy_t *bp,
                          uint64_t since_seq,
                          bedpy_console_line_t *out_lines,
                          size_t max_out);

int bedpy_is_active(bedpy_t *bp);
void bedpy_get_script(bedpy_t *bp, char *out, size_t out_size);
void bedpy_get_filename(bedpy_t *bp, char *out, size_t out_size);

/* ---------------- Multi-Instance Persistent API ---------------- */

#define BEDPY_MAX_INSTANCES 12

typedef struct bedpy_inst_info {
    uint32_t id;
    char name[48];
    char filename[128];
    int active;
    uint64_t next_seq;
} bedpy_inst_info_t;

uint32_t bedpy_inst_create(bedpy_t *bp, const char *name);
int bedpy_inst_close(bedpy_t *bp, uint32_t id);
int bedpy_inst_rename(bedpy_t *bp, uint32_t id, const char *name);
int bedpy_inst_load_script(bedpy_t *bp, uint32_t id, const char *script,
                           const char *filename, char *errbuf, size_t errbuf_size);
void bedpy_inst_stop(bedpy_t *bp, uint32_t id);
int bedpy_inst_eval(bedpy_t *bp, uint32_t id, const char *input,
                    char *errbuf, size_t errbuf_size);
void bedpy_inst_clear_console(bedpy_t *bp, uint32_t id);
size_t bedpy_inst_read_console(bedpy_t *bp, uint32_t id, uint64_t since_seq,
                               bedpy_console_line_t *out_lines, size_t max_out);
size_t bedpy_inst_list(bedpy_t *bp, bedpy_inst_info_t *out_infos, size_t max_out);
int bedpy_inst_get_info(bedpy_t *bp, uint32_t id, bedpy_inst_info_t *out_info);
int bedpy_inst_get_script(bedpy_t *bp, uint32_t id, char *out, size_t out_size);

#ifdef __cplusplus
}
#endif

#endif /* BEDPY_H */
