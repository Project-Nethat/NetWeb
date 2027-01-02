# 802.11 Authentication (Trail ID 5030)

Before a Wi-Fi client can associate with an Access Point, it must complete **802.11 Authentication (`wifi_fc == 0xb0`)**. In modern WPA2/WPA3 networks, 802.11 Authentication is usually a quick 2-frame "Open System" formality (`auth_alg = 0`) before WPA2's real cryptographic 4-Way Handshake happens after association. (In WPA3-SAE, Authentication carries Dragonfly SAE Commit/Confirm frames with `auth_alg = 3`.)

## Complete Field Breakdown

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `fc` | 2 B | `0x00b0` (Management, Subtype `11` = Authentication). |
| `duration` | 2 B | `314` us (typical). |
| `addr1` (DA) | 6 B | Peer MAC (AP BSSID on Seq 1; Client MAC on Seq 2). |
| `addr2` (SA) | 6 B | Sender MAC (Client on Seq 1; AP on Seq 2). |
| `addr3` (BSSID) | 6 B | AP BSSID. |
| `seq_ctrl` | 2 B | Sequence control. |
| `auth_alg` | 2 B (`u16`) | `0` = Open System, `1` = Shared Key (legacy WEP), `2` = Fast BSS Transition (802.11r), `3` = SAE (WPA3). |
| `auth_seq` | 2 B (`u16`) | Step number in the exchange: `1` (Client Request), `2` (AP Reply), `3`/`4` (Shared Key / SAE). |
| `status_code` | 2 B (`u16`) | `0` = Successful, `1` = Unspecified failure, `13` = Algorithm unsupported, `14` = Sequence out of order, `17` = AP busy. |
