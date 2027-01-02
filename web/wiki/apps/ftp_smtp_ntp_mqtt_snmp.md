# FTP, SMTP, NTP, MQTT & SNMP (Trail IDs 7040–7110)

Beyond web browsing and DNS, networks rely on a handful of workhorse protocols that keep clocks accurate, deliver email, transfer firmware images, stream IoT sensor readings, and monitor routers. Each one has a distinct personality on the wire—from 1970s plaintext command-line protocols (**FTP** and **SMTP**), to a razor-sharp 48-byte binary clock sync (**NTP**), to lightweight IoT pub/sub (**MQTT**), to ASN.1-encoded router telemetry (**SNMP**).

In Readwire, these five protocols span Trail IDs **`7040` through `7110`**.

| Protocol | Trail ID | Transport / Match Rule | Encoding Style | Primary Use Case |
| :--- | :--- | :--- | :--- | :--- |
| **FTP** | `7040` | TCP `21` / Magic (`USER `, `PASS `, `220 `, `230 `, `RETR `, `STOR `) | Plaintext ASCII lines | Legacy file transfers & firmware servers |
| **SMTP** | `7050` | TCP `25`/`587` / Magic (`EHLO `, `HELO `, `MAIL `, `RCPT `) | Plaintext ASCII lines | Email relay & delivery |
| **NTP** | `7070` | UDP port `123` | Fixed 48-byte binary | Sub-millisecond system clock synchronization |
| **MQTT** | `7100` | TCP port `1883` | Compact binary + variable length | IoT sensor & smart-home pub/sub messaging |
| **SNMP** | `7110` | UDP ports `161`/`162` | ASN.1 BER TLV tree | Router/switch health monitoring & traps |

---

## 1. FTP — File Transfer Protocol (Trail ID `7040`)

**FTP (RFC 959)** is unusual because it uses **two separate TCP connections**:
1. **Control Channel (`TCP port 21`):** Carries plaintext ASCII commands and 3-digit numeric status codes (`220 Service ready`, `331 Password required`, `230 Login successful`, `530 Login incorrect`).
2. **Data Channel (ephemeral port):** Opens a *second* TCP connection just to transfer directory listings (`LIST`) or files (`RETR` download, `STOR` upload).

### Active vs. Passive (`PASV`) Mode—Why Firewalls Hate FTP

- **Active Mode (`PORT`):** Client tells the server *"Connect back to my IP on port X."* Because the server initiates an inbound TCP `SYN` to the client's NAT/firewall, Active FTP almost always fails behind home routers!
- **Passive Mode (`PASV` / `EPSV`):** Client asks the server to open a port (`227 Entering Passive Mode (192,168,1,10,195,80)` → port $195 \times 256 + 80 = 50000$), and the *client* initiates the data connection outbound.

> [!WARNING]
> Standard FTP sends **`USER` and `PASS` in completely unencrypted plaintext**! In Readwire, **Translate Unencrypted Data** immediately reveals FTP credentials on the wire. Use SFTP (over SSH) or FTPS (over TLS) for anything sensitive.

---

## 2. SMTP — Simple Mail Transfer Protocol (Trail ID `7050`)

When your mail client or server hands off an email, **SMTP (RFC 5321)** runs a polite plaintext Q&A over **TCP port `25`** (server-to-server) or **`587`** (client submission):

1. Server greets: `220 mail.example.com ESMTP Postfix`
2. Client introduces itself: `EHLO client.example.org`
3. Server lists capabilities: `250-PIPELINING`, `250-STARTTLS`, `250-AUTH PLAIN LOGIN`, `250 OK`
4. *(If `STARTTLS` is supported)* Client sends `STARTTLS`, server replies `220 Ready to start TLS`, and the rest of the TCP stream upgrades to **TLS (`id 7030`)**!
5. Otherwise (plaintext): `MAIL FROM:<alice@example.org>`, `RCPT TO:<bob@example.com>`, `DATA`, followed by the email headers/body ending with `\r\n.\r\n` (`250 2.0.0 Ok: queued`).

---

## 3. NTP — Network Time Protocol (`UDP port 123`, Trail ID `7070`)

Every TLS certificate check, Kerberos ticket, and distributed database log depends on accurate clocks. **NTP (RFC 5905)** keeps computers synchronized to within milliseconds over **UDP port `123`** using a fixed **48-byte binary packet**.

### Complete 48-Byte NTP Header Breakdown

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `li_vn_mode` | 1 B | `u8` | Bits `7–6`: **LI** (Leap Indicator: `0` no warning, `3` clock unsynchronized); Bits `5–3`: **VN** (Version: `3` or `4`); Bits `2–0`: **Mode** (`3` Client, `4` Server, `5` Broadcast). |
| `1` | `stratum` | 1 B | `u8` | Distance from atomic/GPS reference clock: `1` = Primary (GPS/atomic), `2–15` = Secondary, `16` = Unsynchronized (`0` = Kiss-o'-Death). |
| `2` | `poll` | 1 B | `i8` | Max interval between messages as $2^{\text{poll}}$ seconds (e.g., `6` = $64\text{ s}$). |
| `3` | `precision` | 1 B | `i8` | System clock precision as $2^{\text{precision}}$ seconds (e.g., `-20` $\approx 1\ \mu\text{s}$). |
| `4–7` | `root_delay` | 4 B | `u32` | Total round-trip delay to the primary Stratum 1 reference clock (16.16 fixed-point seconds). |
| `8–11` | `root_dispersion` | 4 B | `u32` | Max error relative to the primary reference clock. |
| `12–15` | `ref_id` | 4 B | `u32` | For Stratum 1: 4-char ASCII tag (`"GPS\0"`, `"NIST"`); for Stratum 2+: IPv4 address (or hash) of upstream NTP server. |
| `16–23` | `ref_ts` | 8 B | `u64` | **Reference Timestamp:** Time when system clock was last set (32-bit seconds since 1900-01-01 + 32-bit fractional seconds). |
| `24–31` | `orig_ts` | 8 B | `u64` | **Originate Timestamp ($T_1$):** Client's send time (echoed back by server). |
| `32–39` | `recv_ts` | 8 B | `u64` | **Receive Timestamp ($T_2$):** Time server received the request. |
| `40–47` | `tx_ts` | 8 B | `u64` | **Transmit Timestamp ($T_3$):** Time server sent the reply. |

Using $T_1, T_2, T_3$, and the client's arrival time $T_4$, NTP computes both **round-trip network delay** $\delta = (T_4 - T_1) - (T_3 - T_2)$ and **clock offset** $\theta = \frac{(T_2 - T_1) + (T_3 - T_4)}{2}$!

---

## 4. MQTT — Message Queuing Telemetry Transport (`TCP port 1883`, Trail ID `7100`)

Designed for battery-powered sensors and smart-home devices (Home Assistant, ESP32, AWS IoT), **MQTT** is an ultra-lightweight **publish/subscribe** protocol running over **TCP port `1883`** (or `8883` over TLS). Instead of devices talking directly to each other, everyone connects to a central **Broker**.

### MQTT Fixed Header (`2+` Bytes)

| Byte | Field | Meaning & Technical Details |
| :--- | :--- | :--- |
| `0` | `fixed_hdr` | Upper 4 bits = **Message Type** (`1` CONNECT, `2` CONNACK, `3` PUBLISH, `4` PUBACK, `8` SUBSCRIBE, `9` SUBACK, `12` PINGREQ, `13` PINGRESP, `14` DISCONNECT); Lower 4 bits = **Flags** (`DUP` bit 3, `QoS` bits 2–1 [`0`/`1`/`2`], `RETAIN` bit 0). |
| `1+` | `rem_len` | **Remaining Length:** Variable-byte integer (1–4 bytes; MSB `0x80` = continuation bit) giving the byte count of Variable Header + Payload. |

For a `PUBLISH` (`msg_type == 3`), the variable header contains a 2-byte topic length + UTF-8 topic string (e.g., `sensors/livingroom/temp`), optional 2-byte Packet Identifier (if `QoS > 0`), and the raw payload (e.g., `{"temp": 22.4}`).

---

## 5. SNMP — Simple Network Management Protocol (`UDP ports 161/162`, Trail ID `7110`)

Network switches, printers, and UPS units expose health metrics (interface byte counters, CPU load, link-up/down alerts) via **SNMP**:
- **Polling (`UDP port 161`):** Monitoring server sends `GetRequest` (`0xa0`) or `GetNextRequest` (`0xa1`); device replies with `GetResponse` (`0xa2`).
- **Traps (`UDP port 162`):** Device proactively pushes an urgent `Trap` (`0xa7`) when a power supply fails or a port flaps.

SNMP encodes everything using **ASN.1 BER (Basic Encoding Rules)**—nested `[Tag] [Length] [Value]` triplets:
- `0x30` = `SEQUENCE` (outer SNMP message wrapper)
- `0x02` = `INTEGER` (SNMP version: `0` = v1, `1` = v2c, `3` = v3; Request ID; Error status)
- `0x04` = `OCTET STRING` (v1/v2c **Community String** like `"public"` or `"private"`—sent in plaintext!)
- `0x06` = `OBJECT IDENTIFIER` (**OID** like `1.3.6.1.2.1.1.1.0` = `sysDescr.0`)

---

## Byte-by-Byte Hex Walkthroughs

### Walkthrough A: 48-Byte NTP Client Request (`id 7070`)

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
0000:   23 00 06 ec 00 00 00 00 00 00 00 00 00 00 00 00   li_vn_mode..ref_id (0–15)
0010:   00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00   ref_ts + orig_ts (16–31)
0020:   00 00 00 00 00 00 00 00 e8 a1 4f 20 80 00 00 00   recv_ts (32–39) + tx_ts (40–47)
```

- **`23`** (`li_vn_mode`): Binary `00 100 011` → `LI = 0` (no leap warning), `VN = 4` (NTPv4), **`Mode = 3` (Client Request)**.
- **`00`** (`stratum`): `0` (unspecified in client requests).
- **`06`** (`poll`): $2^6 = 64\text{ s}$ poll interval.
- **`ec`** (`precision`): Signed `i8` `-20` ($2^{-20} \approx 0.95\ \mu\text{s}$).
- **`e8 a1 4f 20 80 00 00 00`** (`tx_ts`): `0xe8a14f20` seconds since Jan 1, 1900, plus `0.5` seconds (`0x80000000`).

### Walkthrough B: MQTT `PUBLISH` Packet (`id 7100`)

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
0000:   30 13                                             Fixed Header: PUBLISH (QoS 0), RemLen=19
0002:   00 09 74 65 6d 70 2f 72 6f 6f 6d                  Topic Len (9) + "temp/room"
000d:   7b 22 74 22 3a 32 32 7d                           Payload: {"t":22}
```

- **`30`** (`fixed_hdr`): Upper nibble `3` = **`PUBLISH`**, lower nibble `0` = `DUP=0, QoS=0, RETAIN=0`.
- **`13`** (`rem_len`): `0x13` = **`19` bytes** follow (`0x0002` through `0x0014`).
- **`00 09`** + **`74 65 6d 70 2f 72 6f 6f 6d`**: 2-byte topic length (`9`) + `"temp/room"`.
- **`7b 22 74 22 3a 32 32 7d`**: JSON payload `{"t":22}` (`8` bytes). Notice: $2 + 9 + 8 = 19$ bytes!

---

## Deep Dive: Decoding ASN.1 BER in SNMP (`id 7110`)

Unlike NTP's fixed offsets or MQTT's compact bitfields, **SNMP** uses **ASN.1 Basic Encoding Rules (BER)**, where every value is self-describing as `[Tag] [Length] [Value]`. Even a tiny SNMPv2c `GetRequest` for `sysUpTime.0` (`1.3.6.1.2.1.1.3.0`) is a neat nested tree:

```text
Offset  Hex Bytes                                         Decoded ASN.1 BER Structure
------  ------------------------------------------------  ----------------------------------
0000:   30 27                                             SEQUENCE (total 39 bytes follow)
0002:   02 01 01                                          INTEGER (len 1): version = 1 (SNMPv2c)
0005:   04 06 70 75 62 6c 69 63                           OCTET STRING (len 6): "public"
000d:   a0 1a                                             GetRequest-PDU (len 26)
000f:   02 04 1a 2b 3c 4d                                 INTEGER: request-id = 0x1a2b3c4d
0015:   02 01 00                                          INTEGER: error-status = 0 (noError)
0018:   02 01 00                                          INTEGER: error-index = 0
001b:   30 0c                                             SEQUENCE: VarBindList (len 12)
001d:   30 0a                                             SEQUENCE: VarBind (len 10)
001f:   06 08 2b 06 01 02 01 01 03 00                     OID: 1.3.6.1.2.1.1.3.0 (sysUpTime.0)
0029:   05 00                                             NULL (placeholder for value in Get)
```

Notice two clever ASN.1 quirks you will see in every SNMP packet:
1. **`0x2b` at byte `0x0021`:** The first two OID numbers (`1` and `3`) are packed into a single byte using the formula $40 \times 1 + 3 = 43 = \text{0x2b}$! So every standard Internet OID (`1.3.6.1...`) begins with `06 <len> 2b 06 01...`.
2. **`05 00` (`NULL`):** In a `GetRequest`, the requested OID is paired with a zero-length `NULL`; in the `GetResponse` (`0xa2`), the agent replaces `05 00` with the actual value (such as `43 04 ...` `TimeTicks` or `04 ...` `OCTET STRING`).

---

## MQTT QoS Levels & Topic Wildcards at a Glance

When debugging IoT devices in Readwire (`tcp_port == 1883`), pay close attention to the **QoS** bits (`(fixed_hdr & 0x06) >> 1`) in `PUBLISH` packets:
- **QoS `0` (At most once):** Fire-and-forget; no `PUBACK` reply. Best for high-frequency telemetry where an occasional dropped reading is harmless.
- **QoS `1` (At least once):** Includes a 2-byte **Packet Identifier** after the topic; receiver replies with **`PUBACK` (`0x40`)**. Guarantees delivery, though duplicates can occur on reconnect.
- **QoS `2` (Exactly once):** Four-step handshake (`PUBLISH` → `PUBREC` → `PUBREL` → `PUBCOMP`). Highest overhead; reserved for billing or critical commands.

Also watch the **`RETAIN`** bit (`fixed_hdr & 0x01`) on `PUBLISH` and the **`Clean Session`** flag in `CONNECT`: a retained message stays stored on the broker so any new subscriber immediately receives the last known sensor state upon subscribing, while wildcard subscriptions (`+` for single level like `sensors/+/temp`, `#` for multi-level like `sensors/#`) appear as plain UTF-8 topic strings inside `SUBSCRIBE` (`0x82`) packets.

### Understanding SMTP Relay & Authentication Failures

When troubleshooting email delivery on ports `25`, `465`, or `587`, look at the 3-digit SMTP reply codes before `STARTTLS`: `2xx` means success (`220` greeting, `250` OK, `235` Auth succeeded), `3xx` requests more input (`354 End data with <CR><LF>.<CR><LF>`), `4xx` signals a temporary retryable error (`421` rate limit, `450` greylisting), and `5xx` is a permanent rejection (`535` bad credentials, `550` relay denied or SPF/DKIM policy failure).

---

## Readwire UI Workflows

1. **Decoding Plaintext FTP, SMTP & MQTT:**
   - Filter by port (`dst_port == 21`, `25`, `1883`) and right-click → **Translate Unencrypted Data** to read FTP commands, SMTP envelopes, or MQTT JSON topics/payloads directly.
   - On FTP, always watch the `227 Entering Passive Mode` response—note the calculated high port so you can filter the separate Data Channel TCP stream!
2. **Inspecting NTP & SNMP:**
   - Filter `src_port == 123 || dst_port == 123` for NTP; `src_port == 161 || dst_port == 161 || dst_port == 162` for SNMP.
   - Check `li_vn_mode` and `stratum` in NTP replies: if `stratum == 16` or `LI == 3`, the upstream NTP server itself is unsynchronized!

---

## Troubleshooting Utility & Telemetry Protocols

| Protocol | Symptom | What to Look For in Readwire |
| :--- | :--- | :--- |
| **FTP** | Login works (`230`), but `ls` / `RETR` hangs | Client used `PORT` (Active) behind NAT; switch to `PASV` or check if the passive data port is blocked by a firewall. |
| **SMTP** | Mail rejected with `550` or `535` | Use **Follow Stream** on port `25`/`587` before `STARTTLS` (or on plaintext relays) to read the exact `5xx` error text. |
| **NTP** | System clock drifts despite NTP running | Outbound `Mode 3` requests (`dst_port == 123`) get zero `Mode 4` replies, or `stratum == 0` (`RATE` Kiss-o'-Death throttling). |
| **MQTT** | IoT device keeps disconnecting every ~90s | Check `CONNECT` Keep Alive timer vs. `PINGREQ` (`0xc0 0x00`) / `PINGRESP` (`0xd0 0x00`). Missing pings cause broker timeout! |
| **SNMP** | Polling times out with no reply | Wrong v2c Community String (`0x04` octet string)—by design, SNMP agents **silently drop** requests with a bad community string! |
