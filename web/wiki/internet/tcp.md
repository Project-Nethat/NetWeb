# TCP — Transmission Control Protocol (Trail ID 3000)

If UDP is tossing postcards into a mailbox and hoping they arrive, **TCP (Transmission Control Protocol, RFC 9293)** is a dedicated phone call with a strict notary public taking notes. Every single byte sent over TCP is numbered, acknowledged, ordered, and paced so the sender does not overwhelm the receiver or the network in between. That is why **HTTP/HTTPS, SSH, FTP, SMTP, and database connections** all rely on **TCP (`ip_proto == 6`, Trail ID `3000`)**.

At its core, TCP solves four hard problems over an unreliable IP network:
1. **Connection Setup & Teardown:** Both sides agree to talk before sending data (`SYN` → `SYN-ACK` → `ACK`) and politely hang up when finished (`FIN`).
2. **Reliability & Ordering:** Every byte gets a **Sequence Number (`seq`)**. If a packet is lost, the receiver's **Acknowledgment (`ack`)** stops advancing, and the sender retransmits.
3. **Flow Control:** The receiver advertises how much free buffer space it has left (`window`) so a fast server never overflows a slow client.
4. **Congestion Control:** Both sides probe network capacity and back off when packet loss or ECN signals appear.

---

## TCP 20+ Byte Header Layout (Visual Bit Map)

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|          Source Port          |       Destination Port        |  Bytes 0–3
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                        Sequence Number                        |  Bytes 4–7
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                    Acknowledgment Number                      |  Bytes 8–11
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|  Data | Res |N|C|E|U|A|P|R|S|F|                               |
| Offset|     |S|W|C|R|C|S|S|Y|I|            Window             |  Bytes 12–15
|       |     | |R|E|G|K|H|T|N|N|                               |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|           Checksum            |         Urgent Pointer        |  Bytes 16–19
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                    Options (if Data Offset > 5)               |  Bytes 20+
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

---

## Complete Field Breakdown

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0–1` | `src_port` | 2 B | `u16` | Sender's ephemeral or service port (`0–65535`). |
| `2–3` | `dst_port` | 2 B | `u16` | Receiver's port (e.g., `80` HTTP, `443` HTTPS, `22` SSH). |
| `4–7` | `seq` | 4 B | `u32` | **Sequence Number:** Byte offset of the first payload byte in this segment (or the random Initial Sequence Number when `SYN` is set). |
| `8–11` | `ack` | 4 B | `u32` | **Acknowledgment Number:** Next sequence byte expected from the peer (valid only when the `ACK` flag is set). |
| `12–13` | `data_off_flags` | 2 B | `u16` | Top 4 bits = **Data Offset** (header length in 32-bit words; `5` = 20 bytes, `> 5` means TCP Options follow); next 3 bits reserved; lower 9 bits = **TCP Flags**. |
| `14–15` | `window` | 2 B | `u16` | Receive window size (buffer space available, scaled by the Window Scale option negotiated during the handshake). |
| `16–17` | `checksum` | 2 B | `u16` | Mandatory 1's-complement checksum over the IPv4/IPv6 pseudo-header + TCP header + TCP payload. |
| `18–19` | `urgent` | 2 B | `u16` | Urgent pointer offset from `seq` (valid only when `URG` flag is set; almost never used in modern apps). |
| `20+` | `options` | `(data_off-5)*4` B | bytes | Variable-length TLV options: MSS (`2`), Window Scale (`3`), SACK Permitted (`4`), SACK Blocks (`5`), Timestamps (`8`). |

---

## TCP Control Flags (The 9-Bit Mask)

| Mask | Flag | Bit | Plain-English Meaning |
| :--- | :--- | :--- | :--- |
| `0x001` | **`FIN`** | 0 | **Finish:** Graceful close—*"I have no more data to send, though I can still receive yours."* |
| `0x002` | **`SYN`** | 1 | **Synchronize:** Handshake Step 1 & 2—establishes Initial Sequence Numbers (ISN) and negotiates options. |
| `0x004` | **`RST`** | 2 | **Reset:** Immediate, ungraceful abort—port is closed, firewall rejected it, or app crashed. |
| `0x008` | **`PSH`** | 3 | **Push:** Tells the receiving OS: *"Deliver buffered bytes to the application immediately; don't wait for more."* |
| `0x010` | **`ACK`** | 4 | **Acknowledgment:** Confirms that `ack` contains a valid cumulative acknowledgment number. |
| `0x020` | **`URG`** | 5 | **Urgent:** Marks `urgent` pointer as valid (legacy Telnet/FTP out-of-band signaling). |
| `0x040` | **`ECE`** | 6 | **ECN-Echo:** Receiver tells sender: *"A router marked my incoming packet with ECN CE—slow down!"* |
| `0x080` | **`CWR`** | 7 | **Congestion Window Reduced:** Sender confirms it reduced its sending rate in response to `ECE`. |
| `0x100` | **`NS`** | 8 | **Nonce Sum:** Experimental ECN-nonce concealment protection (deprecated in RFC 8311). |

---

## The 3-Way Handshake & Sequence Number Math

Before a single byte of HTTP or SSH travels, TCP runs a **3-way handshake** to synchronize sequence numbers and agree on options:

1. **Client → Server: `SYN`** (`seq = C_ISN`, `ack = 0`, Flags: `0x002`)
   - Client picks a random 32-bit Initial Sequence Number (`C_ISN`) and proposes options like `MSS=1460`, `Window Scale=7`, `SACK Permitted`, and `Timestamps`.
   - Note: Even though `SYN` carries 0 payload bytes, it consumes **1 sequence number**!
2. **Server → Client: `SYN-ACK`** (`seq = S_ISN`, `ack = C_ISN + 1`, Flags: `0x012`)
   - Server acknowledges `C_ISN + 1`, picks its own random `S_ISN`, and replies with its supported options.
3. **Client → Server: `ACK`** (`seq = C_ISN + 1`, `ack = S_ISN + 1`, Flags: `0x010`)
   - Client acknowledges `S_ISN + 1`. The connection is now **`ESTABLISHED`**.

### How `seq` and `ack` Advance During Data Transfer

Once established, the rule is beautifully simple:
- **Sender rule:** Next `seq` = current `seq` + `tcp_payload_len`.
- **Receiver rule:** `ack` = highest contiguous `seq` received + `tcp_payload_len` (= next byte expected).

For example, if the client sends a 120-byte HTTP `GET` request at `seq = 1001`:
- Client sends `seq = 1001`, `len = 120`.
- Server replies with `ACK` where `ack = 1001 + 120 = 1121` (*"I received bytes 1001–1120; send me byte 1121 next"*).

> [!NOTE]
> **`FIN` also consumes 1 sequence number!** Just like `SYN`, an empty `FIN-ACK` packet advances the peer's `ack` by `+1`.

---

## Graceful Close (`FIN`) & Why `TIME_WAIT` Exists

Unlike `RST` (which slams the phone down immediately), a polite TCP close is **four-way** because TCP is full-duplex—each direction closes independently:
1. **Active Closer → Peer:** `FIN-ACK` (`seq = X`, `ack = Y`) — *"I'm done sending."*
2. **Peer → Active Closer:** `ACK` (`ack = X + 1`) — *"Got it."* (Half-closed: peer can still send remaining data!)
3. **Peer → Active Closer:** `FIN-ACK` (`seq = Y`, `ack = X + 1`) — *"I'm done sending too."*
4. **Active Closer → Peer:** `ACK` (`ack = Y + 1`) — *"Goodbye!"*

The side that sent the first `FIN` enters **`TIME_WAIT`** for `2 * MSL` (typically **60–120 seconds**) before releasing the 5-tuple. Why? Two reasons: (1) in case its final `ACK` was lost and the peer retransmits `FIN-ACK`, and (2) so any delayed duplicate packets wandering the Internet from the old connection expire before a new connection reuses the same `(src_ip, src_port, dst_ip, dst_port)`!

---

## Essential TCP Options (`data_off > 5`)

If `data_off` is `5` (20 bytes), there are no options. During a `SYN` packet, `data_off` is usually `10` ($10 \times 4 = 40$ bytes = 20 base + 20 options). During normal data transfer with Timestamps enabled, `data_off` is `8` ($8 \times 4 = 32$ bytes = 20 base + 12 bytes of NOP+NOP+Timestamps).

| Kind | Length | Name | Purpose |
| :--- | :--- | :--- | :--- |
| `0` | 1 B | **EOL** | End of Option List. |
| `1` | 1 B | **NOP** | No-Operation (1-byte padding to align options on 4-byte boundaries). |
| `2` | 4 B | **MSS** | Maximum Segment Size (e.g., `1460` for IPv4 Ethernet). Sent only in `SYN`/`SYN-ACK`. |
| `3` | 3 B | **Window Scale** | Multiplier shift count `N` (0–14). Effective window = `window << N`. Essential for high-speed links (> 64 KB in flight). |
| `4` | 2 B | **SACK Permitted** | Enables Selective Acknowledgments during the handshake. |
| `5` | `2 + 8*k` B | **SACK** | Lists exact out-of-order byte ranges received so the sender only retransmits missing holes! |
| `8` | 10 B | **Timestamps** | Carries `TSval` and `TSecr` for accurate RTT measurement and PAWS (Protect Against Wrapped Sequences). |

---

## Byte-by-Byte Hex Walkthrough: TCP `SYN` Packet

Let us decode the 40-byte TCP `SYN` segment from our earlier IPv4 example (starting at offset `0x0022`):

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
0022:   d4 31 01 bb 12 34 56 78 00 00 00 00 a0 02 fa f0   TCP Base Header (bytes 0–15)
0032:   7c 21 00 00 02 04 05 b4 04 02 08 0a 00 11 22 33   Base (16–19) + Options (0–11)
0042:   00 00 00 00 01 03 03 07                           TCP Options (bytes 12–19)
```

Let us walk through every field:

1. **`d4 31`** (`src_port`): `0xd431` = **`54321`** (ephemeral client port).
2. **`01 bb`** (`dst_port`): `0x01bb` = **`443`** (HTTPS).
3. **`12 34 56 78`** (`seq`): `0x12345678` (`305419896`) — Client's Initial Sequence Number.
4. **`00 00 00 00`** (`ack`): `0` (valid only when `ACK` flag is set; here `ACK` is `0`).
5. **`a0 02`** (`data_off_flags`):
   - Upper 4 bits **`a`**: `data_off = 10` → Header length is $10 \times 4 = 40$ bytes (20 base + 20 options).
   - Lower 9 bits **`002`**: `0x002` = **`SYN`** flag only!
6. **`fa f0`** (`window`): `0xfaf0` = **`64240`** bytes initial receive window.
7. **`7c 21`** (`checksum`): `0x7c21`.
8. **`00 00`** (`urgent`): `0` (`URG` flag is off).
9. **TCP Options (20 bytes at `0x0036–0x0049`):**
   - `02 04 05 b4` — Kind `2` (MSS), Len `4`, Value `0x05b4` = **`1460` bytes**.
   - `04 02` — Kind `4` (SACK Permitted), Len `2`.
   - `08 0a 00 11 22 33 00 00 00 00` — Kind `8` (Timestamps), Len `10`, `TSval = 0x00112233`, `TSecr = 0`.
   - `01` — Kind `1` (NOP padding).
   - `03 03 07` — Kind `3` (Window Scale), Len `3`, Shift count = **`7`** (scales `window` by $2^7 = 128\times$).

---

## Readwire UI Workflows for TCP

1. **Finding Handshakes, Resets, and Errors:**
   - All TCP traffic: `ip_proto == 6`.
   - Only `SYN` packets (new connection attempts): `ip_proto == 6 && (data_off_flags & 0x012) == 0x002`.
   - All `RST` aborts: `ip_proto == 6 && (data_off_flags & 0x004) != 0`.
2. **Following a TCP Stream:**
   - Right-click any TCP packet in Readwire and choose **Follow Stream** to reassemble the bidirectional byte stream in order—stripping away retransmissions and IP/TCP headers.
3. **Verifying Payload Length:**
   - Compute TCP payload length as: `ipv4.total_len - (ipv4_ihl * 4) - (tcp_data_off * 4)` (or `ipv6.payload_len - (tcp_data_off * 4)`). When this equals `0`, the packet is a pure control segment (`SYN`, `ACK`, `FIN`, `RST`).

---

## Troubleshooting TCP Issues

| Symptom | Root Cause | What to Look For in Readwire |
| :--- | :--- | :--- |
| **`SYN` sent repeatedly (1s, 2s, 4s...) with no reply** | Firewall silently dropping packets or host offline | Outbound `SYN` retransmissions (`same seq`) with zero `SYN-ACK` responses. |
| **Immediate `RST-ACK` (`0x014`) right after `SYN`** | Port is closed on the target host | Server OS immediately replies `RST-ACK` because no process is listening on `dst_port`. |
| **Duplicate `ACK`s (3+ identical `ack` values) + Retransmission** | Packet loss on the path | Receiver keeps repeating the same `ack` number (plus SACK blocks) until the sender resends the missing `seq`. |
| **Throughput stuck at a few Mbps despite fast link** | Small `window` or missing Window Scale (`0x03`) | Check `SYN` and `SYN-ACK` for Option `3`. If `window` drops to `0` (**ZeroWindow**), the receiving app is too slow to read its socket! |
| **Connection dies right after large HTTP/TLS flight** | Path MTU Blackhole | Small packets work, but full-sized `MSS` segments are retransmitted repeatedly and never ACKed. |

For connectionless, low-overhead datagrams used by DNS, DHCP, and QUIC, continue to [UDP — User Datagram Protocol](udp.md).
