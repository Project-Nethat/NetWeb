# IEEE 802.11 (Wi-Fi) Architecture & Monitor Mode

Wired Ethernet is forgiving: two devices sit on opposite ends of a private twisted-pair cable, and full-duplex switches ensure their frames never collide. **IEEE 802.11 (Wi-Fi)** has no cables. Every Access Point (AP), laptop, phone, and smart plug shares open radio spectrum at `2.4 GHz`, `5 GHz`, or `6 GHz`. Anyone within radio range can hear every transmission—and if two devices transmit on the same channel at the same moment, their signals garble each other in mid-air.

Because of this shared, half-duplex physics, Wi-Fi needs an entire ecosystem of **Management**, **Control**, and **Data** frames just to discover networks, reserve airtime, acknowledge receipts, and keep sleeping batteries alive.

---

## Everyday Intuition: A Crowded Conference Room

Think of a Wi-Fi channel like a **crowded conference room** where everyone must take turns speaking:

- **The Moderator (Access Point / AP):** Stands at the front of the room and shouts *"I am `CoffeeShop_Guest`, I speak these speeds, and you need a WPA2 passphrase to join"* every tenth of a second (**Beacon**).
- **A Newcomer (Station / STA):** Walks in and asks *"Is `Home_WiFi` in this room?"* (**Probe Request**). If `Home_WiFi` is present, it answers directly (**Probe Response**).
- **Polite Turn-Taking (Control Frames):** Before sending a huge speech, a speaker asks *"Can I have the floor for 500 microseconds?"* (**RTS**), and the receiver replies *"Yes, everyone else stay quiet for 500 microseconds"* (**CTS**). Every single unicast frame requires an immediate *"Got it!"* (**ACK**) because the sender cannot hear if its own transmission collided.
- **Monitor Mode (`mon0`):** Normally, your phone only listens to the moderator it is paired with and ignores everyone else (**Managed Mode**). **Monitor Mode** is like sitting in the corner with a directional microphone and recording *every* whisper, announcement, and handshake in the room.

---

## Core Wi-Fi Concepts: BSS, ESS, BSSID, and SSID

| Term | Meaning | Example |
| :--- | :--- | :--- |
| **STA (Station)** | Any device with an 802.11 radio (phone, laptop, IoT sensor). | Your laptop's `wlp1s0` |
| **AP (Access Point)** | A station that acts as the central coordinator and bridges wireless traffic to a wired/upstream network. | Home router or phone hotspot |
| **BSS (Basic Service Set)** | One AP plus all the STAs currently associated with it on a single channel. | One floor's AP + connected phones |
| **ESS (Extended Service Set)** | Multiple APs wired together advertising the same network name so clients can roam. | Campus or office Wi-Fi |
| **IBSS (Independent BSS)** | Ad-hoc peer-to-peer Wi-Fi without an AP. | Direct device-to-device link |
| **BSSID** | The 6-byte MAC address of the AP's radio interface (identifies a specific BSS). | `02:de:ad:be:ef:01` |
| **SSID** | The human-readable network name (`0`–`32` bytes). Not guaranteed to be unique. | `Readwire_Lab` |

### How CSMA/CA Prevents Mid-Air Collisions

Because a Wi-Fi radio cannot transmit and listen on the same frequency simultaneously, it cannot detect collisions while sending (unlike wired CSMA/CD). Instead, 802.11 uses **CSMA/CA (Collision Avoidance)**:

1. **Listen Before Talking (CCA):** Before transmitting, the radio checks whether the channel is clear for a **DIFS** (Distributed Inter-Frame Space) period.
2. **Random Backoff:** If the channel was busy, the station picks a random number of **slot times** (`9 us` in modern OFDM/802.11g/n/ac, `20 us` in legacy 802.11b) and counts down only while the air is idle.
3. **Virtual Carrier Sense (NAV):** Every 802.11 frame carries a **Duration** value telling all other listeners how many microseconds the current exchange will take. Other stations set their **Network Allocation Vector (NAV)** timer and stay silent until it hits zero.
4. **Immediate Receipt (`SIFS` + `ACK`):** After receiving a unicast frame, the receiver waits a tiny **SIFS** (Short Inter-Frame Space, e.g., `10 us` on 2.4 GHz or `16 us` on 5 GHz) and immediately sends an **ACK (`0xd4`)**—jumping ahead of everyone else waiting for DIFS.

### Common Wi-Fi Channels, Bands & Widths

Wi-Fi radios only listen to **one channel at a time**. If your AP is on Channel `6` (`2437 MHz`) and `mon0` is tuned to Channel `1` (`2412 MHz`), you will see almost nothing from that AP (only occasional bleed-over on adjacent 2.4 GHz channels).

| Band | Channel | Center Frequency | Notes |
| :--- | :--- | :--- | :--- |
| **2.4 GHz** | `1`, `6`, `11` | `2412`, `2437`, `2462 MHz` | The three non-overlapping 20 MHz channels in North America |
| **2.4 GHz** | `1`–`14` | `2412`–`2484 MHz` | `5 MHz` spacing (`2407 + 5 * ch`, except Ch 14 = `2484`) |
| **5 GHz** | `36`, `40`, `44`, `48` | `5180`, `5200`, `5220`, `5240 MHz` | UNII-1 (indoor, non-DFS) |
| **5 GHz** | `52`–`144` | `5260`–`5720 MHz` | UNII-2 / UNII-2e (DFS radar-avoidance channels) |
| **5 GHz** | `149`, `153`, `157`, `161`, `165` | `5745`–`5825 MHz` | UNII-3 (common high-power non-DFS channels) |

> **Channel Widths (`20 / 40 / 80 / 160 MHz`):** Management frames (Beacons, Probes, Auth) and Control frames are almost always transmitted at a basic `20 MHz` width so every device can hear them. High-speed **Data** frames use `40 MHz` (802.11n), `80 MHz` (802.11ac), or `160 MHz` (802.11ax). If `mon0` is set to `20 MHz`, you will still see all Beacons and Probes on the primary channel, but you will miss wide-channel Data frames!

---

## Complete 802.11 MAC Header Anatomy

Every 802.11 frame—whether Management, Control, or Data—begins with the same **2-byte Frame Control (`fc`)** and **2-byte Duration (`duration`)** fields, followed by 1 to 4 MAC addresses depending on the frame type and direction.

### 1. Frame Control (`fc`, 2 Bytes, Little-Endian)

In `trs_lib/WiFi/Radiotap/radiotap.trs` (Trail ID `5000`), `fc` is read as a little-endian `u16`:

| Bits | Field | Size | Meaning |
| :--- | :--- | :--- | :--- |
| `0–1` | **Protocol Version** | 2 bits | Always `0` in standard 802.11. |
| `2–3` | **Type (`fc_type`)** | 2 bits | `0` = Management, `1` = Control, `2` = Data, `3` = Extension. |
| `4–7` | **Subtype (`fc_subtype`)** | 4 bits | Specific frame kind within the type (e.g., `8` = Beacon). |
| `8` | **To DS** | 1 bit | `1` if the frame is heading *into* the Distribution System (to the AP). |
| `9` | **From DS** | 1 bit | `1` if the frame is coming *from* the Distribution System (from the AP). |
| `10` | **More Fragments** | 1 bit | `1` if more fragments of this MSDU follow. |
| `11` | **Retry** | 1 bit | `1` if this is a retransmission (the sender didn't hear an ACK). |
| `12` | **Power Management** | 1 bit | `1` if the STA is entering Power Save (doze) mode. |
| `13` | **More Data** | 1 bit | `1` if the AP has buffered frames waiting for a sleeping STA. |
| `14` | **Protected Frame** | 1 bit | `1` if the payload is encrypted (WEP/TKIP/CCMP/GCMP). |
| `15` | **Order / +HTC** | 1 bit | `1` for strict ordering or presence of HT Control field. |

> **Why `wifi_fc` in Readwire is `fc & 0x00fc`:**
> Masking `fc` with `0x00fc` keeps **Type** (bits `2–3`) and **Subtype** (bits `4–7`) while zeroing out the flags in the upper byte (`To DS`, `From DS`, `Retry`, `Protected`, etc.) and Protocol Version. That is why a Beacon is always `wifi_fc == 0x80` regardless of whether `Retry` is set!

### 2. Address Fields (`addr1`–`addr3`) and `To DS` / `From DS`

Unlike Ethernet (which only has `Destination` and `Source`), Wi-Fi needs to track both the **radio hop** (`Receiver`/`Transmitter`) and the **logical endpoints** (`Original Source`/`Final Destination`/BSSID).

- **`addr1` is ALWAYS the immediate radio Receiver (RA / DA).**
- **`addr2` is ALWAYS the immediate radio Transmitter (TA / SA)** (except in short Control frames like `CTS` and `ACK`, which only have `addr1`).
- **`To DS` and `From DS`** determine what `addr1`, `addr2`, and `addr3` represent:

| To DS | From DS | Scenario | `addr1` | `addr2` | `addr3` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `0` | `0` | **Management / Control / IBSS** | Destination (DA) | Source (SA) | BSSID |
| `1` | `0` | **STA → AP** (Uplink Data) | BSSID (AP) | Source (STA) | Final Destination (DA) |
| `0` | `1` | **AP → STA** (Downlink Data) | Final Destination (STA) | BSSID (AP) | Original Source (SA) |
| `1` | `1` | **WDS / Mesh** (AP → AP) | Receiver AP (RA) | Transmitter AP (TA) | Final Destination (DA) (+ `addr4` = SA) |

### 3. Remaining MAC Header Fields

- **`duration` (2 B, `u16`):** Usually the **Network Allocation Vector (NAV)** in microseconds—telling every other station how long to stay silent so the current exchange (e.g., Data + SIFS + ACK) can finish without collision. In Beacons, `duration` is `0`.
- **`seq_ctrl` (2 B, `u16`):** Bits `0–3` = 4-bit Fragment Number (`0` unless fragmented); bits `4–15` = 12-bit Sequence Number (`0`–`4095`), incremented per frame so receivers can detect duplicates when `Retry = 1`.
- **`qos_ctrl` (2 B, `u16`):** Present only in **QoS Data** (`wifi_fc == 0x88`, `fc_subtype == 8`) frames; carries the Traffic ID (`TID` `0`–`7`) and ACK policy.
- **`FCS` (4 B):** Trailing CRC-32 checksum over the entire MAC header and body.

---

## The 802.11 Frame Categories & Readwire Trail IDs

| `fc_type` | Category | Subtype Examples (`wifi_fc = fc & 0x00fc`) | Header Size | Trail ID |
| :--- | :--- | :--- | :--- | :--- |
| `0` | **Management** | Association Req (`0x00`), Association Resp (`0x10`), Probe Req (`0x40`), Probe Resp (`0x50`), Beacon (`0x80`), Auth (`0xb0`), Deauth (`0xc0`), Action (`0xd0`) | `24` B | `5010` (Beacon), `5020` (Probe Req), `5021` (Probe Resp), `5031` (Deauth) |
| `1` | **Control** | BlockAck (`0x94`), RTS (`0xb4`), CTS (`0xc4`), ACK (`0xd4`) | `10` B (`CTS`/`ACK`) or `16` B (`RTS`) | `5040`–`5043` |
| `2` | **Data** | Data (`0x08`), Null Data (`0x48`), QoS Data (`0x88`) | `24` B (`Data`) or `26` B (`QoS Data`) | `5060`, `5070` (or `4000` if EAPOL `0x888e`) |
| `3` | **Extension** | DMG Beacon (`0x00` in 60 GHz 802.11ad) | Variable | — |

Notice in `radiotap.trs`: `if fc_type != 1` is used before reading `addr2`, `addr3`, and `seq_ctrl` because Control frames (`fc_type == 1`) like `CTS` and `ACK` are only **10 bytes** total (`fc` + `duration` + `addr1`) and do not have `addr2`, `addr3`, or `seq_ctrl`!

---

## Managed Mode (`wlp1s0`) vs. Monitor Mode (`mon0`)

Most Linux laptops expose a single physical Wi-Fi card (`wiphy0`) with a default managed interface (`wlp1s0`). You can create a monitor interface (`mon0`) on that same `wiphy0`, or plug in a dedicated USB Wi-Fi adapter that supports monitor mode and packet injection.

1. **Managed Mode (`wlp1s0`):**
   - Controlled by `NetworkManager` and `wpa_supplicant`.
   - Firmware/driver filters out all frames not addressed to your MAC, decrypts WPA2/WPA3 in hardware/kernel, and converts Data frames to Ethernet II (`EN10MB`).
   - **Cannot** inject raw 802.11 Management frames.
2. **Monitor Mode (`mon0`):**
   - Tuned to one fixed channel (e.g., `2412 MHz` = Ch 1).
   - Passes **every** received 802.11 frame to Readwire prepended with a **Radiotap** header (`IEEE802_11_RADIO`).
   - Allows raw 802.11 **packet injection** (Beacons, Probe Requests, Probe Responses, Deauths) when the driver supports it.

> **Tip:** If `wlp1s0` and `mon0` share the same physical radio (`wiphy0`), leaving `wlp1s0` **UP** allows `NetworkManager` to run periodic background scans that hop `wiphy0` across every channel (`1`–`14`, `36`–`165`). This breaks both capture stability and Beacon injection! Always bring `wlp1s0` **Down** in Readwire's **Interfaces** tab while using `mon0`.

---

## Byte-by-Byte Hex Walkthroughs

### Walkthrough A: 24-Byte 802.11 Management Header (Beacon `0x0080`)

```text
Offset  Hex Bytes            Field       Value / Decoding
------  -------------------  ----------  ----------------------------------------------------
0x0000  80 00                fc          Little-endian u16 = 0x0080
                                         - Protocol Version (bits 0-1) = 0
                                         - fc_type (bits 2-3)          = 0 (Management)
                                         - fc_subtype (bits 4-7)       = 8 (Beacon)
                                         - wifi_fc (fc & 0x00fc)       = 0x80
                                         - Upper byte (0x00)           = ToDS=0, FromDS=0, Retry=0
0x0002  00 00                duration    0x0000 = 0 us (Beacons do not reserve NAV)
0x0004  ff ff ff ff ff ff    addr1 (DA)  Broadcast to all listening stations
0x000a  02 de ad be ef 01    addr2 (SA)  Transmitter MAC (Locally administered AP MAC)
0x0010  02 de ad be ef 01    addr3       BSSID (Matches AP MAC)
0x0016  50 01                seq_ctrl    Little-endian u16 = 0x0150
                                         - Fragment (bits 0-3)  = 0
                                         - Sequence (bits 4-15) = 0x015 = 21
```

### Walkthrough B: 10-Byte 802.11 Control Frame (`ACK`, `0x00d4`)

```text
Offset  Hex Bytes            Field       Value / Decoding
------  -------------------  ----------  ----------------------------------------------------
0x0000  d4 00                fc          Little-endian u16 = 0x00d4
                                         - fc_type (bits 2-3)    = 1 (Control)
                                         - fc_subtype (bits 4-7) = 13 (0xd = ACK)
                                         - wifi_fc (fc & 0x00fc) = 0xd4
0x0002  00 00                duration    0x0000 = 0 us (End of exchange)
0x0004  02 11 22 33 44 55    addr1 (RA)  Receiver Address (copied from previous frame's addr2)
```

Notice the **little-endian byte order** on `fc` (`80 00` → `0x0080`, `d4 00` → `0x00d4`) and `seq_ctrl` (`50 01` → `0x0150`). In 802.11, all multi-byte MAC header fields (`fc`, `duration`, `seq_ctrl`, `qos_ctrl`) and Fixed Parameters (`timestamp`, `beacon_interval`, `capabilities`) are **little-endian**, whereas SNAP `EtherType` (`88 8e`) is **big-endian**.

---

## Readwire UI Workflows

1. **Setting Up Monitor Mode:**
   - Open the **Interfaces** tab.
   - Bring your managed interface (`wlp1s0`) **Down** if it shares the `wiphy` radio with `mon0`.
   - Select `mon0` (`IEEE802_11_RADIO`), set your desired Wi-Fi channel and width, and click **Start Capture**.
2. **Isolating Frame Categories with Filters:**
   - `fc_type == 0` — Show all Management frames (Beacons, Probes, Auth, Deauth).
   - `fc_type == 1` — Show Control frames (`RTS`, `CTS`, `ACK`).
   - `wifi_fc == 0x80` — Show only Beacons.
   - `wifi_fc == 0x40 || wifi_fc == 0x50` — Show Probe Requests and Probe Responses together.
   - `ethertype == 0x888e` — Show WPA2/WPA3 4-way handshake EAPOL frames.
3. **Inspecting Address Roles:**
   - Select any packet and expand **Radiotap → IEEE 802.11** in the Protocol Tree to inspect `fc`, `fc_type`, `fc_subtype`, `wifi_fc`, `duration`, `addr1`, `addr2`, `addr3`, and `seq_ctrl`.

---

## Troubleshooting

| Problem | Root Cause | Solution |
| :--- | :--- | :--- |
| Capture misses packets or stops after 10 seconds | `wlp1s0` is still **UP** and `NetworkManager` is scanning channels | Bring `wlp1s0` **Down** in the **Interfaces** tab. |
| Only seeing 20 MHz control/management frames, no high-speed Data | High-throughput Data frames use 40/80 MHz VHT/HE modulations your adapter or channel width doesn't match | Set `mon0` channel width (`HT40+`, `80 MHz`) to match the target AP, or ensure your adapter supports 802.11ac/ax monitor mode. |
| Injection fails with `EPERM` or `ENOTSUP` | Capturing on `wlp1s0` (managed) or adapter/driver lacks monitor TX support | Ensure you are injecting on `mon0`, `wlp1s0` is Down, and the USB/PCIe driver supports `mac80211` packet injection. |
| `addr1` and `addr2` look swapped in Data frames | Confusing uplink (`To DS=1`) vs downlink (`From DS=1`) | Remember: `addr1` is *always* the immediate radio receiver, and `addr2` is *always* the immediate radio transmitter. |
| 4-way handshake shows only 2 of 4 EAPOL messages | Client/AP Data frames use higher MCS/spatial streams than your sniffer antenna can decode | Move closer to the client and AP, or match the channel width (`HT40`/`80 MHz`). |


---

## Deep Dive: Power Save Mode (`Null Data`, `TIM`, and `PS-Poll`)

Mobile phones and IoT sensors cannot keep their Wi-Fi receivers powered on 100% of the time—doing so would drain a battery in hours. Instead, 802.11 builds a coordinated **Power Save (PS)** protocol right into the MAC header:

1. **Going to Sleep (`Power Management = 1`):**
   - When a phone's screen turns off or its traffic goes idle, it sends a **Null Data (`wifi_fc == 0x48`)** or **QoS Null (`wifi_fc == 0xc8`)** frame to the AP with **bit `12` (`Power Management`)** of `fc` set to `1`.
   - The AP acknowledges with an **ACK (`0xd4`)** and begins **buffering** any incoming packets for that phone in memory instead of transmitting them into empty air.
2. **Checking the `TIM` in Beacons (`Tag 5`):**
   - Every `102.4 ms` (or every `DTIM` interval), the phone briefly wakes its receiver for a few milliseconds to listen to the AP's **Beacon (`0x80`)**.
   - Inside the Beacon, **Tag `5` (`TIM`)** contains a bitmap indexed by each client's **Association ID (`AID`)**. If the phone's bit is `0`, it immediately goes back to sleep.
3. **Waking Up to Collect Buffered Frames:**
   - If its bit is `1`, the phone sends either a **PS-Poll (`0xa4`)** Control frame or a **Null Data (`0x48`)** frame with `Power Management = 0` (*"I'm awake now!"*).
   - The AP then delivers the buffered Data frames with **bit `13` (`More Data`)** set to `1` until the queue is empty.

---

## Deep Dive: The 802.11 Connection State Machine

Before a laptop can send a single IP packet over Wi-Fi, it must climb a three-state ladder defined by IEEE 802.11:

```text
[ State 1: Unauthenticated, Unassociated ]
   |-- Discovery: Beacon (0x80) / Probe Req (0x40) / Probe Resp (0x50)
   |-- Open System Authentication: Auth Req (0xb0) -> Auth Resp (0xb0)
   v
[ State 2: Authenticated, Unassociated ]
   |-- Association: Assoc Req (0x00) -> Assoc Resp (0x10, assigns AID)
   v
[ State 3: Authenticated, Associated ]
   |-- (If Open Wi-Fi): Data / QoS Data IP traffic flows immediately!
   |-- (If WPA2/WPA3): 4-Way EAPOL Handshake (0x888e, Trail ID 4000)
   v
[ Encrypted Data Flow: QoS Data (0x88, Protected Frame bit 14 = 1) ]
```

- **Deauthentication (`0xc0`, Trail `5031`)** immediately drops a station from State 3 (or State 2) all the way back to **State 1**, forcing it to re-authenticate, re-associate, and run a fresh 4-Way Handshake.
- **Disassociation (`0xa0`)** drops a station from State 3 back to **State 2**.

---

## Worked Lab Exercise: Capturing a Clean Connection Sequence on `mon0`

To watch the entire Wi-Fi join sequence in Readwire:
1. Open the **Interfaces** tab, bring `wlp1s0` **Down**, select `mon0`, and tune it to your test AP's channel (e.g., Channel `6`).
2. Start a capture and apply the display filter:
   `fc_type == 0 || ethertype == 0x888e`
3. Toggle Wi-Fi off and back on on a test phone or secondary device.
4. Watch the sequence unfold in real time:
   - **Probe Request (`0x40`)** → **Probe Response (`0x50`)**
   - **Authentication (`0xb0`)** (2 frames, or 4 frames for WPA3-SAE)
   - **Association Request (`0x00`)** → **Association Response (`0x10`)**
   - **4 × EAPOL-Key (`0x888e`)** frames (Messages 1–4 of the WPA2/WPA3 4-Way Handshake).


---

## Glossary of 802.11 Terms

- **NAV (Network Allocation Vector):** A virtual countdown timer (in microseconds) set by the 2-byte `duration` field in 802.11 headers so neighboring stations stay silent until an exchange completes.
- **SIFS / DIFS:** Short Inter-Frame Space (`10–16 us`, used before `ACK`/`CTS`) and Distributed Inter-Frame Space (used before starting new contention).
- **wiphy:** The Linux `cfg80211` representation of a physical Wi-Fi radio chip, which may host both a managed interface (`wlp1s0`) and a monitor interface (`mon0`).

---

## Summary Checklist: Monitor Mode Best Practices

1. **Prevent Channel Hopping:** Always bring `wlp1s0` **Down** in Readwire's **Interfaces** tab when `wlp1s0` and `mon0` share the same `wiphy` radio.
2. **Match Channel & Width:** Tune `mon0` to the exact channel (`1`, `6`, `11`, `36`, `149`, etc.) and channel width (`20`, `40`, `80 MHz`) of your target AP so you don't miss high-throughput Data frames.
3. **Use `wifi_fc` for Clean Filtering:** Filter by `wifi_fc == 0x80` (Beacons), `0x40` (Probe Req), `0x50` (Probe Resp), `0xc0` (Deauth), or `fc_type == 0` (all Management) without worrying about `Retry` or `ToDS`/`FromDS` flag bits.
