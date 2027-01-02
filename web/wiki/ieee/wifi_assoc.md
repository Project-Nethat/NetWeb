# 802.11 Association Request & Response (Trail IDs 5033, 5034)

Immediately after 802.11 Authentication (`5030`) succeeds, the client is in **State 2** (Authenticated, Unassociated). It still cannot send or receive normal IP traffic—it doesn't even have a slot in the AP's client table yet. To finish joining the network, the client sends an **Association Request (`wifi_fc == 0x00`, Trail ID `5033`)**, and the Access Point replies with an **Association Response (`wifi_fc == 0x10`, Trail ID `5034`)**.

This two-frame exchange is where the client and AP lock in their technical contract: what Wi-Fi generation and speeds they will use, whether WPA2/WPA3 encryption and Protected Management Frames (PMF) are enabled, how long the client is allowed to sleep between Beacons, and—most importantly—what **Association ID (AID)** the AP assigns to the client.

> [!NOTE]
> Once the AP sends an Association Response with `status_code = 0`, the station enters **State 3** (Authenticated, Associated). On an Open network, IP traffic can flow immediately. On a WPA2/WPA3 network, the AP holds the client's data port closed until the **4-Way Handshake (EAPOL)** completes.

---

## Everyday Intuition: Getting Your Room Assignment

Returning to our hotel analogy:

- **802.11 Authentication (`5030`)** was checking in at the front desk and proving your identity method.
- **Association Request (`5033`)** is you telling the clerk: *"I'd like a room on the `"HomeWiFi"` floor. Here are the speeds my device supports, here is the encryption standard I'm using (WPA2-CCMP), and by the way, I plan to nap for up to 10 Beacon intervals at a time—please hold my mail while I sleep."*
- **Association Response (`5034`)** is the clerk handing you a room key: *"Welcome! Your request is approved (`status_code = 0`), here are the final negotiated capabilities, and your room number is **AID `1`** (`0xc001`)."*

From that moment on, whenever the AP broadcasts a Beacon (`5010`) with buffered packets waiting for sleeping clients, it doesn't spell out everyone's 6-byte MAC address—it simply flips bit **#1** in the Beacon's **Traffic Indication Map (TIM)**, which corresponds directly to **AID `1`**.

*(Note: When a client roams between two APs in the same SSID, it uses **Reassociation Request (`0x20`)** and **Reassociation Response (`0x30`)**, which add a 6-byte `Current AP Address` field so the new AP can coordinate state handoff with the old AP.)*

---

## Association Request (`5033`) — Complete Field Breakdown

An Association Request is a **Management frame** (`Type = 0`, `Subtype = 0` / `0x0`). It has a 24-byte MAC header, 4 bytes of Fixed Parameters, and a variable list of **Information Elements (IEs)**.

### 1. 802.11 MAC Header (24 Bytes)

| Offset | Field | Size | Typical Value | Purpose & Details |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` (Frame Control) | 2 B (`u16` LE) | `0x0000` (`00 00` on wire) | Protocol `0`, Type `0` (Management), Subtype `0` (Association Request). |
| `0x02` | `duration` | 2 B (`u16` LE) | `314` µs (`3a 01`) | NAV airtime reservation for the AP's ACK. |
| `0x04` | `addr1` (RA / DA) | 6 B | AP BSSID | Destination / Receiver Address. |
| `0x0a` | `addr2` (TA / SA) | 6 B | Client MAC | Source / Transmitter Address. |
| `0x10` | `addr3` (BSSID) | 6 B | AP BSSID | Target BSS identifier. |
| `0x16` | `seq_ctrl` | 2 B (`u16` LE) | e.g. `0x0020` | 4-bit Fragment Number + 12-bit Sequence Number. |

### 2. Fixed Parameters (4 Bytes)

| Offset | Field | Size | Meaning |
| :--- | :--- | :--- | :--- |
| `0x18` | `capabilities` | 2 B (`u16` LE) | **Capability Information** bitmask advertising the client's supported PHY/MAC features. |
| `0x1a` | `listen_interval` | 2 B (`u16` LE) | **Listen Interval** in units of `Beacon Interval` (typically `1`–`20`, e.g., `10` = ~1 second). Tells the AP how long it must buffer frames while the client sleeps. |

#### Capability Information Bitmask (`capabilities`)

| Bit | Mask | Name | Meaning |
| :--- | :--- | :--- | :--- |
| `0` | `0x0001` | **ESS** | `1` = Infrastructure BSS (joining an AP). |
| `1` | `0x0002` | **IBSS** | `1` = Ad-hoc network (`0` for normal Wi-Fi). |
| `4` | `0x0010` | **Privacy** | `1` = Encryption required (WEP/WPA/WPA2/WPA3). Must match the AP's Beacon! |
| `5` | `0x0020` | **Short Preamble** | `1` = Supports 802.11b short PLCP preamble. |
| `10` | `0x0400` | **Short Slot Time** | `1` = Supports 9 µs slot time (802.11g/n/ac/ax). |
| `12` | `0x1000` | **Radio Measurement (RRM)** | `1` = Supports 802.11k neighbor reports. |

### 3. Variable Information Elements (TLVs)

Starting at offset `0x1c`, the client appends TLV-encoded Information Elements (`[Tag (1 B)] [Length (1 B)] [Value]`). Unlike Beacons, an Association Request **must** spell out the exact SSID—even if the AP's Beacon has a hidden (zero-length) SSID.

| Tag | Name | Purpose in Association Request |
| :--- | :--- | :--- |
| `0` | **SSID** | Exact network name (`1–32` bytes). If it doesn't match the AP's SSID, the AP rejects the request. |
| `1` | **Supported Rates** | Mandatory/basic data rates in `500 kbps` units (e.g., `82 84 8b 96` = `1*, 2*, 5.5*, 11* Mbps`). |
| `50` | **Extended Supported Rates** | Additional OFDM rates (`6, 9, 12, 18, 24, 36, 48, 54 Mbps`). |
| `33` | **Power Capability** | Min and max transmit power supported by the client. |
| `36` | **Supported Channels** | List of channel tuples the client can operate on. |
| `48` | **RSN (Robust Security Network)** | **Critical for WPA2/WPA3.** Specifies the exact Group Cipher, Pairwise Cipher (e.g., CCMP `00:0f:ac:04`), AKM Suite (PSK `02`, SAE `08`, 802.1X `01`), and **RSN Capabilities** (including `MFPC` = PMF Capable, `MFPR` = PMF Required). |
| `45` | **HT Capabilities** | 802.11n (Wi-Fi 4) 26-byte block: 20/40 MHz width, Short GI, spatial streams (MCS). |
| `191` | **VHT Capabilities** | 802.11ac (Wi-Fi 5) 12-byte block: 80/160 MHz, MU-MIMO, MCS 0–9. |
| `255` | **Extension (HE Capabilities)** | Ext Tag `35`: 802.11ax (Wi-Fi 6/6E) OFDMA, TWT, 1024-QAM capabilities. |
| `221` | **Vendor Specific (WMM/WPA)** | Often carries WMM/QoS parameters (`00:50:f2:02`). |

---

## Association Response (`5034`) — Complete Field Breakdown

The AP's reply (`Type = 0`, `Subtype = 1` / `0x1`) has a 24-byte MAC header, **6 bytes** of Fixed Parameters, and Variable IEs.

### 1. 802.11 MAC Header (24 Bytes)

- `fc`: `0x0010` (`10 00` on wire) — Management, Subtype `1` (Association Response).
- `addr1` (RA/DA): Client MAC.
- `addr2` (TA/SA): AP BSSID.
- `addr3` (BSSID): AP BSSID.

### 2. Fixed Parameters (6 Bytes)

| Offset | Field | Size | Meaning |
| :--- | :--- | :--- | :--- |
| `0x18` | `capabilities` | 2 B (`u16` LE) | AP's negotiated capabilities for this session. |
| `0x1a` | `status_code` | 2 B (`u16` LE) | Result of the association attempt (`0` = Success). |
| `0x1c` | `aid` | 2 B (`u16` LE) | **Association ID (`0xC001`–`0xC7D7`).** The two most-significant bits (`0xC000`) are always set to `11` by IEEE 802.11; the lower 14 bits (`aid & 0x3FFF`) hold the actual ID (`1–2007`). |

> [!TIP]
> **Why does `aid` always start with `0xC...`?** In IEEE 802.11, the `aid` field shares the same 16-bit header slot as `Duration/ID` in PS-Poll control frames. Setting the top two bits to `11` (`0xC000`) marks the value as an **Association ID** rather than a microsecond duration. So `0x01 0xc0` (little-endian `0xC001`) means **AID = `1`**.

#### Common Association Status Codes (`status_code`)

| Code | Hex (Wire) | IEEE 802.11 Meaning | Practical Cause |
| :--- | :--- | :--- | :--- |
| `0` | `00 00` | **Successful** | Client is now associated (State 3) with the assigned `aid`. |
| `1` | `01 00` | **Unspecified failure** | Generic AP rejection. |
| `10` | `0a 00` | **Cannot support all requested capabilities** | Client requested a feature in `capabilities` (e.g., Short Slot or Spectrum Mgmt) the AP refuses. |
| `12` | `0c 00` | **Association denied due to reason outside scope** | Catch-all rejection (often MAC ACL filtering or band steering). |
| `17` | `11 00` | **AP unable to handle more associated STAs** | Max client limit reached on the AP radio/SSID. |
| `18` | `12 00` | **Unsupported basic data rates** | Client's `Supported Rates` IE is missing a mandatory rate advertised in the AP's Beacon. |
| `30` | `1e 00` | **Association request rejected temporarily; try again later** | **PMF SA Query:** AP thinks the client is already associated with PMF and demands the client wait (`Comeback Time` IE Tag `56`) while it verifies the existing session. |
| `40` | `28 00` | **Invalid Information Element** | Malformed TLV or RSN IE. |
| `41` | `29 00` | **Invalid group cipher** | Client proposed a group cipher (e.g., TKIP) the AP doesn't allow. |
| `42` | `2a 00` | **Invalid pairwise cipher** | Pairwise cipher mismatch (e.g., TKIP vs CCMP). |
| `43` | `2b 00` | **Invalid AKMP** | AKM mismatch (e.g., client sent PSK `02` to an 802.1X `01` or SAE `08` network). |
| `46` | `2e 00` | **PMF Policy Violation** | Client refused PMF (`MFPC = 0`) when the AP requires PMF (`MFPR = 1`). |

---

## Byte-by-Byte Hex Walkthroughs

### Walkthrough 1: Association Request (`5033`)

Client `aa:bb:cc:11:22:33` requesting association to AP `00:11:22:33:44:55` on SSID `"LabNet"` with WPA2-PSK (CCMP):

```text
0000:  00 00 3a 01 00 11 22 33  44 55 aa bb cc 11 22 33   ..:..."3DU...."3
0010:  00 11 22 33 44 55 20 00  11 04 0a 00 00 06 4c 61   .."3DU .......La
0020:  62 4e 65 74 01 04 82 84  8b 96 30 14 01 00 00 0f   bNet......0.....
0030:  ac 04 01 00 00 0f ac 04  01 00 00 0f ac 02 00 00   ................
```

Let's decode the key sections:

| Offset | Raw Hex | Decoded Value | Explanation |
| :--- | :--- | :--- | :--- |
| `0x00–0x01` | `00 00` | `fc = 0x0000` | Management (`0`), Subtype `0` (Association Request). |
| `0x02–0x03` | `3a 01` | `duration = 314` | `314` µs NAV reservation. |
| `0x04–0x09` | `00 11 22 33 44 55` | `addr1` | AP BSSID. |
| `0x0a–0x0f` | `aa bb cc 11 22 33` | `addr2` | Client MAC. |
| `0x10–0x15` | `00 11 22 33 44 55` | `addr3` | AP BSSID. |
| `0x16–0x17` | `20 00` | `seq_ctrl = 0x0020` | Fragment `0`, Sequence `2`. |
| `0x18–0x19` | `11 04` | `capabilities = 0x0411` | `0x0001` (ESS) \| `0x0010` (Privacy) \| `0x0400` (Short Slot Time). |
| `0x1a–0x1b` | `0a 00` | `listen_interval = 10` | Client will wake up at least every `10` Beacon intervals. |
| `0x1c–0x23` | `00 06 4c 61 62 4e 65 74` | IE Tag `0` (`SSID`) | Tag `0`, Length `6`, Value `"LabNet"`. |
| `0x24–0x29` | `01 04 82 84 8b 96` | IE Tag `1` (`Rates`) | Tag `1`, Length `4`, Rates `1*, 2*, 5.5*, 11* Mbps`. |
| `0x2a–0x3f` | `30 14 01 00 ...` | IE Tag `48` (`RSN`) | Tag `48` (`0x30`), Length `20` (`0x14`), Version `1` (`01 00`), Group Cipher CCMP (`00 0f ac 04`), 1 Pairwise Cipher CCMP (`00 0f ac 04`), 1 AKM PSK (`00 0f ac 02`), RSN Caps `0x0000`. |

---

## Deep-Dive: Decoding Tag `48` (RSN Information Element)

Because security mismatches are the #1 reason an Association Response returns a non-zero `status_code` (`41`, `42`, `43`, or `46`), knowing how to read **Tag `48` (RSN)** inside an Association Request is a superpower.

Every RSN IE starts with `30 <len> 01 00` (Tag `48`, Length, Version `1`), followed by 4-byte **OUI + Type** suites using the IEEE 802.11 OUI **`00:0f:ac`**:

| Suite Bytes | Category | Meaning |
| :--- | :--- | :--- |
| `00 0f ac 02` | Cipher | **TKIP** (Legacy WPA1/mixed-mode — deprecated) |
| `00 0f ac 04` | Cipher | **CCMP-128** (AES-CCM — standard WPA2 & WPA3) |
| `00 0f ac 08` | Cipher | **GCMP-128** (AES-GCM — high-throughput Wi-Fi 6/7) |
| `00 0f ac 09` | Cipher | **GCMP-256** (WPA3-Enterprise 192-bit) |
| `00 0f ac 01` | AKM | **802.1X / EAP** (WPA2-Enterprise) |
| `00 0f ac 02` | AKM | **PSK** (WPA2-Personal) |
| `00 0f ac 03` | AKM | **FT over 802.1X** (802.11r Enterprise) |
| `00 0f ac 04` | AKM | **FT-PSK** (802.11r Personal) |
| `00 0f ac 08` | AKM | **SAE** (WPA3-Personal) |

At the end of Tag `48`, the 2-byte **RSN Capabilities** field (`u16` LE) controls **PMF (802.11w)**:
- **Bit 6 (`0x0040`, `MFPR` — Management Frame Protection Required):** Must be `1` on WPA3-only networks.
- **Bit 7 (`0x0080`, `MFPC` — Management Frame Protection Capable):** `1` if the device supports PMF (optional on WPA2, mandatory on WPA3).

If the AP's Beacon sets `MFPR = 1` (`0x00c0`) and a legacy client's Association Request sends `MFPC = 0` (`0x0000`), the AP immediately rejects the association with **`status_code = 46`** (*PMF Policy Violation*).

---

## Reassociation (`0x20` / `0x30`) vs. Association (`0x00` / `0x10`)

When a client is already connected to `AP-1` and walks down the hall toward `AP-2` (same SSID, same network), it does not send a normal Association Request (`0x00`). Instead, it sends a **Reassociation Request (`0x20`)**:
- The layout is identical to `5033`, **except** a 6-byte **`Current AP Address`** field (`AP-1`'s BSSID) is inserted between `listen_interval` (`0x1a`) and the first Information Element (`0x22`).
- `AP-2` replies with a **Reassociation Response (`0x30`)**, which has the exact same format as `5034` and assigns the client a fresh **AID** on `AP-2`.
- Meanwhile, `AP-2` notifies `AP-1` over the wired Distribution System (e.g., via IAPP or controller tunnel) to forward any remaining buffered frames and clean up the old AID table entry.

### Walkthrough 2: Association Response (`5034`)

AP `00:11:22:33:44:55` accepting the client and assigning **AID 1**:

```text
0000:  10 00 3a 01 aa bb cc 11  22 33 00 11 22 33 44 55   ..:....."3.."3DU
0010:  00 11 22 33 44 55 30 00  11 04 00 00 01 c0 01 04   .."3DU0.........
0020:  82 84 8b 96                                        ....
```

| Offset | Raw Hex | Decoded Value | Explanation |
| :--- | :--- | :--- | :--- |
| `0x00–0x01` | `10 00` | `fc = 0x0010` | Management (`0`), Subtype `1` (Association Response). |
| `0x18–0x19` | `11 04` | `capabilities = 0x0411` | Negotiated ESS + Privacy + Short Slot Time. |
| `0x1a–0x1b` | `00 00` | `status_code = 0` | **Successful!** |
| `0x1c–0x1d` | `01 c0` | `aid = 0xc001` | Little-endian `0xC001`. Masking off top 2 bits (`& 0x3FFF`) yields **AID = `1`**. |
| `0x1e–0x23` | `01 04 82 84 8b 96` | IE Tag `1` (`Rates`) | Confirmed Supported Rates. |

---

## Readwire UI Workflows

1. **Trace a Full Join Sequence:**
   - Filter by `addr1 == <client_mac> || addr2 == <client_mac>` and look for the sequence: `5030` (Auth) → `5033` (Assoc Req) → `5034` (Assoc Resp).
2. **Audit Security Negotiation (`RSN` Tag `48`):**
   - Click the `5033` Association Request in Readwire and expand **Tag 48 (RSN)**.
   - Verify what the client actually asked for: Pairwise Cipher (`CCMP` vs `TKIP`), AKM (`PSK` vs `SAE` vs `802.1X`), and PMF flags (`MFPC`/`MFPR`).
   - Compare it against the AP's Beacon (`5010`). Any mismatch explains `status_code` `41–46` in the `5034` response.
3. **Check Client Capabilities & Wi-Fi Generation:**
   - Inspect **Tag 45 (HT)**, **Tag 191 (VHT)**, and **Tag 255 (HE)** inside `5033` to see whether a slow client is actually capable of 802.11ac/ax or if it's stuck on legacy 2.4 GHz 802.11n.
4. **Verify AID Assignment:**
   - In `5034`, check `aid & 0x3FFF`. If you are debugging power-save / TIM wakeups, that exact AID number tells you which bit to watch in the AP's Beacon TIM (`Tag 5`).

---

## Troubleshooting & Common Pitfalls

- **Status Code `30` (Temporary Rejection / Comeback Time):**
  - **Cause:** A PMF-enabled client rebooted or lost state without sending a Deauth, and tries to re-associate while the AP still thinks it's connected. The AP replies with `status_code = 30` and starts an **SA Query** to check if the "old" client is still alive. Wait for the `Comeback Time` (usually 1 second) and the second Association Request will succeed.
- **Status Code `18` (Unsupported Basic Rates):**
  - **Cause:** Enterprise APs often disable legacy `1, 2, 5.5, 11 Mbps` rates to reduce airtime overhead. Old IoT devices that only advertise 802.11b rates will be rejected with `status_code = 18`.
- **Association Succeeds (`status_code = 0`), Then Immediate Deauth (`reason_code = 15`):**
  - **Cause:** 802.11 Association passed, so the problem is in the **4-Way Handshake** (wrong PSK, or client dropped EAPOL M1/M3).
- **Hidden SSID Connection Failures:**
  - **Cause:** If a client sends Tag `0` with Length `0` (empty SSID) in an Association Request to a hidden-SSID AP, the AP will reject it. The client must know and send the real SSID string in `5033`.
