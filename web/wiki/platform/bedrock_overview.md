# Bedrock Overview & Zero-Decoder Design

**Bedrock** (`github.com/readwire/Bedrock`) is Readwire's pure C11 **packet capture, BPF filtering, PCAP recording, interface discovery, and raw frame transmission** library built on top of `libpcap`. If you think of Readwire as a two-part engine, Bedrock is the **muscle** that moves raw bytes cleanly between network hardware (or `.pcap` files) and memory, while Trail is the **brain** that decodes and synthesizes what those bytes mean.

> **Core Philosophy:** Bedrock **never** decodes packet payloads and **never** `#include`s Trail (`bedcode.h` or `bedins.h`). It only moves raw `const uint8_t *data` buffers, timestamps, lengths, and datalink metadata cleanly between network interfaces, `.pcap` files, and your application.

---

## Why Strict Separation of Concerns Matters

In many packet-capture tools, capture logic and protocol dissection are tangled together in the same source files. That coupling creates three real-world problems:

1. **Privilege Creep:** Packet capture on Linux requires elevated privileges (`CAP_NET_RAW` and `CAP_NET_ADMIN`, or root), whereas protocol parsing does not. Keeping Bedrock strictly focused on I/O means you can run Trail's parser in an unprivileged process, sandbox, or unit test without ever touching `libpcap` or raw sockets.
2. **Link-Layer Independence:** Whether a packet arrives from a live Wi-Fi monitor interface (`mon0`), a wired Ethernet port (`eth0`), a virtual `veth` pair, or an archived `.pcap` file on disk, Bedrock hands your application the exact same `bedrock_packet_t` structure.
3. **Zero Recompilation for Protocols:** Because Bedrock has no knowledge of protocol internals, adding a new `.trs` protocol to Trail never requires touching, recompiling, or relinking Bedrock.
4. **Header & ABI Isolation:** Callers who include `bedrock.h` never pull in `<pcap/pcap.h>` or `<sys/socket.h>`. All `libpcap` handles and OS types live strictly inside `src/internal/bedrock_internal.h`.

```
+-------------------------------------------------------------------+
|                        Your Application /                         |
|                  readwire-http / nethat_bridge.c                  |
+-------------------------------+-----------------------------------+
                                |
          raw bytes + DLT       |       decoded tree / synthesized bytes
                                v
+-------------------------------+-----------------------------------+
|  Bedrock (libbedrock + libpcap)  |  Trail (libbedcode, zero-deps) |
|  - bedrock_open / open_file      |  - bedcode_decode()            |
|  - bedrock_set_filter (BPF)      |  - bedins_parse_packet()       |
|  - bedrock_capture / next        |  - bedins_parse_to_json()      |
|  - bedrock_writer_* (.pcap)      |  - bedins_build_packet()       |
|  - bedrock_send()                |                                |
+----------------------------------+--------------------------------+
```

---

## Architecture & Source Layout

Bedrock is organized into small, single-purpose C11 translation units under `bedrock/src/`, backed by a single public header (`bedrock/include/bedrock.h`) and one internal header (`bedrock/src/internal/bedrock_internal.h`).

| Directory / File | Responsibility | Public Entry Points |
| :--- | :--- | :--- |
| `include/bedrock.h` | Complete public C11 API, enums, structs, and doc comments | All public symbols |
| `src/internal/bedrock_internal.h` | Concrete `struct bedrock_session` & `struct bedrock_writer`, `_DEFAULT_SOURCE` for `<pcap/pcap.h>` | Internal only |
| `src/internal/error.c` | Safe `snprintf()` error formatting and status-to-string mapping | `bedrock_strerror()` |
| `src/internal/string.c` | Portable C11 heap string duplication (`bedrock_dup_string()`) | Internal only |
| `src/session/config.c` | Default live-capture configuration constructor | `bedrock_config_default()` |
| `src/session/open_live.c` | Live NIC session creation via `pcap_create()` / `pcap_activate()` | `bedrock_open()` |
| `src/session/open_file.c` | Offline `.pcap` file reader via `pcap_open_offline()` | `bedrock_open_file()` |
| `src/session/info.c` | Read-only accessors for interface, DLT name, and active filter | `bedrock_session_iface()`, `bedrock_session_datalink_name()`, `bedrock_session_filter()` |
| `src/session/close.c` | NULL-safe teardown of handles and owned strings | `bedrock_close()` |
| `src/interfaces/list.c` | Two-pass interface & address enumeration via `pcap_findalldevs()` | `bedrock_list_interfaces()` |
| `src/interfaces/format_addr.c` | `AF_INET` / `AF_INET6` formatting via `inet_ntop()` | Internal only |
| `src/interfaces/free.c` | Deep cleanup and reset of `bedrock_iface_list_t` | `bedrock_free_interfaces()` |
| `src/capture/loop.c` | Callback-based blocking capture loop & loop interruption | `bedrock_capture()`, `bedrock_stop()` |
| `src/capture/next.c` | Pull-style single-packet reader (`pcap_next_ex()`) | `bedrock_next()` |
| `src/capture/packet.c` | Zero-copy conversion from `struct pcap_pkthdr` to `bedrock_packet_t` | Internal only |
| `src/capture/send.c` | Raw link-layer frame transmission (`pcap_inject()`) | `bedrock_send()` |
| `src/filter/compile.c` | Shared BPF compiler wrapper (`pcap_compile()` with `optimize=1`) | Internal only |
| `src/filter/apply.c` | Atomic DLT-aware BPF attachment with rollback on error | `bedrock_set_filter()` |
| `src/filter/validate.c` | Privilege-free BPF syntax checking via `pcap_open_dead(DLT_EN10MB, ...)` | `bedrock_validate_filter()` |
| `src/writer/open.c` | Opens `.pcap` output bound to a session's DLT and snaplen | `bedrock_writer_open()` |
| `src/writer/write.c` | Appends `bedrock_packet_t` records and checks `ferror()` | `bedrock_writer_write()` |
| `src/writer/close.c` | Flushes and closes `pcap_dumper_t` | `bedrock_writer_close()` |

> **Note:** Notice how `bedrock_internal.h` defines `_DEFAULT_SOURCE` before including `<pcap/pcap.h>`. That ensures BSD/POSIX typedefs such as `u_char`, `u_int`, and `u_short` remain visible even when Bedrock is compiled with strict `-std=c11` flags.

---

## Core Opaque Handles & Public Data Types

Bedrock keeps its internal `libpcap` pointers hidden behind two opaque handle types and a small set of plain C structs.

### Opaque Handles

- **`bedrock_session_t`** (`typedef struct bedrock_session bedrock_session_t`): Represents either a live capture/injection handle opened with `bedrock_open()` or an offline `.pcap` replay handle opened with `bedrock_open_file()`. Internally it holds `pcap_t *handle`, heap-owned `iface_name` and `active_filter` strings, the cached integer `datalink`, and an `is_offline` flag.
- **`bedrock_writer_t`** (`typedef struct bedrock_writer bedrock_writer_t`): Wraps a `pcap_dumper_t *dumper` bound to an open session's datalink type and snaplen. Created with `bedrock_writer_open()` and closed with `bedrock_writer_close()`.

### Configuration & Packet Structures

| Type | Fields | Ownership & Lifetime |
| :--- | :--- | :--- |
| `bedrock_config_t` | `int snaplen` (65535), `int promiscuous` (1), `int timeout_ms` (1000) | Value struct; pass `NULL` to `bedrock_open()` for `bedrock_config_default()`. |
| `bedrock_packet_t` | `uint64_t timestamp_us`, `uint32_t captured_len`, `uint32_t wire_len`, `const uint8_t *data` | `data` is **borrowed** from `libpcap`'s ring buffer or file buffer. Copy it if you need it after the callback returns or after the next `bedrock_next()` / `bedrock_close()` call. |
| `bedrock_packet_cb` | `void (*)(const bedrock_packet_t *packet, void *user_data)` | Invoked synchronously for each packet inside `bedrock_capture()`. |
| `bedrock_iface_t` | `char *name`, `char *description`, `char **addresses`, `size_t address_count`, `int is_loopback`, `int is_up`, `int is_running` | Heap-allocated inside `bedrock_iface_list_t`. |
| `bedrock_iface_list_t` | `bedrock_iface_t *items`, `size_t count` | Caller owns via `bedrock_list_interfaces()` and must free with `bedrock_free_interfaces()`. |

---

## Unified Error Handling Model

Every fallible Bedrock function follows the same convention:

1. It returns a `bedrock_status_t` enum value.
2. It accepts an optional `char *errbuf` and `size_t errbuf_size` (typically sized to `BEDROCK_ERRBUF_SIZE`, which is `256` bytes). Passing `NULL` and `0` is explicitly allowed if you only care about the status code.
3. On error, `bedrock_write_err()` writes a NUL-terminated message via `snprintf()`, preventing buffer overflows.

| Enum Constant | Value | `bedrock_strerror()` Label | Typical Cause |
| :--- | :---: | :--- | :--- |
| `BEDROCK_EOF` | `2` | `"end of stream"` | `bedrock_next()` hit `.pcap` EOF or was stopped via `bedrock_stop()` (`PCAP_ERROR_BREAK`). |
| `BEDROCK_TIMEOUT` | `1` | `"timeout"` | `bedrock_next()` waited `timeout_ms` with no packet arriving. |
| `BEDROCK_OK` | `0` | `"ok"` | Operation succeeded. |
| `BEDROCK_ERR_INVALID_ARG` | `-1` | `"invalid argument"` | `NULL` pointer, empty interface/path, `snaplen <= 0`, `timeout_ms < 0`, or `bedrock_send()` on an offline session. |
| `BEDROCK_ERR_NOMEM` | `-2` | `"out of memory"` | `calloc()` or `bedrock_dup_string()` failed. |
| `BEDROCK_ERR_PCAP` | `-3` | `"libpcap error"` | Generic `libpcap` failure, `ferror()` on writer, or short `pcap_inject()`. |
| `BEDROCK_ERR_NOT_FOUND` | `-4` | `"resource not found"` | `PCAP_ERROR_NO_SUCH_DEVICE` on live open, or `ENOENT` on `bedrock_open_file()`. |
| `BEDROCK_ERR_PERMISSION` | `-5` | `"permission denied"` | `PCAP_ERROR_PERM_DENIED` on live open, or `EACCES`/`EPERM` on `bedrock_open_file()`. |
| `BEDROCK_ERR_FILTER` | `-6` | `"invalid filter expression"` | `pcap_compile()` or `pcap_setfilter()` rejected the BPF expression. |

> **Tip:** Notice that positive return values (`BEDROCK_TIMEOUT = 1`, `BEDROCK_EOF = 2`) are **non-fatal control-flow states** in `bedrock_next()`, not errors. Only negative values indicate failures.

---

## Key Capabilities of Bedrock

### 1. Unified Live & Offline Capture

Bedrock exposes the exact same callback loop (`bedrock_capture()`) and synchronous pull API (`bedrock_next()`) whether you open a live NIC with `bedrock_open("mon0", ...)` or an offline capture file with `bedrock_open_file("trace.pcap", ...)`.

Internally, `bedrock_open_file()` allocates the exact same `struct bedrock_session`, caches `pcap_datalink(handle)`, stores the file path in `session->iface_name`, and sets `session->is_offline = 1`. Any analyzer, logger, or C pipeline you write works identically on live RF traffic and recorded `.pcap` test fixtures without changing a single line of capture code.

### 2. DLT-Aware Atomic BPF Filtering

Berkeley Packet Filters (BPF) depend heavily on the session's **datalink type (DLT)**. For example, a filter like `wlan type mgt subtype beacon` is valid on an `IEEE802_11_RADIO` (`mon0`) interface, while `tcp port 443` compiles to different bytecode offsets on `EN10MB` (`eth0`) versus `IEEE802_11_RADIO`.

Bedrock solves two common BPF headaches:

- **Real-DLT Atomic Compilation (`bedrock_set_filter()`):** Bedrock duplicates your filter string and compiles it against the active session's real `pcap_t *` handle before touching the installed filter. If `pcap_compile()` or `pcap_setfilter()` fails, Bedrock frees the temporary `bpf_program` and leaves your previously active filter intact.
- **Root-Free Syntax Checking (`bedrock_validate_filter()`):** You can validate BPF expressions from unprivileged UI processes or CLI tools without opening a live NIC or holding `CAP_NET_RAW`. Internally, `bedrock_validate_filter()` opens a `pcap_open_dead(DLT_EN10MB, BEDROCK_DEFAULT_SNAPLEN)` handle, compiles the expression, and immediately closes it.

### 3. Lossless Disk-Backed PCAP Recording (`bedrock_writer_*`)

High-throughput captures (such as busy 2.4 GHz / 5 GHz monitor channels or gigabit Ethernet bursts) can easily outpace a UI ring buffer. Bedrock provides `bedrock_writer_open()`, `bedrock_writer_write()`, and `bedrock_writer_close()` to stream every captured `bedrock_packet_t` straight to a standard `.pcap` file matching the session's exact datalink type and snaplen.

In `readwire-http`, this powers **Capture & Paging**: the web UI displays a responsive 50-row live tail while Bedrock records 100% of packets to disk so you can page back with **Prev 50** / **Next 50** without losing a single frame.

### 4. Raw Frame Injection (`bedrock_send`)

Any open live `bedrock_session_t` can transmit raw wire bytes via `bedrock_send()`. Bedrock verifies that the session is live (`!session->is_offline`) and that `data != NULL && len > 0`, then hands the exact byte buffer to `pcap_inject()`. If `pcap_inject()` returns fewer than `len` bytes, Bedrock reports `BEDROCK_ERR_PCAP` with a `"short packet inject"` message.

- On **Ethernet (`EN10MB`)**, your buffer starts at the 14-byte Ethernet II header (Destination MAC, Source MAC, EtherType).
- On **Wi-Fi Monitor Mode (`IEEE802_11_RADIO`)**, your buffer starts with a minimal TX Radiotap header followed by the 802.11 MAC header and payload; the radio hardware appends the 4-byte FCS automatically.

### 5. Host Interface Discovery (`bedrock_list_interfaces`)

Bedrock enumerates host network interfaces via `pcap_findalldevs()` along with their formatted IPv4/IPv6 addresses (`inet_ntop()`), descriptions, and link flags (`is_loopback`, `is_up`, `is_running`), freeing the entire structure cleanly with `bedrock_free_interfaces()`.

---

## Understanding Datalink Types (DLTs) in Readwire

Choosing the right interface and understanding its DLT is the single most important step before capturing or filtering packets:

| Datalink Name | Typical Interfaces | Frame Starts With | Notes |
| :--- | :--- | :--- | :--- |
| `EN10MB` | `eth0`, `enp3s0`, `wlp1s0`, `dummy0`, `veth0` | 14-byte Ethernet II header | Standard wired or managed-Wi-Fi capture. The kernel strips 802.11 headers on managed Wi-Fi. |
| `IEEE802_11_RADIO` | `mon0`, `wlan0mon` | Variable Radiotap header + 802.11 MAC | Raw Wi-Fi airwaves capture. Required for Beacons, Probes, Auth, Deauth, RTS/CTS, and Custom OTA. |
| `LINUX_SLL` | `any` | 16-byte Linux cooked header | Captures across all host interfaces simultaneously (read-only; cannot inject on `any`). |
| `NULL` / `LOOP` | `lo` (BSD/macOS) | 4-byte family header | On Linux `lo` usually reports `EN10MB`; on BSD/macOS it reports `NULL`. |

> **Tip:** To query the active session's DLT in C, call `bedrock_session_datalink_name(sess)` and pass that string straight into Trail's `bedcode_link_from_name()` or `bedins_parse_packet()`. That guarantees Bedrock and Trail always agree on how to interpret byte `0`.

---

## Permissions, Capabilities & Root-Free Operations

On Linux, opening a live interface for raw capture or injection requires `CAP_NET_RAW` and `CAP_NET_ADMIN` (for example, via `setcap cap_net_raw,cap_net_admin=eip` on the server binary, or running with `sudo`). If those capabilities are missing, `bedrock_open()` catches `PCAP_ERROR_PERM_DENIED` from `pcap_activate()` and returns `BEDROCK_ERR_PERMISSION`.

However, several Bedrock operations work **without root or capabilities**:

- `bedrock_open_file()` — Reading `.pcap` files from disk (subject to normal POSIX file permissions).
- `bedrock_validate_filter()` — Checking BPF syntax via `pcap_open_dead()` without opening a NIC.
- `bedrock_writer_open()` / `bedrock_writer_write()` / `bedrock_writer_close()` — Writing `.pcap` files to user-writable paths (when paired with an offline session, e.g. for filtered `.pcap` splitting).
- `bedrock_list_interfaces()` — On modern Linux kernels, `pcap_findalldevs()` often succeeds without root, though some virtual/monitor interfaces may only be capture-ready with `CAP_NET_RAW`.

---

## Complete C11 Walkthrough: Capture, Record & Decode

Here is a complete, self-contained C11 program demonstrating interface discovery, live capture, atomic BPF filtering, disk recording, and clean shutdown using exact `bedrock.h` signatures:

```c
#include "bedrock.h"
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>

static bedrock_session_t *g_session = NULL;

static void handle_sigint(int sig) {
    (void)sig;
    /* bedrock_stop() calls pcap_breakloop(), which is safe from a signal handler. */
    bedrock_stop(g_session);
}

typedef struct {
    bedrock_writer_t *writer;
    const char *dlt_name;
    uint64_t count;
} capture_ctx_t;

static void on_packet(const bedrock_packet_t *pkt, void *user_data) {
    capture_ctx_t *ctx = (capture_ctx_t *)user_data;
    char err[BEDROCK_ERRBUF_SIZE];

    ctx->count++;
    printf("[#%llu] dlt=%s ts=%llu us cap=%u wire=%u\n",
           (unsigned long long)ctx->count,
           ctx->dlt_name,
           (unsigned long long)pkt->timestamp_us,
           pkt->captured_len,
           pkt->wire_len);

    if (ctx->writer != NULL) {
        if (bedrock_writer_write(ctx->writer, pkt, err, sizeof(err)) != BEDROCK_OK) {
            fprintf(stderr, "writer error: %s\n", err);
        }
    }
}

int main(int argc, char **argv) {
    const char *iface = (argc > 1) ? argv[1] : "eth0";
    const char *bpf   = (argc > 2) ? argv[2] : "";
    char err[BEDROCK_ERRBUF_SIZE];

    bedrock_config_t cfg = bedrock_config_default();
    cfg.timeout_ms = 500; /* Wake up every 500ms so Ctrl+C feels instant */

    bedrock_status_t st = bedrock_open(iface, &cfg, &g_session, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "bedrock_open(%s) failed [%s]: %s\n",
                iface, bedrock_strerror(st), err);
        return 1;
    }

    printf("Opened %s (DLT: %s)\n",
           bedrock_session_iface(g_session),
           bedrock_session_datalink_name(g_session));

    if (bpf[0] != '\0') {
        st = bedrock_set_filter(g_session, bpf, err, sizeof(err));
        if (st != BEDROCK_OK) {
            fprintf(stderr, "bedrock_set_filter(%s) failed: %s\n", bpf, err);
            bedrock_close(g_session);
            return 1;
        }
        printf("Active filter: %s\n", bedrock_session_filter(g_session));
    }

    bedrock_writer_t *writer = NULL;
    if (bedrock_writer_open(g_session, "/tmp/capture.pcap", &writer, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Warning: could not open /tmp/capture.pcap: %s\n", err);
    }

    signal(SIGINT, handle_sigint);

    capture_ctx_t ctx = {
        .writer = writer,
        .dlt_name = bedrock_session_datalink_name(g_session),
        .count = 0,
    };

    /* max_packets = 0 runs continuously until bedrock_stop() is called. */
    st = bedrock_capture(g_session, 0, on_packet, &ctx, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "bedrock_capture failed: %s\n", err);
    }

    bedrock_writer_close(writer);
    bedrock_close(g_session);
    g_session = NULL;

    printf("Captured %llu packets.\n", (unsigned long long)ctx.count);
    return 0;
}
```

Compile and link against `libbedrock` and `libpcap`:

```bash
cc -std=c11 -O2 -Wall -Wextra capture_demo.c -lbedrock -lpcap -o capture_demo
```

---

## Architecture Deep Dive: How `readwire-http` Uses Bedrock

Inside `readwire-http`, Bedrock is the sole component that touches `libpcap`, network sockets, and `.pcap` files on disk:

1. **Background Capture Thread:** Runs `bedrock_capture(sess, 0, ...)` on a dedicated worker thread. On every incoming packet, it writes the raw frame to a `bedrock_writer_t` `.pcap` file on disk first—guaranteeing zero packet loss even if the browser UI is slow or disconnected—and then hands the borrowed `bedrock_packet_t` bytes to Trail to produce a compact decoded summary for the SSE broadcast queue.
2. **Thread-Safe Stop & Filter Updates:** When you click **Stop** in the Ribbon or type a new BPF filter, the HTTP handler thread calls `bedrock_set_filter()` (which atomically rolls back if invalid) or `bedrock_stop()` (`pcap_breakloop()`) to break out of `bedrock_capture()`.
3. **Disk-Backed Paging:** When you click **Prev 50** in the Capture view, the server opens the recorded `.pcap` via `bedrock_open_file()`, steps through packets with `bedrock_next()`, decodes the requested 50-packet window with Trail, and returns JSON—so the browser never has to hold hundreds of thousands of packets in JavaScript memory.
4. **Raw TX Guardrails:** When you click **Send Once** or start an injection job, `readwire-http` validates your interface state (`UP`/`DOWN`, monitor mode, channel) and hands the synthesized bytes from Trail to `bedrock_send()`.

---

## BPF Filter Cheat Sheet by Datalink Type

Because Bedrock compiles BPF expressions against the session's real DLT, knowing which expressions belong to `EN10MB` versus `IEEE802_11_RADIO` saves hours of trial and error:

| Goal | `EN10MB` (Ethernet / Managed Wi-Fi) | `IEEE802_11_RADIO` (`mon0` Monitor Mode) |
| :--- | :--- | :--- |
| **Match specific MAC** | `ether host 02:ca:fe:ba:be:01` | `wlan host 02:ca:fe:ba:be:01` |
| **Match Beacons only** | *(Not visible on `EN10MB`)* | `wlan type mgt subtype beacon` |
| **Match Probe Requests** | *(Not visible on `EN10MB`)* | `wlan type mgt subtype probe-req` |
| **Match Auth & Deauth** | *(Not visible on `EN10MB`)* | `wlan type mgt subtype auth or wlan type mgt subtype deauth` |
| **Match EAPOL (WPA2 4-Way)** | `ether proto 0x888e` | `ether proto 0x888e` (works over 802.11 Data too) |
| **Match ARP / ICMP** | `arp or icmp` | `arp or icmp` |
| **Match TCP/UDP port** | `tcp port 443 or udp port 53` | `tcp port 443 or udp port 53` |

> **Warning:** `bedrock_validate_filter()` validates against `DLT_EN10MB` (`pcap_open_dead(DLT_EN10MB, ...)`), so 802.11-specific keywords like `wlan type mgt subtype beacon` will be rejected by `bedrock_validate_filter()` even though they succeed in `bedrock_set_filter()` on a `mon0` (`IEEE802_11_RADIO`) session.

---

## Virtual Interfaces for Root-Safe & Hardware-Free Labs

You do not need physical Wi-Fi dongles or Ethernet switches to test Bedrock:

- **`dummy` Interface:** Ideal for testing raw L2 injection (`bedrock_send()`) and capture (`bedrock_open()`) on a single machine without touching your real LAN.
- **`veth` Pair (`veth0` <-> `veth1`):** Acts like a virtual Ethernet crossover cable. Inject frames into `veth0` with `bedrock_send()` and capture them on `veth1` with `bedrock_capture()` or `bedrock_next()`.
- **`mac80211_hwsim` + `monitor`:** Simulates multiple 802.11 radios in the Linux kernel so you can test `IEEE802_11_RADIO` Beacons, Probe Requests, and `CustomMeshBeacon` OTA frames completely offline.

---

## Troubleshooting Bedrock

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **`bedrock_open` returns `BEDROCK_ERR_PERMISSION`** | Binary lacks `CAP_NET_RAW` / `CAP_NET_ADMIN`. | Run with `sudo` or grant capabilities (`setcap cap_net_raw,cap_net_admin=eip`). |
| **`bedrock_open` returns `BEDROCK_ERR_NOT_FOUND`** | Interface name does not exist or was unplugged. | Enumerate valid names with `bedrock_list_interfaces()`. |
| **`bedrock_set_filter` rejects `wlan ...`** | Interface is `EN10MB` (e.g., `wlp1s0` or `eth0`), not monitor mode. | Use a monitor-mode interface (`mon0`) with `IEEE802_11_RADIO` DLT. |
| **Capture succeeds but 0 packets arrive** | Interface is `DOWN` or `mon0` is on the wrong Wi-Fi channel. | Check `is_up` / `is_running`, bring interface `UP`, and tune `mon0` to the target channel. |
| **`bedrock_send` fails on `any` or offline session** | `any` (`LINUX_SLL`) does not support TX; offline sessions reject `bedrock_send()` with `BEDROCK_ERR_INVALID_ARG`. | Open a concrete live interface (`eth0`, `mon0`, `veth0`) for injection. |

---

## Further Reading in the Platform Wiki

- **Bedrock Sessions & Interface Discovery** (`bedrock_sessions.md`) — Deep dive into `bedrock_open()`, `bedrock_open_file()`, `bedrock_config_t`, `bedrock_close()`, and `bedrock_list_interfaces()`.
- **Bedrock Capture Loop & Packet Lifecycle** (`bedrock_capture_loop.md`) — How `bedrock_capture()`, `bedrock_next()`, `bedrock_stop()`, `bedrock_packet_t`, and `libpcap` ring buffers work.
- **Bedrock BPF Filters & DLT Pitfalls** (`bedrock_bpf_filters.md`) — Deep dive into `bedrock_validate_filter()`, `bedrock_set_filter()`, live hot-swapping, and DLT-specific BPF rules.
- **Bedrock C API Reference** (`bedrock_api.md`) — Concise signature reference for `bedrock.h`.
