# Bedrock C API Reference (`bedrock.h`)

**Bedrock** (`github.com/readwire/Bedrock`) is Readwire's pure C11 capture, BPF filtering, `.pcap` recording, and raw packet injection library. It wraps `libpcap` behind a clean, thread-safe, zero-decoder API. Link your C11 binary or shared library with:

```bash
cc -std=c11 my_tool.c -lbedrock -lpcap -o my_tool
```

> **Note:** Every Bedrock function that can fail accepts an `err` buffer and `errsz` capacity (use `BEDROCK_ERRBUF_SIZE`), and returns `BEDROCK_OK` (`0`) on success or a non-zero `bedrock_status_t` error code on failure.

---

## 1. Interface Discovery

Use `bedrock_list_interfaces()` to inspect available host network interfaces, their addresses, and their operational flags before opening a capture session.

| Function | Purpose | Memory Ownership |
| :--- | :--- | :--- |
| `bedrock_list_interfaces(&list, err, errsz)` | Enumerates all host network interfaces (`eth0`, `mon0`, `lo`, etc.) with addresses and flags. | Caller must free with `bedrock_free_interfaces()`. |
| `bedrock_free_interfaces(list)` | Frees the linked list allocated by `bedrock_list_interfaces()`. | Safe to call on `NULL`. |

### Example: List All Host Interfaces in C

```c
#include "bedrock.h"
#include <stdio.h>

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_iface_t *list = NULL;

    if (bedrock_list_interfaces(&list, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Interface discovery failed: %s\n", err);
        return 1;
    }

    for (const bedrock_iface_t *it = list; it != NULL; it = it->next) {
        printf("%-12s %s\n", it->name, it->description ? it->description : "");
    }

    bedrock_free_interfaces(list);
    return 0;
}
```

---

## 2. Session Lifecycle & Datalink Inspection

A `bedrock_session_t *` represents either a live capture/TX handle on a network interface or an offline reader on a `.pcap` file.

| Function | Purpose | Notes |
| :--- | :--- | :--- |
| `bedrock_open(iface, &cfg, &sess, err, errsz)` | Opens a live capture and raw TX handle on `iface` (e.g., `"mon0"`, `"eth0"`). | Pass `NULL` for `&cfg` to use sensible defaults (promiscuous mode, standard snaplen & timeout). |
| `bedrock_open_file(path, &sess, err, errsz)` | Opens an offline `.pcap` file for replay through the exact same capture API. | Read-only session; `bedrock_send_packet()` is not valid on file sessions. |
| `bedrock_close(sess)` | Closes the `pcap_t` handle and frees all session resources. | Safe to call on `NULL`. |
| `bedrock_session_datalink_name(sess)` | Returns the session's DLT name string (`"EN10MB"`, `"IEEE802_11_RADIO"`, `"LINUX_SLL"`, etc.). | Pass directly to Trail's `bedcode_link_from_name()` or `bedins_parse_packet()`. |

---

## 3. BPF Filtering & Validation

Bedrock compiles Berkeley Packet Filters against the session's **real datalink type** and protects live sessions with atomic rollback.

| Function | Purpose | Privileges Required |
| :--- | :--- | :--- |
| `bedrock_set_filter(sess, expr, err, errsz)` | Compiles and applies BPF `expr` against `sess`'s real DLT. Rolls back cleanly if `expr` is invalid. | Same as session (`CAP_NET_RAW` for live, none for file). |
| `bedrock_validate_filter(expr, err, errsz)` | Root-free BPF syntax check compiled against `DLT_EN10MB`. | **None** (safe in unprivileged UI/CLI). |

> **Tip:** Passing `""` (empty string) to `bedrock_set_filter()` clears the active BPF filter and resumes capturing all frames on the interface.

---

## 4. Capture Loops, Synchronous Polling & Stopping

Bedrock supports two capture patterns depending on whether your program is event-driven or pull-based:

| Function | Purpose | Return / Behavior |
| :--- | :--- | :--- |
| `bedrock_capture(sess, max_pkts, cb, user, err, errsz)` | Runs a capture loop invoking `cb(pkt, user)` for each packet. | `max_pkts > 0` stops after `max_pkts`; `0` runs until EOF (file) or `bedrock_stop(sess)`. |
| `bedrock_next_packet(sess, &pkt, err, errsz)` | Pulls a single packet synchronously without a callback. | Returns `1` if a packet was read, `0` on timeout/EOF, or negative on error. |
| `bedrock_stop(sess)` | Thread-safe and signal-safe way to break out of `bedrock_capture()`. | Can be called from a `SIGINT` handler or another worker thread. |

### What Is Inside `bedrock_packet_t`?

When `cb` or `bedrock_next_packet()` delivers a `bedrock_packet_t`, you receive:

- `pkt->data` (`const uint8_t *`): Raw frame bytes starting at the session's link layer.
- `pkt->captured_len` (`uint32_t`): Number of bytes actually captured (`caplen`).
- `pkt->wire_len` (`uint32_t`): Original on-wire frame length (`len`).
- `pkt->ts_sec` / `pkt->ts_usec`: Microsecond-precision capture timestamp.

---

## 5. Raw Frame Injection

| Function | Purpose | Notes |
| :--- | :--- | :--- |
| `bedrock_send_packet(sess, data, len, err, errsz)` | Transmits `len` raw bytes from `data` out of an open live `bedrock_session_t`. | Works on `EN10MB` and `IEEE802_11_RADIO` live sessions. |

> **Note:** In `drivers/c/nethat_bridge.c`, `nethat_bridge_build_and_send()` calls `bedins_build_packet()` to synthesize bytes from a `.trs` schema and immediately transmits them on a `bedrock_session_t`.

---

## 6. PCAP Disk Recording (`bedrock_writer_*`)

| Function | Purpose |
| :--- | :--- |
| `bedrock_writer_open(sess, path, &w, err, errsz)` | Creates a `.pcap` file at `path` whose link-layer header matches `sess`. |
| `bedrock_writer_write(w, &pkt, err, errsz)` | Appends one `bedrock_packet_t` to the open `.pcap` writer. |
| `bedrock_writer_close(w)` | Flushes stdio buffers and closes the `.pcap` file cleanly. |

---

## Complete C Examples

### Example 1: Live Capture with Signal-Safe `bedrock_stop()` & PCAP Recording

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
    printf("Captured %u bytes (wire %u)\n", pkt->captured_len, pkt->wire_len);
    if (g_writer) {
        bedrock_writer_write(g_writer, pkt, err, sizeof(err));
    }
}

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    signal(SIGINT, on_sigint);

    if (bedrock_open("mon0", NULL, &g_sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open: %s\n", err);
        return 1;
    }

    printf("Opened mon0 with DLT=%s\n", bedrock_session_datalink_name(g_sess));

    if (bedrock_set_filter(g_sess, "wlan type mgt subtype beacon", err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_set_filter: %s\n", err);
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

### Example 2: Synchronous Offline `.pcap` Replay with `bedrock_next_packet()`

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
    while (bedrock_next_packet(sess, &pkt, err, sizeof(err)) == 1) {
        count++;
    }

    printf("Replayed %llu packets (DLT=%s)\n",
           (unsigned long long)count, bedrock_session_datalink_name(sess));
    bedrock_close(sess);
    return 0;
}
```

---

## Equivalent Python, JS & curl Usage via `readwire-http`

When using `readwire-http`, the C server manages `bedrock_session_t`, `bedrock_writer_t`, and `bedrock_send_packet()` for you over HTTP/SSE.

### Python (`drivers/python/nethat_sdk.py`)

```python
import nethat_sdk as rw

# 1. Discover interfaces (wraps bedrock_list_interfaces)
print(rw.interfaces())

# 2. Replay an offline .pcap file (wraps bedrock_open_file)
rw.start_capture(source="/tmp/capture.pcap", mode="file", bpf="tcp")
print("Status:", rw.status())
print("Packets:", len(rw.packets(limit=50).get("packets", [])))

# 3. Inject raw hex directly (wraps bedrock_send_packet)
rw.inject_send(iface="eth0", hex_str="ffffffffffff02cafebabe010800")
```

### JavaScript (`drivers/capture_driver.js` & `drivers/inject_driver.js`)

```js
import { createHttpDriver } from './drivers/http.js';
import { createCaptureDriver } from './drivers/capture_driver.js';
import { createInjectDriver } from './drivers/inject_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const capture = createCaptureDriver(http);
const inject = createInjectDriver(http);

const ifaces = await capture.listInterfaces();
console.log('Host interfaces:', ifaces.interfaces);

await capture.start({ mode: 'file', source: '/tmp/capture.pcap', filter: '' });
const page = await capture.getPacketsPage(0, 50);
console.log('First 50 packets from disk:', page);

await inject.sendOnce({ iface: 'eth0', hex: 'ffffffffffff02cafebabe010800' });
```

### curl

```bash
# List host interfaces
curl -s http://127.0.0.1:8080/api/interfaces | jq .

# Validate a BPF filter without starting a capture
curl -s -X POST http://127.0.0.1:8080/api/filter/validate \
  -H "Content-Type: application/json" \
  -d '{"filter":"wlan type mgt subtype beacon"}' | jq .

# Fetch paged packets from Bedrock's disk .pcap writer
curl -s "http://127.0.0.1:8080/api/packets/page?offset=0&limit=50" | jq .
```

---

## 7. `bedrock_config_t` & Default Session Settings

When calling `bedrock_open(iface, &cfg, &sess, err, errsz)`, you can pass `NULL` for `&cfg` to use Bedrock's built-in defaults, or supply a `bedrock_config_t` struct to tune capture behavior:

| Option | Default (`cfg == NULL`) | When to Customize |
| :--- | :--- | :--- |
| **Promiscuous Mode** | Enabled (`1`) | Disable (`0`) if you only want frames addressed to the NIC's own MAC. |
| **Snapshot Length (`snaplen`)** | Full-frame (`65535` B) | Lower to `128`–`256` B if you only need L2–L4 headers at multi-gigabit rates. |
| **Read Timeout (`timeout_ms`)** | Interactive (`10`–`50` ms) | Lower for ultra-low-latency `bedrock_next_packet()` polling; raise to reduce CPU wakeups. |
| **Immediate Mode** | Enabled | Ensures packets are delivered immediately instead of buffered by the kernel until a batch fills. |

---

## 8. Complete C Example: Raw Frame Injection on `mon0` or `eth0`

The example below opens a live session, constructs a minimal 60-byte Ethernet II experimental frame (`ethertype 0x88b5`), transmits it via `bedrock_send_packet()`, and closes cleanly:

```c
#include "bedrock.h"
#include <stdint.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    const char *iface = (argc >= 2) ? argv[1] : "veth0";
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;

    if (bedrock_open(iface, NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open(%s) failed: %s\n", iface, err);
        return 1;
    }

    uint8_t frame[60];
    memset(frame, 0, sizeof(frame));

    /* Destination MAC: ff:ff:ff:ff:ff:ff (broadcast) */
    memset(frame + 0, 0xff, 6);
    /* Source MAC: 02:ca:fe:ba:be:01 (locally administered) */
    frame[6] = 0x02; frame[7] = 0xca; frame[8] = 0xfe;
    frame[9] = 0xba; frame[10] = 0xbe; frame[11] = 0x01;
    /* EtherType: 0x88b5 (IEEE Local Experimental) */
    frame[12] = 0x88; frame[13] = 0xb5;
    /* Payload */
    memcpy(frame + 14, "BEDROCK_TX_OK", 13);

    if (bedrock_send_packet(sess, frame, sizeof(frame), err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_send_packet failed: %s\n", err);
        bedrock_close(sess);
        return 1;
    }

    printf("Successfully transmitted %zu bytes on %s (DLT=%s)\n",
           sizeof(frame), iface, bedrock_session_datalink_name(sess));

    bedrock_close(sess);
    return 0;
}
```

---

## 9. Error Handling & Thread-Safety Rules

- **One Session Per Capture Loop:** Do not call `bedrock_capture()` or `bedrock_next_packet()` on the same `bedrock_session_t *` from two threads simultaneously.
- **Safe Cross-Thread Operations:** Calling `bedrock_stop(sess)` from a signal handler or another thread while `bedrock_capture()` is running is explicitly supported and thread-safe.
- **Always Check `err`:** Pass a `char err[BEDROCK_ERRBUF_SIZE]` buffer to every call and log it on any return value other than `BEDROCK_OK` (or `>= 0` for `bedrock_next_packet()`).
- **Clean Shutdown Order:** Stop `bedrock_capture()`, close any `bedrock_writer_t` with `bedrock_writer_close()`, and finally call `bedrock_close(sess)`.

---

## 10. Quick Reference: All `bedrock.h` Functions

| Function | Category | Purpose |
| :--- | :--- | :--- |
| `bedrock_list_interfaces(&list, err, errsz)` | Discovery | Enumerates host interfaces, addresses, and flags. |
| `bedrock_free_interfaces(list)` | Discovery | Frees the list returned by `bedrock_list_interfaces()`. |
| `bedrock_open(iface, &cfg, &sess, err, errsz)` | Session | Opens a live capture/TX session (`cfg == NULL` for defaults). |
| `bedrock_open_file(path, &sess, err, errsz)` | Session | Opens an offline `.pcap` file for replay. |
| `bedrock_close(sess)` | Session | Closes the session and releases all resources. |
| `bedrock_session_datalink_name(sess)` | Session | Returns `"EN10MB"`, `"IEEE802_11_RADIO"`, `"LINUX_SLL"`, etc. |
| `bedrock_set_filter(sess, expr, err, errsz)` | BPF | Compiles & applies BPF against the session's real DLT (atomic rollback). |
| `bedrock_validate_filter(expr, err, errsz)` | BPF | Root-free BPF syntax check (`DLT_EN10MB`). |
| `bedrock_capture(sess, max_pkts, cb, user, err, errsz)` | Capture | Runs callback loop (`0` = until EOF or `bedrock_stop()`). |
| `bedrock_next_packet(sess, &pkt, err, errsz)` | Capture | Synchronously pulls one packet (`1` = packet, `0` = EOF/timeout). |
| `bedrock_stop(sess)` | Capture | Thread-safe / signal-safe break out of `bedrock_capture()`. |
| `bedrock_send_packet(sess, data, len, err, errsz)` | TX | Injects raw bytes onto an open live session. |
| `bedrock_writer_open(sess, path, &w, err, errsz)` | Recording | Opens a `.pcap` writer matching `sess`'s DLT. |
| `bedrock_writer_write(w, &pkt, err, errsz)` | Recording | Appends one `bedrock_packet_t` to the `.pcap` file. |
| `bedrock_writer_close(w)` | Recording | Flushes and closes the `.pcap` writer. |

---

## 11. End-to-End Pattern: Multi-Threaded Capture with Live BPF Swap

In real applications (such as `readwire-http` or a CLI monitor), one thread runs `bedrock_capture()` while a control thread updates the BPF filter or triggers `bedrock_stop()`. Because `bedrock_set_filter()` rolls back atomically on invalid syntax, you can safely accept user-supplied filter expressions without tearing down the live session:

```c
#include "bedrock.h"
#include <pthread.h>
#include <stdio.h>
#include <unistd.h>

typedef struct {
    bedrock_session_t *sess;
    uint64_t seen;
} capture_worker_t;

static void on_live_pkt(const bedrock_packet_t *pkt, void *ud) {
    capture_worker_t *w = (capture_worker_t *)ud;
    w->seen++;
    if ((w->seen % 25) == 0) {
        printf("[worker] %llu packets captured (last=%u B)\n",
               (unsigned long long)w->seen, pkt->captured_len);
    }
}

static void *capture_thread(void *arg) {
    capture_worker_t *w = (capture_worker_t *)arg;
    char err[BEDROCK_ERRBUF_SIZE];
    if (bedrock_capture(w->sess, 0, on_live_pkt, w, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "bedrock_capture ended: %s\n", err);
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
    pthread_t tid;
    pthread_create(&tid, NULL, capture_thread, &worker);

    sleep(2);
    /* Dynamically narrow the filter while capture is running */
    if (bedrock_set_filter(sess, "tcp port 443 or udp port 53", err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Filter update failed (previous filter kept): %s\n", err);
    }

    sleep(3);
    bedrock_stop(sess);
    pthread_join(tid, NULL);

    printf("Total captured: %llu packets\n", (unsigned long long)worker.seen);
    bedrock_close(sess);
    return 0;
}
```

---

## 12. Python Error-Handling & Validation Pattern (`nethat_sdk.py`)

When automating Bedrock through `readwire-http` in Python, always catch `urllib.error.HTTPError` and `urllib.error.URLError` so invalid BPF expressions or missing interfaces produce clean diagnostics instead of unhandled tracebacks:

```python
import json
import urllib.error
import nethat_sdk as rw

def safe_start_capture(source: str, bpf: str = "") -> bool:
    try:
        res = rw.start_capture(source=source, mode="live", bpf=bpf)
        print("Capture started:", res)
        return True
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            err_msg = json.loads(body).get("error", body)
        except json.JSONDecodeError:
            err_msg = body
        print(f"HTTP {exc.code} error starting capture on {source}: {err_msg}")
        return False
    except urllib.error.URLError as exc:
        print(f"Cannot reach readwire-http server: {exc.reason}")
        return False

if __name__ == "__main__":
    safe_start_capture("mon0", "wlan type mgt subtype beacon")
```

---

## 13. Troubleshooting `bedrock.h` Return Values

| Symptom | Likely Cause | Recommended Action |
| :--- | :--- | :--- |
| `bedrock_open()` fails with `Operation not permitted` | Process lacks `CAP_NET_RAW` / `CAP_NET_ADMIN`. | Grant capabilities (`setcap`) or run with `sudo`. |
| `bedrock_open_file()` fails on a valid-looking file | File is `.pcapng` with incompatible options or truncated header. | Convert or re-save as standard `.pcap` using `bedrock_writer_*`. |
| `bedrock_set_filter()` rejects a valid `wlan` filter | Session was opened on `EN10MB` instead of `IEEE802_11_RADIO`. | Check `bedrock_session_datalink_name(sess)` before applying 802.11 BPF rules. |
| `bedrock_next_packet()` returns `0` repeatedly | Live interface is idle or read timeout expired with no traffic. | Verify interface is `UP`, or loop while checking your own stop flag. |
| `bedrock_send_packet()` fails with `Message too long` | Frame exceeds interface MTU (for example, `> 1514` B on standard Ethernet). | Keep Ethernet frames within MTU or enable jumbo frames if supported. |
