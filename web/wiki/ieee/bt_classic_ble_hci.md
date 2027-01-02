# Bluetooth Classic (BR/EDR), BLE & HCI Framing

When you open a Bluetooth capture in Readwire, you are usually looking at one of two very different layers of the stack:
1. **Over-the-air BLE Link-Layer packets** (captured by an nRF52840 or Ubertooth sniffer), where you see raw `Access Address`, `PDU Header`, `AdvA`, `AD Structures`, and `CRC`.
2. **Linux HCI H4 packets** (captured from `hci0` / `bluetooth0`), where the Linux kernel (`BlueZ`) and your Bluetooth radio chip exchange `HCI_COMMAND`, `HCI_EVENT`, `HCI_ACL_DATA`, and `HCI_SCO_DATA` frames—carrying **L2CAP**, **ATT**, **GATT**, and **SMP** inside.

Understanding both the **over-the-air BLE frame** and the **host-side HCI H4 framing** gives you end-to-end visibility from the 2.4 GHz radio wave all the way up to a smartwatch's Heart Rate characteristic.

---

## Everyday Intuition: The Bulletin Board & The USB Messenger

* **Over-the-Air BLE:** Imagine a fitness tracker standing in a park holding up a small signboard every 500 ms on Channels 37, 38, and 39: *"My MAC is `DE:AD:BE:EF:01:02`, my name is `Polar H10`, and I support Heart Rate (`0x180D`)."* That is an **Advertising PDU (`ADV_IND`)**. When your phone taps it on the shoulder (`CONNECT_IND`), both devices agree on a secret hopping schedule and move onto Data Channels `0–36` to trade **GATT** key/value records.
* **Linux HCI H4 (`hci0`):** Now imagine your laptop's CPU talking to its internal Bluetooth M.2/USB radio card over a serial wire. The CPU cannot magically speak RF—instead, it sends numbered envelopes (**H4 Packet Type**):
  * `0x01` (**Command**): *"Hey radio, start scanning for BLE devices!"*
  * `0x04` (**Event**): *"Hey CPU, I just heard `Polar H10` at `-58 dBm`!"*
  * `0x02` (**ACL Data**): *"Hey radio, send this GATT Read Request to Connection Handle `0x0040`."*

---

## 1. Bluetooth Low Energy (BLE) Link-Layer Packet

Every BLE over-the-air packet on the 1M PHY (or 2M PHY) follows the exact same physical frame layout, transmitted **LSB-first** and **Little-Endian**:

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `Preamble` | 1 B (1M) / 2 B (2M) | Alternating `01010101` (`0x55`) or `10101010` (`0xAA`) bit pattern matching the first bit of `Access Address` for receiver clock sync. |
| `Access Address` | 4 B (`u32`, Little) | **`0x8E89BED6`** (`d6 be 89 8e` on the wire!) on all 3 **Advertising Channels (`37, 38, 39`)**; a unique pseudo-random 32-bit connection ID on **Data Channels (`0–36`)**. |
| `PDU Header` | 2 B | Advertising or Data Channel PDU header (PDU Type, flags, and payload length). |
| `Payload` | 0–255 B | For Advertising: 6 B `AdvA` + `AD Structures`. For Data: L2CAP frame (or LL Control PDU). |
| `CRC` | 3 B (24-bit) | 24-bit CRC computed over PDU Header + Payload, initialized with `0x555555` (Advertising) or `CRCInit` from `CONNECT_IND` (Data). |

### Decoding the 2-Byte Advertising PDU Header

On Channels `37`, `38`, and `39` (`Access Address == 0x8E89BED6`), the 2-byte `PDU Header` has this exact bit layout:

```text
Byte 0:  [ RFU (1b) | ChSel (1b) | TxAdd (1b) | RxAdd (1b) | PDU Type (4b) ]
Byte 1:  [ RFU (2b) | Length (6 bits: 0–37 in BLE 4.x, 0–255 in BLE 5.x)   ]
```

* **`PDU Type` (low 4 bits of Byte 0):**
  * `0x0` (`ADV_IND`): Connectable, scannable undirected advertising (most common peripheral beacon).
  * `0x1` (`ADV_DIRECT_IND`): Fast reconnect directed at one specific peer MAC.
  * `0x2` (`ADV_NONCONN_IND`): Non-connectable broadcast-only beacon (iBeacon, Eddystone, AirTag).
  * `0x3` (`SCAN_REQ`): Central asks Advertiser for extra `SCAN_RSP` data.
  * `0x4` (`SCAN_RSP`): Advertiser's reply with extra name/UUIDs that didn't fit in `ADV_IND`.
  * `0x5` (`CONNECT_IND`): Central initiates a connection! Contains `AA` (new Access Address), `CRCInit`, `HopInterval`, `HopIncrement`, and `ChannelMap`.
  * `0x6` (`ADV_SCAN_IND`): Scannable, non-connectable advertising.
* **`TxAdd` (bit 6 of Byte 0):** `0` = `AdvA` is a **Public** IEEE MAC; `1` = `AdvA` is a **Random** MAC.

### Advertising Data (`AD Structures`)

Inside `ADV_IND` / `SCAN_RSP` right after the 6-byte `AdvA`, data is packed as **Length-Type-Value** tuples:

| AD Type | Name | Example Meaning |
| :--- | :--- | :--- |
| `0x01` | **Flags** | `0x06` = LE General Discoverable Mode + BR/EDR Not Supported. |
| `0x02` / `0x03` | **16-bit Service UUIDs** | `0x180D` (Heart Rate), `0x180F` (Battery), `0xFEAA` (Eddystone). |
| `0x08` / `0x09` | **Short / Complete Local Name** | UTF-8 device name (e.g., `"Readwire-Tag"`). |
| `0x0A` | **TX Power Level** | Signed 8-bit dBm transmit power for distance estimation. |
| `0xFF` | **Manufacturer Specific Data** | 2-byte Little-Endian Company ID (`0x004C` = Apple, `0x0006` = Microsoft) + custom payload. |

---

## 2. Upper BLE Stack: L2CAP, ATT, GATT & SMP

Once a BLE connection is established (either over-the-air on Data Channels or via `HCI_ACL_DATA` on `hci0`), all application data rides inside a tiny **4-byte L2CAP header**:
* **Bytes `0–1` (`Length`, Little-Endian `u16`):** Payload length.
* **Bytes `2–3` (`CID`, Channel ID, Little-Endian `u16`):**
  * `0x0004` = **ATT (Attribute Protocol)** — carries all GATT reads, writes, and notifications.
  * `0x0005` = **L2CAP Signaling** — connection parameter updates (`Min/Max Interval`, `Latency`, `Timeout`).
  * `0x0006` = **SMP (Security Manager Protocol)** — BLE pairing, Just Works / Passkey / Numeric Comparison, and LTK/IRK distribution.

### ATT & GATT in Plain English

**ATT** treats the peripheral like a flat spreadsheet of numbered rows (`Handle = 0x0001 .. 0xFFFF`), each storing a `UUID` (what it is) and a `Value` (raw bytes). **GATT** simply groups those rows into **Services** (`0x2800`), **Characteristics** (`0x2803`), and **Descriptors** (`0x2902` CCCD—the switch you write `0x0001` to in order to enable Notifications!).

Common ATT Opcodes you will see in Readwire:
* `0x02` / `0x03`: `Exchange MTU Request / Response` (negotiates max ATT payload up to 517 bytes).
* `0x0A` / `0x0B`: `Read Request / Response` (read a single attribute handle).
* `0x12` / `0x13`: `Write Request / Response` (reliable write with ACK).
* `0x52`: `Write Command` (unacknowledged fast write).
* `0x1B`: `Handle Value Notification` (peripheral pushes live sensor updates without polling).

---

## 3. Linux HCI H4 Framing (`hci0`)

On Linux, `libpcap` (`DLT_BLUETOOTH_HCI_H4_WITH_PHDR`) prepends a 4-byte pseudo-header (`direction`: `0x00000000` Sent / `0x00000001` Received) followed by the **1-byte HCI H4 Packet Indicator**:

| H4 Type | Byte | Direction | Header Format After H4 Byte |
| :--- | :--- | :--- | :--- |
| `HCI_COMMAND` | `0x01` | Host → Controller | `Opcode` (2 B LE: `OCF` 10b + `OGF` 6b) + `Param Len` (1 B) + Params. |
| `HCI_ACL_DATA` | `0x02` | Bidirectional | `Handle & Flags` (2 B LE: 12b Handle + 2b PB + 2b BC) + `Data Total Len` (2 B LE) + L2CAP. |
| `HCI_SCO_DATA` | `0x03` | Bidirectional | `Handle & Status` (2 B LE) + `Data Total Len` (1 B) + Voice audio. |
| `HCI_EVENT` | `0x04` | Controller → Host | `Event Code` (1 B) + `Param Total Len` (1 B) + Event Params. |
| `HCI_ISO_DATA` | `0x05` | Bidirectional | BLE Audio (LC3) Isochronous Data (Bluetooth 5.2+). |

### Key `HCI_EVENT` Codes (`0x04`) to Recognize

* `0x0E` (**Command Complete**): Controller confirms an `HCI_COMMAND` finished and returns status (`0x00` = Success).
* `0x0F` (**Command Status**): Controller accepted an async command (e.g., `LE Create Connection`).
* `0x13` (**Number of Completed Packets**): Flow-control ACK for ACL buffers.
* `0x3E` (**LE Meta Event**): Wrapper for all BLE controller events! Byte 0 of params is the **Subevent Code**:
  * `0x01` = `LE Connection Complete`
  * `0x02` = `LE Advertising Report` (every BLE beacon heard during a scan!)
  * `0x0A` = `LE Enhanced Connection Complete`
  * `0x0D` = `LE Extended Advertising Report` (BLE 5.x)

---

## Byte-by-Byte Hex Walkthrough: HCI ACL → L2CAP → ATT Notification

Suppose a BLE Heart Rate strap connected on `Handle = 0x0040` sends a live Heart Rate Measurement (`74 bpm`) to your Linux laptop over `hci0`. Here are the raw HCI H4 bytes (after the 4-byte direction phdr `00 00 00 01`):

```text
Offset  00 01 02 03 04 05 06 07 08 09 0a 0b
0x0000  02 40 20 08 00 04 00 04 00 1b 12 00 00 4a
```

Wait—let's count carefully! Payload is `04 00 04 00` (4 B L2CAP? No, 4 B L2CAP header + 4 B ATT = 8 B total!). Let's verify every single byte:

1. **`0x00` (`02`):** H4 Packet Type = **`0x02` (`HCI_ACL_DATA`)**.
2. **`0x01–0x02` (`40 20`):** Little-Endian `u16` = `0x2040`:
   * Bottom 12 bits (`0x040`) = **`Connection Handle = 0x0040`**.
   * Top 4 bits (`0x2`) = `PB Flag = 10b` (First automatically flushable packet), `BC Flag = 00b` (Point-to-point).
3. **`0x03–0x04` (`08 00`):** Little-Endian `u16` = `0x0008` (**8 bytes** of ACL payload follow).
4. **`0x05–0x06` (`04 00`):** L2CAP `Length` = `0x0004` (**4 bytes** of ATT PDU follow).
5. **`0x07–0x08` (`04 00`):** L2CAP `CID` = `0x0004` (**ATT — Attribute Protocol**).
6. **`0x09` (`1b`):** ATT Opcode = `0x1B` (**Handle Value Notification**).
7. **`0x0a–0x0b` (`12 00`):** ATT Attribute Handle (Little-Endian) = **`0x0012`** (Heart Rate Measurement characteristic value).
8. **`0x0c–0x0d` (`00 4a`):** Characteristic Value:
   * `0x00` = Heart Rate Flags (`UINT8` format, no RR-interval).
   * `0x4a` = `74` decimal → **74 BPM**!

*(Notice how `0x00..0x0d` is 14 bytes total: 1 B H4 + 4 B ACL + 4 B L2CAP + 5 B ATT!)*

---

## Readwire UI Workflows

1. **Inspecting BLE Advertising Beacons (`hci0`):**
   * Capture on `hci0` / `bluetooth0` while running `bluetoothctl scan on`.
   * Filter for `bthci_evt.code == 0x3e` (LE Meta Event) and inspect `LE Advertising Report` to see `AdvA`, `RSSI`, and `AD Structures` (Device Name, Manufacturer Data).
2. **Debugging GATT Reads/Writes & Notifications:**
   * Filter for `btatt` (or `btl2cap.cid == 0x0004`).
   * Look for `Exchange MTU Request` (`0x02`) to verify negotiated payload size, then trace `Write Request` (`0x12`) to CCCD handles (`0x0001` to enable notifications) followed by `Handle Value Notification` (`0x1B`).
3. **Decoding Over-the-Air BLE (`DLT_BLUETOOTH_LE_LL`):**
   * Open an nRF52840 PCAP in Readwire.
   * Filter `btle.access_address == 0x8e89bed6` to see all Advertising Channel (`37/38/39`) traffic, or filter by the connection's unique `Access Address` after `CONNECT_IND`.

---

## Troubleshooting Bluetooth Classic, BLE & HCI

| Symptom | Root Cause | Diagnostic & Fix |
| :--- | :--- | :--- |
| **`HCI_EVENT` `0x05` (Disconnection Complete) with Reason `0x08` (Connection Timeout)** | Link supervision timeout expired—peripheral moved out of range, battery died, or RF interference blocked consecutive connection events. | Check `Supervision Timeout` in `CONNECT_IND` / `LE Connection Complete` and look for RSSI drops prior to disconnect. |
| **GATT Write fails with ATT Error `0x05` (Insufficient Authentication) or `0x0F` (Insufficient Encryption)** | Client tried to access a protected characteristic before completing **SMP Pairing** / enabling link encryption. | Filter for `btsmp` and verify `Pairing Request` / `Pairing Response` and `HCI_LE_Start_Encryption` succeeded. |
| **GATT Notifications never arrive even though device is connected** | Client forgot to write `0x01 0x00` to the characteristic's **CCCD (`0x2902`)** descriptor. | Filter `btatt.opcode == 0x12` and verify a `Write Request` to the CCCD handle returned `Write Response` (`0x13`). |
| **Large GATT payloads truncated at 20 bytes** | Default BLE 4.0 **ATT_MTU = 23** (20 bytes payload + 3 bytes ATT header) was never upgraded. | Ensure the Central sends `Exchange MTU Request` (`0x02`) after connecting (e.g., requesting MTU `247` or `517`). |


---

## 4. Bluetooth Classic (BR/EDR) Protocols Over HCI

While BLE dominates IoT and wearables, **Bluetooth Classic** still carries almost all wireless headphones, car infotainment systems, and legacy serial devices. Over `hci0`, Bluetooth Classic traffic uses the exact same `HCI_COMMAND` (`0x01`), `HCI_ACL_DATA` (`0x02`), `HCI_SCO_DATA` (`0x03`), and `HCI_EVENT` (`0x04`) transport, but with different upper-layer protocols riding inside `HCI_ACL_DATA`:

| L2CAP PSM (Protocol/Service Multiplexer) | Protocol | Purpose |
| :--- | :--- | :--- |
| `0x0001` | **SDP (Service Discovery Protocol)** | Queries what profiles a Classic device supports (e.g., A2DP Sink, HFP, Serial Port) and which RFCOMM channel or PSM each uses. |
| `0x0003` | **RFCOMM** | Emulates an RS-232 serial port over L2CAP; carries **HFP** (Hands-Free AT commands), **SPP**, and **PBAP** (Phonebook). |
| `0x0011` / `0x0013` | **HID Control / Interrupt** | Classic Bluetooth keyboards, mice, and game controllers. |
| `0x0017` | **AVCTP (AVRCP)** | Media playback controls (Play, Pause, Next Track, Volume). |
| `0x0019` | **AVDTP (A2DP)** | Negotiates audio codecs (**SBC**, **AAC**, **aptX**, **LDAC**) and streams high-bitrate stereo music frames over L2CAP. |

---

## 5. Byte-by-Byte Hex Walkthrough: Over-the-Air BLE `ADV_IND`

To complement our `hci0` ACL walkthrough above, let's decode a real **over-the-air BLE Advertising packet** (`ADV_IND`) captured on Channel `37` (`2402 MHz`) from a device named `"NetHat"` with MAC `11:22:33:44:55:66`:

```text
Offset  00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f
0x0000  d6 be 89 8e 40 11 66 55 44 33 22 11 02 01 06 07
0x0010  09 4e 65 74 48 61 74 aa bb cc
```

Let's trace every byte from `Access Address` to `CRC`:

1. **`0x00–0x03` (`d6 be 89 8e`):** `Access Address` (Little-Endian) = **`0x8E89BED6`** (standard Advertising Channel Access Address).
2. **`0x04` (`40`):** `PDU Header` Byte 0 (`0100 0000` binary):
   * Low 4 bits (`0000`) = **`PDU Type = 0x0` (`ADV_IND`)**.
   * Bit 6 (`TxAdd = 1`) = `AdvA` is a **Random** address.
3. **`0x05` (`11`):** `PDU Header` Byte 1 = `0x11` (`17` decimal) → **17 bytes** of Advertising Payload follow (`6` B `AdvA` + `11` B `AD Structures`).
4. **`0x06–0x0b` (`66 55 44 33 22 11`):** `AdvA` (Little-Endian!) → reversed into standard notation: **`11:22:33:44:55:66`**.
5. **`0x0c–0x0e` (`02 01 06`):** AD Structure #1:
   * `02` = Length 2, `01` = AD Type **Flags**, `06` = LE General Discoverable + BR/EDR Not Supported.
6. **`0x0f–0x16` (`07 09 4e 65 74 48 61 74`):** AD Structure #2:
   * `07` = Length 7, `09` = AD Type **Complete Local Name**, `4e 65 74 48 61 74` = `"NetHat"`.
7. **`0x17–0x19` (`aa bb cc`):** 3-byte (24-bit) **CRC**.

---

## Decrypting BLE Traffic in Readwire (SMP Pairing)

If you capture an encrypted BLE connection over the air, payload bytes after `LL_START_ENC_REQ` (`0x05`) are encrypted with **AES-CCM-128** using the **LTK (Long Term Key)** and a 39-bit packet counter.
* **Legacy Pairing (Just Works / 6-digit Passkey):** Vulnerable to passive sniffing if you capture the `Pairing Request`, `Pairing Response`, `Pairing Confirm`, and `Pairing Random` packets—from those, the **TK** and **STK** can be derived offline.
* **LE Secure Connections (ECDH P-256):** Uses Elliptic Curve Diffie-Hellman so passive sniffers cannot derive the LTK without extracting it from the host (`btmon` / Linux `/var/lib/bluetooth/<adapter>/<peer>/info` `LongTermKey`).


---

## 6. Understanding BLE Connection Timing: `CONNECT_IND` Parameters

When a Central (phone or laptop) decides to connect to an Advertising Peripheral, it sends a **`CONNECT_IND`** (`PDU Type = 0x5`) on Channel `37`, `38`, or `39` containing the entire blueprint for the upcoming frequency-hopping connection:

| Field in `CONNECT_IND` | Size | Meaning |
| :--- | :--- | :--- |
| `InitA` | 6 B | Central's MAC address (initiator). |
| `AdvA` | 6 B | Peripheral's MAC address (advertiser). |
| `AA` | 4 B | Newly chosen random 32-bit **Access Address** used on all Data Channels (`0–36`). |
| `CRCInit` | 3 B | 24-bit seed for the connection's CRC calculation. |
| `WinSize` / `WinOffset` | 1 B + 2 B | Exact timing window (in `1.25 ms` units) when the very first Data Channel packet will occur. |
| `Interval` | 2 B | **Connection Interval** (`N × 1.25 ms`, from `7.5 ms` to `4.0 s`). Both radios wake up once per interval to exchange packets. |
| `Latency` | 2 B | **Peripheral Latency:** How many consecutive connection intervals the sensor is allowed to sleep through if it has no new data to send (huge battery saver!). |
| `Timeout` | 2 B | **Supervision Timeout** (`N × 10 ms`, e.g., `200 = 2.0 s`). If no valid packet is heard for this duration, both sides drop the link (`Reason 0x08`). |
| `ChM` | 5 B (37 bits) | **Channel Map:** Bitmask of which Data Channels (`0–36`) are active vs. blacklisted due to Wi-Fi interference (**Adaptive Frequency Hopping**). |
| `Hop` & `SCA` | 1 B | **Hop Increment** (`5–16`) for the Channel Selection Algorithm + Sleep Clock Accuracy. |

In Readwire, inspecting `CONNECT_IND` (or `LE Connection Complete` in `hci0`) immediately tells you whether a sluggish BLE device is using a slow `Connection Interval` (e.g., `100 ms` vs. `15 ms`) or an aggressive `Supervision Timeout` that drops connections in noisy RF environments.
