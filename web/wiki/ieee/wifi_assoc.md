# 802.11 Association Request & Response (Trail IDs 5033, 5034)

Immediately after 802.11 Authentication succeeds, the client sends an **Association Request (`0x00`, id `5033`)** to join the BSS, and the AP replies with an **Association Response (`0x10`, id `5034`)** assigning an **Association ID (AID)**.

## Association Request (`5033`) Fields

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `fc` | 2 B | `0x0000` (Management, Subtype `0`). |
| `addr1` / `addr2` / `addr3` | 18 B | `AP BSSID` / `Client MAC` / `AP BSSID`. |
| `capabilities` | 2 B (`u16`) | Client's requested ESS, Privacy, Short Preamble, Short Slot capabilities. |
| `listen_interval` | 2 B (`u16`) | How many Beacon intervals the client can sleep before waking up to check TIM. |
| `IEs` | Variable | SSID (Tag `0`), Supported Rates (Tag `1`), RSN (Tag `48`), HT/VHT Capabilities. |

## Association Response (`5034`) Fields

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `fc` | 2 B | `0x0010` (Management, Subtype `1`). |
| `addr1` / `addr2` / `addr3` | 18 B | `Client MAC` / `AP BSSID` / `AP BSSID`. |
| `capabilities` | 2 B (`u16`) | Negotiated capabilities. |
| `status_code` | 2 B (`u16`) | `0` = Successful, `1` = Failure, `12` = Denied (unsupported rates/capabilities). |
| `aid` | 2 B (`u16`) | Association ID (`0xC001`–`0xC7D7`; lower 14 bits `1–2007` identify the client in the AP's TIM). |
