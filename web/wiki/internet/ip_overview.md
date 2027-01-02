# TCP/IP Suite & Encapsulation (L3–L4)

While Layer 2 (Ethernet / Wi-Fi) delivers frames across a **single local hop**, Layer 3 (**IPv4 / IPv6**) routes packets across multiple networks/routers around the world, and Layer 4 (**TCP / UDP / SCTP**) delivers data to a specific application port (`80` HTTP, `443` HTTPS, `53` DNS, `22` SSH).

## Encapsulation Flow

1. **Application (L7)** produces bytes (e.g., `GET / HTTP/1.1`).
2. **Transport (L4)** prepends a TCP (20+ B) or UDP (8 B) header with `src_port` and `dst_port`.
3. **Network (L3)** prepends an IPv4 (20+ B) or IPv6 (40 B) header with `src_ip`, `dst_ip`, and `proto` (`6` = TCP, `17` = UDP, `1` = ICMP).
4. **Link (L2)** prepends Ethernet II (`0x0800` / `0x86dd`) or 802.11 + LLC/SNAP.
