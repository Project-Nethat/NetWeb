# TCP/IP Suite & Encapsulation (L3–L4)

If you have ever mailed a physical letter across the country, you already understand the core idea behind the **TCP/IP suite**. You do not hand a loose sheet of paper to a mail carrier and expect it to reach a specific desk inside an office building three states away. Instead, you write your message on paper (**Application Layer, L7**), place it inside an envelope addressed to a specific department or person (**Transport Layer, L4**), put that inside a shipping pouch labeled with the building's street address (**Network Layer, L3**), and hand it to a local courier van that only knows how to drive to the next sorting facility down the road (**Link Layer, L2**).

At every sorting facility along the way, workers only read the outer shipping pouch to decide which truck to put it on next. They never open your letter, and they do not care whether the person inside the building is expecting a bill, a birthday card, or a contract. Only when the pouch arrives at the destination building does someone open it, read the department name, and deliver the sheet of paper to the right desk.

In computer networking, **Layer 2** (Ethernet or Wi-Fi) handles that single local hop—moving a frame from your laptop to your home router, or from one router interface to the next router across a fiber link. **Layer 3** (**IPv4** and **IPv6**) handles the global journey across dozens of interconnected networks and autonomous systems. **Layer 4** (**TCP**, **UDP**, and **SCTP**) delivers the payload to the exact running program on the destination machine using a **port number** (`80` for HTTP, `443` for HTTPS, `53` for DNS, `22` for SSH).

> [!NOTE]
> In Readwire, the **Trail** dissection engine mirrors this exact Russian-doll nesting. When you click a packet in the packet list, the `.trs` protocol tree displays each layer from outer to inner: Link (L2) → Network (L3) → Transport (L4) → Application (L7).

---

## Why Layering Matters (And Why It Breaks)

Before diving into bytes and headers, it helps to appreciate *why* the Internet is split into independent layers rather than one giant monolithic header.

1. **Hardware Independence:** Your web browser does not need to know whether your laptop is connected over Wi-Fi 6E, gigabit Ethernet, a 5G cellular modem, or a USB-C dongle. It hands bytes to the OS TCP stack, which wraps them in an IP packet. The link layer can swap from Wi-Fi to Ethernet mid-session (or across hops) without changing a single bit of the IP or TCP header.
2. **Stateless Core Routing:** Core Internet routers process tens of millions of packets per second. Because L3 routing information (`src_ip`, `dst_ip`, `ttl`/`hop_limit`) sits cleanly at the front of the IP header, routers do not need to parse TCP options or HTTP headers just to forward traffic.
3. **Multiplexing Many Apps on One IP:** A single laptop typically has one IPv4 address (like `192.168.1.42`), yet you can simultaneously stream music, run an SSH session, load ten browser tabs, and resolve DNS names. Layer 4 port numbers (`src_port` and `dst_port`) keep every conversation isolated.

> [!TIP]
> **Layer violations**—such as firewalls inspecting HTTP URLs, NAT gateways rewriting TCP ports, or routers fragmenting IP packets—are the source of some of the trickiest bugs you will ever troubleshoot in Readwire. Understanding where one layer ends and the next begins is your sharpest diagnostic tool.

---

## The Encapsulation Flow Step by Step

When an application sends data—say, your browser requests `http://example.com/`—the operating system kernel constructs the packet from the inside out, prepending headers at each layer:

1. **Application Layer (L7):** Produces raw application bytes, such as `GET / HTTP/1.1\r\nHost: example.com\r\n\r\n`. At this stage, there are no IP addresses or ports—just a stream of bytes or structured messages.
2. **Transport Layer (L4):** Prepends a **TCP** header (minimum 20 bytes) or **UDP** header (fixed 8 bytes) containing `src_port` (an ephemeral port chosen by your OS, e.g., `54321`) and `dst_port` (e.g., `80` or `443`). Together, the L4 header + L7 data form a **TCP segment** or **UDP datagram**.
3. **Network Layer (L3):** Prepends an **IPv4** header (minimum 20 bytes) or **IPv6** header (fixed 40 bytes) containing `src_ip`, `dst_ip`, and the next-layer protocol identifier (`proto` in IPv4, `next_hdr` in IPv6: `6` = TCP, `17` = UDP, `1` = ICMP, `58` = ICMPv6). This unit is an **IP packet**.
4. **Link Layer (L2):** Prepends an **Ethernet II** header (14 bytes: `dst_mac`, `src_mac`, `ethertype` `0x0800` for IPv4 or `0x86dd` for IPv6) or an **802.11 Wi-Fi** header + LLC/SNAP header (`0xAA 0xAA 0x03 ... 0x0800`). On the wire, Ethernet also appends a 4-byte Frame Check Sequence (FCS), though most OS packet-capture drivers strip the FCS before saving to PCAP.

### Layer-by-Layer Summary Table

| OSI / TCP-IP Layer | Unit Name | Typical Header Size | Key Addressing / Identifier | Common Protocols | Readwire Trail IDs |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L2 (Link)** | Frame | 14 B (Ethernet II) | 48-bit MAC Address, `ethertype` | Ethernet II, 802.11, ARP, VLAN (802.1Q) | `1000–1090` |
| **L3 (Network)** | Packet | 20+ B (IPv4) / 40 B (IPv6) | 32-bit IPv4 / 128-bit IPv6, `proto` | IPv4, IPv6, GRE, IPsec | `2000`, `2010`, `2020` |
| **L4 (Transport)** | Segment / Datagram | 20+ B (TCP) / 8 B (UDP) | 16-bit `src_port` & `dst_port` | TCP, UDP, SCTP, ICMP*, IGMP* | `3000–3050` |
| **L7 (Application)** | Message / Stream | Variable | Port number or Magic Bytes | HTTP, TLS, DNS, DHCP, SSH, MQTT | `7000–7110` |

*\*Note: Strictly speaking, ICMP, ICMPv6, and IGMP are Layer 3 control protocols that ride directly inside IP (`proto` 1, 58, 2), though dissectors often group them alongside L4 protocols because they sit immediately after the IP header.*

---

## How Demultiplexing Works on Receive

When a network card receives a frame from the wire, the operating system reverses the encapsulation process—a process called **demultiplexing**. Each header contains a single "pointer" field that tells the receiver which dissector (and which kernel handler) should read the bytes immediately following it:

| Outer Layer | Pointer Field | Value | Next Inner Layer Dissector |
| :--- | :--- | :--- | :--- |
| **Ethernet II** | `ethertype` (bytes 12–13) | `0x0800` | IPv4 (`id 2000`) |
| **Ethernet II** | `ethertype` (bytes 12–13) | `0x86dd` | IPv6 (`id 2010`) |
| **Ethernet II** | `ethertype` (bytes 12–13) | `0x0806` | ARP (`id 1020`) |
| **Ethernet II** | `ethertype` (bytes 12–13) | `0x8100` | 802.1Q VLAN Tag (reads inner `ethertype` 4 bytes later) |
| **IPv4** | `proto` (byte 9) | `1` | ICMP (`id 3020`) |
| **IPv4** | `proto` (byte 9) | `2` | IGMP (`id 3030`) |
| **IPv4** | `proto` (byte 9) | `6` | TCP (`id 3000`) |
| **IPv4** | `proto` (byte 9) | `17` | UDP (`id 3010`) |
| **IPv4** | `proto` (byte 9) | `47` | GRE Tunnel (`id 2020`) |
| **IPv4** | `proto` (byte 9) | `132` | SCTP (`id 3050`) |
| **IPv6** | `next_hdr` (byte 6) | `58` | ICMPv6 (`id 3040`) |
| **IPv6** | `next_hdr` (byte 6) | `6` / `17` | TCP (`id 3000`) / UDP (`id 3010`) |
| **IPv6** | `next_hdr` (byte 6) | `0`, `43`, `44`, `60` | IPv6 Extension Headers (chain to another `next_hdr`) |
| **TCP / UDP** | `dst_port` / `src_port` / Magic | `53`, `80`, `443`, `GET ` | DNS, HTTP, TLS, SSH, DHCP, etc. |

This chain of pointers is why a single corrupted byte in `ethertype` or `proto` causes the entire rest of the packet to decode as garbage—or fail to match any dissector at all.

---

## The 5-Tuple and Connection Identity

Network engineers constantly talk about the **5-tuple**. Because hundreds of packets from dozens of applications interleave on the same wire, Readwire (and every stateful firewall, router, and NAT box) groups packets into logical conversations or **flows** using five fields:

1. **Protocol** (`proto`: TCP `6`, UDP `17`, etc.)
2. **Source IP** (`src_ip`)
3. **Source Port** (`src_port`)
4. **Destination IP** (`dst_ip`)
5. **Destination Port** (`dst_port`)

Think of the 5-tuple as the unique reservation number for a single conversation. If you open two tabs to the same web server (`93.184.216.34:443`), your browser opens two separate TCP connections. Both share the same `proto` (`6`), `src_ip`, `dst_ip`, and `dst_port` (`443`), so the *only* thing distinguishing Tab 1 from Tab 2 is the **ephemeral `src_port`** assigned by your OS (for example, `51822` vs `51823`).

> [!IMPORTANT]
> When a packet traverses a **NAT (Network Address Translation)** router—like your home Wi-Fi router—the router rewrites `src_ip` (from your private `192.168.1.42` to your ISP's public IP) and often rewrites `src_port` too, storing a mapping table so returning packets can be translated back to your laptop.

---

## Network Byte Order (Big-Endian) and Alignment

One detail that trips up newcomers reading raw hex dumps is **byte order**. Most modern CPUs (x86_64, ARM64) store multi-byte integers in memory in **Little-Endian** order (least significant byte first). However, the designers of the Internet standardized on **Big-Endian**—also called **Network Byte Order**—where the most significant byte comes first, just like how we write normal decimal numbers left-to-right.

For example, port `443` (HTTPS) in hexadecimal is `0x01BB`:
- On the wire (Big-Endian): `01 bb`
- In x86 memory (Little-Endian): `bb 01`

Similarly, IPv4 `total_len` of `1500` bytes (`0x05DC`) appears on the wire as `05 dc`, and the Ethernet type for IPv4 (`0x0800`) appears as `08 00`. Whenever you read L2, L3, or L4 headers in Readwire's Hex Pane, you read multi-byte numbers straight left-to-right.

---

## MTU, MSS, and Path MTU Discovery

Every link technology has a **Maximum Transmission Unit (MTU)**—the largest L3 packet (IP header + payload) it can carry in a single L2 frame without splitting it up.
- Standard Ethernet II has an **MTU of 1500 bytes** (plus the 14-byte Ethernet header = 1514 bytes on the wire, or 1518 with a 4-byte VLAN tag).
- PPPoE DSL links often drop the MTU to **1492 bytes** (consuming 8 bytes for PPPoE/PPP overhead).
- VPN tunnels (WireGuard, IPsec, GRE) add outer IP + tunnel headers, shrinking the inner MTU to **1280–1420 bytes**.

To avoid inefficient IP fragmentation, TCP negotiates a **Maximum Segment Size (MSS)** during the 3-way handshake. MSS specifies the maximum *TCP payload* size—excluding both the 20-byte IPv4 header and 20-byte TCP header:

$$\text{MSS} = \text{MTU} - \text{IP Header} - \text{TCP Header}$$

For standard 1500-byte Ethernet over IPv4, $\text{MSS} = 1500 - 20 - 20 = 1460$ bytes. Over IPv6 (with its 40-byte header), $\text{MSS} = 1500 - 40 - 20 = 1440$ bytes.

---

## NAT, Port Forwarding, and Stateful Firewalls

Because IPv4 ran out of public addresses, almost every home and office network uses **NAT (Network Address Translation)**—specifically **NAPT (Network Address Port Translation)**—to share a single public IPv4 address among dozens of private devices (`192.168.x.x`, `10.x.x.x`, `172.16.x.x`).

Here is what happens to the L3 and L4 headers as a packet leaves your laptop (`192.168.1.50:54321`) for `93.184.216.34:443` through a home router whose public WAN IP is `203.0.113.7`:

1. **LAN Side (Laptop → Router):**
   - L2 MACs: `laptop_mac → router_lan_mac`
   - L3 IPs: `192.168.1.50 → 93.184.216.34`
   - L4 Ports: `54321 → 443`
2. **Router NAT Translation:**
   - The router records a mapping in its state table: `(TCP, 192.168.1.50, 54321) ↔ (TCP, 203.0.113.7, 41002)`.
   - It rewrites `src_ip` to `203.0.113.7`, rewrites `src_port` to `41002` (to avoid collisions if another device on the LAN also happened to pick `54321`), decrements `ttl` by 1, and recalculates both the **IPv4 header checksum** and the **TCP/UDP checksum** (because changing `src_ip` or `src_port` changes the L4 pseudo-header!).
3. **WAN Side (Router → ISP → Server):**
   - L2 MACs: `router_wan_mac → isp_gateway_mac`
   - L3 IPs: `203.0.113.7 → 93.184.216.34`
   - L4 Ports: `41002 → 443`

When the server replies to `203.0.113.7:41002`, the router looks up `41002` in its NAT table, rewrites `dst_ip` back to `192.168.1.50` and `dst_port` back to `54321`, and forwards the frame onto your Wi-Fi or Ethernet LAN. Notice how **Link Layer (L2) MAC addresses change at every single hop**, whereas **IP and Port fields stay constant end-to-end—unless a NAT gateway sits in the middle**.

---

## Byte-by-Byte Encapsulation Hex Walkthrough

Let us trace a real 74-byte Ethernet frame carrying an IPv4 TCP `SYN` packet from `192.168.1.50:54321` to `93.184.216.34:443`. Notice how every layer sits back-to-back with zero gaps:

```text
Offset  Hex Bytes                                         Layer
------  ------------------------------------------------  --------------------------
0000:   00 11 22 33 44 55 aa bb cc dd ee ff 08 00         [L2] Ethernet II (14 B)
000e:   45 00 00 3c 1a 2b 40 00 40 06 b1 e6 c0 a8 01 32   [L3] IPv4 Header (bytes 0–15)
001e:   5d b8 d8 22                                       [L3] IPv4 Header (bytes 16–19)
0022:   d4 31 01 bb 12 34 56 78 00 00 00 00 a0 02 fa f0   [L4] TCP Header (bytes 0–15)
0032:   7c 21 00 00 02 04 05 b4 04 02 08 0a 00 11 22 33   [L4] TCP Header + Options
0042:   00 00 00 00 01 03 03 07                           [L4] TCP Options (cont.)
```

Let us decode the exact handoff bytes between layers:

1. **L2 Ethernet II (`0x0000–0x000d`, 14 bytes):**
   - `00 11 22 33 44 55` — Destination MAC (your local router's interface).
   - `aa bb cc dd ee ff` — Source MAC (your laptop's NIC).
   - `08 00` — `ethertype == 0x0800`. This tells Readwire: *"Hand byte `0x000e` to the IPv4 dissector (`id 2000`)."*
2. **L3 IPv4 (`0x000e–0x0021`, 20 bytes):**
   - `45` — Version `4`, IHL `5` ($5 \times 4 = 20$ bytes). Because IHL is `5`, we know L4 starts at `0x000e + 20 = 0x0022`.
   - `00 3c` — `total_len = 60` bytes (20-byte IPv4 header + 40-byte TCP header).
   - `40` (at offset `0x0016`) — `ttl = 64`.
   - `06` (at offset `0x0017`) — `proto = 6`. This tells Readwire: *"Hand byte `0x0022` to the TCP dissector (`id 3000`)."*
   - `c0 a8 01 32` — `src_ip = 192.168.1.50`.
   - `5d b8 d8 22` — `dst_ip = 93.184.216.34`.
3. **L4 TCP (`0x0022–0x0049`, 40 bytes):**
   - `d4 31` — `src_port = 0xd431 = 54321`.
   - `01 bb` — `dst_port = 0x01bb = 443` (HTTPS).
   - `a0 02` — Data Offset `0xa` ($10 \times 4 = 40$ bytes, so 20 bytes base + 20 bytes options), Flags `0x002` (`SYN`).
   - Since there are 0 bytes of L7 payload (`total_len` 60 = 20 IP + 40 TCP), dissection stops cleanly at `0x004a`.

---

## Readwire UI Workflows for L3–L4 Analysis

Readwire is built to make navigating between encapsulation layers effortless:

1. **Inspecting the `.trs` Layer Tree:**
   - Click any packet in the packet list to open its **Protocol Tree** (`.trs` view).
   - Expand **Ethernet II** → **IPv4** → **TCP** (or **UDP**). Clicking any field in the tree—such as `proto` or `dst_port`—highlights the exact corresponding bytes in the **Hex Pane** below so you can verify offsets visually.
2. **Filtering by Layer and Trail ID:**
   - Use Trail expressions in the filter bar to isolate specific layers or handoffs:
     - `ethertype == 0x0800` — Show all IPv4 packets.
     - `ethertype == 0x86dd` — Show all IPv6 packets.
     - `ip_proto == 6` — Show all TCP traffic regardless of IPv4/IPv6.
     - `ip_proto == 17 && dst_port == 53` — Isolate outbound DNS queries over UDP.
3. **Checking Overhead & Payload Sizes:**
   - Compare the capture frame length against `ipv4.total_len` (or `ipv6.payload_len + 40`) and `tcp.data_off` to spot padding, VLAN tags, or truncated captures.
4. **Following a 5-Tuple Conversation:**
   - Right-click any TCP or UDP packet and select **Follow Stream** (or filter by the 5-tuple) to isolate a single application conversation from background noise.

---

## Troubleshooting Common Encapsulation Issues

| Symptom in Readwire | Likely Cause | What to Check |
| :--- | :--- | :--- |
| **Packet stops decoding after Ethernet** | Unrecognized `ethertype` (e.g., `0x88a8` QinQ or proprietary tag) | Inspect bytes `12–13` in the Hex Pane; check for nested VLAN headers. |
| **Packet stops decoding after IPv4/IPv6** | Non-zero `fragment_offset` or `MF` flag (`0x2000`) | Only the first IP fragment contains the L4 TCP/UDP header! Subsequent fragments have no L4 header. |
| **TCP/UDP checksum marked invalid on local captures** | NIC Checksum Offloading | On the capturing host, the OS hands an un-checksummed packet to the NIC; Wireshark/Readwire captures it *before* the NIC fills in the checksum. |
| **Connection stalls after handshake on VPN/PPPoE** | Path MTU Blackhole | Large packets (`total_len == 1500`) with `DF` set are silently dropped by an intermediate router whose ICMP "Fragmentation Needed" is blocked. |
| **Unexpected `src_ip` or `src_port` mid-path** | NAT / Load Balancer | Compare captures taken on the client side vs. server side; match on TCP `seq` numbers or TLS `Random` bytes when IPs/ports change. |

Now that you have the big picture of how headers wrap around your data, explore the individual Layer 3 and Layer 4 guides—starting with [IPv4](ipv4.md) and [IPv6](ipv6.md), or jump straight to [TCP](tcp.md) and [UDP](udp.md).
