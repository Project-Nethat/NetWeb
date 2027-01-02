# ARP — Address Resolution Protocol (Trail ID 1010)

Every time your laptop wants to talk to your home router (`192.168.1.1`) or a printer on the office Wi-Fi, it faces a fundamental translation problem. Applications and the operating system think in **Layer-3 IPv4 addresses**, yet the network card and switch only understand **Layer-2 48-bit MAC addresses**. **ARP (`ethertype == 0x0806`, Trail ID `1010`)** is the simple, stateless glue protocol that bridges those two worlds on IPv4 subnets.

Because ARP operates directly on top of Ethernet II with **zero authentication or cryptographic verification**, it is both one of the easiest protocols to read in a packet capture and one of the most frequent culprits behind LAN outages, IP conflicts, and Layer-2 spoofing attacks.

> **Note:** IPv6 does **not** use ARP. Instead, IPv6 performs the exact same IP-to-MAC resolution using **Neighbor Discovery Protocol (NDP)** over ICMPv6 (`Type 135` Neighbor Solicitation and `Type 136` Neighbor Advertisement).

---

## Everyday Intuition: Calling Out in a Room

Imagine walking into a conference room full of people. You have a sticky note that says *"Deliver this report to Alice Chen (IP `192.168.1.1`),"* and you know your own name badge says `6c:4f:89:93:e7:c6`, but you have no idea what Alice looks like or which chair she is sitting in.

1. **ARP Request (`op = 1`) — The Shout:**
   You stand up and shout to the entire room (`dst_mac = ff:ff:ff:ff:ff:ff`):
   > *"Hey everyone! Who has `192.168.1.1`? Please reply to `192.168.1.42` at MAC `6c:4f:89:93:e7:c6`!"*
2. **ARP Reply (`op = 2`) — The Whisper Back:**
   Everyone else in the room ignores you, because their IP is not `192.168.1.1`. Alice hears her IP, writes down your IP and MAC in her own notebook (her **ARP cache**), and walks over to reply directly to you (`dst_mac = 6c:4f:89:93:e7:c6`):
   > *"I have `192.168.1.1`, and my MAC address is `00:1a:2b:3c:4d:5e`."*
3. **Caching (`arp -n` / `ip neigh`):**
   You record `192.168.1.1 → 00:1a:2b:3c:4d:5e` in your local ARP table for a few minutes (typically 60–300 seconds on Linux) so you do not have to shout before every single TCP packet.

---

## Complete 28-Byte ARP Payload Breakdown (Trail ID `1010`)

An Ethernet-over-IPv4 ARP payload is always **28 bytes** long (`14` bytes Ethernet II + `28` bytes ARP = `42` bytes, padded to `60` bytes on the wire by the NIC). Every multi-byte integer is **Big-Endian (network byte order)**.

| Offset (in ARP) | Field | Size & Type | Typical Value (Eth/IPv4) | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| `0x00–0x01` | `htype` | 2 B (`u16`) | `1` (`0x0001`) | **Hardware Type:** `1` = Ethernet (10Mb+), `6` = IEEE 802, `15` = Frame Relay, `27` = InfiniBand. |
| `0x02–0x03` | `ptype` | 2 B (`u16`) | `0x0800` | **Protocol Type:** Uses the same values as EtherType (`0x0800` = IPv4). |
| `0x04` | `hlen` | 1 B (`u8`) | `6` | **Hardware Address Length** in bytes (`6` for 48-bit MAC). |
| `0x05` | `plen` | 1 B (`u8`) | `4` | **Protocol Address Length** in bytes (`4` for 32-bit IPv4). |
| `0x06–0x07` | `op` | 2 B (`u16`) | `1` or `2` | **Operation Code:** `1` = Request, `2` = Reply, `3` = RARP Request, `4` = RARP Reply. |
| `0x08–0x0d` | `sha` | 6 B (`mac`) | Sender's MAC | **Sender Hardware Address:** The MAC of the host transmitting this ARP packet. |
| `0x0e–0x11` | `spa` | 4 B (`ipv4`) | Sender's IP | **Sender Protocol Address:** The IPv4 address of the host transmitting this ARP packet. |
| `0x12–0x17` | `tha` | 6 B (`mac`) | `00:00:00:00:00:00` (Req) or Requester MAC (Reply) | **Target Hardware Address:** Ignored/zeroed in standard Requests; set to the requester's MAC in Replies. |
| `0x18–0x1b` | `tpa` | 4 B (`ipv4`) | Target IP | **Target Protocol Address:** The IPv4 address being queried (Request) or answered to (Reply). |

### Why `htype`, `ptype`, `hlen`, and `plen` Exist

ARP was designed in 1982 (RFC 826) to be hardware- and protocol-agnostic. In theory, you could run ARP over 8-byte Fibre Channel addresses or 2-byte Chaosnet addresses. In practice, 99.99% of captures have `htype = 1`, `ptype = 0x0800`, `hlen = 6`, and `plen = 4`. Readwire's Trail dissector (`id 1010`) uses those exact lengths to decode `sha` (6 B), `spa` (4 B), `tha` (6 B), and `tpa` (4 B).

---

## Special ARP Variants You Will See in Captures

Not every ARP packet is a plain "Who has X? Tell Y" lookup. Modern operating systems, routers, and load balancers rely on several clever variations of the exact same 28-byte format:

### 1. Gratuitous ARP (GARP)

A **Gratuitous ARP** is an unsolicited ARP Request (`op = 1`) or ARP Reply (`op = 2`) broadcast to `ff:ff:ff:ff:ff:ff` where **`spa == tpa`** (the sender asks for or announces *its own* IP address!).
* **Duplicate IP Detection (ACD / RFC 5227):** When a laptop connects to Wi-Fi and receives `192.168.1.42` via DHCP, it immediately broadcasts an **ARP Probe** (`spa = 0.0.0.0`, `tpa = 192.168.1.42`, `tha = 00:00:00:00:00:00`) to check if anyone else already owns that IP. If no one replies, it sends an **ARP Announcement** (`spa = 192.168.1.42`, `tpa = 192.168.1.42`).
* **HA Failover & VRRP/Keepalived:** When a backup firewall takes over a virtual IP (`192.168.1.1`), it sends a Gratuitous ARP Reply (`spa = tpa = 192.168.1.1`, `sha = new_mac`, `dst_mac = ff:ff:ff:ff:ff:ff`) so every switch updates its CAM table and every host updates its ARP cache without waiting for timers to expire.

### 2. Proxy ARP

When a router answers an ARP Request on behalf of another host located on a *different* network segment, that is **Proxy ARP**. You will notice `sha` belongs to the router's interface MAC while `spa` belongs to the remote IP being queried. Common in VPN concentrators, cloud virtual switches, and misconfigured `/16` vs `/24` subnets.

### 3. ARP Scanning vs. ARP Spoofing (MITM)

* **ARP Scan:** A single `sha`/`spa` rapidly sends dozens or hundreds of `op = 1` Requests cycling through `tpa = 192.168.1.1 .. 192.168.1.254` in milliseconds. Tools like `arp-scan` and `nmap -sn` do this to map live hosts on a LAN.
* **ARP Cache Poisoning (Spoofing):** An attacker sends forged `op = 2` ARP Replies (often unsolicited) claiming `spa = 192.168.1.1` (the gateway) is at `sha = <attacker MAC>`, and simultaneously tells the gateway that `spa = <victim IP>` is at `sha = <attacker MAC>`. Traffic flows through the attacker's machine for interception.

---

## Byte-by-Byte Hex Walkthrough: Request & Reply

Let's inspect a real **ARP Request** followed by its **ARP Reply** in Readwire's hex layout.

### Packet 1: ARP Request ("Who has `192.168.1.1`? Tell `192.168.1.42`")

```text
Offset  00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f   ASCII
0x0000  ff ff ff ff ff ff 6c 4f 89 93 e7 c6 08 06 00 01   ......lO........
0x0010  08 00 06 04 00 01 6c 4f 89 93 e7 c6 c0 a8 01 2a   ......lO.......*
0x0020  00 00 00 00 00 00 c0 a8 01 01 00 00 00 00 00 00   ................
0x0030  00 00 00 00 00 00 00 00 00 00 00 00               ............
```

* **`0x00–0x05` (`ff ff ff ff ff ff`):** Ethernet `dst_mac` = Broadcast.
* **`0x06–0x0b` (`6c 4f 89 93 e7 c6`):** Ethernet `src_mac` = Requester.
* **`0x0c–0x0d` (`08 06`):** Ethernet `ethertype` = `0x0806` (ARP → Trail ID `1010`).
* **`0x0e–0x0f` (`00 01`):** `htype = 1` (Ethernet).
* **`0x10–0x11` (`08 00`):** `ptype = 0x0800` (IPv4).
* **`0x12` (`06`):** `hlen = 6`.
* **`0x13` (`04`):** `plen = 4`.
* **`0x14–0x15` (`00 01`):** `op = 1` (**ARP Request**).
* **`0x16–0x1b` (`6c 4f 89 93 e7 c6`):** `sha` = `6c:4f:89:93:e7:c6`.
* **`0x1c–0x1f` (`c0 a8 01 2a`):** `spa` = `192.168.1.42` (`0xc0=192, 0xa8=168, 0x01=1, 0x2a=42`).
* **`0x20–0x25` (`00 00 00 00 00 00`):** `tha` = `00:00:00:00:00:00` (unknown, being requested).
* **`0x26–0x29` (`c0 a8 01 01`):** `tpa` = `192.168.1.1`.
* **`0x2a–0x3b` (`00 ...`):** 18 bytes of Ethernet minimum-frame padding.

### Packet 2: ARP Reply ("`192.168.1.1` is at `00:1a:2b:3c:4d:5e`")

```text
Offset  00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f   ASCII
0x0000  6c 4f 89 93 e7 c6 00 1a 2b 3c 4d 5e 08 06 00 01   lO......+<M^....
0x0010  08 00 06 04 00 02 00 1a 2b 3c 4d 5e c0 a8 01 01   ........+<M^....
0x0020  6c 4f 89 93 e7 c6 c0 a8 01 2a 00 00 00 00 00 00   lO.......*......
0x0030  00 00 00 00 00 00 00 00 00 00 00 00               ............
```

Notice the exact symmetry:
* Ethernet `dst_mac` is now **unicast** (`6c:4f:89:93:e7:c6`).
* `op` (`0x14–0x15`) changed from `00 01` to `00 02` (**ARP Reply**).
* `sha`/`spa` (`00:1a:2b:3c:4d:5e` / `192.168.1.1`) and `tha`/`tpa` (`6c:4f:89:93:e7:c6` / `192.168.1.42`) are swapped!

---

## Readwire UI Workflows

Readwire makes both passive ARP inspection and interactive ARP testing effortless:

1. **Filtering ARP Traffic:**
   * Show all ARP packets: `arp`
   * Show only ARP Requests or Replies: `arp.op == 1` or `arp.op == 2`
   * Find ARP Probes (RFC 5227 duplicate IP checks): `arp.spa == 0.0.0.0`
   * Find Gratuitous ARPs: `arp.spa == arp.tpa`
2. **Inspecting in the Protocol Tree:**
   * Expand **Address Resolution Protocol (`arp`, Trail ID 1010)** to see `htype`, `ptype`, `hlen`, `plen`, `op`, `sha`, `spa`, `tha`, and `tpa` side by side with the hex view.
3. **Paired Action — Send ARP Reply:**
   * Right-click any **ARP Request** (`op == 1`) in the Packet List and choose **Packet Specific Actions → Send ARP Reply**.
   * Readwire automatically synthesizes the corresponding `op = 2` reply by swapping `sha`/`spa` ↔ `tha`/`tpa` and filling in your chosen responder MAC—invaluable for lab testing, verifying local firewall rules, or simulating a host on a test segment.

> **Warning:** Only use **Send ARP Reply** on authorized lab networks or test segments. Sending forged ARP replies on a production network can disrupt live traffic and trigger switch Dynamic ARP Inspection (DAI) port shutdowns.

---

## Troubleshooting ARP Issues

| Symptom in Readwire | Likely Root Cause | How to Diagnose & Fix |
| :--- | :--- | :--- |
| **Repeated `op = 1` Requests for the gateway with zero Replies** | Gateway is down, wrong VLAN/subnet mask, or Wi-Fi AP has **Client Isolation** / **ARP Proxy** blocking L2. | Check if `tpa` is actually on the same subnet (`ip addr`). On switch trunks, verify native/tagged VLAN alignment. |
| **Two different `sha` MACs replying for the same `spa` IP** | **IP Address Conflict** (two devices configured with the same static IP) or **ARP Spoofing** attack. | Filter `arp.spa == <ip>` and compare `arp.sha` OUIs. If one is a rogue host, locate its switch port via MAC table (`show mac address-table`). |
| **ARP Probe (`spa = 0.0.0.0`) receives a Reply** | Another host on the LAN already owns the requested IPv4 address. | The probing host will refuse to configure the IP (or log `DAD failed` / `Duplicate address detected`). Assign a non-conflicting IP or fix DHCP pool overlap. |
| **High-rate ARP flood (`100+ req/sec`) for sequential IPs** | Host running an **ARP discovery scan** (`nmap`, `arp-scan`) or a misconfigured device with a `/8` subnet mask. | Filter `arp.op == 1` and sort by `arp.sha`. Check the offending host's subnet mask if it is trying to ARP for external internet IPs! |
| **Ethernet `src_mac` differs from ARP `sha`** | **VRRP / HSRP**, **Proxy ARP**, or an **ARP spoofing** tool that did not match the L2 header. | Compare `eth.src` and `arp.sha`—legitimate hosts almost always set them equal (except some virtualized/bridged setups). |


---

## ARP State Machine & Linux Neighbor Cache (`ip neigh`)

Your operating system does not wait passively for ARP entries to stay valid forever. Every entry in the kernel's **Neighbor Table** moves through a well-defined state machine (RFC 4861 / Linux `arp(7)`) that explains why you periodically see unicast ARP Requests even after a connection is already established:

| Linux `ip neigh` State | Meaning | What You See in Readwire |
| :--- | :--- | :--- |
| **`INCOMPLETE`** | Kernel sent a broadcast ARP Request (`op = 1`) and is queuing outgoing IP packets while waiting for a Reply. | 1–3 broadcast ARP Requests spaced ~1 second apart; if no Reply arrives, state moves to `FAILED` and ICMP *Host Unreachable* is returned locally. |
| **`REACHABLE`** | An ARP Reply (or upper-layer forward confirmation) was recently received; entry is trusted for `base_reachable_time` (~30 s). | Zero ARP traffic—IP packets flow directly using the cached MAC. |
| **`STALE`** | `base_reachable_time` expired. Entry is still usable, but the kernel wants fresh confirmation the next time traffic is sent. | When the next IP packet leaves, state jumps to `DELAY` (5 s grace period for TCP ACKs to confirm reachability). |
| **`PROBE`** | No upper-layer confirmation arrived during `DELAY`; kernel sends **unicast** ARP Requests directly to the cached MAC! | Unicast Ethernet `dst_mac` (not `ff:ff:ff:ff:ff:ff`!) with `op = 1`. This is normal keepalive probing, not a bug. |
| **`PERMANENT`** | Static manual entry (`ip neigh add ... nud permanent`); never ages out and never sends ARP Probes. | Used for critical gateways or lab environments to prevent ARP spoofing. |

### Inspecting and Managing ARP on Linux

```bash
# View the live IPv4 ARP / IPv6 Neighbor table with states
ip -4 neigh show

# Watch real-time ARP cache additions, expirations, and failures
ip monitor neigh

# Flush a stale or poisoned ARP entry immediately
sudo ip neigh flush dev eth0

# Pin a static ARP entry for the default gateway (defends against ARP spoofing)
sudo ip neigh replace 192.168.1.1 lladdr 00:1a:2b:3c:4d:5e nud permanent dev eth0
```

---

## ARP Timing, Rate Limits & Subtle Edge Cases

1. **ARP Flux on Multi-Homed Linux Hosts:**
   If a Linux server has two NICs (`eth0` and `eth1`) connected to the **same Layer-2 subnet**, Linux's default *weak host model* (`arp_ignore = 0`, `arp_announce = 0`) allows `eth0` to answer ARP Requests for `eth1`'s IP address! In Readwire, you will see `arp.sha` alternating between both NIC MACs for the same `arp.spa`. Fix this by setting `sysctl -w net.ipv4.conf.all.arp_ignore=1` and `net.ipv4.conf.all.arp_announce=2`.
2. **Packet Loss During Initial ARP Resolution:**
   While an entry is `INCOMPLETE`, Linux only queues a small number of outgoing packets (`unres_qlen`, default ~3–100 packets). If an application blasts 500 UDP datagrams before ARP finishes, the earliest packets are silently dropped locally before ever hitting the wire—Readwire will only show the ARP Request followed by the tail end of the UDP burst.
3. **GARP Floods After VM Live Migration:**
   When a virtual machine migrates from Hypervisor A to Hypervisor B, the hypervisor emits a burst of **Gratuitous ARP Replies** (`op = 2`, `spa = tpa`) so upstream Top-of-Rack switches immediately re-learn the VM's MAC on the new port without waiting 300 seconds for CAM table aging.


---

## Real-World Case Study: Diagnosing a Broken ARP Path on a New Subnet

Imagine you deploy a new Linux server (`10.20.30.50/24`) on a switch port, try to `ping 10.20.30.1` (the default gateway), and get `Destination Host Unreachable`. Opening Readwire on `eth0` shows the following 3-second sequence:

1. `t = 0.000s`: `src = aa:bb:cc:11:22:33`, `dst = ff:ff:ff:ff:ff:ff`, `ARP Request: Who has 10.20.30.1? Tell 10.20.30.50`
2. `t = 1.024s`: Identical `ARP Request` retry #1.
3. `t = 2.048s`: Identical `ARP Request` retry #2.
4. Zero `ARP Reply` packets ever arrive, and `ip -4 neigh show` marks `10.20.30.1 FAILED`.

How do you narrow down the exact layer that failed using Readwire?
* **Check 1 — Did the request actually leave with the right VLAN?** If the switch port is an 802.1Q trunk expecting `VID 30` and your Linux host sent untagged Ethernet II (`ethertype = 0x0806` instead of `0x8100`), the switch dropped or misrouted the ARP Request into the native VLAN.
* **Check 2 — Is another host replying with a conflicting MAC?** If you see `ARP Reply` from `00:00:5e:00:01:01` *and* another `ARP Reply` 2 milliseconds later from `52:54:00:99:88:77`, you have an IP conflict or rogue DHCP/gateway on the segment.
* **Check 3 — Is the gateway on a different subnet mask?** If the server is configured as `/24` (`10.20.30.50/24`) while the router interface is `/25` (`10.20.30.1/25`), the router may ignore or fail to return ARP for `10.20.30.50` depending on reverse-path filtering and local routing rules.

Every Layer-3 IPv4 connectivity outage starts at Layer 2—checking `arp` first in Readwire saves you from chasing phantom firewall or routing bugs when the two hosts never even learned each other's MAC addresses.
