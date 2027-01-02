# 802.11 Beacon Frame (Trail ID 5010)

Every Wi-Fi Access Point (AP) in your neighborhood is constantly shouting into the airwaves, roughly ten times per second: *"I am here! My name is `Home_WiFi`, I support these speeds, and you need WPA2 to join!"* That periodic broadcast is an **802.11 Beacon frame** (`wifi_fc == 0x80`, Trail ID `5010`).

Without Beacons, passive Wi-Fi discovery would be impossible—your phone or laptop could sit on a channel forever and never know a network existed unless it actively yelled first.

---

## Everyday Intuition: The Wi-Fi Lighthouse

Imagine a **lighthouse** on a foggy coastline:

- Every `102.4 ms`, the lighthouse sweeps its beam across the entire horizon (**Broadcast `addr1 = ff:ff:ff:ff:ff:ff`**).
- Anyone within range—whether already connected or just passing by—can read the lighthouse's **callsign (`SSID`)**, **harbor ID (`BSSID`)**, **clock (`timestamp`)**, and **entry rules (`capabilities` & `RSN`)**.
- Even if a lighthouse hides its name (**Hidden SSID**, where Tag `0` has length `0`), the beam still flashes every `102.4 ms` with its `BSSID`, supported speeds, and security rules!

---

## Complete Field Breakdown

A Beacon frame consists of three distinct sections right after the Radiotap header:
1. **24-byte 802.11 MAC Header**
2. **12-byte Fixed Parameters**
3. **Variable-length Information Elements (IEs / TLVs)**

### 1. 802.11 MAC Header (24 Bytes)

| Offset | Field | Size | Typical Value | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` | 2 B (`u16`) | `0x0080` | Frame Control: Protocol `0`, Type `0` (Management), Subtype `8` (Beacon). `wifi_fc == 0x80`. |
| `0x02` | `duration` | 2 B (`u16`) | `0` | NAV airtime reservation in microseconds (`0` for broadcast Beacons, since no ACK is expected). |
| `0x04` | `addr1` (DA) | 6 B (`mac`) | `ff:ff:ff:ff:ff:ff` | Destination Address: always Broadcast so every listening station receives it. |
| `0x0a` | `addr2` (SA) | 6 B (`mac`) | AP Radio MAC | Transmitter Address. For lab APs, use a locally administered MAC like `02:de:ad:be:ef:01`. |
| `0x10` | `addr3` | 6 B (`mac`) | AP BSSID | Network BSSID. Usually identical to `addr2`. |
| `0x16` | `seq_ctrl` | 2 B (`u16`) | `0`–`65535` | 4-bit Fragment Number (`0`) + 12-bit Sequence Number (`0`–`4095`). |

### 2. Fixed Parameters (12 Bytes)

Immediately following `seq_ctrl`, every Beacon carries 12 bytes of fixed-position fields (all little-endian):

| Offset | Field | Size | Typical Value | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `0x18` | `timestamp` | 8 B (`u64`) | Microseconds | AP's **TSF (Timing Synchronization Function)** clock. Clients sync their local timers to this so power-save wakeups align. |
| `0x20` | `beacon_interval` | 2 B (`u16`) | `100` | Time between Beacons in **Time Units (`1 TU = 1024 us`)**. `100 TU` = `102.4 ms` (~`9.77` Beacons/sec). |
| `0x22` | `capabilities` | 2 B (`u16`) | `0x0401` / `0x0411` | 16-bit capability bitmask describing the AP's core mode and security requirement. |

> **Why `100 TU` is `102.4 ms` (and not `100 ms`):**
> IEEE 802.11 defines a **Time Unit (`TU`)** as `1024 microseconds` (a power of two, `2^10 us`, convenient for hardware timers). Multiplying `100 * 1024 us` gives `102,400 us` = `102.4 ms`. Every `Target Beacon Transmission Time (TBTT)` occurs at multiples of `beacon_interval * 1024 us` on the AP's TSF clock.

#### Decoding the 16-Bit `capabilities` Bitmask

| Bit | Hex Mask | Name | Meaning |
| :--- | :--- | :--- | :--- |
| `0` | `0x0001` | **ESS** | `1` = Infrastructure AP (standard Wi-Fi router/hotspot). |
| `1` | `0x0002` | **IBSS** | `1` = Ad-hoc peer-to-peer network (mutually exclusive with ESS). |
| `4` | `0x0010` | **Privacy** | `1` = Encryption required (WEP, WPA2, or WPA3). `0` = Open network. |
| `5` | `0x0020` | **Short Preamble** | `1` = Supports 802.11b short PLCP preamble. |
| `8` | `0x0100` | **Spectrum Mgmt** | `1` = 802.11h DFS/TPC support (common on 5 GHz). |
| `9` | `0x0200` | **QoS** | `1` = 802.11e WMM Quality of Service supported. |
| `10` | `0x0400` | **Short Slot Time** | `1` = 802.11g `9 us` slot time (standard on modern 2.4 GHz APs). |
| `12` | `0x1000` | **Radio Measurement** | `1` = 802.11k neighbor reports supported. |

### 3. Variable Information Elements (TLVs)

After the 12-byte Fixed Parameters, a Beacon contains a sequence of **Information Elements (IEs)** encoded as **TLV (Tag-Length-Value)**:

```text
[ Tag (1 byte) ] [ Length (1 byte) ] [ Value (Length bytes) ]
```

The most important Beacon IEs are:

- **Tag `0` (`SSID`):**
  - `0`–`32` UTF-8/ASCII bytes for the network name.
  - Length `0` (`00 00`) or all-null bytes = **Hidden SSID**.
- **Tag `1` (`Supported Rates`):**
  - Up to `8` rates, encoded in `500 kbps` units (`value * 0.5 = Mbps`).
  - Bit `7` (`0x80`) marks a **Basic (Mandatory) Rate** that every client must support.
  - Example: `82 84 8b 96` = `1*`, `2*`, `5.5*`, `11* Mbps` (`0x82 & 0x7f = 2 → 1 Mbps`).
  - Example with OFDM: `82 84 8b 96 0c 12 18 24` (`1*, 2*, 5.5*, 11*, 6, 9, 12, 18 Mbps`).
- **Tag `3` (`DS Parameter Set`):**
  - `1` byte: the AP's current 2.4 GHz channel (`1`–`14`). Length is always `1` (`03 01 06` = Channel 6).
- **Tag `5` (`TIM` — Traffic Indication Map):**
  - Tells sleeping (Power Save) clients whether the AP has buffered unicast/multicast frames waiting for them. Contains `DTIM Count`, `DTIM Period` (e.g., every 1–3 Beacons), `Bitmap Control`, and `Partial Virtual Bitmap` (1 bit per Association ID `AID`). (Present in Beacons, **absent** in Probe Responses.)
- **Tag `7` (`Country`):**
  - Optional regulatory domain IE (`US `, `GB `, `DE `).
  - **Critical Rule:** A valid Country IE **must be at least 6 bytes** (`3`-byte country string + at least one `3`-byte `First Channel / Number of Channels / Max TX Power` triplet). A truncated 2- or 3-byte Country IE causes Linux/Android `wpa_supplicant` to silently reject the entire Beacon!
- **Tag `42` (`ERP Information`):**
  - `1` byte used in 2.4 GHz 802.11g/n networks to signal whether Non-ERP (802.11b) clients are present and whether CTS-to-self protection is required.
- **Tag `45` (`HT Capabilities`):**
  - `26` bytes advertising **802.11n (Wi-Fi 4)** support, 40 MHz channels, Short GI, and MCS rates.
- **Tag `48` (`RSN` — Robust Security Network):**
  - Advertises WPA2/WPA3 security (see the deep dive below).
- **Tag `50` (`Extended Supported Rates`):**
  - Additional speeds when more than 8 rates are supported (`30 48 60 6c` = `24, 36, 48, 54 Mbps`).
- **Tag `221` (`Vendor Specific`):**
  - Starts with a 3-byte OUI + 1-byte Vendor Type (e.g., `00:50:f2:02` = WMM/QoS, `00:50:f2:04` = WPS).

---

## Deep Dive: Anatomy of the `RSN` Information Element (`Tag 48`)

Whenever a network requires WPA2 or WPA3, `capabilities` sets the **Privacy (`0x0010`)** bit and the Beacon includes **Tag `48` (`RSN`)**. Here is how a standard **20-byte WPA2-PSK (CCMP)** RSN IE is laid out:

| Offset (in Value) | Size | Example Hex | Meaning |
| :--- | :--- | :--- | :--- |
| `0`–`1` | 2 B (`u16`) | `01 00` | **RSN Version** = `1` |
| `2`–`5` | 4 B | `00 0f ac 04` | **Group Data Cipher Suite** (`00:0f:ac:04` = CCMP-128; `:02` = TKIP) |
| `6`–`7` | 2 B (`u16`) | `01 00` | **Pairwise Cipher Suite Count** = `1` |
| `8`–`11` | 4 B | `00 0f ac 04` | **Pairwise Cipher Suite** (`00:0f:ac:04` = CCMP-128) |
| `12`–`13` | 2 B (`u16`) | `01 00` | **AKM (Auth Key Mgmt) Suite Count** = `1` |
| `14`–`17` | 4 B | `00 0f ac 02` | **AKM Suite:** `02` = **WPA2-PSK**, `01` = **802.1X Enterprise**, `08` = **WPA3-SAE** |
| `18`–`19` | 2 B (`u16`) | `00 00` | **RSN Capabilities:** Bit `6` (`0x0080`) = MFP Capable, Bit `7` (`0x0040`) = MFP Required |

---

## Byte-by-Byte Hex Walkthrough: Open vs. WPA2-PSK Beacon

Let's walk through a complete, valid **802.11 Beacon** for a lab network named `Readwire_Lab` on Channel `6`, prefixed with an 8-byte TX Radiotap header:

```text
Offset  Hex Bytes                                        Field / IE Decoding
------  -----------------------------------------------  ------------------------------------------------
--- Radiotap Header (8 bytes) ---
0x0000  00 00 08 00 00 00 00 00                          rt_version=0, rt_pad=0, rt_len=8, present=0

--- 802.11 MAC Header (24 bytes) ---
0x0008  80 00                                            fc = 0x0080 (Management, Subtype 8 = Beacon)
0x000a  00 00                                            duration = 0 us
0x000c  ff ff ff ff ff ff                                addr1 (DA) = Broadcast
0x0012  02 de ad be ef 01                                addr2 (SA) = 02:de:ad:be:ef:01
0x0018  02 de ad be ef 01                                addr3 (BSSID) = 02:de:ad:be:ef:01
0x001e  00 00                                            seq_ctrl = Frag 0, Seq 0

--- Fixed Parameters (12 bytes) ---
0x0020  00 00 00 00 00 00 00 00                          timestamp = 0 (TSF)
0x0028  64 00                                            beacon_interval = 0x0064 = 100 TU (102.4 ms)
0x002a  11 04                                            capabilities = 0x0411 (ESS + Privacy + Short Slot)

--- Information Elements (TLVs) ---
0x002c  00 0c 52 65 61 64 77 69 72 65 5f 4c 61 62        Tag 0 (SSID), Len 12: "Readwire_Lab"
0x003a  01 08 82 84 8b 96 0c 12 18 24                    Tag 1 (Rates), Len 8: 1*,2*,5.5*,11*,6,9,12,18
0x0044  03 01 06                                         Tag 3 (DS Param), Len 1: Channel 6
0x0047  32 04 30 48 60 6c                                Tag 50 (Ext Rates), Len 4: 24, 36, 48, 54 Mbps
0x004d  30 14 01 00 00 0f ac 04 01 00 00 0f ac 04        Tag 48 (RSN), Len 20: Ver 1, Group CCMP, 1x Pairwise CCMP,
        01 00 00 0f ac 02 00 00                          1x AKM WPA2-PSK (00:0f:ac:02), RSN Caps 0x0000
```

To make this an **Open** network instead, simply change `capabilities` from `11 04` (`0x0411`) to `01 04` (`0x0401`) and remove the 22-byte `Tag 48 (RSN)` block at `0x004d`.

---

## Readwire UI Workflows

1. **Capturing and Filtering Beacons:**
   - Capture on `mon0` and filter with `wifi_fc == 0x80`.
   - Click any Beacon and expand **Radiotap → 802.11 Beacon (`id 5010`)** to inspect `beacon_interval`, `capabilities`, and every parsed TLV tag (`SSID`, `Rates`, `DS Channel`, `RSN`, `HT`).
2. **Cloning or Editing a Real Beacon (`Edit & Send`):**
   - Right-click a captured Beacon → **Edit & Send** (Readwire resets Radiotap to `rt_len = 8`, `present = 0`).
   - Change `addr2` and `addr3` to a unique locally administered MAC (e.g., `02:de:ad:be:ef:01`), edit the `SSID`, and set the Inject repeater to **`interval_ms = 100`** so phones see a steady `~10 Hz` beacon stream.
3. **Pivoting from a Beacon:**
   - Use **Packet Specific Actions** to clone parameters into a Probe Response (`5021`) or test client disconnection with a Deauth frame (`5031`) in an authorized lab.

---

## Troubleshooting: Why a Synthesized Beacon Might Not Appear on Android/Linux

| Symptom | Root Cause | Fix |
| :--- | :--- | :--- |
| Network never shows up in Android Wi-Fi settings | **BSSID Collision:** `addr2`/`addr3` matches a real nearby AP, so `wpa_supplicant` overwrites your entry with the real AP's Beacon | Pick a unique locally administered MAC (`02:xx:xx:xx:xx:xx`) for both `addr2` and `addr3`. |
| Beacon appears in Readwire on another sniffer, but phones ignore it | **Truncated Country IE:** A 2-byte or 3-byte Country IE was included | Clear the Country Code field unless supplying a full 6+ byte Country IE. |
| Phone only discovers the fake SSID intermittently or never | **Slow Injection Interval:** `interval_ms = 1000` misses active/passive scan dwell windows (~`40`–`120 ms` per channel) | Set `interval_ms = 100` to match `beacon_interval = 100 TU`. |
| Phone shows a lock icon or refuses to connect to an "Open" lab AP | **Privacy / RSN Mismatch:** `capabilities` has `0x0010` (Privacy) set without an RSN IE, or vice versa | For Open networks, clear `0x0010` and omit Tag `48` (`RSN`); for WPA2, set `0x0010` and include a valid Tag `48`. |
| `wlp1s0` is UP on the same radio as `mon0` | `NetworkManager` hops `wiphy0` across channels during background scans | Bring `wlp1s0` **Down** in the **Interfaces** tab before injecting Beacons. |
| Android/iOS hides the network under "Incompatible" or drops it | Missing mandatory basic rates in Tag `1` or Tag `3` channel disagrees with actual RF channel | Include standard basic rates (`82 84 8b 96`) and match Tag `3` (`DS Channel`) to `mon0`'s tuned channel. |


---

## Deep Dive: Basic Rates, HT/VHT/HE Capabilities, and Multi-BSSID APs

### 1. Why Basic Rates (`0x80` Bit) Matter
In **Tag `1` (`Supported Rates`)** and **Tag `50` (`Extended Supported Rates`)**, every byte encodes a speed in `500 kbps` increments, and the highest bit (`0x80`) marks a **Basic (Mandatory) Rate**:
- Every client joining the BSS **must** support all Basic Rates, because the AP sends Beacons, Broadcast/Multicast frames, and Control frames at those rates.
- If you craft a 2.4 GHz Beacon with no Basic Rates set (or only `54 Mbps` marked basic), many phones and `wpa_supplicant` clients will refuse to associate or ignore the network.
- Standard 2.4 GHz Basic Rates are `82 84 8b 96` (`1*, 2*, 5.5*, 11* Mbps`) or `82 84 8b 96 0c 12 18 24` (with `6, 9, 12, 18 Mbps` optional). On 5 GHz (which has no CCK rates), standard Basic Rates are `8c 12 98 24 b0 48 60 6c` (`6*, 9, 12*, 18, 24*, 36, 48, 54 Mbps`).

### 2. Wi-Fi 4/5/6 Capability Tags (`HT`, `VHT`, `HE`)
Modern routers advertise their high-throughput features in Beacons using three nested capability blocks:
- **Tag `45` (`HT Capabilities`) & Tag `61` (`HT Operation`):** 802.11n (Wi-Fi 4) 20/40 MHz channel bonding, Short Guard Interval (`400 ns`), and MCS `0`–`31`.
- **Tag `191` (`VHT Capabilities`) & Tag `192` (`VHT Operation`):** 802.11ac (Wi-Fi 5) `80`/`160 MHz` channels, 256-QAM, and MU-MIMO on 5 GHz.
- **Tag `255` (`Extension Tag`, e.g., `Ext 35 HE Capabilities`):** 802.11ax (Wi-Fi 6) OFDMA, 1024-QAM, and BSS Coloring. (Tag `255` uses the first Value byte as an Extended Tag ID.)

### 3. Multi-BSSID Virtual APs & WMM (`Tag 221`)
A single physical router often broadcasts multiple SSIDs (`Home_WiFi`, `Home_Guest`, `Home_IoT`) on the same radio and channel. Each virtual SSID gets its own **BSSID** (typically differing in the last nibble, e.g., `:10`, `:11`, `:12`) and transmits its own separate Beacon every `102.4 ms`. Most modern Beacons also include **Tag `221` (`Vendor Specific`, OUI `00:50:f2:02`)** for **WMM (Wi-Fi Multimedia)** QoS queues.

---

## Worked Lab Exercise: Building and Verifying a Custom Lab Beacon in Readwire

1. **Prepare the Radio:** Open the **Interfaces** tab, bring `wlp1s0` **Down** (if sharing `wiphy0`), and tune `mon0` to Channel `6` (`2437 MHz`).
2. **Configure Trail `5010` in Inject:**
   - Select **802.11 Beacon (`5010`)**.
   - Set `addr1 = ff:ff:ff:ff:ff:ff`.
   - Set `addr2` and `addr3` to a unique locally administered MAC, e.g., `02:de:ad:be:ef:01`.
   - Set `ssid = Readwire_Lab`, `channel = 6`, and `beacon_interval = 100`.
   - For an Open network, set `capabilities = 0x0401` and leave Country Code blank.
3. **Start the Repeater:** Set `interval_ms = 100` in the Inject repeater and start transmitting.
4. **Verify:** Open Wi-Fi settings on a test phone or capture on a second monitor interface—`Readwire_Lab` will appear within `1`–`2` seconds with full signal strength!


---

## Quick Reference: Common Beacon Information Element Tags

| Tag ID | Hex | Name | Typical Length | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `0x00` | `SSID` | `0`–`32` B | Network name (`0` bytes = Hidden SSID) |
| `1` | `0x01` | `Supported Rates` | `1`–`8` B | Legacy/basic rates (`0x80` bit = mandatory) |
| `3` | `0x03` | `DS Parameter Set` | `1` B | Current 2.4 GHz channel (`1`–`14`) |
| `5` | `0x05` | `TIM` | `4`+ B | Traffic Indication Map for sleeping clients |
| `7` | `0x07` | `Country` | `6`+ B | Regulatory domain + channel/power triplets |
| `42` | `0x2a` | `ERP Information` | `1` B | 802.11g protection flags |
| `45` | `0x2d` | `HT Capabilities` | `26` B | 802.11n (Wi-Fi 4) capabilities |
| `48` | `0x30` | `RSN` | `20`+ B | WPA2/WPA3 cipher & AKM security suites |
| `50` | `0x32` | `Extended Supported Rates` | `1`–`8` B | Additional OFDM speeds (`24–54 Mbps`) |
| `61` | `0x3d` | `HT Operation` | `22` B | Primary/secondary 20/40 MHz channel info |
| `191` | `0xbf` | `VHT Capabilities` | `12` B | 802.11ac (Wi-Fi 5) capabilities |
| `221` | `0xdd` | `Vendor Specific` | `4`+ B | WMM/QoS (`00:50:f2:02`), WPS (`00:50:f2:04`) |

---

## Summary Checklist: Beacon Analysis & Injection

1. **Always Use a Unique `addr2`/`addr3`:** Pick a locally administered MAC (`02:xx:xx:xx:xx:xx`) that does not collide with any real nearby AP.
2. **Match `interval_ms = 100` to `beacon_interval = 100`:** Ensures phones discover your lab Beacon within their active/passive scan dwell window.
3. **Keep `Privacy` (`0x0010`) and `Tag 48` (`RSN`) Consistent:** Never advertise `Privacy = 1` without a valid RSN IE, or `RSN` with `Privacy = 0`.
