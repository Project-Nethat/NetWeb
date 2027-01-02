# ICMP, ICMPv6, IGMP, GRE & SCTP (Trail IDs 2020, 3020–3050)

## ICMP (`ip_proto == 1`, id 3020)

Used for diagnostics (`ping`, `traceroute`) and network error reporting:

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `type` | 1 B (`u8`) | `8` Echo Request, `0` Echo Reply, `3` Destination Unreachable, `11` Time Exceeded. |
| `code` | 1 B (`u8`) | Sub-reason (e.g. Type `3` Code `3` = Port Unreachable). |
| `checksum` | 2 B (`u16`) | Checksum over ICMP header + body. |
| `rest_hdr` | 4 B (`u32`) | Echo Identifier + Sequence Number (for `type 8/0`). |

## ICMPv6 (`ip_proto == 58`, id 3040)

Replaces both ICMP and ARP in IPv6 via **Neighbor Discovery Protocol (NDP)**:
- `128` / `129`: Echo Request / Reply
- `133` / `134`: Router Solicitation / Advertisement (SLAAC autoconfiguration)
- `135` / `136`: Neighbor Solicitation / Advertisement (replaces ARP!)

## IGMP (`ip_proto == 2`, id 3030), GRE (`ip_proto == 47`, id 2020) & SCTP (`ip_proto == 132`, id 3050)

- **IGMP:** Manages IPv4 multicast group joins/leaves (`224.0.0.0/4`).
- **GRE:** Generic Routing Encapsulation wraps L2/L3 packets inside an IP tunnel (`protocol` EtherType inside GRE header).
- **SCTP:** Message-oriented, multi-homed reliable transport used in telecom signaling (5G/LTE Diameter/S1AP) and WebRTC DataChannels.
