# 802.11 Probe Request (Trail ID 5020)

A **Probe Request (`wifi_fc == 0x40`)** is sent by a phone or laptop when actively scanning for Wi-Fi networks ("Is my saved network nearby, or what networks are around?").

## Complete Field Breakdown

| Field | Size | Broadcast Scan | Directed Scan |
| :--- | :--- | :--- | :--- |
| `fc` | 2 B | `0x0040` | `0x0040` |
| `duration` | 2 B | `0` | `0` |
| `addr1` (DA) | 6 B | `ff:ff:ff:ff:ff:ff` | `ff:ff:ff:ff:ff:ff` (or target AP MAC) |
| `addr2` (SA) | 6 B | Client MAC (often randomized) | Client MAC |
| `addr3` (BSSID) | 6 B | `ff:ff:ff:ff:ff:ff` (Wildcard) | `ff:ff:ff:ff:ff:ff` (or target BSSID) |
| `seq_ctrl` | 2 B | Sequence number | Sequence number |

### Information Elements

- **Tag `0` (`SSID`) — MANDATORY:** Even for a wildcard broadcast scan, IEEE 802.11 requires Tag `0` to be present as the very first IE with length `0` (`00 00`). Trail (`build_packet.c`) automatically emits `00 00` when `ssid` is left blank on `5020`.
- **Tag `1` (`Supported Rates`):** Client's supported rates (e.g., `02 04 0b 16` for `1, 2, 5.5, 11 Mbps`, or `82 84 8b 96`).
- **Tag `50` (`Extended Supported Rates`):** Optional higher OFDM rates (`30 48 60 6c`).
- **Tag `45` (`HT Capabilities`):** Optional 802.11n capabilities.

## Common Mistakes

- **Non-Broadcast BSSID (`addr3`):** Setting `addr3` to your own `addr2` instead of `ff:ff:ff:ff:ff:ff` causes APs to ignore your broadcast Probe Request.
- **Paired Action in Readwire:** Right-clicking any Probe Request gives **Packet Specific Actions → Send Probe Response**, which pre-fills `addr1` with the scanning client's MAC and preserves the probed `SSID`.
