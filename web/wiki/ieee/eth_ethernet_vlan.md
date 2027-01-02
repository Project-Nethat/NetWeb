# Ethernet II & 802.1Q VLAN (Trail IDs 1000, 1001)

Every packet traveling across a wired LAN, a Linux bridge, or a virtual switch starts with a tiny, unforgiving 14-byte header: **Ethernet II** (`eth`, Trail ID `1000`). And when a single physical cable needs to carry multiple isolated networks at once—such as separating guest Wi-Fi, VoIP phones, and corporate servers over one switch uplink—it inserts a 4-byte **IEEE 802.1Q VLAN tag** (`vlan`, Trail ID `1001`) right in the middle of that header.

Understanding these two Trail dissectors is essential because they act as the **protocol multiplexer** for everything above them. If the `ethertype` or `tci` field is misinterpreted, Readwire cannot chain into IPv4, IPv6, ARP, EAPOL, or LLDP.

---

## Everyday Intuition: Envelopes Inside Envelopes

Think of **Ethernet II** as a standardized shipping label glued to the outside of a box:
* **`dst_mac`** is the *To:* line (the next-hop device on the local wire).
* **`src_mac`** is the *From:* line (the sender's network card).
* **`ethertype`** is the *Contents:* sticker ("Inside this box is an IPv4 letter," or "Inside this box is an ARP inquiry").

Now imagine a building mailroom where one conveyor belt carries boxes for three different companies—Finance, Engineering, and Guest Services—and you cannot let them mix. Instead of building three separate conveyor belts, you slap a color-coded **VLAN sticker (`0x8100`)** onto each box before the *Contents:* sticker:
* The outer Ethernet label still gets the box to the next switch.
* The 4-byte **802.1Q VLAN tag** tells the switch *which isolated virtual LAN* (`VID`) the box belongs to and how urgent it is (`PCP`).
* Immediately after the VLAN tag sits the **original `inner_ethertype`**, so the receiving host strips the tag and hands the payload to IPv4, IPv6, or ARP as if nothing changed.

---

## Ethernet II (`id 1000`) — Field-by-Field Breakdown

Ethernet II is fixed at **14 bytes** (offsets `0x00` through `0x0d`). There are no options, no variable-length fields, and no checksum inside the header itself (integrity is handled by the trailing 4-byte hardware FCS).

| Offset | Field | Size & Type | Endianness | Meaning & Common Values |
| :--- | :--- | :--- | :--- | :--- |
| `0x00–0x05` | `dst_mac` | 6 B (`mac`) | Network (MSB first) | Destination hardware MAC (`ff:ff:ff:ff:ff:ff` for L2 broadcast; `01:00:5e:...` for IPv4 multicast; `33:33:...` for IPv6 multicast). |
| `0x06–0x0b` | `src_mac` | 6 B (`mac`) | Network (MSB first) | Source hardware MAC of the transmitting interface (always unicast; Bit 0 of byte 0 is `0`). |
| `0x0c–0x0d` | `ethertype` | 2 B (`u16`) | Big-Endian | Identifies the encapsulated protocol (`>= 0x0600`). Trail chains the next dissector using this value. |

### Essential EtherType Registry

In Readwire's Trail engine, `ethertype` determines which dissector runs next:

| EtherType (Hex) | Protocol | Trail Action / Chained Dissector | Typical Context |
| :--- | :--- | :--- | :--- |
| `0x0800` | **IPv4** | Chains to `ipv4` | Standard IPv4 internet/LAN traffic |
| `0x0806` | **ARP** | Chains to `arp` (ID `1010`) | IPv4-to-MAC address resolution |
| `0x0842` | **Wake-on-LAN** | Chains to `wol` (ID `1030`) | Raw L2 Magic Packet (`ff*6 + MAC*16`) |
| `0x8100` | **IEEE 802.1Q VLAN** | Chains to `vlan` (ID `1001`) | Tagged trunk/hybrid switch ports |
| `0x86dd` | **IPv6** | Chains to `ipv6` | Modern IPv6 traffic & NDP |
| `0x888e` | **EAPOL (802.1X)** | Chains to `eapol` (ID `4000`) | Wired 802.1X & Wi-Fi WPA2/WPA3 4-Way Handshake |
| `0x88a8` | **IEEE 802.1ad (QinQ)** | Service VLAN (S-TAG) | Carrier/ISP double-tagged trunks |
| `0x88cc` | **LLDP** | Chains to `lldp` (ID `1020`) | Switch/router neighbor discovery |
| `0x8863` / `0x8864` | **PPPoE Discovery / Session** | PPPoE | DSL / Fiber ISP subscriber links |
| `0x88b5` | **IEEE 802.1 Local Exp.** | Custom / Lab | Experimental or proprietary L2 frames |

---

## IEEE 802.1Q VLAN Tag (`id 1001`) — Field-by-Field Breakdown

When `ethertype == 0x8100` (the **TPID**, Tag Protocol Identifier), the next **4 bytes** are not the Layer-3 payload—they are the **802.1Q VLAN tag** (`id 1001`).

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|           TPID = 0x8100       | PCP |D|      VID (12 bits)    |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|        inner_ethertype        |     Encapsulated Payload...
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

*(Note: `TPID = 0x8100` was already consumed as the outer `ethertype` field of Ethernet II (`id 1000`), so `vlan` (`id 1001`) parses the 4 bytes immediately following it: `tci` and `inner_ethertype`.)*

| Offset (in VLAN) | Field | Size & Type | Bit Layout | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| `0x00–0x01` | `tci` | 2 B (`u16`, Big) | `PCP (3b) \| DEI (1b) \| VID (12b)` | **Tag Control Information.** Packs QoS priority, drop eligibility, and the 12-bit VLAN ID. |
| `0x02–0x03` | `inner_ethertype` | 2 B (`u16`, Big) | All 16 bits | Real EtherType of the encapsulated payload (`0x0800`, `0x0806`, `0x86dd`, or another `0x8100` for stacked tags). Trail chains via `next ethertype = inner_ethertype`. |

### Unpacking the 16-Bit `tci` Field

Because `tci` packs three distinct values into 2 bytes, you extract them with bitmasks:

1. **PCP — Priority Code Point (Top 3 bits: `(tci >> 13) & 0x07`):**
   Implements **IEEE 802.1p** Class of Service (CoS) from `0` (Best Effort) to `7` (Network Control):
   * `0` (`000`): Best Effort (default data)
   * `1` (`001`): Background (bulk transfers)
   * `2` (`010`): Excellent Effort
   * `3` (`011`): Critical Applications
   * `4` (`100`): Video (`< 100 ms` latency)
   * `5` (`101`): Voice (`< 10 ms` latency, VoIP RTP)
   * `6` (`110`): Internetwork Control (OSPF, BGP, STP)
   * `7` (`111`): Network Control (highest priority)

2. **DEI — Drop Eligible Indicator (1 bit: `(tci >> 12) & 0x01`):**
   Formerly called CFI (Canonical Format Indicator). When `DEI = 1`, switches experiencing congestion are permitted to drop this frame before dropping frames with `DEI = 0`.

3. **VID — VLAN Identifier (Bottom 12 bits: `tci & 0x0fff`):**
   Identifies which virtual LAN the frame belongs to (`0–4095`):
   * **`VID 0`:** Priority-tagged only! The frame has no VLAN membership (treated like the port's native/untagged VLAN), but carries a `PCP` QoS value.
   * **`VID 1`:** Default VLAN on most switches.
   * **`VID 2–4094`:** Usable customer/enterprise VLAN IDs.
   * **`VID 4095` (`0xfff`):** Reserved by the IEEE standard; must never appear on the wire.

### Access Ports vs. Trunk Ports vs. Native VLAN

* **Access Port:** Connected to an end device (PC, printer). The switch strips the 802.1Q tag on egress and adds the port's configured PVID on ingress. Capturing on the PC shows plain Ethernet II (`id 1000`) with **no** `0x8100` tag.
* **Trunk Port:** Connected between switches, routers ("router-on-a-stick"), or hypervisors. Carries frames for multiple VLANs simultaneously, each tagged with `0x8100`.
* **Native VLAN:** The single VLAN on a trunk port transmitted **untagged**. If both sides of a trunk disagree on the native VLAN, traffic leaks across VLANs (*VLAN hopping* risk).

> **Tip:** Why do VLAN tags sometimes disappear when capturing on Linux or Windows? Many NICs enable **hardware VLAN offload (`rx-vlan-offload`)** by default, stripping the 4-byte `0x8100` tag in silicon and passing it out-of-band in kernel metadata (`tpacket_auxdata`) before `libpcap` sees the raw bytes. You can disable this during troubleshooting with `sudo ethtool -K eth0 rxvlan off txvlan off`.

---

## Double Tagging (QinQ / 802.1ad)

Service providers often need to carry a customer's already-tagged VLAN traffic across a metro Ethernet backbone without colliding with the provider's own VLAN IDs. They prepend a second 4-byte tag using **S-TAG EtherType `0x88a8`** (or nested `0x8100`):

```text
[Dst MAC 6B] [Src MAC 6B] [0x88a8] [S-TCI 2B] [0x8100] [C-TCI 2B] [0x0800] [IPv4...]
```

Notice how Trail's `vlan` dissector (`id 1001`) handles stacked `0x8100` tags naturally: when `inner_ethertype == 0x8100`, it simply chains back into `id 1001` again until it reaches the real Layer-3 EtherType!

---

## Byte-by-Byte Hex Walkthrough: Tagged Ethernet II + IPv4

Here is a real-world 802.1Q-tagged Ethernet frame carrying the start of an IPv4 packet on VLAN `100` with VoIP priority (`PCP = 5`):

```text
Offset  00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f   ASCII
0x0000  00 1b 21 bb 49 02 52 54 00 12 34 56 81 00 a0 64   ..!I.RT..4V...d
0x0010  08 00 45 00 00 3c 1c 46 40 00 40 06 b1 e6 c0 a8   ..E..<.F@.@.....
0x0020  64 0a c0 a8 64 01 ...
```

Let's trace every byte from `0x00` to `0x13`:

1. **`0x00–0x05` (`00 1b 21 bb 49 02`) — `dst_mac`:**
   Unicast destination MAC (`0x00` has Bit 0 = `0`, Bit 1 = `0`).
2. **`0x06–0x0b` (`52 54 00 12 34 56`) — `src_mac`:**
   QEMU/KVM virtual NIC (`52:54:00` is locally administered: `0x52` has Bit 1 = `1`).
3. **`0x0c–0x0d` (`81 00`) — `ethertype`:**
   `0x8100` signals an **IEEE 802.1Q VLAN Tag**. Readwire invokes Trail ID `1001` at offset `0x0e`.
4. **`0x0e–0x0f` (`a0 64`) — `tci`:**
   Let's decode `0xa064` in binary (`1010 0000 0110 0100`):
   * Top 3 bits (`101`) = **`PCP = 5`** (Voice / low-latency QoS).
   * Next 1 bit (`0`) = **`DEI = 0`** (Not drop-eligible).
   * Bottom 12 bits (`0000 0110 0100` = `0x064`) = **`VID = 100`** (VLAN 100).
5. **`0x10–0x11` (`08 00`) — `inner_ethertype`:**
   `0x0800` tells Trail to chain into **IPv4**.
6. **`0x12+` (`45 00 00 3c ...`) — IPv4 Header:**
   `0x45` = IPv4, 20-byte header (`IHL = 5`), total length `0x003c` (60 bytes).

---

## Readwire UI Workflows

1. **Verifying VLAN Tagging on a Trunk:**
   * Capture on the trunk interface (or Linux VLAN parent `eth0`, not `eth0.100`).
   * In the **Protocol Tree**, look for the sequence: **Ethernet II (`1000`) → 802.1Q Virtual LAN (`1001`) → IPv4 / ARP**.
   * Check `tci` and its decoded `vlan_id` in the tree.
2. **Filtering by VLAN ID or Priority:**
   * Isolate a single VLAN: `vlan.vlan_id == 100` (or `vlan.tci & 0x0fff == 100`).
   * Find high-priority VoIP/control frames: `vlan.pcp >= 5`.
   * Find all tagged frames regardless of VLAN: `eth.ethertype == 0x8100`.
3. **Comparing Untagged vs. Tagged Views:**
   * If you capture on `eth0.100` (a Linux VLAN sub-interface), the kernel has already stripped the `0x8100` tag, so Readwire will show `ethertype == 0x0800` directly. Capture on the physical parent (`eth0`) to see the raw `0x8100` header.

---

## Troubleshooting Ethernet II & 802.1Q VLANs

| Symptom | Root Cause | Diagnostic & Fix |
| :--- | :--- | :--- |
| **No `802.1Q` layer appears in Readwire even on a trunk port** | NIC hardware **VLAN RX offloading** stripped the tag before `libpcap` saw it. | Run `ethtool -K <iface> rxvlan off txvlan off` and re-capture on the parent interface. |
| **One-way communication or ARP fails across trunk** | **Native VLAN mismatch** (one switch sends untagged VLAN 1, the other expects untagged VLAN 10). | Inspect untagged ARP frames on the trunk and verify switch `switchport trunk native vlan` settings match on both ends. |
| **Large packets drop only on VLAN-tagged links** | Switch or NIC lacks **Baby Giant (1522-byte)** support (`1500` IP + `14` Eth + `4` VLAN + `4` FCS = `1522`). | Test with `ping -M do -s 1472` vs `1468` to see if 4 bytes of overhead causes silent drops. |
| **Unexpected `VID = 0` frames** | Device is sending **802.1p priority-tagged** frames without a VLAN ID (common on VoIP phones and fiber ONTs). | Not a bug—`VID 0` means "use the port's native VLAN, but honor `PCP` priority." |


---

## Inter-VLAN Routing & "Router-on-a-Stick"

Because each 802.1Q VLAN (`VID`) is an isolated Layer-2 broadcast domain, a host in **VLAN 10** (`192.168.10.50`) cannot talk directly to a server in **VLAN 20** (`192.168.20.10`) at Layer 2—even if both are plugged into the exact same physical switch. To cross between VLANs, traffic must pass through a **Layer-3 Router** or **Layer-3 Switch (SVI)**.

In a classic **Router-on-a-Stick** topology, a single physical cable connects the switch's trunk port to the router's `eth0` interface, which hosts sub-interfaces `eth0.10` (`192.168.10.1`) and `eth0.20` (`192.168.20.1`). When `192.168.10.50` pings `192.168.20.10`, a capture on the trunk cable reveals **two copies** of every packet in rapid succession:

1. **Ingress to Router (`VID = 10`):**
   * `src_mac`: Client MAC (`6c:4f:89:93:e7:c6`)
   * `dst_mac`: Router `eth0.10` MAC (`52:54:00:aa:bb:01`)
   * `802.1Q VID`: `10`
   * `IPv4`: `192.168.10.50 → 192.168.20.10`
2. **Egress from Router (`VID = 20`):**
   * `src_mac`: Router `eth0.20` MAC (`52:54:00:aa:bb:01`)
   * `dst_mac`: Server MAC (`00:1b:21:bb:49:02`)
   * `802.1Q VID`: `20`
   * `IPv4`: `192.168.10.50 → 192.168.20.10` (with IP `TTL` decremented by `1`!)

Watching that exact transformation in Readwire—same IP payload, swapped MACs, incremented `VID`, and decremented `TTL`—is the fastest way to verify whether a firewall or router is actually forwarding inter-VLAN traffic or silently dropping it.

---

## Linux VLAN Configuration & `ethtool` Verification

On Linux, you can create and inspect 802.1Q sub-interfaces directly with `iproute2`, then capture on either the **parent** (`eth0`, to see the `0x8100` tag) or the **child** (`eth0.100`, to see untagged inner traffic):

```bash
# Create an 802.1Q VLAN 100 interface on top of eth0
sudo ip link add link eth0 name eth0.100 type vlan id 100
sudo ip addr add 192.168.100.10/24 dev eth0.100
sudo ip link set eth0.100 up

# Inspect VLAN ID and QoS egress/ingress mapping
ip -d link show dev eth0.100

# Disable hardware VLAN tag stripping so Readwire captures raw 0x8100 headers
sudo ethtool -K eth0 rxvlan off txvlan off
```

> **Tip:** If you are using a Linux **VLAN-aware bridge** (`ip link add br0 type bridge vlan_filtering 1`), use `bridge vlan show` to verify which VLANs are allowed tagged vs. untagged (`PVID Egress Untagged`) on each physical port. A missing `bridge vlan add vid 100 dev eth0` entry is one of the most common reasons virtual machines lose connectivity on tagged trunks.

---

## Security Considerations: VLAN Hopping

Misconfigured 802.1Q trunks can expose two classic Layer-2 attacks that you can spot immediately in Readwire:

1. **Switch Spoofing (DTP):** If a switch access port is left in `dynamic auto` or `dynamic desirable` mode (Cisco DTP), an attacker can send DTP negotiation frames to turn their port into a trunk and receive traffic from *all* VLANs. **Fix:** Hardcode end-user ports to `access` mode and disable DTP (`switchport nonegotiate`).
2. **Double Tagging (`0x8100` inside `0x8100`):** If an attacker sits on the trunk's **Native VLAN** (say `VID 1`) and crafts a frame with *two* 802.1Q tags—outer `VID = 1`, inner `VID = 20`—the first switch strips the outer native tag (`VID 1`) and forwards the remaining `VID 20`-tagged frame onto the trunk toward the victim's VLAN! **Fix:** Never place user ports on the trunk's Native VLAN, and enable explicit native VLAN tagging where supported.
