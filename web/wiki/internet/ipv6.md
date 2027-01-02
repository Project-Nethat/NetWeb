# IPv6 Header (Trail ID 2010)

The **IPv6 Header (`ethertype == 0x86dd`, id `2010`)** simplifies routing with a **fixed 40-byte header** (checksums and fragmentation were removed from the base header).

## Complete 40-Byte Field Breakdown

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `ver_tc_fl` | 4 B (`u32`) | Bits `0–3`: **Version (`6`)**; Bits `4–11`: **Traffic Class** (DSCP/ECN); Bits `12–31`: **Flow Label** (identifies flows for ECMP load balancing). |
| `payload_len` | 2 B (`u16`) | Length of everything *after* the 40-byte IPv6 header (extension headers + L4). |
| `next_hdr` | 1 B (`u8`) | Next protocol (`6` TCP, `17` UDP, `58` ICMPv6, `43` Routing, `44` Fragment). |
| `hop_limit` | 1 B (`u8`) | Equivalent to IPv4 TTL (decremented by 1 per router hop). |
| `src_ip` | 16 B (`ipv6`) | 128-bit Source IPv6 address (e.g. `fe80::...` link-local or `2001:db8::...` global). |
| `dst_ip` | 16 B (`ipv6`) | 128-bit Destination IPv6 address (`ff02::1` = all-nodes multicast). |
