# DNS, mDNS & SSDP (Trail IDs 7000, 7080, 7090)

## DNS — Domain Name System (`UDP/TCP port 53`, id 7000)

Translates human hostnames (`example.com`) into IPv4 (`A`), IPv6 (`AAAA`), mail (`MX`), or text (`TXT`) records.

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `tx_id` | 2 B (`u16`) | Transaction ID linking a Query to its exact Response. |
| `flags` | 2 B (`u16`) | `QR` (`0`=Query, `1`=Reply), `Opcode` (`0`=Standard), `RD` (Recursion Desired), `RA` (Recursion Available), `RCODE` (`0`=NoError, `3`=NXDOMAIN). |
| `qdcount` | 2 B (`u16`) | Number of Questions. |
| `ancount` | 2 B (`u16`) | Number of Answer Resource Records. |
| `nscount` | 2 B (`u16`) | Number of Authority RRs. |
| `arcount` | 2 B (`u16`) | Number of Additional RRs. |
| `body` | `rest` | DNS Question/Answer wire labels (length-prefixed domain segments + compression pointers `0xC0xx`). |

## mDNS (`UDP 5353`, id 7080) & SSDP (`UDP 1900`, id 7090)

- **mDNS (Multicast DNS):** Zero-config local `.local` discovery (`224.0.0.251` / `ff02::fb`) used by AirPrint, Chromecast, and Avahi.
- **SSDP:** HTTP-like `M-SEARCH` / `NOTIFY` multicast (`239.255.255.250:1900`) used by UPnP smart TVs, routers, and media servers.
