# 802.11 Data, Null Data, QoS Data & Action Frames (Trail IDs 5060–5080)

**Data Frames (`fc_type == 2`)** carry actual network payloads (IPv4, IPv6, ARP, EAPOL), while **Null Data (`0x48`)** carries no payload and is used for power-saving flags and keepalives.

## Addressing & `ToDS` / `FromDS` Bits

In `fc` (byte 1, bits 0–1):
- **`ToDS=1, FromDS=0`:** Client → AP (`addr1 = BSSID`, `addr2 = Client SA`, `addr3 = Final DA`).
- **`ToDS=0, FromDS=1`:** AP → Client (`addr1 = Client DA`, `addr2 = BSSID`, `addr3 = Original SA`).
- **`ToDS=0, FromDS=0`:** Direct peer-to-peer / Ad-hoc / Custom OTA (`addr1 = DA`, `addr2 = SA`, `addr3 = BSSID`).

## QoS Data (`0x88`, id 5060)

Adds a 2-byte **`qos_ctrl`** field after `seq_ctrl` specifying the WMM Traffic Identifier (`TID 0–7`, e.g. Voice, Video, Best Effort, Background) and Ack Policy.

## LLC / SNAP Header (`aa aa 03 00 00 00`)

Unencrypted 802.11 Data/QoS Data frames carry an 8-byte LLC/SNAP header (`aa aa 03 00 00 00` + 2-byte EtherType) immediately before the L3/EAPOL payload. When `Protected Frame` (`fc & 0x4000`) is set, the body is encrypted with CCMP (AES) or TKIP and cannot be decoded without the session PTK.

## 802.11 Action Frames (`0xd0`, id 5080)

Management Action frames (`fc = 0x00d0`) carry BlockAck negotiation (ADDBA/DELBA), Spectrum Management, and 802.11k/v/r roaming actions (`category`, `action_code`).
