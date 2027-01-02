# Bedrock Capture Loop & Packet Lifecycle

Once you have an open `bedrock_session_t *` (from `bedrock_open()` or `bedrock_open_file()`), Bedrock gives you two ways to consume packets: a **push-style callback loop** (`bedrock_capture()`) and a **pull-style single-packet reader** (`bedrock_next()`). Both wrap `libpcap` zero-copy buffer mechanics behind the same `bedrock_packet_t` structure and can be interrupted cleanly from another thread or a POSIX signal handler via `bedrock_stop()`.

This page covers:

- `src/capture/packet.c` (`bedrock_fill_packet()` and `bedrock_packet_t` lifetime)
- `src/capture/loop.c` (`bedrock_capture()` and `bedrock_stop()`)
- `src/capture/next.c` (`bedrock_next()`)
- `libpcap` ring buffers, `timeout_ms`, and zero-copy semantics
- DLT handling (`bedrock_session_datalink_name()`)
- Graceful interruption with `pcap_breakloop()`

---

## Understanding `bedrock_packet_t` & Borrowed Memory (`packet.c`)

Every packet delivered by `bedrock_capture()` or `bedrock_next()` is represented by `bedrock_packet_t` in `bedrock.h`:

```c
typedef struct bedrock_packet {
    uint64_t timestamp_us; /* Capture timestamp in microseconds since Unix epoch */
    uint32_t captured_len; /* Number of bytes available in `data` */
    uint32_t wire_len;     /* Original packet size on the wire */
    const uint8_t *data;   /* Borrowed pointer to raw packet bytes */
} bedrock_packet_t;
```

### How `bedrock_fill_packet()` Converts `libpcap` Headers

Inside `src/capture/packet.c`, `bedrock_fill_packet()` translates `libpcap`'s `struct pcap_pkthdr` and `const u_char *bytes` without allocating memory or copying the payload:

```c
out->timestamp_us = (uint64_t)hdr->ts.tv_sec * 1000000ULL +
                    (uint64_t)hdr->ts.tv_usec;
out->captured_len = (uint32_t)hdr->caplen;
out->wire_len     = (uint32_t)hdr->len;
out->data         = (const uint8_t *)bytes;
```

### Key Field Distinctions

| Field | Meaning | When `captured_len < wire_len` |
| :--- | :--- | :--- |
| `timestamp_us` | 64-bit Unix epoch timestamp in microseconds (`tv_sec * 1,000,000 + tv_usec`). | Always preserved. |
| `captured_len` | Exact number of bytes safely readable at `data[0 .. captured_len - 1]`. | Truncated to `snaplen` (e.g., if `snaplen = 128` on a 1500-byte frame). |
| `wire_len` | Original frame length observed on the wire (or recorded in the `.pcap` header). | Reflects the full original size even when `data` was truncated. |
| `data` | Borrowed `const uint8_t *` pointing into `libpcap`'s internal buffer. | Never read past `captured_len` bytes! |

> **Warning:** `pkt->data` is **borrowed**, never owned. In `bedrock_capture()`, `pkt->data` is only valid until your `bedrock_packet_cb` callback returns. In `bedrock_next()`, `pkt->data` is only valid until the next call to `bedrock_next()`, `bedrock_capture()`, or `bedrock_close()`. If you push packets onto an async worker queue or store them for later analysis, you **must** `malloc(pkt->captured_len)` and `memcpy()` the bytes immediately.

---

## Ring Buffers & How `libpcap` Delivers Packets

On Linux, `libpcap` reads live packets from a kernel **AF_PACKET memory-mapped ring buffer** (`TPACKET_V2` / `TPACKET_V3`) shared between the kernel NIC driver and user space:

1. **Kernel -> Ring Buffer:** When a frame arrives at the NIC (and passes any attached BPF filter in the kernel), the kernel writes the frame into the next free slot in the `mmap()` ring buffer.
2. **Batching & `timeout_ms`:** To avoid waking user space on every single frame at high packet rates, the kernel waits until either the ring buffer block fills up or `timeout_ms` (from `bedrock_config_t`) expires, then wakes `libpcap`.
3. **Zero-Copy Handover:** `pcap_loop()` and `pcap_next_ex()` pass a pointer directly into that `mmap()` ring slot to `bedrock_fill_packet()`. Bedrock does zero heap allocations per packet.
4. **Slot Reclamation:** As soon as your callback returns (or you call `bedrock_next()` again), `libpcap` marks that ring slot as consumed so the kernel can reuse it for incoming traffic.

### Why Callback Speed Matters

Because ring buffer slots are finite, **stalling inside `bedrock_packet_cb` stalls ring reclamation**. If your callback performs slow synchronous I/O (such as blocking HTTP requests, DNS lookups, or `printf` flooding on a gigabit link), the kernel ring buffer fills up and begins **dropping packets** before user space ever sees them.

Best practices for high-throughput capture:

- Keep `bedrock_packet_cb` fast: write to a buffered `bedrock_writer_t` (which uses stdio `FILE *` buffering) or copy `pkt->data` into a lock-free/mutex ring queue for another thread to decode.
- If you only need headers (e.g., IP/TCP/802.11 MAC headers) and want to maximize ring capacity, lower `cfg.snaplen` (for example, `128` or `256`) before calling `bedrock_open()`.

---

## Push-Style Capture: `bedrock_capture()` (`loop.c`)

```c
typedef void (*bedrock_packet_cb)(const bedrock_packet_t *packet, void *user_data);

bedrock_status_t bedrock_capture(bedrock_session_t *session,
                                 int max_packets,
                                 bedrock_packet_cb callback,
                                 void *user_data,
                                 char *errbuf,
                                 size_t errbuf_size);
```

### How `loop.c` Works Internally

1. **Validation:** Rejects `NULL` `session`, `NULL` `session->handle`, or `NULL` `callback` with `BEDROCK_ERR_INVALID_ARG`.
2. **Adapter Trampoline:** `libpcap`'s `pcap_loop()` expects a `pcap_handler` with signature `void (*)(u_char *user, const struct pcap_pkthdr *hdr, const u_char *bytes)`. `loop.c` packs your `callback` and `user_data` into a stack-allocated `capture_ctx_t` and passes `pcap_dispatch_adapter` to `pcap_loop()`.
3. **Packet Count Semantics:**
   - If `max_packets > 0`, `pcap_loop()` stops automatically after delivering `max_packets` matching packets and returns `0`.
   - If `max_packets <= 0`, `loop.c` passes `0` to `pcap_loop()`, which in `libpcap` means **"loop indefinitely until EOF (on offline `.pcap` files) or `pcap_breakloop()`"**.
4. **Return Code Handling:**
   - `pcap_loop()` returns `0` on natural completion (reached `max_packets` or `.pcap` EOF) -> `bedrock_capture()` returns `BEDROCK_OK`.
   - `pcap_loop()` returns `PCAP_ERROR_BREAK` (`-2`) when interrupted by `bedrock_stop()` -> `bedrock_capture()` treats this as a graceful stop and returns `BEDROCK_OK`.
   - Any other negative return code -> `bedrock_write_err()` captures `pcap_geterr(session->handle)` and `bedrock_capture()` returns `BEDROCK_ERR_PCAP`.

> **Note:** Inside `pcap_loop()`, read timeouts (`timeout_ms`) do **not** cause `bedrock_capture()` to return! `pcap_loop()` automatically resumes waiting after each timeout until `max_packets` is reached, EOF occurs, an error happens, or `bedrock_stop()` is called.

---

## Pull-Style Capture: `bedrock_next()` (`next.c`)

When you want explicit control over your own `while` loop—for example, to check application state between packets, interleave capture with timers, or page through a `.pcap` file—use `bedrock_next()`:

```c
bedrock_status_t bedrock_next(bedrock_session_t *session,
                              bedrock_packet_t *out_packet,
                              char *errbuf,
                              size_t errbuf_size);
```

### Return Values & State Machine

Before calling `pcap_next_ex()`, `next.c` zeroes all four fields of `out_packet` (`timestamp_us = 0`, `captured_len = 0`, `wire_len = 0`, `data = NULL`) so callers never accidentally read stale data on timeout, EOF, or error.

| `pcap_next_ex()` Return | `bedrock_next()` Return | Numeric Value | Meaning |
| :---: | :--- | :---: | :--- |
| `1` | `BEDROCK_OK` | `0` | A packet was read and written to `out_packet`. |
| `0` | `BEDROCK_TIMEOUT` | `1` | `timeout_ms` expired on a live interface with no packet arriving. Call `bedrock_next()` again to keep waiting. |
| `-2` (`PCAP_ERROR_BREAK`) | `BEDROCK_EOF` | `2` | Offline `.pcap` reached end-of-file, or `bedrock_stop()` was called. |
| `-1` (`PCAP_ERROR`) | `BEDROCK_ERR_PCAP` | `-3` | `libpcap` read error (for example, the interface went down or was unplugged). Details are in `errbuf`. |

> **Tip:** In a pull loop, always check `st == BEDROCK_TIMEOUT` and `continue` (after checking your own stop condition) rather than treating `st != BEDROCK_OK` as an error. Only negative status codes (`st < 0`) indicate errors.

---

## Graceful Interruption: `bedrock_stop()` & `pcap_breakloop()`

```c
void bedrock_stop(bedrock_session_t *session);
```

`bedrock_stop()` is a thin, NULL-safe wrapper around `pcap_breakloop(session->handle)`.

### Important `pcap_breakloop()` Mechanics

1. **Thread & Signal Safety:** `pcap_breakloop()` sets an internal flag inside `pcap_t` that tells `pcap_loop()` or `pcap_next_ex()` to stop processing further packets and return `PCAP_ERROR_BREAK`. It is explicitly designed by `libpcap` to be safe to call from a POSIX signal handler (e.g., `SIGINT` / `SIGTERM`) or from a separate control thread.
2. **Timeout Latency:** On Linux, if the capture thread is currently blocked inside the kernel waiting for a packet, `pcap_breakloop()` sets the flag in user space—the blocked `poll()` / `recvfrom()` wakes up either when the next packet arrives or when `timeout_ms` expires. That is why setting a reasonable `timeout_ms` (like `250`–`1000` ms) in `bedrock_config_t` is essential for responsive shutdowns.
3. **One-Shot Flag:** In `libpcap`, `pcap_breakloop()`'s internal break flag is cleared once `pcap_loop()` or `pcap_next_ex()` observes it and returns `PCAP_ERROR_BREAK`. If you call `bedrock_stop()` *before* `bedrock_capture()` starts, or if you want to permanently stop a worker thread, maintain an `atomic_bool` stop flag in your application alongside `bedrock_stop()`.
4. **Never Call `bedrock_close()` Concurrently:** `bedrock_stop()` does **not** close `session`; it only signals the loop to exit. Wait for `bedrock_capture()` (or the `bedrock_next()` loop) to return, join the capture thread, and then call `bedrock_close(session)`.

---

## DLT Handling During Capture

Bedrock never parses packet bytes, which means **your application** must know how byte `0` of `pkt->data` is formatted. Always query `bedrock_session_datalink_name(session)` once after opening the session and pass it to your decoder (such as Trail's `bedcode_link_from_name()` or `bedins_parse_packet()`):

| `bedrock_session_datalink_name()` | Header at `pkt->data[0]` | Typical Source |
| :--- | :--- | :--- |
| `"EN10MB"` | 14-byte Ethernet II header (`dst[6]`, `src[6]`, `ethertype[2]`) | Wired NIC (`eth0`), managed Wi-Fi (`wlan0`), `veth`, `dummy`, Linux `lo` |
| `"IEEE802_11_RADIO"` | Variable-length Radiotap header (length in little-endian `uint16_t` at bytes `2..3`), followed by 802.11 MAC header | Wi-Fi monitor mode (`mon0`, `wlan0mon`) |
| `"LINUX_SLL"` | 16-byte Linux cooked capture header | Linux `any` pseudo-interface |

> **Note:** On `IEEE802_11_RADIO`, the Radiotap header length is variable (often 18–56 bytes depending on the driver and hardware). Read `uint16_t rtap_len = (uint16_t)pkt->data[2] | ((uint16_t)pkt->data[3] << 8);` (after checking `pkt->captured_len >= 4`) to locate the start of the 802.11 MAC header, or let Trail decode it automatically.

---

## Recording Packets Inside the Loop (`writer/open.c`, `write.c`, `close.c`)

When capturing bursts at high packet rates, writing raw frames to disk inside the capture loop is often paired with live inspection:

- **`bedrock_writer_open(session, path, &writer, err, errsz)`:** Calls `pcap_dump_open(session->handle, path)`, which immediately writes the 24-byte global `.pcap` file header using `session`'s datalink type and snaplen.
- **`bedrock_writer_write(writer, pkt, err, errsz)`:** Splits `pkt->timestamp_us` back into `hdr.ts.tv_sec` (`timestamp_us / 1000000ULL`) and `hdr.ts.tv_usec` (`timestamp_us % 1000000ULL`), calls `pcap_dump()`, and then checks `ferror(pcap_dump_file(writer->dumper))` because `pcap_dump()` itself returns `void`. Note that `writer/write.c` permits zero-length packets (`captured_len == 0`) with `data == NULL`, while rejecting `captured_len > 0 && data == NULL` with `BEDROCK_ERR_INVALID_ARG`.
- **`bedrock_writer_close(writer)`:** Calls `pcap_dump_close()` to flush buffered stdio writes and close the file descriptor, then frees `writer`. Safe to call on `NULL`.

---

## Raw Frame Injection (`capture/send.c`)

Alongside capturing packets, a live `bedrock_session_t *` can transmit raw link-layer frames onto the wire using `bedrock_send()`:

```c
bedrock_status_t bedrock_send(bedrock_session_t *session,
                              const uint8_t *data,
                              size_t len,
                              char *errbuf,
                              size_t errbuf_size);
```

Inside `src/capture/send.c`, `bedrock_send()` enforces three checks before calling `pcap_inject(session->handle, data, len)`:

1. **Live Session Required:** If `session->is_offline` is set (opened via `bedrock_open_file()`), `bedrock_send()` immediately returns `BEDROCK_ERR_INVALID_ARG` (`"cannot inject packets onto an offline .pcap session"`).
2. **Non-Empty Frame:** `data == NULL` or `len == 0` returns `BEDROCK_ERR_INVALID_ARG`.
3. **Full Transmission Verification:** If `pcap_inject()` returns `PCAP_ERROR` or a negative value, `bedrock_send()` returns `BEDROCK_ERR_PCAP` with `pcap_geterr(session->handle)`. If `pcap_inject()` transmits fewer than `len` bytes (`(size_t)sent != len`), it formats `"short packet inject: sent %d of %zu bytes"` and returns `BEDROCK_ERR_PCAP`.

> **Tip:** You can safely call `bedrock_send()` on the same live `bedrock_session_t *` you use for capture—for example, injecting an ARP request or 802.11 Probe Request while a worker thread captures the reply on `bedrock_capture()`.

---

## Cross-Thread Capture & Clean Shutdown (`pthread`)

In server applications like `readwire-http`, `bedrock_capture()` runs on a dedicated worker thread while the main thread handles HTTP requests or timers. Always follow this exact shutdown sequence:

1. Call `bedrock_stop(session)` from the control thread.
2. Wait for the worker thread to exit `bedrock_capture()` via `pthread_join()`.
3. Call `bedrock_writer_close(writer)` and `bedrock_close(session)` only *after* `pthread_join()` returns.

```c
#include "bedrock.h"
#include <pthread.h>
#include <stdio.h>
#include <unistd.h>

typedef struct {
    bedrock_session_t *sess;
    uint64_t count;
} worker_args_t;

static void on_pkt(const bedrock_packet_t *pkt, void *ud) {
    (void)pkt;
    worker_args_t *args = (worker_args_t *)ud;
    args->count++;
}

static void *capture_thread(void *arg) {
    worker_args_t *args = (worker_args_t *)arg;
    char err[BEDROCK_ERRBUF_SIZE];

    bedrock_status_t st = bedrock_capture(args->sess, 0, on_pkt, args, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "Worker capture error: %s\n", err);
    }
    return NULL;
}

int main(int argc, char **argv) {
    const char *iface = (argc > 1) ? argv[1] : "lo";
    char err[BEDROCK_ERRBUF_SIZE];

    bedrock_config_t cfg = bedrock_config_default();
    cfg.timeout_ms = 200; /* Fast wakeup on bedrock_stop() */

    bedrock_session_t *sess = NULL;
    if (bedrock_open(iface, &cfg, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Open failed: %s\n", err);
        return 1;
    }

    worker_args_t args = { .sess = sess, .count = 0 };
    pthread_t tid;
    pthread_create(&tid, NULL, capture_thread, &args);

    /* Let the worker capture for 3 seconds, then stop cleanly */
    sleep(3);
    bedrock_stop(sess);
    pthread_join(tid, NULL);

    printf("Worker captured %llu packets cleanly.\n",
           (unsigned long long)args.count);

    bedrock_close(sess);
    return 0;
}
```

---

## Copy-Pasteable C11 Examples

### Example 1: Callback Capture Loop with `SIGINT` `bedrock_stop()` & `.pcap` Recording

```c
#include "bedrock.h"
#include <signal.h>
#include <stdio.h>

static bedrock_session_t *g_sess = NULL;

static void on_sigint(int sig) {
    (void)sig;
    bedrock_stop(g_sess);
}

typedef struct {
    bedrock_writer_t *writer;
    const char *dlt;
    uint64_t packets;
    uint64_t bytes;
} stats_ctx_t;

static void handle_packet(const bedrock_packet_t *pkt, void *user_data) {
    stats_ctx_t *ctx = (stats_ctx_t *)user_data;
    char err[BEDROCK_ERRBUF_SIZE];

    ctx->packets++;
    ctx->bytes += pkt->captured_len;

    if (ctx->writer != NULL) {
        if (bedrock_writer_write(ctx->writer, pkt, err, sizeof(err)) != BEDROCK_OK) {
            fprintf(stderr, "Write error: %s\n", err);
        }
    }

    if ((ctx->packets % 100) == 0) {
        printf("[%s] %llu packets (%llu bytes)\n",
               ctx->dlt,
               (unsigned long long)ctx->packets,
               (unsigned long long)ctx->bytes);
    }
}

int main(int argc, char **argv) {
    const char *iface = (argc > 1) ? argv[1] : "eth0";
    const char *out_path = (argc > 2) ? argv[2] : "/tmp/out.pcap";
    char err[BEDROCK_ERRBUF_SIZE];

    bedrock_config_t cfg = bedrock_config_default();
    cfg.timeout_ms = 250;

    if (bedrock_open(iface, &cfg, &g_sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Failed to open %s: %s\n", iface, err);
        return 1;
    }

    bedrock_writer_t *writer = NULL;
    if (bedrock_writer_open(g_sess, out_path, &writer, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Failed to open writer %s: %s\n", out_path, err);
        bedrock_close(g_sess);
        return 1;
    }

    signal(SIGINT, on_sigint);

    stats_ctx_t ctx = {
        .writer = writer,
        .dlt = bedrock_session_datalink_name(g_sess),
        .packets = 0,
        .bytes = 0,
    };

    printf("Capturing on %s (DLT=%s). Press Ctrl+C to stop...\n",
           bedrock_session_iface(g_sess), ctx.dlt);

    bedrock_status_t st = bedrock_capture(g_sess, 0, handle_packet, &ctx, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "Capture error: %s\n", err);
    }

    bedrock_writer_close(writer);
    bedrock_close(g_sess);
    g_sess = NULL;

    printf("Done: %llu packets written to %s\n",
           (unsigned long long)ctx.packets, out_path);
    return 0;
}
```

### Example 2: Pull-Style `bedrock_next()` Loop with Timeout & EOF Handling

```c
#include "bedrock.h"
#include <stdatomic.h>
#include <signal.h>
#include <stdio.h>

static atomic_int g_running = 1;
static bedrock_session_t *g_sess = NULL;

static void on_sigint(int sig) {
    (void)sig;
    atomic_store(&g_running, 0);
    bedrock_stop(g_sess);
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "Usage: %s <file.pcap>\n", argv[0]);
        return 1;
    }

    char err[BEDROCK_ERRBUF_SIZE];
    if (bedrock_open_file(argv[1], &g_sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Open failed: %s\n", err);
        return 1;
    }

    signal(SIGINT, on_sigint);

    uint64_t count = 0;
    uint64_t timeouts = 0;
    bedrock_packet_t pkt;

    while (atomic_load(&g_running)) {
        bedrock_status_t st = bedrock_next(g_sess, &pkt, err, sizeof(err));
        if (st == BEDROCK_OK) {
            count++;
            printf("#%llu ts=%llu cap=%u wire=%u first_byte=0x%02x\n",
                   (unsigned long long)count,
                   (unsigned long long)pkt.timestamp_us,
                   pkt.captured_len,
                   pkt.wire_len,
                   (pkt.captured_len > 0) ? pkt.data[0] : 0);
        } else if (st == BEDROCK_TIMEOUT) {
            timeouts++;
            continue;
        } else if (st == BEDROCK_EOF) {
            printf("Reached end of stream.\n");
            break;
        } else {
            fprintf(stderr, "Read error [%s]: %s\n", bedrock_strerror(st), err);
            break;
        }
    }

    bedrock_close(g_sess);
    printf("Total packets: %llu (timeouts: %llu)\n",
           (unsigned long long)count, (unsigned long long)timeouts);
    return 0;
}
```

### Example 3: Copying `bedrock_packet_t` Safely for Deferred Processing

Because `pkt->data` is borrowed, use an owned wrapper struct whenever packets outlive the callback or `bedrock_next()` iteration:

```c
#include "bedrock.h"
#include <stdlib.h>
#include <string.h>

typedef struct {
    uint64_t timestamp_us;
    uint32_t captured_len;
    uint32_t wire_len;
    uint8_t *data; /* Heap-owned copy */
} owned_packet_t;

static int clone_packet(const bedrock_packet_t *src, owned_packet_t *dst) {
    dst->timestamp_us = src->timestamp_us;
    dst->captured_len = src->captured_len;
    dst->wire_len     = src->wire_len;
    dst->data         = NULL;

    if (src->captured_len > 0) {
        dst->data = malloc(src->captured_len);
        if (dst->data == NULL) {
            return -1;
        }
        memcpy(dst->data, src->data, src->captured_len);
    }
    return 0;
}

static void free_owned_packet(owned_packet_t *pkt) {
    free(pkt->data);
    pkt->data = NULL;
}
```

---

## Troubleshooting Capture Loops

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **`bedrock_stop()` takes several seconds to exit** | `timeout_ms` in `bedrock_config_t` is too large (or `0`) on a quiet link. | Set `cfg.timeout_ms = 200` to `500` ms when opening the session. |
| **Packets arrive in bursts instead of immediately** | `libpcap` ring buffer batching waits up to `timeout_ms`. | Lower `cfg.timeout_ms` (e.g., `50`–`100` ms) for low-latency UIs. |
| **Garbage bytes or segfault when reading `pkt->data` later** | Saved `pkt->data` pointer after callback returned or after next `bedrock_next()` / `bedrock_close()`. | `memcpy()` `pkt->captured_len` bytes into an owned buffer inside the callback. |
| **`captured_len` is smaller than `wire_len`** | Frame exceeded `cfg.snaplen`. | Increase `cfg.snaplen` (default is `65535`). |
| **`bedrock_next()` returns `BEDROCK_EOF` immediately on a live session** | `bedrock_stop()` was called on the session before `bedrock_next()`. | Only call `bedrock_stop()` when shutting down the capture loop. |
