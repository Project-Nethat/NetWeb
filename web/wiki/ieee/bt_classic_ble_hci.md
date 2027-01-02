# Bluetooth Classic (BR/EDR), BLE & HCI Framing

## 1. Bluetooth Low Energy (BLE) Link-Layer Packet

Every BLE over-the-air packet on 1M/2M PHY follows this layout:

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `Preamble` | 1–2 B | Alternating `01010101` / `10101010` for receiver clock sync. |
| `Access Address` | 4 B | `0x8E89BED6` on all 3 **Advertising Channels (37, 38, 39)**; unique random 32-bit connection ID on **Data Channels (0–36)**. |
| `PDU Header` | 2 B | Advertising PDU type (`ADV_IND`, `ADV_NONCONN_IND`, `SCAN_REQ`, `SCAN_RSP`, `CONNECT_IND`) + TxAdd/RxAdd (public vs random MAC) + Length. |
| `Payload` | 0–255 B | Advertiser MAC (`AdvA`, 6 B) + AD Structures (`[Len][AD Type][Data]`, e.g. `0x09` Complete Local Name, `0xFF` Manufacturer Data). |
| `CRC` | 3 B | 24-bit CRC initialized from `CRCInit`. |

## 2. Upper BLE Stack: L2CAP, ATT & GATT

- **L2CAP:** Multiplexes logical channels (`CID 0x0004` = ATT, `0x0005` = L2CAP Signaling, `0x0006` = SMP pairing).
- **ATT (Attribute Protocol):** Simple client-server key/value table (`Read Request`, `Write Command`, `Handle Value Notification`).
- **GATT:** Organizes ATT attributes into **Services** and **Characteristics** identified by 16-bit or 128-bit UUIDs.

## 3. Linux HCI H4 Framing (`hci0`)

On Linux, `libpcap` captures HCI H4 packets with a 1-byte packet indicator:

| H4 Type | Value | Meaning |
| :--- | :--- | :--- |
| `HCI_COMMAND` | `0x01` | Host → Controller command (`OGF`/`OCF` opcode + param len). |
| `HCI_ACL_DATA` | `0x02` | Bidirectional L2CAP/ATT/GATT data (`Handle + PB/BC flags + Len`). |
| `HCI_SCO_DATA` | `0x03` | Synchronous voice/audio data. |
| `HCI_EVENT` | `0x04` | Controller → Host event (`Event Code`, e.g. `0x3E` LE Meta Event for BLE scans). |
