# IPv4 Header (Trail ID 2000)

The **IPv4 Header (`ethertype == 0x0800`, id `2000`)** is at least 20 bytes long (in Big-Endian / network byte order).

## Complete Field Breakdown

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `ver_ihl` | 1 B | Upper 4 bits = **Version** (`4`), lower 4 bits = **IHL** (Header Length in 32-bit words; `5` = 20 bytes, `> 5` means IPv4 Options follow). |
| `tos` | 1 B | Upper 6 bits = **DSCP** (QoS traffic class), lower 2 bits = **ECN** (Congestion Notification). |
| `total_len` | 2 B (`u16`) | Total IPv4 packet length (header + payload) in bytes (max `65535`). |
| `id` | 2 B (`u16`) | Identification number used to reassemble fragmented IP packets. |
| `flags_frag` | 2 B (`u16`) | Top 3 bits = **Flags** (`DF` = Don't Fragment `0x4000`, `MF` = More Fragments `0x2000`); lower 13 bits = **Fragment Offset** (in 8-byte units). |
| `ttl` | 1 B (`u8`) | **Time To Live:** Decremented by 1 at every router hop; packet is dropped with ICMP Time Exceeded when `ttl == 0` (typical starts: `64` Linux/macOS, `128` Windows, `255` network gear). |
| `proto` | 1 B (`u8`) | Inner L4 protocol: `1` ICMP, `2` IGMP, `6` TCP, `17` UDP, `47` GRE, `132` SCTP. |
| `checksum` | 2 B (`u16`) | Header-only 1's-complement checksum. |
| `src_ip` | 4 B (`ipv4`) | Source IPv4 address. |
| `dst_ip` | 4 B (`ipv4`) | Destination IPv4 address. |
| `options` | `(IHL-5)*4` B | Optional IPv4 options (Timestamp, Record Route, Router Alert). |
