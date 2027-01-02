# ICMP, ICMPv6, IGMP, GRE & SCTP (Trail IDs 2020, 3020–3050)

If TCP and UDP are the delivery trucks carrying your applications' cargo, then **ICMP**, **ICMPv6**, and **IGMP** are the road signs, traffic cops, and emergency flares of the Internet. They do not carry web pages or video streams; instead, they report dead ends, measure round-trip latency, discover local routers, and manage multicast TV subscriptions. Meanwhile, **GRE** builds virtual tunnels across the public Internet, and **SCTP** powers carrier-grade telecom signaling and WebRTC data channels.

In Readwire, these five protocols live under Trail IDs **`2020`** (GRE) and **`3020–3050`** (ICMP, IGMP, ICMPv6, SCTP). Understanding them turns mysterious network stalls into immediately readable root causes.

---

## 1. ICMP — Internet Control Message Protocol (`ip_proto == 1`, Trail ID `3020`)

Every time you run `ping` or `traceroute`, or whenever a router drops a packet because a port is closed or a path is unreachable, **ICMP (RFC 792)** is the messenger. Although ICMP rides directly inside an IPv4 header (`proto == 1`), it acts as Layer 3's built-in nervous system.

### Complete ICMP Header Breakdown (8 Bytes + Variable Body)

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `type` | 1 B | `u8` | Message category (`8` Echo Request, `0` Echo Reply, `3` Destination Unreachable, `5` Redirect, `11` Time Exceeded). |
| `1` | `code` | 1 B | `u8` | Sub-reason qualifying the `type` (e.g., Type `3` Code `3` = Port Unreachable; Type `3` Code `4` = Fragmentation Needed). |
| `2–3` | `checksum` | 2 B | `u16` | 1's-complement checksum covering the **entire** ICMP header + payload (unlike IPv4's header-only checksum). |
| `4–7` | `rest_hdr` | 4 B | `u32` | Context-specific 4 bytes: for Echo (`8/0`), split into 2-byte **Identifier** + 2-byte **Sequence Number**; for Type `3` Code `4`, lower 2 bytes hold **Next-Hop MTU**. |
| `8+` | `body` | variable | bytes | For Echo: timestamp/padding payload; for Errors (`3`, `11`): the **original IPv4 header + first 8 bytes of the dropped L4 header**! |

> [!TIP]
> **Error payloads are a goldmine!** Whenever a router sends an ICMP Type `3` (Unreachable) or Type `11` (Time Exceeded), it embeds the offending packet's IPv4 header + first 8 bytes of TCP/UDP inside the ICMP body so the sender knows *exactly* which socket failed.

### Essential ICMP Type & Code Reference Table

| `type` | `code` | Name | What Happened in Plain English |
| :--- | :--- | :--- | :--- |
| **`0`** | `0` | **Echo Reply** | Answer to a `ping` (`pong`). Copies `id`, `seq`, and payload from the Echo Request. |
| **`3`** | `0` | **Net Unreachable** | Router has no route to the destination network. |
| **`3`** | `1` | **Host Unreachable** | Final router could not ARP the target host on the local LAN. |
| **`3`** | `3` | **Port Unreachable** | Host received a **UDP** packet, but no application is listening on that `dst_port` (classic UDP traceroute / closed DNS port). |
| **`3`** | `4` | **Fragmentation Needed & DF Set** | Packet exceeded the next link's MTU, and `DF=1` forbade fragmentation. Check bytes `6–7` of the ICMP header for the Next-Hop MTU! |
| **`3`** | `13` | **Communication Administratively Prohibited** | A firewall explicitly rejected the packet (polite drop). |
| **`5`** | `0–3` | **Redirect** | Router tells host: *"Stop sending traffic for this IP through me; use this other gateway on your LAN instead."* |
| **`8`** | `0` | **Echo Request** | Outbound `ping` probe. |
| **`11`** | `0` | **TTL Expired in Transit** | A router decremented `ttl` to `0` and dropped the packet—this is how **`traceroute`** discovers every hop! |

### How `traceroute` Works on the Wire

Have you ever wondered how `traceroute` maps every router between your laptop and `google.com`? It exploits IPv4's `ttl` (or IPv6's `hop_limit`) and ICMP Type `11`:
1. `traceroute` sends a probe (UDP to high port `33434+` on Linux/macOS, or ICMP Echo on Windows) with **`ttl = 1`**.
2. The very first router (your home/office gateway) decrements `ttl` to `0`, drops the packet, and sends back **ICMP Type `11` Code `0`** (*TTL Expired*) from its own IP address. `traceroute` records Hop 1!
3. Next, `traceroute` sends probes with **`ttl = 2`**, **`ttl = 3`**, and so on, discovering each router along the path until the probe finally reaches the destination host.
4. On Linux/macOS, when the UDP probe reaches the destination port `33434` (where nothing is listening), the target replies with **ICMP Type `3` Code `3` (Port Unreachable)**—signaling `traceroute` that it has arrived!

---

## 2. ICMPv6 — The Swiss Army Knife of IPv6 (`next_hdr == 58`, Trail ID `3040`)

In IPv4, diagnostics (ICMP) and MAC address resolution (ARP) were two separate protocols. In IPv6, **ICMPv6 (RFC 4443 & RFC 4861)** does **both**—and also handles automatic IP address assignment (**SLAAC**) and multicast group membership (**MLD**)! Because IPv6 relies on ICMPv6 for basic link connectivity, blocking all ICMPv6 on a firewall will completely break an IPv6 network.

### ICMPv6 Header Layout (Identical 4-Byte Core + 4-Byte Body)

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `type` | 1 B | `u8` | Error messages are `1–127`; Informational & NDP messages are `128–255`. |
| `1` | `code` | 1 B | `u8` | Sub-reason code (e.g., Type `1` Code `4` = Port Unreachable). |
| `2–3` | `checksum` | 2 B | `u16` | Mandatory checksum over **IPv6 pseudo-header** + ICMPv6 message. |
| `4–7` | `rest_hdr` | 4 B | `u32` | Echo ID/Seq (`128/129`), MTU (`2`), or Reserved/Flags (`133–136`). |

### Key ICMPv6 Types (Errors & Neighbor Discovery Protocol)

| `type` | Name | Equivalent in IPv4 | Purpose |
| :--- | :--- | :--- | :--- |
| **`1`** | **Destination Unreachable** | ICMP Type `3` | Codes: `0` No route, `1` Admin prohibited, `3` Address unreachable, `4` Port unreachable. |
| **`2`** | **Packet Too Big** | ICMP Type `3` Code `4` | Reports Next-Hop MTU in bytes `4–7`. Essential for IPv6 Path MTU Discovery. |
| **`3`** | **Time Exceeded** | ICMP Type `11` | `hop_limit` reached `0` in transit. |
| **`128` / `129`** | **Echo Request / Reply** | ICMP Type `8` / `0` | IPv6 `ping` (`ping6` / `ping -6`). |
| **`133`** | **Router Solicitation (RS)** | *(none—DHCP Discover)* | Host boots up and asks `ff02::2` (*All-Routers*): *"Are there any IPv6 routers here?"* |
| **`134`** | **Router Advertisement (RA)** | *(none—DHCP Offer)* | Router replies to `ff02::1` with the network prefix (`2001:db8:... /64`), default gateway, MTU, and DNS (RDNSS) for **SLAAC**! |
| **`135`** | **Neighbor Solicitation (NS)** | **ARP Request** | Sent to Solicited-Node Multicast (`ff02::1:ffXX:XXXX`) asking *"Who has IPv6 address X?"* Also used for **DAD** (Duplicate Address Detection) when `src_ip == ::`. |
| **`136`** | **Neighbor Advertisement (NA)** | **ARP Reply** | Target replies with its **Target Link-Layer Address** (MAC) option. |

> [!IMPORTANT]
> Look at `hop_limit` on NDP packets (`types 133–136`)! RFC 4861 mandates **`hop_limit == 255`** on both send and receive so off-link attackers cannot spoof local Neighbor Discovery messages.

---

## 3. IGMP — Internet Group Management Protocol (`ip_proto == 2`, Trail ID `3030`)

When you stream a live IPTV channel or run a multicast service discovery tool on a corporate LAN, you do not want the switch flooding every port like a broadcast storm. **IGMP** lets IPv4 hosts tell local switches and routers: *"I want to join multicast group `239.1.2.3`"* (or *"I am leaving it"*).

### IGMPversions & Key Fields

| Version | Message Types | Key Mechanics |
| :--- | :--- | :--- |
| **IGMPv2** | `0x11` Membership Query, `0x16` v2 Membership Report (Join), `0x17` Leave Group | Simple 8-byte header (`type`, `max_resp_time`, `checksum`, `group_addr`). Uses IPv4 Router Alert option (`IHL = 6`, `0x94 0x04 0x00 0x00`). |
| **IGMPv3** | `0x11` Query, `0x22` v3 Membership Report | Supports **Source-Specific Multicast (SSM)**: hosts can specify *which* sender IPs (`INCLUDE` / `EXCLUDE`) they want for a multicast group. |

---

## 4. GRE — Generic Routing Encapsulation (`ip_proto == 47`, Trail ID `2020`)

Imagine putting a sealed envelope *inside* a second outer envelope so you can mail a private office memo across the public postal system. That is **GRE (RFC 2784 / RFC 2890)**. GRE wraps any Layer 2 or Layer 3 packet inside an IPv4 (or IPv6) tunnel, adding a minimal **4-byte base header** (plus optional Checksum, Key, or Sequence Number fields):

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `flags_ver` | 2 B (`u16`) | Bit 0 (`0x8000`): Checksum Present; Bit 2 (`0x2000`): Key Present; Bit 3 (`0x1000`): Sequence Number Present; Bits 13–15: Version (`0`). |
| `protocol` | 2 B (`u16`) | EtherType of the inner encapsulated packet: `0x0800` (IPv4), `0x86dd` (IPv6), `0x6558` (Transparent Ethernet Bridging), `0x8847` (MPLS). |
| `key` / `seq` | 4 B each | Optional 32-bit Tunnel Key (identifies virtual tenant/tunnel) and Sequence Number (when respective flag bits are set). |

In Readwire, Trail (`id 2020`) parses the GRE header, reads `protocol`, and immediately recurses into the inner L2/L3 dissector so you can inspect the tunneled packet in the same `.trs` tree!

---

## 5. SCTP — Stream Control Transmission Protocol (`ip_proto == 132`, Trail ID `3050`)

**SCTP (RFC 9260)** combines the best parts of TCP and UDP for mission-critical signaling:
- Like **UDP**, it is **message-oriented** (preserves record boundaries—no gluing two messages together).
- Like **TCP**, it is **reliable and congestion-controlled**, but supports **multi-streaming** (no head-of-line blocking between independent streams) and **multi-homing** (seamless failover between two IP addresses).
- **Where you will see it:** 4G/5G telecom core signaling (**Diameter**, **S1AP**, **NGAP**), SS7-over-IP (**SIGTRAN**), and **WebRTC DataChannels** (SCTP encapsulated inside DTLS/UDP).

### SCTP 12-Byte Common Header + Chunks

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `src_port` / `dst_port` | 4 B (2+2) | Transport port numbers. |
| `vtag` | 4 B (`u32`) | **Verification Tag:** Random 32-bit session token exchanged in `INIT`/`INIT-ACK` to prevent blind spoofing. |
| `checksum` | 4 B (`u32`) | **CRC-32c** checksum over the entire SCTP packet (much stronger than TCP/UDP's 16-bit sum). |
| `chunks` | variable | One or more TLV Chunks (`type`, `flags`, `length`, `value`): `0` DATA, `1` INIT, `2` INIT-ACK, `3` SACK, `4` HEARTBEAT, `6` ABORT, `7` SHUTDOWN. |

---

## Byte-by-Byte Hex Walkthrough: ICMP Echo Request (`ping`)

Let us decode a real 8-byte ICMP Echo Request + 8-byte payload (`16` bytes total inside IPv4 `proto == 1`):

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
0022:   08 00 4d 5a 00 01 00 05 61 62 63 64 65 66 67 68   ICMP Header (8 B) + Data (8 B)
```

1. **`08`** (`type`): `8` = **Echo Request** (`ping`).
2. **`00`** (`code`): `0` (standard for Echo Request).
3. **`4d 5a`** (`checksum`): `0x4d5a` (1's-complement checksum over all 16 bytes of the ICMP message).
4. **`00 01`** (upper 2 bytes of `rest_hdr`): **Identifier = `1`** (matches the `ping` process ID/handle).
5. **`00 05`** (lower 2 bytes of `rest_hdr`): **Sequence Number = `5`** (the 5th ping in this run).
6. **`61 62 63 64 65 66 67 68`** (`body`): ASCII `"abcdefgh"` padding sent by `ping`. When the Echo Reply (`type == 0`) returns, it will echo `00 01 00 05` and `"abcdefgh"` back verbatim.

---

## Readwire UI Workflows

1. **Matching Request/Reply Pairs in Ping:**
   - Filter `ip_proto == 1` (or `ip_proto == 58` for ICMPv6).
   - Expand ICMP in the `.trs` tree and check `rest_hdr` (`id` + `seq`). If you see `type == 8` with `seq == 5` and no matching `type == 0` with `seq == 5`, that exact probe was lost!
2. **Debugging Traceroute & Path MTU:**
   - Filter `ip_proto == 1 && (type == 3 || type == 11)`.
   - Expand the embedded original IP header inside the ICMP error `body` to see *which* TCP/UDP flow triggered the error.
3. **Inspecting GRE Tunnels:**
   - Filter `ip_proto == 47`. Readwire automatically nests the inner IPv4/IPv6/Ethernet header beneath the GRE node in the `.trs` tree.

---

## Troubleshooting Checklist

| Symptom | What to Look For in Readwire |
| :--- | :--- |
| **`ping` fails with 100% packet loss** | Check whether `type == 8` leaves your NIC, and whether `type == 3` (Unreachable) comes back—or if ARP/NDP (`type 135`) never resolved the gateway MAC. |
| **UDP app silently fails** | Filter `ip_proto == 1 && type == 3 && code == 3` (Port Unreachable) or `ip_proto == 58 && type == 1 && code == 4`. |
| **IPv6 hosts cannot get an IP address** | Filter `ip_proto == 58 && (type == 133 || type == 134)`. Missing `134` (Router Advertisement) means no SLAAC prefix is being advertised. |
| **Multicast stream drops after ~2 minutes** | Check for IGMP Membership Queries (`0x11`). If the host fails to reply with a Report (`0x16`/`0x22`), the switch prunes the port. |

Ready for reliable, ordered byte streams? Continue to [TCP — Transmission Control Protocol](tcp.md).
