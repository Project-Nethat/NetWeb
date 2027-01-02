# 802.11 Data, Null Data, QoS Data & Action Frames (Trail IDs 5060–5080)

Once 802.11 Authentication (`5030`) and Association (`5033`/`5034`) succeed, the stage is set for **Data Frames (`fc_type == 2`)**—the workhorses that carry your actual IPv4, IPv6, ARP, DNS, HTTP, and EAPOL traffic across the airwaves. Alongside them, **Null Data (`0x48`)** frames act as lightweight power-saving signals, **QoS Data (`0x88`, Trail ID `5060`)** adds Wi-Fi Multimedia (WMM) priority lanes, and **Action Frames (`0xd0`, Trail ID `5080`)** handle mid-session negotiations like BlockAck setup and fast roaming.

Understanding Data and Action frames is the key to reading *who* is talking to *whom*, *which direction* traffic is flowing, *why* a phone is sleeping or dropping packets, and *whether* a payload is encrypted with CCMP/AES or sent in the clear.

> [!NOTE]
> Even on a WPA2/WPA3 encrypted network, the **802.11 MAC Header** (addresses, `ToDS`/`FromDS`, `seq_ctrl`, and `qos_ctrl`) is **never encrypted**. Only the LLC/SNAP header and upper-layer payload are encrypted when the `Protected Frame` bit (`0x4000`) is set.

---

## Everyday Intuition: Cargo Trucks, Postcards, and Express Lanes

- **Standard Data (`0x08`) & QoS Data (`0x88`):** These are the cargo trucks hauling your internet traffic. **QoS Data** adds a 2-byte `qos_ctrl` tag—like putting a *"Priority: Voice"* or *"Priority: Background"* sticker on the windshield so latency-sensitive Zoom/VoIP packets jump ahead of bulk file downloads.
- **Null Data (`0x48`) & QoS Null (`0xc8`):** These are empty trucks carrying zero cargo. Why send an empty truck? To flip the **`PwrMgt` (Power Management)** bit in the Frame Control header! When your phone is about to turn off its Wi-Fi radio for 100 ms to save battery, it fires a 24-byte Null Data frame with `PwrMgt = 1` to tell the AP: *"I'm taking a nap—buffer my incoming packets until I wake up!"*
- **Action Frames (`0xd0`):** Although technically Management frames (`fc_type == 0`, `Subtype 13`), Action frames are used *during* active data sessions to coordinate advanced features—such as setting up 64-frame **BlockAck** sessions (`ADDBA`), tearing them down (`DELBA`), or steering clients to a better AP (`802.11k/v/r`).

---

## Addressing & the `ToDS` / `FromDS` Bits

In wired Ethernet, a frame only needs two MAC addresses: Destination and Source. In Wi-Fi, an Access Point acts as a wireless-to-wired bridge, so **three** (or sometimes **four**) MAC addresses are needed: the wireless *Transmitter*, the wireless *Receiver*, the *Original Source*, and the *Final Destination*.

Which address lives in `addr1`, `addr2`, and `addr3` depends entirely on two bits in Frame Control byte 1: **`ToDS` (`0x01`)** and **`FromDS` (`0x02`)** (where DS = Distribution System, i.e., the wired Ethernet/backhaul behind the AP).

| `ToDS` | `FromDS` | Wire Flag Byte (Bits 0–1) | Direction / Mode | `addr1` (Receiver) | `addr2` (Transmitter) | `addr3` | `addr4` (Optional) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`1`** | **`0`** | `0x01` (Uplink) | **Client → AP** | AP BSSID | Client MAC (`SA`) | **Final DA** (e.g. Router/Server MAC) | *(none)* |
| **`0`** | **`1`** | `0x02` (Downlink) | **AP → Client** | Client MAC (`DA`) | AP BSSID | **Original SA** (e.g. Router/Server MAC) | *(none)* |
| **`0`** | **`0`** | `0x00` (Direct) | **IBSS / Ad-hoc / P2P** | Final `DA` | Original `SA` | BSSID | *(none)* |
| **`1`** | **`1`** | `0x03` (4-Address) | **WDS / Wireless Mesh** | Next-hop `RA` | Prev-hop `TA` | **Final `DA`** | **Original `SA`** |

> [!TIP]
> **Quick Memory Trick:** `addr1` is *always* the immediate wireless **Receiver (`RA`)**, and `addr2` is *always* the immediate wireless **Transmitter (`TA`)**—because the receiving radio needs to know immediately whether to send an `ACK` (`5042`) back to `addr2`!

---

## Complete Field Breakdown: QoS Data (`0x88`, Trail ID 5060)

Modern Wi-Fi (802.11n/ac/ax/be) sends almost all user traffic as **QoS Data (`fc = 0x0088`)**, which inserts a 2-byte `qos_ctrl` field right after `seq_ctrl`.

### 1. 802.11 QoS MAC Header (26 Bytes)

| Offset | Field | Size | Typical Value | Purpose & Details |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` (Frame Control) | 2 B (`u16` LE) | e.g. `0x4188` (`88 41`) | Byte 0 `0x88` = Type `2` (Data), Subtype `8` (QoS Data). Byte 1 = Flags (`ToDS=0x01`, `FromDS=0x02`, `Retry=0x08`, `PwrMgt=0x10`, `MoreData=0x20`, `Protected=0x40`). |
| `0x02` | `duration` | 2 B (`u16` LE) | e.g. `44` µs (`2c 00`) | NAV airtime reservation for the SIFS + ACK / BlockAck. |
| `0x04` | `addr1` (`RA`) | 6 B | MAC | Wireless Receiver (see `ToDS`/`FromDS` table above). |
| `0x0a` | `addr2` (`TA`) | 6 B | MAC | Wireless Transmitter. |
| `0x10` | `addr3` | 6 B | MAC | Final `DA` (when `ToDS=1`) or Original `SA` (when `FromDS=1`). |
| `0x16` | `seq_ctrl` | 2 B (`u16` LE) | e.g. `0x0150` | 4-bit Fragment Number + 12-bit Sequence Number. |
| `0x18` | `qos_ctrl` | 2 B (`u16` LE) | e.g. `0x0000` | **QoS Control:** WMM Traffic ID, Ack Policy, and A-MSDU flag. |

#### Decoding `qos_ctrl` (2 Bytes, Little-Endian)

| Bits | Mask | Field | Meaning |
| :--- | :--- | :--- | :--- |
| `0–3` | `0x000f` | **TID (Traffic ID)** | Priority queue (`0–7`): `0, 3` = **Best Effort (BE)**; `1, 2` = **Background (BK)**; `4, 5` = **Video (VI)**; `6, 7` = **Voice (VO)**. |
| `4` | `0x0010` | **EOSP** | End of Service Period (`1` = AP has finished sending buffered WMM-PS frames). |
| `5–6` | `0x0060` | **Ack Policy** | `00` = Normal Ack / Implicit BlockAck; `01` = No Ack; `10` = No Explicit Ack; `11` = Block Ack. |
| `7` | `0x0080` | **A-MSDU Present** | `1` = Payload contains multiple aggregated Ethernet-like subframes (`[DA][SA][Len][LLC/SNAP]`). |
| `8–15` | `0xff00` | **TXOP / Queue Size** | AP sends TXOP limit; Client reports buffer Queue Size. |

### 2. Encryption Header (When `Protected Frame == 1`)

If `fc` has bit 14 set (`0x4000`, wire byte 1 `& 0x40`):
- **WPA2/WPA3 CCMP (AES):** Inserts an **8-byte CCMP Header** at offset `0x1a` containing the 48-bit **Packet Number (PN)** (replay counter) and **Key ID** (`0–3`), followed by the encrypted LLC/SNAP + payload, and an **8-byte MIC** (Message Integrity Code) at the end.
- Without the session's **PTK** (Pairwise Transient Key) derived from the 4-Way Handshake, the payload bytes cannot be decrypted.

### 3. LLC / SNAP Header (`aa aa 03 00 00 00` + EtherType)

When a Data or QoS Data frame is **unencrypted** (on an Open network, or during the **EAPOL 4-Way Handshake** before PTK installation), an **8-byte LLC/SNAP header** sits immediately after `qos_ctrl` (or `seq_ctrl` for non-QoS Data `0x08`):

| Offset (QoS) | Bytes | Meaning |
| :--- | :--- | :--- |
| `0x1a–0x1c` | `aa aa 03` | **LLC:** DSAP `0xaa` (SNAP), SSAP `0xaa` (SNAP), Control `0x03` (Unnumbered Information). |
| `0x1d–0x1f` | `00 00 00` | **SNAP OUI:** `00:00:00` (Standard Ethernet encapsulation). |
| `0x20–0x21` | **EtherType** (Big-Endian!) | `0x0800` = **IPv4**, `0x0806` = **ARP**, `0x86dd` = **IPv6**, `0x888e` = **EAPOL (802.1X / 4-Way Handshake)**. |

---

## 802.11 Action Frames (`0xd0`, Trail ID 5080)

Action frames (`fc = 0x00d0`, Management Subtype `13`) are structured control-plane messages exchanged after association. After the standard 24-byte Management MAC header, they carry:

| Offset | Field | Size | Meaning |
| :--- | :--- | :--- | :--- |
| `0x18` | `category` | 1 B | Functional group of the action (see table below). |
| `0x19` | `action_code` | 1 B | Specific command within that category. |
| `0x1a+` | `action_body` | Variable | Parameters (e.g., Dialog Token, BlockAck Window Size, Neighbor Reports). |

### Common Action Categories & Codes

| Category | Name | Common `action_code` Values | Purpose |
| :--- | :--- | :--- | :--- |
| `0` | **Spectrum Management** | `4` (Channel Switch Announcement) | 5 GHz DFS radar avoidance / channel moves. |
| `1` | **QoS** | `0` (ADDTS Req), `1` (ADDTS Resp), `2` (DELTS) | WMM Admission Control for voice/video streams. |
| `3` | **Block Ack** | `0` (**ADDBA Request**), `1` (**ADDBA Response**), `2` (**DELBA**) | Negotiates A-MPDU aggregation, buffer size (up to 64/256 frames), and TID before sending BlockAcks (`5043`). |
| `4` | **Public** | `0` (20/40 BSS Coexistence), `9` (GAS Initial Req) | 2.4 GHz 40 MHz coexistence, Passpoint/Hotspot 2.0. |
| `5` | **Radio Measurement (802.11k)** | `0` (Radio Meas Req), `4` (Neighbor Report Req/Resp) | Client asks AP for a list of nearby APs on other channels before roaming. |
| `6` | **Fast BSS Transition (802.11r)** | `1` (FT Request), `2` (FT Response) | Over-the-DS fast roaming key handoff. |
| `8` | **SA Query (802.11w)** | `0` (SA Query Req), `1` (SA Query Resp) | PMF liveness check when an already-associated client tries to re-associate. |
| `10` | **WNM (802.11v)** | `6` (BSS Transition Mgmt Query), `7` (BTM Request), `8` (BTM Response) | AP politely nudges a sticky client to roam to a less congested or closer AP. |

---

## Byte-by-Byte Hex Walkthroughs

### Walkthrough 1: Unencrypted QoS Data Carrying EAPOL (`0x88 0x01`)

Client `aa:bb:cc:11:22:33` sending an EAPOL-Key Message 2 (`ToDS=1`) to AP `00:11:22:33:44:55`:

```text
0000:  88 01 2c 00 00 11 22 33  44 55 aa bb cc 11 22 33   ..,..."3DU...."3
0010:  00 11 22 33 44 55 50 00  06 00 aa aa 03 00 00 00   .."3DUP.........
0020:  88 8e 02 03 00 75 ...                              .....u
```

| Offset | Raw Hex | Decoded Value | Explanation |
| :--- | :--- | :--- | :--- |
| `0x00–0x01` | `88 01` | `fc = 0x0188` | Data (`2`), Subtype `8` (QoS Data), Flags `0x01` (**`ToDS = 1`**, `Protected = 0`). |
| `0x02–0x03` | `2c 00` | `duration = 44` | `44` µs NAV reservation. |
| `0x04–0x09` | `00 11 22 33 44 55` | `addr1 = 00:11:22:33:44:55` | AP BSSID (Receiver). |
| `0x0a–0x0f` | `aa bb cc 11 22 33` | `addr2 = aa:bb:cc:11:22:33` | Client MAC (Transmitter / Source). |
| `0x10–0x15` | `00 11 22 33 44 55` | `addr3 = 00:11:22:33:44:55` | Final Destination (here, the AP's authenticator). |
| `0x16–0x17` | `50 00` | `seq_ctrl = 0x0050` | Fragment `0`, Sequence `5`. |
| `0x18–0x19` | `06 00` | `qos_ctrl = 0x0006` | `TID = 6` (**Voice** priority—many supplicants tag EAPOL with TID 6 or 0!), Normal Ack. |
| `0x1a–0x1f` | `aa aa 03 00 00 00` | LLC / SNAP | Standard Ethernet-over-802.11 encapsulation header. |
| `0x20–0x21` | `88 8e` | EtherType `0x888e` | **EAPOL** (802.1X / 4-Way Handshake). |

### Walkthrough 2: Encrypted Downlink QoS Data (`0x88 0x42`)

AP `00:11:22:33:44:55` sending encrypted internet traffic (`FromDS=1`, `Protected=1`) from router `de:ad:be:ef:00:01` to client `aa:bb:cc:11:22:33`:

```text
0000:  88 42 2c 00 aa bb cc 11  22 33 00 11 22 33 44 55   .B,....."3.."3DU
0010:  de ad be ef 00 01 60 00  00 00 01 00 00 20 00 00   ......`...... ..
0020:  [Encrypted LLC/SNAP + IP Payload] [8B CCMP MIC]
```

- `0x00–0x01` (`88 42`): `fc = 0x4288` → QoS Data, **`FromDS = 1` (`0x02`)** + **`Protected = 1` (`0x40`)**.
- `0x10–0x15` (`de ad be ef 00 01`): `addr3` is the **Original Source** (the upstream gateway router's MAC).
- `0x18–0x19` (`00 00`): `qos_ctrl = 0x0000` (`TID = 0`, Best Effort).
- `0x1a–0x21` (`01 00 00 20 00 00 00 00` — example PN `1` with `ExtIV=1` `0x20`): **8-byte CCMP Header**. Everything after `0x21` is AES-CCM ciphertext.

### Walkthrough 3: Null Data Power-Save Notification (`0x48 0x11`)

```text
0000:  48 11 3a 01 00 11 22 33  44 55 aa bb cc 11 22 33   H.:..."3DU...."3
0010:  00 11 22 33 44 55 70 00                            .."3DUp.
```

- `0x00–0x01` (`48 11`): `fc = 0x1148` → Data (`2`), Subtype `4` (Null Data), Flags `0x11` (**`ToDS = 1` + `PwrMgt = 1`**). Only 24 bytes total—no `qos_ctrl`, no LLC/SNAP, no payload!

### Walkthrough 4: BlockAck Setup Action Frame (`0xd0`, ADDBA Request)

Before a station sends A-MPDU bursts and expects **BlockAcks (`5043`)**, it sends an **ADDBA Request** (`Category = 3`, `Action = 0`):

```text
0000:  d0 00 3a 01 00 11 22 33  44 55 aa bb cc 11 22 33   ..:..."3DU...."3
0010:  00 11 22 33 44 55 80 00  03 00 01 02 10 00 00 00   .."3DU..........
0020:  40 06                                              @.
```

- `0x00–0x01` (`d0 00`): `fc = 0x00d0` (Management, Subtype `13` = Action).
- `0x18` (`03`): `category = 3` (Block Ack).
- `0x19` (`00`): `action_code = 0` (**ADDBA Request**).
- `0x1a` (`01`): `Dialog Token = 1`.
- `0x1b–0x1c` (`02 10`): `BA Parameter Set` (`0x1002` LE): Immediate BlockAck, `TID = 0`, **Buffer Size = `64` frames**.
- `0x1d–0x1e` (`00 00`): `BA Timeout = 0` (no timeout).
- `0x1f–0x20` (`40 06`): `BA Starting Sequence Control` (`0x0640` LE) = Sequence Number `100` (`0x0640 >> 4`).

---

## WMM Access Categories & A-MSDU vs. A-MPDU

Every `qos_ctrl` **TID (`0–7`)** maps to one of four **WMM / EDCA Access Categories (ACs)**, each with its own contention window (`CWmin`/`CWmax`) and `AIFSN` priority on the air:

| TID | IP DSCP / User Priority | WMM Access Category | Airtime Priority | Typical Traffic |
| :--- | :--- | :--- | :--- | :--- |
| `6, 7` | CS6 / EF (`46`) | **AC_VO (Voice)** | Highest (shortest AIFS, smallest CW) | VoIP, Wi-Fi Calling, EAPOL |
| `4, 5` | AF41 / CS4 (`32–34`) | **AC_VI (Video)** | High | Video conferencing, streaming |
| `0, 3` | Best Effort (`0`) | **AC_BE (Best Effort)** | Normal | Web browsing, HTTP, SSH, general traffic |
| `1, 2` | CS1 (`8`) | **AC_BK (Background)** | Lowest (longest AIFS, largest CW) | Backups, torrents, OS updates |

In addition to QoS prioritization, modern Wi-Fi uses two distinct aggregation layers:
- **A-MSDU (MAC Service Data Unit Aggregation):** Bundles multiple small IP/Ethernet packets *inside a single 802.11 Data frame* (indicated by `qos_ctrl` bit `7` = `1`). Shares one MAC header and one FCS—great for efficiency, but if a single bit flips, the entire A-MSDU must be retransmitted.
- **A-MPDU (MAC Protocol Data Unit Aggregation):** Bundles multiple complete 802.11 QoS Data frames back-to-back in one PHY burst, each with its own `seq_ctrl` and FCS, acknowledged together by a single **BlockAck (`5043`)**. If one subframe is corrupted, only that subframe is retransmitted.

---

## Readwire UI Workflows

1. **Locate the 4-Way Handshake (EAPOL):**
   - Filter by Trail ID `5060` (`wifi_fc == 0x88`) and check for **unencrypted** frames (`!(fc & 0x4000)`) with EtherType `0x888e`. Those four frames (`M1`–`M4`) are your WPA2/WPA3 key exchange.
2. **Track Sleep / Wake Cycles (`PwrMgt` Bit):**
   - Filter Null Data (`wifi_fc == 0x48` or `0xc8`) for a specific client MAC.
   - Watching `fc & 0x1000` (`PwrMgt`) flip between `1` (going to sleep) and `0` (waking up) explains bursty latency on mobile devices and IoT sensors.
3. **Inspect Roaming & Aggregation Setup (`5080`):**
   - Filter Trail ID `5080` (`wifi_fc == 0xd0`).
   - Look for **Category `3` (`BlockAck`)** to see `ADDBA Request/Response` negotiating `ba_window_size`, or **Category `5` / `10` (`802.11k` / `802.11v`)** to see why an AP told a client to roam.

---

## Troubleshooting & Common Pitfalls

- **Payload Looks Like Random Bytes:**
  - **Cause:** `Protected Frame` (`fc & 0x4000`) is set. Without capturing the 4-Way Handshake (`M1–M4`) and providing the PSK/PMK to decrypt CCMP, the LLC/SNAP and IP layers remain opaque ciphertext.
- **Unexpected Extra 6 Bytes Before `qos_ctrl`:**
  - **Cause:** Both `ToDS=1` and `FromDS=1` (`fc` byte 1 `& 0x03 == 0x03`) are set! This is a **4-address WDS/Mesh** frame, which inserts `addr4` (6 bytes) at `0x18`, pushing `qos_ctrl` to `0x1e`.
- **Client Drops Packets While Sleeping:**
  - **Cause:** Client sent Null Data (`PwrMgt = 1`) and went to sleep, but missed the AP's Beacon TIM (`Tag 5`) or exceeded the AP's `listen_interval` buffer limit, causing the AP to discard buffered downlink frames.
