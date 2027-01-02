# Bedrock C API Reference (`bedrock.h`)

**Bedrock** (`github.com/readwire/Bedrock`) is Readwire's pure C11 packet capture, BPF filtering, `.pcap` recording, interface discovery, and raw frame injection library. It wraps `libpcap` behind a clean, opaque-handle, zero-decoder API so applications never need to `#include <pcap/pcap.h>`.

Link your C11 binary or shared library with:

```bash
cc -std=c11 my_tool.c -lbedrock -lpcap -lpthread -o my_tool
```

> **Note:** Every Bedrock function that can fail accepts an optional `char *errbuf` and `size_t errbuf_size` (recommended capacity: `BEDROCK_ERRBUF_SIZE`, which is `256` bytes) and returns a `bedrock_status_t` code (`BEDROCK_OK == 0` on success). Passing `NULL, 0` for `errbuf, errbuf_size` is always safe if you only need the status code.

---

## 1. Constants, Status Codes & Error Handling

### `BEDROCK_ERRBUF_SIZE`

```c
#define BEDROCK_ERRBUF_SIZE 256
```

Default buffer size recommended for human-readable error strings populated by Bedrock functions. Internal helper `bedrock_write_err()` guarantees null-termination via `snprintf()` and silently ignores `NULL` or `0`-length buffers.

### `bedrock_status_t`

| Enumerator | Value | `bedrock_strerror()` Label | When It Occurs |
| :--- | :---: | :--- | :--- |
| `BEDROCK_EOF` | `2` | `"end of stream"` | `bedrock_next()` reached end of `.pcap` file or was stopped via `bedrock_stop()`. |
| `BEDROCK_TIMEOUT` | `1` | `"timeout"` | `bedrock_next()` waited `timeout_ms` ms with no matching packet arriving. |
| `BEDROCK_OK` | `0` | `"ok"` | Operation succeeded. |
| `BEDROCK_ERR_INVALID_ARG` | `-1` | `"invalid argument"` | `NULL` pointer, empty string, invalid config (`snaplen <= 0`), or TX on offline `.pcap`. |
| `BEDROCK_ERR_NOMEM` | `-2` | `"out of memory"` | Heap allocation (`calloc` / `strdup`) failed. |
| `BEDROCK_ERR_PCAP` | `-3` | `"libpcap error"` | Underlying `libpcap` call failed (details written to `errbuf`). |
| `BEDROCK_ERR_NOT_FOUND` | `-4` | `"resource not found"` | Requested network interface or file does not exist (`PCAP_ERROR_NO_SUCH_DEVICE`). |
| `BEDROCK_ERR_PERMISSION` | `-5` | `"permission denied"` | Process lacks `CAP_NET_RAW` / `CAP_NET_ADMIN` or file read/write permission (`PCAP_ERROR_PERM_DENIED`). |
| `BEDROCK_ERR_FILTER` | `-6` | `"invalid filter expression"` | BPF syntax error or expression incompatible with the session's datalink type. |

### `bedrock_strerror()`

```c
const char *bedrock_strerror(bedrock_status_t status);
```

Returns a static, null-terminated human-readable label for any `bedrock_status_t` value (or `"unknown error"` for unrecognized values). Callers must **never** `free()` the returned pointer.

```c
bedrock_status_t st = bedrock_open("eth0", NULL, &sess, err, sizeof(err));
if (st != BEDROCK_OK) {
    fprintf(stderr, "Open failed [%s]: %s\n", bedrock_strerror(st), err);
}
```

---

## 2. Core Data Structures

### Opaque Handles

- `typedef struct bedrock_session bedrock_session_t;` — Represents an open live capture/TX handle or offline `.pcap` reader. Created by `bedrock_open()` or `bedrock_open_file()`; released by `bedrock_close()`.
- `typedef struct bedrock_writer bedrock_writer_t;` — Represents an open `.pcap` file writer bound to a session's datalink type and snaplen. Created by `bedrock_writer_open()`; flushed and released by `bedrock_writer_close()`.

### `bedrock_config_t`

```c
typedef struct bedrock_config {
    int snaplen;     /* Max bytes captured per packet (default: 65535) */
    int promiscuous; /* Non-zero to enable promiscuous mode (default: 1) */
    int timeout_ms;  /* Read timeout in milliseconds (default: 1000) */
} bedrock_config_t;
```

Always initialize from `bedrock_config_default()` and override only the fields you want to change. Note that `snaplen` must be `> 0` and `timeout_ms` must be `>= 0`.

### `bedrock_packet_t` & `bedrock_packet_cb`

```c
typedef struct bedrock_packet {
    uint64_t timestamp_us; /* Capture timestamp in microseconds since Unix epoch */
    uint32_t captured_len; /* Number of bytes available in `data` */
    uint32_t wire_len;     /* Original packet size on the wire */
    const uint8_t *data;   /* Borrowed pointer to raw packet bytes */
} bedrock_packet_t;

typedef void (*bedrock_packet_cb)(const bedrock_packet_t *packet, void *user_data);
```

> **Important:** `packet->data` is a **borrowed** pointer owned by `libpcap`. It is valid **only** for the duration of the `bedrock_packet_cb` callback (in `bedrock_capture()`) or until the next `bedrock_next()` / `bedrock_close()` call. Always `memcpy()` the bytes if you need to retain them beyond the callback.

### `bedrock_iface_t` & `bedrock_iface_list_t`

```c
typedef struct bedrock_iface {
    char *name;            /* System interface name, e.g. "lo", "wlan0" */
    char *description;     /* Optional human-readable description, or NULL */
    char **addresses;      /* Array of formatted IPv4/IPv6 address strings */
    size_t address_count;  /* Number of entries in `addresses` */
    int is_loopback;       /* Non-zero if loopback interface */
    int is_up;             /* Non-zero if interface is administratively up */
    int is_running;        /* Non-zero if interface is running / connected */
} bedrock_iface_t;

typedef struct bedrock_iface_list {
    bedrock_iface_t *items;
    size_t count;
} bedrock_iface_list_t;
```

---

## 3. Interface Discovery & Address Formatting

| Function | Signature | Ownership |
| :--- | :--- | :--- |
| `bedrock_list_interfaces` | `bedrock_status_t bedrock_list_interfaces(bedrock_iface_list_t *out_list, char *errbuf, size_t errbuf_size)` | `out_list` owns all memory; free with `bedrock_free_interfaces()`. |
| `bedrock_free_interfaces` | `void bedrock_free_interfaces(bedrock_iface_list_t *list)` | Safe on `NULL` or already-freed list. |

### Internal Address Formatting (`src/interfaces/format_addr.c`)

When `bedrock_list_interfaces()` walks `pcap_findalldevs()`'s address list, it calls the internal helper `bedrock_format_sockaddr()` (in [`src/interfaces/format_addr.c`](file:///home/psycatwrist/Readwire/bedrock/src/interfaces/format_addr.c)):

```c
int bedrock_format_sockaddr(const struct sockaddr *sa, char *buf, size_t buflen);
```

- Converts `AF_INET` (IPv4) and `AF_INET6` (IPv6) socket addresses into printable strings via `inet_ntop()`, returning `1`.
- Skips non-IP entries that `libpcap` includes in device lists (such as `AF_PACKET` link-layer MAC entries or netlink addresses), returning `0`.
- As a result, `iface.addresses[0 .. iface.address_count - 1]` in `bedrock_iface_list_t` contains clean IPv4/IPv6 strings ready for display.

### Example: Enumerating Host Interfaces

```c
#include "bedrock.h"
#include <stdio.h>

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_iface_list_t list = { 0 };

    bedrock_status_t st = bedrock_list_interfaces(&list, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "Interface discovery failed [%s]: %s\n",
                bedrock_strerror(st), err);
        return 1;
    }

    for (size_t i = 0; i < list.count; i++) {
        const bedrock_iface_t *it = &list.items[i];
        printf("%-12s up=%d run=%d lo=%d %s\n",
               it->name, it->is_up, it->is_running, it->is_loopback,
               it->description ? it->description : "");
        for (size_t j = 0; j < it->address_count; j++) {
            printf("    addr: %s\n", it->addresses[j]);
        }
    }

    bedrock_free_interfaces(&list);
    return 0;
}
```

---

## 4. Session Lifecycle & Metadata Inspection

| Function | Purpose | Notes |
| :--- | :--- | :--- |
| `bedrock_config_default(void)` | Returns `bedrock_config_t` with defaults (`snaplen=65535`, `promiscuous=1`, `timeout_ms=1000`). | Pass `&cfg` or `NULL` to `bedrock_open()`. |
| `bedrock_open(iface, cfg, &sess, err, errsz)` | Opens a live capture and TX handle on `iface`. | Uses `pcap_create()` + `pcap_activate()`. Maps `PCAP_ERROR_NO_SUCH_DEVICE` to `BEDROCK_ERR_NOT_FOUND` and `PCAP_ERROR_PERM_DENIED` to `BEDROCK_ERR_PERMISSION`. |
| `bedrock_open_file(path, &sess, err, errsz)` | Opens an existing `.pcap` file for offline replay. | Read-only (`bedrock_send()` rejects offline sessions). |
| `bedrock_close(sess)` | Closes `pcap_t` and frees all session memory. | Safe to call on `NULL`. |
| `bedrock_session_iface(sess)` | Returns bound interface name or `.pcap` path. | Returns `NULL` if `sess` is `NULL`. |
| `bedrock_session_datalink_name(sess)` | Returns libpcap DLT name (`"EN10MB"`, `"IEEE802_11_RADIO"`, `"LINUX_SLL"`). | Returns `"unknown"` if unavailable, or `NULL` if `sess` is `NULL`. |
| `bedrock_session_filter(sess)` | Returns the active BPF filter string. | Returns `NULL` if no filter is active or `sess` is `NULL`. |

---

## 5. BPF Filtering & Validation

| Function | Signature | Behavior |
| :--- | :--- | :--- |
| `bedrock_set_filter` | `bedrock_status_t bedrock_set_filter(bedrock_session_t *session, const char *filter_expr, char *errbuf, size_t errbuf_size)` | Compiles `filter_expr` against `session`'s real datalink type. Pass `""` to clear the filter. On failure, **rolls back atomically** and preserves the previous filter. |
| `bedrock_validate_filter` | `bedrock_status_t bedrock_validate_filter(const char *filter_expr, char *errbuf, size_t errbuf_size)` | Root-free syntax check compiled against `DLT_EN10MB` (`pcap_open_dead`). Returns `BEDROCK_OK` or `BEDROCK_ERR_FILTER`. |

> **Tip:** `bedrock_validate_filter()` compiles against `DLT_EN10MB`, so 802.11-specific expressions like `wlan type mgt subtype beacon` require an open `IEEE802_11_RADIO` session with `bedrock_set_filter()` (or `pcap_open_dead(DLT_IEEE802_11_RADIO, 65535)`).

---

## 6. Capture Loops, Pull Mode & Stopping

### `bedrock_capture()`

```c
bedrock_status_t bedrock_capture(bedrock_session_t *session,
                                 int max_packets,
                                 bedrock_packet_cb callback,
                                 void *user_data,
                                 char *errbuf,
                                 size_t errbuf_size);
```

Runs a blocking `pcap_loop()` invoking `callback(packet, user_data)` for each matching packet.
- Pass `max_packets <= 0` to capture continuously until EOF (offline `.pcap`) or `bedrock_stop(session)`.
- Returns `BEDROCK_OK` both on natural completion (`max_packets` reached or EOF) and on graceful `bedrock_stop()`.

### `bedrock_next()`

```c
bedrock_status_t bedrock_next(bedrock_session_t *session,
                              bedrock_packet_t *out_packet,
                              char *errbuf,
                              size_t errbuf_size);
```

Pull-style alternative to `bedrock_capture()`. Zeroes `out_packet` before calling `pcap_next_ex()`, and returns:
- `BEDROCK_OK` (`0`): A packet was written to `out_packet`.
- `BEDROCK_TIMEOUT` (`1`): `timeout_ms` expired with no packet arriving.
- `BEDROCK_EOF` (`2`): End of `.pcap` file reached or stopped via `bedrock_stop()`.
- Negative `bedrock_status_t`: Error (details in `errbuf`).

### `bedrock_stop()`

```c
void bedrock_stop(bedrock_session_t *session);
```

Calls `pcap_breakloop(session->handle)` to interrupt an active `bedrock_capture()` or `bedrock_next()`. Explicitly safe on `NULL`, inside POSIX signal handlers, and from another thread.

---

## 7. PCAP Disk Recording (`bedrock_writer_*`)

| Function | Signature | Purpose |
| :--- | :--- | :--- |
| `bedrock_writer_open` | `bedrock_status_t bedrock_writer_open(bedrock_session_t *session, const char *path, bedrock_writer_t **out_writer, char *errbuf, size_t errbuf_size)` | Creates a `.pcap` file at `path` inheriting `session`'s datalink type and snaplen; immediately writes the 24-byte global header. |
| `bedrock_writer_write` | `bedrock_status_t bedrock_writer_write(bedrock_writer_t *writer, const bedrock_packet_t *packet, char *errbuf, size_t errbuf_size)` | Splits `packet->timestamp_us` into `tv_sec`/`tv_usec` and writes one `.pcap` record; checks `ferror()` on `pcap_dump_file()`. |
| `bedrock_writer_close` | `void bedrock_writer_close(bedrock_writer_t *writer)` | Flushes buffered records, closes the file, and frees `writer`. Safe on `NULL`. |

For a deep dive into streaming capture-to-disk and `readwire-http`'s 50-packet UI paging, see [Bedrock PCAP Disk Writer & 50-Packet UI Paging](file:///home/psycatwrist/Readwire/readwire-http/web/wiki/platform/bedrock_pcap_writer.md).

---

## 8. Raw Frame Injection (`bedrock_send`)

```c
bedrock_status_t bedrock_send(bedrock_session_t *session,
                              const uint8_t *data,
                              size_t len,
                              char *errbuf,
                              size_t errbuf_size);
```

Transmits `len` raw bytes from `data` onto a live `bedrock_session_t` via `pcap_inject()`.
- Rejects `NULL` sessions, offline `.pcap` sessions (`session->is_offline`), `NULL` data, and `len == 0` with `BEDROCK_ERR_INVALID_ARG`.
- Rejects `pcap_inject()` errors and short writes (`sent != len`) with `BEDROCK_ERR_PCAP`.

For Radiotap TX headers, `mac80211`/`rtw89` monitor TX internals, and rate/MTU guardrails, see [Bedrock Raw Frame Transmission & TX Guardrails](file:///home/psycatwrist/Readwire/readwire-http/web/wiki/platform/bedrock_tx_injection.md).

---

## 9. Memory Ownership & Thread-Safety Rules

1. **One capture loop per session:** Never call `bedrock_capture()` or `bedrock_next()` on the same `bedrock_session_t *` from two threads simultaneously (`libpcap` handles are not internally locked for concurrent reads).
2. **Cross-thread `bedrock_stop()`:** Calling `bedrock_stop(sess)` from a signal handler or another thread while `bedrock_capture()` is blocked is explicitly supported.
3. **Borrowed packet bytes:** `pkt->data` is only valid inside the callback or until the next `bedrock_next()` / `bedrock_close()`.
4. **Owned resources:**
   - `bedrock_list_interfaces()` -> free with `bedrock_free_interfaces()`.
   - `bedrock_open()` / `bedrock_open_file()` -> free with `bedrock_close()`.
   - `bedrock_writer_open()` -> free with `bedrock_writer_close()` **before** `bedrock_close()`.
   - `bedrock_strerror()`, `bedrock_session_iface()`, `bedrock_session_datalink_name()`, `bedrock_session_filter()` -> borrowed static/session pointers; **never** `free()`.

---

## 10. Multi-Threaded C Recipes

### Recipe 1: Live Capture with Signal-Safe `bedrock_stop()` & PCAP Recording

```c
#include "bedrock.h"
#include <signal.h>
#include <stdio.h>

static bedrock_session_t *g_sess = NULL;
static bedrock_writer_t *g_writer = NULL;

static void on_sigint(int sig) {
    (void)sig;
    if (g_sess) {
        bedrock_stop(g_sess);
    }
}

static void on_pkt(const bedrock_packet_t *pkt, void *ud) {
    (void)ud;
    char err[BEDROCK_ERRBUF_SIZE];
    printf("ts=%llu cap=%u wire=%u\n",
           (unsigned long long)pkt->timestamp_us,
           pkt->captured_len, pkt->wire_len);
    if (g_writer) {
        if (bedrock_writer_write(g_writer, pkt, err, sizeof(err)) != BEDROCK_OK) {
            fprintf(stderr, "write error: %s\n", err);
        }
    }
}

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    signal(SIGINT, on_sigint);

    bedrock_status_t st = bedrock_open("mon0", NULL, &g_sess, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open [%s]: %s\n", bedrock_strerror(st), err);
        return 1;
    }

    printf("Opened %s (DLT=%s)\n",
           bedrock_session_iface(g_sess),
           bedrock_session_datalink_name(g_sess));

    st = bedrock_set_filter(g_sess, "wlan type mgt subtype beacon", err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "bedrock_set_filter [%s]: %s\n", bedrock_strerror(st), err);
        bedrock_close(g_sess);
        return 1;
    }

    if (bedrock_writer_open(g_sess, "/tmp/capture.pcap", &g_writer, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_writer_open: %s\n", err);
    }

    bedrock_capture(g_sess, 0, on_pkt, NULL, err, sizeof(err));

    if (g_writer) bedrock_writer_close(g_writer);
    bedrock_close(g_sess);
    return 0;
}
```

### Recipe 2: Multi-Threaded Capture with Live BPF Hot-Swap

A control thread dynamically updates the BPF filter while a worker thread runs `bedrock_capture()`, then stops it cleanly:

```c
#include "bedrock.h"
#include <pthread.h>
#include <stdio.h>
#include <unistd.h>

typedef struct {
    bedrock_session_t *sess;
    pthread_mutex_t lock;
    uint64_t seen;
} capture_worker_t;

static void on_live_pkt(const bedrock_packet_t *pkt, void *ud) {
    capture_worker_t *w = (capture_worker_t *)ud;
    pthread_mutex_lock(&w->lock);
    w->seen++;
    uint64_t n = w->seen;
    pthread_mutex_unlock(&w->lock);

    if ((n % 25) == 0) {
        printf("[worker] %llu packets (last=%u B)\n",
               (unsigned long long)n, pkt->captured_len);
    }
}

static void *capture_thread(void *arg) {
    capture_worker_t *w = (capture_worker_t *)arg;
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_status_t st = bedrock_capture(w->sess, 0, on_live_pkt, w, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "capture ended [%s]: %s\n", bedrock_strerror(st), err);
    }
    return NULL;
}

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;

    if (bedrock_open("eth0", NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Open failed: %s\n", err);
        return 1;
    }

    capture_worker_t worker = { .sess = sess, .seen = 0 };
    pthread_mutex_init(&worker.lock, NULL);

    pthread_t tid;
    pthread_create(&tid, NULL, capture_thread, &worker);

    sleep(2);
    if (bedrock_set_filter(sess, "tcp port 443 or udp port 53", err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Filter update failed (previous kept): %s\n", err);
    } else {
        printf("Active filter: %s\n", bedrock_session_filter(sess));
    }

    sleep(3);
    bedrock_stop(sess);
    pthread_join(tid, NULL);

    printf("Total captured: %llu packets\n", (unsigned long long)worker.seen);
    pthread_mutex_destroy(&worker.lock);
    bedrock_close(sess);
    return 0;
}
```

### Recipe 3: Pull-Mode `bedrock_next()` with Timeout & Offline `.pcap` Replay

```c
#include "bedrock.h"
#include <stdio.h>

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "Usage: %s <file.pcap>\n", argv[0]);
        return 1;
    }

    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;
    if (bedrock_open_file(argv[1], &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Failed to open %s: %s\n", argv[1], err);
        return 1;
    }

    bedrock_packet_t pkt;
    uint64_t count = 0;
    for (;;) {
        bedrock_status_t st = bedrock_next(sess, &pkt, err, sizeof(err));
        if (st == BEDROCK_OK) {
            count++;
        } else if (st == BEDROCK_TIMEOUT) {
            continue; /* Only occurs on live interfaces when idle */
        } else if (st == BEDROCK_EOF) {
            break;    /* Clean end of .pcap or bedrock_stop() */
        } else {
            fprintf(stderr, "bedrock_next error [%s]: %s\n",
                    bedrock_strerror(st), err);
            break;
        }
    }

    printf("Replayed %llu packets (DLT=%s)\n",
           (unsigned long long)count, bedrock_session_datalink_name(sess));
    bedrock_close(sess);
    return 0;
}
```

### Recipe 4: Custom `bedrock_config_t` + Raw Frame Injection with `bedrock_send()`

```c
#include "bedrock.h"
#include <stdint.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    const char *iface = (argc >= 2) ? argv[1] : "veth0";
    char err[BEDROCK_ERRBUF_SIZE];

    bedrock_config_t cfg = bedrock_config_default();
    cfg.promiscuous = 0;
    cfg.timeout_ms = 250;

    bedrock_session_t *sess = NULL;
    if (bedrock_open(iface, &cfg, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open(%s): %s\n", iface, err);
        return 1;
    }

    uint8_t frame[60];
    memset(frame, 0, sizeof(frame));
    memset(frame + 0, 0xff, 6);
    frame[6] = 0x02; frame[7] = 0xca; frame[8] = 0xfe;
    frame[9] = 0xba; frame[10] = 0xbe; frame[11] = 0x01;
    frame[12] = 0x88; frame[13] = 0xb5;
    memcpy(frame + 14, "BEDROCK_TX_OK", 13);

    bedrock_status_t st = bedrock_send(sess, frame, sizeof(frame), err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "bedrock_send [%s]: %s\n", bedrock_strerror(st), err);
        bedrock_close(sess);
        return 1;
    }

    printf("Sent %zu bytes on %s (DLT=%s)\n",
           sizeof(frame), bedrock_session_iface(sess),
           bedrock_session_datalink_name(sess));
    bedrock_close(sess);
    return 0;
}
```

---

## 11. Equivalent Python, JS & curl Usage via `readwire-http`

When using `readwire-http`, the C server manages `bedrock_session_t`, `bedrock_writer_t`, and `bedrock_send()` over HTTP/SSE.

### Python (`drivers/python/nethat_sdk.py`)

```python
import nethat_sdk as rw

print(rw.interfaces())
rw.start_capture(source="/tmp/capture.pcap", mode="file", bpf="tcp")
print("Status:", rw.status())
print("Packets:", len(rw.packets(limit=50).get("packets", [])))
rw.inject_send(iface="veth0", hex_str="ffffffffffff02cafebabe0188b5")
```

### curl

```bash
# List host interfaces
curl -s http://127.0.0.1:8080/api/interfaces | jq .

# Validate a BPF filter without root
curl -s -X POST http://127.0.0.1:8080/api/filter/validate \
  -H "Content-Type: application/json" \
  -d '{"filter":"tcp port 443"}' | jq .

# Fetch paged packets from Bedrock's disk .pcap writer
curl -s "http://127.0.0.1:8080/api/packets/page?offset=0&limit=50" | jq .
```

---

## 12. Quick Reference: All `bedrock.h` Functions

| Function | Category | Purpose |
| :--- | :--- | :--- |
| `bedrock_strerror(status)` | Error | Returns static label for a `bedrock_status_t` code. |
| `bedrock_list_interfaces(&list, err, errsz)` | Discovery | Enumerates host interfaces, addresses, and flags. |
| `bedrock_free_interfaces(&list)` | Discovery | Frees `bedrock_iface_list_t` contents. |
| `bedrock_config_default()` | Config | Returns default `bedrock_config_t` (`65535`, `1`, `1000`). |
| `bedrock_open(iface, cfg, &sess, err, errsz)` | Session | Opens a live capture/TX session (`cfg == NULL` for defaults). |
| `bedrock_open_file(path, &sess, err, errsz)` | Session | Opens an offline `.pcap` file for replay. |
| `bedrock_close(sess)` | Session | Closes the session and releases all resources. |
| `bedrock_session_iface(sess)` | Inspection | Returns interface name or file path. |
| `bedrock_session_datalink_name(sess)` | Inspection | Returns `"EN10MB"`, `"IEEE802_11_RADIO"`, `"LINUX_SLL"`, etc. |
| `bedrock_session_filter(sess)` | Inspection | Returns active BPF filter string or `NULL`. |
| `bedrock_set_filter(sess, expr, err, errsz)` | BPF | Compiles & applies BPF against real DLT (atomic rollback). |
| `bedrock_validate_filter(expr, err, errsz)` | BPF | Root-free BPF syntax check (`DLT_EN10MB`). |
| `bedrock_capture(sess, max, cb, ud, err, errsz)` | Capture | Blocking callback loop (`<= 0` = until EOF or `bedrock_stop()`). |
| `bedrock_next(sess, &pkt, err, errsz)` | Capture | Pulls one packet (`BEDROCK_OK`, `BEDROCK_TIMEOUT`, `BEDROCK_EOF`). |
| `bedrock_stop(sess)` | Capture | Thread-safe / signal-safe break out of `bedrock_capture()` / `bedrock_next()`. |
| `bedrock_writer_open(sess, path, &w, err, errsz)` | Recording | Opens a `.pcap` writer matching `sess`'s DLT & snaplen. |
| `bedrock_writer_write(w, &pkt, err, errsz)` | Recording | Appends one `bedrock_packet_t` to the `.pcap` file. |
| `bedrock_writer_close(w)` | Recording | Flushes and closes the `.pcap` writer. |
| `bedrock_send(sess, data, len, err, errsz)` | TX | Injects raw bytes onto an open live session. |

---

## 13. Troubleshooting `bedrock.h` Return Values

| Symptom | Likely Cause | Recommended Action |
| :--- | :--- | :--- |
| `bedrock_open()` returns `BEDROCK_ERR_PERMISSION` | Process lacks `CAP_NET_RAW` / `CAP_NET_ADMIN`. | Grant capabilities (`setcap`) or run with `sudo`. |
| `bedrock_open()` returns `BEDROCK_ERR_NOT_FOUND` | Interface name does not exist. | Run `bedrock_list_interfaces()` to verify exact interface names. |
| `bedrock_set_filter()` returns `BEDROCK_ERR_FILTER` on `wlan ...` | Session was opened on `EN10MB` instead of `IEEE802_11_RADIO`. | Check `bedrock_session_datalink_name(sess)` before applying 802.11 BPF rules. |
| `bedrock_next()` returns `BEDROCK_TIMEOUT` repeatedly | Live interface is idle or `timeout_ms` expired with no traffic. | Verify interface is `UP`, or loop while checking your own stop flag. |
| `bedrock_send()` returns `BEDROCK_ERR_INVALID_ARG` on file session | Attempted TX on a `bedrock_open_file()` handle. | Open a live interface with `bedrock_open()` for `bedrock_send()`. |
| `bedrock_send()` returns `BEDROCK_ERR_PCAP` (`Message too long`) | Frame exceeds interface MTU (e.g., `> 1514` B on standard Ethernet). | Keep frames within MTU or enable jumbo frames if supported. |
