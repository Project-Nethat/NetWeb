# 802.11 Deauthentication & Disassociation (Trail IDs 5031, 5032)

**Deauthentication (`0xc0`, id `5031`)** and **Disassociation (`0xa0`, id `5032`)** are Management frames used to terminate an active Wi-Fi connection. Deauthentication tears down the entire authenticated session (forcing the client to re-authenticate and re-run the 4-way handshake), while Disassociation drops the association state while keeping authentication.

## Complete Field Breakdown

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `fc` | 2 B | `0x00c0` (Deauth) or `0x00a0` (Disassoc). |
| `duration` | 2 B | `314` us. |
| `addr1` (DA) | 6 B | Target MAC (Client MAC, AP BSSID, or `ff:ff:ff:ff:ff:ff`). |
| `addr2` (SA) | 6 B | Spoofed/real sender MAC (AP BSSID when kicking a client, or Client MAC). |
| `addr3` (BSSID) | 6 B | AP BSSID. |
| `seq_ctrl` | 2 B | Sequence control. |
| `reason_code` | 2 B (`u16`) | IEEE 802.11 reason code explaining why the link was dropped. |

## Common IEEE 802.11 Reason Codes

| Code | Meaning |
| :--- | :--- |
| `1` | Unspecified reason |
| `2` | Previous authentication no longer valid |
| `3` | Deauthenticated because sending STA is leaving (IBSS/ESS) |
| `4` | Disassociated due to inactivity |
| `6` | Class 2 frame received from nonauthenticated STA |
| `7` | Class 3 frame received from nonassociated STA |
| `8` | Disassociated because sending STA is leaving BSS |

## Why a Client Might Ignore Deauth Frames

1. **Protected Management Frames (PMF / 802.11w):** Modern WPA2-PMF and all WPA3 networks cryptographically sign/encrypt Deauth and Disassoc frames with BIP/CCMP. Unprotected forged Deauth frames are silently discarded by PMF-enabled clients.
2. **Wrong Channel or Wrong Direction:** Sending only AP→Client without Client→AP, or injecting on the wrong channel, will not disconnect the session.
3. **5 GHz vs 2.4 GHz:** If the client is connected on 5 GHz while `mon0` is on 2.4 GHz Channel 1, the client never hears it.
