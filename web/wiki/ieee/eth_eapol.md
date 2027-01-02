# 802.1X EAPOL & WPA2 4-Way Handshake (Trail ID 4000)

When you connect to a WPA2-PSK home Wi-Fi network or plug an Ethernet cable into an enterprise 802.1X switch port, your device cannot immediately send IPv4 or IPv6 packets. First, it must prove it knows the network password or holds a valid certificate, and—on Wi-Fi—both sides must derive fresh per-session encryption keys so no two devices can decrypt each other's traffic.

That authentication and key-exchange conversation runs inside **EAPOL (Extensible Authentication Protocol over LAN, `ethertype == 0x888e`, Trail ID `4000`)**. On wired Ethernet, EAPOL rides directly inside Ethernet II. On Wi-Fi, `radiotap.trs` detects the 8-byte LLC/SNAP header `aa aa 03 00 00 00 88 8e` inside QoS/Data frames and chains directly into `eapol.trs`.

---

## Everyday Intuition: The Sealed Envelope Key Exchange

Suppose you and a Wi-Fi Access Point (AP) both know a shared secret password (the **PSK**, Pre-Shared Key). You *never* want to send that password over the air—not even encrypted—and you *never* want to reuse the exact same encryption key every time you reconnect, because an eavesdropper could replay old packets or crack a static key.

Instead, you and the AP perform a **4-Way Handshake** using random numbers (**nonces**) and cryptographic signatures (**MICs**):

1. **Message 1 (AP → Client):** *"Hi! Here is a fresh random number I just rolled (`ANonce`)."*
   Now the Client has everything it needs to compute the session key (**PTK**): its own MAC, the AP's MAC, `ANonce`, its own random `SNonce`, and the shared secret **PMK**.
2. **Message 2 (Client → AP):** *"Got it! Here is my random number (`SNonce`), and I have signed this message with my new key (`MIC`) to prove I know the password."*
   Now the AP also has both nonces, computes the exact same **PTK**, and verifies the Client's `MIC`. If the password was wrong, the `MIC` fails and the AP rejects the Client!
3. **Message 3 (AP → Client):** *"Your signature checks out! Here is the shared group key (`GTK`) for broadcast/multicast traffic, encrypted and signed with our new session key. Install your keys now."*
4. **Message 4 (Client → AP):** *"Keys installed! Let's switch to encrypted data frames."*

From this moment onward, every Wi-Fi data frame is encrypted with **AES-CCMP** using the freshly derived **TK** (Temporal Key).

---

## EAPOL Header (4 Bytes) — Trail ID `4000`

Every EAPOL frame begins with a compact 4-byte header in Big-Endian byte order:

| Offset | Field | Size & Type | Meaning & Common Values |
| :--- | :--- | :--- | :--- |
| `0x00` | `version` | 1 B (`u8`) | `1` = IEEE 802.1X-2001, `2` = IEEE 802.1X-2004, `3` = IEEE 802.1X-2010. |
| `0x01` | `type` | 1 B (`u8`) | `0` = **EAP-Packet** (802.1X / WPA-Enterprise TLS/PEAP), `1` = **EAPOL-Start**, `2` = **EAPOL-Logoff**, **`3` = EAPOL-Key** (WPA/WPA2/WPA3 4-Way Handshake), `4` = **EAPOL-Encapsulated-ASF-Alert**. |
| `0x02–0x03` | `length` | 2 B (`u16`) | Length in bytes of the EAPOL body immediately following this 4-byte header (does not include the 4-byte header itself). |

---

## EAPOL-Key Body (`type == 3`) — Field-by-Field Breakdown

When `type == 3`, the body is **95+ bytes** long (95 bytes fixed header + `key_data_len` variable trailing bytes):

| Offset (in EAPOL) | Field | Size | Meaning |
| :--- | :--- | :--- | :--- |
| `0x04` | `key_desc_type` | 1 B (`u8`) | `2` = **IEEE 802.11i (RSN / WPA2 / WPA3)**, `254` (`0xfe`) = legacy WPA1 (TKIP). |
| `0x05–0x06` | `key_info` | 2 B (`u16`) | 16-bit bitmask describing key type, descriptor version, and which of the 4 handshake messages this is. |
| `0x07–0x08` | `key_length` | 2 B (`u16`) | `16` bytes (128-bit) for AES-CCMP (`32` bytes for TKIP or GCMP-256). |
| `0x09–0x10` | `replay_counter` | 8 B (`u64`) | Monotonically increasing counter. Msg 2 echoes Msg 1's counter; Msg 4 echoes Msg 3's counter. Prevents replay attacks. |
| `0x11–0x30` | `nonce` | 32 B | **ANonce** (from AP in Msg 1 and Msg 3), **SNonce** (from Client in Msg 2), or all zeros (Msg 4). |
| `0x31–0x40` | `key_iv` | 16 B | Key IV (always `0x00` × 16 in WPA2/RSN; used in legacy WPA1). |
| `0x41–0x48` | `key_rsc` | 8 B | Receive Sequence Counter for the Group Temporal Key (GTK) in Msg 3; zero otherwise. |
| `0x49–0x50` | `key_id` | 8 B | Reserved / unused in 802.11i (`0x00` × 8). |
| `0x51–0x60` | `key_mic` | 16 B | **Message Integrity Code** (HMAC-SHA1-128 for WPA2-PSK, AES-CMAC-128 for WPA3-SAE). Zero in Msg 1; populated in Msg 2, 3, and 4. |
| `0x61–0x62` | `key_data_len` | 2 B (`u16`) | Length in bytes of the trailing `key_data` field. |
| `0x63+` | `key_data` | `key_data_len` B | In Msg 2: Client's RSN IE. In Msg 3: AES-Key-Wrapped **GTK** (and IGTK for MFP) + RSN IE. |

### Decoding `key_info` (2 Bytes) to Identify Msg 1, 2, 3, or 4

The `key_info` bitmask is the fastest way to tell which step of the 4-Way Handshake you are looking at:

| Bit / Mask | Name | Purpose |
| :--- | :--- | :--- |
| `0x0007` (bits `0–2`) | **Key Descriptor Version** | `1` = HMAC-MD5 / RC4 (WPA1), `2` = **HMAC-SHA1-128 / AES-CCMP** (WPA2), `3` = **AES-CMAC-128** (802.11w / WPA3). |
| `0x0008` (bit `3`) | **Key Type** | `1` = **Pairwise (PTK)**, `0` = Group (GTK). |
| `0x0040` (bit `6`) | **Install** | `1` = Client should install the derived PTK now (set in **Msg 3**). |
| `0x0080` (bit `7`) | **Key Ack** | `1` = AP expects a response from the Client (set in **Msg 1** and **Msg 3**). |
| `0x0100` (bit `8`) | **Key MIC** | `1` = `key_mic` field contains a valid MIC (set in **Msg 2**, **Msg 3**, and **Msg 4**). |
| `0x0200` (bit `9`) | **Secure** | `1` = Both sides have derived PTK; keys are ready (set in **Msg 3** and **Msg 4**). |
| `0x1000` (bit `12`) | **Encrypted Key Data** | `1` = `key_data` is encrypted with KEK via AES Key Wrap (set in **Msg 3**). |

Putting those flags together gives a foolproof signature table for all four messages:

| Handshake Step | Direction | `key_info` (Typical WPA2) | Active Flags | Nonce Present | MIC Present? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Message 1 of 4** | AP → Client | `0x008a` | `Pairwise \| Ack` | **ANonce** | No (`0x00...`) |
| **Message 2 of 4** | Client → AP | `0x010a` | `Pairwise \| MIC` | **SNonce** | **Yes** |
| **Message 3 of 4** | AP → Client | `0x13ca` | `Pairwise \| Install \| Ack \| MIC \| Secure \| EncData` | **ANonce** | **Yes** |
| **Message 4 of 4** | Client → AP | `0x030a` | `Pairwise \| MIC \| Secure` | Zeros | **Yes** |

---

## How WPA2 Passphrase Verification Works

If you capture a 4-Way Handshake in Readwire on a monitor interface (`mon0`) and want to verify whether a known passphrase matches (or decrypt subsequent CCMP data frames), the math follows four exact steps:

1. **Collect the Four Inputs from the Capture:**
   * **Beacon / Probe Response:** Provides the network `SSID` and AP BSSID (`AA`).
   * **Message 1:** Provides `ANonce`.
   * **Message 2:** Provides Client MAC (`SPA`), `SNonce`, `key_mic` (16 B), and the raw `eapol_msg2` bytes.
2. **Derive the Pairwise Master Key (`PMK`, 32 bytes):**
   ```text
   PMK = PBKDF2-HMAC-SHA1(password = passphrase, salt = SSID, iterations = 4096, dkLen = 32)
   ```
   *(This is the slow, intentionally expensive step—4,096 rounds of HMAC-SHA1 per SSID/passphrase pair.)*
3. **Derive the Pairwise Transient Key (`PTK`, 64 bytes):**
   Sort the two MACs lexicographically (`min(AA, SPA) || max(AA, SPA)`) and sort the two nonces (`min(ANonce, SNonce) || max(ANonce, SNonce)`), then run the IEEE 802.11i PRF-512:
   ```text
   PTK = PRF-512(PMK, "Pairwise key expansion", min_mac || max_mac || min_nonce || max_nonce)
   ```
   The 64-byte `PTK` splits into three subkeys:
   * `PTK[0..15]` = **KCK** (Key Confirmation Key — used to compute/verify `key_mic`).
   * `PTK[16..31]` = **KEK** (Key Encryption Key — used to unwrap `key_data` in Msg 3).
   * `PTK[32..47]` = **TK** (Temporal Key — used by AES-CCMP to encrypt/decrypt Wi-Fi data frames).
4. **Verify the MIC:**
   Take the exact raw EAPOL-Key frame of Message 2 (starting at `version`), **zero out the 16-byte `key_mic` field (`0x51..0x60`)**, and compute:
   ```text
   computed_mic = HMAC-SHA1(key = KCK, data = eapol_msg2_with_zeroed_mic)[0..15]
   ```
   If `computed_mic == key_mic`, the passphrase is 100% verified, and `TK` can decrypt every unicast Wi-Fi packet in that session!

---

## Byte-by-Byte Hex Walkthrough: EAPOL-Key Message 1 of 4

Here is the raw EAPOL payload (starting at `version`, right after Ethernet II `0x888e` or 802.11 LLC/SNAP `aa aa 03 00 00 00 88 8e`) for a WPA2 **Message 1 of 4**:

```text
Offset  00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f
0x0000  02 03 00 5f 02 00 8a 00 10 00 00 00 00 00 00 00
0x0010  01 4a 9f 2c 11 8b 7e 04 d2 ... (32B ANonce) ...
0x0030  00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00
0x0040  00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00
0x0050  00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00
0x0060  00 00 00
```

* **`0x00` (`02`):** `version = 2` (802.1X-2004).
* **`0x01` (`03`):** `type = 3` (EAPOL-Key).
* **`0x02–0x03` (`00 5f`):** `length = 95` bytes (`4 + 95 = 99` bytes total EAPOL frame).
* **`0x04` (`02`):** `key_desc_type = 2` (IEEE 802.11i RSN / WPA2).
* **`0x05–0x06` (`00 8a`):** `key_info = 0x008a` (`Version=2 | Pairwise | Ack` → **Message 1 of 4**).
* **`0x07–0x08` (`00 10`):** `key_length = 16` bytes (AES-CCMP).
* **`0x09–0x10` (`00 00 00 00 00 00 00 01`):** `replay_counter = 1`.
* **`0x11–0x30` (`4a 9f 2c ...`):** 32-byte `ANonce` generated by the AP.
* **`0x31–0x60` (`00 ...`):** `key_iv`, `key_rsc`, `key_id`, and `key_mic` are all zeros.
* **`0x61–0x62` (`00 00`):** `key_data_len = 0` (no trailing PMKID or RSN IE in this Msg 1).

---

## Readwire UI Workflows

1. **Capturing a Clean 4-Way Handshake:**
   * Put your Wi-Fi adapter into monitor mode (`mon0`) tuned to the target AP's channel.
   * Filter in Readwire with `eapol` (or `eth.ethertype == 0x888e`).
   * Toggle Wi-Fi off/on on a client device (or wait for a roam/re-association) and watch all four `EAPOL-Key` frames appear in sequence.
2. **Identifying Which Message You Captured:**
   * Expand **802.1X Authentication (`eapol`, Trail ID 4000)** in the Protocol Tree.
   * Check `key_info`: `0x008a` = Msg 1, `0x010a` = Msg 2, `0x13ca` = Msg 3, `0x030a` = Msg 4.
3. **Verifying Replay Counters:**
   * Confirm Msg 1 and Msg 2 share the exact same `replay_counter`, and Msg 3 and Msg 4 share the next incremented `replay_counter`.

---

## Troubleshooting 802.1X & WPA2 Handshakes

| Symptom in Readwire | Likely Root Cause | Diagnostic & Fix |
| :--- | :--- | :--- |
| **Msg 1 → Msg 2 → Deauth (no Msg 3)** | **Wrong Wi-Fi passphrase!** The AP computed PTK, checked Msg 2's `key_mic`, and rejected it. | Verify the PSK/password on the client device. |
| **Msg 1 repeats 3–4 times, then Deauth (no Msg 2)** | Client never heard Msg 1 (weak signal / hidden node) or AP didn't hear Msg 2. | Move the capture device closer to the client/AP or check antenna/channel interference. |
| **Only Msg 1 & Msg 3 captured (missing Msg 2 & 4)** | Monitor sniffer is too far from the client, or client is transmitting at a higher MCS/spatial stream (e.g., 802.11ac/ax) the sniffer NIC cannot decode. | Position the sniffer closer to the client or use a capture adapter supporting the same spatial streams/band. |
| **Wired `ethertype == 0x888e` shows `type == 0` (EAP-Packet) stalling** | Enterprise **802.1X** (EAP-TLS / PEAP) RADIUS server unreachable or client certificate untrusted. | Expand `EAP-Packet` to check `EAP Code` (`Request`, `Response`, `Success`, `Failure`) and TLS alert messages. |


---

## PMKID: Clientless Handshake Capture in Modern APs

In **WPA2/WPA3** networks supporting **802.11r (Fast Roaming)** or standard RSN PMK caching, you do not always need all four EAPOL messages to verify a passphrase! Many Access Points include an optional **PMKID** inside the `key_data` field of **Message 1 of 4** (`key_data_len >= 22`, RSN PMKID KDE tag `dd 14 00 0f ac 04 <16-byte PMKID>`).

The **PMKID** is computed directly from the `PMK` without any client `SNonce` or `ANonce`:

```text
PMKID = HMAC-SHA1-128(key = PMK, data = "PMK Name" || AA (BSSID) || SPA (Client MAC))
```

In Readwire, if you expand **Message 1 of 4** (`eapol`) and see `key_data_len == 22` (instead of `0`), that trailing 22-byte block is the AP's RSN PMKID! Even if the client never sends Message 2, Message 1 alone contains enough cryptographic material to test whether a candidate passphrase matches the AP.

---

## Wired 802.1X (`type == 0`: EAP-Packet) vs. Wi-Fi EAPOL-Key (`type == 3`)

While Wi-Fi home networks use `type == 3` (`EAPOL-Key`) for the 4-Way Handshake, enterprise wired Ethernet ports and **WPA2-Enterprise / WPA3-Enterprise** Wi-Fi networks use **`type == 0` (`EAP-Packet`)** *before* the 4-Way Handshake even begins:

1. **Port Connects / Client Associates:** Switch port is in the *Unauthorized* state (only `ethertype == 0x888e` frames are permitted; DHCP, ARP, and IP are blocked).
2. **`EAPOL-Start` (`type == 1`, optional):** Client prods the switch/authenticator to begin authentication.
3. **`EAP-Request/Identity` → `EAP-Response/Identity`:** Switch asks *"Who are you?"* and client replies with its username or anonymous NAI (e.g., `anonymous@corp.example`).
4. **EAP Tunnel Negotiation (EAP-TLS, PEAP, or EAP-TTLS):** Switch proxies EAP frames inside **RADIUS** (UDP `1812`) to the authentication server. In Readwire, you will see a sequence of `EAP-Packet` frames carrying TLS `ClientHello`, `ServerHello`, Certificates, and encrypted inner credentials.
5. **`EAP-Success` (`Code = 3`):** Authentication passes! On wired 802.1X, the switch port transitions to *Authorized* and DHCP begins. On Wi-Fi Enterprise, the AP receives the derived **MSK/PMK** from RADIUS and immediately launches **EAPOL-Key Message 1 of 4** (`type == 3`).

---

## WPA3-SAE & Protected Management Frames (802.11w)

If you capture a **WPA3-Personal (SAE)** handshake in Readwire, the 4-Way Handshake still uses `EAPOL-Key` (`type == 3`), with two visible differences from WPA2-PSK:
* **Key Descriptor Version (`key_info & 0x0007`):** Set to **`3`** (or `0` with negotiated AKM) instead of `2`, indicating **AES-CMAC-128** (instead of HMAC-SHA1-128) for `key_mic` and **HMAC-SHA-256** for key derivation!
* **IGTK in Message 3:** Because WPA3 mandates **Protected Management Frames (802.11w / MFP)**, Message 3's encrypted `key_data` carries both the **GTK** (for broadcast data) and the **IGTK** (Integrity Group Temporal Key, for authenticating broadcast Deauth/Disassoc management frames).

> **Tip:** Before the WPA3 4-Way Handshake even starts, the passphrase is negotiated via **SAE (Simultaneous Authentication of Equals / Dragonfly)** inside **802.11 Authentication** frames (`Commit` and `Confirm`), which protects against offline dictionary attacks even if an attacker captures the entire 4-Way Handshake!


---

## Real-World Case Study: Why Clients Fail to Reconnect After Roaming

In multi-AP Wi-Fi deployments (such as a home mesh or an office with several ceiling APs broadcasting the same SSID), clients frequently roam from `AP-1` to `AP-2` as you walk down a hallway. When roaming feels sluggish or drops active SSH/video calls, capturing **EAPOL** (`ethertype == 0x888e`) on the destination AP's channel reveals exactly where the delay occurred:

* **Full 4-Way Handshake on Every Roam:** If you see `Authentication` → `Reassociation` → all 4 `EAPOL-Key` frames (`Msg 1`, `Msg 2`, `Msg 3`, `Msg 4`) taking 50–200 ms (or 1–2 seconds on WPA2-Enterprise with RADIUS round-trips), **802.11r (Fast BSS Transition)** or **PMK Caching** is disabled.
* **Stalled at `Msg 3` or `Msg 4`:** Often caused by **802.11w (Protected Management Frames)** or **GTK/IGTK** key-index mismatches between APs in different vendor firmware versions.
* **Repeated `EAPOL-Key` Group Key Handshakes (`Key Type = 0`):** Every time the AP rotates the broadcast **GTK** (typically every 3,600 seconds or when any client disconnects), it sends a **2-Way Group Key Handshake** (`Msg 1` with `Key Type = 0, Encrypted Key Data = 1` carrying the new GTK, and `Msg 2` ACK from the client). If a sleeping IoT device misses that GTK rotation, it loses broadcast/ARP connectivity until it re-associates!
