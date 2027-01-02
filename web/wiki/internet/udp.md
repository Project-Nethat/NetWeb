# UDP — User Datagram Protocol (Trail ID 3010)

**UDP (`ip_proto == 17`, id `3010`)** is a lightweight, connectionless transport protocol with a fixed **8-byte header**. It performs no handshakes, no retransmissions, and no ordering—ideal for DNS queries, DHCP, NTP, VoIP, QUIC/HTTP3, and discovery protocols.

## Complete 8-Byte Header Breakdown

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `src_port` | 2 B (`u16`) | Source port (`0–65535`). |
| `dst_port` | 2 B (`u16`) | Destination port (e.g. `53` DNS, `67/68` DHCP, `123` NTP, `5353` mDNS). |
| `length` | 2 B (`u16`) | Total length of UDP header (`8`) + payload in bytes. |
| `checksum` | 2 B (`u16`) | Optional in IPv4 (`0` = disabled), mandatory in IPv6. |
