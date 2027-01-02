# 802.11 Probe Request (Trail ID 5020)

Passive listening for Beacons works fine when you have all day, but when you unlock your phone or open your laptop's Wi-Fi menu, you want a list of available networks *right now*. Instead of waiting `102.4 ms` on every single channel for a Beacon, your device goes on offense: it hops through channels and broadcasts **802.11 Probe Requests** (`wifi_fc == 0x40`, Trail ID `5020`).

A Probe Request is a client's active question: *"What Wi-Fi networks are in range?"* (a **Wildcard / Broadcast Scan**) or *"Hey `Home_WiFi`, are you here?"* (a **Directed Scan**).

---

## Everyday Intuition: Calling Out in a Dark Room

Imagine walking into a dark auditorium looking for a friend:

- **Passive Scanning (waiting for Beacons):** You stand silently by the door and wait for people to announce themselves one by one.
- **Wildcard Probe Request (`SSID = ""`):** You call out *"Is anybody here?"* Every AP on that channel replies with a **Probe Response** (`5021`).
- **Directed Probe Request (`SSID = "CoffeeShop_WiFi"`):** You call out *"Hey CoffeeShop_WiFi, are you here?"* Only `CoffeeShop_WiFi` replies—which is also how phones discover **Hidden SSIDs**!

---

## Deep Dive: Active Scanning, MAC Randomization & Privacy

### How Active Scanning Works (Channel Dwell Windows)
When a client performs an active scan across 2.4 GHz and 5 GHz:
1. It tunes its radio to a channel (e.g., Channel `1`, `2412 MHz`).
2. It waits for a brief **ProbeDelay** (or checks CCA), then transmits 1–3 **Probe Requests** (`wifi_fc == 0x40`).
3. It listens for **MinChannelTime** (typically `10–20 ms`). If the channel is idle, it moves on immediately. If it hears traffic or a Probe Response, it stays up to **MaxChannelTime** (typically `30–60 ms`) to collect all Probe Responses (`5021`) before hopping to Channel `2`.

### MAC Randomization & Preferred Network List (PNL) Leaks
Years ago, phones continuously broadcast Directed Probe Requests for every saved Wi-Fi network in their **Preferred Network List (PNL)** using their real hardware MAC address—allowing anyone with a monitor-mode card to map a person's home, workplace, and travel history.

Modern iOS, Android, and Linux (`NetworkManager` / `iwd` / `wpa_supplicant`) protect against this in two ways:
- **MAC Randomization:** `addr2` uses a fresh locally administered MAC (`02:...`, `06:...`, `da:...`) per scan or per SSID.
- **Wildcard-First Scanning:** Clients mostly send **Wildcard Probe Requests (`00 00`)**, only sending Directed Probe Requests if a saved network is explicitly marked as a **Hidden SSID**.
- **IE Fingerprinting:** Even with a randomized `addr2`, the exact combination and order of Information Elements (`Tag 1`, `Tag 50`, `Tag 45` HT, `Tag 127` Extended Caps, `Tag 221` Vendor) often reveals the device's OS/chipset family.

---

## Complete Field Breakdown

A Probe Request has **no Fixed Parameters**! Immediately after the 24-byte 802.11 MAC header, the Information Elements (TLVs) begin.

### 1. 802.11 MAC Header (24 Bytes)

| Offset | Field | Size | Wildcard Broadcast Scan | Directed Scan |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` | 2 B (`u16`) | `0x0040` (Mgmt, Subtype `4` = Probe Req) | `0x0040` (`wifi_fc == 0x40`) |
| `0x02` | `duration` | 2 B (`u16`) | `0` (Broadcast; no ACK expected) | `0` (or `~314 us` if unicast `addr1`) |
| `0x04` | `addr1` (DA) | 6 B (`mac`) | `ff:ff:ff:ff:ff:ff` | `ff:ff:ff:ff:ff:ff` (or target AP MAC) |
| `0x0a` | `addr2` (SA) | 6 B (`mac`) | Client MAC (often randomized `02:...`) | Client MAC |
| `0x10` | `addr3` (BSSID) | 6 B (`mac`) | `ff:ff:ff:ff:ff:ff` (Wildcard BSSID) | `ff:ff:ff:ff:ff:ff` (or target BSSID) |
| `0x16` | `seq_ctrl` | 2 B (`u16`) | Frag `0` + 12-bit Sequence Number | Frag `0` + 12-bit Sequence Number |

### 2. Variable Information Elements (TLVs)

- **Tag `0` (`SSID`) — MANDATORY:**
  - IEEE 802.11 requires Tag `0` to be the **very first IE** in every Probe Request.
  - For a **Wildcard Scan**, Tag `0` must still be present with Length `0` (`00 00`).
  - In Readwire, `build_packet.c` automatically emits `00 00` when `ssid` is left blank on Trail `5020` so you never accidentally send an invalid Probe Request!
  - For a **Directed Scan**, Tag `0` contains the target network's `1`–`32` byte SSID.
- **Tag `1` (`Supported Rates`):**
  - The data rates the client supports in `500 kbps` units (e.g., `02 04 0b 16` for `1, 2, 5.5, 11 Mbps`, or `82 84 8b 96` with basic-rate bits set).
- **Tag `50` (`Extended Supported Rates`):**
  - Optional higher OFDM speeds (`30 48 60 6c` = `24, 36, 48, 54 Mbps`).
- **Tag `45` (`HT Capabilities`):**
  - Optional 26-byte 802.11n (Wi-Fi 4) capabilities, telling APs whether the client supports 40 MHz channels, Short GI, and MCS rates.
- **Tag `127` (`Extended Capabilities`):**
  - Optional bitmask (e.g., BSS Transition / 802.11v, Interworking, Extended Channel Switching).
- **Tag `221` (`Vendor Specific`):**
  - Optional vendor/WPS/P2P TLVs (e.g., Wi-Fi Direct or WPS `00:50:f2:04`).

---

## Byte-by-Byte Hex Walkthrough: Wildcard vs. Directed Probe Request

### Case A: Wildcard Broadcast Probe Request (`SSID = ""`)

```text
Offset  Hex Bytes                                        Field / IE Decoding
------  -----------------------------------------------  ------------------------------------------------
--- Radiotap Header (8 bytes) ---
0x0000  00 00 08 00 00 00 00 00                          rt_version=0, rt_pad=0, rt_len=8, present=0

--- 802.11 MAC Header (24 bytes) ---
0x0008  40 00                                            fc = 0x0040 (Management, Subtype 4 = Probe Req)
0x000a  00 00                                            duration = 0 us
0x000c  ff ff ff ff ff ff                                addr1 (DA) = Broadcast
0x0012  02 11 22 33 44 55                                addr2 (SA) = Client MAC (locally administered)
0x0018  ff ff ff ff ff ff                                addr3 (BSSID) = Wildcard Broadcast
0x001e  10 00                                            seq_ctrl = Frag 0, Seq 1

--- Information Elements (TLVs) ---
0x0020  00 00                                            Tag 0 (SSID), Len 0 (Mandatory Wildcard!)
0x0022  01 04 02 04 0b 16                                Tag 1 (Rates), Len 4: 1, 2, 5.5, 11 Mbps
0x0028  32 04 30 48 60 6c                                Tag 50 (Ext Rates), Len 4: 24, 36, 48, 54 Mbps
```

### Case B: Directed Probe Request (`SSID = "Readwire_Lab"`) with HT Capabilities

Notice that the MAC header is identical (or `addr1`/`addr3` can target a specific BSSID), while **Tag `0`** carries `"Readwire_Lab"` and the client also advertises **Tag `45` (`HT Capabilities`)**:

```text
Offset  Hex Bytes                                        Field / IE Decoding
------  -----------------------------------------------  ------------------------------------------------
0x0020  00 0c 52 65 61 64 77 69 72 65 5f 4c 61 62        Tag 0 (SSID), Len 12: "Readwire_Lab"
0x002e  01 08 02 04 0b 16 0c 12 18 24                    Tag 1 (Rates), Len 8: 1,2,5.5,11,6,9,12,18 Mbps
0x0038  32 04 30 48 60 6c                                Tag 50 (Ext Rates), Len 4: 24, 36, 48, 54 Mbps
0x003e  2d 1a ef 01 13 ff ff 00 00 00 00 00 00 00        Tag 45 (HT Caps), Len 26: 802.11n HT capabilities
        00 00 00 00 00 00 00 00 00 00 00 00 00 00        (40 MHz, Short GI, MCS 0-15)
```

---

## Readwire UI Workflows

1. **Watching Nearby Devices Scan:**
   - Capture on `mon0` and filter with `wifi_fc == 0x40`.
   - Watch `addr2` (often randomized `02:...` or `da:...`) and Tag `0` (`SSID`) to see which devices are performing wildcard scans vs. probing for specific hidden networks.
2. **Active Probing from Readwire Inject (Trail `5020`):**
   - Open the **Inject** panel, choose **802.11 Probe Request (`5020`)**, set `addr2` to your lab client MAC, keep `addr1` and `addr3` as `ff:ff:ff:ff:ff:ff`, and leave `ssid` blank (for a wildcard scan) or enter a target SSID.
   - Click **Send**. The **Replies** panel below the Inject builder automatically filters and displays incoming **Probe Responses (`5021`)** addressed to your `addr2`!
3. **Replying to a Client's Probe Request:**
   - Right-click any captured Probe Request in the packet list → **Packet Specific Actions → Send Probe Response**.
   - Readwire automatically pre-fills `addr1` with the scanning client's `addr2` MAC and preserves the probed `SSID`.

---

## Troubleshooting

| Symptom | Root Cause | Fix |
| :--- | :--- | :--- |
| APs completely ignore your injected Probe Request | **Non-Broadcast BSSID (`addr3`):** `addr3` was set to your own `addr2` MAC instead of `ff:ff:ff:ff:ff:ff` | Set `addr1 = ff:ff:ff:ff:ff:ff` and `addr3 = ff:ff:ff:ff:ff:ff` for broadcast scans. |
| Probe Request is malformed / ignored by strict APs | **Missing Tag `0` (`SSID`):** Wildcard Probe Requests still require `00 00` as the first IE | Use Trail `5020` (which auto-emits `00 00` when `ssid` is blank) or verify `00 00` at offset `0x20`. |
| You send a Probe Request and see no Probe Responses in **Replies** | `mon0` is on a channel with no APs, or `addr2` in your Probe Request doesn't match what **Replies** expects | Tune `mon0` to an active channel (e.g., Ch 1, 6, or 11) and verify `addr2` is a unicast MAC (bit 0 of first byte = `0`). |
| Modern phone only shows randomized `addr2` and blank SSID | OS MAC randomization & PNL privacy protection | Expected behavior on iOS 14+, Android 10+, and modern `wpa_supplicant` / `iwd`. |
| Target AP replies on Ch 6, but **Replies** panel misses it | `wlp1s0` is still UP and hopped `wiphy0` away from Ch 6 right after TX | Bring `wlp1s0` **Down** in the **Interfaces** tab so `mon0` stays locked on Ch 6. |


---

## Deep Dive: Broadcast vs. Unicast Probe Requests & Target BSSIDs

While most Probe Requests are broadcast to `addr1 = ff:ff:ff:ff:ff:ff` and `addr3 = ff:ff:ff:ff:ff:ff`, you will occasionally see **Unicast / BSSID-Targeted Probe Requests** in Readwire:

1. **Roaming & Fast BSS Transition:** When a laptop is already connected to `Corp_WiFi` (`BSSID A`) and its signal drops below a threshold (e.g., `-72 dBm`), it may send a Probe Request with `addr1 = ff:ff:ff:ff:ff:ff` (or directly `addr1 = BSSID B`) and `Tag 0 = "Corp_WiFi"` to quickly verify candidate neighbor APs before roaming.
2. **Link Keepalive / AP Verification:** Before waking up or reassociating after sleep, some Wi-Fi drivers send a single unicast Probe Request (`addr1 = AP MAC`, `addr3 = AP BSSID`) directly to their saved AP. Because `addr1` is unicast, the AP responds with a Probe Response and the client hardware sends an `ACK`.

---

## Deep Dive: Reading Client Capabilities from a Probe Request

A Probe Request is a goldmine of information about the **client device** itself. Even when `addr2` is randomized, the Information Elements tell you exactly what radio hardware is scanning:

| IE Tag | Name | What It Reveals About the Scanning Client |
| :--- | :--- | :--- |
| `0` | `SSID` | Empty (`00 00`) for wildcard discovery, or a specific saved/hidden SSID name. |
| `1` & `50` | `Supported` / `Extended Rates` | Legacy 802.11b/g speeds (`1–11 Mbps` and `6–54 Mbps`). |
| `3` | `DS Parameter Set` | Some older clients include the channel they are currently transmitting on (`03 01 06`). |
| `45` | `HT Capabilities` | Whether the client supports 802.11n (Wi-Fi 4), `40 MHz` channels, Short GI, and how many spatial streams (1×1, 2×2, 3×3) via its Rx MCS bitmask. |
| `127` | `Extended Capabilities` | Support for 802.11k/v/r roaming features (e.g., BSS Transition Management) and Mesh/Interworking. |
| `191` | `VHT Capabilities` | Support for 802.11ac (Wi-Fi 5) `80/160 MHz` channels on 5 GHz. |
| `221` | `Vendor Specific` | Chipset OUI tags (Apple, Broadcom, Qualcomm, MediaTek, or WPS `00:50:f2:04`). |

---

## Worked Lab Exercise: Discovering Nearby APs with Readwire Inject (`5020`)

You can use Readwire as an active Wi-Fi scanner on any channel without running `NetworkManager`:

1. **Lock `mon0` to a Channel:** Bring `wlp1s0` **Down** in the **Interfaces** tab and tune `mon0` to Channel `1` (`2412 MHz`), `6` (`2437 MHz`), or `11` (`2462 MHz`).
2. **Craft a Wildcard Probe Request (`5020`):**
   - Open **Inject** and select **802.11 Probe Request (`5020`)**.
   - Set `addr1 = ff:ff:ff:ff:ff:ff` and `addr3 = ff:ff:ff:ff:ff:ff`.
   - Set `addr2` to a locally administered unicast MAC, e.g., `02:ca:fe:ba:be:01`.
   - Leave `ssid` **blank** (Trail `build_packet.c` automatically emits the mandatory `00 00` Tag `0`!).
3. **Send and Inspect **Replies**:**
   - Click **Send**.
   - Look at the **Replies** panel immediately below the Inject builder: every AP on that channel that heard your Probe Request will appear as a **Probe Response (`5021`)** addressed to `02:ca:fe:ba:be:01`, complete with its `SSID`, `BSSID`, `Channel`, and `RSN` security!
4. **Pivot to Test a Client:**
   - Conversely, if you capture a Probe Request from a test device in the main packet list, right-click it → **Packet Specific Actions → Send Probe Response** to craft a matching `5021` reply with `addr1` pre-filled.


---

## Deep Dive: Multi-Band Active Scanning (2.4 GHz vs. 5 GHz DFS)

Active scanning behaves very differently depending on which frequency band your device is scanning:

- **2.4 GHz (`Ch 1–11`) & Non-DFS 5 GHz (`Ch 36–48`, `149–165`):** Clients are free to transmit **Probe Requests (`5020`)** immediately upon tuning to the channel. This is fast—a full 2.4 GHz scan takes ~`300–500 ms` total.
- **5 GHz DFS Channels (`Ch 52–144`, Radar-Avoidance Bands):** Because weather and military radar systems share these frequencies, regulatory rules forbid a client from transmitting *anything*—even a Probe Request—on a DFS channel until it first passively listens and hears a valid **Beacon (`5010`)** from an AP on that channel! Once it hears a Beacon confirming no radar is present, it may send Directed or Wildcard Probe Requests.

This explains why you will often see **zero** Probe Requests on DFS channels unless an AP is already actively beaconing there, and why scanning 5 GHz DFS channels takes noticeably longer than scanning `Ch 1/6/11` or `Ch 36/149`.

---

## Quick Reference: Probe Request Information Element Tags

| Tag ID | Hex | Name | Required? | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `0x00` | `SSID` | **Mandatory** | Empty (`00 00`) for Wildcard scan, or `1`–`32` byte target SSID |
| `1` | `0x01` | `Supported Rates` | **Mandatory** | Client's supported legacy speeds (`500 kbps` units) |
| `50` | `0x32` | `Extended Supported Rates` | Optional | Additional OFDM speeds (`24–54 Mbps`) |
| `3` | `0x03` | `DS Parameter Set` | Optional | Current 2.4 GHz channel (sent by some drivers) |
| `45` | `0x2d` | `HT Capabilities` | Optional | 802.11n (Wi-Fi 4) 40 MHz & MCS capabilities |
| `127` | `0x7f` | `Extended Capabilities` | Optional | 802.11k/v/r roaming and mesh capability bits |
| `191` | `0xbf` | `VHT Capabilities` | Optional | 802.11ac (Wi-Fi 5) capabilities (on 5 GHz) |
| `221` | `0xdd` | `Vendor Specific` | Optional | WPS, Wi-Fi Direct (P2P), or chipset-specific TLVs |

---

## Summary Checklist: Probe Request Analysis & Injection

1. **Always Include Tag `0` (`SSID`) First:** Even for a wildcard broadcast scan, `00 00` must be the very first IE after `seq_ctrl`. Trail `5020` handles this automatically when `ssid` is blank.
2. **Use Broadcast `addr1` & `addr3` for Discovery:** Set both `addr1` and `addr3` to `ff:ff:ff:ff:ff:ff` unless probing a specific known BSSID.
3. **Use the **Replies** Panel & Paired Actions:** Watch the **Replies** panel below Inject when sending `5020`, or right-click any captured Probe Request → **Packet Specific Actions → Send Probe Response** to reply directly to that client.
