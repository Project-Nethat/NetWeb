# IEEE 802.3 (Ethernet) & Layer-2 Overview

If you have ever plugged an Ethernet cable into a router, tethered your phone over USB, or connected a laptop to Wi-Fi, you have relied on **Layer-2 framing**. While IP addresses (Layer 3) act like postal street addresses that guide a letter across cities and countries, **IEEE 802.3 Ethernet** is the local courier that physically moves an envelope from one port on a switch to another port in the same room.

In **Readwire**, Ethernet II (`eth`, Trail ID `1000`) is the foundational outer envelope you see on wired LANs (`eth0`, `enp3s0`), USB tethering (`enp3s0f4u3`, `rndis0`), Linux virtual bridges (`br0`, `virbr0`, `docker0`), veth pairs, and even managed Wi-Fi interfaces (`wlp1s0`) where the wireless driver translates 802.11 frames into pseudo-Ethernet frames before handing them to the Linux network stack. Understanding how Layer 2 works at the byte level is the single highest-leverage skill in packet analysis: when something breaks on a local network, the truth is almost always hiding in the first 14 bytes of the frame.

> **Note:** Throughout this guide, "Ethernet" refers to **Ethernet II (DIX framing)**, which is used by virtually all modern IPv4, IPv6, and ARP traffic. Classic IEEE 802.3 with a Length field and LLC/SNAP header still appears in Spanning Tree Protocol (STP), older industrial protocols, and raw 802.11-to-802.3 bridging.

---

## Everyday Intuition: The Shared Room Analogy

Imagine a crowded office where everyone sits at desks connected by a shared whiteboard or intercom. You do not care which city someone was born in—you just need to call out their desk name so the right person picks up the folder.

1. **Before switches (the hub/coax era):** Everyone was on the same physical wire. When Alice spoke, every single computer on the wire heard every bit, checked the destination label, and discarded the frame if it wasn't addressed to them. Collisions happened constantly, which is why early Ethernet used **CSMA/CD** (Carrier Sense Multiple Access with Collision Detection).
2. **Modern switched Ethernet:** A switch acts like a smart mailroom clerk. It reads the **Source MAC** on every incoming frame to learn which physical port Alice sits behind, builds a **MAC address table (CAM table)**, and forwards future frames destined for Alice *only* out of Alice's port. Full-duplex links eliminated collisions entirely, turning Ethernet into a point-to-point switched fabric that scales from 10 Mbps to 400 Gbps.

Even on a switched network, however, Ethernet retains its broadcast heritage. When a device does not yet know who owns an IP address, or when a protocol needs to announce itself to everyone on the LAN, it sends a frame to the **broadcast MAC** (`ff:ff:ff:ff:ff:ff`), which the switch floods out of every port in that broadcast domain (VLAN).

---

## Anatomy of a MAC Address

Every Ethernet and Wi-Fi interface has a **48-bit (6-byte) MAC address** (also called an **EUI-48** or hardware address), traditionally written as six colon-separated hexadecimal octets, such as `6c:4f:89:93:e7:c6`.

| Byte Range | Bit / Mask | Name | Meaning |
| :--- | :--- | :--- | :--- |
| Bytes `0–2` | All 24 bits | **OUI (Organizationally Unique Identifier)** | Vendor prefix assigned by the IEEE Registration Authority (e.g., `6c:4f:89`, `00:1a:2b`). |
| Bytes `3–5` | All 24 bits | **NIC Specific Identifier** | Unique serial-like value assigned by the manufacturer to that specific interface. |
| Byte `0` | Bit `0` (`0x01`, LSB) | **I/G Bit (Individual / Group)** | `0` = **Unicast** (single receiver), `1` = **Multicast** (group) or **Broadcast** (`ff:ff:ff:ff:ff:ff`). |
| Byte `0` | Bit `1` (`0x02`) | **U/L Bit (Universal / Local)** | `0` = **Globally Unique (burned-in)** factory MAC, `1` = **Locally Administered / Randomized MAC**. |

### Why Those Two Bits in Byte 0 Matter

Many engineers treat MAC addresses as opaque strings, but the two least-significant bits of the very first byte (`byte[0]`) encode crucial operational behavior:

* **Bit 0 (`0x01`) — Unicast vs. Multicast:**
  If the first byte is **even** (`0x00`, `0x02`, `0x6c`, `0xd8`), Bit 0 is `0`, meaning the frame is **unicast**. If the first byte is **odd** (`0x01`, `0x33`, `0xff`), Bit 0 is `1`, meaning the frame is **multicast** or **broadcast**.
  * **IPv4 Multicast (`01:00:5e:xx:xx:xx`):** Used by mDNS (`224.0.0.251` → `01:00:5e:00:00:fb`), IGMP, OSPF, and SSDP.
  * **IPv6 Multicast (`33:33:xx:xx:xx:xx`):** Used heavily by Neighbor Discovery Protocol (NDP), Router Advertisements (`33:33:00:00:00:01`), and Solicited-Node Multicast (`33:33:ff:xx:xx:xx`).
  * **Layer-2 Control Multicast (`01:80:c2:00:00:xx`):** Reserved by IEEE 802.1 for Spanning Tree (`01:80:c2:00:00:00`), LACP (`01:80:c2:00:00:02`), PAUSE frames (`01:80:c2:00:00:01`), and LLDP (`01:80:c2:00:00:0e`). Switches intercept these and do not forward them across normal ports.

* **Bit 1 (`0x02`) — Universal vs. Locally Administered:**
  When `byte[0] & 0x02 != 0` (meaning the second hex digit is `2`, `3`, `6`, `7`, `a`, `b`, `e`, or `f`), the address is **locally administered**.
  * **Privacy Randomization:** Modern Android, iOS, Windows, and Linux (`NetworkManager` / `iwd`) generate random per-SSID MAC addresses by setting Bit 1 to `1` and Bit 0 to `0` (so the second hex character is `2`, `6`, `a`, or `e`, e.g., `da:a1:19:4b:82:01`).
  * **Virtualization & Labs:** Hypervisors, containers, and custom test harnesses often use locally administered prefixes like `02:ca:fe:ba:be:01` or `52:54:00:xx:xx:xx` (QEMU/KVM).

> **Tip:** When you see a MAC address like `6c:4f:89:93:e7:c6` in Readwire, look at the second hex digit (`c` = `1100` in binary): Bit 0 is `0` (unicast) and Bit 1 is `0` (factory burned-in OUI). Compare that to `02:42:ac:11:00:02` (Docker's default bridge container MAC), where `2` (`0010` in binary) has Bit 1 set to `1` (locally administered).

---

## On-the-Wire Framing: Preamble, Header, Payload, and FCS

What your NIC actually transmits onto copper or fiber is slightly larger than what `libpcap` and Readwire display in the packet list. Here is the complete physical-to-software pipeline:

| Wire Stage | Size | Present in `libpcap` / Readwire? | Purpose |
| :--- | :--- | :--- | :--- |
| **Preamble** | 7 B (`0x55` × 7) | No (stripped by PHY) | Alternating `10101010` pattern so the receiver's clock locks onto the incoming bit stream. |
| **SFD (Start Frame Delimiter)** | 1 B (`0xd5`) | No (stripped by PHY) | Ends with `11` (`10101011`), signaling "the Destination MAC starts on the very next bit." |
| **Destination MAC** | 6 B | **Yes** (Bytes `0–5`) | Target interface MAC, multicast group, or `ff:ff:ff:ff:ff:ff`. |
| **Source MAC** | 6 B | **Yes** (Bytes `6–11`) | Originating interface MAC (always unicast). |
| **802.1Q Tag (Optional)** | 4 B | **Yes** (if VLAN-tagged) | Inserted if `EtherType == 0x8100` (or `0x88a8` for QinQ). |
| **EtherType** | 2 B | **Yes** (Bytes `12–13`) | Big-endian protocol ID (`0x0800` IPv4, `0x0806` ARP, `0x86dd` IPv6, etc.). |
| **Payload (L3 PDU)** | 46–1,500 B | **Yes** (Bytes `14+`) | IPv4/IPv6 packet, ARP message, EAPOL frame, etc. Padded with `0x00` if `< 46` B. |
| **FCS (Frame Check Sequence)** | 4 B (CRC-32) | Usually No (stripped by NIC) | Hardware integrity check. Frames failing FCS are silently dropped by the NIC unless configured otherwise. |
| **IFG (Interframe Gap)** | 12 B idle time | No (line idle) | Mandatory quiet period between consecutive frames on the wire. |

### Minimum Frame Size and Padding

Ethernet requires a minimum on-the-wire frame size of **64 bytes** (including the 14-byte header, 46-byte minimum payload, and 4-byte FCS). Because `libpcap` normally receives frames after the NIC strips the 4-byte FCS, the minimum Ethernet frame you see in Readwire is **60 bytes**.

What happens when a protocol payload is shorter than 46 bytes? For example, an **ARP** packet is only **28 bytes** long (`14 + 28 = 42` bytes). The transmitting NIC automatically appends **18 bytes of zero-padding (`0x00`)** after the ARP payload so the frame reaches 60 bytes (64 with FCS). When Readwire's ARP dissector parses the frame, it reads the exact 28 bytes defined by ARP and ignores the trailing Ethernet padding—though you can still see those `00` bytes in the hex pane!

> **Warning:** If you craft raw frames in a lab or capture loopback (`lo`) traffic, you may occasionally see frames shorter than 60 bytes (such as 42-byte ARP frames) because the kernel transmits locally before the hardware NIC pads them on egress.

### MTU, Jumbo Frames, and Path MTU

* **Standard MTU (`1500` bytes):** The maximum Layer-3 payload in standard Ethernet II is **1,500 bytes**, giving a 1,514-byte capture frame (1,518 bytes with FCS, or 1,522 bytes with an 802.1Q VLAN tag).
* **Jumbo Frames (`9000` bytes):** Data centers, SANs (iSCSI/NFS), and high-speed storage links often raise the MTU to `9000` bytes to reduce per-packet interrupt and header overhead. Every switch and router along the L2 path must agree on the jumbo MTU, or large packets will be silently dropped.
* **L2 vs. L3 MTU Confusion:** If a link has `MTU 1500` and a router adds a 4-byte 802.1Q tag, 8-byte PPPoE header, or 50-byte VXLAN/WireGuard tunnel header without adjusting the inner interface MTU, oversized frames hit the ceiling and cause **PMTUD black holes** (TCP connections hang right after the 3-way handshake).

---

## Ethernet II vs. IEEE 802.3 Length + LLC/SNAP

How does a receiver tell whether bytes `12–13` are an **Ethernet II EtherType** or an **IEEE 802.3 Payload Length**?

The boundary is mathematically clean:
* Values **`<= 1500` (`0x05dc`)** represent an **IEEE 802.3 Length** field. Immediately following byte `13` is an **802.2 LLC** header (`DSAP`, `SSAP`, `Control`)—often `aa aa 03` (SNAP) followed by a 3-byte OUI and 2-byte EtherType.
* Values **`>= 1536` (`0x0600`)** represent an **Ethernet II EtherType** (`0x0800` IPv4, `0x0806` ARP, `0x86dd` IPv6, `0x888e` EAPOL, `0x88cc` LLDP).

| Value Range (`u16` Big-Endian) | Interpretation | Next Bytes | Common Example |
| :--- | :--- | :--- | :--- |
| `0x0000 – 0x05dc` (`0–1500`) | **802.3 Frame Length** | 802.2 LLC (`DSAP/SSAP/Ctrl`) | Spanning Tree BPDUs (`0x0026`, LLC `42 42 03`) |
| `0x05dd – 0x05ff` (`1501–1535`) | Undefined / Reserved | — | Invalid on standard Ethernet |
| `0x0600 – 0xffff` (`1536–65535`) | **Ethernet II EtherType** | Direct L3/L2 Protocol Payload | IPv4 (`0x0800`), ARP (`0x0806`), IPv6 (`0x86dd`) |

---

## Byte-by-Byte Hex Walkthrough: A Real Ethernet II Frame

Let's walk through an actual 60-byte captured Ethernet II frame carrying an ARP Request, byte by byte, exactly as it appears in Readwire's Hex View:

```text
Offset  00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f   ASCII
0x0000  ff ff ff ff ff ff 6c 4f 89 93 e7 c6 08 06 00 01   ......lO........
0x0010  08 00 06 04 00 01 6c 4f 89 93 e7 c6 c0 a8 01 2a   ......lO.......*
0x0020  00 00 00 00 00 00 c0 a8 01 01 00 00 00 00 00 00   ................
0x0030  00 00 00 00 00 00 00 00 00 00 00 00               ............
```

Let's decode the first 14 bytes (the Ethernet II header) and see how it hands off to the payload:

1. **Bytes `0x00–0x05` (`ff ff ff ff ff ff`) — `dst_mac`:**
   All 48 bits are `1`. Bit 0 of byte 0 is `1` (group/multicast) and every bit is set, making this the **Layer-2 Broadcast** address. Every switch in the broadcast domain will flood this frame out all ports except the ingress port.
2. **Bytes `0x06–0x0b` (`6c 4f 89 93 e7 c6`) — `src_mac`:**
   Let's inspect the first byte `0x6c` (`0110 1100` in binary):
   * Bit 0 (`0x01`) = `0` → Unicast.
   * Bit 1 (`0x02`) = `0` → Globally unique factory OUI (`6c:4f:89`).
3. **Bytes `0x0c–0x0d` (`08 06`) — `ethertype`:**
   Big-endian `u16` = `0x0806` (`2054` decimal, which is `>= 1536`). This tells Readwire's Trail dissector (`id 1000`) to hand bytes `0x0e..0x29` to the **ARP** dissector (`id 1010`).
4. **Bytes `0x0e–0x29` (28 bytes) — Payload (ARP Request):**
   `00 01 08 00 06 04 00 01 ...` asks "Who has `192.168.1.1` (`c0 a8 01 01`)? Tell `192.168.1.42` (`c0 a8 01 2a`)."
5. **Bytes `0x2a–0x3b` (`00 00 ...`, 18 bytes) — Ethernet Padding:**
   Added by the NIC so `14 + 28 + 18 = 60` bytes (64 bytes on the wire once the 4-byte FCS is appended).

---

## Readwire UI Workflows

Readwire decodes Ethernet II (`id 1000`) automatically at the root of wired, USB-tethered, bridge, and managed Wi-Fi captures. Here is how to use the UI effectively when investigating Layer-2 behavior:

1. **Selecting the Right Capture Interface:**
   * Open the **Capture** toolbar and pick your physical NIC (`enp3s0`), USB tether (`enp3s0f4u3`), or bridge (`br0`) for Ethernet II framing.
   * If you capture on a Wi-Fi monitor interface (`mon0`), you will see **Radiotap + IEEE 802.11** headers instead of Ethernet II.
2. **Inspecting the Protocol Tree & Hex Pane:**
   * Click any packet in the **Packet List** to open the **Protocol Tree** (Packet Details).
   * Expand **Ethernet II (`eth`, Trail ID 1000)** to view `dst_mac`, `src_mac`, and `ethertype`. Clicking any field highlights its exact byte span in the **Hex Dump** pane below.
3. **Filtering by MAC Address or EtherType:**
   * Filter traffic to or from a specific host: `eth.src == 6c:4f:89:93:e7:c6` or `eth.dst == ff:ff:ff:ff:ff:ff`.
   * Filter by EtherType to isolate non-IP protocols: `eth.ethertype == 0x0806` (ARP), `eth.ethertype == 0x888e` (EAPOL), or `eth.ethertype == 0x88cc` (LLDP).
4. **Spotting Randomized vs. Factory MACs:**
   * Sort or group by `eth.src` in Readwire's endpoint statistics. Look at the second hex digit of `byte[0]`: `2`, `6`, `a`, or `e` immediately flags a locally administered or privacy-randomized device.

---

## Troubleshooting Layer-2 Ethernet Issues

| Symptom in Readwire | Likely Root Cause | How to Verify & Fix |
| :--- | :--- | :--- |
| **Only broadcast/multicast traffic visible** | Switched network unicast isolation (NIC only sees traffic to/from itself and broadcasts). | Expected on a switch! To capture other hosts' unicast traffic, use a **SPAN/mirror port**, a **network TAP**, or capture directly on the router/bridge. |
| **Frames missing or truncated at 1,514 bytes** | Snapshot length (`snaplen`) cap or MTU mismatch / jumbo frame drop. | Verify capture `snaplen` is `65535` (or `0` = unlimited). Check interface MTU with `ip link show`. |
| **Duplicate packets appearing back-to-back** | Capturing on `"any"` Linux cooked interface alongside a bridge, or NIC hardware/software loop. | Capture on a specific interface (e.g., `eth0` instead of `any` or `br0`) to eliminate duplicate bridge/veth copies. |
| **TCP handshake succeeds, then large transfers stall** | **PMTUD black hole** caused by VLAN/tunnel overhead pushing frames past 1,500 B. | Filter for `icmp` Type 3 Code 4 (*Fragmentation Needed*) or inspect `tcp.len` on stalled segments; lower interface MTU or clamp TCP MSS. |
| **Unexpected `0x00` bytes at the end of small frames** | Normal **Ethernet minimum-frame padding** (46-byte minimum payload). | Not an error—the NIC pads frames under 60 bytes (before FCS) with zeros. |
| **NIC drops incoming packets silently** | **FCS (CRC-32) errors** from a bad Cat5e/Cat6 cable, loose SFP transceiver, or duplex mismatch. | Check `ethtool -S <iface>` for `rx_crc_errors` or `rx_fcs_errors`; swap the patch cable or check speed/duplex negotiation. |


---

## Linux Layer-2 Stack & Kernel Interfaces

When you open Readwire on a Linux host, the interface list reflects how the kernel organizes Layer-2 devices. Understanding what each interface type actually puts onto the wire—and what `libpcap` sees—prevents hours of confusion when packets look slightly different from what you expected.

| Interface Name Pattern | Underlying Driver / Type | What Readwire Sees | Special Behavior |
| :--- | :--- | :--- | :--- |
| `eth0`, `enp3s0`, `eno1` | Physical Ethernet NIC (PCIe) | Standard 14-byte Ethernet II frames (FCS stripped by hardware) | Hardware offloads (TSO/GSO/GRO/VLAN) may coalesce large TCP segments up to 64 KB in captures. |
| `enp3s0f4u3`, `usb0`, `rndis0` | USB Ethernet / Android USB Tethering (`rndis_host` / `cdc_ether`) | Pseudo-Ethernet II frames over USB bulk transfers | Phone acts as a NAT router; you see Ethernet II between laptop and phone's virtual MAC. |
| `wlp1s0`, `wlan0` | Managed Wi-Fi (STA mode) | **Translated Ethernet II** frames (`802.11` stripped by mac80211) | You will **not** see Beacons, Probe Requests, or 802.11 ACKs here—only data and EAPOL. |
| `mon0`, `wlp1s0mon` | Wi-Fi Monitor Mode | **Radiotap + raw IEEE 802.11** (not Ethernet II) | Sees management/control frames and raw encrypted/decrypted wireless MPDUs. |
| `br0`, `docker0`, `virbr0` | Linux Software Bridge | Ethernet II frames forwarded between enslaved veth/tap/NIC ports | Capturing on `br0` shows traffic crossing the bridge; capturing on `veth*` isolates one container. |
| `any` | Linux Cooked Capture (`SLL` / `SLL2`) | **16- or 20-byte Linux Cooked Header**, not standard 14-byte Ethernet II | Replaces `dst_mac` + `src_mac` with direction, interface index, and `arphrd_type`. |

> **Important:** If you see TCP segments in Readwire that are **2,960 bytes** or **16,384 bytes** long on a 1,500-byte MTU Ethernet interface, your NIC is not violating the Ethernet standard! That is **TSO (TCP Segmentation Offload)** on transmit or **GRO (Generic Receive Offload)** on receive: `libpcap` taps the kernel *before* the NIC slices outgoing data into 1,500-byte frames, or *after* the kernel reassembles incoming frames. Disable offloads with `sudo ethtool -K eth0 tso off gso off gro off` when you need exact on-the-wire segment boundaries.

---

## Ethernet Switching, CAM Tables & Broadcast Storms

A managed or unmanaged Ethernet switch maintains a **CAM (Content Addressable Memory) table** mapping `(VLAN ID, MAC Address) → Switch Port`. Every time a frame arrives on a port, the switch performs two atomic steps:

1. **Source Learning:** It reads `src_mac` (`bytes 6–11`) and records or refreshes `src_mac → ingress_port` with an aging timer (typically **300 seconds**).
2. **Destination Lookup:** It reads `dst_mac` (`bytes 0–5`):
   * **Known Unicast:** If `dst_mac` is in the CAM table, the switch forwards the frame *only* out that single egress port.
   * **Unknown Unicast:** If `dst_mac` has aged out or never spoken yet, the switch **floods** the frame out every port in that VLAN except the ingress port.
   * **Broadcast (`ff:ff:ff:ff:ff:ff`) or Multicast (`bit 0 == 1`):** Flooded out all ports in the VLAN (unless **IGMP Snooping** restricts multicast to subscribed ports).

### What Happens During a Layer-2 Loop?

Because Ethernet II has **no TTL (Time-to-Live)** field—unlike IPv4's `TTL` or IPv6's `Hop Limit`—a physical or virtual loop between two switches without **Spanning Tree Protocol (STP / RSTP)** causes a **broadcast storm**:
* A single ARP Request (`ff:ff:ff:ff:ff:ff`) loops endlessly around the ring, multiplying exponentially until 100% of link bandwidth is consumed in milliseconds.
* Switches rapidly flap `src_mac` between ports in their CAM table, breaking unicast delivery even for unrelated hosts.
* In Readwire, a Layer-2 loop looks unmistakable: the exact same broadcast/multicast payload repeating thousands of times per second with identical `src_mac` and `ethertype` and microsecond deltas.

---

## Correlating Readwire Captures with Linux CLI Tools

Pairing Readwire's packet view with standard Linux `iproute2` and `ethtool` commands gives you complete visibility into both the wire and the host:

```bash
# Inspect MAC addresses, MTU, link state, and promiscuous mode
ip -d link show dev eth0

# Check negotiated speed, duplex, link partner, and hardware offloads
ethtool eth0
ethtool -k eth0 | grep -E 'offload|vlan'

# View hardware-level CRC/FCS, alignment, and RX drop counters
ethtool -S eth0 | grep -iE 'err|crc|fcs|drop|miss'

# Inspect the kernel's local bridge forwarding database (CAM table)
bridge fdb show br br0
```

When a packet appears in `ethtool -S` under `rx_crc_errors` or `rx_length_errors` but never shows up in Readwire, the physical NIC rejected the frame before `libpcap` could see it—pointing directly to a bad cable, dirty fiber LC connector, or EMI noise rather than a software bug.
