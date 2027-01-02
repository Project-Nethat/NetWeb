# 802.11 Deauthentication & Disassociation (Trail IDs 5031, 5032)

**Deauthentication (`wifi_fc == 0xc0`, Trail ID `5031`)** and **Disassociation (`wifi_fc == 0xa0`, Trail ID `5032`)** are Management frames used to tear down an active Wi-Fi connection. Every time your laptop roams to a stronger Access Point, goes to sleep, fails a WPA2 password check, or gets kicked off a crowded network, one of these two frames is transmitted over the air.

Although people often lump them together, IEEE 802.11 draws a sharp distinction between them:
- **Disassociation (`0xa0`)** drops the station from **State 3** (Authenticated & Associated) back to **State 2** (Authenticated, Unassociated). The AP frees the client's Association ID (AID) and buffer queues, but remembers that the client is authenticated.
- **Deauthentication (`0xc0`)** is the nuclear option: it drops the station all the way back to **State 1** (Unauthenticated, Unassociated), wiping out both the association and the cryptographic session keys (PTK/GTK). To reconnect, the client must start over from 802.11 Authentication (`5030`), Association (`5033`), and the 4-Way Handshake.

> [!NOTE]
> Neither Deauthentication nor Disassociation is a "request" that can be politely declined. In IEEE 802.11, both are **notifications**: once sent (and verified, if PMF is active), the link is immediately considered terminated by the sender.

---

## Everyday Intuition: Checking Out vs. Leaving the Building

Imagine our hotel analogy again:

- **Disassociation (`0xa0`)** is like returning your room key at the desk because you're stepping out for the day or switching to a better room down the hall (roaming). Your registration is still on file, and if you want a new room right away, you can send a **Reassociation Request** without re-verifying your ID.
- **Deauthentication (`0xc0`)** is like checking out completely—or being escorted out by security. Your keycard is deactivated, your registration is deleted, and if you ever want to come back in, you have to go through the entire front-desk check-in process from scratch.

In practice, modern Wi-Fi stacks almost always send **Deauthentication** when an error or security failure occurs (like a bad WPA2 passphrase), and **Disassociation** (often Reason Code `8`) when a client cleanly roams or disconnects.

---

## Complete Field Breakdown

Both Deauthentication and Disassociation are **26-byte** Management frames (excluding the 4-byte hardware FCS and any optional 802.11w PMF fields). They share the exact same layout, differing only in the 4-bit **Subtype** inside Frame Control (`fc`).

### 1. 802.11 MAC Header (24 Bytes)

| Offset | Field | Size | Typical Value | Purpose & Details |
| :--- | :--- | :--- | :--- | :--- |
| `0x00` | `fc` (Frame Control) | 2 B (`u16` LE) | `0x00c0` or `0x00a0` | `0x00c0` (`c0 00` on wire) = Deauthentication (`Subtype 12`). `0x00a0` (`a0 00` on wire) = Disassociation (`Subtype 10`). Bit 14 (`0x4000`, wire byte 1 `0x40`) is set when encrypted by **802.11w PMF**. |
| `0x02` | `duration` | 2 B (`u16` LE) | `314` µs (`3a 01`) or `0` | NAV airtime reservation for the receiver's ACK (`0` for broadcast `ff:ff:ff:ff:ff:ff`, since broadcast frames are never ACKed). |
| `0x04` | `addr1` (RA / DA) | 6 B | Target MAC | **Receiver Address:** Client MAC (when AP kicks client), AP BSSID (when client disconnects), or `ff:ff:ff:ff:ff:ff` (AP shutting down / kicking all clients). |
| `0x0a` | `addr2` (TA / SA) | 6 B | Sender MAC | **Transmitter Address:** AP BSSID or Client MAC. (In unprotected spoofing attacks, attackers forge this field.) |
| `0x10` | `addr3` (BSSID) | 6 B | AP BSSID | Identifies the BSS whose session is being terminated. |
| `0x16` | `seq_ctrl` | 2 B (`u16` LE) | e.g. `0x0030` | 4-bit Fragment Number (`0`) + 12-bit Sequence Number. |

### 2. Fixed Body (2 Bytes)

| Offset | Field | Size | Meaning |
| :--- | :--- | :--- | :--- |
| `0x18` | `reason_code` | 2 B (`u16` LE) | **IEEE 802.11 Reason Code** explaining why the connection was terminated. |

### 3. Optional PMF Fields (802.11w)

When **Protected Management Frames (PMF / 802.11w)** are negotiated during Association:
- **Unicast Deauth/Disassoc:** The `Protected Frame` bit (`0x4000`) is set in `fc`, an 8-byte **CCMP Header** (PN + KeyID) is inserted at `0x18`, the 2-byte `reason_code` is encrypted, and an 8-byte **CCMP MIC** is appended at the end.
- **Broadcast Deauth/Disassoc (`addr1 = ff:ff:ff:ff:ff:ff`):** Because broadcast frames cannot use a unicast PTK, `Protected Frame` remains `0`, `reason_code` stays in the clear, and the AP appends **Tag `76` (Management MIC Information Element / MME)**—an 18-byte trailer signed with the **IGTK** (Integrity Group Temporal Key) using AES-CMAC-128 or BIP-GMAC.

---

## Complete Reference: IEEE 802.11 Reason Codes

Knowing how to read `reason_code` turns a mysterious Wi-Fi drop into a clear diagnosis:

| Code | Hex (Wire) | IEEE 802.11 Meaning | What Actually Happened |
| :--- | :--- | :--- | :--- |
| `1` | `01 00` | **Unspecified reason** | Generic catch-all used by many drivers when tearing down an interface or resetting state. |
| `2` | `02 00` | **Previous authentication no longer valid** | Client's auth state expired on the AP, or AP rebooted while client thought it was still connected. |
| `3` | `03 00` | **Deauthenticated because sending STA is leaving (IBSS/ESS)** | Clean disconnect: client is turning off Wi-Fi, or AP is shutting down/rebooting (often broadcast). |
| `4` | `04 00` | **Disassociated due to inactivity** | Client went silent beyond the AP's `max_inactivity` timeout (common with aggressive power-saving IoT devices). |
| `5` | `05 00` | **Disassociated because AP is unable to handle all currently associated STAs** | AP ran out of resources/association slots and evicted an idle client to make room. |
| `6` | `06 00` | **Class 2 frame received from nonauthenticated STA** | Client sent an Association Request without authenticating first (or after AP forgot it). |
| `7` | `07 00` | **Class 3 frame received from nonassociated STA** | Client sent a Data or Null Data frame while the AP no longer had it in State 3! Very common after brief roaming or AP restart. |
| `8` | `08 00` | **Disassociated because sending STA is leaving BSS** | Normal, polite client-side disconnect or roam to another AP. |
| `9` | `09 00` | **STA requesting (re)association is not authenticated** | Client tried to reassociate before completing authentication. |
| `14` | `0e 00` | **Michael MIC failure** | Legacy TKIP integrity check failed (indicates packet corruption or TKIP attack). |
| `15` | `0f 00` | **4-Way Handshake timeout** | Client connected at 802.11 level, but failed to complete EAPOL M1–M4 in time—almost always a **wrong Wi-Fi password**. |
| `16` | `10 00` | **Group Key Handshake timeout** | GTK rekeying failed; client missed EAPOL Group Key M1/M2. |
| `17` | `11 00` | **IE in 4-Way Handshake different from (Re)Assoc Request/Probe/Beacon** | Potential downgrade/MITM tampering detected in RSN IE, or buggy client supplicant. |
| `23` | `17 00` | **IEEE 802.1X authentication failed** | Enterprise RADIUS server rejected the user's credentials or certificate. |
| `34` | `22 00` | **Disassociated because of missing ACKs** | Excessive packet loss / out of range: AP gave up after too many unacknowledged frames. |

---

## Byte-by-Byte Hex Walkthroughs

### Walkthrough 1: Unicast Deauthentication (`5031`, Reason Code 7)

Here, an AP (`00:11:22:33:44:55`) kicks a client (`aa:bb:cc:11:22:33`) that tried to send Data without being associated:

```text
0000:  c0 00 3a 01 aa bb cc 11  22 33 00 11 22 33 44 55   ..:....."3.."3DU
0010:  00 11 22 33 44 55 40 00  07 00                     .."3DU@...
```

| Offset | Raw Hex | Decoded Value | Explanation |
| :--- | :--- | :--- | :--- |
| `0x00–0x01` | `c0 00` | `fc = 0x00c0` | Management (`0`), Subtype `12` (`0xc` = Deauthentication), Flags `0x00` (unencrypted). |
| `0x02–0x03` | `3a 01` | `duration = 314` | `314` µs reserved for the client's ACK. |
| `0x04–0x09` | `aa bb cc 11 22 33` | `addr1 = aa:bb:cc:11:22:33` | Destination: the client being deauthenticated. |
| `0x0a–0x0f` | `00 11 22 33 44 55` | `addr2 = 00:11:22:33:44:55` | Transmitter: the Access Point. |
| `0x10–0x15` | `00 11 22 33 44 55` | `addr3 = 00:11:22:33:44:55` | BSSID of the network. |
| `0x16–0x17` | `40 00` | `seq_ctrl = 0x0040` | Fragment `0`, Sequence Number `4` (`0x0040 >> 4`). |
| `0x18–0x19` | `07 00` | `reason_code = 7` | *Class 3 frame received from nonassociated STA.* |

### Walkthrough 2: Client-Initiated Disassociation (`5032`, Reason Code 8)

Now look at a client (`aa:bb:cc:11:22:33`) politely leaving an AP (`00:11:22:33:44:55`) when the user toggles Wi-Fi off or roams:

```text
0000:  a0 00 3a 01 00 11 22 33  44 55 aa bb cc 11 22 33   ..:..."3DU...."3
0010:  00 11 22 33 44 55 50 00  08 00                     .."3DUP...
```

- `0x00–0x01` (`a0 00`): `fc = 0x00a0` (Management, Subtype `10` = Disassociation).
- `0x04–0x09` (`00 11 22 33 44 55`): `addr1` is the AP BSSID.
- `0x0a–0x0f` (`aa bb cc 11 22 33`): `addr2` is the Client MAC.
- `0x18–0x19` (`08 00`): `reason_code = 8` (*Disassociated because sending STA is leaving BSS*).

### Walkthrough 3: PMF-Protected Unicast Deauth (`fc = 0x40c0`)

On a WPA3 or WPA2-PMF network, a unicast Deauth looks like this on the wire:

```text
0000:  c0 40 3a 01 aa bb cc 11  22 33 00 11 22 33 44 55   .@:....."3.."3DU
0010:  00 11 22 33 44 55 60 00  [8B CCMP IV] [Enc] [8B MIC]
```

Notice byte `0x01` is **`0x40`** instead of `0x00`! That single bit (`Protected Frame = 1`) tells the receiver: *"Verify this frame with our shared CCMP PTK. If it wasn't encrypted by the real AP, drop it silently."*

---

## How 802.11w (PMF) Protects Deauth & Disassoc in Detail

Before **IEEE 802.11w (Protected Management Frames)**, anyone within radio range could forge a 26-byte Deauth frame with `addr2` set to the AP's BSSID and kick every client off the network—because Management frames were completely unauthenticated. 802.11w closes this hole using two complementary mechanisms depending on whether the frame is unicast or broadcast:

1. **Unicast Protection (PTK + CCMP):**
   - Once the 4-Way Handshake finishes, both the AP and client have the same **PTK**.
   - Any unicast Deauth or Disassoc sent *after* key installation must have `Protected = 1` (`fc = 0x40c0` or `0x40a0`) and a valid 8-byte CCMP Packet Number (`PN`) + 8-byte MIC.
   - If an attacker injects an unencrypted `0x00c0` frame, or guesses a stale `PN`, the client's MAC layer silently drops it.
2. **Broadcast Protection (IGTK + MME Tag `76`):**
   - When an AP shuts down and wants to kick *all* clients at once using `addr1 = ff:ff:ff:ff:ff:ff`, it cannot encrypt the frame with a single client's PTK.
   - Instead, during the 4-Way Handshake, the AP distributes a shared **IGTK (Integrity Group Temporal Key)** to every PMF-capable client.
   - The AP sends the broadcast Deauth with `Protected = 0`, leaves `reason_code` readable, and appends **Tag `76` (Management MIC IE / MME)** containing:
     - `Key ID` (2 B): Identifies which IGTK (`4` or `5`) signed the frame.
     - `IPN` (6 B): 48-bit Integrity Packet Number (prevents replay attacks).
     - `MIC` (8 B or 16 B): AES-CMAC-128 (or BIP-GMAC) cryptographic signature covering the MAC header + `reason_code`.
3. **SA Query Recovery (Anti-Spoof Re-Association):**
   - What if an attacker spoofs an *Association Request* using a connected client's MAC address to trick the AP into kicking the real client?
   - On a PMF-enabled AP, the AP refuses to tear down the existing session immediately. Instead, it replies with Association Response `status_code = 30` (*Try again later*) and sends an encrypted **SA Query Request** (Action frame `5080`, Category `8`) to the real client. Because the real client responds with the valid encrypted **SA Query Response**, the AP knows the spoofed Association Request was fake!

---

## Forensic Comparison: Legitimate Roaming vs. Rogue Deauth Flood

When investigating disconnects in Readwire, you can tell normal network behavior apart from an active deauthentication attack by checking four concrete signals:

| Signal | Normal Client Roam / AP Restart | Rogue Deauth Attack |
| :--- | :--- | :--- |
| **Reason Code** | `8` (Client leaving BSS) or `3` (AP shutting down) or `4` (Inactivity) | Usually `1` (Unspecified), `2` (Prev auth invalid), or `7` (Class 3 from nonassociated STA) |
| **Sequence Control (`seq_ctrl`)** | Increments smoothly alongside the AP's Beacons (`5010`) and Data frames | Jumps erratically or resets to `0x0000` / `0x0010` because the attacker's injector has its own sequence counter |
| **Signal Strength (Radiotap RSSI)** | Matches the real AP's or client's normal RSSI (e.g., `-55 dBm`) | Often noticeably stronger or weaker than the real AP's Beacons (`5010`) |
| **Rate & Burst Pattern** | `1` frame (plus maybe 1–2 retries if ACK missed), followed by clean re-association | Continuous bursts of `10–100+` frames per second targeting one client or `ff:ff:ff:ff:ff:ff` |

---

## Readwire UI Workflows

1. **Hunt Down Mystery Disconnects:**
   - Filter by Trail IDs `5031` or `5032` (`wifi_fc == 0xc0 || wifi_fc == 0xa0`).
   - Sort chronologically and inspect `reason_code`:
     - `reason_code == 8` from Client → AP is normal user disconnect or roaming.
     - `reason_code == 15` from AP → Client means the 4-Way Handshake timed out (wrong password or missed EAPOL frame).
     - `reason_code == 4` or `34` from AP → Client points to RF range, sleep, or interference issues.
2. **Detect Spoofed Deauth Attacks:**
   - Look for bursts of `5031` frames with `reason_code == 7` or `1` or `2`, especially with **non-sequential `seq_ctrl`** jumps compared to the real AP's Beacons (`5010`).
   - If the network uses WPA3/PMF, legitimate unicast Deauths will have `fc & 0x4000` (`Protected = 1`), whereas spoofed attacker frames will have `Protected = 0` (`c0 00`) and be ignored by clients.
3. **Correlate with Reconnection:**
   - After a legitimate `5031` (Deauth), you should see the client restart at `5030` (Auth) → `5033` (Assoc Req) → `5034` (Assoc Resp) → EAPOL.
   - After a `5032` (Disassoc) during roaming, a client may jump straight to a Reassociation Request on a *new* BSSID.

---

## Why a Client Might Ignore Deauth Frames

In authorized wireless testing or lab troubleshooting, you may send Deauthentication frames and wonder why the target device stays connected. Almost always, one of these four causes is responsible:

1. **Protected Management Frames (PMF / 802.11w):**
   - Mandatory on all **WPA3** networks and enabled by default on many modern **WPA2** enterprise and Wi-Fi 6/6E/7 APs.
   - PMF-capable clients cryptographically verify Deauth and Disassoc frames using CCMP (unicast) or BIP-CMAC (broadcast). Any forged frame without a valid MIC or `Protected` flag is silently discarded by the client's MAC layer.
2. **Wrong Channel or Wrong Band (2.4 GHz vs. 5 GHz vs. 6 GHz):**
   - Dual-band and tri-band SSIDs broadcast the same network name on multiple channels. If your client is associated on 5 GHz Channel `36` while your injector/monitor interface is sitting on 2.4 GHz Channel `1`, the client's radio never hears the frame.
3. **One-Way Injection (Missing AP ↔ Client Symmetry):**
   - Sending spoofed Deauths only from AP → Client (`addr2 = BSSID`, `addr1 = Client`) may fail if the client's driver ignores unsolicited single frames or if you are too far from the client. Sending bidirectional frames (both AP → Client and Client → AP) or targeting the specific band/channel ensures both state machines reset.
4. **Broadcast Deauth Ignored by Modern OSes:**
   - Many modern phones and laptops ignore unauthenticated broadcast Deauths (`addr1 = ff:ff:ff:ff:ff:ff`) even on non-PMF networks, or rate-limit how fast they react to them. Unicast Deauths targeting the specific client MAC (`addr1 = Client`) are far more reliable on non-PMF BSSs.

> [!WARNING]
> **Deauth floods disrupt everyone on the channel.** Sending continuous broadcast Deauths (`ff:ff:ff:ff:ff:ff`) can knock unrelated IoT devices offline and saturate airtime. Always scope lab testing to your own test BSSID and client MACs.
