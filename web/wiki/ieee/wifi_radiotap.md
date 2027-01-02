# Radiotap Header (Trail ID 5000)

When you capture Wi-Fi packets in monitor mode (`mon0`), the very first bytes of every packet are **not** part of the IEEE 802.11 standard. Instead, they belong to a **Radiotap Header**—a local metadata envelope prepended by the Linux Wi-Fi kernel driver (`mac80211`) when receiving frames (**RX**), and read by the kernel when you inject frames (**TX**).

In Readwire, `trs_lib/WiFi/Radiotap/radiotap.trs` (`protocol Radiotap`, **`id 5000`**) automatically activates whenever `link == "IEEE802_11_RADIO"`. It parses the Radiotap header, jumps straight to the 802.11 MAC header (`seek rt_len`), decodes `fc`, `duration`, `addr1`–`addr3`, and `seq_ctrl`, and chains into the specific 802.11 Management, Control, Data, or EAPOL dissector.

---

## Everyday Intuition: The Postmark on a Letter

Think of a physical letter arriving at your house:

- The **letter and envelope** are the IEEE 802.11 frame that actually flew through the air.
- The **ink postmark** stamped on the corner by your local post office—*"Arrived at 10:42:05.123456 AM, Channel 6, Signal -42 dBm, Rate 6 Mbps"*—was **never transmitted over the air** by the sender. Your local Wi-Fi card measured those physical radio properties the instant the packet hit its antenna, and `mac80211` stapled them onto the front of the packet before handing it to Readwire.

On the flip side, when you **inject** a packet (`TX`), you staple a tiny 8-byte Radiotap instruction slip onto the front telling the kernel: *"Here is my raw 802.11 frame—please transmit it as-is."*

---

## Radiotap Header Structure

Every Radiotap header starts with a **fixed 8-byte base header**, followed by optional extended `present` bitmasks and a variable list of physical-layer fields. All multi-byte integers in Radiotap are **little-endian**.

### 1. Fixed Base Header (8 Bytes)

| Offset | Field | Size | Endian | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `rt_version` | 1 B (`u8`) | Little | Always `0` for standard Radiotap. |
| `0x01` | `rt_pad` | 1 B (`u8`) | Little | Alignment padding, always `0`. |
| `0x02` | `rt_len` | 2 B (`u16`) | Little | **Total length of the entire Radiotap header in bytes.** RX headers are typically `26`–`56` bytes; minimal TX headers are `8` bytes. |
| `0x04` | `present` | 4 B (`u32`) | Little | Bitmask indicating which metadata fields follow. **Bit `31` (`0x80000000`)** means another 32-bit `present` word immediately follows (used for multi-antenna / MIMO / 802.11ax cards). |

### 2. Extended `present` Bitmasks (Bit `31` Chaining)

Modern MIMO Wi-Fi cards often report per-antenna signal strength (`Antenna 0: -32 dBm`, `Antenna 1: -36 dBm`). Because Radiotap only has one bit per field in the first `present` word, `mac80211` sets **bit `31` (`0x80000000`)** in `present[0]` and appends a second 4-byte `present[1]` word (and even `present[2]`) before any metadata fields begin. Every `present` word with bit `31` set means *"keep reading 4 more bytes of `present` flags."*

> **Why `seek rt_len` in Trail `5000` is so clean:**
> Different Wi-Fi chipsets (Intel `iwlwifi`, Atheros `ath9k`, Realtek `rtl88xxau`, MediaTek `mt76`) include different sets of Radiotap fields and different numbers of extended `present` words. Because `rt_len` always states the exact byte offset where the 802.11 MAC header begins, `seek rt_len` in `radiotap.trs` jumps cleanly over *any* driver's Radiotap header without hardcoding a length.

---

## Common `present` Bitmask Flags & Natural Alignment

Radiotap fields appear **in ascending bit order** of the `present` bitmask, and every field must be **naturally aligned** relative to the start of the Radiotap header (`offset 0`):

- 8-byte fields (`TSFT`) must start at an offset divisible by `8` (`0, 8, 16, 24...`).
- 4-byte fields (`A-MPDU Status`) align to `4` bytes; `Channel` (`u16` freq + `u16` flags) aligns to `2` bytes.
- 2-byte fields (`FHSS`, `Lock Quality`, `RX Flags`, `TX Flags`) align to even offsets (`0, 2, 4, 6...`).
- 1-byte fields (`Flags`, `Rate`, `Antenna Signal`, `Antenna`) need no padding.

| Bit | Mask | Field | Size (Align) | Description |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `0x00000001` | `TSFT` | 8 B (`8`) | 64-bit microsecond hardware MAC timer when the first bit of the MPDU arrived. |
| `1` | `0x00000002` | `Flags` | 1 B (`1`) | Frame flags. **`0x10` (`RADIOTAP_F_FCS`)** means the frame ends with a **4-byte 802.11 FCS (CRC-32)**; `0x40` (`BADFCS`) means the CRC failed! |
| `2` | `0x00000004` | `Rate` | 1 B (`1`) | Legacy data rate in `500 kbps` units (e.g., `0x02` = 1 Mbps, `0x0c` = 6 Mbps, `0x6c` = 54 Mbps). |
| `3` | `0x00000008` | `Channel` | 4 B (`2`) | `u16` center frequency in MHz (`2412` = Ch 1, `5180` = Ch 36) + `u16` channel flags (`0x0080` = 2 GHz, `0x0100` = 5 GHz, `0x0020` = CCK, `0x0040` = OFDM). |
| `5` | `0x00000020` | `Antenna Signal` | 1 B (`1`, `i8`) | Received signal strength in **dBm** (signed 8-bit two's complement: `0xeb` = `-21 dBm` very close, `0xa1` = `-95 dBm` very weak). |
| `6` | `0x00000040` | `Antenna Noise` | 1 B (`1`, `i8`) | RF noise floor in **dBm** (signed 8-bit, e.g., `-95 dBm`). |
| `11` | `0x00000800` | `Antenna` | 1 B (`1`, `u8`) | Zero-based index of the antenna that received this frame (`0`, `1`, etc.). |
| `14` | `0x00004000` | `RX Flags` | 2 B (`2`, `u16`) | Receive flags (e.g., PLCP CRC error). |
| `15` | `0x00008000` | `TX Flags` | 2 B (`2`, `u16`) | Used on TX/loopback (`0x0008` = `NOACK`, do not wait for an 802.11 ACK). |
| `19` | `0x00080000` | `MCS` | 3 B (`1`) | 802.11n (HT) modulation, bandwidth, and guard interval info. |
| `20` | `0x00100000` | `A-MPDU Status` | 8 B (`4`) | 802.11n/ac frame aggregation reference number and flags. |
| `21` | `0x00200000` | `VHT` | 12 B (`2`) | 802.11ac (Wi-Fi 5) bandwidth, spatial streams, and coding. |
| `23` | `0x00800000` | `HE` | 12 B (`2`) | 802.11ax (Wi-Fi 6) high-efficiency physical metadata. |
| `31` | `0x80000000` | `Ext` | 4 B (`4`) | **Extended present bitmask** follows immediately after this word. |

### Quick Reference: Legacy `Rate` Byte Values & `dBm` Signal

| `Rate` Hex | Speed | Modulation | `Signal` Hex (`i8`) | `dBm` | Link Quality |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `0x02` | `1 Mbps` | CCK (802.11b) | `0xeb` (`235 - 256`) | `-21 dBm` | Right next to antenna |
| `0x04` | `2 Mbps` | CCK (802.11b) | `0xd8` (`216 - 256`) | `-40 dBm` | Very strong (same room) |
| `0x0c` | `6 Mbps` | OFDM (802.11a/g) | `0xc4` (`196 - 256`) | `-60 dBm` | Good, reliable link |
| `0x18` | `12 Mbps` | OFDM (802.11a/g) | `0xb0` (`176 - 256`) | `-80 dBm` | Weak / edge of range |
| `0x6c` | `54 Mbps` | OFDM (802.11a/g) | `0xa1` (`161 - 256`) | `-95 dBm` | Barely above noise floor |

---

## How `radiotap.trs` (`id 5000`) Works Under the Hood

In `trs_lib/WiFi/Radiotap/radiotap.trs`, Trail processes every monitor-mode packet in four steps:

1. **Match DLT:** `when link == "IEEE802_11_RADIO"` triggers `id 5000` as the root protocol.
2. **Parse Base Header & Jump:** Reads `rt_version`, `rt_pad`, `rt_len`, and `present`, then executes `seek rt_len` to position the cursor at byte `0` of the 802.11 MAC header.
3. **Decode `IEEE 802.11` Group:** Extracts `fc` (`u16`), `fc_type` (`bits(fc, 2, 2)`), `fc_subtype` (`bits(fc, 4, 4)`), `wifi_fc` (`expr(fc & 0x00fc)`), `duration`, and `addr1`. If `fc_type != 1` (not a short Control frame), it checks `avail >= 12` and reads `addr2`, `addr3`, and `seq_ctrl`.
4. **Chain to Next Dissector:**
   - **Management (`fc_type == 0`) / Control (`fc_type == 1`):** Chains via `next wifi_fc = wifi_fc` (e.g., `0x80` → Beacon `5010`, `0x40` → Probe Req `5020`, `0x50` → Probe Resp `5021`, `0xc0` → Deauth `5031`).
   - **Data (`fc_type == 2`):** If `fc_subtype == 8` (QoS Data), reads the 2-byte `qos_ctrl` field. Then it checks `if bytes[0, 8] == "aa aa 03 00 00 00 88 8e"`—if matched, it skips those 8 LLC/SNAP bytes and chains straight into **EAPOL (`ethertype = 0x888e`, Trail ID `4000`)**!

---

## Byte-by-Byte Hex Walkthrough: RX vs. TX Radiotap

### Case A: A Typical 26-Byte RX Radiotap Header

Suppose your Wi-Fi card captures a 1 Mbps Beacon on Channel 1 (`2412 MHz`) with a strong `-35 dBm` signal and includes the 4-byte trailing FCS (`Flags = 0x10`). Let's decode every single byte:

```text
Offset  Hex Bytes                Field             Decoded Value
------  -----------------------  ----------------  --------------------------------------------
0x0000  00                       rt_version        0
0x0001  00                       rt_pad            0
0x0002  1a 00                    rt_len            0x001a = 26 bytes (802.11 header starts at 0x1a)
0x0004  2f 40 00 00              present           0x0000402f:
                                                   - Bit 0  (0x0001): TSFT
                                                   - Bit 1  (0x0002): Flags
                                                   - Bit 2  (0x0004): Rate
                                                   - Bit 3  (0x0008): Channel
                                                   - Bit 5  (0x0020): Antenna Signal
                                                   - Bit 14 (0x4000): RX Flags
0x0008  90 32 14 00 00 00 00 00  TSFT              8-byte microsecond MAC timer (aligned at 8)
0x0010  10                       Flags             0x10 = RADIOTAP_F_FCS (4-byte CRC at end)
0x0011  02                       Rate              0x02 * 500 kbps = 1.0 Mbps
0x0012  6c 09 a0 00              Channel           0x096c = 2412 MHz (Ch 1); flags 0x00a0 (2 GHz + CCK)
0x0016  dd                       Antenna Signal    0xdd (signed i8) = -35 dBm
0x0017  00                       (Alignment pad)   1 byte pad so 2-byte RX Flags aligns at 0x18!
0x0018  00 00                    RX Flags          0x0000
0x001a  80 00 ...                802.11 Header     Starts cleanly at offset rt_len (26 = 0x1a)
```

Look closely at offset `0x0017`: even though `Antenna Signal` is 1 byte (`0x16`), `RX Flags` is a 2-byte `u16` and **must** start on an even offset (`0x18`), so the kernel inserts 1 byte of padding (`0x00`) at `0x0017`. That brings the total to `26` bytes (`0x1a`).

### Case B: Minimal 8-Byte TX Radiotap Header

When injecting a frame in Readwire, you do **not** want to send TSFT, Signal Strength, or RX Flags to the kernel. You send the smallest valid Radiotap header possible:

```text
Offset  Hex Bytes                Field             Decoded Value
------  -----------------------  ----------------  --------------------------------------------
0x0000  00                       rt_version        0
0x0001  00                       rt_pad            0
0x0002  08 00                    rt_len            0x0008 = 8 bytes (802.11 header starts at 0x08)
0x0004  00 00 00 00              present           0x00000000 (No optional fields; kernel picks rate/channel)
0x0008  80 00 ...                802.11 Header     Starts immediately at offset 8
```

### Case C: Extended-Present (`0x80000000`) 38-Byte RX Radiotap Header

On MIMO cards, `present` has bit `31` (`0x80000000`) set, so a second `present` word sits at `0x0008` before `TSFT` begins at `0x0010` (aligned to 8 bytes):

```text
0x0000  00 00 26 00              rt_version=0, rt_pad=0, rt_len=0x0026 (38 bytes)
0x0004  2f 48 00 a0              present[0] = 0xa000482f (Bit 31 Ext=1, TSFT, Flags, Rate, Channel, Signal, Antenna, RX Flags)
0x0008  20 08 00 00              present[1] = 0x00000820 (Per-antenna Signal + Antenna 1)
0x000c  00 00 00 00              (4-byte pad so 8-byte TSFT aligns to 0x0010!)
0x0010  ...                      TSFT, Flags, Rate, Channel, Signal, Antenna, RX Flags -> 802.11 starts at 0x0026
```

---

## How Readwire Handles TX vs. RX Radiotap

Readwire includes two critical pieces of behind-the-scenes magic so Radiotap never trips you up:

1. **On RX → `Edit & Send`:**
   - Suppose you capture a Beacon with a `38`-byte RX Radiotap header and right-click → **Edit & Send** to modify its SSID and inject it.
   - If Readwire kept `rt_len = 38` and the RX `present` mask, `mac80211` on TX would either misinterpret `RX Flags` / `TSFT` or reject the injected packet!
   - Instead, Readwire **automatically resets `rt_len = 8` and `present = 0x00000000`** when loading a captured 802.11 frame into the Inject builder.
2. **On RX (`RADIOTAP_F_FCS` / `Flags & 0x10`):**
   - Many Wi-Fi drivers append the 4-byte 802.11 `FCS` (CRC-32) to the end of captured frames and set bit `0x10` in the Radiotap `Flags` field to warn user space.
   - If a dissector didn't account for those 4 trailing bytes, the final Information Element (TLV) at the end of a Beacon or Probe Response would try to read the 4-byte CRC as another IE tag and fail or show garbage!
   - Trail's `radiotap_effective_len()` inspects `Flags & 0x10` and **automatically trims the trailing 4-byte FCS** before parsing the 802.11 Information Elements.

---

## Readwire UI Workflows

1. **Inspecting `rt_len` and `present`:**
   - Click any packet captured on `mon0` and expand **Radiotap** (`id 5000`) in the Protocol Tree.
   - Check `Version`, `Header Length` (`rt_len`), and `Present Flags` (`present` in hex).
2. **Checking Next-Layer Chaining:**
   - Inside `Radiotap`, expand **IEEE 802.11** to see `fc`, `fc_type`, `fc_subtype`, `wifi_fc`, `duration`, `addr1`, `addr2`, `addr3`, and `seq_ctrl`.
   - For QoS Data frames carrying WPA handshakes, `Radiotap` skips the 8-byte `aa aa 03 00 00 00 88 8e` LLC/SNAP header and chains straight into **EAPOL (`id 4000`)**.
3. **Editing and Re-Injecting:**
   - Right-click a captured packet → **Edit & Send**. Verify in the Inject hex/field preview that `rt_len` has been normalized to `8` (`08 00`) and `present` is `00 00 00 00`.

---

## Troubleshooting

| Symptom | Cause | Solution |
| :--- | :--- | :--- |
| Manually crafted TX packet is silently dropped by `mon0` | `rt_len` doesn't match the `present` fields, or RX fields (`TSFT`, `RX Flags`) were left in | Use an 8-byte minimal TX Radiotap header (`00 00 08 00 00 00 00 00`). |
| Injected packet works, but `Radiotap` shows `BADFCS` or garbage on another sniffer | You manually appended a wrong 4-byte FCS on TX | Do **not** append an FCS on TX; the Wi-Fi hardware/driver computes and appends the 4-byte CRC-32 automatically. |
| Captured frame shows `-92 dBm` and broken fields | Distant weak signal with bit errors (`BADFCS` `0x40` flag set) | Move closer to the target AP or use a higher-gain antenna; filter out corrupted frames. |
| `Radiotap` dissector does not run on `wlp1s0` | `wlp1s0` is in Managed mode (`EN10MB`), not Monitor mode (`IEEE802_11_RADIO`) | Capture on `mon0` so `link == "IEEE802_11_RADIO"` matches Trail `5000`. |
| Last Information Element in a Beacon looks corrupted | Driver appended 4-byte FCS without setting `RADIOTAP_F_FCS` (`0x10`), or custom parser didn't trim FCS | Verify `Flags & 0x10` in Radiotap; Trail's `radiotap_effective_len()` handles standard `mac80211` drivers automatically. |


---

## Deep Dive: Calculating Radiotap Field Offsets & Padding by Hand

If you ever inspect raw hex from an unfamiliar Wi-Fi driver, you can locate **any** Radiotap field by walking the `present` bitmask in ascending bit order and applying **natural alignment** relative to byte `0` of the Radiotap header:

1. **Count `present` words:** Start at offset `4`. Read the 4-byte little-endian `present` word. If bit `31` (`0x80000000`) is `1`, add `4` bytes for each chained `present` word until you hit a word with bit `31 == 0`.
2. **Walk set bits from `0` upward:** For each bit set in `present[0]`:
   - Before reading the field, round the current byte offset **up** to the field's required alignment (`align`):
     `offset = (offset + align - 1) & ~(align - 1)`
   - Read `size` bytes, then advance `offset += size`.

**Worked Example:** Suppose `rt_len = 26` (`0x1a`) and `present = 0x0000402f` (bits `0, 1, 2, 3, 5, 14`):
- Header ends at `offset = 8`.
- **Bit `0` (`TSFT`, 8 B, align `8`):** `8` is already a multiple of `8` → reads `0x08..0x0f`, `offset = 16`.
- **Bit `1` (`Flags`, 1 B, align `1`):** reads `0x10`, `offset = 17`.
- **Bit `2` (`Rate`, 1 B, align `1`):** reads `0x11`, `offset = 18`.
- **Bit `3` (`Channel`, 4 B, align `2`):** `18` is even → reads `0x12..0x15`, `offset = 22`.
- **Bit `5` (`Antenna Signal`, 1 B, align `1`):** reads `0x16`, `offset = 23`.
- **Bit `14` (`RX Flags`, 2 B, align `2`):** `23` is **odd**, so round up to `24` (`0x18`)! Byte `0x17` is `0x00` padding. Reads `0x18..0x19`, `offset = 26` (`0x1a == rt_len`).

---

## Deep Dive: TX Injection Flags & Rate Control

When injecting packets on `mon0` (`IEEE802_11_RADIO`), `mac80211` reads the Radiotap header you provide at the front of the buffer:
- **Minimal TX Header (`rt_len = 8, present = 0x00000000`):** Tells the kernel *"just transmit this 802.11 frame using default basic rate and driver defaults."* This is the most portable format across all Linux Wi-Fi drivers (`ath9k`, `mt76`, `rtl88xxau`, `iwlwifi`).
- **Explicit `TX Flags` (`bit 15 = 0x00008000`):** Sets `IEEE80211_RADIOTAP_F_TX_NOACK` (`0x0008`) to tell the firmware not to wait for an ACK or perform hardware retries on unicast frames.
- **Explicit `Rate` (`bit 2 = 0x00000004`):** Requests a specific legacy rate (e.g., `0x02` = 1 Mbps for maximum range on Beacons), though some modern firmware drivers ignore per-packet TX rate hints and choose the lowest basic rate automatically.

---

## Worked Lab Exercise: Verifying `FCS` Stripping in Readwire

1. Capture a few Beacons on `mon0` and open one in the Protocol Tree.
2. Check **Radiotap → `present`**: if bit `1` (`0x00000002`) is set and `Flags` has bit `0x10` (`RADIOTAP_F_FCS`), the raw packet bytes end with a 4-byte CRC-32 checksum.
3. Scroll to the bottom of the **802.11 Beacon (`id 5010`)** tree: notice that the last Information Element ends cleanly 4 bytes before the end of the raw hex buffer—because Trail's `radiotap_effective_len()` automatically excluded the 4-byte FCS!
4. Now right-click that Beacon → **Edit & Send**: observe how Readwire strips the RX Radiotap fields, sets `rt_len = 8`, `present = 0x00000000`, and omits the trailing 4-byte FCS so the Wi-Fi hardware computes a fresh, valid CRC-32 upon transmission.


---

## Quick Reference: Common Driver Radiotap Layouts

Different Linux Wi-Fi drivers produce different `rt_len` sizes on RX depending on the hardware capabilities they expose:

| Driver / Chipset | Typical `rt_len` | Common Fields Included |
| :--- | :--- | :--- |
| **Virtual / `mac80211_hwsim` / TX** | `8`–`24` B | Minimal TX (`8` B) or `TSFT`, `Flags`, `Rate`, `Channel`, `Signal` |
| **Atheros (`ath9k` / `ath9k_htc`)** | `26`–`32` B | `TSFT`, `Flags` (`0x10` FCS), `Rate`, `Channel`, `Signal`, `Antenna`, `RX Flags` |
| **Intel (`iwlwifi`)** | `36`–`56` B | Extended `present` (`0x80000000`), `TSFT`, `Flags`, `Channel`, `MCS`/`VHT`/`HE`, per-antenna `Signal` |
| **MediaTek (`mt76`) / Realtek** | `28`–`44` B | `TSFT`, `Flags`, `Rate`/`MCS`, `Channel`, `Signal`, `Noise`, `Antenna` |

---

## Summary Checklist: Radiotap RX vs. TX

1. **On RX (`mon0`):** Readwire's Trail ID `5000` (`radiotap.trs`) uses `seek rt_len` to skip any driver's Radiotap header cleanly and `radiotap_effective_len()` to trim the 4-byte trailing FCS whenever `Flags & 0x10` is set.
2. **On TX (Inject / `Edit & Send`):** Readwire automatically resets `rt_len = 8` and `present = 0x00000000` so `mac80211` accepts the injected frame without choking on stale RX metadata.
3. **Never Add Manual FCS on TX:** Let the Wi-Fi hardware compute and append the 4-byte CRC-32 automatically.
