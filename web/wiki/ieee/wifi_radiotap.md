# Radiotap Header (Trail ID 5000)

The **Radiotap Header** is not transmitted over the air—it is a local metadata envelope prepended by the Wi-Fi kernel driver (`mac80211`) on **RX** (received packets) and consumed by the kernel on **TX** (injected packets).

In Readwire, `trs_lib/WiFi/Radiotap/radiotap.trs` (`id 5000`) matches whenever `link == "IEEE802_11_RADIO"`.

## Header Fields

| Field | Size | Endian | Meaning |
| :--- | :--- | :--- | :--- |
| `rt_version` | 1 B (`u8`) | Little | Always `0` for standard Radiotap. |
| `rt_pad` | 1 B (`u8`) | Little | Alignment padding, always `0`. |
| `rt_len` | 2 B (`u16`) | Little | **Total length of the Radiotap header in bytes.** RX headers are typically `26`–`56` bytes; minimal TX headers are `8` bytes. |
| `present` | 4 B (`u32`) | Little | Bitmask indicating which metadata fields follow (TSFT, Flags, Rate, Channel, dBm Signal, Antenna, etc.). Bit 31 (`0x80000000`) means another 32-bit `present` word follows. |

## Common `present` Bitmask Flags

| Bit | Mask | Field | Description |
| :--- | :--- | :--- | :--- |
| `0` | `0x00000001` | `TSFT` (8 B) | Microsecond hardware MAC timer when the frame arrived. |
| `1` | `0x00000002` | `Flags` (1 B) | Bit `0x10` (`RADIOTAP_F_FCS`) means the captured frame ends with a **4-byte 802.11 FCS (CRC-32)**. |
| `2` | `0x00000004` | `Rate` (1 B) | Data rate in `500 kbps` units (e.g. `0x02` = 1 Mbps, `0x0c` = 6 Mbps). |
| `3` | `0x00000008` | `Channel` (4 B) | Center frequency in MHz (`2412` = Ch 1) + channel flags. |
| `5` | `0x00000020` | `Antenna Signal` (1 B, `i8`) | Received signal strength in `dBm` (e.g. `-21 dBm` nearby, `-95 dBm` distant). |
| `15` | `0x00008000` | `TX Flags` (2 B) | Used on TX/loopback (e.g. `NOACK` / `0x0008`). |

## How Readwire Handles TX vs. RX Radiotap

- **On RX (`Edit & Send`):** If you right-click a captured `38`-byte-Radiotap packet and click **Edit & Send**, Readwire automatically resets `rt_len = 8` and `rt_present = 0x00000000` so you don't accidentally send an RX-formatted header to `mac80211` TX.
- **On RX (`RADIOTAP_F_FCS`):** When `Flags & 0x10` is set, Trail's `radiotap_effective_len()` automatically strips the trailing 4-byte FCS before parsing Information Elements so the final IE never overflows into the CRC bytes.
