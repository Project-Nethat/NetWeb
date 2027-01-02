# Application Layer (L7) Dissection Overview

Everything you have read about Layer 2, Layer 3, and Layer 4 exists for one reason: to safely carry **Layer 7 (Application Layer)** data from a program on one computer to a program on another. When you open a web page, look up a domain name, grab an IP address from your router, or check your email, the bytes inside the TCP segment or UDP datagram belong to Layer 7.

Think of L2–L4 as the postal trucks, highways, and apartment building mailboxes, and **Layer 7 as the actual language written inside the letter**. One envelope might contain a plain English postcard (**HTTP** or **SMTP**), another might contain a compact binary form (**DNS**, **DHCP**, **NTP**), and another might be written in an unbreakable cipher (**TLS** or **SSH**).

In Readwire, **Layer 7 dissectors** (Trail IDs `7000–7110`) sit at the top of the protocol stack. Unlike L2/L3/L4—where every outer header explicitly names the inner protocol via `ethertype` or `ip_proto`—Layer 4 (TCP and UDP) has **no "protocol name" field**! It only has 16-bit port numbers (`src_port` and `dst_port`). That means Readwire's **Trail** engine has to be much smarter to identify what is inside.

---

## How Readwire Identifies Application Protocols

Readwire uses two complementary strategies to match L7 protocols:

### 1. By Transport Port (Well-Known & Registered Ports)

For binary protocols with fixed, standardized ports and no universal ASCII signature, Trail checks `src_port` or `dst_port`:
- `port == 53` → **DNS** (`id 7000`)
- `port == 67 || port == 68` → **DHCP** (`id 7060`)
- `port == 123` → **NTP** (`id 7070`)
- `port == 161 || port == 162` → **SNMP** (`id 7110`)
- `port == 1883` → **MQTT** (`id 7100`)
- `port == 1900` → **SSDP** (`id 7090`)
- `port == 5353` → **mDNS** (`id 7080`)

### 2. By Magic Bytes / Signatures (Deep Content Inspection)

What if a developer runs a local web server on port `8080` or `3000`, or an HTTPS proxy on `8443`, or SSH on `2222`? Port-based matching alone would label that traffic as "Unknown TCP Payload"! Instead, Trail inspects the first few bytes of the L4 payload:
- **`ascii[0, 4] == "GET "`**, `"POST"`, `"PUT "`, `"HEAD"`, `"HTTP"` → **HTTP** (`id 7010`)
- **`ascii[0, 4] == "SSH-"`** → **SSH** (`id 7020`)
- **`bytes[0, 2] == 0x1603`** (TLS Handshake) or **`0x1703`** (TLS Application Data) → **TLS** (`id 7030`)
- **`USER `**, **`PASS `**, **`220 `**, **`230 `**, **`RETR `**, **`STOR `** → **FTP** (`id 7040`)
- **`EHLO `**, **`HELO `**, **`MAIL `**, **`RCPT `** → **SMTP** (`id 7050`)

> [!TIP]
> **Magic-byte matching beats port spoofing!** Even if malware hides an SSH tunnel on port `443` or an HTTP C2 channel on port `53`, Trail's signature rules still catch the `SSH-2.0-...` banner or `GET /` request line immediately.

---

## Complete L7 Protocol & Trail ID Directory

| Protocol | Trail ID | Transport | Match Rule (Port / Magic) | Payload Format |
| :--- | :--- | :--- | :--- | :--- |
| **DNS** | `7000` | UDP / TCP `53` | Port `53` | Compact binary + length-prefixed labels |
| **HTTP** | `7010` | TCP | ASCII magic (`GET `, `POST`, `HTTP/`, etc.) | Plaintext headers + body (JSON, HTML, etc.) |
| **SSH** | `7020` | TCP | ASCII magic (`SSH-`) | Plaintext banner, then binary encrypted |
| **TLS** | `7030` | TCP | Byte magic (`0x1603`, `0x1703`, `0x1403`, `0x1503`) | 5-byte record header + handshake/encrypted data |
| **FTP** | `7040` | TCP `21` | ASCII magic (`USER `, `PASS `, `220 `, `RETR `, etc.) | Plaintext command/response lines |
| **SMTP** | `7050` | TCP `25`/`587` | ASCII magic (`EHLO `, `HELO `, `MAIL `, `RCPT `) | Plaintext mail relay commands |
| **DHCP** | `7060` | UDP `67`/`68` | Ports `67`/`68` + `0x63825363` magic cookie | Fixed BOOTP header + TLV options |
| **NTP** | `7070` | UDP `123` | Port `123` | Fixed 48-byte binary timestamp packet |
| **mDNS** | `7080` | UDP `5353` | Port `5353` (`224.0.0.251` / `ff02::fb`) | DNS wire format over multicast |
| **SSDP** | `7090` | UDP `1900` | Port `1900` (`239.255.255.250`) | HTTP-like plaintext (`M-SEARCH`, `NOTIFY`) |
| **MQTT** | `7100` | TCP `1883` | Port `1883` | Variable-length binary (`CONNECT`, `PUBLISH`) |
| **SNMP** | `7110` | UDP `161`/`162` | Ports `161`/`162` | ASN.1 BER-encoded OIDs & values |

---

## Plaintext vs. Encrypted Payloads: Entropy & Readability

When you look at an unfamiliar L7 payload in the Hex Pane, how can you tell at a glance whether it is **plaintext**, **compressed**, or **encrypted**?

In Readwire, right-click any packet or `.trs` tree field and choose **Translate Unencrypted Data**. Behind the scenes, Readwire evaluates two mathematical properties of the payload bytes:

1. **Printable ASCII Ratio:** Plaintext protocols (HTTP, FTP, SMTP, SSDP, DNS labels, SSH banners) consist mostly of bytes in `0x20–0x7e` plus `\r` (`0x0d`) and `\n` (`0x0a`). The printable ratio is typically **> 85%**.
2. **Shannon Entropy (0.0 to 8.0 bits per byte):**
   - **Plaintext English/JSON/HTTP:** Low entropy (~`3.5 – 5.0` bits/byte), because characters like `e`, `t`, `:`, `/`, and spaces repeat constantly.
   - **Structured Binary (DNS, DHCP, NTP, TLS Handshake):** Moderate entropy (~`4.5 – 6.5` bits/byte), with lots of `0x00` padding bytes and repeating lengths/flags.
   - **Encrypted or Compressed (TLS App Data, SSH, WPA2-CCMP, gzip):** Very high entropy (**`7.8 – 8.0` bits/byte**). Every byte value `0x00–0xff` appears almost uniformly at random.

> [!IMPORTANT]
> When **Translate Unencrypted Data** detects high-entropy / encrypted traffic (such as TLS `content_type == 23` Application Data or post-key-exchange SSH), Readwire cleanly flags it as **high-entropy / encrypted** instead of dumping garbled control characters onto your screen.

---

## Port Ranges & Multi-Layer Protocol Transitions

When reading L4 headers to guess L7 protocols, it helps to know how **IANA divides the 16-bit port space (`0–65535`)**:
- **`0–1023` (Well-Known / System Ports):** Reserved for core services (`21` FTP, `22` SSH, `25` SMTP, `53` DNS, `67/68` DHCP, `80` HTTP, `123` NTP, `161/162` SNMP, `443` HTTPS). On Linux/macOS, binding below `1024` traditionally requires root/CAP_NET_BIND_SERVICE.
- **`1024–49151` (Registered Ports):** Assigned to specific applications (`1883` MQTT, `1900` SSDP, `5353` mDNS, `8080` HTTP-alt).
- **`49152–65535` (Dynamic / Ephemeral Ports):** Chosen temporarily by the client OS as `src_port` for outbound connections (note: Linux kernels often use `32768–60999` by default).

### Opportunistic Encryption (`STARTTLS`)

Notice that a single TCP stream can **switch L7 protocols mid-connection**! In **SMTP (`25`/`587`)** or **FTP (`21`)**, the connection begins in plaintext ASCII (`id 7050` or `7040`), negotiates `STARTTLS` / `AUTH TLS`, and then immediately transitions to **TLS (`id 7030`)** (`0x1603` `ClientHello`) on the *exact same 5-tuple*. Because Trail inspects each packet's magic bytes, Readwire automatically tracks the transition from plaintext commands to TLS handshake and encrypted records!

---

## Text-Based vs. Binary vs. ASN.1 Wire Encodings

As you explore the L7 guides in this section, you will notice three major encoding styles:

1. **Line-Oriented ASCII (HTTP, FTP, SMTP, SSDP):**
   - Human-readable commands separated by `\r\n` (`0x0d 0x0a`), with headers in `Key: Value\r\n` format and a blank line `\r\n\r\n` before the body.
   - *Pros:* Easy to read in a hex dump or `Follow Stream`.
   - *Cons:* Verbose parsing; historically prone to smuggling bugs if parsers disagree on `\r\n` or `Content-Length`.
2. **Fixed-Offset & TLV Binary (DNS, DHCP, NTP, TLS, MQTT):**
   - Packed structs with bitfields, Big-Endian integers, and **Type-Length-Value (TLV)** options.
   - *Pros:* Tiny, fast to parse in C/Rust, unambiguous lengths.
   - *Cons:* Requires a dissector or hex walkthrough to read by eye.
3. **ASN.1 BER (SNMP, X.509 Certificates inside TLS):**
   - Tag-Length-Value tree encoding where every integer, string, and Object Identifier (`OID`) carries its own type tag (`0x02` Integer, `0x04` Octet String, `0x06` OID, `0x30` Sequence).

---

## Byte-by-Byte Hex Walkthrough: Identifying Unknown L7 Traffic

Suppose you capture three mystery TCP payloads on non-standard ports (`8443`, `8080`, `2222`). Look at the first 16 bytes of each L7 payload in Readwire's Hex Pane:

```text
Sample A (port 8080): 47 45 54 20 2f 61 70 69 2f 76 31 20 48 54 54 50   |GET /api/v1 HTTP|
Sample B (port 8443): 16 03 01 02 00 01 00 01 fc 03 03 a4 9b 12 7f 88   |................|
Sample C (port 2222): 53 53 48 2d 32 2e 30 2d 4f 70 65 6e 53 53 48 5f   |SSH-2.0-OpenSSH_|
```

Even with zero port hints, magic-byte inspection tells the whole story in seconds:
- **Sample A:** Starts with `47 45 54 20` (`"GET "`) → **HTTP (`id 7010`)**. High ASCII ratio, low entropy.
- **Sample B:** Starts with `16 03 01` (`content_type = 22` Handshake, `version = 0x0301` TLS 1.0 record header, `record_len = 0x0200` = 512 bytes), followed by `01` (`ClientHello`) → **TLS (`id 7030`)**.
- **Sample C:** Starts with `53 53 48 2d` (`"SSH-"`) → **SSH (`id 7020`)** plaintext version banner.

---

## Readwire UI Workflows for L7 Analysis

1. **Using "Translate Unencrypted Data":**
   - Right-click any packet or `.trs` tree node → **Translate Unencrypted Data** to immediately decode ASCII payloads or verify whether a payload is encrypted.
2. **Reassembling Multi-Packet L7 Messages:**
   - HTTP responses, TLS certificates, and MQTT payloads often span multiple TCP segments. Right-click a packet and use **Follow Stream** to view the complete L7 conversation without TCP segmentation seams.
3. **Filtering by L7 Protocol or Trail ID:**
   - Filter directly by protocol name or port/magic fields (e.g., `dst_port == 53`, `tx_id`, `content_type == 22`).
4. **Spotting Plaintext Credentials:**
   - Filter for `FTP` (`id 7040`), `SMTP` (`id 7050`), or unencrypted `HTTP` (`id 7010`) in security audits to verify no passwords or API tokens are crossing the wire in plaintext.

---

## Practical L7 Triage: A 60-Second Playbook in Readwire

When you open an unfamiliar `.pcap` or live capture with thousands of packets, jumping straight to random payloads is overwhelming. Instead, work top-down through Layer 7 using this quick triage workflow:

1. **Start with Discovery & Bootstrap (`UDP 67/68`, `53`, `5353`, `1900`):**
   - Check DHCP first if a device has no connectivity—did it get an IP, subnet mask, and DNS server (`Option 6`)?
   - Check DNS (`port == 53`) next—are domain names resolving (`RCODE == 0`), returning `NXDOMAIN` (`3`), or timing out?
2. **Audit Unencrypted vs. Encrypted Traffic:**
   - Look for plaintext protocols (`HTTP`, `FTP`, `SMTP`, `MQTT` on `1883`, `SNMP` v1/v2c) where **Translate Unencrypted Data** immediately exposes full commands, URLs, or community strings.
   - For TLS (`id 7030`) and SSH (`id 7020`), focus on the **initial handshake** (`ClientHello` SNI/ALPN, `Certificate` in TLS 1.2, `Alert` codes, or `SSH-2.0-...` banners) since post-handshake payloads are high-entropy ciphertext.
3. **Spot Non-Standard Port Services:**
   - Filter for `ip_proto == 6` on unusual ports (`8080`, `8443`, `2222`, `9000`) and check whether Trail's magic-byte rules (`HTTP`, `TLS`, `SSH`) still classify them—this is one of the fastest ways to spot developer test servers, reverse proxies, or tunneled traffic.
4. **Check for Segmentation vs. Truncation:**
   - If an HTTP JSON body or TLS certificate looks cut off in a single packet, use **Follow Stream** to reassemble the TCP stream, and verify `caplen == wirelen` so you know the capture itself wasn't truncated at `snaplen`.
5. **Correlate Control-Plane Errors with L7 Failures:**
   - Never debug Layer 7 in isolation! If an HTTP, MQTT, or DNS request gets no reply, immediately remove your L7 filter and check whether an **ICMP (`id 3020`)** or **ICMPv6 (`id 3040`)** error, a **TCP `RST` (`0x004`)**, or an **ARP/NDP failure** occurred on the exact same 5-tuple or destination IP. Many "application hangs" are actually Layer 3 routing drops, firewall rejections (`Type 3 Code 13`), or Path MTU blackholes masquerading as silent L7 timeouts.

---

## Troubleshooting L7 Dissection

| Symptom in Readwire | Likely Cause | How to Fix / Investigate |
| :--- | :--- | :--- |
| **HTTP or TLS shows as raw TCP bytes** | Connection started mid-stream or segmented across packets | Check if the first packet of the stream was missed, or use **Follow Stream** to inspect the full payload. |
| **TLS `ClientHello` visible, then garbled bytes** | Normal TLS encryption! | After `ChangeCipherSpec` / `Finished`, `content_type == 23` is AES-GCM/ChaCha20 encrypted. You can only inspect metadata (SNI, ALPN, Certs) unless keys are logged. |
| **Protocol misidentified on non-standard port** | Port-based rule matched a different app | Check the first 8 bytes in the Hex Pane; magic-byte protocols take precedence over generic port guesses. |
| **Truncated L7 fields at end of packet** | Capture `snaplen` too small | Verify `caplen == wirelen` in the packet summary; re-capture with full packet length (`-s 0`). |

Dive into specific Application Layer protocols next: [DNS, mDNS & SSDP](dns_mdns_ssdp.md), [DHCP](dhcp.md), [HTTP, TLS & SSH](http_tls_ssh.md), or [FTP, SMTP, NTP, MQTT & SNMP](ftp_smtp_ntp_mqtt_snmp.md).
