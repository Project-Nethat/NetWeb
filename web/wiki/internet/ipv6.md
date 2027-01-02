# IPv6 Header (Trail ID 2010)

When IPv4 was designed, 4.3 billion addresses sounded inexhaustible. By the 1990s, smartphones, laptops, and cloud servers were multiplying so fast that the Internet Engineering Task Force (IETF) designed **IPv6 (RFC 8200)**—not just to expand addresses from 32 bits to **128 bits** ($3.4 \times 10^{38}$ addresses), but also to clean up decades of IPv4 router bottlenecks.

Think of IPv6 as redesigning the postal envelope from scratch after watching mail carriers struggle for twenty years. The designers removed variable-length options from the main header, removed the header checksum (leaving integrity checks to L2 and L4), and forbade intermediate routers from fragmenting packets. The result is a sleek, **fixed 40-byte header (`ethertype == 0x86dd`, Trail ID `2010`)** that routers can parse at wire speed without ever recalculating a checksum.

> [!NOTE]
> In Readwire, the IPv6 dissector registers under **Trail ID `2010`** when Ethernet reports `ethertype == 0x86dd`. Even though IPv6 addresses are four times longer than IPv4 addresses, the IPv6 base header actually has **fewer fields** (8 fields vs. 12+ in IPv4)!

---

## IPv6 40-Byte Header Layout (Visual Bit Map)

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|Version| Traffic Class |           Flow Label                  |  Bytes 0–3
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|         Payload Length        |  Next Header  |   Hop Limit   |  Bytes 4–7
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                                                               |
+                                                               +
|                                                               |
+                         Source Address                        +  Bytes 8–23
|                           (128 bits)                          |
+                                                               +
|                                                               |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                                                               |
+                                                               +
|                                                               |
+                      Destination Address                      +  Bytes 24–39
|                           (128 bits)                          |
+                                                               +
|                                                               |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

---

## Complete 40-Byte Field Breakdown

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0–3` | `ver_tc_fl` | 4 B | `u32` | Bits `0–3`: **Version (`6`)**; Bits `4–11`: **Traffic Class** (6-bit DSCP + 2-bit ECN); Bits `12–31`: **Flow Label** (20-bit flow ID for ECMP load balancing). |
| `4–5` | `payload_len` | 2 B | `u16` | Length of everything *after* the 40-byte IPv6 base header (extension headers + L4 payload), in bytes (max `65535`). |
| `6` | `next_hdr` | 1 B | `u8` | Next protocol or extension header: `6` TCP, `17` UDP, `58` ICMPv6, `0` Hop-by-Hop, `43` Routing, `44` Fragment, `50` ESP, `51` AH. |
| `7` | `hop_limit` | 1 B | `u8` | Equivalent to IPv4 `ttl` (decremented by 1 per router hop; dropped with ICMPv6 Time Exceeded when `0`). |
| `8–23` | `src_ip` | 16 B | `ipv6` | 128-bit Source IPv6 address (e.g., `fe80::...` link-local or `2001:db8::...` global unicast). |
| `24–39` | `dst_ip` | 16 B | `ipv6` | 128-bit Destination IPv6 address (e.g., `ff02::1` all-nodes multicast, `2606:4700:4700::1111`). |

---

## Understanding IPv6 Addressing Notation

A 128-bit address written in hexadecimal is 32 hex digits, grouped into eight 16-bit blocks (hextets) separated by colons:
`2001:0db8:0000:0000:0000:ff00:0042:8329`

Two compression rules (RFC 5952) make IPv6 addresses human-friendly:
1. **Omit leading zeros** in each 4-digit group: `0db8` → `db8`, `0042` → `42`, `0000` → `0`.
2. **Replace one contiguous run of all-zero groups** with `::` (allowed only *once* per address so the length remains unambiguous):
   `2001:db8::ff00:42:8329`.

### Essential IPv6 Address Prefixes You Will See in Captures

| Prefix | Scope / Name | Everyday Meaning |
| :--- | :--- | :--- |
| `::1/128` | Loopback | Equivalent to IPv4 `127.0.0.1` (`localhost`). |
| `::/128` | Unspecified | Used during initial DAD / DHCPv6 before an address is assigned (`0.0.0.0` in IPv4). |
| `fe80::/10` | **Link-Local** | Auto-configured on every IPv6 interface; valid *only* on the local LAN/VLAN (never routed). Used heavily by NDP, SLAAC, and routing protocols. |
| `fc00::/7` (`fd00::/8`) | **Unique Local (ULA)** | Private internal addresses (analogous to RFC 1918 `10.0.0.0/8` or `192.168.0.0/16`). |
| `2000::/3` | **Global Unicast (GUA)** | Publicly routable Internet addresses (e.g., `2001:...`, `2606:...`, `2a00:...`). |
| `ff02::1` | **All-Nodes Multicast** | Every IPv6 device on the local link listens here (replaces IPv4 broadcast!). |
| `ff02::2` | **All-Routers Multicast** | Every IPv6 router on the local link listens here (targets Router Solicitations). |
| `ff02::1:ffXX:XXXX` | **Solicited-Node Multicast** | Used by Neighbor Solicitation to resolve a specific IPv6 address's MAC without waking up the whole LAN. |
| `ff02::fb` | **mDNSv6 Multicast** | Local `.local` zero-conf discovery over IPv6. |

> [!TIP]
> **IPv6 has NO broadcast!** There is no `255.255.255.255` in IPv6. Every discovery protocol (NDP, DHCPv6, mDNS) uses targeted **multicast** groups (`ff02::...`) so NIC hardware filters out traffic meant for other nodes.

---

## Deep Dive into Key IPv6 Header Fields

### 1. `ver_tc_fl` — Version, Traffic Class, and Flow Label

All three fields are packed into the first 32-bit word (`u32`):
- **Version (bits 0–3):** Always `6` (`0x6` in the very first nibble of the packet).
- **Traffic Class (bits 4–11):** Identical in function to IPv4's `tos` byte—top 6 bits are **DSCP**, bottom 2 bits are **ECN**.
- **Flow Label (bits 12–31):** A 20-bit pseudo-random number chosen by the sender for each connection (5-tuple). Why is this so clever? When a backbone router performs **ECMP (Equal-Cost Multi-Path)** load balancing, it can hash `(src_ip, dst_ip, flow_label)` without ever digging into extension headers or TCP/UDP ports—even if the payload is encrypted with IPsec!

### 2. `payload_len` vs. IPv4 `total_len`

Watch out for this classic off-by-40 trap:
- In **IPv4**, `total_len` **includes** the 20-byte IPv4 header.
- In **IPv6**, `payload_len` **excludes** the 40-byte base IPv6 header! It counts only the bytes *following* byte 39 (extension headers + L4 segment).

So an empty 20-byte TCP `ACK` over IPv6 has `payload_len == 20`, and the full IPv6 packet is $40 + 20 = 60$ bytes.

### 3. `next_hdr` & Extension Headers

Instead of bloating the base header with optional fields like IPv4 did, IPv6 chains **Extension Headers** between the 40-byte IPv6 header and the Layer 4 header. Each extension header has its own `next_hdr` byte pointing to the next header in the chain:

```text
[IPv6 Base (next_hdr=44)] → [Fragment Ext (next_hdr=17)] → [UDP Header] → [DNS Payload]
```

Common `next_hdr` values:
- `6`: TCP
- `17`: UDP
- `58`: ICMPv6 (note: NOT `1`! IPv4 ICMP is `1`, IPv6 ICMPv6 is `58`)
- `0`: Hop-by-Hop Options (inspected by every router, e.g., MLD Router Alert)
- `43`: Routing Header (source routing / Segment Routing SRv6)
- `44`: Fragment Header (8 bytes; created *only* by the original source host, never by intermediate routers)
- `50` / `51`: IPsec ESP / AH
- `59`: No Next Header (empty IPv6 packet)

### 4. Why IPv6 Removed the Header Checksum and Router Fragmentation

1. **No Header Checksum:** L2 Ethernet already has a 32-bit CRC (FCS), and L4 TCP, UDP, and ICMPv6 all compute mandatory checksums that include an IPv6 pseudo-header (`src_ip`, `dst_ip`, `payload_len`, `next_hdr`). Note that in IPv4, UDP checksums are optional (`0`), whereas in **IPv6, UDP checksums are mandatory** because IPv6 has no header checksum!
2. **No In-Network Fragmentation:** If an IPv6 packet is too large for the next hop's MTU, the router *never* fragments it. It drops the packet and sends an **ICMPv6 Packet Too Big (Type 2)** message with the link's MTU. Furthermore, IPv6 requires every link to support an MTU of at least **1280 bytes**.

---

## SLAAC vs. DHCPv6: How IPv6 Devices Get Addresses

One of the biggest surprises for newcomers coming from IPv4 is that **IPv6 does not require a DHCP server** to get onto the Internet. Instead, IPv6 supports two complementary autoconfiguration modes (often used together):

1. **SLAAC (Stateless Address Autoconfiguration, RFC 4862):**
   - Your device generates a link-local address (`fe80::...`) immediately on link-up and performs **DAD (Duplicate Address Detection)** via ICMPv6 Neighbor Solicitation (`type 135`) from `::`.
   - Next, it sends an ICMPv6 **Router Solicitation (`type 133`)** to `ff02::2`.
   - The local router replies with a **Router Advertisement (`type 134`)** containing the `/64` global prefix (e.g., `2001:db8:1234:5678::/64`), default gateway, MTU, and DNS servers (**RDNSS** option).
   - Your OS combines that `/64` prefix with a random privacy-preserving 64-bit interface ID (RFC 8981) and is online in milliseconds—with zero server state!
2. **DHCPv6 (`UDP ports 546 & 547`):**
   - Used in enterprise networks that want centralized lease logging, or in **Stateless DHCPv6** mode where SLAAC assigns the IPv6 address and DHCPv6 only hands out DNS/NTP options.
   - Controlled by two flags inside the Router Advertisement (`type 134`): **`M` (Managed)** = use Stateful DHCPv6 for addresses; **`O` (Other)** = use Stateless DHCPv6 for DNS/options.

---

## Byte-by-Byte Hex Walkthrough

Let us decode a real 40-byte IPv6 header carrying a 20-byte ICMPv6 Neighbor Solicitation (`next_hdr == 58`) from a link-local host `fe80::1` to the solicited-node multicast address `ff02::1:ff00:2`:

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
000e:   60 0a bc 12 00 20 3a ff fe 80 00 00 00 00 00 00   IPv6 bytes 0–15
001e:   00 00 00 00 00 00 00 01 ff 02 00 00 00 00 00 00   IPv6 bytes 16–31
002e:   00 00 00 01 ff 00 00 02                           IPv6 bytes 32–39
```

Let us walk through every single field:

1. **`60 0a bc 12`** (`ver_tc_fl`):
   - First nibble **`6`**: IPv6 (`Version = 6`).
   - Next 8 bits (`00` across nibbles 2–3): **Traffic Class = `0x00`** (DSCP 0, ECN 0).
   - Lower 20 bits (`a bc 12`): **Flow Label = `0xabc12`**.
2. **`00 20`** (`payload_len`):
   - `0x0020` = **32 bytes** of payload following the 40-byte IPv6 header (total IPv6 packet size = $40 + 32 = 72$ bytes).
3. **`3a`** (`next_hdr`):
   - `0x3a` = **58** → **ICMPv6** (`id 3040`) starts immediately at offset `0x0036`.
4. **`ff`** (`hop_limit`):
   - `0xff` = **255**. Why 255? Neighbor Discovery Protocol (NDP) packets *must* have `hop_limit == 255` so receivers can verify the packet never crossed a router (which would have decremented it to `254` or less)!
5. **`fe 80 00 00 00 00 00 00 00 00 00 00 00 00 00 01`** (`src_ip`, bytes 8–23):
   - Compressed notation: **`fe80::1`** (link-local address).
6. **`ff 02 00 00 00 00 00 00 00 00 00 01 ff 00 00 02`** (`dst_ip`, bytes 24–39):
   - Compressed notation: **`ff02::1:ff00:2`** (solicited-node multicast for an address ending in `::2`).

---

## Readwire UI Workflows for IPv6

1. **Isolating IPv6 Traffic:**
   - Filter with `ethertype == 0x86dd` to view all IPv6 packets.
   - Filter ICMPv6 Neighbor Discovery with `ethertype == 0x86dd && next_hdr == 58`.
2. **Distinguishing Link-Local vs. Global Traffic:**
   - In the packet list and `.trs` tree, watch whether `src_ip` starts with `fe80::` (local LAN only) or `2...` (Global Unicast). Many dual-stack apps try IPv6 first (**Happy Eyeballs**, RFC 8305) and fall back to IPv4 within 250 ms if IPv6 stalls.
3. **Verifying `hop_limit == 255` Security Checks:**
   - For Router Advertisements (`ICMPv6 type 134`) and Neighbor Solicitations (`135`), verify `hop_limit == 255` in the `.trs` tree. A lower value indicates a malformed or spoofed packet from off-link.

---

## Troubleshooting IPv6 Issues

| Symptom | Root Cause | Diagnostic Clues in Readwire |
| :--- | :--- | :--- |
| **Websites take 250 ms extra to load, then use IPv4** | Broken IPv6 connectivity + Happy Eyeballs fallback | You see IPv6 TCP `SYN` packets (`ethertype == 0x86dd`) with no `SYN-ACK`, followed ~250 ms later by an IPv4 `SYN` that succeeds. |
| **Host gets `fe80::` address but no internet** | Missing Router Advertisement (RA) or blocked ICMPv6 | Filter `next_hdr == 58`; look for Router Solicitations (`type 133`) with no Router Advertisement (`type 134`) reply. |
| **Large IPv6 downloads stall** | ICMPv6 `Packet Too Big` (`type 2`) blocked by firewall | Over-zealous firewalls blocking all ICMPv6 break IPv6 Path MTU Discovery! Always allow ICMPv6 Types 1–4. |
| **Duplicate Address Detection (DAD) failure** | IPv6 address conflict on LAN | A Neighbor Solicitation from `::` (`src_ip == ::`) receives a Neighbor Advertisement from another MAC claiming the same target IP. |

Next, explore the control and diagnostic protocols that keep both IPv4 and IPv6 healthy in [ICMP, ICMPv6, IGMP, GRE & SCTP](icmp_igmp.md).
