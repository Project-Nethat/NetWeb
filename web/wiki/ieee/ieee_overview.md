# IEEE 802 Standards Overview

If you have ever plugged an Ethernet cable into a laptop, connected your phone to a coffee-shop Wi-Fi network, or paired wireless earbuds, you have used an **IEEE 802** protocol. In Readwire, understanding the IEEE 802 family is the single fastest way to make sense of why packets look completely different depending on which network interface you capture from—why `eth0` hands you neat 14-byte headers, why `wlp1s0` hides Wi-Fi management traffic, and why `mon0` suddenly floods your screen with radio metadata, Beacons, and Probe Requests.

At its core, **IEEE 802** is a family of standards maintained by the Institute of Electrical and Electronics Engineers that governs how devices share physical media—copper wires, fiber-optic strands, or open radio airwaves—and exchange **Layer-2 (Data Link Layer)** frames.

---

## Everyday Intuition: Shipping Envelopes and Local Couriers

Imagine sending a letter across town. The **letter inside** is your Layer-3/Layer-4 payload (an IP packet carrying TCP or UDP data). It stays the same from sender to receiver. However, the **outer envelope** changes depending on how the letter travels on each hop:

- If a courier rides a bicycle down a dedicated bike lane (**wired Ethernet / IEEE 802.3**), the envelope only needs a `From` sticker, a `To` sticker, and a `Contents Type` label (`IPv4`, `IPv6`, `ARP`). The bike lane is private and collision-free on modern switches.
- If a courier shouts across a crowded room (**Wi-Fi / IEEE 802.11**), a simple `From`/`To` sticker is not enough. Everyone in the room shares the same air. You need extra metadata on the envelope: who is coordinating the room (`BSSID`), how long the speaker is reserving the airwaves (`Duration`), whether the message is a shout-out to everyone (`Beacon`), a question (`Probe Request`), or actual cargo (`Data`), plus a local postmark from your radio card telling you how loud the signal was (**Radiotap**).
- If a courier hands a tiny parcel to a low-power sensor mesh (**Zigbee / Thread / IEEE 802.15.4**) or a short-range headset (**Bluetooth / IEEE 802.15.1**), the envelope shrinks to fit tiny frames and strict power budgets.

IEEE 802 defines the rules for all of those envelopes. Whenever Readwire opens a capture on an interface, the Linux kernel tells Readwire which kind of envelope it is handing over using a **Data Link Type (DLT)**.

---

## Major IEEE 802 Working Groups

The IEEE 802 LAN/MAN Standards Committee splits its work into numbered working groups. Each group owns a specific physical medium, framing format, and media-access design.

| Standard | Technology | Typical Linux Interface | Link-Layer Type (DLT) | Primary Use Case |
| :--- | :--- | :--- | :--- | :--- |
| **IEEE 802.3** | Wired Ethernet (10M to 400G) | `eth0`, `enp*`, `veth*` | `EN10MB` (`DLT_EN10MB`) | Switched LANs, data centers, virtual Ethernet pairs |
| **IEEE 802.1Q** | VLAN Tagging (4-byte `0x8100` tag) | `eth0.10`, trunk ports | `EN10MB` | Logical network segmentation over Ethernet trunks |
| **IEEE 802.11** | Wireless LAN (Wi-Fi 1 through Wi-Fi 7) | `mon0` (monitor) / `wlp*` (managed) | `IEEE802_11_RADIO` / `EN10MB` | Wireless local networks, IoT, hotspots |
| **IEEE 802.15.1** | Bluetooth Classic & Bluetooth Low Energy | `hci0` (BlueZ HCI) | `BLUETOOTH_HCI_H4_WITH_PHDR` | Audio, wearables, peripherals, BLE beacons |
| **IEEE 802.15.4** | Low-Rate WPAN (Zigbee, Thread, 6LoWPAN) | `wpan0` | `IEEE802_15_4_WITHFCS` | Smart home sensors, industrial mesh IoT |
| **IEEE 802.1X** | Port-Based Network Access Control (`EAPOL`) | Wired & Wi-Fi | Carried over `0x888e` | WPA2/WPA3 4-way handshakes, Enterprise auth |
| **IEEE 802.2** | Logical Link Control (LLC) + SNAP | Encapsulated inside 802.11/802.3 | Inner sublayer | Identifies Layer-3 protocol (`EtherType`) |

> **Note:** Even though `EN10MB` literally stands for "Ethernet 10 Megabit," `libpcap` and Linux use `DLT_EN10MB` for **all** Ethernet II speeds (10 Mbps, 1 Gbps, 10 Gbps, 100 Gbps) as well as virtual interfaces (`veth`, `br0`) and **managed-mode Wi-Fi** (`wlp1s0`) where the kernel pretends the Wi-Fi card is an Ethernet card.

---

## The Two Sublayers of Layer 2: MAC and LLC

In the classic OSI model, Layer 2 (Data Link) is a single box. IEEE 802 realized early on that **how you access a wire or radio channel** is completely separate from **how you label the protocol inside the frame**. So IEEE 802 split Layer 2 into two sublayers:

### 1. MAC (Media Access Control) — The Lower Sublayer

The MAC sublayer talks directly to the physical layer (PHY). Its responsibilities are:

1. **Hardware Addressing (48-bit MAC Addresses):**
   Every interface has a 6-byte (48-bit) MAC address written in hex pairs like `02:de:ad:be:ef:01`. The **first byte** contains two special control bits in its least-significant positions:
   - **Bit `0` (I/G — Individual/Group bit, mask `0x01`):**
     - `0` = **Unicast** (addressed to one specific radio or NIC).
     - `1` = **Multicast or Broadcast** (`ff:ff:ff:ff:ff:ff` has bit `0` set; IPv4 multicast `01:00:5e:...` and IPv6 multicast `33:33:...` also have bit `0` set).
   - **Bit `1` (U/L — Universal/Local bit, mask `0x02`):**
     - `0` = **Universally Administered (UAA)**, burned in by the manufacturer using an IEEE-assigned 24-bit OUI (e.g., `dc:a6:32` for Raspberry Pi).
     - `1` = **Locally Administered (LAA)**, chosen by software, privacy MAC randomization on phones, or lab setups (e.g., `02:de:ad:be:ef:01` where `0x02` has bit `1` = `1` and bit `0` = `0`).

   | First Byte (Hex) | Binary (`b7..b0`) | I/G (`b0`) | U/L (`b1`) | Address Type |
   | :--- | :--- | :--- | :--- | :--- |
   | `0x00` (`00:...`) | `00000000` | `0` (Unicast) | `0` (Universal) | Hardware vendor MAC |
   | `0x02` (`02:...`) | `00000010` | `0` (Unicast) | `1` (Local) | Lab / randomized unicast MAC |
   | `0x01` (`01:00:5e:...`) | `00000001` | `1` (Group) | `0` (Universal) | Multicast group MAC |
   | `0xff` (`ff:ff:ff:ff:ff:ff`) | `11111111` | `1` (Group) | `1` (Local) | Layer-2 Broadcast |

2. **Framing & Delimiting:** Marking where a frame begins and ends, and adding addressing/control fields.
3. **Channel Access / Collision Handling:**
   - Wired **802.3** historically used **CSMA/CD** (Carrier Sense Multiple Access with Collision Detection), though modern full-duplex switched Ethernet has no collisions.
   - Wireless **802.11** uses **CSMA/CA** (Collision Avoidance) with random backoff timers, `RTS`/`CTS` airtime reservations, and mandatory `ACK` receipts because a radio cannot reliably listen while transmitting.
4. **Error Detection (`FCS`):** Appending a 4-byte **Frame Check Sequence (CRC-32)** at the end of every frame so receivers can silently discard corrupted frames.

### 2. LLC (Logical Link Control — IEEE 802.2) — The Upper Sublayer

In standard **Ethernet II**, there is no separate LLC header—the 2-byte `EtherType` field (`0x0800` for IPv4, `0x0806` for ARP, `0x86dd` for IPv6, `0x888e` for EAPOL) sits right at byte offset `12` of the frame. (Historically, original IEEE 802.3 put a *Length* field `<= 1500` at offset `12` followed by 802.2 LLC, while Ethernet II put *EtherType* `>= 0x0600` (`1536`) at offset `12` so both could coexist on the same wire.)

In **IEEE 802.11 Wi-Fi Data frames**, however, the 802.11 MAC header does **not** have an `EtherType` field! Without LLC, a Wi-Fi receiver would have no idea whether the payload inside a Data frame is IPv4, IPv6, ARP, or a WPA2 EAPOL key frame.

To solve this, Wi-Fi Data frames place an **8-byte LLC/SNAP header** immediately after the 802.11 MAC header (and optional 2-byte QoS Control field):

| Offset | Size | Value | Meaning |
| :--- | :--- | :--- | :--- |
| `0` | 1 B | `0xaa` | **DSAP** (Destination Service Access Point) = SNAP (`0xaa`) |
| `1` | 1 B | `0xaa` | **SSAP** (Source Service Access Point) = SNAP (`0xaa`) |
| `2` | 1 B | `0x03` | **Control** = Unnumbered Information (`UI`) |
| `3`–`5` | 3 B | `00 00 00` | **OUI** (Organizationally Unique Identifier) = Ethernet encapsulation |
| `6`–`7` | 2 B | e.g. `0x888e` | **EtherType** (Big-Endian: `0x0800` IPv4, `0x86dd` IPv6, `0x888e` EAPOL) |

In Readwire's `trs_lib/WiFi/Radiotap/radiotap.trs` (Trail ID `5000`), you can see this exact check in action: when a Data frame (`fc_type == 2`) has `bytes[0, 8] == "aa aa 03 00 00 00 88 8e"`, Trail skips those 8 LLC/SNAP bytes and hands the remaining payload straight to the **EAPOL (`ethertype = 0x888e`, Trail ID `4000`)** dissector!

---

## IEEE 802.1Q (VLANs) and IEEE 802.1X (EAPOL)

Two other IEEE 802 standards show up constantly in Readwire captures:

### IEEE 802.1Q (Virtual LAN Tagging)
When a switch trunk carries multiple isolated networks over a single Ethernet cable, it inserts a **4-byte 802.1Q tag** between the Source MAC and the original EtherType:

| Offset | Size | Field | Meaning |
| :--- | :--- | :--- | :--- |
| `0x0c` | 2 B | **TPID** | Tag Protocol Identifier, always `0x8100` (or `0x88a8` for QinQ `802.1ad`). |
| `0x0e` | 2 B | **TCI** | 3-bit **PCP** (QoS priority `0–7`) + 1-bit **DEI** (Drop Eligible) + 12-bit **VID** (VLAN ID `1–4094`). |
| `0x10` | 2 B | **Inner EtherType** | The real protocol (`0x0800` IPv4, `0x86dd` IPv6, `0x0806` ARP). |

### IEEE 802.1X (EAPOL — `0x888e`)
Port-Based Network Access Control uses **EAP over LAN (EAPOL)**, identified by EtherType `0x888e`. On wired enterprise networks, switches block all IP traffic until the client completes an 802.1X EAP exchange over `0x888e`. On Wi-Fi (WPA2/WPA3), the exact same `0x888e` EtherType—carried inside the 8-byte `aa aa 03 00 00 00 88 8e` LLC/SNAP header—delivers the **4-Way Handshake** (`EAPOL-Key` frames) that derives the session encryption keys (`PTK` and `GTK`).

---

## Why Interface Mode & DLT Matter in Readwire

A common point of confusion when first opening Readwire is: *"I am connected to Wi-Fi on `wlp1s0`, so why don't I see any 802.11 Beacons or Probe Requests?"*

The answer lies in how the Linux kernel's networking stack (`mac80211` + `cfg80211`) translates frames depending on the interface mode:

1. **Wired NIC (`eth0` / `enp3s0`):**
   - The NIC hardware strips the physical preamble and usually strips the 4-byte Ethernet `FCS` before DMA-ing the frame into kernel memory.
   - Readwire receives clean **14-byte Ethernet II** frames (`DLT_EN10MB`).
2. **Managed-Mode Wi-Fi (`wlp1s0`):**
   - Your Wi-Fi card is associated with one specific Access Point. The radio hardware drops all frames not addressed to your MAC (or broadcast) and handles Beacons, ACKs, and encryption in firmware/kernel.
   - Before handing Data frames up to `AF_PACKET` / `libpcap`, the Linux kernel **strips the 802.11 MAC header and the 8-byte LLC/SNAP header**, and fabricates a fake **14-byte Ethernet II (`EN10MB`)** header using `addr1`/`addr2`/`addr3` and the SNAP `EtherType`.
   - As a result, `wlp1s0` looks identical to `eth0` in Readwire—you see IPv4, TCP, UDP, DNS, and HTTP, but **zero** Beacons, **zero** Probe Requests, **zero** Deauths, and **zero** other-station traffic.
3. **Monitor-Mode Wi-Fi (`mon0`):**
   - Monitor mode puts the radio into passive listening on a single RF channel (for example, Channel 6 = `2437 MHz`).
   - Every valid 802.11 frame heard in the air—Management, Control, and Data from **every** nearby AP and client—is passed straight to Readwire wrapped in a local **Radiotap** header (`DLT_IEEE802_11_RADIO`).
   - If the network is open, you see plaintext LLC/SNAP + IP traffic. If the network uses WPA2/WPA3, you see the unencrypted 802.11 Management frames, unencrypted Control frames, the 4-way **EAPOL (`0x888e`)** handshake, and encrypted Data payloads.
4. **Bluetooth (`hci0`) & 802.15.4 (`wpan0`):**
   - Bluetooth captures use `BLUETOOTH_HCI_H4_WITH_PHDR` (a 4-byte direction pseudo-header followed by HCI Command/Event/ACL/SCO packets).
   - 802.15.4 captures use `IEEE802_15_4_WITHFCS` (compact 2-byte Frame Control, sequence number, PAN ID, short/extended addresses, and trailing 2-byte CRC-16 FCS).

> **Important:** Because each DLT has a completely different starting layout, Readwire uses the interface's DLT (`link == "EN10MB"` vs `link == "IEEE802_11_RADIO"`) to choose the root Trail protocol (`Ethernet` vs `Radiotap` ID `5000`).

---

## Byte-by-Byte Hex Walkthrough: Ethernet II vs. 802.11 + LLC/SNAP

To see the IEEE 802 split with your own eyes, compare the exact same **EAPOL (`0x888e`)** frame captured on a wired `802.1X` switch (`EN10MB`) versus over the air on monitor-mode Wi-Fi (`IEEE802_11_RADIO`).

### Case A: Wired Ethernet II (`DLT_EN10MB`, 14-byte header)

```text
Offset  Hex Bytes                                        Decoded Field
------  -----------------------------------------------  ----------------------------------------
0x0000  00 11 22 33 44 55                                Destination MAC (addr_dst)
0x0006  66 77 88 99 aa bb                                Source MAC (addr_src)
0x000c  88 8e                                            EtherType = 0x888e (IEEE 802.1X EAPOL)
0x000e  02 03 00 5f ...                                  EAPOL Payload starts immediately at 0x0e
```

Total link-layer overhead before the EAPOL payload: **14 bytes**.

### Case B: Monitor-Mode Wi-Fi (`DLT_IEEE802_11_RADIO`, Radiotap + 802.11 QoS Data + LLC/SNAP)

```text
Offset  Hex Bytes                                        Decoded Field
------  -----------------------------------------------  ----------------------------------------
0x0000  00 00 08 00 00 00 00 00                          Radiotap Header (8-byte minimal TX/virtual)
0x0008  88 02                                            802.11 Frame Control: QoS Data (fc_type=2, subtype=8), FromDS=1
0x000a  2c 00                                            Duration = 44 us
0x000c  00 11 22 33 44 55                                addr1 (DA / Receiver: Client STA)
0x0012  aa bb cc dd ee ff                                addr2 (TA / Transmitter: AP BSSID)
0x0018  66 77 88 99 aa bb                                addr3 (SA / Original Source)
0x001e  10 00                                            seq_ctrl (Frag 0, Seq 1)
0x0020  00 00                                            qos_ctrl (TID 0, Best Effort)
0x0022  aa aa 03                                         LLC Header: DSAP=0xaa, SSAP=0xaa, Ctrl=0x03
0x0025  00 00 00                                         SNAP OUI = 00:00:00 (Ethernet encapsulation)
0x0028  88 8e                                            SNAP EtherType = 0x888e (EAPOL)
0x002a  02 03 00 5f ...                                  EAPOL Payload starts at 0x2a
```

Notice how the **802.11 MAC header** (`24 + 2 = 26 bytes`) handles wireless delivery (`addr1`, `addr2`, `addr3`, `duration`, `seq_ctrl`, `qos_ctrl`), while the **802.2 LLC/SNAP header** (`8 bytes`: `aa aa 03 00 00 00 88 8e`) bridges the gap to the exact same `0x888e` EtherType!

---

## Readwire UI Workflows

### 1. Checking Interface DLT and Mode
1. Open the **Interfaces** tab in Readwire.
2. Look at the interface list (`eth0`, `wlp1s0`, `mon0`).
3. Notice how `mon0` appears with link type `IEEE802_11_RADIO`, whereas `eth0` and `wlp1s0` appear as `EN10MB`.
4. Before starting a monitor-mode capture on `mon0`, check if `wlp1s0` shares the same physical radio (`wiphy`). If it does, toggle `wlp1s0` **Down** so background scans do not yank your radio off-channel.

### 2. Filtering Across Link-Layer Types
In the Readwire filter bar, **Trail protocol fields** work consistently when the relevant protocol is present:
- On `mon0` (`IEEE802_11_RADIO`), filter by `wifi_fc == 0x80` (Beacons), `fc_type == 0` (all Management), or `ethertype == 0x888e` (EAPOL handshakes).
- On `eth0` or `wlp1s0` (`EN10MB`), `wifi_fc` does not exist because the kernel already stripped the 802.11 header; filter by `ethertype == 0x0800`, `ip.dst`, `tcp.port`, etc.

### 3. Inspecting the Protocol Tree
Click any captured Wi-Fi packet in Readwire to expand its **Protocol Tree**:
- **Layer 1 (`RADIOTAP`):** Shows Trail ID `5000` (`rt_version`, `rt_len`, `present`, plus the decoded `IEEE 802.11` group).
- **Layer 2 (`WIFI_MGMT` / `EAPOL`):** Shows the chained Trail dissector (`5010` Beacon, `5020` Probe Req, `5021` Probe Resp, `4000` EAPOL, etc.).

---

## Troubleshooting

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| Capture on `wlp1s0` shows Ethernet II (`EN10MB`) and no Beacons | Interface is in **Managed** mode, not **Monitor** mode | Create/use `mon0` in Monitor mode and capture on `mon0`. |
| BPF filter like `wlan type mgt` is rejected | You are applying an 802.11 BPF filter to an `EN10MB` interface | Switch capture interface to `mon0` (`IEEE802_11_RADIO`) or use standard Ethernet/IP BPF syntax on `EN10MB`. |
| `mon0` stops seeing traffic after a few seconds | `NetworkManager` / `wpa_supplicant` on `wlp1s0` is scanning other channels | Bring `wlp1s0` **Down** in the **Interfaces** tab and lock `mon0` to your target channel. |
| EAPOL (`0x888e`) frames don't decode inside QoS Data | Non-standard LLC/SNAP or encrypted/malformed frame | Verify bytes immediately after `qos_ctrl` start with `aa aa 03 00 00 00 88 8e`. |
| Ethernet capture shows `0x8100` instead of `0x0800` | Switch port is sending 802.1Q VLAN-tagged frames | Look 4 bytes deeper at offset `0x10` for the inner EtherType, or filter by VLAN ID. |


---

## Deep Dive: How Linux Bridges Layer 2 (`AF_PACKET`, `libpcap`, and `mac80211`)

When a frame arrives at a network card—whether over copper, fiber, or 2.4 GHz radio—it passes through several layers of the Linux kernel before Readwire ever displays it in the packet list:

1. **Hardware & Firmware:** The PHY demodulates electrical pulses or radio waves into raw bits, checks the frame's **FCS (CRC-32)**, and (on managed Wi-Fi or Ethernet) drops frames whose destination MAC does not match the interface or a subscribed multicast/broadcast address.
2. **Kernel Driver (`sk_buff`):** The driver allocates a Linux socket buffer (`sk_buff`) and attaches link-layer metadata.
   - For Ethernet (`eth0`), the `sk_buff` starts at the 14-byte Ethernet II header (`ARPHRD_ETHER` → `DLT_EN10MB`).
   - For monitor-mode Wi-Fi (`mon0`), `mac80211` prepends the Radiotap header (`ARPHRD_IEEE80211_RADIOTAP` → `DLT_IEEE802_11_RADIO`) so user space can see signal strength, channel, and flags alongside the raw 802.11 MAC header.
   - For managed-mode Wi-Fi (`wlp1s0`), `mac80211` handles encryption/decryption (CCMP/GCMP) in kernel or firmware, strips the 802.11 MAC header and 8-byte `aa aa 03 00 00 00` LLC/SNAP header, and builds a synthetic 14-byte Ethernet II header (`DLT_EN10MB`) so standard IP applications (`curl`, browsers, `ssh`) never have to care that the link is wireless.
3. **`AF_PACKET` / `libpcap` Tap:** Readwire opens a packet capture handle on the chosen interface. Because `AF_PACKET` taps *before* IP routing but *after* the driver's `sk_buff` normalization, `wlp1s0` only ever hands Readwire `EN10MB` Ethernet II frames, whereas `mon0` hands Readwire `IEEE802_11_RADIO` frames.

---

## Worked Lab Exercise: Tracing One Packet Across Two Modes

Suppose you want to see the difference between **Managed Mode (`wlp1s0`)** and **Monitor Mode (`mon0`)** for yourself on an open or lab Wi-Fi network:

1. **Step 1 — Capture on `wlp1s0` (`EN10MB`):**
   - Start a capture on `wlp1s0` and open a webpage or ping your router (`192.168.1.1`).
   - Click any ICMP Echo Request in Readwire. You will see:
     - **Layer 2 (`Ethernet II`):** 14 bytes (`dst_mac`, `src_mac`, `ethertype = 0x0800`).
     - **Layer 3 (`IPv4`):** Starts immediately at byte offset `14` (`0x0e`).
   - Try typing `wifi_fc == 0x80` in the filter bar: nothing matches, because no 802.11 headers exist on `wlp1s0`.
2. **Step 2 — Capture on `mon0` (`IEEE802_11_RADIO`):**
   - Bring `wlp1s0` Down (or use a second USB Wi-Fi adapter in monitor mode) and start a capture on `mon0` tuned to your AP's channel.
   - Immediately, the packet list fills with **Beacons (`0x80`)**, **ACKs (`0xd4`)**, and **QoS Data (`0x88`)** frames.
   - If you connect a device to a WPA2/WPA3 network while capturing on `mon0`, filter with `ethertype == 0x888e` to watch the 4 **EAPOL-Key** frames of the 4-way handshake—something completely invisible on `wlp1s0`!

---

## Quick Reference: Capture Filters (BPF) vs. Readwire Display Filters

| Goal | Interface DLT | BPF Capture Filter | Readwire Trail Display Filter |
| :--- | :--- | :--- | :--- |
| Capture only IPv4 traffic | `EN10MB` | `ip` | `ethertype == 0x0800` |
| Capture VLAN-tagged frames | `EN10MB` | `vlan` | `ethertype == 0x8100` |
| Capture Wi-Fi Management frames | `IEEE802_11_RADIO` | `wlan type mgt` | `fc_type == 0` |
| Capture only 802.11 Beacons | `IEEE802_11_RADIO` | `wlan type mgt subtype beacon` | `wifi_fc == 0x80` |
| Capture Probe Requests & Responses | `IEEE802_11_RADIO` | `wlan type mgt subtype probe-req or wlan type mgt subtype probe-resp` | `wifi_fc == 0x40 || wifi_fc == 0x50` |
| Capture WPA2/WPA3 4-Way Handshake | `IEEE802_11_RADIO` | `ether proto 0x888e` | `ethertype == 0x888e` |


---

## Glossary of IEEE 802 Terms

- **DLT (Data Link Type):** An identifier used by `libpcap` and Readwire (`EN10MB`, `IEEE802_11_RADIO`, `IEEE802_15_4_WITHFCS`) that specifies what header sits at byte `0` of every captured packet.
- **MAC (Media Access Control):** The lower sublayer of Layer 2 responsible for 48-bit hardware addressing, framing, collision handling (`CSMA/CD` or `CSMA/CA`), and `FCS` error detection.
- **LLC (Logical Link Control — IEEE 802.2):** The upper sublayer of Layer 2 that wraps non-Ethernet frames (such as 802.11 Data frames) with an 8-byte `aa aa 03 00 00 00` SNAP header so a standard 16-bit `EtherType` can identify the Layer-3 protocol inside.
- **EtherType:** A 2-byte big-endian protocol identifier (`0x0800` IPv4, `0x0806` ARP, `0x8100` 802.1Q VLAN, `0x86dd` IPv6, `0x888e` EAPOL).
- **FCS (Frame Check Sequence):** A trailing 4-byte CRC-32 checksum appended by hardware to detect bit errors in transit.

---

## Summary Checklist: Choosing the Right Interface & Filter

1. **Need IP, TCP, UDP, DNS, or HTTP on a connected host?** Capture on `eth0` or `wlp1s0` (`EN10MB`) and use standard Ethernet/IP filters (`ethertype == 0x0800`, `tcp.port == 443`).
2. **Need Beacons, Probe Requests, Deauths, or WPA2/WPA3 4-Way Handshakes?** Bring `wlp1s0` **Down**, capture on `mon0` (`IEEE802_11_RADIO`), and use Trail Wi-Fi filters (`wifi_fc == 0x80`, `fc_type == 0`, `ethertype == 0x888e`).
3. **Need to inspect Bluetooth or IoT Mesh?** Use `hci0` (`BLUETOOTH_HCI_H4_WITH_PHDR`) for BLE/Classic or `wpan0` (`IEEE802_15_4_WITHFCS`) for Zigbee/Thread.
