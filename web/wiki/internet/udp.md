# UDP — User Datagram Protocol (Trail ID 3010)

If TCP is a formal phone call with read-backs and handshakes, **UDP (User Datagram Protocol, RFC 768)** is dropping a stamped postcard in a mailbox. You write the return address, write the destination address, tape your message on the back, and drop it in the slot. There is no handshake before sending, no delivery confirmation, no automatic retry if the mail truck catches fire, and no guarantee that two postcards mailed back-to-back will arrive in the same order.

That might sound terrible until you realize what you gain: **zero setup latency, zero head-of-line blocking, and a tiny fixed 8-byte header (`ip_proto == 17`, Trail ID `3010`)**. For a single-packet DNS lookup, a DHCP boot request, an NTP clock sync, real-time VoIP audio (where a late packet is useless anyway), or modern **QUIC / HTTP/3** (which builds its own custom reliability on top of UDP), TCP's 3-way handshake and strict ordering would only slow things down.

> [!NOTE]
> In Readwire, the UDP dissector registers under **Trail ID `3010`** whenever IPv4 reports `proto == 17` or IPv6 reports `next_hdr == 17`. Because UDP has no options and no variable header length, the Application Layer (L7) **always** starts at byte offset `8` of the UDP datagram!

---

## UDP 8-Byte Header Layout (Visual Bit Map)

Compare this 2-row diagram to TCP's 5+ rows—UDP is as minimal as a transport protocol can possibly be:

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|          Source Port          |       Destination Port        |  Bytes 0–3
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|            Length             |           Checksum            |  Bytes 4–7
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                      Application Payload                      |  Bytes 8+
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

---

## Complete 8-Byte Field Breakdown

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0–1` | `src_port` | 2 B | `u16` | Source port (`0–65535`). Optional in strict RFC 768 (`0` means no reply expected), though nearly all modern OSes bind an ephemeral port so replies can return. |
| `2–3` | `dst_port` | 2 B | `u16` | Destination port identifying the target service (e.g., `53` DNS, `67/68` DHCP, `123` NTP, `161/162` SNMP, `443` QUIC, `1900` SSDP, `5353` mDNS). |
| `4–5` | `length` | 2 B | `u16` | Total length of the **UDP header (8 bytes) + UDP payload** in bytes (minimum `8`, theoretical max `65535`). |
| `6–7` | `checksum` | 2 B | `u16` | 1's-complement checksum over the IPv4/IPv6 pseudo-header + UDP header + UDP payload. **Optional in IPv4 (`0x0000` = disabled)**, **mandatory in IPv6**. |

---

## Deep Dive into UDP Mechanics

### 1. Message Boundaries (Datagrams vs. Byte Streams)

TCP treats data as an unframed stream of bytes: two `send()` calls of 50 bytes might arrive in one 100-byte `recv()` call, or split into 30 + 70 bytes. **UDP preserves message boundaries**:
- One `sendto()` of 48 bytes produces **exactly one** UDP datagram with `length == 56` (8-byte header + 48-byte payload).
- The receiver's `recvfrom()` gets either all 48 bytes in one read or nothing at all.
- This makes UDP ideal for request-response protocols like DNS, DHCP, and NTP where every packet is a self-contained message.

### 2. Why `length` Exists Alongside IP's `total_len`

Wait—if the IPv4 header already has `total_len` (and IPv6 has `payload_len`), why does UDP waste 2 bytes repeating `length`?
1. **Ethernet Padding:** Just like IPv4 `total_len` strips Ethernet's 60-byte minimum frame padding, UDP `length` confirms the exact payload boundary inside the IP packet. (Normally `udp.length == ipv4.total_len - ip_hdr_len`, unless IP is fragmented or padded).
2. **Pseudo-Header Checksum:** UDP's checksum algorithm hashes a 12-byte IPv4 (or 40-byte IPv6) **pseudo-header** that includes `src_ip`, `dst_ip`, `proto (17)`, and `udp.length` so that misrouted or truncated packets are caught.

### 3. The Checksum Rule: IPv4 vs. IPv6

- **Over IPv4:** If a sender sets `checksum == 0x0000`, the receiver skips checksum verification. (If the computed checksum happens to equal `0x0000`, the sender transmits `0xFFFF` instead, since `0x0000` and `0xFFFF` are equivalent in 1's-complement arithmetic!).
- **Over IPv6:** Because IPv6 has **no IP header checksum**, RFC 8200 forbids `checksum == 0x0000` in UDPv6 (with narrow exceptions for specific tunneling protocols like VXLAN under RFC 6935). Any normal IPv6 UDP packet with `checksum == 0x0000` is dropped!

### 4. QUIC & HTTP/3: Why Modern Web Traffic Moved to UDP

If you capture modern Chrome, Firefox, or mobile app traffic today, you will notice a huge amount of **UDP port `443`** traffic. That is **QUIC (RFC 9000)**—the transport foundation of **HTTP/3**. Why build a brand-new reliable protocol on top of UDP instead of fixing TCP?
1. **No Head-of-Line Blocking:** In HTTP/2 over TCP, losing a single packet stalls *every* parallel image and API stream until TCP recovers that byte. QUIC multiplexes independent streams inside encrypted UDP datagrams—one lost packet only pauses its own stream.
2. **Faster Handshakes (1-RTT / 0-RTT):** QUIC combines the transport handshake and TLS 1.3 key exchange into a single round-trip.
3. **Connection Migration:** Switch from Wi-Fi to 5G mid-video call? TCP breaks because your `src_ip` changed. QUIC uses a **Connection ID (CID)** independent of IP/port so the session survives seamlessly!
4. **OSSification Bypass:** Middleboxes on the Internet inspect and break new TCP options. Encrypting almost the entire QUIC header inside UDP lets engineers evolve congestion control and features rapidly in user space.

### 4. Common Well-Known UDP Ports in Readwire

| UDP Port | Protocol | Typical Direction / Behavior |
| :--- | :--- | :--- |
| **`53`** | **DNS** | Client ephemeral port → `53` (queries); `53` → client port (replies). |
| **`67` / `68`** | **DHCP** | Client (`68`) → Server (`67`) broadcast; Server (`67`) → Client (`68`). |
| **`123`** | **NTP** | Client → `123` (time sync). Symmetric 48-byte datagrams. |
| **`161` / `162`** | **SNMP** | Manager → Agent (`161`); Agent Trap → Manager (`162`). |
| **`443`** | **QUIC / HTTP/3** | Encrypted multiplexed transport replacing TCP+TLS for modern browsers. |
| **`500` / `4500`** | **IKEv2 / IPsec NAT-T** | VPN key exchange (`500`) and ESP-in-UDP (`4500`). |
| **`1900`** | **SSDP** | UPnP discovery multicast to `239.255.255.250:1900`. |
| **`5353`** | **mDNS** | Zero-config `.local` multicast to `224.0.0.251:5353` / `ff02::fb:5353`. |
| **`51820`** | **WireGuard** | Lightweight encrypted VPN over UDP. |

---

## Byte-by-Byte Hex Walkthrough: UDP Carrying a DNS Query

Let us decode a real 41-byte UDP datagram (8-byte UDP header + 33-byte DNS query for `example.com`) sitting inside an IPv4 packet (`proto == 17`) at offset `0x0022`:

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
0022:   cb a2 00 35 00 29 8a 4f                           UDP Header (8 B)
002a:   12 34 01 00 00 01 00 00 00 00 00 00 07 65 78 61   DNS Payload (bytes 0–15)
003a:   6d 70 6c 65 03 63 6f 6d 00 00 01 00 01            DNS Payload (bytes 16–32)
```

Let us walk through the 8-byte UDP header byte by byte:

1. **`cb a2`** (`src_port`):
   - `0xcba2` = **`52130`** (ephemeral port chosen by the client OS for this DNS query).
2. **`00 35`** (`dst_port`):
   - `0x0035` = **`53`** (DNS). Because `dst_port == 53`, Readwire hands offset `0x002a` to the **DNS dissector (`id 7000`)**.
3. **`00 29`** (`length`):
   - `0x0029` = **`41` bytes** total (8-byte UDP header + 33-byte DNS query).
   - Notice: $41 - 8 = 33$ bytes of payload (`0x002a` through `0x004a` inclusive).
4. **`8a 4f`** (`checksum`):
   - `0x8a4f` — Covers the IPv4 pseudo-header + these 41 bytes.
5. **Payload (`0x002a+`):**
   - Immediately starts with `12 34` (`tx_id` of the DNS query). No options, no padding, no handshake!

---

## Readwire UI Workflows for UDP

1. **Filtering UDP Conversations:**
   - All UDP traffic: `ip_proto == 17`.
   - Specific service (e.g., DNS or NTP): `ip_proto == 17 && (src_port == 53 || dst_port == 53)`.
   - Zero-checksum IPv4 UDP packets: `ip_proto == 17 && checksum == 0`.
2. **Checking UDP Payload Size & Fragmentation:**
   - Watch for UDP datagrams where `udp.length > 1472` (for IPv4: $1500 - 20 - 8 = 1472$). Anything larger than `1472` over standard Ethernet will trigger **IP fragmentation**—which is a notorious cause of dropped DNSSEC replies or SIP/VoIP failures!
3. **Pairing UDP Requests and Responses:**
   - Since UDP has no `seq`/`ack`, pair packets by swapping `(src_ip, src_port) ↔ (dst_ip, dst_port)` and matching the L7 transaction ID (like DNS `tx_id` or DHCP `xid`).

---

## Troubleshooting UDP Issues

| Symptom | Root Cause | Diagnostic Clues in Readwire |
| :--- | :--- | :--- |
| **DNS or VoIP packets vanish with no error** | Firewall or NAT timeout | UDP NAT mappings expire quickly (often 30–60 seconds of silence). Look for outbound UDP with no inbound reply. |
| **Immediate ICMP `Type 3 Code 3` after sending UDP** | No service listening on `dst_port` | Filter `ip_proto == 1 && type == 3 && code == 3`; inspect the embedded UDP header inside the ICMP body. |
| **Large DNSSEC / Kerberos UDP replies fail** | IP fragmentation dropped by firewall | First fragment (`frag_offset == 0`) arrives, second fragment (`frag_offset > 0`) is dropped, so the OS discards the entire datagram. Switch to TCP or lower EDNS0 buffer size (`1232` bytes). |
| **One-way audio on VoIP/WebRTC** | Asymmetric NAT or blocked ephemeral RTP port | Inbound UDP arrives on a different port than expected, or outbound UDP never reaches the peer's public IP. |

---

## UDP Pseudo-Header Checksum & NAT Traversal Mechanics

Even though UDP itself is only 8 bytes, its `checksum` field protects more than just those 8 bytes. To prevent a misrouted packet from accidentally being accepted by the wrong host or protocol, UDP computes a 16-bit 1's-complement checksum over a **virtual pseudo-header** prepended in memory during checksum calculation (never transmitted on the wire):

- **IPv4 Pseudo-Header (12 bytes):** `src_ip` (4 B) + `dst_ip` (4 B) + `zero` (1 B) + `proto` (`17`, 1 B) + `udp.length` (2 B).
- **IPv6 Pseudo-Header (40 bytes):** `src_ip` (16 B) + `dst_ip` (16 B) + `udp.length` (4 B) + `zeros` (3 B) + `next_hdr` (`17`, 1 B).

Why does this matter when debugging in Readwire? Suppose a NAT router or load balancer rewrites `src_ip` or `dst_port` on the fly. Because those fields sit inside the pseudo-header, the router **must** update UDP's `checksum` (unless it was already `0x0000` in IPv4). If a buggy middlebox rewrites an IP address without updating the UDP checksum, the destination kernel silently drops the datagram at Layer 4—so the packet appears in your capture on the wire, yet your application never receives it!

### UDP Hole Punching & Ephemeral NAT Bindings

Because UDP has no `SYN` or `FIN` flags, a stateful firewall or home NAT router has no explicit signal for when a UDP conversation ends. Instead, it creates a temporary **NAT mapping** the moment an outbound UDP packet leaves (`192.168.1.50:52130 → 203.0.113.5:3478`) and starts an inactivity countdown timer (commonly **30 to 180 seconds**).
- **Keepalives:** Protocols like WireGuard (`25s` persistent keepalive), STUN/ICE (WebRTC), and VoIP SIP send tiny periodic UDP packets just to stop the NAT router from forgetting the port mapping.
- **Asymmetric Routing Trap:** If a server replies to a different `src_port` than the one in the NAT table, or if the mapping expired before the reply arrived, the NAT firewall drops the inbound UDP packet silently.

---

## Real-World UDP Capture Scenarios in Readwire

1. **Diagnosing DNS Amplification / Reflection Attacks:**
   - Look for tiny 40-byte queries (`dst_port == 53`, `udp.length == 48`) followed by massive 3,000+ byte fragmented responses (`src_port == 53`, `ANY` or `TXT` queries) directed at a spoofed `src_ip`.
2. **Spotting VoIP Jitter & Packet Loss (RTP over UDP):**
   - VoIP audio rides in RTP inside UDP on high even ports (`10000–20000`). While UDP itself has no sequence numbers, filtering `ip_proto == 17 && src_port >= 10000` lets you check inter-packet arrival gaps—regular `20 ms` spacing means healthy audio, while `200 ms` gaps followed by bursts indicate Wi-Fi bufferbloat or jitter.
### 3. Verifying QUIC Initial Packets (`UDP port 443`)

QUIC `Initial` packets are always padded to at least **1200 bytes** (`udp.length >= 1208`) to validate Path MTU right on the first flight. If `udp.length == 1208` is retransmitted repeatedly with no server reply, an enterprise firewall is likely blocking UDP `443` (forcing the browser to fall back to TCP `443` HTTPS).

### 4. Debugging Broadcast & Multicast UDP Storms

Because UDP has no congestion control and no handshake, a single misconfigured IoT device, mDNS responder, or Wake-on-LAN/SNMP poller can flood a Wi-Fi channel with thousands of UDP broadcast (`255.255.255.255`) or multicast packets per second. In Readwire, filter `ip_proto == 17` and sort or scan by `dst_ip` and `dst_port`. Look for repeating `udp.length` values at sub-millisecond intervals. On Wi-Fi (802.11), broadcast and multicast UDP frames are transmitted at the lowest basic data rate (often `1–6 Mbps` instead of `866 Mbps`) and are never ACKed at Layer 2—meaning a tiny 200-packet-per-second UDP multicast loop can saturate an entire wireless access point and cause TCP traffic on the same SSID to stall!

Now that you have mastered Layer 3 and Layer 4, move up to the Application Layer in [Application Layer Dissection Overview](../apps/apps_overview.md)!
