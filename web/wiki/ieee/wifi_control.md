# 802.11 Control Frames: RTS, CTS, ACK & BlockAck (Trail IDs 5040–5043)

If Management frames are the diplomats of Wi-Fi and Data frames are the cargo trucks, **Control Frames (`fc_type == 1`)** are the air-traffic controllers. They don't carry IP packets, SSIDs, or encryption handshakes. Instead, they coordinate who gets to talk on the shared radio channel, silence nearby transmitters, and confirm that frames actually survived the trip through the air.

Because Wi-Fi is a **half-duplex, shared medium**, a radio cannot listen for collisions while it is transmitting (unlike wired Ethernet's CSMA/CD). Every microsecond spent on control overhead is airtime stolen from user throughput, so IEEE 802.11 strips Control frames down to the bare minimum: they have **no `addr3`**, **no `seq_ctrl`** in their MAC header, and some are as short as **10 bytes** (plus the 4-byte hardware FCS).

> [!NOTE]
> Control frames are transmitted at **basic (mandatory) or robust rates** so that even distant or legacy devices on the channel can decode their `duration` field and update their **Network Allocation Vector (NAV)**—the virtual "do not transmit" timer.

---

## Everyday Intuition: Walkie-Talkie Etiquette & The Hidden Node Problem

Imagine three people in a large warehouse using walkie-talkies on the same channel: **Alice** is at the west door, **Bob** (the AP) is in the center, and **Carol** is at the east door. Alice and Carol are too far apart to hear each other, but *both* can hear Bob.

If Alice simply starts talking to Bob, Carol hears silence on her radio and might start talking at the exact same moment—causing a collision at Bob's receiver. This classic wireless dilemma is the **Hidden Node Problem**.

Control frames solve this with polite, lightning-fast radio etiquette:
1. **RTS (Request to Send, `0xb4`):** Alice says: *"Hey Bob, I need the channel for 314 microseconds."*
2. **CTS (Clear to Send, `0xc4`):** Bob replies loudly so *both* Alice and Carol hear it: *"Alice, you're clear to send—everyone else, stay quiet for the next 270 microseconds!"* Carol hears Bob's CTS, sets her NAV timer, and holds her tongue.
3. **Data:** Alice transmits her frame without interference from Carol.
4. **ACK (`0xd4`) or BlockAck (`0x94`):** Bob immediately replies *"Got it!"* (or *"Got packets 100 through 163, except 142!"*) so Alice knows she doesn't need to retransmit.

---

## 1. RTS — Request to Send (`0xb4`, Trail ID 5040)

Sent by a transmitter before a large data frame (or burst) when the frame size exceeds the **RTS Threshold**, or when protection is enabled. Total length: **16 bytes** (excluding 4-byte FCS).

### Field Breakdown

| Offset | Field | Size | Typical Value | Purpose & Details |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` | 2 B (`u16` LE) | `0x00b4` (`b4 00`) | Type `1` (Control), Subtype `11` (`0xb` = RTS). |
| `0x02` | `duration` | 2 B (`u16` LE) | e.g. `314` µs (`3a 01`) | Total airtime requested: `SIFS + CTS + SIFS + Data + SIFS + ACK`. |
| `0x04` | `addr1` (`RA`) | 6 B | Peer MAC | **Receiver Address.** **MUST be a unicast MAC!** Broadcast RTS (`ff:ff:ff:ff:ff:ff`) is invalid and ignored per IEEE 802.11. |
| `0x0a` | `addr2` (`TA`) | 6 B | Sender MAC | **Transmitter Address.** The station requesting airtime. |

### Hex Walkthrough (16 Bytes)

```text
0000:  b4 00 3a 01 00 11 22 33  44 55 aa bb cc 11 22 33   ..:..."3DU...."3
```

- `b4 00`: `fc = 0x00b4` (Control, Subtype `11` = RTS).
- `3a 01`: `duration = 314` µs reserved for the upcoming exchange.
- `00 11 22 33 44 55`: `RA` = AP BSSID (unicast).
- `aa bb cc 11 22 33`: `TA` = Client MAC requesting the channel.

---

## 2. CTS — Clear to Send (`0xc4`, Trail ID 5041)

Sent either as a reply to an RTS (`1 SIFS` later), or standalone as **CTS-to-Self** (where a station addresses the CTS to its *own* MAC to silence legacy 802.11b/g neighbors before an 802.11n/ac/ax burst). Total length: **10 bytes** (excluding 4-byte FCS).

### Field Breakdown

| Offset | Field | Size | Typical Value | Purpose & Details |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` | 2 B (`u16` LE) | `0x00c4` (`c4 00`) | Type `1` (Control), Subtype `12` (`0xc` = CTS). |
| `0x02` | `duration` | 2 B (`u16` LE) | e.g. `270` µs (`0e 01`) | Remaining NAV reservation: `RTS.duration - SIFS - CTS_airtime`. |
| `0x04` | `addr1` (`RA`) | 6 B | Target MAC | Copied directly from the RTS's `TA` (or the sender's own MAC for CTS-to-Self). |

### Hex Walkthrough (10 Bytes)

```text
0000:  c4 00 0e 01 aa bb cc 11  22 33                     ........"3
```

- `c4 00`: `fc = 0x00c4` (Control, Subtype `12` = CTS).
- `0e 01`: `duration = 270` µs (`0x010e` LE). Every neighbor hearing this sets its NAV timer to 270 µs.
- `aa bb cc 11 22 33`: `RA` = Client MAC (copied from the RTS `TA`).

---

## 3. ACK — Acknowledgment (`0xd4`, Trail ID 5042)

Sent **1 SIFS** (~10 µs on 2.4 GHz, ~16 µs on 5/6 GHz) after any unicast Management or non-aggregated Data frame arrives with a valid FCS. Broadcast and multicast frames (`ff:ff:ff:ff:ff:ff` or `01:00:5e:...`) are **never** acknowledged. Total length: **10 bytes** (excluding 4-byte FCS).

### Field Breakdown

| Offset | Field | Size | Typical Value | Purpose & Details |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` | 2 B (`u16` LE) | `0x00d4` (`d4 00`) | Type `1` (Control), Subtype `13` (`0xd` = ACK). |
| `0x02` | `duration` | 2 B (`u16` LE) | `0` (`00 00`) | `0` when acknowledging a complete frame; non-zero only if the received frame had `More Fragments = 1`. |
| `0x04` | `addr1` (`RA`) | 6 B | Original Transmitter | Copied from the `addr2` (`TA`) of the frame being acknowledged. |

### Hex Walkthrough (10 Bytes)

```text
0000:  d4 00 00 00 aa bb cc 11  22 33                     ........"3
```

- `d4 00`: `fc = 0x00d4` (Control, Subtype `13` = ACK).
- `00 00`: `duration = 0` µs (no more fragments follow).
- `aa bb cc 11 22 33`: `RA` = the station whose frame was just received intact.

---

## 4. BlockAck (`0x94`, Trail ID 5043)

In high-speed Wi-Fi (802.11n/ac/ax/be), sending a separate 10-byte ACK after every single 1500-byte packet wastes enormous airtime on SIFS gaps and preambles. Instead, transmitters bundle up to 64+ frames into a single **A-MPDU** (Aggregated MAC Protocol Data Unit) burst, and the receiver replies with **one Compressed BlockAck (`0x94`)** acting as a 64-frame scorecard!

*(A transmitter can also send a **BlockAck Request / BAR (`0x84`)** to ask the receiver for an updated scorecard.)*

### Compressed BlockAck Field Breakdown (28 Bytes + 4B FCS)

| Offset | Field | Size | Purpose & Details |
| :--- | :--- | :--- | :--- |
| `0x00` | `fc` | 2 B (`u16` LE) | `0x0094` (`94 00`) — Type `1` (Control), Subtype `9` (`0x9` = BlockAck). |
| `0x02` | `duration` | 2 B (`u16` LE) | `0` (or remaining TXOP duration). |
| `0x04` | `addr1` (`RA`) | 6 B | Receiver Address (original A-MPDU transmitter). |
| `0x0a` | `addr2` (`TA`) | 6 B | Transmitter Address (station sending the BlockAck). |
| `0x10` | `ba_ctrl` | 2 B (`u16` LE) | **BlockAck Control:** Bit `0` = BA Ack Policy (`0` Normal, `1` No-Ack); Bit `1` = Multi-TID; Bit `2` = **Compressed Bitmap** (`1` for 8-byte bitmap); Bits `12–15` = **TID_INFO** (Traffic ID `0–7`, e.g. `0` = Best Effort, `6` = Voice). |
| `0x12` | `ba_ssc` | 2 B (`u16` LE) | **BlockAck Starting Sequence Control:** Bits `0–3` = Fragment (`0`); Bits `4–15` = **Starting Sequence Number (SSN)** for bit `0` of the bitmap. |
| `0x14` | `ba_bitmap` | 8 B | **64-bit Scorecard (Little-Endian).** Bit `k` (`0–63`) is `1` if frame with Sequence Number `(SSN + k) mod 4096` was received cleanly, and `0` if it was lost and needs retransmission! |

### Hex Walkthrough (28-Byte Compressed BlockAck)

```text
0000:  94 00 00 00 aa bb cc 11  22 33 00 11 22 33 44 55   ........"3.."3DU
0010:  04 00 40 06 ff ff ff ff  ff ff fb ff               ..@.........
```

Let's decode the BlockAck payload (`0x10–0x1b`):
- `0x10–0x11` (`04 00`): `ba_ctrl = 0x0004` → Compressed Bitmap = `1`, TID = `0` (Best Effort).
- `0x12–0x13` (`40 06`): `ba_ssc = 0x0640` → `SSN = 0x0640 >> 4 = 0x64` (**Sequence Number `100`**).
- `0x14–0x1b` (`ff ff ff ff ff ff fb ff`):
  - Bytes `0–5` are `0xff` (all `1`s): Sequence numbers `100` through `147` all succeeded.
  - Byte `6` is `0xff`: Sequence numbers `148` through `155` all succeeded.
  - Byte `7` is `0xfb` (`1111 1011` in binary, bit `2` is `0`): Sequence numbers `156, 157` succeeded, **`158` (`100 + 56 + 2`) was LOST**, and `159–163` succeeded! The transmitter will immediately retransmit only Sequence `158` in the next burst.

---

## NAV, SIFS, and DIFS: How Control Frames Keep the Airwaves Orderly

To understand *why* Control frames have specific `duration` values and respond in microseconds, it helps to see the two timing mechanisms every Wi-Fi radio obeys:

1. **Physical Carrier Sense (CCA — Clear Channel Assessment):** The radio listens to RF energy on the channel before transmitting.
2. **Virtual Carrier Sense (NAV — Network Allocation Vector):** Every station maintains an internal countdown timer called the **NAV**. Whenever a station hears *any* valid frame addressed to someone else, it reads the 2-byte **`duration`** field and sets its NAV timer to that number of microseconds. While `NAV > 0`, the station is forbidden from transmitting—even if the RF channel sounds quiet!

Different frame types also use different **Interframe Spaces (IFS)** so Control frames always get priority over normal Data:
- **SIFS (Short Interframe Space, ~10 µs on 2.4 GHz, ~16 µs on 5/6 GHz):** Used *exclusively* for immediate replies—**CTS** after RTS, **ACK** after Data/Management, and **BlockAck** after an A-MPDU. Because SIFS is shorter than every other gap, no other station can jump in and steal the channel before the ACK is sent.
- **DIFS (DCF Interframe Space, ~28–50 µs) / AIFS (Arbitration IFS):** Normal Data and Management frames must wait at least a full DIFS/AIFS *plus* a random backoff slot before they are allowed to contend for the medium.

---

## CTS-to-Self vs. Full RTS/CTS

In busy captures, you will often see **CTS (`0xc4`)** frames with no matching **RTS (`0xb4`)** beforehand. That is **CTS-to-Self**:
- **How it works:** A station sends a 10-byte CTS with `addr1` (`RA`) set to **its own MAC address** at a legacy basic rate (e.g., `6 Mbps` or `11 Mbps`), with `duration` covering the upcoming high-speed HT/VHT/HE data burst.
- **Why it exists:** Legacy 802.11b/g devices cannot decode high-speed 802.11n/ac/ax preambles, so without CTS-to-Self they would think the channel is idle and transmit right on top of the burst.
- **Tradeoff:** CTS-to-Self costs half the airtime overhead of a full RTS/CTS handshake, **but** it does not solve the Hidden Node Problem (only stations near the *transmitter* hear the CTS, not stations near the *receiver*). Full RTS/CTS is still required when hidden nodes are causing collisions at the AP.

---

## Readwire UI Workflows

1. **Measure Real-World Link Health via ACKs & Retries:**
   - Filter by `wifi_fc == 0xd4` (Trail ID `5042`) alongside your Data/Management frames.
   - If you see a client or AP sending a frame multiple times with the **Retry** bit (`fc & 0x0800`) and *no* `0xd4` ACK in between, the receiver isn't hearing the transmitter (or the FCS is failing due to interference).
2. **Spot Hidden-Node Protection (RTS/CTS):**
   - Filter `5040` and `5041` (`wifi_fc == 0xb4 || wifi_fc == 0xc4`).
   - Heavy **CTS-to-Self** (`0xc4` with no preceding `0xb4` RTS) is normal in mixed 2.4 GHz environments. Heavy **RTS/CTS** pairs before small packets usually mean the AP's RTS threshold was lowered aggressively to combat hidden nodes.
3. **Diagnose Packet Drops with BlockAck Bitmaps:**
   - Filter Trail ID `5043` (`wifi_fc == 0x94`).
   - Inspect `ba_ssc` and `ba_bitmap` in the Readwire decoder. A bitmap full of `0xff` (`ff ff ff ff ff ff ff ff`) means 100% A-MPDU delivery; sparse bitmaps (`0x0f`, `0x55`, etc.) reveal bursty interference or spatial-stream drops.

---

## Troubleshooting & Common Pitfalls

- **"Why don't I see ACKs in my capture?"**
  - **Cause 1 (Hardware/Driver Filtering):** Many Wi-Fi adapters handle ACKs in firmware and drop Control frames before passing them to monitor mode unless Control frame capture is enabled.
  - **Cause 2 (PHY Rate / Distance):** An ACK may be sent at a higher MCS or lower power, or your sniffer is positioned too far from the receiver (e.g., you hear the AP's frames clearly, but miss the distant client's ACKs).
- **"Why did the receiver ignore my injected RTS?"**
  - **Cause:** `addr1` (`RA`) was set to broadcast (`ff:ff:ff:ff:ff:ff`). IEEE 802.11 strictly requires RTS `RA` to be a **unicast** address.
- **High Latency Despite Good Signal:**
  - **Cause:** Look for excessive **BlockAck** zeros or repeated **BAR (`0x84`)** frames—a single lost sub-frame in an A-MPDU forces the receiver's reordering buffer to stall until the missing sequence number is retransmitted.
