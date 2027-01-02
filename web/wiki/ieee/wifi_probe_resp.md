# 802.11 Probe Response (Trail ID 5021)

When a phone or laptop sends a **Probe Request (`5020`)** asking *"Is anyone there?"* or *"Hey `Home_WiFi`, are you here?"*, every matching Access Point on that channel answers immediately with an **802.11 Probe Response** (`wifi_fc == 0x50`, Trail ID `5021`).

Structurally, a Probe Response is almost a twin of a **Beacon (`5010`)**: it carries the same 12-byte Fixed Parameters and the same Information Elements (`SSID`, `Supported Rates`, `DS Channel`, `RSN`, `HT Capabilities`). The big difference is **who receives it and when it is sent**: Beacons are periodic broadcasts to everyone, while Probe Responses are **immediate unicast replies** addressed directly to the scanning client (`addr1 = client MAC`).

---

## Everyday Intuition: The Receptionist Answering Your Question

Think back to the lighthouse vs. receptionist analogy:

- A **Beacon (`5010`)** is a lighthouse sweeping the horizon every `102.4 ms` whether anyone is looking or not.
- A **Probe Response (`5021`)** is a receptionist looking straight at *you* after you asked a question and saying: *"Yes, I am `Readwire_Lab`, here is my desk number, my supported speeds, and my WPA2 badge requirement."*

Because a Probe Response is **unicast** (`addr1` = your MAC), your Wi-Fi card is required to send back an **802.11 ACK (`0xd4`)**—if the AP doesn't hear an ACK, it will retransmit the Probe Response with the `Retry` bit set (`fc = 0x0850`).

---

## Deep Dive: The Active Scan Handshake & Hidden SSIDs

### 1. The Complete Active Scan Timing Sequence

```text
Client (STA 02:11:22:33:44:55)                    Access Point (AP 02:de:ad:be:ef:01)
------------------------------                    ----------------------------------
  |                                                 |
  |--- Probe Request (0x0040, addr1=ff:ff:ff..) --->|  (Broadcast; no ACK expected)
  |                                                 |
  |                   (AP prepares reply, waits DIFS + backoff)
  |                                                 |
  |<-- Probe Response (0x0050, duration=314 us) ----|  (Unicast addr1 = 02:11:22:33:44:55)
  |                                                 |
  |--- (waits SIFS = 10/16 us) -------------------->|
  |--- 802.11 ACK (0x00d4, addr1=02:de:ad:be..) --->|  (Hardware receipt; duration=0)
```

Why is `duration = 314 us` (or a similar non-zero value) in a Probe Response? Because the AP is telling every other station in the room: *"Hold your transmissions for 314 microseconds so the client has time to wait `SIFS` and send its `ACK` without anyone colliding with it."*

### 2. How Probe Responses Reveal Hidden SSIDs

A common myth is that hiding an SSID makes a Wi-Fi network invisible. In reality:
- A "hidden" AP simply sets `Tag 0 (SSID)` to empty (`00 00`) or all-null bytes inside its **Beacons (`5010`)**.
- Whenever a legitimate client wants to join that hidden network, it sends a **Directed Probe Request (`5020`)** containing the real SSID in `Tag 0`.
- The AP immediately replies with a **Probe Response (`5021`)** containing the **real, unhidden SSID** in plaintext—which `mon0` captures right out of the air!

---

## Probe Response vs. Beacon: Key Differences

| Feature | Beacon (`5010`) | Probe Response (`5021`) |
| :--- | :--- | :--- |
| **Frame Control (`wifi_fc`)** | `0x80` (`fc = 0x0080`) | `0x50` (`fc = 0x0050`) |
| **Trigger** | Periodic timer (every `beacon_interval` TU) | Immediate reply to a client's Probe Request (`5020`) |
| **Destination (`addr1`)** | `ff:ff:ff:ff:ff:ff` (Broadcast) | Scanning Client's MAC (`addr2` from Probe Req) |
| **`duration` (NAV)** | `0` (No ACK expected) | Non-zero (e.g., `314 us` to cover SIFS + ACK) |
| **Hidden SSID** | Tag `0` is empty (`00 00`) | Reveals the real `SSID` if the client probed for it! |
| **Tag `5` (`TIM`)** | Present (for sleeping clients) | **Omitted** (not needed in unicast probe replies) |
| **802.11 ACK Required?** | No | Yes (client must ACK; AP retries if missed) |

---

## Complete Field Breakdown

### 1. 802.11 MAC Header (24 Bytes)

| Offset | Field | Size | Typical Value | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` | 2 B (`u16`) | `0x0050` | Frame Control: Management (`0`), Subtype `5` (Probe Response). `wifi_fc == 0x50`. |
| `0x02` | `duration` | 2 B (`u16`) | `314` | NAV airtime reservation in microseconds (reserves air for SIFS + client `ACK`). |
| `0x04` | `addr1` (DA) | 6 B (`mac`) | Scanning Client MAC | Must match `addr2` from the client's Probe Request. |
| `0x0a` | `addr2` (SA) | 6 B (`mac`) | AP Radio MAC | AP's transmitter MAC. |
| `0x10` | `addr3` | 6 B (`mac`) | AP BSSID | AP's BSSID (usually identical to `addr2`). |
| `0x16` | `seq_ctrl` | 2 B (`u16`) | `0`–`65535` | 4-bit Fragment Number (`0`) + 12-bit Sequence Number. |

### 2. Fixed Parameters (12 Bytes)

| Offset | Field | Size | Typical Value | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `0x18` | `timestamp` | 8 B (`u64`) | AP TSF clock | AP's microsecond hardware timer at transmission time. |
| `0x20` | `beacon_interval` | 2 B (`u16`) | `100` | AP's Beacon interval in TU (`100 * 1024 us = 102.4 ms`). |
| `0x22` | `capabilities` | 2 B (`u16`) | `0x0401` / `0x0411` | Bitmask: `0x0001` **ESS**, `0x0010` **Privacy** (WPA2/WPA3), `0x0400` **Short Slot Time**. |

### 3. Variable Information Elements (TLVs)

- **Tag `0` (`SSID`):** Must match the SSID the client probed for (or the AP's SSID when answering a wildcard `00 00` Probe Request).
- **Tag `1` (`Supported Rates`):** Basic and supported rates in `500 kbps` units (`0x80` = mandatory basic rate).
- **Tag `3` (`DS Parameter Set`):** `1`-byte current 2.4 GHz channel (`1`–`14`).
- **Tag `42` (`ERP Information`):** `1`-byte 802.11g protection flags (on 2.4 GHz).
- **Tag `45` (`HT Capabilities`):** `26`-byte 802.11n (Wi-Fi 4) capabilities.
- **Tag `48` (`RSN`):** Robust Security Network IE advertising WPA2-PSK, 802.1X Enterprise, or WPA3-SAE ciphers and AKMs.
- **Tag `50` (`Extended Supported Rates`):** Higher OFDM rates (`24, 36, 48, 54 Mbps`).

---

## Byte-by-Byte Hex Walkthrough: Unicast WPA2-PSK Probe Response

Here is a complete Probe Response sent by AP `02:de:ad:be:ef:01` (`Readwire_Lab`, Channel `6`, WPA2-PSK) to scanning client `02:11:22:33:44:55`:

```text
Offset  Hex Bytes                                        Field / IE Decoding
------  -----------------------------------------------  ------------------------------------------------
--- Radiotap Header (8 bytes) ---
0x0000  00 00 08 00 00 00 00 00                          rt_version=0, rt_pad=0, rt_len=8, present=0

--- 802.11 MAC Header (24 bytes) ---
0x0008  50 00                                            fc = 0x0050 (Management, Subtype 5 = Probe Resp)
0x000a  3a 01                                            duration = 0x013a = 314 us (reserves air for ACK)
0x000c  02 11 22 33 44 55                                addr1 (DA) = Client MAC (from Probe Req addr2)
0x0012  02 de ad be ef 01                                addr2 (SA) = AP Radio MAC
0x0018  02 de ad be ef 01                                addr3 (BSSID) = AP BSSID
0x001e  20 00                                            seq_ctrl = Frag 0, Seq 2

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

---

## Paired Actions & Readwire UI Workflows

1. **Pivoting from a Captured Probe Response:**
   - Right-click any Probe Response (`wifi_fc == 0x50`) in Readwire to access **Packet Specific Actions**:
     - **Clone as Beacon (`5010`):** Copies the AP's `addr2`/`addr3`, `SSID`, `capabilities`, and IEs into a Beacon builder (`fc = 0x0080`, `addr1 = ff:ff:ff:ff:ff:ff`).
     - **Send Probe Request (`5020`):** Crafts a Probe Request targeting this AP's `SSID` or `BSSID`.
     - **Send Deauth Frame (`5031`):** Pre-fills a Deauthentication frame for authorized lab testing.
2. **Watching Live Probe Replies in Inject:**
   - When you send a **Probe Request (`5020`)** from the Inject builder, Readwire's **Replies** panel right below the builder automatically filters for incoming **Probe Responses (`5021`)** whose `addr1` matches your Probe Request's `addr2`.
3. **Comparing Beacon vs. Probe Response Side-by-Side (Rogue AP Detection):**
   - Filter with `(wifi_fc == 0x80 || wifi_fc == 0x50) && addr3 == 02:de:ad:be:ef:01` to watch how an AP's periodic Beacons compare to its unicast Probe Responses (spotting hidden SSIDs or mismatched `timestamp` / `RSN` / `capabilities` from a spoofed responder).

---

## Troubleshooting

| Symptom | Root Cause | Fix |
| :--- | :--- | :--- |
| Client ignores your synthesized Probe Response | **`addr1` Mismatch:** `addr1` does not match the client's `addr2` MAC from its Probe Request (or the client already hopped to the next channel) | Use **Send Probe Response** directly from the captured Probe Request so `addr1` is copied verbatim. |
| Same Probe Response appears 5–10 times with `fc = 0x0850` (`Retry = 1`) | The client (or injected `addr2`) never sent an **802.11 ACK (`0xd4`)**, so the AP keeps retrying | Normal when spoofing an `addr2` that isn't an active radio; real radios ACK in hardware. |
| Client rejects Probe Response for a directed scan | **SSID Mismatch:** Client probed for `"CorpNet"`, but Probe Response returned a different SSID | Ensure Tag `0` (`SSID`) matches the client's requested SSID. |
| Client shows wrong security or refuses to associate | `capabilities` `Privacy` bit (`0x0010`) and Tag `48` (`RSN`) disagree | Keep `0x0010` + Tag `48` consistent between your Beacon (`5010`) and Probe Response (`5021`). |
| Probe Response is missing from **Replies** after sending Probe Request | `mon0` channel changed, or `addr2` in Probe Request was multicast (`01:...` or `ff:...`) | Keep `wlp1s0` Down and use a unicast `addr2` (`02:...`) in your Probe Request. |


---

## Deep Dive: How APs Decide Whether to Answer a Probe Request

Not every Probe Request triggers a Probe Response from every AP. Under IEEE 802.11 rules, an AP on Channel `X` checks four conditions before transmitting a `5021` reply:

1. **Channel Match:** The AP only hears Probe Requests transmitted on its own operating channel (though on 2.4 GHz, adjacent-channel bleed-over like Ch 5 → Ch 6 can occasionally trigger replies if the client didn't include `Tag 3` DS Channel).
2. **BSSID Filter (`addr3`):** `addr3` in the Probe Request must be either the Wildcard BSSID (`ff:ff:ff:ff:ff:ff`) or the AP's own BSSID.
3. **SSID Filter (`Tag 0`):**
   - If the AP's SSID is **visible** (normal mode), it answers both **Wildcard (`00 00`)** Probe Requests and **Directed** Probe Requests matching its exact SSID.
   - If the AP's SSID is **hidden** (`ignore_broadcast_ssid` enabled), it **silently ignores** Wildcard (`00 00`) Probe Requests and **only** answers Directed Probe Requests whose `Tag 0` matches its real SSID!
4. **Rate & Timing:** The AP sends the Probe Response at a basic rate (or the lowest supported rate) using standard CSMA/CA contention, setting `duration` to cover `SIFS + ACK`.

---

## Deep Dive: Spotting Rogue APs & Evil Twins via Probe Responses

In wireless security auditing, comparing an AP's **Beacons (`5010`)** against its **Probe Responses (`5021`)** is one of the fastest ways to detect a spoofed or "Evil Twin" AP:

| Indicator | Legitimate AP Behavior | Suspicious / Spoofed Behavior |
| :--- | :--- | :--- |
| **`timestamp` (TSF)** | Smoothly increasing microsecond counter shared between Beacon and Probe Response | Sudden jump back to `0` or a completely different TSF offset between `0x80` and `0x50` |
| **`seq_ctrl`** | Monotonically incrementing 12-bit sequence counter per transmitted Management frame | Sequence numbers reset to `0` or follow two independent interleaved counters |
| **`capabilities` / `RSN`** | Consistent `Privacy` bit (`0x0010`) and identical `RSN` AKM/cipher suites | Beacon advertises WPA2-PSK (`0x0411` + `Tag 48`), while a spoofed Probe Response advertises Open (`0x0401`, no `Tag 48`) |
| **Vendor / HT / VHT IEs** | Identical chipset IE ordering and capabilities | Missing `VHT`/`HE` tags or different Vendor Specific OUIs (`Tag 221`) |

---

## Worked Lab Exercise: Responding to a Client Probe in a Controlled Lab

To observe the full Probe Request → Probe Response → ACK cycle in Readwire:

1. **Capture on `mon0`:** Tune `mon0` to your lab channel (with `wlp1s0` Down) and filter with:
   `wifi_fc == 0x40 || wifi_fc == 0x50 || wifi_fc == 0xd4`
2. **Capture a Probe Request (`5020`):** Trigger a Wi-Fi scan on a test device in your lab.
3. **Send a Matching Probe Response (`5021`):**
   - Right-click the captured Probe Request → **Packet Specific Actions → Send Probe Response**.
   - Verify `addr1` is automatically set to the test device's `addr2` MAC, `addr2` and `addr3` are your lab AP MAC (`02:de:ad:be:ef:01`), and `Tag 0 (SSID)` matches the probed SSID (or your lab SSID if the probe was a wildcard `00 00`).
   - Click **Send**.
4. **Verify:** Look at the **Replies** / capture view—if the test device is still dwelling on that channel, its radio hardware will respond with an **802.11 ACK (`0xd4`)** addressed to `02:de:ad:be:ef:01` within `SIFS`!


---

## Deep Dive: Probe Response Rate Selection & Airtime Impact

Because every Probe Request (`5020`) on a busy channel can trigger **10 to 30 separate APs** to reply with unicast **Probe Responses (`5021`)**, Probe Response traffic is one of the biggest sources of Wi-Fi management overhead in dense environments (apartments, airports, conferences):

- **Slow Basic Rates Consume Airtime:** On 2.4 GHz, many APs transmit Probe Responses at `1 Mbps` or `2 Mbps` (the lowest basic rate) so distant clients can hear them. A `300`-byte Probe Response sent at `1 Mbps` takes over `2,400 microseconds` of airtime—plus retries if the scanning client already hopped away!
- **Modern Optimization (`6 Mbps` Minimum Basic Rate):** Enterprise and modern dual-band APs often disable `1/2/5.5 Mbps` CCK rates and set `6 Mbps` or `12 Mbps` as the lowest basic rate, cutting Probe Response airtime by **6× to 12×** and keeping channels responsive.
- **In Readwire:** You can spot slow Probe Response storms by filtering `wifi_fc == 0x50` and inspecting Radiotap's `Rate` field (`0x02` = `1 Mbps` vs `0x0c` = `6 Mbps`) alongside `fc` `Retry` flags (`fc & 0x0800`).

---

## Quick Reference: Probe Response Information Element Tags

| Tag ID | Hex | Name | Present in Probe Resp? | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `0x00` | `SSID` | Yes (Mandatory) | Reveals real SSID even if Beacon `Tag 0` is hidden |
| `1` | `0x01` | `Supported Rates` | Yes (Mandatory) | AP's basic (`0x80`) and supported rates |
| `3` | `0x03` | `DS Parameter Set` | Yes (2.4 GHz) | Current channel number (`1`–`14`) |
| `5` | `0x05` | `TIM` | **No** | Only in Beacons (`5010`), omitted in Probe Responses |
| `42` | `0x2a` | `ERP Information` | Yes (2.4 GHz) | 802.11g protection flags |
| `45` | `0x2d` | `HT Capabilities` | Yes (802.11n+) | AP's 802.11n capabilities |
| `48` | `0x30` | `RSN` | Yes (WPA2/WPA3) | Security ciphers and AKM suites |
| `50` | `0x32` | `Extended Supported Rates` | Yes (if >8 rates) | Higher OFDM speeds (`24–54 Mbps`) |

---

## Summary Checklist: Probe Response Analysis & Injection

1. **Match `addr1` to the Scanning Client:** Copy `addr2` from the client's Probe Request into `addr1` of the Probe Response (or use **Packet Specific Actions → Send Probe Response**).
2. **Expect an `ACK` (`0xd4`) Within `SIFS`:** Unicast Probe Responses require an 802.11 ACK; repeated `fc = 0x0850` frames mean the client didn't ACK (or already hopped channels).
3. **Compare `5010` vs. `5021` for Verification:** Check `timestamp`, `capabilities`, and `RSN` consistency between Beacons and Probe Responses to spot hidden SSIDs or spoofed APs.
