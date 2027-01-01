# 04 — Bedcode C Decoder (`bedcode/`)

`bedcode` is an independent, **zero-`libpcap`** packet decoding library. You hand it raw bytes (`const uint8_t *data, size_t len`) and a link type — it works equally well on live packets, `.pcap` replays, unit-test byte arrays, or microcontroller buffers.

- Header: [bedcode.h](file:///home/psycatwrist/Projects/NetHat/bedcode/include/bedcode.h)
- Internal helpers: [decode_internal.h](file:///home/psycatwrist/Projects/NetHat/bedcode/src/core/decode_internal.h)

---

## Why Have Both `bedcode` (C) and `.bedins` (Rules)?

- **Compiled C decoders (`bedcode.h`)** handle ultra-rich, irregular binary structures like **Radiotap variable presence bitmaps**, **802.11 Information Element chains (RSN/WPA2 ciphers, HT/VHT/HE, Country, BSS Load)**, **EAPOL-Key RSN IE extraction**, **DNS compressed labels**, **DHCP options**, and **TLS ClientHello SNI**.
- **Declarative `.bedins` rules (`bedins.h`)** let users add, reorganize, distribute, and download new protocol definitions at runtime **without recompiling C** — and assign every protocol a numeric **`bedcode-id`** for Python scripting.

NetHat runs **both** on every packet and lets you switch views right inside `#/capture` (`.bedins Tree`, `Rich C Decode`, `Raw JSON`).

---

## Decoder Source Layout

| Folder | Files | Protocols / Responsibilities |
|---|---|---|
| `bedcode/src/core/` | `decode_internal.h`, `format.c`, `link.c`, `fields.c`, `dispatch.c` | Top-level `bedcode_decode()` dispatcher, field helpers, endian readers, MAC/IP/hex/ASCII formatters |
| `bedcode/src/l2/` | `ethernet.c`, `linux_sll.c`, `arp.c` | Ethernet II, 802.1Q / 802.1ad VLAN tags, Linux SLL, ARP |
| `bedcode/src/wifi/` | `radiotap.c`, `ieee80211_ies.c`, `ieee80211.c` | Radiotap (TSFT, flags, rate, channel, signal dBm), 802.11 Mgmt/Ctrl/Data, Beacon IEs (RSN/WPA2, Country, BSS Load, HT/VHT/HE), LLC/SNAP |
| `bedcode/src/eapol/` | `eapol.c`, `eap.c`, `eapol_key.c` | IEEE 802.1X / EAPOL, full EAPOL-Key 4-way handshake (M1–M4, ANonce/SNonce, MIC, Key Version, RSN IE cipher/AKM), EAP |
| `bedcode/src/l3/` | `ipv4.c`, `ipv6.c` | IPv4 (IHL, DSCP, TTL, flags, fragment offset), IPv6 (TC, Flow Label, Next Header) |
| `bedcode/src/l4/` | `tcp.c`, `udp.c`, `icmp.c`, `icmpv6.c`, `igmp.c` | TCP, UDP, ICMPv4, ICMPv6, IGMP |
| `bedcode/src/l7/` | `dns.c`, `dhcp.c`, `ntp.c`, `http.c`, `tls.c`, `text_protos.c`, `dispatch_l7.c` | DNS, DHCP, NTP, HTTP, TLS (incl. SNI), SSH, FTP, SMTP, POP3, IMAP |
| `bedcode/src/bedins/` | `bedins_ast.h`, `lexer.c`, `parse_expr.c`, `parse_stmt.c`, `parse_file.c`, `jbuf.c`, `rt_vars.c`, `rt_tree.c`, `exec.c`, `fetch.c`, `index.c`, `api.c` | Declarative `.bedins` parser, dispatch index, evaluator, JSON serializer, remote fetch/sync |

---

## Exact Byte-Span Tracking (Wireshark-Style Highlighting)

Every decoded field records **where it came from inside the raw packet**:

```c
typedef struct bedcode_field {
    char layer[BEDCODE_LAYER_LEN];   // e.g. "TCP", "EAPOL-Key", "RSN"
    char key[BEDCODE_KEY_LEN];       // e.g. "SNonce", "Dst Port"
    char value[BEDCODE_VAL_LEN];     // e.g. "443", "aabb00..."
    uint16_t offset;                 // Byte offset from start of frame
    uint16_t length;                 // Byte count (0 for synthetic/computed fields)
} bedcode_field_t;
```

Decoders call `bedcode_add_field_at(out, offset, len, layer, key, fmt, ...)`. That single mechanism powers the web UI's **bidirectional hover highlighting** between the protocol tree and the hex/binary/ASCII dump.

---

## Minimal C Example

```c
#include "bedcode.h"
#include <stdio.h>

int main(void) {
    uint8_t eth_arp[42] = { /* Ethernet II + ARP request bytes */ };
    bedcode_packet_t pkt;

    bedcode_decode(eth_arp, sizeof(eth_arp), BEDCODE_LINK_ETHERNET, &pkt);
    printf("Protocol: %s\n", pkt.protocol);
    printf("Summary : %s\n", pkt.summary);
    printf("Fields  : %zu\n", pkt.field_count);

    for (size_t i = 0; i < pkt.field_count; i++) {
        const bedcode_field_t *f = &pkt.fields[i];
        printf("  [%-8s] %-16s = %s (@%u:%u)\n",
               f->layer, f->key, f->value, f->offset, f->length);
    }
    return 0;
}
```

Compile without `libpcap`:
```bash
gcc -std=c11 -Ibedcode/include my_prog.c build/libbedcode.a -o my_prog
```

---

## Key Limits

| Macro | Default | Meaning |
|---|---|---|
| `BEDCODE_MAX_FIELDS` | `80` | Max fields stored in `bedcode_packet_t.fields[]` |
| `BEDCODE_PROTO_LEN` | `16` | Max protocol short name length |
| `BEDCODE_SUMMARY_LEN` | `256` | Max summary text length |
| `BEDCODE_VAL_LEN` | `160` | Max formatted field value length |

---

Next: [05 — `.bedins` Language Guide](05-bedins-language-guide.md)
