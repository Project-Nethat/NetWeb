# 802.11 Beacon Frame (Trail ID 5010)

A **Beacon (`wifi_fc == 0x80`)** is the periodic heartbeat broadcast by every Wi-Fi Access Point (typically every `100 TU` = `102.4 ms`) so nearby phones and laptops can discover the network, read its supported speeds, and check whether it requires WPA2/WPA3 security.

## Complete Field Breakdown

### 1. 802.11 MAC Header (24 Bytes)

| Field | Size | Typical Value | Purpose |
| :--- | :--- | :--- | :--- |
| `fc` | 2 B | `0x0080` | Frame Control: Management (`0`), Subtype `8` (Beacon). |
| `duration` | 2 B | `0` | NAV airtime reservation in microseconds. |
| `addr1` | 6 B | `ff:ff:ff:ff:ff:ff` | Destination Address (Broadcast to all listeners). |
| `addr2` | 6 B | AP MAC | Transmitter Address (`SA`). Must be unique (use locally administered e.g. `02:de:ad:be:ef:01` for lab APs). |
| `addr3` | 6 B | AP BSSID | Network BSSID. Usually identical to `addr2`. |
| `seq_ctrl` | 2 B | `0`–`65535` | 4-bit fragment number + 12-bit sequence number. |

### 2. Fixed Parameters (12 Bytes)

| Field | Size | Purpose |
| :--- | :--- | :--- |
| `timestamp` | 8 B (`u64`) | AP's microsecond TSF clock for station synchronization. |
| `beacon_interval` | 2 B (`u16`) | Time between beacons in Time Units (`1 TU = 1024 us`, default `100`). |
| `capabilities` | 2 B (`u16`) | Bitmask: `0x0001` **ESS** (Infrastructure AP), `0x0002` **IBSS** (Ad-hoc), `0x0010` **Privacy** (WEP/WPA2/WPA3 required), `0x0020` **Short Preamble**, `0x0400` **Short Slot Time**. |

### 3. Variable Information Elements (TLVs)

Each IE follows `[Tag (1 B)] [Length (1 B)] [Value (Length B)]`:

- **Tag `0` (`SSID`):** Network name (0–32 ASCII bytes; length `0` = hidden SSID).
- **Tag `1` (`Supported Rates`):** Basic speeds in `500 kbps` units (`0x80` bit = mandatory basic rate). `82 84 8b 96` = `1*, 2*, 5.5*, 11* Mbps`.
- **Tag `3` (`DS Parameter Set`):** 1-byte Wi-Fi channel number (`1`–`14`).
- **Tag `5` (`TIM`):** Traffic Indication Map for sleeping clients.
- **Tag `7` (`Country`):** Optional regulatory domain. **Must be at least 6 bytes** (3-byte country string + at least one 3-byte channel/power triplet). Truncated 2-byte Country IEs cause Android/Linux `wpa_supplicant` to drop the beacon.
- **Tag `45` (`HT Capabilities`):** 802.11n (Wi-Fi 4) 26-byte capability block.
- **Tag `48` (`RSN`):** Robust Security Network IE advertising WPA2-PSK (`00:0f:ac:02`), 802.1X Enterprise (`00:0f:ac:01`), or SAE/WPA3, plus CCMP/TKIP ciphers.
- **Tag `50` (`Extended Supported Rates`):** Additional OFDM speeds (`6, 9, 12, 18, 24, 36, 48, 54 Mbps`).

## Why a Synthesized Beacon Might Not Appear on Android

1. **BSSID Collision:** If `addr2`/`addr3` matches a real nearby AP's BSSID, `wpa_supplicant` overwrites your entry with the real AP's beacon.
2. **Truncated Country IE:** Always clear Country Code if you aren't supplying a full 6+ byte Country IE.
3. **Slow Injection Interval:** Set `interval_ms = 100` to match `beacon_interval = 100 TU`; `1000 ms` misses active scan dwell windows.
