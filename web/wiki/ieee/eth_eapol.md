# 802.1X EAPOL & WPA2 4-Way Handshake (Trail ID 4000)

**EAPOL (`ethertype == 0x888e`, id `4000`)** carries **Extensible Authentication Protocol over LAN** frames. On Wi-Fi networks using WPA2-PSK or WPA3, `radiotap.trs` detects the LLC/SNAP header `aa aa 03 00 00 00 88 8e` and chains directly to `eapol.trs`.

## EAPOL Header (4 Bytes)

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `version` | 1 B (`u8`) | `1` (802.1X-2001) or `2` (802.1X-2004). |
| `type` | 1 B (`u8`) | `0` = EAP-Packet, `1` = EAPOL-Start, `2` = EAPOL-Logoff, **`3` = EAPOL-Key** (WPA/WPA2 4-Way Handshake). |
| `length` | 2 B (`u16`) | Body length in bytes. |

## EAPOL-Key Body (`type == 3`)

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `key_desc_type` | 1 B | `2` = IEEE 802.11i (RSN / WPA2), `254` = WPA1. |
| `key_info` | 2 B | Bitmask identifying Message 1, 2, 3, or 4 (`Key MIC` bit `0x0100`, `Key Ack` bit `0x0080`, `Install` bit `0x0040`, `Secure` bit `0x0200`). |
| `key_length` | 2 B | `16` bytes for AES-CCMP (128-bit PTK). |
| `replay_counter` | 8 B | Monotonic counter preventing replay attacks. |
| `nonce` | 32 B | **ANonce** (from AP in Msg 1/3) or **SNonce** (from Client in Msg 2). |
| `key_iv` | 16 B | Key IV (0 in WPA2). |
| `key_rsc` | 8 B | Receive Sequence Counter for GTK. |
| `key_id` | 8 B | Reserved. |
| `key_mic` | 16 B | **HMAC-SHA1-128 MIC** (in Msg 2/3/4) computed over the EAPOL frame with `key_mic` zeroed. |
| `key_data_len` | 2 B | Length of trailing RSN/GTK Key Data. |

## How WPA2 Passphrase Verification Works

1. Capture a **Beacon** (`SSID`, `AA` = BSSID), **Msg 1** (`ANonce`), and **Msg 2** (`SPA` = Client MAC, `SNonce`, `MIC`, and raw `eapol_msg2` bytes).
2. Derive `PMK = PBKDF2-HMAC-SHA1(passphrase, SSID, 4096, 32)`.
3. Derive `PTK = PRF-512(PMK, "Pairwise key expansion", min(AA,SPA) || max(AA,SPA) || min(ANonce,SNonce) || max(ANonce,SNonce))`.
4. Verify `HMAC-SHA1(KCK = PTK[0..15], eapol_msg2_with_zeroed_mic)[0..15] == expected_mic`.
