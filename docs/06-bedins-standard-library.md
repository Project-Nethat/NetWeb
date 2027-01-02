# 06 — `.trs` Standard Library (`trs_lib/`)

The standard library organizes protocol dissectors as a **nested hierarchy matching packet encapsulation**. `bedins_add_dir()` scans recursively up to 8 folders deep.

---

## Folder Tree (22 `.trs` Files · 39 Dispatch Rules)

```text
trs_lib/
├── Ethernet/
│   ├── ethernet.trs              # 1000 — Ethernet II + 802.1Q VLAN
│   ├── ARP/arp.trs               # 1010 — ARP
│   └── EAPOL/eapol.trs           # 4000 — 802.1X / EAPOL & WPA 4-Way Handshake
├── WiFi/
│   ├── Radiotap/radiotap.trs     # 5000 — Radiotap + 802.11 header + chaining
│   ├── Beacon/beacon.trs         # 5010 — 802.11 Beacon + IE TLV loop
│   └── Management/
│       ├── probe.trs             # 5020 Probe Request, 5021 Probe Response
│       └── auth_assoc.trs        # 5030 Auth, 5031 Deauth, 5032 Disassoc, 5033/5034 Assoc
└── IP/
    ├── ipv4.trs                  # 2000 — IPv4
    ├── IPv6/ipv6.trs             # 2010 — IPv6
    ├── ICMP/icmp.trs             # 3020 — ICMP
    ├── IGMP/igmp.trs             # 3030 — IGMP
    ├── ICMPv6/icmpv6.trs         # 3040 — ICMPv6
    ├── TCP/
    │   ├── tcp.trs               # 3000 — TCP
    │   ├── HTTP/http.trs         # 7010 — HTTP (ASCII magic)
    │   ├── SSH/ssh.trs           # 7020 — SSH banner (ASCII magic)
    │   ├── TLS/tls.trs           # 7030 — TLS records (byte magic)
    │   ├── FTP/ftp.trs           # 7040 — FTP control (ASCII magic)
    │   └── SMTP/smtp.trs         # 7050 — SMTP control (ASCII magic)
    └── UDP/
        ├── udp.trs               # 3010 — UDP
        ├── DNS/dns.trs           # 7000 — DNS header (port 53)
        ├── DHCP/dhcp.trs         # 7060 — DHCP / BOOTP (ports 67 & 68)
        └── NTP/ntp.trs           # 7070 — NTP v3/v4 (port 123)
```

---

## Complete `bedcode-id` Allocation Table

| Range | Category | ID | Protocol | Match Condition | File |
|---|---|---|---|---|---|
| `1000–1999` | Link / L2 | `1000` | Ethernet | `link == "EN10MB"` | `Ethernet/ethernet.trs` |
| | | `1010` | ARP | `ethertype == 0x0806` | `Ethernet/ARP/arp.trs` |
| `2000–2999` | Network / L3 | `2000` | IPv4 | `ethertype == 0x0800` | `IP/ipv4.trs` |
| | | `2010` | IPv6 | `ethertype == 0x86dd` | `IP/IPv6/ipv6.trs` |
| `3000–3999` | Transport / Control | `3000` | TCP | `ip_proto == 6` | `IP/TCP/tcp.trs` |
| | | `3010` | UDP | `ip_proto == 17` | `IP/UDP/udp.trs` |
| | | `3020` | ICMP | `ip_proto == 1` | `IP/ICMP/icmp.trs` |
| | | `3030` | IGMP | `ip_proto == 2` | `IP/IGMP/igmp.trs` |
| | | `3040` | ICMPv6 | `ip_proto == 58` | `IP/ICMPv6/icmpv6.trs` |
| `4000–4999` | Authentication | `4000` | EAPOL | `ethertype == 0x888e` | `Ethernet/EAPOL/eapol.trs` |
| `5000–5999` | Wireless (802.11) | `5000` | Radiotap | `link == "IEEE802_11_RADIO"` | `WiFi/Radiotap/radiotap.trs` |
| | | `5010` | WiFiBeacon | `wifi_fc == 0x0080` | `WiFi/Beacon/beacon.trs` |
| | | `5020` | WiFiProbeReq | `wifi_fc == 0x0040` | `WiFi/Management/probe.trs` |
| | | `5021` | WiFiProbeResp | `wifi_fc == 0x0050` | `WiFi/Management/probe.trs` |
| | | `5030` | WiFiAuth | `wifi_fc == 0x00b0` | `WiFi/Management/auth_assoc.trs` |
| | | `5031` | WiFiDeauth | `wifi_fc == 0x00c0` | `WiFi/Management/auth_assoc.trs` |
| | | `5032` | WiFiDisassoc | `wifi_fc == 0x00a0` | `WiFi/Management/auth_assoc.trs` |
| | | `5033` | WiFiAssocReq | `wifi_fc == 0x0000` | `WiFi/Management/auth_assoc.trs` |
| | | `5034` | WiFiAssocResp | `wifi_fc == 0x0010` | `WiFi/Management/auth_assoc.trs` |
| `7000–7999` | Application / L7 | `7000` | DNS | `port == 53` | `IP/UDP/DNS/dns.trs` |
| | | `7010` | HTTP | `ascii[0,4] == "GET "` / `"POST "` / `"HTTP/"` | `IP/TCP/HTTP/http.trs` |
| | | `7020` | SSH | `ascii[0,4] == "SSH-"` | `IP/TCP/SSH/ssh.trs` |
| | | `7030` | TLS | `bytes[0,2] == 0x1603` / `0x1703` | `IP/TCP/TLS/tls.trs` |
| | | `7040` | FTP | `ascii[0,5] == "USER "` / `"PASS "` / `"220 "` / ... | `IP/TCP/FTP/ftp.trs` |
| | | `7050` | SMTP | `ascii[0,5] == "EHLO "` / `"HELO "` / `"MAIL "` / `"RCPT "` | `IP/TCP/SMTP/smtp.trs` |
| | | `7060` | DHCP | `port == 67` / `port == 68` | `IP/UDP/DHCP/dhcp.trs` |
| | | `7070` | NTP | `port == 123` | `IP/UDP/NTP/ntp.trs` |

*(Ranges `6000–6999` and `8000+` are open for custom user protocols.)*

---

## How Chaining Works in Wi-Fi Monitor Mode

`WiFi/Radiotap/radiotap.trs` (`id 5000`) automatically dispatches both management and EAPOL data frames:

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
./bin/bedcode index trs_lib

# 2. Validate syntax (without executing remote fetches)
./bin/bedcode validate trs_lib --no-fetch

# 3. Test decoding a raw hex packet into nested JSON
./bin/bedcode parse <hex_bytes> --rules trs_lib --link EN10MB
```

---

Next: [07 — `bedpy` Python 3 Scripting](07-bedpy-python-scripting.md)
