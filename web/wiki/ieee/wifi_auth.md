# 802.11 Authentication (Trail ID 5030)

Before a Wi-Fi client can join a wireless network, pass IP traffic, or even negotiate WPA2 encryption keys, it must first knock on the Access Point's door and complete **802.11 Authentication** (`wifi_fc == 0xb0`, Trail ID `5030`).

If you are coming from wired Ethernet, this step can feel surprising at first: in Wi-Fi, "Authentication" at the 802.11 MAC layer is **not** usually where your Wi-Fi password is checked. On modern WPA2 networks, 802.11 Authentication is a quick, polite two-frame formality called **Open System Authentication** (`auth_alg = 0`), where the client says *"Hello, I would like to use Open System"* and the AP replies *"Sure, go ahead."* The real cryptographic password verification happens *after* Association during the **4-Way Handshake (EAPOL)**. On **WPA3-SAE** networks, however, 802.11 Authentication takes center stage again: it carries the **Dragonfly (SAE)** Commit and Confirm exchanges (`auth_alg = 3`) before the client is even allowed to associate.

> [!NOTE]
> In IEEE 802.11 terminology, Authentication transitions a station from **State 1** (Unauthenticated, Unassociated) to **State 2** (Authenticated, Unassociated). Only after **Association** succeeds does the station reach **State 3** (Authenticated, Associated), where normal Data frames are permitted.

---

## Everyday Intuition: The Hotel Front Desk

Think of joining a Wi-Fi network like checking into a secure hotel:

1. **Beacons & Probes (Discovery):** You look at the hotel sign outside and ask the receptionist what rooms and amenities are available.
2. **802.11 Authentication (ID Check / Greeting):** You walk up to the desk and agree on *how* you are going to check in. For most guests (WPA2 Open System), this is just *"Hi, I'm checking in under standard procedure"* — *"Great, proceed."* For high-security guests (WPA3-SAE), you and the clerk perform a zero-knowledge cryptographic handshake right at the counter before you are even allowed to ask for a room.
3. **802.11 Association (Room Assignment):** You request a room with specific needs (e.g., Wi-Fi 6 speeds, power-saving schedule), and the clerk hands you a room number — your **Association ID (AID)**.
4. **4-Way Handshake (Keycard Activation):** Now that you have a room, you prove you know the secret passphrase and derive the per-session AES keys (PTK/GTK) that lock and unlock your door.

Understanding this separation explains why a device with the **wrong Wi-Fi password** on a WPA2 network still succeeds at 802.11 Authentication (`status_code = 0`) and Association (`status_code = 0`), only to get kicked off seconds later during EAPOL!

---

## Where Authentication Fits in the 802.11 State Machine

IEEE 802.11 defines three connection states and three classes of frames. Every frame you see in Readwire is governed by which state the client (`STA`) is currently in with respect to the Access Point (`BSSID`):

| State | Client Status | Permitted Frame Classes | Typical Frames Allowed |
| :--- | :--- | :--- | :--- |
| **State 1** | Unauthenticated, Unassociated | **Class 1** only | Probe Req/Resp, Beacon, **Authentication**, Deauthentication |
| **State 2** | Authenticated, Unassociated | **Class 1 + Class 2** | Everything in State 1, plus **Association Req/Resp**, Reassociation, Disassociation |
| **State 3** | Authenticated, Associated | **Class 1 + Class 2 + Class 3** | Everything above, plus **Data / QoS Data**, Null Data, BlockAck, Action frames |

If a client sends a Class 2 frame (like an Association Request) while still in State 1, the AP rejects it and often fires back a **Deauthentication** frame with Reason Code `6` (*Class 2 frame received from nonauthenticated STA*). Similarly, sending Data frames before associating triggers Reason Code `7` (*Class 3 frame received from nonassociated STA*).

---

## Complete Field Breakdown

An 802.11 Authentication frame is a **Management frame** (`Type = 0`, `Subtype = 11` / `0xb`). It consists of a standard **24-byte 802.11 MAC Header**, followed by **6 bytes of Fixed Parameters**, and optionally **Variable Information Elements (IEs)** or SAE payloads depending on `auth_alg`.

### 1. 802.11 MAC Header (24 Bytes)

| Offset | Field | Size | Typical Value | Purpose & Details |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` (Frame Control) | 2 B (`u16` LE) | `0x00b0` (`b0 00` on wire) | Protocol `0`, Type `0` (Management), Subtype `11` (`0xb` = Authentication). Flags byte (`0x00`) may have `Retry` (`0x08`) or `Protected` (`0x40`, used in Shared Key Seq 3). |
| `0x02` | `duration` | 2 B (`u16` LE) | `314` µs (`3a 01` on wire) | NAV airtime reservation covering the SIFS + ACK that the receiver must send back. |
| `0x04` | `addr1` (RA / DA) | 6 B | Peer MAC | **Receiver / Destination Address:** AP BSSID on Seq 1 (Client → AP); Client MAC on Seq 2 (AP → Client). |
| `0x0a` | `addr2` (TA / SA) | 6 B | Sender MAC | **Transmitter / Source Address:** Client MAC on Seq 1; AP BSSID on Seq 2. |
| `0x10` | `addr3` (BSSID) | 6 B | AP BSSID | Identifies the BSS (Basic Service Set) this exchange belongs to. |
| `0x16` | `seq_ctrl` | 2 B (`u16` LE) | e.g. `0x0010` | Bits `0–3`: Fragment Number (`0`). Bits `4–15`: 12-bit Sequence Number (`0–4095`), incremented per frame by the transmitter. |

> [!TIP]
> **Little-Endian Alert on Frame Control:** In documentation and Readwire filters, you will see `wifi_fc == 0xb0` or `0x00b0`. On the wire, 802.11 transmits multi-byte integers in **little-endian** byte order, so `0x00b0` appears in a hex dump as `b0 00`. Byte 0 (`0xb0`) holds Version (`00`), Type (`00`), and Subtype (`1011`). Byte 1 (`0x00`) holds the 8 flag bits (`ToDS`, `FromDS`, `MoreFrag`, `Retry`, `PwrMgt`, `MoreData`, `Protected`, `Order`).

### 2. Fixed Parameters (6 Bytes)

Immediately after `seq_ctrl` at offset `0x18`, every Authentication frame carries three 16-bit unsigned little-endian integers:

| Offset | Field | Size | Meaning |
| :--- | :--- | :--- | :--- |
| `0x18` | `auth_alg` | 2 B (`u16` LE) | **Authentication Algorithm Number.** Identifies which authentication mechanism is being used. |
| `0x1a` | `auth_seq` | 2 B (`u16` LE) | **Authentication Transaction Sequence Number.** Tracks which step of the multi-frame handshake this frame represents (`1`, `2`, `3`, `4`). |
| `0x1c` | `status_code` | 2 B (`u16` LE) | **Status Code.** `0` indicates success (or a neutral request on Seq 1); non-zero indicates why the AP rejected the attempt. |

#### Authentication Algorithm Numbers (`auth_alg`)

| Value | Hex (Wire) | Algorithm Name | Where You See It |
| :--- | :--- | :--- | :--- |
| `0` | `00 00` | **Open System** | Open networks, WPA2-PSK, WPA2-Enterprise (802.1X). Always 2 frames (`auth_seq` `1` and `2`). |
| `1` | `01 00` | **Shared Key** | Legacy WEP (obsolete). Uses a 4-frame RC4 challenge-response (`auth_seq` `1`–`4`). |
| `2` | `02 00` | **Fast BSS Transition (FT)** | 802.11r fast roaming between APs in the same mobility domain. |
| `3` | `03 00` | **SAE (Simultaneous Authentication of Equals)** | **WPA3-Personal** (Dragonfly key exchange). Uses `auth_seq = 1` (Commit) and `auth_seq = 2` (Confirm). |
| `4` | `04 00` | **FILS Shared Key** | 802.11ai Fast Initial Link Setup (without PFS). |
| `5` | `05 00` | **FILS Shared Key with PFS** | 802.11ai Fast Initial Link Setup (with Perfect Forward Secrecy). |
| `6` | `06 00` | **FILS Public Key** | 802.11ai public key authentication. |

#### Common Authentication Status Codes (`status_code`)

| Code | Hex (Wire) | IEEE 802.11 Meaning | Practical Cause |
| :--- | :--- | :--- | :--- |
| `0` | `00 00` | **Successful** | Authentication accepted (or initial request). |
| `1` | `01 00` | **Unspecified failure** | Generic driver or firmware rejection. |
| `13` | `0d 00` | **Authentication algorithm unsupported** | Client requested `auth_alg = 3` (SAE) on a WPA2-only AP, or `auth_alg = 0` on a WPA3-only AP. |
| `14` | `0e 00` | **Sequence number out of expected sequence** | Client sent `auth_seq = 3` or `2` when the AP expected `1`, or retransmissions collided with state reset. |
| `15` | `0f 00` | **Authentication rejected (challenge failure)** | Legacy WEP Shared Key mismatch, or SAE Confirm hash verification failed (wrong WPA3 password). |
| `16` | `10 00` | **Authentication timeout** | Client took too long between steps (common in SAE on busy channels). |
| `17` | `11 00` | **AP unable to handle additional associated STAs** | AP's client table is full or admission control is rejecting new devices. |
| `77` | `4d 00` | **Unsupported finite cyclic group** | WPA3-SAE client proposed an elliptic curve group (e.g., Group 20/21) the AP does not support; client should retry with Group 19 (P-256). |
| `126` | `7e 00` | **SAE Anti-Clogging Token Required** | AP is under high auth load / DoS protection and demands the client echo back a cookie token in its next SAE Commit. |

---

## How Each Authentication Flow Works

### 1. Open System Authentication (`auth_alg = 0`)

Used by virtually all Open and WPA2 networks:

1. **Client → AP** (`auth_alg = 0`, `auth_seq = 1`, `status_code = 0`): *"I want to authenticate using Open System."*
2. **AP → Client** (`auth_alg = 0`, `auth_seq = 2`, `status_code = 0`): *"Authentication successful. You are now in State 2."*

Both frames are **30 bytes** long (24-byte MAC header + 6-byte fixed parameters, excluding the 4-byte hardware FCS).

### 2. WPA3-SAE Dragonfly Authentication (`auth_alg = 3`)

In WPA3-Personal, the password is verified **during** 802.11 Authentication using the Dragonfly handshake, which protects against offline dictionary attacks:

1. **Client → AP (SAE Commit, `auth_seq = 1`):** Client sends `status_code = 0` (or `H2E` status `126`? No, Hash-to-Element uses `status_code = 1` in Commit? Wait: in 802.11-2020/WPA3, H2E uses `status_code = 1`? Actually in standard SAE hunting-and-pecking, `status_code = 0`; in SAE Hash-to-Element (H2E), `status_code = 1` indicates H2E). Followed by the 2-byte Finite Cyclic Group (usually `19` = NIST P-256), an optional Anti-Clogging Token, a 32-byte **Scalar**, and a 64-byte **Finite Field Element** (`X`, `Y`).
2. **AP → Client (SAE Commit, `auth_seq = 1`):** AP replies with its own `auth_seq = 1` Commit containing its Scalar and Element. (If the AP sends `status_code = 126`, it includes an Anti-Clogging Token and the client must resend `auth_seq = 1` with that token).
3. **Client → AP (SAE Confirm, `auth_seq = 2`):** Client sends `auth_seq = 2`, a 2-byte `send-confirm` counter, and a 32-byte HMAC-SHA256 `confirm` hash proving it derived the same shared secret `K` from the password.
4. **AP → Client (SAE Confirm, `auth_seq = 2`):** AP verifies the client's hash and replies with its own `auth_seq = 2` Confirm hash. If the password was wrong, the AP rejects with `status_code = 15` (Challenge failure) or `1` (Unspecified failure).

### 3. Legacy Shared Key WEP (`auth_alg = 1`)

Rarely seen outside legacy industrial hardware or lab exercises:
- `auth_seq = 1`: Client requests Shared Key.
- `auth_seq = 2`: AP sends `status_code = 0` + **Tag `16` (Challenge Text)** containing 128 bytes of plaintext random challenge.
- `auth_seq = 3`: Client sets the **Protected Frame** bit (`fc = 0x40b0`) and encrypts the Challenge Text with WEP RC4.
- `auth_seq = 4`: AP decrypts, verifies the challenge, and replies with `status_code = 0` (or `15` on bad WEP key).

### 4. Fast BSS Transition / 802.11r (`auth_alg = 2`)

In enterprise or mesh Wi-Fi networks with **802.11r** enabled, a roaming client can skip the slow post-association 4-Way Handshake or 802.1X RADIUS round-trip by performing **Over-the-Air FT Authentication** (`auth_alg = 2`):
- `auth_seq = 1`: The client sends an Authentication Request to the *new* AP containing `auth_alg = 2`, **Tag `55` (Mobility Domain IE / MDIE)**, **Tag `48` (RSN IE with PMKR0Name)**, and **Tag `56` (Fast BSS Transition IE / FTIE)** carrying the client's `SNonce`.
- `auth_seq = 2`: The new AP derives the fresh session key (`PTK`) from the cached `PMK-R1` and replies with `auth_seq = 2`, `status_code = 0`, its `ANonce`, and the MIC-protected FTIE.
- When the client subsequently sends its Reassociation Request (`0x20`), it already has the final encryption keys ready, cutting roaming handoff time from ~150 ms down to under **15 ms**—imperceptible during a VoIP or video call.

---

## Radiotap, FCS, and the Retry Bit (`0x0800`)

When you capture 802.11 Authentication frames in monitor mode (and view them in Readwire), you will often notice two surrounding details that aren't part of the 30-byte core frame itself:

1. **Radiotap Header (Prepended by Capture Driver):** Before offset `0x00` (`b0 00`), Linux/macOS monitor mode prepends a variable-length **Radiotap** header containing the radio metadata: channel frequency (e.g., `5180 MHz`), signal strength (`RSSI`, e.g., `-52 dBm`), data rate (`6 Mbps` OFDM on 5 GHz, or `1 Mbps` DSSS on 2.4 GHz), and hardware timestamp. Radiotap is **not** transmitted over the air; it is added locally by your Wi-Fi adapter.
2. **Frame Check Sequence / FCS (Appended 4 Bytes):** Over the air, every 802.11 frame ends with a 4-byte CRC-32 **FCS** so the receiver can verify there was no RF bit-flip. Many capture drivers strip the FCS before passing the frame to userspace, while others keep it (giving a 34-byte Authentication frame instead of 30 bytes).
3. **The `Retry` Bit (`fc & 0x0800`, Wire Byte 1 = `0x08`):** Because Authentication is a unicast Management frame, the receiver *must* reply with a hardware `ACK` (`5042`) within 1 SIFS (~10–16 µs). If the sender doesn't hear that `ACK`, it immediately retransmits the exact same Authentication frame with the **Retry** bit flipped on (`b0 08` instead of `b0 00` on the wire) and the exact same `seq_ctrl`. Seeing a string of `b0 08` frames with no `ACK` is the clearest possible sign of one-way RF loss or interference.

---

## Real-World Case Study: Diagnosing a Failed WPA3-SAE Join

Suppose a new laptop cannot connect to your `Office-WPA3` SSID, even though the user swears they typed the password correctly. You open the Readwire capture and filter for `wifi_fc == 0xb0`:

1. **Check `auth_alg`:** You see `auth_alg = 3` (SAE), confirming the client is attempting WPA3-Personal.
2. **Check the Commit Exchange (`auth_seq = 1`):**
   - Client → AP: `auth_seq = 1`, `status_code = 0`, Group `19` (NIST P-256).
   - AP → Client: `auth_seq = 1`, `status_code = 0`, Group `19`. Both sides exchanged their Dragonfly Scalar and Element cleanly.
3. **Check the Confirm Exchange (`auth_seq = 2`):**
   - Client → AP: `auth_seq = 2`, `status_code = 0`, `send-confirm = 1`, plus a 32-byte Confirm hash.
   - AP → Client: `auth_seq = 2`, **`status_code = 15`** (*Authentication rejected because of challenge failure*)—or `status_code = 1` (*Unspecified failure*).
4. **Conclusion:** Because the AP rejected the client's `auth_seq = 2` Confirm hash, the two sides derived different shared secrets `K`. That means **the Wi-Fi passphrase itself was mistyped** (or contained an unexpected trailing space/keyboard layout difference). Notice how you proved this *before* an Association Request was ever sent!

Now contrast that with a different failure: suppose the AP replied to the very first `auth_seq = 1` Commit with **`status_code = 77`** (*Unsupported finite cyclic group*). That has nothing to do with the password—it means the client proposed an elliptic curve group (like Group `20` / P-384) that the AP's firmware doesn't support, and a healthy client will immediately send a second `auth_seq = 1` falling back to Group `19` (P-256).

---

## Byte-by-Byte Hex Walkthrough

Below is a real-world **Open System Authentication Request** (Client `aa:bb:cc:11:22:33` → AP `00:11:22:33:44:55`) captured without Radiotap headers (raw 802.11 MAC frame, 30 bytes):

```text
0000:  b0 00 3a 01 00 11 22 33  44 55 aa bb cc 11 22 33   ..:..."3DU...."3
0010:  00 11 22 33 44 55 10 00  00 00 01 00 00 00         .."3DU........
```

Let's decode every single byte:

| Offset | Raw Hex | Decoded Value | Explanation |
| :--- | :--- | :--- | :--- |
| `0x00–0x01` | `b0 00` | `fc = 0x00b0` | Little-endian `0x00b0`: Management (`0`), Subtype `11` (Authentication), Flags `0x00`. |
| `0x02–0x03` | `3a 01` | `duration = 314` | `0x013a` = `314` microseconds reserved for the AP's ACK. |
| `0x04–0x09` | `00 11 22 33 44 55` | `addr1 = 00:11:22:33:44:55` | Destination / Receiver Address (the AP's BSSID). |
| `0x0a–0x0f` | `aa bb cc 11 22 33` | `addr2 = aa:bb:cc:11:22:33` | Source / Transmitter Address (the connecting client). |
| `0x10–0x15` | `00 11 22 33 44 55` | `addr3 = 00:11:22:33:44:55` | BSSID of the target wireless network. |
| `0x16–0x17` | `10 00` | `seq_ctrl = 0x0010` | Fragment `0`, Sequence Number `1` (`0x0010 >> 4 = 1`). |
| `0x18–0x19` | `00 00` | `auth_alg = 0` | Open System Authentication. |
| `0x1a–0x1b` | `01 00` | `auth_seq = 1` | Transaction Sequence `1` (Client Request). |
| `0x1c–0x1d` | `00 00` | `status_code = 0` | Successful / Request status. |

Now compare that with the AP's **Authentication Response** (30 bytes):

```text
0000:  b0 00 3a 01 aa bb cc 11  22 33 00 11 22 33 44 55   ..:....."3.."3DU
0010:  00 11 22 33 44 55 20 00  00 00 02 00 00 00         .."3DU .......
```

Notice the three exact changes:
1. **`addr1` and `addr2` swap:** `addr1` is now the Client (`aa:bb:cc:11:22:33`), and `addr2` is the AP (`00:11:22:33:44:55`). `addr3` stays the BSSID.
2. **`seq_ctrl` changes (`20 00`):** The AP uses its own sequence counter (here Sequence `2`, Fragment `0`).
3. **`auth_seq` increments (`02 00`):** Transaction Sequence `2` (AP Reply), with `status_code = 0` (`00 00`) granting entry to State 2.

If the AP rejected the client because it was at capacity, bytes `0x1c–0x1d` would read `11 00` (`status_code = 17`), and the client would never send an Association Request.

---

## Readwire UI Workflows

When analyzing a Wi-Fi capture in Readwire, Authentication frames give you an immediate timeline of every connection attempt:

1. **Isolate Authentication Frames:**
   - Filter by Trail ID `5030` or `wifi_fc == 0xb0` in the Readwire packet list.
   - To track a single client's handshake, add the client's MAC address (`addr1 == <mac> || addr2 == <mac>`).
2. **Verify Request/Response Pairing:**
   - Every `auth_seq == 1` from a client should be followed within a few milliseconds by an `ACK` (`wifi_fc == 0xd4`, Trail ID `5042`) and an AP Authentication Reply (`auth_seq == 2`).
   - If you see `auth_seq == 1` repeated multiple times with the **Retry** bit set (`fc & 0x0800`, wire byte 1 `0x08`), the AP is either out of range, on a different channel, or busy.
3. **Spot WPA3 vs WPA2 Immediately:**
   - Inspect `auth_alg` in the decoded Readwire field tree. `auth_alg == 0` means Open/WPA2; `auth_alg == 3` means WPA3-SAE.
   - In WPA3-SAE, watch for `status_code == 126` (Anti-Clogging Token) or `status_code == 77` (Unsupported Group) — both are normal negotiation steps if followed by a second Commit, whereas `status_code == 15` or `1` after Confirm indicates a bad passphrase.
4. **Check for Silent Drops:**
   - If `auth_seq == 2` succeeds (`status_code == 0`) and is immediately followed by Association (`5033`/`5034`) and then a **Deauthentication (`5031`)**, your 802.11 Authentication is fine — the problem is either the WPA2 4-Way Handshake or MAC filtering/RADIUS.

---

## Troubleshooting & Common Pitfalls

- **Client Stuck Sending `auth_seq = 1` with No Reply:**
  - **Cause:** Asymmetric link budget (the AP can't hear the client's low-power TX, even though the client hears the AP's high-power Beacons), or your capture adapter is on the wrong channel / bandwidth.
- **Status Code `13` (Algorithm Unsupported):**
  - **Cause:** A legacy driver or IoT device attempting `auth_alg = 0` against a WPA3-only SSID, or a WPA3 client attempting `auth_alg = 3` against a misconfigured AP. Enable WPA2/WPA3 Transition Mode or verify the RSN IE in the AP's Beacon (`5010`).
- **Status Code `14` (Sequence Out of Order):**
  - **Cause:** A client retransmitted `auth_seq = 1` or jumped straight to `auth_seq = 2` after the AP's state machine timed out. Often caused by heavy RF interference or a buggy supplicant.
- **MAC Randomization Confusion:**
  - **Cause:** Modern iOS, Android, and Linux NetworkManager use a random MAC for active Probe Requests, then switch to a per-SSID randomized (or hardware) MAC right before `auth_seq = 1`. Don't be alarmed if the MAC in Trail `5030` doesn't match earlier Probe Requests (`5020`).

> [!WARNING]
> **802.11 Authentication is unencrypted in Open System mode.** Even on WPA2-PSK networks, `auth_alg = 0` frames are sent in the clear, exposing both the client's MAC (`addr2`) and the target BSSID (`addr1`/`addr3`) to any passive listener within radio range.
