# Bedrock PCAP Disk Writer & 50-Packet UI Paging

High-throughput packet capture creates a classic systems tension: a live network interface can deliver thousands of frames per second, while an interactive web UI or terminal viewer can only render a small window of packets at a time without exhausting browser memory.

**Bedrock** solves this with a clean two-tier architecture:

1. **Lossless streaming capture-to-disk** via `bedrock_writer_open()`, `bedrock_writer_write()`, and `bedrock_writer_close()` (implemented in [`src/writer/open.c`](file:///home/psycatwrist/Readwire/bedrock/src/writer/open.c), [`src/writer/write.c`](file:///home/psycatwrist/Readwire/bedrock/src/writer/write.c), and [`src/writer/close.c`](file:///home/psycatwrist/Readwire/bedrock/src/writer/close.c)).
2. **Bounded 50-packet live tail + on-demand disk paging** in [`capture_mgr.c`](file:///home/psycatwrist/Readwire/readwire-http/server/src/capture_mgr.c), where the live UI watches a 50-slot ring buffer while historical pages (`offset`, `limit`) are streamed directly from the recorded `.pcap` file on disk.

---

## 1. Classic `.pcap` File Format Primer

Bedrock's writer produces **classic libpcap (`.pcap`)** files (not `.pcapng`), ensuring universal compatibility with `tcpdump`, `tshark`, Wireshark, Python `scapy`, and `bedrock_open_file()`.

Every `.pcap` file begins with a **24-byte global header** written once when the file is opened, followed by a sequence of **16-byte packet record headers** paired with raw frame bytes:

```
+-------------------------------------------------------------------+
| Global Header (24 bytes, written by bedrock_writer_open)          |
|   magic_number (4B) | version 2.4 (4B) | thiszone (4B) |          |
|   sigfigs (4B)      | snaplen (4B)     | network / DLT (4B)       |
+-------------------------------------------------------------------+
| Record 1 Header (16 bytes) | Record 1 Raw Bytes (caplen bytes)    |
|   ts_sec (4B) | ts_usec (4B) | incl_len (4B) | orig_len (4B)      |
+-------------------------------------------------------------------+
| Record 2 Header (16 bytes) | Record 2 Raw Bytes (caplen bytes)    |
+-------------------------------------------------------------------+
```

Because `bedrock_writer_open()` binds to an existing `bedrock_session_t *`, the global header's `snaplen` and `network` (datalink type, e.g., `DLT_EN10MB` or `DLT_IEEE802_11_RADIO`) are guaranteed to match the capture session automatically.

---

## 2. `bedrock_writer_t` API & Internals

The `bedrock_writer_t` handle is an opaque wrapper around `libpcap`'s `pcap_dumper_t *`, defined in [`bedrock_internal.h`](file:///home/psycatwrist/Readwire/bedrock/src/internal/bedrock_internal.h#L31-L34):

```c
struct bedrock_writer {
    pcap_dumper_t *dumper;
};
```

### `bedrock_writer_open()` (`src/writer/open.c`)

```c
bedrock_status_t bedrock_writer_open(bedrock_session_t *session,
                                     const char *path,
                                     bedrock_writer_t **out_writer,
                                     char *errbuf,
                                     size_t errbuf_size);
```

Inside [`open.c`](file:///home/psycatwrist/Readwire/bedrock/src/writer/open.c#L7-L44):

1. **Output pointer initialization:** Rejects `out_writer == NULL` with `BEDROCK_ERR_INVALID_ARG`, and immediately sets `*out_writer = NULL` so callers never observe an uninitialized pointer on failure.
2. **Argument validation:** Verifies `session != NULL && session->handle != NULL` and `path != NULL && path[0] != '\0'`.
3. **Allocation:** Allocates `bedrock_writer_t` with `calloc(1, sizeof(*writer))` (returns `BEDROCK_ERR_NOMEM` on failure).
4. **Header emission:** Calls `pcap_dump_open(session->handle, path)`, which opens the file for binary writing and **immediately writes the 24-byte global PCAP header** using `session->handle`'s datalink type and snaplen. If `pcap_dump_open()` returns `NULL`, `pcap_geterr(session->handle)` is copied into `errbuf`, the struct is freed, and `BEDROCK_ERR_PCAP` is returned.

> **Note:** `bedrock_writer_open()` works with **both** live sessions (`bedrock_open()`) and offline sessions (`bedrock_open_file()`). That makes it trivial to build a `.pcap` filter or trimmer by opening an input file with `bedrock_open_file()`, applying a BPF filter with `bedrock_set_filter()`, and writing matching packets to a new file via `bedrock_writer_open()`.

### `bedrock_writer_write()` (`src/writer/write.c`)

```c
bedrock_status_t bedrock_writer_write(bedrock_writer_t *writer,
                                      const bedrock_packet_t *packet,
                                      char *errbuf,
                                      size_t errbuf_size);
```

Inside [`write.c`](file:///home/psycatwrist/Readwire/bedrock/src/writer/write.c#L7-L38):

1. **Handle & packet checks:** Rejects `writer == NULL || writer->dumper == NULL`, or `packet == NULL`, or `packet->captured_len > 0 && packet->data == NULL` with `BEDROCK_ERR_INVALID_ARG`. (Zero-length synthetic records with `data == NULL` are permitted.)
2. **Timestamp conversion:** `bedrock_packet_t` stores a unified 64-bit microsecond timestamp (`timestamp_us`). `bedrock_writer_write()` splits it back into `struct pcap_pkthdr`'s `struct timeval` fields:
   ```c
   struct pcap_pkthdr hdr;
   hdr.ts.tv_sec  = (time_t)(packet->timestamp_us / 1000000ULL);
   hdr.ts.tv_usec = (suseconds_t)(packet->timestamp_us % 1000000ULL);
   hdr.caplen     = packet->captured_len;
   hdr.len        = packet->wire_len;
   ```
3. **Buffered write & error detection:** Calls `pcap_dump((u_char *)writer->dumper, &hdr, packet->data)`. Because `pcap_dump()` returns `void`, Bedrock explicitly retrieves the underlying stdio stream with `pcap_dump_file(writer->dumper)` and checks `ferror(fp)`. If an I/O error occurred (such as `ENOSPC` disk full), it writes `"failed to write packet to file"` to `errbuf` and returns `BEDROCK_ERR_PCAP`.

### `bedrock_writer_close()` (`src/writer/close.c`)

```c
void bedrock_writer_close(bedrock_writer_t *writer);
```

Inside [`close.c`](file:///home/psycatwrist/Readwire/bedrock/src/writer/close.c#L7-L15):

- Safe to call on `NULL`.
- Calls `pcap_dump_close(writer->dumper)` to flush any buffered stdio bytes to the OS and close the `FILE *`, then frees the `bedrock_writer_t` struct.

> **Warning:** Always call `bedrock_writer_close()` before `bedrock_close(session)` or reading the `.pcap` file from another handle. Because `libpcap` uses buffered stdio (`fwrite`), unclosed writers may leave the final packets in user-space buffers, resulting in a truncated trailing record.

---

## 3. Streaming Capture-to-Disk in `readwire-http` (`capture_mgr.c`)

In [`readwire-http/server/src/capture_mgr.c`](file:///home/psycatwrist/Readwire/readwire-http/server/src/capture_mgr.c), `capture_mgr_t` orchestrates live capture, lossless disk recording, in-memory ring buffering, and disk-backed paging.

### Lifecycle of a Recorded Live Session

```
capture_mgr_start(source, is_offline=0, filter)
  ├── bedrock_open(source, NULL, &session, ...)
  ├── bedrock_set_filter(session, filter, ...)        [if non-empty]
  ├── bedrock_writer_open(session, "/tmp/readwire_session_<pid>.pcap", &recorder, ...)
  └── pthread_create(&mgr->thread, capture_thread_main, mgr)
        │
        ▼ (for every packet)
      on_captured_packet(raw, mgr)
        ├── bedcode_decode() + bedins_parse_packet() + bedins_parse_to_json()
        ├── pthread_mutex_lock(&mgr->lock)
        │     ├── bedrock_writer_write(mgr->recorder, raw, ...)   [100% lossless]
        │     ├── mgr->ring[(id - 1) % NH_RING_SIZE] = ...        [latest 50 only]
        │     ├── update protocol / talker / port / 60s time buckets
        │     └── pthread_cond_broadcast(&mgr->cond)
        └── bedpy_dispatch(mgr->py, &pp)                          [outside lock]
```

### Key Design Details in `capture_mgr.c`

- **Temporary session file:** For live captures (`!is_offline`), `capture_mgr_start()` opens `/tmp/readwire_session_<pid>.pcap` via `bedrock_writer_open()`. For offline captures (`is_offline == 1`), no writer is opened because `mgr->source` already points to the `.pcap` file on disk.
- **Bounded 50-slot ring buffer:** `NH_RING_SIZE` is defined as `50` in [`server_internal.h`](file:///home/psycatwrist/Readwire/readwire-http/server/src/server_internal.h#L16). Each `stored_packet_t` holds metadata, decoded fields, `bedins_json`, and a `512`-byte raw preview (`NH_RAW_PREVIEW_MAX = 512`). When packet #51 arrives, slot `0` is overwritten—keeping RAM usage strictly bounded regardless of whether you capture 500 or 5,000,000 packets.
- **Zero-loss disk persistence:** Because `bedrock_writer_write(mgr->recorder, raw, ...)` runs inside `on_captured_packet()` for **every** packet, nothing is ever lost when the 50-slot ring wraps around.
- **User-initiated export (`capture_mgr_save_pcap()`):** When the user clicks **Save PCAP** (or calls `POST /api/capture/save`), `capture_mgr_save_pcap()` copies the active session `.pcap` (using a `16384`-byte `fread`/`fwrite` loop) to the requested destination path and records `mgr->saved_pcap`.
- **Clean shutdown order (`capture_mgr_stop()`):**
  1. Calls `bedrock_stop(mgr->session)` under `mgr->lock` to break out of `bedrock_capture()`.
  2. Unlocks and calls `pthread_join(th, NULL)` so `on_captured_packet()` cannot run again.
  3. Re-acquires `mgr->lock`, calls `bedrock_writer_close(mgr->recorder)` to flush and close the `.pcap`, and finally calls `bedrock_close(mgr->session)`.

---

## 4. 50-Packet UI Paging Architecture

The web UI separates **live tailing** from **historical paging** so that browsing old packets never stalls the live capture thread:

| Mode | Endpoint | Backing Store | C Function |
| :--- | :--- | :--- | :--- |
| **Live Tail** | `GET /api/packets` / SSE | 50-slot `mgr->ring` | `capture_mgr_serialize_packets_json()` |
| **Historical Paging** | `GET /api/packets/page?offset=N&limit=50` | Disk `.pcap` (`session_pcap` or `source`) | `capture_mgr_serialize_page_json()` |
| **Conversation View** | `GET /api/conversation?...` | Disk `.pcap` (fallback to ring) | `capture_mgr_serialize_conversation_json()` |

### How `capture_mgr_serialize_page_json()` Works

Inside [`capture_mgr.c`](file:///home/psycatwrist/Readwire/readwire-http/server/src/capture_mgr.c#L918-L945):

1. **Resolve `.pcap` path:** Calls `capture_mgr_get_pcap_path(mgr, src_path, sizeof(src_path))`. If no session file exists yet, it emits `"[]"` and returns `0`.
2. **Open independent read-only session:** Calls `bedrock_open_file(src_path, &sess, errbuf, errbuf_size)`. Because this creates a brand-new `bedrock_session_t *`, it does not contend with the live capture thread's `session` or `recorder`.
3. **Clamp page size:** Initializes `page_ctx_t`:
   - `ctx.offset = offset;` (0-based packet index)
   - `ctx.limit = (limit == 0 || limit > 250) ? 50 : limit;` (defaults to **50 packets per page**, capped at **250**).
   - `ctx.link_type = bedcode_link_from_name(dl);`
4. **Bounded scan via `bedrock_capture()`:**
   ```c
   bedrock_capture(sess, (int)(offset + ctx.limit), on_page_packet, &ctx, errbuf, errbuf_size);
   ```
   Notice the `max_packets` argument: `(int)(offset + ctx.limit)`. Instead of reading the entire `.pcap` file from start to finish, `bedrock_capture()` stops **immediately** once `offset + limit` packets have been read.
5. **Skip & decode only the target window:** Inside `on_page_packet()`:
   - Packets with `idx < ctx->offset` are skipped in O(1) without calling `bedcode_decode()` or `bedins_parse_packet()`.
   - Only the `limit` packets in `[offset, offset + limit)` are decoded, serialized to JSON into `strbuf_t`, and freed immediately.
6. **Close reader:** Calls `bedrock_close(sess)`.

> **Tip:** Because `bedrock_writer_write()` writes complete `.pcap` records to `/tmp/readwire_session_<pid>.pcap` as traffic arrives, `GET /api/packets/page?offset=0&limit=50` works **even while a live capture is still running** (once stdio flushes or records accumulate), as well as after capture stops.

---

## 5. Complete Copy-Pasteable C Examples

### Example 1: Live Capture Teeing Every Packet to `.pcap` with `SIGINT` Support

```c
#include "bedrock.h"
#include <signal.h>
#include <stdio.h>

typedef struct {
    bedrock_session_t *session;
    bedrock_writer_t *writer;
    uint64_t count;
} tee_ctx_t;

static tee_ctx_t *g_ctx = NULL;

static void handle_sigint(int sig) {
    (void)sig;
    if (g_ctx && g_ctx->session) {
        bedrock_stop(g_ctx->session);
    }
}

static void on_pkt(const bedrock_packet_t *pkt, void *ud) {
    tee_ctx_t *ctx = (tee_ctx_t *)ud;
    char err[BEDROCK_ERRBUF_SIZE];

    if (bedrock_writer_write(ctx->writer, pkt, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "writer error: %s\n", err);
        bedrock_stop(ctx->session);
        return;
    }
    ctx->count++;
}

int main(int argc, char **argv) {
    const char *iface = (argc >= 2) ? argv[1] : "eth0";
    const char *out_path = (argc >= 3) ? argv[2] : "/tmp/out.pcap";
    char err[BEDROCK_ERRBUF_SIZE];

    tee_ctx_t ctx = { 0 };
    g_ctx = &ctx;
    signal(SIGINT, handle_sigint);

    if (bedrock_open(iface, NULL, &ctx.session, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open: %s\n", err);
        return 1;
    }

    if (bedrock_writer_open(ctx.session, out_path, &ctx.writer, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_writer_open: %s\n", err);
        bedrock_close(ctx.session);
        return 1;
    }

    printf("Recording %s -> %s (Ctrl+C to stop)...\n", iface, out_path);
    bedrock_status_t st = bedrock_capture(ctx.session, 0, on_pkt, &ctx, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "capture ended with error (%s): %s\n", bedrock_strerror(st), err);
    }

    /* Always close writer BEFORE closing session */
    bedrock_writer_close(ctx.writer);
    bedrock_close(ctx.session);

    printf("Saved %llu packets to %s\n", (unsigned long long)ctx.count, out_path);
    return 0;
}
```

### Example 2: Standalone 50-Packet `.pcap` Pager in C

This standalone tool mirrors `capture_mgr_serialize_page_json()`, reading `[offset, offset + limit)` from any `.pcap` file without loading the whole file into memory:

```c
#include "bedrock.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct {
    uint64_t offset;
    size_t limit;
    uint64_t seen;
    size_t emitted;
} pager_t;

static void on_page_pkt(const bedrock_packet_t *pkt, void *ud) {
    pager_t *p = (pager_t *)ud;
    uint64_t idx = p->seen++;
    if (idx < p->offset) return;
    if (p->emitted >= p->limit) return;

    printf("#%-6llu ts_us=%llu cap=%u wire=%u\n",
           (unsigned long long)(idx + 1),
           (unsigned long long)pkt->timestamp_us,
           pkt->captured_len,
           pkt->wire_len);
    p->emitted++;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "Usage: %s <file.pcap> [offset] [limit]\n", argv[0]);
        return 1;
    }

    const char *path = argv[1];
    uint64_t offset = (argc >= 3) ? strtoull(argv[2], NULL, 10) : 0;
    size_t limit = (argc >= 4) ? (size_t)strtoul(argv[3], NULL, 10) : 50;
    if (limit == 0 || limit > 250) limit = 50;

    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;
    if (bedrock_open_file(path, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open_file: %s\n", err);
        return 1;
    }

    pager_t pager = { .offset = offset, .limit = limit, .seen = 0, .emitted = 0 };
    bedrock_status_t st = bedrock_capture(sess, (int)(offset + limit), on_page_pkt,
                                          &pager, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "bedrock_capture: %s\n", err);
    }

    printf("Displayed %zu packets (offset=%llu, DLT=%s)\n",
           pager.emitted, (unsigned long long)offset,
           bedrock_session_datalink_name(sess));

    bedrock_close(sess);
    return 0;
}
```

### Example 3: Offline `.pcap` BPF Filter-to-Disk Splitter

Because `bedrock_open_file()` and `bedrock_writer_open()` share the same `bedrock_session_t` abstraction, you can extract a filtered subset of a large `.pcap` into a smaller `.pcap` in ~40 lines of C:

```c
#include "bedrock.h"
#include <stdio.h>

static void write_cb(const bedrock_packet_t *pkt, void *ud) {
    bedrock_writer_t *w = (bedrock_writer_t *)ud;
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_writer_write(w, pkt, err, sizeof(err));
}

int main(int argc, char **argv) {
    if (argc < 4) {
        fprintf(stderr, "Usage: %s <in.pcap> <out.pcap> <bpf_expr>\n", argv[0]);
        return 1;
    }

    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;
    bedrock_writer_t *writer = NULL;

    if (bedrock_open_file(argv[1], &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "open_file: %s\n", err);
        return 1;
    }
    if (bedrock_set_filter(sess, argv[3], err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "set_filter: %s\n", err);
        bedrock_close(sess);
        return 1;
    }
    if (bedrock_writer_open(sess, argv[2], &writer, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "writer_open: %s\n", err);
        bedrock_close(sess);
        return 1;
    }

    bedrock_capture(sess, 0, write_cb, writer, err, sizeof(err));
    bedrock_writer_close(writer);
    bedrock_close(sess);
    return 0;
}
```

### Example 4: Synthetic `.pcap` Generator Using `gettimeofday()` Timestamps

When building unit tests or reproducing bug reports without a live network interface, you can pair `bedrock_open()` (e.g., on `lo` or `veth0`)—or an existing template `.pcap` opened with `bedrock_open_file()`—with `bedrock_writer_open()` to synthesize a valid `.pcap` file with microsecond-accurate timestamps:

```c
#include "bedrock.h"
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>

static uint64_t current_time_us(void) {
    struct timeval tv;
    gettimeofday(&tv, NULL);
    return (uint64_t)tv.tv_sec * 1000000ULL + (uint64_t)tv.tv_usec;
}

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;
    bedrock_writer_t *writer = NULL;

    /* Open loopback to inherit EN10MB datalink and 65535 snaplen */
    if (bedrock_open("lo", NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open: %s\n", err);
        return 1;
    }

    if (bedrock_writer_open(sess, "/tmp/synthetic.pcap", &writer, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_writer_open: %s\n", err);
        bedrock_close(sess);
        return 1;
    }

    uint8_t frame[60];
    memset(frame, 0, sizeof(frame));
    memset(frame + 0, 0xff, 6);
    frame[6] = 0x02; frame[7] = 0xca; frame[8] = 0xfe;
    frame[9] = 0xba; frame[10] = 0xbe; frame[11] = 0x01;
    frame[12] = 0x88; frame[13] = 0xb5;

    for (uint32_t seq = 0; seq < 10; seq++) {
        snprintf((char *)(frame + 14), sizeof(frame) - 14, "SYNTH_PKT_%u", seq);

        bedrock_packet_t pkt;
        pkt.timestamp_us = current_time_us() + (uint64_t)seq * 1000ULL;
        pkt.captured_len = sizeof(frame);
        pkt.wire_len = sizeof(frame);
        pkt.data = frame;

        if (bedrock_writer_write(writer, &pkt, err, sizeof(err)) != BEDROCK_OK) {
            fprintf(stderr, "bedrock_writer_write: %s\n", err);
            break;
        }
    }

    bedrock_writer_close(writer);
    bedrock_close(sess);
    printf("Wrote 10 synthetic packets to /tmp/synthetic.pcap\n");
    return 0;
}
```

---

## 6. Conversation Filtering on Disk (`capture_mgr_serialize_conversation_json`)

In addition to 50-packet linear paging, `capture_mgr.c` uses the exact same disk `.pcap` architecture to power **Conversation View** (`capture_mgr_serialize_conversation_json()`):

1. **Path resolution & fallback:** Calls `capture_mgr_get_pcap_path()` to locate `/tmp/readwire_session_<pid>.pcap` (live) or `mgr->source` (offline). If no session `.pcap` exists yet, it falls back to scanning the 50-slot `mgr->ring` in memory.
2. **Independent `bedrock_open_file()` scan:** Opens the `.pcap` file with `bedrock_open_file()`, initializes `conv_ctx_t` with `addr_a`, `addr_b`, and `max_count` (default `300`, capped at `500`), and runs `bedrock_capture(sess, 0, on_conv_packet, &ctx, ...)`.
3. **Fast pre-filtering:** `on_conv_packet()` decodes L2–L4 headers with `bedcode_decode()` and checks `conv_matches()` (case-insensitive match on `src_addr` / `dst_addr`) **before** allocating `raw_preview` or invoking the heavier `.trs` engine (`bedins_parse_to_json()`).
4. **Cleanup:** Frees `sp.bedins_json` immediately after appending each matching packet to `strbuf_t`, then closes the temporary session with `bedrock_close(sess)`.

---

## 7. HTTP, Python & JS Integration (`readwire-http`)

When running `readwire-http`, you can drive disk-backed paging and `.pcap` export directly from `curl`, JavaScript, or Python:

### `curl`

```bash
# Fetch page 0 (packets 1..50) from the recorded session .pcap
curl -s "http://127.0.0.1:8080/api/packets/page?offset=0&limit=50" | jq .

# Fetch page 2 (packets 101..150)
curl -s "http://127.0.0.1:8080/api/packets/page?offset=100&limit=50" | jq .

# Export the recorded session .pcap to a permanent path
curl -s -X POST http://127.0.0.1:8080/api/capture/save \
  -H "Content-Type: application/json" \
  -d '{"path":"/tmp/exported_capture.pcap"}' | jq .
```

### JavaScript (`drivers/capture_driver.js`)

```js
import { createHttpDriver } from './drivers/http.js';
import { createCaptureDriver } from './drivers/capture_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const capture = createCaptureDriver(http);

const page0 = await capture.getPacketsPage(0, 50);
const page1 = await capture.getPacketsPage(50, 50);
console.log('Page 0 count:', page0.length, 'Page 1 count:', page1.length);
```

---

## 8. Performance, Buffering & Disk Considerations

- **Stdio buffering:** `pcap_dump()` writes through `FILE *` buffering, which batches small writes into 4 KiB / 8 KiB OS `write()` syscalls. This keeps per-packet overhead low even on busy links.
- **Unflushed tail during live paging:** While a live capture is still running, the most recent few packets may sit in `FILE *` buffers until the buffer fills or `bedrock_writer_close()` runs. Live tailing uses `mgr->ring` in RAM so the UI sees them instantaneously, while historical paging reads the flushed prefix on disk.
- **`/tmp` space:** `readwire-http` writes live session recordings to `/tmp/readwire_session_<pid>.pcap`. On systems where `/tmp` is mounted as `tmpfs` (RAM-backed), long captures of high-rate traffic can consume available memory; stop and save or clear captures periodically on constrained hosts.

---

## 9. Troubleshooting PCAP Writer & Paging Issues

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| `bedrock_writer_write()` returns `BEDROCK_ERR_PCAP` (`failed to write packet to file`) | Disk full (`ENOSPC`) or underlying filesystem read-only. | Check `df -h /tmp` and ensure the output path is writable. |
| Trailing packets missing when opening `.pcap` in Wireshark | `bedrock_writer_close()` was not called (process crashed or exited early). | Always call `bedrock_writer_close()` after `bedrock_stop()` + `pthread_join()`. |
| `GET /api/packets/page` returns `[]` | No live recording started yet, or `offset` is past total packet count. | Start a live or file capture first, or check `total_packets` in `/api/status`. |
| `bedrock_writer_open()` fails on valid path | Parent directory does not exist or permission denied. | Create the parent directory first and verify write permissions. |
