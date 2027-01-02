# Application Layer (L7) Dissection Overview

In Readwire, **Layer 7 (Application)** dissectors identify protocols in two ways:
1. **By Transport Port:** e.g. `port == 53` (DNS), `67/68` (DHCP), `123` (NTP), `1883` (MQTT), `5353` (mDNS).
2. **By Magic Bytes / Signatures:** e.g. `ascii[0, 4] == "GET "` (HTTP), `ascii[0, 4] == "SSH-"` (SSH), `bytes[0, 2] == 0x1603` (TLS). This lets Trail identify HTTP or TLS even when running on non-standard ports like `8080` or `8443`.

## Plaintext vs. Encrypted Payloads

Right-click any packet or `.trs` tree field and choose **Translate Unencrypted Data**. Readwire inspects printable ASCII ratio and Shannon entropy:
- **Unencrypted** protocols (HTTP, DNS, DHCP, FTP, SMTP, Wi-Fi SSIDs/Rates) are decoded into readable text.
- **Encrypted** protocols (TLS Application Data, SSH, WPA2-CCMP) are flagged as high-entropy / encrypted rather than displaying garbled characters.
