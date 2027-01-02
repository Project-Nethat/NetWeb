/**
 * articles_layers.js — L2–L7 Protocol Reference articles for the Readwire Wiki.
 */
export const WIKI_LAYERS_ARTICLES = [
  {
    id: 'osi-encapsulation',
    category: 'Protocol Reference (L2–L7)',
    level: 'Beginner',
    title: 'Packet Encapsulation: How Layers Stack on the Wire',
    summary: 'Understand how Link (L2), Network (L3), Transport (L4), and Application (L7) headers wrap each other.',
    sections: [
      {
        heading: 'Russian Nesting Dolls on the Wire',
        body: 'Every packet is a sequence of nested headers. On wired Ethernet, a frame starts with a 14-byte Ethernet II header (`ethertype = 0x0800` for IPv4), followed by a 20+ byte IPv4 header (`proto = 6` for TCP), followed by a 20+ byte TCP header (`dst_port = 443` for TLS or `80` for HTTP), followed by the application payload.',
      },
      {
        heading: 'How Trail (.trs) Dispatches Nested Layers',
        body: 'Trail mirrors this exact nesting with `next` directives:\n- `radiotap.trs` reads Radiotap + 802.11 header, then chains `next wifi_fc = wifi_fc` or `next ethertype = 0x888e`.\n- `ethernet.trs` reads Dst/Src MAC and EtherType, then chains `next ethertype = ethertype`.\n- `ipv4.trs` reads IHL, TTL, Protocol, Src/Dst IP, skips IPv4 options, and chains `next ip_proto = proto`.',
      },
    ],
  },
  {
    id: 'ethernet-arp-vlan',
    category: 'Protocol Reference (L2–L7)',
    level: 'Beginner',
    title: 'Ethernet II, 802.1Q VLANs & ARP',
    summary: 'MAC addressing, broadcast/multicast bits, VLAN tagging, and ARP request/reply resolution.',
    sections: [
      {
        heading: 'MAC Address Bits (OUI vs Randomized)',
        body: 'The first byte of a 6-byte MAC encodes two critical flags:\n- **Bit 0 (`0x01`):** `0` = Unicast, `1` = Multicast/Broadcast (`ff:ff:ff:ff:ff:ff`).\n- **Bit 1 (`0x02`):** `0` = Universal (burn-in OUI), `1` = Locally Administered (often used by randomized Wi-Fi MACs or lab test addresses like `02:de:ad:be:ef:01`).',
      },
      {
        heading: 'ARP (Address Resolution Protocol, id 1010)',
        body: 'ARP (`ethertype 0x0806`) maps an IPv4 address to a MAC address on the local LAN. Opcode `1` is a broadcast Request ("Who has `tpa`? Tell `sha`/`spa`"); Opcode `2` is a unicast Reply. In Readwire, right-clicking an ARP Request offers **Packet Specific Actions → Send ARP Reply**.',
      },
    ],
  },
  {
    id: 'ipv4-tcp-udp',
    category: 'Protocol Reference (L2–L7)',
    level: 'Intermediate',
    title: 'IPv4, ICMP, TCP & UDP Deep Dive',
    summary: 'IP headers, TTL, TCP 3-way handshake & flags (SYN/ACK/RST/FIN), and UDP stateless datagrams.',
    sections: [
      {
        heading: 'TCP Flags & State Transitions',
        body: 'TCP (`ip_proto 6`, id `3000`) provides reliable ordered streams via 1-byte flags: `SYN (0x02)` opens a connection, `SYN+ACK (0x12)` accepts it, `ACK (0x10)` acknowledges bytes, `FIN (0x01)` closes gracefully, and `RST (0x04)` aborts immediately. Use **Packet Specific Actions** on any captured TCP segment to craft a `SYN+ACK`, `ACK`, or `RST` with swapped IP/port pairs.',
      },
      {
        heading: 'ICMP & UDP Applications',
        body: '- **ICMP (`ip_proto 1`, id `3020`):** Type `8` is Echo Request (ping), Type `0` is Echo Reply.\n- **UDP (`ip_proto 17`, id `3010`):** Connectionless datagrams carrying DNS (`53`), DHCP (`67/68`), NTP (`123`), mDNS (`5353`), SNMP (`161/162`), and Syslog (`514`).',
      },
    ],
  },
  {
    id: 'l7-app-protocols',
    category: 'Protocol Reference (L2–L7)',
    level: 'Intermediate',
    title: 'Application Protocols: DNS, DHCP, HTTP, TLS, SSH & MQTT',
    summary: 'How Readwire identifies L7 protocols by both port and payload magic bytes.',
    sections: [
      {
        heading: 'Port-Based vs Magic-Byte Matching',
        body: 'Trail matches L7 protocols even on non-standard ports using `ascii[0, N]` and `bytes[0, N]` signatures:\n- **HTTP (`7010`):** `GET `, `POST `, `HTTP/`\n- **SSH (`7020`):** `SSH-`\n- **TLS (`7030`):** `0x1603` (Handshake) / `0x1703` (Application Data)\n- **FTP (`7040`) & SMTP (`7050`):** `USER `, `220 `, `EHLO `, `MAIL `',
      },
      {
        heading: 'Translating Unencrypted Payloads',
        body: 'Right-click any packet or `.trs` tree field and choose **Translate Unencrypted Data**. Readwire computes Shannon entropy and printable ASCII ratio: plaintext HTTP/DNS/SSIDs are decoded cleanly, while high-entropy TLS/SSH payloads are flagged as encrypted rather than printed as garbage.',
      },
    ],
  },
];
