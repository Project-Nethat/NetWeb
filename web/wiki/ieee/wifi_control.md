# 802.11 Control Frames: RTS, CTS, ACK & BlockAck (Trail IDs 5040–5043)

**Control Frames (`fc_type == 1`)** coordinate airtime and confirm delivery on the airwaves. Notice that Control frames have **no `addr3` or `seq_ctrl`**—they are ultra-short so they waste as little airtime as possible.

## 1. RTS — Request to Send (`0xb4`, id 5040)

Sent before a large data burst to reserve the channel and solve the hidden-node problem.

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `fc` | 2 B | `0x00b4` (Control, Subtype `11`). |
| `duration` | 2 B | Microseconds requested for `CTS + Data + ACK` (e.g. `314` us). |
| `addr1` (`RA`) | 6 B | **Receiver Address — MUST be a unicast AP/STA MAC.** Broadcast RTS (`ff:ff:ff:ff:ff:ff`) is ignored per IEEE 802.11! |
| `ta` (`TA`) | 6 B | Transmitter Address (the station requesting airtime). |

## 2. CTS — Clear to Send (`0xc4`, id 5041)

Reply to an RTS (or sent solo as "CTS-to-Self"), telling all nearby stations to stay quiet for `duration` microseconds.

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `fc` | 2 B | `0x00c4` (Control, Subtype `12`). |
| `duration` | 2 B | Remaining NAV reservation time in microseconds. |
| `addr1` (`RA`) | 6 B | Copied from the RTS's `TA` (or own MAC for CTS-to-Self). |

## 3. ACK — Acknowledgment (`0xd4`, id 5042)

Sent `1 SIFS` (~10 us) after every unicast Data/Management frame arrives with a valid FCS.

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `fc` | 2 B | `0x00d4` (Control, Subtype `13`). |
| `duration` | 2 B | `0` (unless more fragments follow). |
| `addr1` (`RA`) | 6 B | Original transmitter's MAC. |

## 4. BlockAck (`0x94`, id 5043)

Acknowledges up to 64 aggregated A-MPDU frames in one receipt using an 8-byte `ba_bitmap` starting at `ba_ssc`.
