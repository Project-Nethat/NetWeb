# Trail `bedcode.h` C API Reference

`bedcode.h` is Trail's fast, zero-allocation, built-in C11 packet decoder. Completely independent of `libpcap` and free of external dependencies, it takes a raw byte buffer (`const uint8_t *`) and a link-layer framing type (`bedcode_link_t`), dissects standard L2/L3/L4/L7 protocols into a stack-allocated `bedcode_packet_t`, and records exact byte offsets and lengths for every decoded field.

> **When to Use `bedcode.h` vs. `bedins.h`:**
> - Use **`bedcode.h`** when you need maximum speed, zero heap allocations, and fixed-memory C structs for standard protocols (Ethernet, Radiotap/802.11, Linux SLL, ARP, IPv4/IPv6, TCP, UDP, ICMP, EAPOL).
> - Use **`bedins.h`** when you need declarative `.trs` rules, runtime-reloadable custom protocols, nested JSON trees, or packet synthesis (`bedins_build_packet()`).

---

## 1. Header, Linkage & C++ Compatibility

Include `bedcode.h` and link against `-lbedcode`:

```c
#include "bedcode.h"
```

All declarations inside `bedcode.h` are wrapped in `#ifdef __cplusplus extern "C" { #endif ... }`, so you can include `bedcode.h` directly from C++11/17/20 codebases without extra `extern "C"` wrappers.

```bash
cc -std=c11 -O2 -I/path/to/trail/include my_decoder.c -L/path/to/trail/build -lbedcode -o my_decoder
```

---

## 2. Preprocessor Constants & Buffer Limits

`bedcode.h` defines seven fixed-size constants that bound every string and array inside `bedcode_packet_t` and `bedcode_field_t`. Because every buffer is fixed-width, `bedcode_decode()` never calls `malloc()` or `free()`.

| Macro | Value | Purpose |
| :--- | :--- | :--- |
| `BEDCODE_MAX_FIELDS` | `80` | Maximum number of `bedcode_field_t` entries stored in `bedcode_packet_t.fields[]`. |
| `BEDCODE_LAYER_LEN` | `16` | Maximum NUL-terminated buffer size for `bedcode_field_t.layer` (15 chars + `\0`). |
| `BEDCODE_KEY_LEN` | `32` | Maximum NUL-terminated buffer size for `bedcode_field_t.key` (31 chars + `\0`). |
| `BEDCODE_VALUE_LEN` | `128` | Maximum NUL-terminated buffer size for `bedcode_field_t.value` (127 chars + `\0`). |
| `BEDCODE_ADDR_LEN` | `46` | Maximum NUL-terminated buffer size for `src_addr` / `dst_addr` (fits full IPv6 `INET6_ADDRSTRLEN` = 46). |
| `BEDCODE_PROTO_LEN` | `16` | Maximum NUL-terminated buffer size for `bedcode_packet_t.protocol`. |
| `BEDCODE_SUMMARY_LEN` | `192` | Maximum NUL-terminated buffer size for `bedcode_packet_t.summary`. |

> **Note:** If a packet has more than `BEDCODE_MAX_FIELDS` (80) decoded fields, `bedcode_add_field()` and `bedcode_add_field_at()` return `-1` without overflowing `fields[]`. The rest of `bedcode_packet_t` (`protocol`, `src_addr`, `dst_addr`, `payload_offset`, `payload_len`, `summary`) remains valid.

---

## 3. Enumerations: `bedcode_link_t`

`enum bedcode_link` (`bedcode_link_t`) identifies the outer link-layer framing of the raw packet buffer passed to `bedcode_decode()`. It is intentionally decoupled from `<pcap/dlt.h>` constants.

```c
typedef enum bedcode_link {
    BEDCODE_LINK_UNKNOWN   = 0,
    BEDCODE_LINK_ETHERNET  = 1,
    BEDCODE_LINK_RAW       = 2,
    BEDCODE_LINK_LINUX_SLL = 3,
    BEDCODE_LINK_RADIOTAP  = 4
} bedcode_link_t;
```

| Enumerator | Value | Wire Framing | Typical Capture Source |
| :--- | :--- | :--- | :--- |
| `BEDCODE_LINK_UNKNOWN` | `0` | Unrecognized / unsupported link layer | Fallback when datalink name is unknown; records `"Unsupported link type"` in `fields[]`. |
| `BEDCODE_LINK_ETHERNET` | `1` | 14-byte IEEE 802.3 / Ethernet II header (`EN10MB`) | Wired NICs (`eth0`), virtual `veth`/`dummy`, managed Wi-Fi (`wlp1s0`). |
| `BEDCODE_LINK_RAW` | `2` | Raw IPv4 or IPv6 packet with no L2 header (`RAW` / `RAWIP`) | TUN interfaces (`tun0`), VPN tunnels; inspects `data[0] >> 4` for IP version `4` or `6`. |
| `BEDCODE_LINK_LINUX_SLL` | `3` | 16-byte Linux cooked capture v1 header (`LINUX_SLL`) | Linux `any` pseudo-interface captures. |
| `BEDCODE_LINK_RADIOTAP` | `4` | Radiotap header + IEEE 802.11 MAC frame (`IEEE802_11_RADIO`) | Monitor-mode Wi-Fi interfaces (`mon0`). |

---

## 4. Data Structures

### `bedcode_field_t` (`struct bedcode_field`)

Represents a single decoded key-value field or caller-appended custom annotation, along with its optional byte span in the original packet buffer.

```c
typedef struct bedcode_field {
    char layer[BEDCODE_LAYER_LEN];  /* e.g. "ETH", "ARP", "IPv4", "TCP", "CUSTOM" */
    char key[BEDCODE_KEY_LEN];      /* e.g. "Flags", "TTL", "Operation" */
    char value[BEDCODE_VALUE_LEN];  /* e.g. "SYN, ACK", "64", "Request (1)" */
    uint16_t offset;                /* Byte offset from start of raw packet */
    uint16_t length;                /* Span length in bytes (0 if derived/synthetic) */
} bedcode_field_t;
```

| Member | Type | Description |
| :--- | :--- | :--- |
| `layer` | `char[16]` | Short uppercase protocol layer name (e.g., `"ETH"`, `"IPv4"`, `"TCP"`, `"802.11"`, `"CUSTOM"`). |
| `key` | `char[32]` | Field name within that layer (e.g., `"EtherType"`, `"TTL"`, `"Flags"`, `"Seq"`). |
| `value` | `char[128]` | Human-readable formatted field value (e.g., `"SYN, ACK"`, `"64"`, `"Request (1)"`). |
| `offset` | `uint16_t` | Byte offset from the start of the raw `data` buffer passed to `bedcode_decode()`. Clamped to `65535` if larger. |
| `length` | `uint16_t` | Byte length of the field in the raw packet (`0` for derived/synthetic fields added with `bedcode_add_field()`). |

> **Tip:** `offset` and `length` power Wireshark-style hex-dump highlighting: when a user clicks a field in the UI, the viewer highlights `[offset, offset + length)` in the raw packet bytes.

### `bedcode_packet_t` (`struct bedcode_packet`)

Self-contained decoded representation of a single packet. Designed to be allocated on the stack (`bedcode_packet_t pkt;`) or embedded in a ring buffer with zero heap allocations.

```c
typedef struct bedcode_packet {
    char protocol[BEDCODE_PROTO_LEN];  /* Highest decoded protocol, e.g. "TCP" */
    char src_addr[BEDCODE_ADDR_LEN];   /* Source IP (or MAC for non-IP frames) */
    char dst_addr[BEDCODE_ADDR_LEN];   /* Destination IP (or MAC for non-IP frames) */
    uint16_t src_port;                 /* Valid when `has_ports` is non-zero */
    uint16_t dst_port;                 /* Valid when `has_ports` is non-zero */
    int has_ports;                     /* Non-zero for TCP/UDP */

    size_t wire_or_cap_len;            /* Input byte length passed to bedcode_decode */
    size_t payload_offset;             /* Byte offset where upper-layer payload begins */
    size_t payload_len;                /* Bytes remaining after decoded headers */
    int truncated;                     /* Non-zero if a header was cut short */

    char summary[BEDCODE_SUMMARY_LEN]; /* Beginner-friendly one-line summary */

    bedcode_field_t fields[BEDCODE_MAX_FIELDS];
    size_t field_count;
} bedcode_packet_t;
```

| Member | Type | Description |
| :--- | :--- | :--- |
| `protocol` | `char[16]` | Highest-layer protocol decoded (e.g., `"TCP"`, `"UDP"`, `"ARP"`, `"802.11"`, or `"UNKNOWN"`). |
| `src_addr` | `char[46]` | Source IPv4/IPv6 address, or source MAC address for non-IP frames (ARP, 802.11, Ethernet). |
| `dst_addr` | `char[46]` | Destination IPv4/IPv6 address, or destination MAC address for non-IP frames. |
| `src_port` | `uint16_t` | Source TCP/UDP/SCTP port (host byte order). Only meaningful when `has_ports != 0`. |
| `dst_port` | `uint16_t` | Destination TCP/UDP/SCTP port (host byte order). Only meaningful when `has_ports != 0`. |
| `has_ports` | `int` | Non-zero when `src_port` and `dst_port` are populated (e.g., TCP/UDP). |
| `wire_or_cap_len` | `size_t` | Exact `len` argument passed into `bedcode_decode()`. |
| `payload_offset` | `size_t` | Byte offset into `data` where the upper-layer application payload starts. |
| `payload_len` | `size_t` | Number of payload bytes remaining after all decoded headers (`len - payload_offset`). |
| `truncated` | `int` | Non-zero if a header was shorter than required by its protocol specification. |
| `summary` | `char[192]` | Ready-to-display one-line summary (e.g., `"10.0.0.5:54321 -> 10.0.0.1:443 [SYN] len=0"`). |
| `fields` | `bedcode_field_t[80]` | Ordered array of decoded fields across all protocol layers. |
| `field_count` | `size_t` | Number of valid entries in `fields[]` (`0` to `BEDCODE_MAX_FIELDS`). |

---

## 5. Functions Reference

### `bedcode_link_from_name()`

```c
bedcode_link_t bedcode_link_from_name(const char *datalink_name);
```

Converts a libpcap-style datalink name string into a `bedcode_link_t` enum value without requiring `<pcap.h>`.

- **Parameters:**
  - `datalink_name`: NUL-terminated string (e.g., from `pcap_datalink_val_to_name()` or `bedrock_session_datalink_name()`). `NULL` is safe.
- **Recognized Names (exact match):**
  - `"EN10MB"` → `BEDCODE_LINK_ETHERNET`
  - `"LINUX_SLL"` → `BEDCODE_LINK_LINUX_SLL`
  - `"RAW"` or `"RAWIP"` → `BEDCODE_LINK_RAW`
  - `"IEEE802_11_RADIO"` → `BEDCODE_LINK_RADIOTAP`
- **Returns:** Matching `bedcode_link_t`, or `BEDCODE_LINK_UNKNOWN` if `datalink_name` is `NULL` or unrecognized.

---

### `bedcode_decode()`

```c
int bedcode_decode(const uint8_t *data,
                   size_t len,
                   bedcode_link_t link_type,
                   bedcode_packet_t *out);
```

Zeroes `out`, decodes `len` raw bytes starting at `data` according to `link_type`, populates metadata (`protocol`, `src_addr`, `dst_addr`, `has_ports`, `payload_offset`, `payload_len`, `truncated`), fills `fields[]`, and generates `summary` if a sub-decoder has not already set a protocol-specific summary.

- **Parameters:**
  - `data`: Pointer to raw packet bytes. Must not be `NULL`.
  - `len`: Number of captured bytes available at `data`.
  - `link_type`: Outer framing type (`BEDCODE_LINK_*`).
  - `out`: Caller-provided `bedcode_packet_t` struct to populate. Must not be `NULL`.
- **Returns:** `0` on success, or `-1` if `data == NULL` or `out == NULL`.
- **Behavior on Truncated Packets:** Still returns `0` (provided `data != NULL && out != NULL`), sets `out->truncated = 1`, and decodes as many complete fields as fit within `len`.

---

### `bedcode_add_field()`

```c
int bedcode_add_field(bedcode_packet_t *pkt,
                      const char *layer,
                      const char *key,
                      const char *fmt,
                      ...);
```

Formats and appends a derived or synthetic field to `pkt->fields[]` with `offset = 0` and `length = 0`. Useful for protocol sub-decoders adding computed values or for callers attaching custom annotations (such as `"FlowHash"` or `"Note"`).

- **Parameters:**
  - `pkt`: Target `bedcode_packet_t`.
  - `layer`: Layer tag (if `NULL`, defaults to `"CUSTOM"`).
  - `key`: Field key name. Must not be `NULL`.
  - `fmt`, `...`: `printf`-style format string and arguments for `value`. Must not be `NULL`.
- **Returns:** `0` on success, or `-1` if `pkt == NULL`, `key == NULL`, `fmt == NULL`, or `pkt->field_count >= BEDCODE_MAX_FIELDS`.

---

### `bedcode_add_field_at()`

```c
int bedcode_add_field_at(bedcode_packet_t *pkt,
                         const char *layer,
                         const char *key,
                         size_t offset,
                         size_t length,
                         const char *fmt,
                         ...);
```

Identical to `bedcode_add_field()`, except it also records the exact byte span `[offset, offset + length)` in the original raw packet buffer. Values larger than `65535` are clamped to `65535` to fit `uint16_t`.

- **Parameters:**
  - `pkt`, `layer`, `key`, `fmt`, `...`: Same as `bedcode_add_field()`.
  - `offset`: Byte offset from start of `data`.
  - `length`: Byte length of this field in `data`.
- **Returns:** `0` on success, or `-1` on invalid arguments or full field table (`BEDCODE_MAX_FIELDS`).

---

### `bedcode_find_field()`

```c
const bedcode_field_t *bedcode_find_field(const bedcode_packet_t *pkt,
                                          const char *layer,
                                          const char *key);
```

Searches `pkt->fields[]` in order and returns a pointer to the first entry matching `key` (and `layer`, if `layer != NULL`).

- **Parameters:**
  - `pkt`: Decoded packet to search.
  - `layer`: Optional layer filter (e.g., `"TCP"`). Pass `NULL` to search across all layers.
  - `key`: Exact field key to match (e.g., `"Flags"`).
- **Returns:** `const bedcode_field_t *` pointing inside `pkt->fields[]`, or `NULL` if not found or if `pkt == NULL` / `key == NULL`.

---

## 6. Practical Copy-Pasteable C Examples

### Example 1: Zero-Allocation Decode & Field Dump

This complete program decodes a hardcoded Ethernet + IPv4 + TCP SYN packet, prints its summary, and dumps every decoded field with its byte offset and length:

```c
#include "bedcode.h"
#include <stdio.h>
#include <stdint.h>

int main(void) {
    /* Minimal 54-byte Ethernet II + IPv4 + TCP SYN frame */
    static const uint8_t frame[] = {
        /* Ethernet (14 B) */
        0x02, 0x00, 0x00, 0x00, 0x00, 0x02,
        0x02, 0x00, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x00,
        /* IPv4 (20 B) */
        0x45, 0x00, 0x00, 0x28, 0x12, 0x34, 0x40, 0x00,
        0x40, 0x06, 0x00, 0x00,
        0x0a, 0x00, 0x00, 0x01,
        0x0a, 0x00, 0x00, 0x02,
        /* TCP (20 B) */
        0xd4, 0x31, 0x01, 0xbb, 0x00, 0x00, 0x00, 0x01,
        0x00, 0x00, 0x00, 0x00, 0x50, 0x02, 0xfa, 0xf0,
        0x00, 0x00, 0x00, 0x00
    };

    bedcode_link_t link = bedcode_link_from_name("EN10MB");
    bedcode_packet_t pkt;

    if (bedcode_decode(frame, sizeof(frame), link, &pkt) != 0) {
        fprintf(stderr, "bedcode_decode failed\n");
        return 1;
    }

    printf("Protocol : %s\n", pkt.protocol);
    printf("Endpoints: %s:%u -> %s:%u (has_ports=%d)\n",
           pkt.src_addr, pkt.src_port, pkt.dst_addr, pkt.dst_port, pkt.has_ports);
    printf("Payload  : offset=%zu len=%zu truncated=%d\n",
           pkt.payload_offset, pkt.payload_len, pkt.truncated);
    printf("Summary  : %s\n\n", pkt.summary);

    for (size_t i = 0; i < pkt.field_count; i++) {
        const bedcode_field_t *f = &pkt.fields[i];
        printf("  [%2zu] %-8s %-18s = %-28s (off=%u len=%u)\n",
               i, f->layer, f->key, f->value, f->offset, f->length);
    }

    return 0;
}
```

### Example 2: Querying Specific Fields with `bedcode_find_field()`

Use `bedcode_find_field()` to extract specific protocol fields (such as TCP Flags or IPv4 TTL) without manually parsing `pkt.fields[]`:

```c
#include "bedcode.h"
#include <stdio.h>

void inspect_tcp_syn(const uint8_t *raw, size_t len) {
    bedcode_packet_t pkt;
    if (bedcode_decode(raw, len, BEDCODE_LINK_ETHERNET, &pkt) != 0) {
        return;
    }

    const bedcode_field_t *ttl = bedcode_find_field(&pkt, "IPv4", "TTL");
    const bedcode_field_t *flags = bedcode_find_field(&pkt, "TCP", "Flags");

    if (ttl && flags) {
        printf("TCP %s:%u -> %s:%u | TTL=%s | Flags=%s\n",
               pkt.src_addr, pkt.src_port,
               pkt.dst_addr, pkt.dst_port,
               ttl->value, flags->value);
    }

    /* Search across ALL layers by passing NULL for layer */
    const bedcode_field_t *any_proto = bedcode_find_field(&pkt, NULL, "Protocol");
    if (any_proto) {
        printf("Matched Protocol field in layer %s: %s\n",
               any_proto->layer, any_proto->value);
    }
}
```

### Example 3: Annotating Application Payloads with `bedcode_add_field()` & `bedcode_add_field_at()`

When writing a custom C dissector on top of `bedcode_decode()`, check `pkt.payload_len` and `pkt.payload_offset` to inspect upper-layer bytes and attach your own highlighted fields:

```c
#include "bedcode.h"
#include <stdio.h>

void decode_with_custom_tag(const uint8_t *raw, size_t len) {
    bedcode_packet_t pkt;
    if (bedcode_decode(raw, len, BEDCODE_LINK_ETHERNET, &pkt) != 0) {
        return;
    }

    /* Add a synthetic metadata tag (offset=0, length=0) */
    if (bedcode_add_field(&pkt, NULL, "CaptureNote", "Lab-Run-%d", 42) != 0) {
        fprintf(stderr, "Field table full!\n");
    }

    /* If payload starts with 4-byte magic "NHM1", highlight it at payload_offset */
    if (pkt.payload_len >= 4) {
        const uint8_t *p = raw + pkt.payload_offset;
        if (p[0] == 'N' && p[1] == 'H' && p[2] == 'M' && p[3] == '1') {
            bedcode_add_field_at(&pkt, "APP", "Magic",
                                 pkt.payload_offset, 4,
                                 "%c%c%c%c", p[0], p[1], p[2], p[3]);
        }
    }
}
```

### Example 4: Decoding Radiotap / Monitor-Mode Wi-Fi Frames

For `mon0` captures, pass `BEDCODE_LINK_RADIOTAP` (or `bedcode_link_from_name("IEEE802_11_RADIO")`):

```c
#include "bedcode.h"
#include <stdio.h>

void print_wifi_frame(const uint8_t *raw, size_t len) {
    bedcode_packet_t pkt;
    if (bedcode_decode(raw, len, bedcode_link_from_name("IEEE802_11_RADIO"), &pkt) != 0) {
        return;
    }

    if (pkt.truncated) {
        printf("[TRUNCATED] ");
    }
    printf("[%s] %s -> %s | %s\n",
           pkt.protocol, pkt.src_addr, pkt.dst_addr, pkt.summary);
}
```

### Example 5: Integrating `bedcode` with `bedrock` Live Capture

When capturing live packets with Bedrock (`bedrock.h`), `bedrock_session_datalink_name(sess)` returns the exact string expected by `bedcode_link_from_name()`:

```c
#include "bedrock.h"
#include "bedcode.h"
#include <stdio.h>

typedef struct {
    bedcode_link_t link;
} cap_ctx_t;

static void on_packet(const bedrock_packet_t *raw, void *ud) {
    cap_ctx_t *ctx = (cap_ctx_t *)ud;
    bedcode_packet_t pkt;

    if (bedcode_decode(raw->data, raw->captured_len, ctx->link, &pkt) == 0) {
        printf("%s\n", pkt.summary);
    }
}

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;
    if (bedrock_open("eth0", NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Open failed: %s\n", err);
        return 1;
    }

    cap_ctx_t ctx = {
        .link = bedcode_link_from_name(bedrock_session_datalink_name(sess))
    };
    bedrock_capture(sess, 20, on_packet, &ctx, err, sizeof(err));
    bedrock_close(sess);
    return 0;
}
```

---

## 7. Thread Safety, Memory & Error-Handling Notes

- **Thread Safety:** `bedcode_decode()`, `bedcode_link_from_name()`, `bedcode_add_field()`, `bedcode_add_field_at()`, and `bedcode_find_field()` are completely stateless and re-entrant. Multiple threads can decode different packets concurrently as long as each thread writes to its own `bedcode_packet_t`.
- **Zero Heap Allocation:** `bedcode_packet_t` is ~14.7 KB on 64-bit Linux (`80 * 180` bytes for `fields[]` plus metadata). Avoid allocating huge arrays of `bedcode_packet_t` on small thread stacks; for ring buffers, allocate on the heap or in static storage.
- **Return Value Conventions:**
  - `bedcode_decode()`, `bedcode_add_field()`, `bedcode_add_field_at()` return `0` on success and `-1` on error.
  - `bedcode_find_field()` returns `NULL` when not found or on invalid arguments.
  - `bedcode_link_from_name()` returns `BEDCODE_LINK_UNKNOWN` (`0`) when unrecognized.

---

## 8. Decoded Field Reference by Protocol Layer

When `bedcode_decode()` runs, each protocol sub-decoder populates `pkt.fields[]` using consistent `layer` and `key` names so your application can query them reliably with `bedcode_find_field()`.

| Layer Tag | Typical `key` Names | Example `value` | Notes |
| :--- | :--- | :--- | :--- |
| `"ETH"` | `"Dst MAC"`, `"Src MAC"`, `"EtherType"` | `"02:00:00:00:00:02"`, `"0x0800 (IPv4)"` | Always emitted first for `BEDCODE_LINK_ETHERNET`. |
| `"ARP"` | `"Operation"`, `"Sender MAC"`, `"Sender IP"`, `"Target MAC"`, `"Target IP"` | `"Request (1)"`, `"10.0.0.5"` | Sets `src_addr`/`dst_addr` to IPv4 or MAC and writes a tailored `summary`. |
| `"IPv4"` | `"Version"`, `"IHL"`, `"TTL"`, `"Protocol"`, `"Src IP"`, `"Dst IP"` | `"4"`, `"20 bytes"`, `"64"`, `"TCP (6)"` | Updates `src_addr` and `dst_addr` to dotted-quad IPv4 strings. |
| `"IPv6"` | `"Version"`, `"Traffic Class"`, `"Flow Label"`, `"Next Header"`, `"Hop Limit"`, `"Src IP"`, `"Dst IP"` | `"6"`, `"TCP (6)"`, `"64"` | Updates `src_addr` and `dst_addr` to compressed IPv6 strings (up to 46 chars). |
| `"TCP"` | `"Src Port"`, `"Dst Port"`, `"Seq"`, `"Ack"`, `"Flags"`, `"Window"` | `"54321"`, `"443"`, `"SYN, ACK"` | Sets `has_ports = 1`, `src_port`, `dst_port`, and `payload_offset` after TCP options. |
| `"UDP"` | `"Src Port"`, `"Dst Port"`, `"Length"`, `"Checksum"` | `"5353"`, `"64"` | Sets `has_ports = 1`, `src_port`, `dst_port`, and `payload_offset` at `udp + 8`. |
| `"RADIOTAP"` | `"Version"`, `"Length"`, `"Present"` | `"0"`, `"24 bytes"`, `"0x0000402f"` | Emitted for `BEDCODE_LINK_RADIOTAP` before 802.11 MAC decoding. |

### Example 6: Decoding Raw IP Tunnels (`BEDCODE_LINK_RAW`) and `LINUX_SLL`

When capturing on a VPN `tun0` interface (`RAW` / `RAWIP`), there is no 14-byte Ethernet header—the first nibble `data[0] >> 4` is `4` (IPv4) or `6` (IPv6). On the Linux `any` pseudo-interface (`LINUX_SLL`), a 16-byte cooked header precedes the network layer. `bedcode_decode()` handles both seamlessly:

```c
#include "bedcode.h"
#include <stdio.h>

void decode_tunnel_or_any(const uint8_t *raw, size_t len, int is_tun) {
    const char *dlt = is_tun ? "RAW" : "LINUX_SLL";
    bedcode_link_t link = bedcode_link_from_name(dlt);
    bedcode_packet_t pkt;

    if (bedcode_decode(raw, len, link, &pkt) == 0) {
        printf("[%s] %s -> %s | payload=%zu B | %s\n",
               pkt.protocol, pkt.src_addr, pkt.dst_addr,
               pkt.payload_len, pkt.summary);
    }
}
```

---

## 9. Common Pitfalls & Troubleshooting

| Symptom | Likely Cause | How to Fix |
| :--- | :--- | :--- |
| **`pkt.protocol` is `"UNKNOWN"`** | Passed `BEDCODE_LINK_UNKNOWN` or an unrecognized `datalink_name`. | Verify `datalink_name` matches `"EN10MB"`, `"LINUX_SLL"`, `"RAW"`, `"RAWIP"`, or `"IEEE802_11_RADIO"`. |
| **`bedcode_add_field()` returns `-1`** | `pkt->field_count` reached `BEDCODE_MAX_FIELDS` (80), or `key`/`fmt` is `NULL`. | Check `pkt.field_count < BEDCODE_MAX_FIELDS` before adding extra annotations. |
| **`pkt.truncated` is `1`** | Capture snaplen was too small or packet was cut short on the wire. | Increase capture snaplen (e.g., `65535` in `bedrock_open()`). |
| **Stack overflow in tight loops** | Allocating arrays of `bedcode_packet_t` (~14.7 KB each) on a small thread stack. | Reuse a single `bedcode_packet_t` per worker thread or allocate batch buffers on the heap. |
