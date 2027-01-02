# Bedrock C API Reference (`bedrock.h`)

Link with `-lbedrock -lpcap`.

## 1. Interface Discovery

| Function | Purpose |
| :--- | :--- |
| `bedrock_list_interfaces(&list, err, errsz)` | Lists all host network interfaces with addresses and flags. |
| `bedrock_free_interfaces(list)` | Frees the interface list returned by `bedrock_list_interfaces`. |

## 2. Session Lifecycle & Filtering

| Function | Purpose |
| :--- | :--- |
| `bedrock_open(iface, &cfg, &sess, err, errsz)` | Opens a live capture/TX handle (pass `NULL` for default config). |
| `bedrock_open_file(path, &sess, err, errsz)` | Opens an offline `.pcap` file for replay. |
| `bedrock_close(sess)` | Closes the session and frees resources. |
| `bedrock_session_datalink_name(sess)` | Returns `"EN10MB"`, `"IEEE802_11_RADIO"`, `"LINUX_SLL"`, etc. |
| `bedrock_set_filter(sess, expr, err, errsz)` | Compiles & applies a BPF filter against the session's real DLT. |
| `bedrock_validate_filter(expr, err, errsz)` | Root-free BPF syntax check (`DLT_EN10MB`). |

## 3. Capture, Transmit & PCAP Recording

| Function | Purpose |
| :--- | :--- |
| `bedrock_capture(sess, max_pkts, cb, user, err, errsz)` | Runs capture loop (`0` = until `bedrock_stop()`). |
| `bedrock_next_packet(sess, &pkt, err, errsz)` | Pulls a single packet synchronously (`1` = got packet, `0` = EOF/timeout). |
| `bedrock_stop(sess)` | Thread-safe signal to break out of `bedrock_capture()`. |
| `bedrock_send_packet(sess, data, len, err, errsz)` | Injects raw bytes onto an open live session. |
| `bedrock_writer_open(sess, path, &w, err, errsz)` | Opens a `.pcap` writer matching the session's DLT. |
| `bedrock_writer_write(w, &pkt, err, errsz)` | Appends one `bedrock_packet_t` to disk. |
| `bedrock_writer_close(w)` | Flushes and closes the `.pcap` writer. |

### Example: Capture & Inject in C

```c
#include "bedrock.h"

static void on_pkt(const bedrock_packet_t *pkt, void *ud) {
    (void)ud;
    printf("Captured %u bytes (wire %u)\n", pkt->captured_len, pkt->wire_len);
}

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *s = NULL;
    if (bedrock_open("mon0", NULL, &s, err, sizeof(err)) != BEDROCK_OK) return 1;
    bedrock_set_filter(s, "wlan type mgt subtype beacon", err, sizeof(err));
    bedrock_capture(s, 10, on_pkt, NULL, err, sizeof(err));
    bedrock_close(s);
    return 0;
}
```
