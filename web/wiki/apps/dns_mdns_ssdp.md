# DNS, mDNS & SSDP (Trail IDs 7000, 7080, 7090)

Before your browser can open a TCP connection to `example.com`, it needs an IP address. Nobody memorizes `93.184.216.34` or `2606:2800:21f:cb07:6820:80da:af6b:8b2c`, so your computer asks **DNS (Domain Name System)**—the Internet's distributed phonebook—to translate human names into IP addresses.

And when you are at home trying to cast a video to your living-room TV or print to a wireless printer without typing any IP address at all, two local zero-configuration cousins take over: **mDNS** (used by Apple AirPrint, Bonjour, Chromecast, and Linux Avahi) and **SSDP** (used by UPnP smart TVs, routers, and media servers).

In Readwire, these three discovery protocols live under Trail IDs **`7000` (DNS)**, **`7080` (mDNS)**, and **`7090` (SSDP)**.

---

## 1. DNS — Domain Name System (`UDP/TCP port 53`, Trail ID `7000`)

Most DNS queries travel over **UDP port `53`** because a single 40-byte request and 60-byte response finishes in one round-trip with zero handshake overhead. When a response exceeds the UDP size limit (typically `512` bytes for classic DNS, or `1232–4096` bytes with EDNS0), or during zone transfers (`AXFR`), DNS automatically retries over **TCP port `53`**—and in both cases, the DNS message format is identical (TCP simply prepends a 2-byte length prefix).

### Complete 12-Byte DNS Header Breakdown

Every DNS query and every DNS reply begins with the exact same **12-byte header**:

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0–1` | `tx_id` | 2 B | `u16` | **Transaction ID:** Random 16-bit number chosen by the client; the server copies it into the reply so the client can match answers to questions. |
| `2–3` | `flags` | 2 B | `u16` | Bitfield controlling query/reply direction, recursion, truncation, and error status (see bit table below). |
| `4–5` | `qdcount` | 2 B | `u16` | Number of entries in the **Question** section (almost always `1`). |
| `6–7` | `ancount` | 2 B | `u16` | Number of **Answer** Resource Records (`0` in queries, `>= 1` in successful replies). |
| `8–9` | `nscount` | 2 B | `u16` | Number of **Authority** Resource Records (NS records for referrals or SOA for negative answers). |
| `10–11` | `arcount` | 2 B | `u16` | Number of **Additional** Resource Records (glue IPs, or `OPT` record for EDNS0). |
| `12+` | `body` | variable | bytes | Wire-encoded Questions + Resource Records using length-prefixed labels and compression pointers (`0xC0xx`). |

### Decoding the 16-Bit `flags` Field

```text
Bit:  15   14 13 12 11   10    9    8    7   6 5 4   3 2 1 0
    +----+-------------+----+----+----+----+-------+---------+
    | QR |   Opcode    | AA | TC | RD | RA |   Z   |  RCODE  |
    +----+-------------+----+----+----+----+-------+---------+
```

| Bit(s) | Name | Values & Meaning |
| :--- | :--- | :--- |
| `15` (`0x8000`) | **`QR`** | `0` = Query, `1` = Response. |
| `14–11` | **`Opcode`** | `0` = Standard Query, `1` = Inverse Query (obsolete), `2` = Status, `4` = Notify, `5` = Update. |
| `10` (`0x0400`) | **`AA`** | **Authoritative Answer:** Set to `1` if the replying server owns the domain zone directly. |
| `9` (`0x0200`) | **`TC`** | **Truncated:** Set to `1` if the UDP reply was too big—tells the client to retry over **TCP port `53`**! |
| `8` (`0x0100`) | **`RD`** | **Recursion Desired:** Client asks the resolver (`8.8.8.8`, `1.1.1.1`, router) to chase referrals on its behalf. |
| `7` (`0x0080`) | **`RA`** | **Recursion Available:** Server confirms it supports recursive lookups. |
| `3–0` (`0x000f`) | **`RCODE`** | **Response Code:** `0` **NOERROR**, `1` **FORMERR**, `2` **SERVFAIL**, `3` **NXDOMAIN** (domain does not exist), `5` **REFUSED**. |

### Common DNS Record Types (`QTYPE` / `TYPE`)

| Type Value | Name | Purpose |
| :--- | :--- | :--- |
| `1` | **`A`** | Maps hostname → 32-bit **IPv4** address (4-byte RDATA). |
| `2` | **`NS`** | Authoritative Name Server for the domain. |
| `5` | **`CNAME`** | Canonical Name (alias pointing to another hostname). |
| `6` | **`SOA`** | Start of Authority (zone serial, refresh/retry timers, negative TTL). |
| `12` | **`PTR`** | Reverse DNS lookup (`4.3.2.1.in-addr.arpa` → hostname). |
| `15` | **`MX`** | Mail Exchange server + priority. |
| `16` | **`TXT`** | Arbitrary text (SPF, DKIM, domain verification). |
| `28` | **`AAAA`** | Maps hostname → 128-bit **IPv6** address (16-byte RDATA). |
| `33` | **`SRV`** | Service location (`_service._proto.domain` → port + target). |
| `41` | **`OPT`** | EDNS0 pseudo-record (advertises UDP buffer > 512 B and DNSSEC OK). |
| `65` | **`HTTPS`** | Modern SVCB/HTTPS record (advertises HTTP/3 ALPN `h3` + IP hints in one query!). |

### DNS Wire Labels & Compression Pointers (`0xC0xx`)

In DNS packets, `example.com` is **never** stored with dots! Instead, each label is prefixed by its 1-byte length, ending with a `0x00` root byte:
```text
07 65 78 61 6d 70 6c 65  03 63 6f 6d  00
[7] e  x  a  m  p  l  e  [3] c  o  m  [0]
```
To save bytes in replies, DNS uses **message compression** (RFC 1035): if a label's top two bits are `11` (`0xC0`), the 14-bit value is an **offset from byte `0` of the DNS header** where the name continues! For example, `c0 0c` means *"jump to byte `0x0c` (12)—right where the Question's domain name starts!"*

### Recursive vs. Iterative Resolution (What Happens Behind the Scenes)

When your laptop asks `1.1.1.1` or your router (`192.168.1.1`) for `api.example.com` with `RD=1` (**Recursion Desired**), your laptop sends **one** query and waits. Behind the scenes, the recursive resolver performs **iterative** queries (`RD=0`) if the answer isn't cached:
1. Resolver → **Root Server (`.`)**: *"Where is `api.example.com`?"* → Root replies with an Authority referral (`NS`) for `.com` TLD servers.
2. Resolver → **`.com` TLD Server**: *"Where is `api.example.com`?"* → TLD replies with `NS` records for `example.com`'s authoritative nameservers.
3. Resolver → **Authoritative Server (`example.com`)**: *"What is `api.example.com`?"* → Authoritative server replies with `AA=1` and the `A`/`AAAA` IP address!
4. Resolver caches the answer for `TTL` seconds and sends the final reply (`RA=1`) back to your laptop.

> [!NOTE]
> **EDNS0 (`OPT` Record, Type `41`):** Classic DNS limited UDP packets to `512` bytes. Modern queries include an `OPT` pseudo-record in the **Additional** section (`arcount >= 1`) advertising a larger UDP buffer size (typically `1232` bytes to avoid IPv4/IPv6 fragmentation) and the `DO` (DNSSEC OK) bit.

---

## 2. mDNS — Multicast DNS (`UDP port 5353`, Trail ID `7080`)

When you type `printer.local` or open AirDrop, there is no central DNS server on your home network that knows every device's `.local` name. **mDNS (RFC 6762)** solves this by having every device speak the **exact same DNS packet format** over **UDP port `5353`** to the link-local multicast group:
- **IPv4:** `224.0.0.251` (MAC `01:00:5e:00:00:fb`)
- **IPv6:** `ff02::fb` (MAC `33:33:00:00:00:fb`)

Key differences from standard DNS:
- `tx_id` is usually `0x0000` (since responses are multicast to everyone on the LAN, any listening host can cache them!).
- Hosts query for `.local` domains (`_http._tcp.local`, `_airplay._tcp.local`, `_googlecast._tcp.local`) using `PTR`, `SRV`, `TXT`, `A`, and `AAAA` records.
- Top bit of `QCLASS` (`0x8000`) is the **QU (Unicast-Response)** bit; in Answers, it is the **Cache-Flush** bit.

---

## 3. SSDP — Simple Service Discovery Protocol (`UDP port 1900`, Trail ID `7090`)

While Apple and Linux devices love mDNS, smart TVs, Xbox/PlayStation consoles, Sonos speakers, and UPnP routers often use **SSDP** over **UDP port `1900`** to multicast address `239.255.255.250` (IPv4) or `ff02::c` (IPv6).

Unlike DNS/mDNS's compact binary format, **SSDP looks just like plaintext HTTP over UDP**:
- **Active Discovery (`M-SEARCH * HTTP/1.1`):** A client broadcasts a search asking *"Any `urn:schemas-upnp-org:device:MediaRenderer:1` devices out there?"* Devices reply directly via unicast UDP with a `LOCATION: http://192.168.1.80:8080/description.xml` URL.
- **Passive Announcement (`NOTIFY * HTTP/1.1`):** Devices periodically announce `NTS: ssdp:alive` or `NTS: ssdp:byebye` to `239.255.255.250:1900`.

---

## Byte-by-Byte Hex Walkthrough: DNS Query & Reply

Let us decode a complete **33-byte DNS Query** for `example.com` (`Type A`, `Class IN`) starting at byte `0` of the UDP payload (`0x002a` in our UDP walkthrough):

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
0000:   12 34 01 00 00 01 00 00 00 00 00 00               DNS 12-Byte Header
000c:   07 65 78 61 6d 70 6c 65 03 63 6f 6d 00            QNAME ("example.com")
0019:   00 01 00 01                                       QTYPE (A=1), QCLASS (IN=1)
```

Let us walk through every byte:
1. **`12 34`** (`tx_id`): Transaction ID `0x1234`.
2. **`01 00`** (`flags`): `QR=0` (Query), `Opcode=0` (Standard), **`RD=1`** (Recursion Desired).
3. **`00 01`** (`qdcount`): `1` Question.
4. **`00 00 00 00 00 00`**: `ancount=0`, `nscount=0`, `arcount=0`.
5. **`07 65 78 61 6d 70 6c 65 03 63 6f 6d 00`** (`QNAME`):
   - `07` + `"example"` (`65 78 61 6d 70 6c 65`)
   - `03` + `"com"` (`63 6f 6d`)
   - `00` (end of domain name).
6. **`00 01`** (`QTYPE`): `1` = **`A` record** (IPv4 address).
7. **`00 01`** (`QCLASS`): `1` = **`IN`** (Internet).

When the DNS server replies, it sends back:
- `12 34` (matching `tx_id`)
- `81 80` (`QR=1`, `RD=1`, `RA=1`, `RCODE=0` NoError)
- `00 01 00 01 00 00 00 00` (`qdcount=1`, `ancount=1`)
- The Question repeated, followed by Answer: `c0 0c` (pointer to offset `12` = `example.com`), `00 01` (`A`), `00 01` (`IN`), `00 00 0e 10` (`TTL = 3600s`), `00 04` (`RDLENGTH = 4`), **`5d b8 d8 22`** (`93.184.216.34`)!

---

## Readwire UI Workflows

1. **Isolating DNS, mDNS, and SSDP:**
   - DNS: `src_port == 53 || dst_port == 53`
   - mDNS: `src_port == 5353 || dst_port == 5353`
   - SSDP: `src_port == 1900 || dst_port == 1900`
2. **Hunting for Failed Lookups (`NXDOMAIN` & `SERVFAIL`):**
   - Look at `flags & 0x000f` in DNS replies (`(flags & 0x800f) == 0x8003` for `NXDOMAIN`, `0x8002` for `SERVFAIL`).
   - Match the failed reply's `tx_id` back to the original query to see *which* host/app requested the broken domain.
3. **Reading SSDP Payloads:**
   - Right-click any SSDP packet and click **Translate Unencrypted Data** to read the `M-SEARCH` headers (`ST`, `MX`, `MAN`) and `LOCATION` XML URLs cleanly.

---

## Modern Encrypted DNS (DoT & DoH) & What Changes in Captures

If you filter `port == 53` on a modern browser or phone and see almost nothing, the device is likely using **encrypted DNS**:
- **DNS over TLS (DoT, `TCP port 853`):** Wraps standard binary DNS messages inside a dedicated TLS (`id 7030`) connection on port `853`. You can see the TLS `ClientHello` SNI (e.g., `dns.google` or `one.one.one.one`), but the domain names being queried inside are encrypted.
- **DNS over HTTPS (DoH, `TCP/UDP port 443`):** Hides DNS queries inside normal HTTPS (`POST /dns-query` with `Content-Type: application/dns-message`) alongside regular web traffic on port `443`.

### Readwire Filter Recipes for Discovery Traffic

- **All standard DNS queries only (`QR == 0`):** `(src_port == 53 || dst_port == 53) && (flags & 0x8000) == 0`
- **All DNS errors (`RCODE != 0`):** `(src_port == 53 || dst_port == 53) && (flags & 0x800f) > 0x8000`
- **All local zero-config discovery (mDNS + SSDP):** `dst_port == 5353 || dst_port == 1900`

---

## Troubleshooting Discovery Issues

| Symptom | Likely Cause | Diagnostic Clues in Readwire |
| :--- | :--- | :--- |
| **Browser says "DNS_PROBE_FINISHED_NXDOMAIN"** | Typo, internal domain queried on public DNS, or split-DNS leak | Reply has `RCODE == 3` (`NXDOMAIN`). Check `dst_ip` of the query—did it go to `8.8.8.8` instead of your corporate VPN DNS? |
| **DNS queries time out on corporate/hotel Wi-Fi** | Captive portal or blocked UDP `53` | Outbound queries with `tx_id` repeat 3–4 times with zero replies, or `RCODE == 5` (`REFUSED`). |
| **DNSSEC or TXT lookup fails intermittently** | UDP truncation (`TC=1`) + blocked TCP `53` | Reply has `flags & 0x0200 != 0` (`TC=1`), followed by a TCP `SYN` to port `53` that gets no `SYN-ACK`. |
| **AirPrint / Chromecast / smart TV not found** | Client isolation or VLAN boundary blocking multicast | You see outbound mDNS (`224.0.0.251`) or SSDP (`239.255.255.250`) queries with zero responses—multicast does not cross subnets without an mDNS reflector! |

Next, see how your device gets its IP address, gateway, and DNS server in the first place in [DHCP — Dynamic Host Configuration Protocol](dhcp.md).
