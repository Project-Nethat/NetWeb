# LLDP & Wake-on-LAN (Trail IDs 1020, 1030)

Not every Layer-2 protocol is about moving user data or resolving IP addresses. Two of the most useful operational protocols on an Ethernet LAN—**LLDP** (`ethertype == 0x88cc`, Trail ID `1020`) and **Wake-on-LAN** (`ethertype == 0x0842`, Trail ID `1030`)—exist purely for physical infrastructure visibility and power control.

If you have ever plugged an Ethernet cable into a wall jack and wanted to know *which switch, which closet, and which exact port* you are connected to without touching IP routing, **LLDP** answers that in 30 seconds or less. And if you have ever clicked "Wake" in a homelab dashboard to power on a sleeping desktop across the house, **Wake-on-LAN** is the tiny 102-byte magic pattern that flips its power supply on.

---

## Everyday Intuition: Business Cards vs. Knocking on the Door

* **LLDP (Link Layer Discovery Protocol)** is like two neighbors leaning over a fence every 30 seconds and handing each other a business card: *"Hi, I'm `switch-core-01`, you're plugged into my port `GigabitEthernet1/0/24`, my management IP is `10.0.0.2`, and I can do PoE+."* Because LLDP uses a special non-routable multicast MAC (`01:80:c2:00:00:0e`), switches **never forward** it to other ports—so any LLDP frame you capture on your laptop came **directly from the exact switch port or neighbor at the other end of your cable**.
* **Wake-on-LAN (WoL)** is like a secret knock on a sleeping computer's front door. When a PC is shut down or suspended (`S3`/`S5`), the CPU and OS are completely asleep, but the Ethernet NIC stays powered on a tiny 5V standby rail, listening passively for one unmistakable pattern: six `0xff` bytes followed by its own MAC address repeated **16 times in a row**. The moment the NIC's hardware comparator sees that pattern, it pulses the motherboard's power-on pin (`PME#`).

---

## Part 1: LLDP — Link Layer Discovery Protocol (`id 1020`)

LLDP is standardized in **IEEE 802.1AB** (replacing vendor-proprietary protocols like Cisco CDP and Foundry FDP). It operates purely at Layer 2 using `ethertype == 0x88cc`.

### LLDP Destination MAC Addresses

| Destination MAC | Scope | Behavior |
| :--- | :--- | :--- |
| `01:80:c2:00:00:0e` | **Nearest Bridge** (standard) | Consumed by the immediate neighbor; never forwarded by 802.1D/802.1Q bridges. |
| `01:80:c2:00:00:03` | **Nearest Non-TPMR Bridge** | Passes through Two-Port MAC Relays (e.g., media converters) to the next switch. |
| `01:80:c2:00:00:00` | **Nearest Customer Bridge** | Used in provider networks to reach customer edge switches across QinQ. |

### TLV Frame Structure

An LLDPDU (LLDP Data Unit) is a flat sequence of **TLVs (Type-Length-Value)** packed back-to-back with no outer header. Every TLV begins with a **2-byte Big-Endian header** splitting 7 bits for `Type` and 9 bits for `Length`:

```text
 0                   1
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|   TLV Type    |         TLV Information String      |
|   (7 bits)    |           Length (9 bits)           |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                TLV Value (0–511 bytes) ...          |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

* **`Type` (`u16 >> 9`, 0–127):** Identifies what the TLV carries.
* **`Length` (`u16 & 0x01ff`, 0–511):** Exact byte length of the `Value` field that follows.

### Mandatory vs. Optional LLDP TLVs

Every valid LLDP frame **must** begin with Types `1`, `2`, and `3` in order, and **must** end with Type `0`:

| TLV Type | Name | Mandatory? | Payload Breakdown |
| :--- | :--- | :--- | :--- |
| **`1`** | **Chassis ID** | **Yes (1st)** | 1-byte `Subtype` (`4` = MAC address, `5` = Network address, `7` = Locally assigned) + Chassis ID string/bytes. |
| **`2`** | **Port ID** | **Yes (2nd)** | 1-byte `Subtype` (`3` = MAC address, `5` = Interface name e.g. `Gi1/0/24`, `7` = Local) + Port ID string/bytes. |
| **`3`** | **Time To Live (TTL)** | **Yes (3rd)** | 2-byte `u16` seconds (typically `120`). `TTL = 0` means the neighbor is shutting down/clearing its entry immediately. |
| `4` | **Port Description** | Optional | Human-readable UTF-8 port label (e.g., `"Uplink to Rack B"`). |
| `5` | **System Name** | Optional | Hostname / FQDN of the switch or router (e.g., `"sw-core-01.lan"`). |
| `6` | **System Description** | Optional | OS/firmware version string (e.g., `"Linux 6.8..."` or `"Cisco IOS..."`). |
| `7` | **System Capabilities** | Optional | 2 B Supported Capabilities + 2 B Enabled Capabilities bitmask (Bridge, Router, WLAN AP, Telephone, etc.). |
| `8` | **Management Address** | Optional | IPv4/IPv6 management IP + interface index + OID for SSH/SNMP management. |
| `127` | **Organizationally Specific** | Optional | 3-byte OUI + 1-byte Subtype + Data. Used by **IEEE 802.1** (Port VLAN ID, VLAN Name), **IEEE 802.3** (PoE power negotiation), and **LLDP-MED** (VoIP phone voice VLAN). |
| **`0`** | **End of LLDPDU** | **Yes (Last)** | Always `00 00` (`Type = 0`, `Length = 0`). Terminates parsing. |

---

## Byte-by-Byte Hex Walkthrough: LLDP Frame

Here is a real captured LLDPDU from a switch port (`Gi1/0/12`, Chassis MAC `00:11:22:33:44:55`, TTL `120`s, System Name `"sw01"`):

```text
Offset  00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f   ASCII
0x0000  01 80 c2 00 00 0e 00 11 22 33 44 55 88 cc 02 07   ........"3DU....
0x0010  04 00 11 22 33 44 55 04 09 05 47 69 31 2f 30 2f   ..."3DU...Gi1/0/
0x0020  31 32 06 02 00 78 0a 04 73 77 30 31 00 00 00 00   12...x..sw01....
```

Let's decode every TLV starting at Ethernet II (`0x00–0x0d`):

1. **`0x00–0x05` (`01 80 c2 00 00 0e`):** `dst_mac` = IEEE 802.1 Nearest Bridge Multicast.
2. **`0x06–0x0b` (`00 11 22 33 44 55`):** `src_mac` = Switch port MAC.
3. **`0x0c–0x0d` (`88 cc`):** `ethertype = 0x88cc` (LLDP → Trail ID `1020`).
4. **TLV #1 — Chassis ID (`0x0e–0x16`):**
   * `02 07` → `0x0207` (`0000 001 | 0 0000 0111`): `Type = 1` (Chassis ID), `Len = 7`.
   * `04` = Subtype `4` (MAC Address), followed by `00 11 22 33 44 55`.
5. **TLV #2 — Port ID (`0x17–0x21`):**
   * `04 09` → `0x0409` (`0000 010 | 0 0000 1001`): `Type = 2` (Port ID), `Len = 9`.
   * `05` = Subtype `5` (Interface Name), followed by `47 69 31 2f 30 2f 31 32` (`"Gi1/0/12"`).
6. **TLV #3 — TTL (`0x22–0x25`):**
   * `06 02` → `0x0602` (`0000 011 | 0 0000 0010`): `Type = 3` (TTL), `Len = 2`.
   * `00 78` = `120` seconds.
7. **TLV #4 — System Name (`0x26–0x2b`):**
   * `0a 04` → `0x0a04` (`0000 101 | 0 0000 0100`): `Type = 5` (System Name), `Len = 4`.
   * `73 77 30 31` = `"sw01"`.
8. **TLV #5 — End of LLDPDU (`0x2c–0x2d`):**
   * `00 00` → `Type = 0`, `Len = 0`.
9. **`0x2e–0x2f+` (`00 00 ...`):** Ethernet minimum-frame padding to reach 60 bytes.

---

## Part 2: Wake-on-LAN (`id 1030`)

A **Wake-on-LAN (WoL) Magic Packet** is one of the simplest protocols in networking: a **102-byte** payload designed to be recognized in hardware by a sleeping NIC's ultra-low-power state machine without any CPU, RAM, or IP stack running.

### Magic Packet Layout (`102` Bytes)

| Offset (in WoL) | Field | Size | Exact Contents |
| :--- | :--- | :--- | :--- |
| `0x00–0x05` | `sync_stream` | 6 B | Six consecutive `0xff` bytes (`ff ff ff ff ff ff`). |
| `0x06–0x65` | `target_mac_16x` | 96 B | The target NIC's 6-byte MAC address repeated **16 consecutive times** (`16 × 6 = 96` bytes). |

> **Note:** WoL can be sent two different ways:
> 1. **Raw Layer-2 Ethernet (`ethertype == 0x0842`, Trail ID `1030`):** Broadcast to `ff:ff:ff:ff:ff:ff` with `ethertype = 0x0842`. Works only on the local broadcast domain.
> 2. **UDP Broadcast (`UDP port 7` or `9`):** The exact same 102-byte Magic Packet wrapped inside an IPv4/UDP broadcast packet (`255.255.255.255` or subnet broadcast `192.168.1.255`). Useful when waking a machine across routed subnets using Directed Broadcast.

### Byte-by-Byte Hex Walkthrough: WoL Magic Packet (`0x0842`)

Waking target MAC `6c:4f:89:93:e7:c6` via raw Ethernet `0x0842`:

```text
Offset  00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f
0x0000  ff ff ff ff ff ff aa bb cc dd ee ff 08 42 ff ff   .............B..
0x0010  ff ff ff ff 6c 4f 89 93 e7 c6 6c 4f 89 93 e7 c6   ....lO....lO....
0x0020  6c 4f 89 93 e7 c6 6c 4f 89 93 e7 c6 6c 4f 89 93   lO....lO....lO..
... (repeats 6c 4f 89 93 e7 c6 until 16 total copies) ...
0x0070  e7 c6                                             ..
```

* **`0x00–0x05` (`ff ff ff ff ff ff`):** Ethernet `dst_mac` = Broadcast (since the sleeping PC's switch port may have aged out of the switch CAM table!).
* **`0x06–0x0b` (`aa bb cc dd ee ff`):** Ethernet `src_mac` = Waking controller.
* **`0x0c–0x0d` (`08 42`):** `ethertype = 0x0842` (Wake-on-LAN → Trail ID `1030`).
* **`0x0e–0x13` (`ff ff ff ff ff ff`):** 6-byte `sync_stream`.
* **`0x14–0x73` (96 bytes):** `6c 4f 89 93 e7 c6` repeated 16 times (`14 + 6 + 96 = 116` bytes total frame, no padding needed).

---

## Readwire UI Workflows

1. **Discovering Switch Port & VLAN Info via LLDP:**
   * Filter with `lldp` (or `eth.ethertype == 0x88cc`).
   * Wait up to 30 seconds on a wired port (or run `lldpcli show neighbors` if `lldpd` is active).
   * Expand **Link Layer Discovery Protocol (`lldp`, Trail ID 1020)** to read `Chassis ID`, `Port ID`, `System Name`, and `Management Address`.
2. **Verifying Wake-on-LAN Transmission:**
   * Filter with `wol` or `eth.ethertype == 0x0842 || udp.port == 9 || udp.port == 7`.
   * Expand **Wake-on-LAN (`wol`, Trail ID 1030)** to confirm the `sync_stream` (`ff:ff:ff:ff:ff:ff`) and that `target_mac` matches the sleeping machine's **burned-in** Ethernet MAC (not a Wi-Fi or randomized MAC!).

---

## Troubleshooting LLDP & Wake-on-LAN

| Symptom | Root Cause | Diagnostic & Fix |
| :--- | :--- | :--- |
| **Zero LLDP frames seen on a wired port** | LLDP is disabled on the switch port, or the switch only sends **CDP** (`01:00:0c:cc:cc:cc`). | Enable LLDP on the switch (`lldp run`), or filter for Cisco CDP (`llc` + `0x2000`). |
| **LLDP shows `Port ID` but no VLAN or PoE info** | Switch only sends mandatory TLVs (`1, 2, 3`) and omits optional `Type 127` org-specific TLVs. | Enable `lldp tlv-select` on the switch for `port-vlan`, `power-management`, and `management-address`. |
| **WoL Magic Packet appears in Readwire, but PC never wakes** | WoL disabled in **UEFI/BIOS** (`Wake on PCI-E/LAN`), **Deep Sleep / ErP** enabled, NIC driver disabled WoL (`ethtool -s eth0 wol g`), or wrong target MAC. | Enable WoL in BIOS, disable ErP Lot 6, run `sudo ethtool eth0` to confirm `Wake-on: g`, and verify the Magic Packet targets the **wired** NIC MAC. |
| **WoL works when PC is suspended (`S3`), fails after full shutdown (`S5`)** | Windows Fast Startup / Linux `ethtool` resets NIC power state on shutdown, or PSU cuts 5VSB. | Ensure `wol g` persists across shutdown via systemd-networkd (`WakeOnLan=magic`) or udev rule. |


---

## LLDP-MED & PoE Negotiation (`Type 127` Organizationally Specific TLVs)

In enterprise offices, hospitals, and campuses, LLDP does far more than report switch port names. Two **Type 127 (Organizationally Specific)** extensions turn LLDP into a plug-and-play provisioning engine:

| OUI | Subtype | Standard | What It Negotiates |
| :--- | :--- | :--- | :--- |
| `00:80:c2` | `1` | **IEEE 802.1** | **Port VLAN ID (PVID):** Tells the attached device which untagged native VLAN the switch port uses. |
| `00:80:c2` | `3` | **IEEE 802.1** | **VLAN Name:** Human-readable VLAN string (e.g., `"Corp_Voice"`). |
| `00:12:0f` | `1` | **IEEE 802.3** | **MAC/PHY Configuration/Status:** Auto-negotiation capabilities, duplex, and speed. |
| `00:12:0f` | `2` | **IEEE 802.3** | **Power via MDI (PoE / PoE+ / PoE++):** Negotiates exact wattage (e.g., 15.4 W, 30 W, 60 W) between a switch PSE and an IP camera or Wi-Fi AP! |
| `00:12:bb` | `1–4` | **TIA LLDP-MED** | **Network Policy (Voice VLAN):** Automatically tells a plugged-in VoIP desk phone *"Use tagged VLAN 50 with `PCP = 5` and DSCP `46` for voice!"* |

When a Wi-Fi Access Point boots up on a PoE+ switch and refuses to turn on its 6 GHz radio, capturing LLDP on a mirrored port immediately reveals whether the AP requested `25.5 W` via **802.3 Type 127 Subtype 2** and whether the switch granted or denied that power budget!

---

## Linux LLDP & Wake-on-LAN CLI Reference

You can test and inspect both protocols directly from a Linux terminal while watching Readwire live:

```bash
# Install and query the standard Linux LLDP daemon (lldpd)
sudo lldpcli show neighbors details

# Inspect Wake-on-LAN hardware capability and current mode on eth0
sudo ethtool eth0 | grep -i wake
#   Supports Wake-on: pumbg
#   Wake-on: g          ('g' = Magic Packet enabled, 'd' = disabled)

# Enable Magic Packet Wake-on-LAN (non-persistent across reboot unless configured in systemd/udev)
sudo ethtool -s eth0 wol g

# Send a Wake-on-LAN Magic Packet from Linux (UDP port 9)
wakeonlan 6c:4f:89:93:e7:c6
# Or using etherwake for raw Layer-2 ethertype 0x0842:
sudo etherwake -i eth0 6c:4f:89:93:e7:c6
```

### Wake-on-LAN Security & SecureOn

Because a standard WoL Magic Packet has **no authentication**, anyone on the local subnet who knows a sleeping PC's MAC address can power it on. Some enterprise NICs support **SecureOn (`wol s`)**, which appends a **4- or 6-byte password** immediately after the 96-byte MAC repetition (`102 + 6 = 108` bytes). In Readwire, you will see those extra 4 or 6 bytes trailing the 16th copy of `target_mac`.

> **Tip:** To prevent unwanted wakeups from random network traffic, make sure `ethtool eth0` shows `Wake-on: g` (Magic Packet only) rather than `Wake-on: pumbg` (`u` = unicast, `m` = multicast, `b` = broadcast—which can wake a PC whenever *any* ARP broadcast hits the wire!).


---

## LLDP Timing, Holdtime & Neighbor Aging

Unlike active probing protocols, LLDP is purely **periodic and unidirectional**: each device announces itself on a fixed timer without waiting for an acknowledgment.

| Parameter | Typical Default | What It Controls |
| :--- | :--- | :--- |
| **`tx-interval` (Message Tx Interval)** | `30` seconds | How often the switch or Linux host (`lldpd`) transmits a fresh LLDPDU out each enabled port. |
| **`tx-hold` (Hold Multiplier)** | `4` (so `TTL = 30 × 4 = 120` s) | Sent in **TLV Type 3 (`TTL`)**. Neighbors keep the LLDP entry cached for `120` seconds before expiring it if frames stop arriving. |
| **`reinit-delay`** | `2` seconds | Minimum wait before re-initializing LLDP after a port flaps or a shutdown `TTL = 0` frame is sent. |
| **Fast Start** | `3–4` frames at `1` s interval | When a link first comes up (`LINK UP`), many switches burst 3–4 LLDP frames 1 second apart so newly connected VoIP phones and APs learn their Voice VLAN and PoE budget immediately instead of waiting 30 seconds. |

### Interpreting `TTL = 0` Shutdown Frames

When a managed switch reboots gracefully or an administrator runs `no lldp transmit` on an interface, the port emits one final LLDPDU containing **TLV 1 (Chassis ID)**, **TLV 2 (Port ID)**, **TLV 3 (`TTL = 0`)**, and **TLV 0 (End)**. In Readwire, seeing `lldp.ttl == 0` is a clean signal that the neighbor intentionally tore down LLDP (or shut down the port) rather than a physical cable unplug or silent crash.

---

## Designing a Reliable Wake-on-LAN Lab Setup

If you want to verify Wake-on-LAN end-to-end with Readwire before relying on it remotely:
1. **Capture on the Sender or a Mirrored Port:** Run Readwire on the machine sending the Magic Packet (or a SPAN port connected to the sleeping PC's switch port).
2. **Confirm Link Speed at Standby:** Many NICs drop from `1000 Mbps` down to **`10 Mbps` or `100 Mbps` Half/Full Duplex** when the PC enters `S5` soft-off to save standby power. A switch port hardcoded to `1000 Mbps` (with auto-negotiation disabled) will lose link completely when the PC sleeps, making WoL impossible! Always leave auto-negotiation enabled on WoL ports.
3. **Verify Broadcast vs. Directed Unicast:** Raw `0x0842` frames sent to `ff:ff:ff:ff:ff:ff` never cross Layer-3 routers. If you must wake a PC from another subnet, configure your router/firewall for **UDP Directed Broadcast** to the target subnet's broadcast address (e.g., `192.168.10.255:9`) or run a small WoL relay agent on a Raspberry Pi inside the target LAN.
