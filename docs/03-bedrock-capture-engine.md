# 03 — Bedrock Capture Engine (`bedrock/`)

`bedrock` is a tiny, intuitive C wrapper around **`libpcap`**. It hides boilerplate (`pcap_if_t` linked lists, `bpf_program` compilation, `pcap_breakloop`, error buffers) behind clean C11 structs and status codes.

- Header: [bedrock.h](file:///home/psycatwrist/Projects/Readwire/bedrock/include/bedrock.h)
- Internal shared header: [bedrock_internal.h](file:///home/psycatwrist/Projects/Readwire/bedrock/src/internal/bedrock_internal.h)
- Modular source layout:
  ```text
  bedrock/src/
  ├── internal/     (bedrock_internal.h, error.c, string.c)
  ├── interfaces/   (format_addr.c, list.c, free.c)
  ├── session/      (config.c, open_live.c, open_file.c, close.c, info.c)
  ├── filter/       (compile.c, apply.c, validate.c)
  ├── capture/      (packet.c, loop.c, next.c)
  └── writer/       (open.c, write.c, close.c)
  ```

---

## Status Codes (`bedrock_status_t`)

Every fallible function returns a clear enum value and writes a human-readable message into your `errbuf`:

| Code | Meaning |
|---|---|
| `BEDROCK_OK` | Success |
| `BEDROCK_ERR_INVALID_ARG` | A required pointer was `NULL` or argument was invalid |
| `BEDROCK_ERR_PCAP` | `libpcap` reported an error (see `errbuf`) |
| `BEDROCK_ERR_NOMEM` | Heap allocation failed |
| `BEDROCK_ERR_PERMISSION` | Missing `sudo` / `CAP_NET_RAW` to open a live interface |
| `BEDROCK_ERR_FILTER` | Invalid BPF filter syntax |
| `BEDROCK_ERR_STATE` | Operation not valid in current session state (e.g. setting filter before open) |
| `BEDROCK_ERR_IO` | Failed to open/read/write a `.pcap` file |

Call `bedrock_strerror(st)` to turn any status code into a short label.

---

## 1. Discovering Network Interfaces

```c
bedrock_iface_list_t list;
char err[BEDROCK_ERRBUF_SIZE];

if (bedrock_list_interfaces(&list, err, sizeof(err)) != BEDROCK_OK) {
    fprintf(stderr, "Error: %s\n", err);
    return 1;
}

for (size_t i = 0; i < list.count; i++) {
    const bedrock_iface_t *ifc = &list.items[i];
    printf("%s (up=%d, loopback=%d)\n", ifc->name, ifc->is_up, ifc->is_loopback);
    for (size_t j = 0; j < ifc->address_count; j++) {
        printf("  addr: %s\n", ifc->addresses[j]);
    }
}

bedrock_free_interfaces(&list);   // Always free when done!
```

### How It Works Internally
1. Calls `pcap_findalldevs(&alldevs, pcap_errbuf)`.
2. Counts entries, allocates a flat `bedrock_iface_t[]` array with `calloc()`.
3. Duplicates names, descriptions, and formatted IPv4/IPv6 addresses (`inet_ntop`).
4. Extracts boolean flags (`PCAP_IF_LOOPBACK`, `PCAP_IF_UP`, `PCAP_IF_RUNNING`).
5. Calls `pcap_freealldevs(alldevs)` before returning — even on errors, it cleans up partial allocations via `bedrock_free_interfaces()`.

---

## 2. Opening Live & Offline Sessions

### Configuration (`bedrock_config_t`)
- `snaplen`: max bytes captured per packet (default `65535`)
- `promisc`: `1` to enable promiscuous mode (see frames not addressed to your MAC)
- `timeout_ms`: read buffer timeout in milliseconds (default `100`)

### Live interface
```c
bedrock_config_t cfg = bedrock_config_default();
bedrock_session_t *s = NULL;
bedrock_status_t st = bedrock_open("lo", &cfg, &s, err, sizeof(err));
```

### Offline `.pcap` file (no `sudo` required!)
```c
bedrock_session_t *s = NULL;
bedrock_status_t st = bedrock_open_file("sample.pcap", &s, err, sizeof(err));
```

Inspect session metadata:
- `bedrock_session_datalink_name(s)` → e.g. `"EN10MB"` (Ethernet), `"IEEE802_11_RADIO"` (Wi-Fi monitor), `"LINUX_SLL"`
- `bedrock_close(s)` → safely releases the session (safe to call on `NULL`)

---

## 3. Validating & Applying BPF Filters

### Root-free syntax validation
Uses `pcap_open_dead(DLT_EN10MB, 65535)` + `pcap_compile()` so you can check user input **without needing `sudo` or an open interface**:

```c
char err[BEDROCK_ERRBUF_SIZE];
if (bedrock_validate_filter("tcp port 443", err, sizeof(err)) == BEDROCK_OK) {
    printf("Filter is valid!\n");
} else {
    printf("Bad filter: %s\n", err);
}
```

### Applying to an open session
```c
bedrock_set_filter(s, "udp and port 53", err, sizeof(err));
```
Internally compiles the expression against the session's actual datalink type (`pcap_compile`), attaches it (`pcap_setfilter`), and frees the temporary BPF program (`pcap_freecode`).

---

## 4. Capturing Packets

### Callback mode (`bedrock_capture`)
```c
static void on_packet(const bedrock_packet_t *pkt, void *user) {
    (void)user;
    printf("ts=%llu cap=%u wire=%u\n",
           (unsigned long long)pkt->timestamp_us,
           pkt->captured_len, pkt->wire_len);
}

// max_packets = 0 means capture until bedrock_stop(s) or EOF (for .pcap)
bedrock_capture(s, 0, on_packet, NULL, err, sizeof(err));
```

### Pull mode (`bedrock_next`)
```c
bedrock_packet_t pkt;
int rc = bedrock_next(s, &pkt, err, sizeof(err));
// rc == 1: packet read, rc == 0: timeout, rc == -1: EOF/breakloop/error
```

### Stopping from another thread / signal handler
Call `bedrock_stop(s)` — wraps `pcap_breakloop()` safely so the capture thread exits cleanly.

---

## 5. Writing `.pcap` Files

```c
bedrock_writer_t *w = NULL;
bedrock_writer_open(s, "out.pcap", &w, err, sizeof(err));
bedrock_writer_write(w, &pkt);
bedrock_writer_close(w);
```

See runnable examples in `examples/list_ifaces.c`, `examples/open_session.c`, `examples/test_filter.c`, and `examples/capture.c`.

---

Next: [04 — Trail C Decoder](04-bedcode-c-decoder.md)
