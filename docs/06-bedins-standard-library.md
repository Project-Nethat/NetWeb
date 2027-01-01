# 06 — `.bedins` Standard Library (`bedins_lib/`)

The standard library organizes protocol dissectors as a **nested hierarchy matching packet encapsulation**. `bedins_add_dir()` scans recursively up to 8 folders deep.

---

## Folder Tree (22 `.bedins` Files · 39 Dispatch Rules)

```text
bedins_lib/
├── Ethernet/
│   ├── ethernet.bedins              # 1000 — Ethernet II + 802.1Q VLAN
│   ├── ARP/arp.bedins               # 1010 — ARP
│   └── EAPOL/eapol.bedins           # 4000 — 802.1X / EAPOL & WPA 4-Way Handshake
├── WiFi/
│   ├── Radiotap/radiotap.bedins     # 5000 — Radiotap + 802.11 header + chaining
│   ├── Beacon/beacon.bedins         # 5010 — 802.11 Beacon + IE TLV loop
│   └── Management/
│       ├── probe.bedins             # 5020 Probe Request, 5021 Probe Response
│       └── auth_assoc.bedins        # 5030 Auth, 5031 Deauth, 5032 Disassoc, 5033/5034 Assoc
└── IP/
    ├── ipv4.bedins                  # 2000 — IPv4
    ├── IPv6/ipv6.bedins             # 2010 — IPv6
    ├── ICMP/icmp.bedins             # 3020 — ICMP
    ├── IGMP/igmp.bedins             # 3030 — IGMP
    ├── ICMPv6/icmpv6.bedins         # 3040 — ICMPv6
    ├── TCP/
    │   ├── tcp.bedins               # 3000 — TCP
    │   ├── HTTP/http.bedins         # 7010 — HTTP (ASCII magic)
    │   ├── SSH/ssh.bedins           # 7020 — SSH banner (ASCII magic)
    │   ├── TLS/tls.bedins           # 7030 — TLS records (byte magic)
    │   ├── FTP/ftp.bedins           # 7040 — FTP control (ASCII magic)
    │   └── SMTP/smtp.bedins         # 7050 — SMTP control (ASCII magic)
    └── UDP/
        ├── udp.bedins               # 3010 — UDP
        ├── DNS/dns.bedins           # 7000 — DNS header (port 53)
        ├── DHCP/dhcp.bedins         # 7060 — DHCP / BOOTP (ports 67 & 68)
        └── NTP/ntp.bedins           # 7070 — NTP v3/v4 (port 123)
```

---

## Complete `bedcode-id` Allocation Table

| Range | Category | ID | Protocol | Match Condition | File |
|---|---|---|---|---|---|
| `1000–1999` | Link / L2 | `1000` | Ethernet | `link == "EN10MB"` | `Ethernet/ethernet.bedins` |
| | | `1010` | ARP | `ethertype == 0x0806` | `Ethernet/ARP/arp.bedins` |
| `2000–2999` | Network / L3 | `2000` | IPv4 | `ethertype == 0x0800` | `IP/ipv4.bedins` |
| | | `2010` | IPv6 | `ethertype == 0x86dd` | `IP/IPv6/ipv6.bedins` |
| `3000–3999` | Transport / Control | `3000` | TCP | `ip_proto == 6` | `IP/TCP/tcp.bedins` |
| | | `3010` | UDP | `ip_proto == 17` | `IP/UDP/udp.bedins` |
| | | `3020` | ICMP | `ip_proto == 1` | `IP/ICMP/icmp.bedins` |
| | | `3030` | IGMP | `ip_proto == 2` | `IP/IGMP/igmp.bedins` |
| | | `3040` | ICMPv6 | `ip_proto == 58` | `IP/ICMPv6/icmpv6.bedins` |
| `4000–4999` | Authentication | `4000` | EAPOL | `ethertype == 0x888e` | `Ethernet/EAPOL/eapol.bedins` |
| `5000–5999` | Wireless (802.11) | `5000` | Radiotap | `link == "IEEE802_11_RADIO"` | `WiFi/Radiotap/radiotap.bedins` |
| | | `5010` | WiFiBeacon | `wifi_fc == 0x0080` | `WiFi/Beacon/beacon.bedins` |
| | | `5020` | WiFiProbeReq | `wifi_fc == 0x0040` | `WiFi/Management/probe.bedins` |
| | | `5021` | WiFiProbeResp | `wifi_fc == 0x0050` | `WiFi/Management/probe.bedins` |
| | | `5030` | WiFiAuth | `wifi_fc == 0x00b0` | `WiFi/Management/auth_assoc.bedins` |
| | | `5031` | WiFiDeauth | `wifi_fc == 0x00c0` | `WiFi/Management/auth_assoc.bedins` |
| | | `5032` | WiFiDisassoc | `wifi_fc == 0x00a0` | `WiFi/Management/auth_assoc.bedins` |
| | | `5033` | WiFiAssocReq | `wifi_fc == 0x0000` | `WiFi/Management/auth_assoc.bedins` |
| | | `5034` | WiFiAssocResp | `wifi_fc == 0x0010` | `WiFi/Management/auth_assoc.bedins` |
| `7000–7999` | Application / L7 | `7000` | DNS | `port == 53` | `IP/UDP/DNS/dns.bedins` |
| | | `7010` | HTTP | `ascii[0,4] == "GET "` / `"POST "` / `"HTTP/"` | `IP/TCP/HTTP/http.bedins` |
| | | `7020` | SSH | `ascii[0,4] == "SSH-"` | `IP/TCP/SSH/ssh.bedins` |
| | | `7030` | TLS | `bytes[0,2] == 0x1603` / `0x1703` | `IP/TCP/TLS/tls.bedins` |
| | | `7040` | FTP | `ascii[0,5] == "USER "` / `"PASS "` / `"220 "` / ... | `IP/TCP/FTP/ftp.bedins` |
| | | `7050` | SMTP | `ascii[0,5] == "EHLO "` / `"HELO "` / `"MAIL "` / `"RCPT "` | `IP/TCP/SMTP/smtp.bedins` |
| | | `7060` | DHCP | `port == 67` / `port == 68` | `IP/UDP/DHCP/dhcp.bedins` |
| | | `7070` | NTP | `port == 123` | `IP/UDP/NTP/ntp.bedins` |

*(Ranges `6000–6999` and `8000+` are open for custom user protocols.)*

---

## How Chaining Works in Wi-Fi Monitor Mode

`WiFi/Radiotap/radiotap.bedins` (`id 5000`) automatically dispatches both management and EAPOL data frames:

```mermaid
flowchart LR
    RT["Radiotap (5000)"] -->|"fc_type == 0 (Mgmt)"| WFC["wifi_fc = fc & 0x00fc"]
    WFC -->|"0x0080"| B["Beacon (5010)"]
    WFC -->|"0x0040 / 0x0050"| P["Probe Req/Resp (5020/5021)"]
    WFC -->|"0x00b0 / 0x00c0 / 0x00a0"| M["Auth / Deauth / Disassoc (5030-5032)"]
    WFC -->|"0x0000 / 0x0010"| A["Assoc Req/Resp (5033/5034)"]
    RT -->|"fc_type == 2 (Data) + LLC 888e"| E["EAPOL (4000)"]
```

- So on Wi-Fi monitor captures:
  - A **Beacon** gets `bedcode_ids = [5000, 5010]`.
  - A **Deauth** frame gets `bedcode_ids = [5000, 5031]`.
  - A **WPA2 4-way handshake** frame gets `bedcode_ids = [5000, 4000]`!
  - On wired Ethernet, a **WPA2 EAPOL** frame gets `bedcode_ids = [1000, 4000]`.

---

## Testing New Rules Quickly

```bash
# 1. Rebuild & print full dispatch index
./bin/bedcode index bedins_lib

# 2. Validate syntax (without executing remote fetches)
./bin/bedcode validate bedins_lib --no-fetch

# 3. Test decoding a raw hex packet into nested JSON
./bin/bedcode parse <hex_bytes> --rules bedins_lib --link EN10MB
```

---

Next: [07 — `bedpy` Python 3 Scripting](07-bedpy-python-scripting.md)
