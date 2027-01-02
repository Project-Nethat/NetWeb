# FTP, SMTP, NTP, MQTT & SNMP (Trail IDs 7040–7110)

| Protocol | Trail ID | Match Rule | Key Fields / Purpose |
| :--- | :--- | :--- | :--- |
| **FTP** | `7040` | `USER `, `PASS `, `220 `, `230 `, `RETR `, `STOR ` | Plaintext file transfer control commands & status codes. |
| **SMTP** | `7050` | `EHLO `, `HELO `, `MAIL `, `RCPT ` | Email relay commands & server responses. |
| **NTP** | `7070` | `UDP port 123` | `li_vn_mode` (Leap/Version/Mode), `stratum`, `poll`, `precision`, 64-bit timestamps. |
| **MQTT** | `7100` | `TCP port 1883` | `fixed_hdr` (`msg_type` CONNECT/PUBLISH/SUBSCRIBE + QoS/Retain) + variable payload. |
| **SNMP** | `7110` | `UDP ports 161/162` | ASN.1 BER-encoded `GetRequest` / `SetRequest` / `Trap` for router monitoring. |
