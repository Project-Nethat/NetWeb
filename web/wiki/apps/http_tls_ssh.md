# HTTP, TLS & SSH (Trail IDs 7010, 7020, 7030)

If DNS and DHCP are the backstage crew setting up the stage, **HTTP**, **TLS**, and **SSH** are the main performers. Almost every web page, REST API, mobile app backend, and remote terminal session you touch runs over one of these three TCP-based protocols.

In Readwire, Trail identifies all three using **magic-byte signatures** rather than just port numbers (`id 7010` for HTTP, `id 7020` for SSH, `id 7030` for TLS). That means whether your web app runs on port `80`, `8080`, or `3000`, or your TLS proxy listens on `443` or `8443`, Readwire still spots it immediately.

---

## 1. HTTP — Hypertext Transfer Protocol (Trail ID `7010`)

Think of **HTTP/1.1 (RFC 9112)** as a polite, human-readable conversation written in plain ASCII. A client sends a **Request** (a verb, a path, headers, and an optional body), and the server sends back a **Response** (a 3-digit status code, headers, and the requested HTML, JSON, or image).

### How Trail Matches HTTP (`id 7010`)

Readwire matches HTTP when the start of the TCP payload begins with an HTTP request method (`GET `, `POST `, `PUT `, `DELETE `, `HEAD `, `OPTIONS `, `PATCH `) or an HTTP response status line (`HTTP/`).

### Anatomy of an HTTP/1.1 Message

Every HTTP/1.1 message has three parts separated by CRLF (`\r\n`, hex `0d 0a`):

1. **Start Line:**
   - Request: `GET /api/packets?limit=50 HTTP/1.1\r\n`
   - Response: `HTTP/1.1 200 OK\r\n`
2. **Headers (`Key: Value\r\n`):**
   - `Host: example.com` (mandatory in HTTP/1.1 so one server IP can host many domains!)
   - `Content-Type: application/json`
   - `Content-Length: 42` (or `Transfer-Encoding: chunked` when streaming unknown lengths)
   - `Connection: keep-alive` (reuses the same TCP socket for multiple requests)
3. **Blank Line (`\r\n\r\n`, hex `0d 0a 0d 0a`) + Body:**
   - Everything after `\r\n\r\n` is the HTTP body (JSON, HTML, binary file, or compressed `gzip` bytes).

### Essential HTTP Status Codes

| Range | Category | Key Codes You Will Debug |
| :--- | :--- | :--- |
| **`2xx`** | **Success** | `200 OK`, `201 Created`, `204 No Content` |
| **`3xx`** | **Redirection** | `301 Moved Permanently`, `302 Found`, `304 Not Modified` (cached!) |
| **`4xx`** | **Client Error** | `400 Bad Request`, `401 Unauthorized` (need login), `403 Forbidden` (no permission), `404 Not Found`, `429 Too Many Requests` |
| **`5xx`** | **Server Error** | `500 Internal Server Error`, `502 Bad Gateway` (reverse proxy couldn't reach upstream), `503 Service Unavailable`, `504 Gateway Timeout` |

> [!WARNING]
> **Plaintext HTTP exposes everything!** Anyone on the same Wi-Fi network or upstream ISP can read URLs, `Authorization: Bearer ...` tokens, cookies, and JSON bodies in Readwire using **Translate Unencrypted Data**. That is why modern web traffic wraps HTTP inside **TLS** (HTTPS).

---

## 2. TLS — Transport Layer Security (Trail ID `7030`)

**TLS (1.2 in RFC 5246, 1.3 in RFC 8446)** is the cryptographic armor wrapped around HTTP (making **HTTPS**), SMTP, MQTT, and dozens of other TCP protocols. Every byte of TLS travels inside a simple **5-byte TLS Record Header** followed by the record payload.

### Complete 5-Byte TLS Record Header Breakdown

Readwire matches TLS (`id 7030`) by checking for valid TLS record magic bytes such as `0x1603` (Handshake) or `0x1703` (Application Data):

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `content_type` | 1 B | `u8` | `20` (`0x14`) **ChangeCipherSpec**, `21` (`0x15`) **Alert**, `22` (`0x16`) **Handshake**, `23` (`0x17`) **Application Data** (encrypted!). |
| `1–2` | `version` | 2 B | `u16` | Legacy record version: `0x0301` (TLS 1.0—used in initial `ClientHello` for compatibility!), `0x0302` (TLS 1.1), `0x0303` (TLS 1.2 **and** TLS 1.3 record layer!). |
| `3–4` | `record_len` | 2 B | `u16` | Length of the TLS fragment immediately following byte 4 (max `16384` bytes plaintext, up to `16640` encrypted). |

> [!NOTE]
> **Why does TLS 1.3 still say `0x0303` (TLS 1.2) in the 5-byte record header?** Because buggy middleboxes on the Internet dropped packets when the record version bumped to `0x0304`! So TLS 1.3 pretends to be `0x0303` on the outer record header and negotiates the real `0x0304` version inside the `supported_versions` extension of `ClientHello`/`ServerHello`.

### What You *Can* See in a TLS Capture (Even Without Decryption Keys!)

Even though `content_type == 23` (Application Data) is encrypted with AES-GCM or ChaCha20-Poly1305, the initial **TLS Handshake (`content_type == 22`)** happens in plaintext (in TLS 1.2, `ClientHello` + `ServerHello` + `Certificate`; in TLS 1.3, `ClientHello` + `ServerHello` before encryption kicks in):

1. **`ClientHello` (`handshake_type == 0x01`):**
   - **SNI (Server Name Indication, extension `0x0000`):** Reveals the exact plaintext domain name the client is connecting to (e.g., `api.github.com`)!
   - **ALPN (extension `0x0010`):** Reveals the inner protocol being negotiated (`h2` for HTTP/2, `http/1.1`).
   - **Cipher Suites & JA3/JA4 Fingerprint:** The ordered list of cipher suites and extensions often fingerprints the exact client library (Chrome vs. `curl` vs. Python `requests`).
2. **`ServerHello` (`handshake_type == 0x02`):**
   - Confirms the chosen cipher suite and TLS version (`supported_versions` `0x0304` = TLS 1.3).
3. **`Certificate` (`handshake_type == 0x0b`):**
   - In TLS 1.2, the server's X.509 certificate chain is sent in plaintext (revealing issuer, subject SANs, and expiration dates). In TLS 1.3, certificates are encrypted inside `content_type == 23`.
4. **`Alert` (`content_type == 21`):**
   - Two bytes: `[Level (1=Warning, 2=Fatal)] [Description]`. Common fatal alerts: `40` (`handshake_failure`), `42` (`bad_certificate`), `48` (`unknown_ca`), `70` (`protocol_version`), `80` (`internal_error`).

### TLS 1.2 vs. TLS 1.3 Handshake Speed

- **TLS 1.2 (2 Round-Trips):** `ClientHello` → `ServerHello + Certificate + ServerKeyExchange + ServerHelloDone` → `ClientKeyExchange + ChangeCipherSpec + Finished` → `ChangeCipherSpec + Finished` → Application Data.
- **TLS 1.3 (1 Round-Trip):** `ClientHello` (already includes a `key_share` guess!) → `ServerHello + {EncryptedExtensions + Certificate + CertificateVerify + Finished}` → `{Finished}` + Application Data. Everything after `ServerHello` is already encrypted (`content_type == 23`)!

### HTTP/1.1 vs. HTTP/2 vs. HTTP/3

- **HTTP/1.1:** Plaintext ASCII over TCP; one request at a time per connection (browsers open up to 6 parallel TCP sockets).
- **HTTP/2 (ALPN `h2`):** Binary multiplexed frames (`HEADERS`, `DATA`, `SETTINGS`) over a *single* TLS/TCP connection, using **HPACK** header compression.
- **HTTP/3 (ALPN `h3`):** Runs over **QUIC (UDP `443`)** instead of TCP to eliminate TCP head-of-line blocking.

---

## 3. SSH — Secure Shell (Trail ID `7020`)

**SSH (`TCP port 22`, Trail ID `7020`, RFC 4253)** provides encrypted remote terminal access, port forwarding, and file transfers (`SFTP`/`SCP`). Like TLS, it begins with a tiny plaintext phase before switching to full encryption.

### How an SSH Session Transitions from Plaintext to Encrypted

1. **Plaintext Version Exchange (`ascii[0, 4] == "SSH-"`):**
   - Both client and server immediately send an ASCII line ending in `\r\n`, such as:
     `SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13\r\n`
   - *Security note:* This banner is always unencrypted, which is how Readwire's `id 7020` rule spots SSH on any port—and how defenders audit OpenSSH versions across a network!
2. **Binary Packet Protocol (Key Exchange → Encrypted):**
   - After the banner, SSH switches to binary packets (`packet_length` 4 B + `padding_length` 1 B + `payload` + `padding` + `MAC`).
   - `SSH_MSG_KEXINIT` (`20`) negotiates key exchange (`curve25519-sha256`), encryption (`chacha20-poly1305@openssh.com`, `aes256-gcm@openssh.com`), and host key algorithms (`ssh-ed25519`).
   - Once `SSH_MSG_NEWKEYS` (`21`) is exchanged, every subsequent packet—including username/key authentication and all terminal keystrokes—is completely encrypted (high Shannon entropy ~`7.99`).

---

## Byte-by-Byte Hex Walkthroughs

### Walkthrough A: HTTP `GET` Request (`id 7010`)

```text
Offset  Hex Bytes                                         ASCII
------  ------------------------------------------------  ----------------
0000:   47 45 54 20 2f 68 65 61 6c 74 68 20 48 54 54 50   GET /health HTTP
0010:   2f 31 2e 31 0d 0a 48 6f 73 74 3a 20 6c 6f 63 61   /1.1..Host: loca
0020:   6c 68 6f 73 74 0d 0a 0d 0a                        lhost....
```

- `47 45 54 20` = `"GET "` (matches Trail HTTP rule `id 7010`).
- `2f 68 65 61 6c 74 68` = `"/health"`.
- `0d 0a` = `\r\n` separating the request line from `Host: localhost`.
- `0d 0a 0d 0a` = `\r\n\r\n` terminating the headers (0-byte body).

### Walkthrough B: TLS `ClientHello` Record Header (`id 7030`)

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
0000:   16 03 01 02 00                                    TLS Record Header (5 B)
0005:   01 00 01 fc 03 03 ...                             Handshake: ClientHello (0x01)
```

- **`16`** (`content_type`): `22` = **Handshake**.
- **`03 01`** (`version`): `0x0301` (TLS 1.0 legacy record version for `ClientHello`).
- **`02 00`** (`record_len`): `0x0200` = **`512` bytes** of handshake data follow byte `0x0004`.
- **`01`** (at `0x0005`): Handshake Type `1` = **`ClientHello`**, length `0x0001fc` (`508` bytes), client version `0x0303` (TLS 1.2).

---

## Readwire UI Workflows

1. **Decoding Plaintext HTTP & SSH Banners:**
   - Right-click any HTTP or SSH banner packet and click **Translate Unencrypted Data** to read the headers, JSON body, or `SSH-2.0-...` software string cleanly.
   - Use **Follow Stream** on HTTP/1.1 connections to read full request/response pairs across multiple TCP segments.
2. **Inspecting Encrypted TLS & SSH Payloads:**
   - On `content_type == 23` (TLS App Data) or post-`NEWKEYS` SSH, **Translate Unencrypted Data** flags the payload as high-entropy / encrypted rather than showing garbage.
   - Filter TLS handshakes specifically with `content_type == 22` or TLS errors with `content_type == 21` (Alerts).

---

## Practical TLS & SSH Inspection Scenarios

### Scenario 1: Reading SNI & ALPN Inside a TLS `ClientHello`

Even when you cannot decrypt HTTPS traffic, the initial `ClientHello` (`content_type == 22`, handshake type `0x01`) reveals critical metadata in plaintext. Look in the Hex Pane after the 32-byte Client Random and Session ID:
- **Cipher Suites list:** A sequence of 2-byte IDs such as `0x1301` (`TLS_AES_128_GCM_SHA256`), `0x1302` (`TLS_AES_256_GCM_SHA384`), `0x1303` (`TLS_CHACHA20_POLY1305_SHA256`), and `0xc02f` (`TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256`).
- **Extensions TLV block:**
  - Extension **`0x0000` (`server_name` / SNI):** Contains the exact ASCII hostname (e.g., `api.example.com`) so a shared reverse proxy knows which TLS certificate to present before decryption even begins.
  - Extension **`0x0010` (`application_layer_protocol_negotiation` / ALPN):** Lists protocols in preference order, such as `h2` (`68 32`) followed by `http/1.1` (`68 74 74 70 2f 31 2e 31`).
  - Extension **`0x002b` (`supported_versions`):** Lists `0x0304` (TLS 1.3) and `0x0303` (TLS 1.2).

### Scenario 2: Spotting HTTP Keep-Alive vs. Connection Churn

In Readwire, filter `dst_port == 80 || src_port == 80` and watch the TCP `src_port` of HTTP requests:
- **Healthy Keep-Alive:** You see one `SYN` → `SYN-ACK` → `ACK`, followed by `GET /index.html`, `GET /app.js`, and `GET /style.css` all sharing the **same ephemeral `src_port`**.
- **Connection Churn:** Every single `GET` opens a brand-new `src_port` with a fresh 3-way handshake and closes with `FIN-ACK` (`Connection: close`). That wastes round-trips and can exhaust ephemeral ports (`TIME_WAIT`) on busy servers.

### Scenario 3: Auditing SSH Key-Exchange Algorithms & Brute-Force Storms

Filter `dst_port == 22 || src_port == 22`:
- **Normal interactive session:** One `SYN`, one pair of `SSH-2.0-...` banners, one `KEXINIT` exchange, and then steady small encrypted packets as you type.
- **Brute-force / Scanner noise:** Dozens of connections per second from the same `src_ip` that exchange `SSH-2.0-libssh...` or `SSH-2.0-Go` banners and immediately tear down with `FIN` or `RST` after 3–5 encrypted auth packets.

### Scenario 4: Detecting TLS Downgrade or Corporate MITM Inspection

In corporate environments or when debugging an SSL-inspecting proxy, compare the server's `Certificate` (in TLS 1.2) or the `ServerHello` cipher/extension choices against what you expect. A corporate TLS-intercepting proxy terminates your browser's TLS session on the firewall, re-signs the leaf certificate using an internal Enterprise Root CA, and opens a *second* TLS session to the real website. If a CLI tool (`curl`, `git`, Python `pip`) fails with `Alert 48 (unknown_ca)` or `Alert 42 (bad_certificate)` right after receiving the server's certificate flight, it usually means the CLI tool does not trust the proxy's custom Root CA even though your system browser does!

---

## Troubleshooting HTTP, TLS & SSH

| Symptom | Root Cause | Diagnostic Clues in Readwire |
| :--- | :--- | :--- |
| **HTTPS fails immediately after `ClientHello`** | TLS version or cipher mismatch, or SNI blocked | Look for a `content_type == 21` (Alert) with Fatal (`0x02`) + `0x28` (`handshake_failure`) or an immediate TCP `RST`. |
| **Browser shows "Untrusted Certificate"** | Self-signed, expired, or wrong-CN cert (or MITM proxy) | In TLS 1.2, inspect the `Certificate` message (`0x0b`); in TLS 1.3, check if `Alert 42/48` comes from the *client* right after the server's encrypted cert flight! |
| **HTTP `502 Bad Gateway` behind Nginx/Envoy** | Reverse proxy couldn't reach backend | Capture on the loopback/internal interface: you'll see the proxy's TCP `SYN` to the backend port getting `RST-ACK` or timing out. |
| **HTTP `413` or chunked body cut off** | Reverse proxy body limit or missing `\r\n\r\n` | Use **Follow Stream** to check `Content-Length` against actual bytes transmitted before the server sends `413` or `RST`. |
| **SSH hangs right after `SSH-2.0-...` banner** | MTU / large `KEXINIT` packet dropped | The `SSH-2.0` banner is tiny (~40 B) and succeeds, then the large `KEXINIT` (~1,400 B) is lost on a low-MTU VPN tunnel. |

For the specialized utility, email, time-sync, IoT, and network-management protocols, continue to [FTP, SMTP, NTP, MQTT & SNMP](ftp_smtp_ntp_mqtt_snmp.md).
