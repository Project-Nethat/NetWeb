# IPv4 Header (Trail ID 2000)

Think of **IPv4 (Internet Protocol version 4)** as the universal postal envelope of the modern Internet. Even though it was designed in the early 1980s (RFC 791), the vast majority of enterprise networks, cloud VPCs, and home Wi-Fi routers still rely on it every millisecond. Every time your device sends data over IPv4, the operating system wraps the transport segment (TCP, UDP, ICMP, etc.) in an **IPv4 Header (`ethertype == 0x0800`, Trail ID `2000`)** that is at least **20 bytes long**, encoded in **Big-Endian** (network byte order).

Why 20 bytes? Because every router on the Internet needs just enough information on the outside of the envelope to answer four questions:
1. *How big is this envelope, and where does the letter inside start?* (`ver_ihl`, `total_len`)
2. *Who sent it, and where is it going?* (`src_ip`, `dst_ip`)
3. *Has this packet been looping in circles forever?* (`ttl`)
4. *Is the envelope damaged, or split into pieces, and what is inside?* (`checksum`, `id`, `flags_frag`, `proto`)

> [!NOTE]
> In Readwire, the IPv4 dissector registers under **Trail ID `2000`** whenever Layer 2 reports `ethertype == 0x0800` (or when an IPv4 packet is encapsulated inside a tunnel like GRE or VXLAN).

---

## IPv4 Header Layout (Visual Bit Map)

Each row below represents **32 bits (4 bytes)**. Standard IPv4 headers without options are exactly 5 rows (20 bytes):

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|Version|  IHL  |   DSCP    |ECN|          Total Length         |  Bytes 0–3
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|         Identification        |Flags|      Fragment Offset    |  Bytes 4–7
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|  Time to Live |    Protocol   |         Header Checksum       |  Bytes 8–11
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                       Source IP Address                       |  Bytes 12–15
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                    Destination IP Address                     |  Bytes 16–19
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                    Options (if IHL > 5) + Padding             |  Bytes 20+
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

---

## Complete Field Breakdown

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `ver_ihl` | 1 B | `u8` | Upper 4 bits = **Version** (always `4` for IPv4); lower 4 bits = **IHL** (Internet Header Length in 32-bit words; `5` = 20 bytes, `> 5` means IPv4 Options follow, max `15` = 60 bytes). |
| `1` | `tos` | 1 B | `u8` | Upper 6 bits = **DSCP** (Differentiated Services Code Point for QoS traffic classes); lower 2 bits = **ECN** (Explicit Congestion Notification). |
| `2–3` | `total_len` | 2 B | `u16` | Total IPv4 packet length (header + payload) in bytes (min `20`, max `65535`). |
| `4–5` | `id` | 2 B | `u16` | Identification number shared by all fragments of the same original IP packet so the receiver can reassemble them. |
| `6–7` | `flags_frag` | 2 B | `u16` | Top 3 bits = **Flags** (`0` Reserved, `DF` = Don't Fragment `0x4000`, `MF` = More Fragments `0x2000`); lower 13 bits = **Fragment Offset** (in 8-byte units). |
| `8` | `ttl` | 1 B | `u8` | **Time To Live:** Decremented by 1 at every router hop; packet is dropped with ICMP Time Exceeded (`type 11`) when `ttl == 0`. |
| `9` | `proto` | 1 B | `u8` | Inner L4 protocol: `1` ICMP, `2` IGMP, `6` TCP, `17` UDP, `47` GRE, `50` ESP, `132` SCTP. |
| `10–11` | `checksum` | 2 B | `u16` | Header-only 1's-complement checksum. Recomputed at every router hop because `ttl` changes. |
| `12–15` | `src_ip` | 4 B | `ipv4` | 32-bit Source IPv4 address (e.g., `192.168.1.50`). |
| `16–19` | `dst_ip` | 4 B | `ipv4` | 32-bit Destination IPv4 address (e.g., `93.184.216.34`). |
| `20+` | `options` | `(IHL-5)*4` B | bytes | Optional IPv4 options (Timestamp, Record Route, Router Alert). Rarely seen on the public Internet. |

---

## Deep Dive into Every Critical Field

### 1. `ver_ihl` — Version & Header Length (`0x45`)

Almost every IPv4 packet you will ever see starts with the hex byte `0x45`:
- Upper nibble `4`: IP version 4.
- Lower nibble `5`: Header length is $5 \times 4 = 20$ bytes.

Why measure header length in 32-bit (4-byte) words instead of bytes? Because a 4-bit field can only hold values `0–15`. Measuring in 4-byte words lets `IHL` describe headers up to $15 \times 4 = 60$ bytes long! If you ever see `0x46` (`24` bytes) or `0x47` (`28` bytes), an IPv4 option such as **Router Alert** (used by IGMP/RSVP) is present.

### 2. `tos` — DSCP & ECN (Quality of Service)

Originally called **Type of Service (ToS)**, this byte was split by RFC 2474 and RFC 3168 into two independent mechanisms:
- **DSCP (top 6 bits, `tos >> 2`):** Lets switches and routers prioritize latency-sensitive traffic (like VoIP or video conferencing) over bulk downloads.
  - `0` (`0x00`): Best Effort (default for normal web/app traffic).
  - `46` (`EF` — Expedited Forwarding, byte `0xb8` with ECN=0): VoIP / real-time audio.
  - `34` (`AF41`): Interactive video.
- **ECN (bottom 2 bits, `tos & 0x03`):** Allows routers to signal congestion *without dropping packets*:
  - `00` (`0`): Not-ECT (ECN not supported).
  - `10` (`2`): ECT(0) — ECN-capable transport.
  - `01` (`1`): ECT(1) — ECN-capable transport (used by L4S).
  - `11` (`3`): **CE (Congestion Experienced)** — Router is congested! The receiver echoes this back via TCP's `ECE` flag.

### 3. `total_len` — Why Ethernet Padding Exists

`total_len` tells the receiver the exact length of the IPv4 packet, including its 20+ byte header and L4 payload. This matters because Ethernet II frames have a **minimum size of 60 bytes** (excluding the 4-byte FCS). If you send a tiny 28-byte packet (20-byte IPv4 + 8-byte UDP) or a 40-byte TCP `ACK`, Ethernet pads the end of the frame with `0x00` bytes to reach 60 bytes. The IPv4 stack uses `total_len` to know where real data ends and Ethernet padding begins!

### 4. `id` and `flags_frag` — Fragmentation in Action

When a router receives an IPv4 packet larger than the next hop's MTU, it checks the **DF (Don't Fragment)** bit (`0x4000`):
- If **`DF == 1`**: The router **drops** the packet and sends back an **ICMP Type 3 Code 4** (*Fragmentation Needed and DF Set*) message telling the sender the smaller MTU. Most modern TCP stacks set `DF=1` to perform Path MTU Discovery (PMTUD).
- If **`DF == 0`**: The router splits the payload into multiple smaller IPv4 packets:
  - Every fragment keeps the same **`id`** so the destination knows they belong together.
  - All fragments *except the last* set **`MF == 1`** (More Fragments, `0x2000`).
  - The **Fragment Offset** (lower 13 bits) records where this chunk belongs in units of **8 bytes**. For example, if the first fragment carries 1480 bytes of payload, the second fragment has `frag_offset = 1480 / 8 = 185`.

> [!WARNING]
> Because only the **first fragment** (`frag_offset == 0`) contains the TCP or UDP header, intermediate firewalls often drop non-first fragments, or dissectors cannot show port numbers on them. In Readwire, look for `flags_frag & 0x1fff != 0` to spot trailing fragments.

### 5. `ttl` — Fingerprinting OSes and Hop Counts

Each router subtracts `1` from `ttl` before forwarding. You can often guess the sender's operating system just by looking at the initial `ttl` in a local capture:

| Initial TTL | Common Operating Systems / Devices |
| :--- | :--- |
| **`64`** | Linux, macOS, iOS, Android, FreeBSD |
| **`128`** | Windows (all modern desktop and server versions) |
| **`255`** | Cisco IOS, network routers, Solaris, some embedded IoT |

If you capture a packet from a public server and see `ttl == 53`, and you know it is likely a Linux server (started at `64`), you can immediately infer the packet crossed $64 - 53 = 11$ router hops to reach you!

### 6. `checksum` — Header-Only Protection

Unlike TCP and UDP, IPv4's `checksum` covers **only the 20+ byte IPv4 header**, never the payload. Why? Because routers decrement `ttl` at every hop; if the checksum covered the payload, every router would have to re-hash 1,500 bytes of user data at every hop. Instead, routers incrementally update the 16-bit 1's-complement checksum in a single CPU instruction.

---

## IPv4 Subnetting, CIDR, and Special Ranges

When you see an IPv4 address written as `192.168.1.50/24`, the `/24` (**CIDR prefix length**) tells you that the first `24` bits (`192.168.1`) identify the **network**, and the remaining `8` bits (`.50`) identify the **host** on that local subnet.
- **Network Address (`.0`):** `192.168.1.0` — identifies the subnet itself; never assigned to a host.
- **Subnet Broadcast (`.255`):** `192.168.1.255` — delivers a packet to *every* host on the `192.168.1.0/24` LAN (mapped to Ethernet broadcast `ff:ff:ff:ff:ff:ff`).
- **Limited Broadcast:** `255.255.255.255` — never routed beyond the local link; used by **DHCP** before a device knows its subnet.

### Essential Reserved IPv4 Ranges

| CIDR Block | Scope / Name | Where You See It in Captures |
| :--- | :--- | :--- |
| `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` | **RFC 1918 Private** | Home LANs, corporate networks, Docker/Kubernetes bridges, cloud VPCs. |
| `100.64.0.0/10` | **CGNAT (RFC 6598)** | Carrier-Grade NAT used by ISPs and Tailscale VPN (`100.x.y.z`). |
| `127.0.0.0/8` | **Loopback** | Localhost (`127.0.0.1`) traffic staying inside the OS kernel. |
| `169.254.0.0/16` | **Link-Local / APIPA** | Self-assigned IP when DHCP fails (`169.254.x.x`), plus AWS/GCP metadata (`169.254.169.254`). |
| `224.0.0.0/4` | **Multicast** | `224.0.0.251` (mDNS), `239.255.255.250` (SSDP), IGMP groups. |

---

## Byte-by-Byte Hex Walkthrough

Let us decode a real 20-byte IPv4 header captured from a Linux host (`192.168.1.50`) sending a TCP packet to `93.184.216.34`:

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
000e:   45 00 00 3c 1a 2b 40 00 40 06 b1 e6 c0 a8 01 32   IPv4 bytes 0–15
001e:   5d b8 d8 22                                       IPv4 bytes 16–19
```

Let us walk through every single field:

1. **`45`** (`ver_ihl`):
   - `4` = IPv4.
   - `5` = IHL is $5 \times 4 = 20$ bytes (no IPv4 options).
2. **`00`** (`tos`):
   - DSCP = `0` (Best Effort), ECN = `00` (Not-ECT).
3. **`00 3c`** (`total_len`):
   - `0x003c` = **60 bytes** total (20-byte IPv4 header + 40-byte TCP segment).
4. **`1a 2b`** (`id`):
   - Identification = `0x1a2b` (`6699`).
5. **`40 00`** (`flags_frag`):
   - `0x4000` in binary is `0100 0000 0000 0000`.
   - Bit 1 (`0x4000`) is **1** → `DF` (Don't Fragment) is set!
   - `MF` is `0`, Fragment Offset is `0`.
6. **`40`** (`ttl`):
   - `0x40` = **64** (classic Linux/macOS initial TTL).
7. **`06`** (`proto`):
   - `0x06` = **6** → **TCP** (`id 3000`).
8. **`b1 e6`** (`checksum`):
   - Header checksum = `0xb1e6`. Let's verify! Sum the ten 16-bit words (with checksum = `0x0000`):
     `4500 + 003c + 1a2b + 4000 + 4006 + 0000 + c0a8 + 0132 + 5db8 + d822 = 0x24e17`.
     Fold the carry `2`: `0x4e17 + 0x0002 = 0x4e19`.
     1's-complement (`~0x4e19 & 0xffff`) = **`0xb1e6`**! Exact match.
9. **`c0 a8 01 32`** (`src_ip`):
   - `0xc0` = 192, `0xa8` = 168, `0x01` = 1, `0x32` = 50 → **`192.168.1.50`**.
10. **`5d b8 d8 22`** (`dst_ip`):
    - `0x5d` = 93, `0xb8` = 184, `0xd8` = 216, `0x22` = 34 → **`93.184.216.34`**.

---

## Readwire UI Workflows for IPv4

1. **Filtering by IPv4 Addresses & Subnets:**
   - Match exact host: `src_ip == 192.168.1.50` or `dst_ip == 93.184.216.34`.
   - Match all IPv4 packets: `ethertype == 0x0800`.
2. **Hunting for Fragmentation & Non-Standard Headers:**
   - Filter for packets with IPv4 Options (`IHL > 5`): `(ver_ihl & 0x0f) > 5`.
   - Filter for fragmented packets (`MF` set or `frag_offset > 0`): `(flags_frag & 0x3fff) != 0`.
3. **Spotting Routing Loops & Asymmetric Paths:**
   - Sort or scan the `ttl` column in the `.trs` tree for the same `src_ip`. Sudden jumps in `ttl` (e.g., `52` alternating with `41`) reveal asymmetric routing or ECMP path changes; `ttl == 1` or `0` points to an imminent routing loop drop.
4. **Checking QoS Markings:**
   - Inspect `tos` when debugging VoIP choppiness or congestion. If `tos & 0x03 == 3`, a router along the path actively marked the packet with **CE (Congestion Experienced)**.

---

## Troubleshooting IPv4 Issues

| Symptom | Root Cause | Diagnostic Clues in Readwire |
| :--- | :--- | :--- |
| **Packets arrive with `ttl == 1` or vanish mid-path** | Routing loop or traceroute probe | Look for ICMP `type == 11` (Time Exceeded) referencing the dropped packet's `src_ip`/`dst_ip`. |
| **Large transfers hang while `ping` works** | PMTUD Blackhole (`DF=1` hitting a low-MTU link) | Outbound packets of `total_len == 1500` with `flags_frag == 0x4000` are retransmitted repeatedly with no `ACK`. |
| **Checksum errors on every outbound packet** | NIC Hardware Checksum Offload | Only `src_ip == <local_host>` fails checksum; inbound packets from remote hosts pass. Safe to ignore. |
| **Duplicate packets with decreasing TTL** | Capture taken on a span port seeing both pre- and post-NAT/routed hops | Same `id` and `total_len`, but `ttl` differs by `1` and MAC addresses differ. |

For the modern 128-bit successor that eliminates header checksums and in-network fragmentation, see [IPv6](ipv6.md).
