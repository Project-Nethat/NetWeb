# Bedrock BPF Filters & DLT Pitfalls

Berkeley Packet Filters (BPF) let the kernel (for live sessions) or `libpcap` (for offline `.pcap` files) discard unwanted packets **before** they ever reach your application callback. Used well, BPF keeps CPU usage low and prevents ring-buffer drops on busy links. Used carelessly, a subtle datalink mismatch or non-atomic filter swap can silently drop traffic or break an active capture.

This page documents Bedrock's filtering subsystem in detail, covering:

- `src/filter/compile.c` (`bedrock_compile_bpf()`)
- `src/filter/apply.c` (`bedrock_set_filter()`)
- `src/filter/validate.c` (`bedrock_validate_filter()`)
- DLT-aware BPF syntax pitfalls (`EN10MB` vs `IEEE802_11_RADIO` vs `LINUX_SLL`)
- Live hot-swapping and atomic rollback guarantees

---

## How Bedrock Compiles BPF Expressions (`compile.c`)

Both `bedrock_set_filter()` and `bedrock_validate_filter()` delegate compilation to the internal helper `bedrock_compile_bpf()` in `src/filter/compile.c`:

```c
bedrock_status_t bedrock_compile_bpf(pcap_t *handle,
                                     const char *filter_expr,
                                     bpf_u_int32 netmask,
                                     struct bpf_program *out_prog,
                                     char *errbuf,
                                     size_t errbuf_size) {
    if (pcap_compile(handle, out_prog, filter_expr, 1, netmask) == -1) {
        bedrock_write_err(errbuf, errbuf_size, pcap_geterr(handle));
        return BEDROCK_ERR_FILTER;
    }
    return BEDROCK_OK;
}
```

Three important details happen here:

1. **Optimizer Always Enabled (`optimize = 1`):** `libpcap`'s BPF optimizer simplifies redundant branches and constant loads before producing BPF bytecode (`struct bpf_program`).
2. **Datalink-Specific Compilation:** `pcap_compile()` inspects `pcap_datalink(handle)` to compute exact byte offsets for headers. An expression like `tcp port 80` compiles into completely different BPF instructions on `DLT_EN10MB` (14-byte Ethernet header) than on `DLT_IEEE802_11_RADIO` (variable Radiotap + 802.11 MAC header).
3. **Structured Error Reporting:** Any syntax error or unsupported keyword for the handle's DLT returns `BEDROCK_ERR_FILTER` (`-6`) with `pcap_geterr(handle)` copied into `errbuf`.
4. **Live vs. Offline Evaluation:** On a live Linux session, `pcap_setfilter()` pushes the compiled `struct bpf_program` into the kernel socket via `SO_ATTACH_FILTER` so unwanted packets are dropped before ever entering the `mmap()` ring buffer. On an offline `.pcap` session (`bedrock_open_file()`), `libpcap` evaluates the exact same compiled BPF program in user space inside `pcap_loop()` / `pcap_next_ex()` so offline filtering matches live capture behavior.
5. **Memory Lifecycle:** `struct bpf_program` owns heap-allocated BPF instructions (`bf_insns`). Both `apply.c` and `validate.c` always release `out_prog` via `pcap_freecode(&prog)` as soon as `pcap_setfilter()` (or validation) finishes, preventing memory leaks even when filters are hot-swapped hundreds of times.

---

## Applying & Hot-Swapping Filters (`apply.c`)

```c
bedrock_status_t bedrock_set_filter(bedrock_session_t *session,
                                    const char *filter_expr,
                                    char *errbuf,
                                    size_t errbuf_size);
```

`bedrock_set_filter()` attaches a BPF expression to an already-open `bedrock_session_t *` (either live or offline). You can call it right after `bedrock_open()` / `bedrock_open_file()`, or **hot-swap** it while a capture is running.

### Step-by-Step Atomic Rollback in `apply.c`

1. **Argument Validation:** Rejects `NULL` `session`, `NULL` `session->handle`, or `NULL` `filter_expr` with `BEDROCK_ERR_INVALID_ARG`.
2. **Netmask Lookup (Live Only):**
   - For live sessions (`!session->is_offline`), `apply.c` calls `pcap_lookupnet(session->iface_name, &net, &mask, lookup_err)`.
   - If `pcap_lookupnet()` fails (which is normal for interfaces with no IPv4 address, such as `mon0` or `dummy0`), `mask` falls back to `PCAP_NETMASK_UNKNOWN`.
   - For offline sessions (`session->is_offline == 1`), `pcap_lookupnet()` is skipped and `mask` is `PCAP_NETMASK_UNKNOWN`.
3. **Pre-Duplicate Filter String:** If `filter_expr[0] != '\0'`, `apply.c` calls `bedrock_dup_string(filter_expr)` **before** touching `libpcap`. If `malloc()` fails, `session->active_filter` is untouched and `BEDROCK_ERR_NOMEM` is returned.
4. **Compile Against Real Session Handle:** Calls `bedrock_compile_bpf(session->handle, filter_expr, mask, &prog, errbuf, errbuf_size)`. If compilation fails, `new_filter` is freed, `session->active_filter` and the installed kernel filter remain **completely unchanged**, and `BEDROCK_ERR_FILTER` is returned.
5. **Attach & Free Temporary Bytecode:** Calls `pcap_setfilter(session->handle, &prog)`. On failure, frees `prog` and `new_filter` and returns `BEDROCK_ERR_FILTER`. On success, `pcap_freecode(&prog)` frees the temporary user-space bytecode (because `libpcap` copies it into the kernel/offline reader), frees the old `session->active_filter`, and assigns `session->active_filter = new_filter`.

### Clearing an Active Filter

To remove an active filter and resume capturing all packets, pass an empty string `""`:

```c
bedrock_set_filter(session, "", err, sizeof(err));
```

Because `filter_expr[0] == '\0'`, `new_filter` stays `NULL`. `pcap_compile()` compiles `""` into a match-all BPF program, `pcap_setfilter()` installs it, and `bedrock_session_filter(session)` returns `NULL` again.

---

## Privilege-Free Validation (`validate.c`)

```c
bedrock_status_t bedrock_validate_filter(const char *filter_expr,
                                         char *errbuf,
                                         size_t errbuf_size);
```

In web backends, GUIs, or CLI pre-flight checks, you often want to validate a user's BPF string *before* spawning a privileged capture or opening a NIC. `bedrock_validate_filter()` does this without `CAP_NET_RAW` or an open session:

1. Rejects `NULL` `filter_expr` with `BEDROCK_ERR_INVALID_ARG`.
2. Creates an in-memory dummy handle via `pcap_open_dead(DLT_EN10MB, BEDROCK_DEFAULT_SNAPLEN)`.
3. Calls `bedrock_compile_bpf(dead, filter_expr, PCAP_NETMASK_UNKNOWN, &prog, errbuf, errbuf_size)`.
4. If compilation succeeds, frees `prog` with `pcap_freecode(&prog)`.
5. Always closes `dead` with `pcap_close(dead)` and returns `st`.

> **Warning:** Because `bedrock_validate_filter()` uses `DLT_EN10MB` (`pcap_open_dead(DLT_EN10MB, ...)`), it validates Ethernet/IP/TCP/UDP syntax, **not** 802.11 monitor-mode syntax. Expressions like `wlan type mgt subtype beacon` will fail `bedrock_validate_filter()` with `"not a valid wlan link-layer"` even though they are completely valid in `bedrock_set_filter()` on an `IEEE802_11_RADIO` (`mon0`) session!

---

## DLT-Aware BPF Syntax Pitfalls

Most BPF surprises happen because the same expression means different things—or fails to compile—depending on the session's `bedrock_session_datalink_name()`.

### 1. `wlan` Keywords Require `IEEE802_11_RADIO` (or `IEEE802_11`)

- On **`mon0` (`IEEE802_11_RADIO`)**: `wlan type mgt subtype beacon`, `wlan addr2 02:ca:fe:ba:be:01`, and `wlan host ...` work as expected.
- On **`eth0` or `wlp1s0` (`EN10MB`)**: Any `wlan ...` primitive fails `pcap_compile()` with `BEDROCK_ERR_FILTER`. Even on a managed Wi-Fi interface (`wlp1s0`), the Linux kernel strips 802.11 headers before delivering frames to `AF_PACKET`, so `libpcap` sees `EN10MB` Ethernet II frames.

### 2. `ether` vs `wlan` Addressing

| Goal | `EN10MB` (`eth0`, `veth0`) | `IEEE802_11_RADIO` (`mon0`) | `LINUX_SLL` (`any`) |
| :--- | :--- | :--- | :--- |
| Match MAC address | `ether host aa:bb:cc:dd:ee:ff` | `wlan host aa:bb:cc:dd:ee:ff` | *(Not supported; `LINUX_SLL` has no standard `ether` header)* |
| Match EtherType | `ether proto 0x888e` | `ether proto 0x888e` (matches LLC/SNAP inside 802.11 Data) | `ether proto 0x888e` |
| Match IPv4 / TCP | `tcp port 443` | `tcp port 443` (follows Radiotap + 802.11 + LLC/SNAP) | `tcp port 443` |

### 3. `ip broadcast` Requires a Known Netmask

`ip broadcast` needs the interface's IPv4 subnet mask to distinguish directed broadcasts (such as `192.168.1.255`) from unicast addresses.

- On a live IPv4 interface (`eth0`), `apply.c` obtains the netmask via `pcap_lookupnet()`, so `ip broadcast` works.
- On an offline `.pcap` file (`session->is_offline == 1`), an interface without an IPv4 address (`mon0`), or `bedrock_validate_filter()`, `netmask` is `PCAP_NETMASK_UNKNOWN`. Compiling `ip broadcast` or `ip multicast` with `PCAP_NETMASK_UNKNOWN` fails `pcap_compile()` with `BEDROCK_ERR_FILTER` (`"netmask not known"`). Use `ether broadcast` or `ip dst 255.255.255.255` instead when portability across offline/monitor sessions matters.

### 4. VLAN (802.1Q) Tag Offset Shifts

On `EN10MB`, standard `tcp port 80` assumes an untagged 14-byte Ethernet header. If your trunk port carries 802.1Q VLAN tags (4 extra bytes), `tcp port 80` alone will **miss** VLAN-tagged packets! Write:

```text
(tcp port 80) or (vlan and tcp port 80)
```

Note that `vlan` in BPF advances the internal offset pointer for subsequent terms in the expression, so `vlan` must appear *before* `tcp port 80`.

### 5. Empty String `""` vs `NULL`

- Passing `""` to `bedrock_set_filter()` is **valid** and clears the active filter (installing a match-all program and setting `bedrock_session_filter(session)` to `NULL`).
- Passing `NULL` to `bedrock_set_filter()` or `bedrock_validate_filter()` is **invalid** and returns `BEDROCK_ERR_INVALID_ARG`.

---

## DLT-by-DLT BPF Reference & Common Expressions

Use this reference when writing filters for Ethernet, Wi-Fi monitor mode, or Linux `any` captures:

| Protocol / Goal | `EN10MB` (`eth0`, `veth0`) | `IEEE802_11_RADIO` (`mon0`) | Notes |
| :--- | :--- | :--- | :--- |
| **802.11 Beacons** | *(N/A)* | `wlan type mgt subtype beacon` | Management frames are only visible in monitor mode. |
| **802.11 Probe Req / Resp** | *(N/A)* | `wlan type mgt subtype probe-req or wlan type mgt subtype probe-resp` | Useful for scanning client SSIDs and AP responses. |
| **802.11 Deauth / Disassoc** | *(N/A)* | `wlan type mgt subtype deauth or wlan type mgt subtype disassoc` | Useful for detecting disconnect/deauth bursts. |
| **802.11 Control (RTS/CTS/ACK)** | *(N/A)* | `wlan type ctl` | High volume; combine with `wlan addr1` or `wlan addr2`. |
| **Specific Transmitter MAC** | `ether src aa:bb:cc:dd:ee:ff` | `wlan addr2 aa:bb:cc:dd:ee:ff` | In 802.11, `addr2` is the transmitter address (TA). |
| **Specific Receiver MAC** | `ether dst aa:bb:cc:dd:ee:ff` | `wlan addr1 aa:bb:cc:dd:ee:ff` | In 802.11, `addr1` is the receiver address (RA). |
| **EAPOL (WPA2/3 4-Way Handshake)** | `ether proto 0x888e` | `ether proto 0x888e` | Matches 802.1X EAPOL frames on both wired and 802.11 Data. |
| **ARP or ICMPv4/v6** | `arp or icmp or icmp6` | `arp or icmp or icmp6` | Works across `EN10MB`, `IEEE802_11_RADIO`, and `LINUX_SLL`. |
| **HTTP / HTTPS / DNS** | `tcp port 80 or tcp port 443 or udp port 53` | `tcp port 80 or tcp port 443 or udp port 53` | On `mon0`, only unencrypted/open Wi-Fi data frames expose TCP/UDP ports. |
| **Port Range** | `tcp portrange 8000-8099` | `tcp portrange 8000-8099` | Inclusive range check. |

> **Tip:** On `LINUX_SLL` (the Linux `any` pseudo-interface), avoid `ether host` or `ether src`/`ether dst` because `LINUX_SLL` replaces the 14-byte Ethernet header with a 16-byte Linux cooked header. Use IP/transport primitives (`host 10.0.0.1`, `tcp port 443`, `icmp`) instead.

---

## Live Hot-Swapping Behavior & Threading

In multi-threaded applications like `readwire-http`, one worker thread runs `bedrock_capture()` while the HTTP server thread calls `bedrock_set_filter()` when the user edits the filter bar:

- **Kernel Replacement:** On Linux, `pcap_setfilter()` issues `setsockopt(fd, SOL_SOCKET, SO_ATTACH_FILTER, ...)` (or `SO_LOCK_FILTER`), atomically swapping the BPF bytecode in the kernel.
- **In-Flight Ring Packets:** Packets that already passed the *old* filter and are sitting in the `mmap()` ring buffer waiting to be read by `pcap_loop()` may still be delivered after `bedrock_set_filter()` returns. Always treat filter transitions as eventual within one ring-buffer drain, not an instantaneous packet-boundary fence.
- **Rollback Safety:** Because `apply.c` only updates `session->active_filter` *after* both `bedrock_compile_bpf()` and `pcap_setfilter()` succeed, a typo from the user never leaves the capture unfiltered or crashes the worker.

---

## BPF Performance & Authoring Best Practices

1. **Parenthesize Negations & Boolean Combinations:** Operator precedence in BPF (`not` > `and` > `or`) often surprises developers. Write `(wlan type mgt) and not (wlan subtype beacon)` instead of `wlan type mgt and not wlan subtype beacon` so the `not` scope is unambiguous.
2. **Prefer Numeric IP Literals Over Hostnames:** If you pass a hostname (like `host example.com`) to `bedrock_set_filter()`, `pcap_compile()` performs a synchronous DNS lookup—which can stall your UI thread or fail offline. Always pass numeric IPv4/IPv6 addresses (`host 93.184.216.34`).
3. **Avoid Unbounded Capture Without a Filter on Busy Links:** If you only care about control/management traffic or a single TCP port on a gigabit NIC, install the BPF filter *before* calling `bedrock_capture()` so the kernel discards irrelevant frames before copying them into the `mmap()` ring buffer.
4. **Test Complex Filters Against `.pcap` Fixtures First:** Use `bedrock_open_file()` + `bedrock_set_filter()` in your unit tests to verify that your filter compiles against the exact target DLT (`EN10MB` or `IEEE802_11_RADIO`) and matches the expected packet count.

---

## Copy-Pasteable C11 Examples

### Example 1: Root-Free BPF Validator CLI (`bedrock_validate_filter()`)

```c
#include "bedrock.h"
#include <stdio.h>

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "Usage: %s \"<bpf_expression>\"\n", argv[0]);
        return 1;
    }

    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_status_t st = bedrock_validate_filter(argv[1], err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "INVALID [%s]: %s\n", bedrock_strerror(st), err);
        return 1;
    }

    printf("VALID (EN10MB): %s\n", argv[1]);
    return 0;
}
```

### Example 2: Demonstrating Atomic Rollback on `bedrock_set_filter()`

```c
#include "bedrock.h"
#include <stdio.h>

static void try_filter(bedrock_session_t *sess, const char *expr) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_status_t st = bedrock_set_filter(sess, expr, err, sizeof(err));
    if (st == BEDROCK_OK) {
        const char *active = bedrock_session_filter(sess);
        printf("Applied '%s' -> active filter is now: %s\n",
               expr, active ? active : "(none / match-all)");
    } else {
        const char *active = bedrock_session_filter(sess);
        printf("Rejected '%s' (%s: %s) -> active filter UNCHANGED: %s\n",
               expr, bedrock_strerror(st), err,
               active ? active : "(none / match-all)");
    }
}

int main(int argc, char **argv) {
    const char *iface = (argc > 1) ? argv[1] : "eth0";
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;

    if (bedrock_open(iface, NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Open failed: %s\n", err);
        return 1;
    }

    printf("Opened %s (DLT=%s)\n",
           bedrock_session_iface(sess),
           bedrock_session_datalink_name(sess));

    try_filter(sess, "tcp port 443");
    try_filter(sess, "this is not valid bpf syntax !!!"); /* Rolls back cleanly */
    try_filter(sess, "");                                /* Clears active filter */

    bedrock_close(sess);
    return 0;
}
```

### Example 3: Offline `.pcap` Filter-and-Split Tool

This tool works completely without root privileges: it opens an input `.pcap` with `bedrock_open_file()`, compiles a BPF filter against the file's exact DLT (preserving `IEEE802_11_RADIO` support if the file was captured on `mon0`), and writes only matching packets to a new `.pcap` file.

```c
#include "bedrock.h"
#include <stdio.h>

int main(int argc, char **argv) {
    if (argc < 4) {
        fprintf(stderr, "Usage: %s <in.pcap> <out.pcap> \"<bpf>\"\n", argv[0]);
        return 1;
    }

    const char *in_path  = argv[1];
    const char *out_path = argv[2];
    const char *bpf_expr = argv[3];
    char err[BEDROCK_ERRBUF_SIZE];

    bedrock_session_t *sess = NULL;
    if (bedrock_open_file(in_path, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Cannot open %s: %s\n", in_path, err);
        return 1;
    }

    printf("Input DLT: %s\n", bedrock_session_datalink_name(sess));

    if (bedrock_set_filter(sess, bpf_expr, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Filter error for DLT %s: %s\n",
                bedrock_session_datalink_name(sess), err);
        bedrock_close(sess);
        return 1;
    }

    bedrock_writer_t *writer = NULL;
    if (bedrock_writer_open(sess, out_path, &writer, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Cannot open output %s: %s\n", out_path, err);
        bedrock_close(sess);
        return 1;
    }

    uint64_t kept = 0;
    bedrock_packet_t pkt;
    bedrock_status_t st;

    while ((st = bedrock_next(sess, &pkt, err, sizeof(err))) == BEDROCK_OK) {
        if (bedrock_writer_write(writer, &pkt, err, sizeof(err)) != BEDROCK_OK) {
            fprintf(stderr, "Write error: %s\n", err);
            break;
        }
        kept++;
    }

    if (st != BEDROCK_EOF && st != BEDROCK_OK) {
        fprintf(stderr, "Read error: %s\n", err);
    }

    bedrock_writer_close(writer);
    bedrock_close(sess);

    printf("Wrote %llu matching packets to %s\n",
           (unsigned long long)kept, out_path);
    return 0;
}
```

### Example 4: Interactive Live BPF Hot-Swapping Across Threads

This example runs `bedrock_capture()` on a worker `pthread` while the main thread reads new BPF expressions from `stdin` and calls `bedrock_set_filter()` live—demonstrating atomic rollback if you type an invalid expression:

```c
#include "bedrock.h"
#include <pthread.h>
#include <stdio.h>
#include <string.h>

static void on_packet(const bedrock_packet_t *pkt, void *ud) {
    (void)ud;
    printf("[pkt] ts=%llu cap=%u wire=%u\n",
           (unsigned long long)pkt->timestamp_us,
           pkt->captured_len,
           pkt->wire_len);
}

static void *capture_worker(void *arg) {
    bedrock_session_t *sess = (bedrock_session_t *)arg;
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_status_t st = bedrock_capture(sess, 0, on_packet, NULL, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "Capture error: %s\n", err);
    }
    return NULL;
}

int main(int argc, char **argv) {
    const char *iface = (argc > 1) ? argv[1] : "lo";
    char err[BEDROCK_ERRBUF_SIZE];

    bedrock_config_t cfg = bedrock_config_default();
    cfg.timeout_ms = 250;

    bedrock_session_t *sess = NULL;
    if (bedrock_open(iface, &cfg, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Open failed: %s\n", err);
        return 1;
    }

    pthread_t tid;
    pthread_create(&tid, NULL, capture_worker, sess);

    printf("Capturing on %s (DLT=%s).\n",
           bedrock_session_iface(sess),
           bedrock_session_datalink_name(sess));
    printf("Type a BPF filter and press Enter (empty line clears filter, 'quit' exits):\n");

    char line[256];
    while (fgets(line, sizeof(line), stdin) != NULL) {
        line[strcspn(line, "\r\n")] = '\0';
        if (strcmp(line, "quit") == 0) {
            break;
        }
        if (bedrock_set_filter(sess, line, err, sizeof(err)) != BEDROCK_OK) {
            fprintf(stderr, "Filter rejected (%s); keeping previous filter: %s\n",
                    err,
                    bedrock_session_filter(sess) ? bedrock_session_filter(sess) : "(none)");
        } else {
            printf("Filter updated -> %s\n",
                   bedrock_session_filter(sess) ? bedrock_session_filter(sess) : "(none)");
        }
    }

    bedrock_stop(sess);
    pthread_join(tid, NULL);
    bedrock_close(sess);
    return 0;
}
```

---

## Troubleshooting BPF Filters

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **`bedrock_validate_filter` rejects `wlan type mgt ...`** | `validate.c` uses `pcap_open_dead(DLT_EN10MB, ...)`. | Validate 802.11 filters directly with `bedrock_set_filter()` on an `IEEE802_11_RADIO` session. |
| **`bedrock_set_filter` rejects `ip broadcast`** | `session->is_offline == 1` or interface has no IPv4 address (`PCAP_NETMASK_UNKNOWN`). | Use `ether broadcast` or `ip dst 255.255.255.255`. |
| **Filter compiles but matches 0 packets on trunk port** | Frames carry 802.1Q VLAN tags. | Wrap expression with `(expr) or (vlan and (expr))`. |
| **Old packets still appear briefly after hot-swap** | Packets were already in the `mmap()` ring buffer before `pcap_setfilter()`. | Expected kernel ring behavior; ignore or re-check timestamps if strict boundaries are needed. |
| **`bedrock_session_filter` returns `NULL` after `bedrock_set_filter(sess, "", ...)`** | Empty string `""` intentionally clears the filter. | Expected behavior—`NULL` means "no active filter (match all)". |
