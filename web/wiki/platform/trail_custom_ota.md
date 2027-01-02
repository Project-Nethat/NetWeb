# Custom Over-the-Air Protocols with Trail

Standard networking stacks force you through layers of boilerplate—Ethernet headers, ARP resolution, IPv4/IPv6 addressing, UDP/TCP ports, and (on Wi-Fi) AP association and WPA2 handshakes—before you can send a single byte of application data.

With **Trail** and a Wi-Fi adapter in **Monitor Mode (`mon0`)** (or raw Ethernet with `ethertype 0x88b5`), two nodes that share the same `.trs` file can invent, dissect, and exchange **completely private P2P wireless protocols** that standard OS stacks and off-the-shelf dissectors cannot parse.

> **Why Use Custom OTA Protocols?**
> - **Wireless Sensor & Mesh Labs:** Send lightweight telemetry heartbeats without DHCP or AP association.
> - **Protocol Prototyping:** Design and iterate on wire formats in seconds by editing a `.trs` file—no kernel modules or C recompiles required.
> - **Teaching & Capture-the-Flag:** Craft custom magic-byte frames that students must reverse-engineer or dissect with their own `.trs` rules.

---

## How Much Freedom Do You Have on `mon0`?

On monitor-mode Wi-Fi (`IEEE802_11_RADIO`), the radio hardware and Linux `mac80211` subsystem only require a minimal framing envelope to put your bytes on the air:

1. **8-Byte TX Radiotap Header:** Tells `mac80211` basic transmit parameters (such as TX flags/rate). Readwire's Inject workbench recalculates TX Radiotap fields (`rt_version`, `rt_pad`, `rt_len`, `rt_present`) automatically.
2. **24-Byte 802.11 MAC Envelope:**
   - `fc`: Frame Control, typically `0x0008` (**Data**) or `0x00d0` (**Management Action**).
   - `duration`: 2-byte NAV value (`0` for simple lab frames).
   - `addr1`: 6-byte Destination / Receiver MAC (`ff:ff:ff:ff:ff:ff` for broadcast, or a peer's 6-byte node ID).
   - `addr2`: 6-byte Transmitter MAC (your node's 6-byte ID; use locally administered MACs like `02:ca:fe:ba:be:01`).
   - `addr3`: 6-byte BSSID / Mesh Cluster ID (`02:00:00:00:00:01` or `ff:ff:ff:ff:ff:ff`).
   - `seq_ctrl`: 2-byte sequence/fragment control.
3. **4-Byte Hardware FCS:** Appended automatically by the Wi-Fi NIC hardware on transmit (and stripped by `bedins_parse_packet()` / `bedins_parse_to_json()` when Radiotap Flags `0x10` indicates FCS-at-end).

Everything inside the remaining **~2,200 bytes** of payload is **100% yours**:

- **No IP, TCP, UDP, ARP, or DHCP required.**
- **No AP association or WPA2/WPA3 handshake required.**
- **Arbitrary 6-byte Node IDs** directly in `addr1` / `addr2` / `addr3`.

---

## Two Ways to Wrap Custom OTA Payloads in 802.11

When building a custom protocol over `mon0`, you have two clean architectural choices depending on whether you want **self-contained 802.11 headers** or **layered encapsulation**:

### Approach 1: Layered Encapsulation via `_prefix_hex` or `_payload_hex`

In C (`bedins_build_packet()`), Trail supports two special `bedins_kv_t` keys:
- **`_prefix_hex`**: Prepended *before* the protocol's own `builder { ... }` bytes.
- **`_payload_hex`**: Appended *after* the protocol's own `builder { ... }` bytes.

This lets you keep your `.trs` protocol focused purely on your application payload (`magic`, `node_id`, `msg_seq`, `flags`, `payload`) while wrapping it in an 8-byte Radiotap + 24-byte 802.11 MAC header at transmit time—or building the 802.11 wrapper with one `bedins_build_packet()` call and passing the inner custom protocol as `_payload_hex`.

### Approach 2: Inline 802.11 Wrapper Fields Inside `builder { ... }`

If you want one-click transmission directly from the **Inject** UI (`Alt+8`) without writing wrapper code, include the 8-byte Radiotap header and 24-byte 802.11 MAC header directly in your `builder { ... }` block, and use `when bytes[0, 4] == "..."` in the dissector body (since `Radiotap` + `802.11` strip the outer headers before dispatching the payload).

---

## Step-by-Step: Designing `CustomMeshBeacon` (`examples/custom_ota.trs`)

Let's walk through a real custom OTA protocol included in `examples/custom_ota.trs`:

```trs
protocol CustomMeshBeacon {
    id 9001
    when bytes[0, 4] == "4e 48 4d 31"
    layer "CUSTOM_MESH"
    category "Custom/Mesh"
    endian big
    short "Custom peer-to-peer mesh heartbeat"

    builder {
        field magic   ascii[4] label "Protocol Magic"  default "NHM1"
        field node_id u16      label "Sender Node ID"  default "101"
        field msg_seq u32      label "Sequence Number" default "1"
        field flags   u8       label "Mesh Flags"      default "0x01" format hex
        field payload ascii    label "Message Text"    default "hello-mesh"
    }

    field magic   ascii[4] label "Protocol Magic"
    field node_id u16      label "Sender Node ID"
    field msg_seq u32      label "Sequence Number"
    field flags   u8       label "Mesh Flags" format hex
    field payload rest     label "Message Text" format ascii

    summary "Mesh #{node_id} seq={msg_seq}: {payload}"
}
```

### Why Each Line Matters

1. **`id 9001`:** Keeps custom lab protocols cleanly in the `9000+` range away from IEEE/IETF IDs.
2. **`when bytes[0, 4] == "4e 48 4d 31"`:** `4e 48 4d 31` is `"NHM1"` in ASCII. Using a 4-byte magic prefix guarantees Trail only invokes `CustomMeshBeacon` on frames that genuinely start with your signature.
3. **`endian big`:** Ensures `node_id` (`u16`) and `msg_seq` (`u32`) are encoded in network byte order consistently across x86_64, ARM, and RISC-V nodes.
4. **`builder { ... }`:** Gives every field a sensible `default` so you can click **Build Hex** or **Send Once** in the **Inject** tab immediately.
5. **`payload rest`:** Consumes whatever bytes remain after the 11-byte fixed header, so your message text can be 5 bytes or 500 bytes without needing an explicit length field.

---

## Two-Node P2P Request / Reply `.trs` Example (with 802.11 Wrapper & `action`)

For an interactive two-node wireless lab—where Node A sends a **Query** and Node B right-clicks the captured frame to send a **Response** back to Node A's MAC—you can include the 802.11 Radiotap + MAC envelope directly in `builder { ... }` and wire the two protocols with `action`:

```trs
# two_node_ota.trs — Two-node P2P wireless Query/Reply over mon0

protocol PeerOtaQuery {
    id 9050
    when bytes[0, 4] == "50 32 50 51"
    layer "P2P_QUERY"
    category "Custom/P2P"
    endian big
    short "P2P wireless query over 802.11 monitor mode"

    action "Send P2P Reply" target 9051 swap clear "src_node" desc "Reply directly to the querying peer MAC"

    builder {
        # 8-byte minimal TX Radiotap header (little-endian)
        field rt_version u8  label "Radiotap Version" section "1. Radiotap" default "0"
        field rt_pad     u8  label "Radiotap Pad"     section "1. Radiotap" default "0"
        field rt_len     u16 label "Radiotap Length"  section "1. Radiotap" default "8"
        field rt_present u32 label "Radiotap Present" section "1. Radiotap" default "0x00000000" format hex

        # 24-byte 802.11 Data/Action MAC envelope
        field fc         u16 label "Frame Control"    section "2. 802.11 MAC" default "0x0008" format hex
        field duration   u16 label "Duration (us)"    section "2. 802.11 MAC" default "0"
        field addr1      mac label "Receiver MAC"     section "2. 802.11 MAC" default "ff:ff:ff:ff:ff:ff"
        field addr2      mac label "Transmitter MAC"  section "2. 802.11 MAC" default "02:ca:fe:00:00:01"
        field addr3      mac label "Cluster BSSID"    section "2. 802.11 MAC" default "02:ca:fe:ff:ff:00"
        field seq_ctrl   u16 label "Sequence Control" section "2. 802.11 MAC" default "0"

        # Custom P2P Query payload
        field magic      ascii[4] label "Magic"       section "3. P2P Payload" default "P2PQ"
        field src_node   u16      label "Sender ID"   section "3. P2P Payload" default "1"
        field req_id     u32      label "Request ID"  section "3. P2P Payload" default "1001"
        field query      ascii    label "Query Text"  section "3. P2P Payload" default "ping-temp"
    }

    field magic    ascii[4] label "Magic"
    field src_node u16      label "Sender ID"
    field req_id   u32      label "Request ID"
    field query    rest     label "Query Text" format ascii

    summary "P2P Query #{src_node} req={req_id}: {query}"
}

protocol PeerOtaReply {
    id 9051
    when bytes[0, 4] == "50 32 50 52"
    layer "P2P_REPLY"
    category "Custom/P2P"
    endian big
    short "P2P wireless reply over 802.11 monitor mode"

    action "Send Follow-Up Query" target 9050 swap clear "src_node" desc "Send another query to this responder"

    builder {
        field rt_version u8  label "Radiotap Version" section "1. Radiotap" default "0"
        field rt_pad     u8  label "Radiotap Pad"     section "1. Radiotap" default "0"
        field rt_len     u16 label "Radiotap Length"  section "1. Radiotap" default "8"
        field rt_present u32 label "Radiotap Present" section "1. Radiotap" default "0x00000000" format hex

        field fc         u16 label "Frame Control"    section "2. 802.11 MAC" default "0x0008" format hex
        field duration   u16 label "Duration (us)"    section "2. 802.11 MAC" default "0"
        field addr1      mac label "Receiver MAC"     section "2. 802.11 MAC" default "02:ca:fe:00:00:01"
        field addr2      mac label "Transmitter MAC"  section "2. 802.11 MAC" default "02:ca:fe:00:00:02"
        field addr3      mac label "Cluster BSSID"    section "2. 802.11 MAC" default "02:ca:fe:ff:ff:00"
        field seq_ctrl   u16 label "Sequence Control" section "2. 802.11 MAC" default "0"

        field magic      ascii[4] label "Magic"       section "3. P2P Payload" default "P2PR"
        field src_node   u16      label "Responder ID" section "3. P2P Payload" default "2"
        field req_id     u32      label "Request ID"  section "3. P2P Payload" default "1001"
        field answer     ascii    label "Answer Text" section "3. P2P Payload" default "24.6C"
    }

    field magic    ascii[4] label "Magic"
    field src_node u16      label "Responder ID"
    field req_id   u32      label "Request ID"
    field answer   rest     label "Answer Text" format ascii

    summary "P2P Reply #{src_node} req={req_id}: {answer}"
}
```

> **Tip:** Notice that in `PeerOtaQuery` and `PeerOtaReply`, the outer Radiotap + 802.11 header fields (`rt_version`..`seq_ctrl`) are little-endian in the IEEE 802.11 spec, while `endian big` is set at the protocol level for `src_node` (`u16`) and `req_id` (`u32`). Keep `rt_len = 8`, `rt_present = 0x00000000`, and `fc = 0x0008` (or use `_prefix_hex` in C with a little-endian 802.11 header) if your NIC checks exact little-endian `fc` bits.

---

## Loading & Testing Your Custom `.trs` Protocol

### Step 1: Load the `.trs` File

You can load `examples/custom_ota.trs` via the **Rules** tab (`Alt+6`), or via `curl` / Python / JS:

```bash
curl -s -X POST http://127.0.0.1:8080/api/bedins/load \
  -H "Content-Type: application/json" \
  -d '{"path": "examples/custom_ota.trs"}' | jq .
```

### Step 2: Put Both Radios on the Same Channel

If Node A transmits on Channel 1 (`2412 MHz`) and Node B listens on Channel 6 (`2437 MHz`), Node B will hear nothing. Use the **Interfaces** tab (`Alt+5`) or `/api/interfaces/channel` to lock both `mon0` interfaces to the same channel, and bring down any managed interface (`wlp1s0`) sharing the same `wiphy` so NetworkManager does not hop channels in the background.

---

## Complete Examples (C, Python, JS, curl)

### C: Synthesize & Transmit `CustomMeshBeacon` with `nethat_bridge.h`

```c
#include "nethat_bridge.h"
#include <stdio.h>

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedins_engine_t *eng = bedins_create();
    if (bedins_add_file(eng, "examples/custom_ota.trs", err, sizeof(err)) != 0) {
        fprintf(stderr, "TRS error: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    bedrock_session_t *sess = NULL;
    if (bedrock_open("mon0", NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Bedrock open error: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    bedins_kv_t kvs[] = {
        { "magic",   "NHM1" },
        { "node_id", "101" },
        { "msg_seq", "42" },
        { "flags",   "0x01" },
        { "payload", "mesh-node-online" },
    };

    size_t sent = 0;
    if (nethat_bridge_build_and_send(eng, sess, 9001, kvs, 5, &sent, err, sizeof(err)) == BEDROCK_OK) {
        printf("Transmitted %zu bytes of CustomMeshBeacon\n", sent);
    } else {
        fprintf(stderr, "TX failed: %s\n", err);
    }

    bedrock_close(sess);
    bedins_destroy(eng);
    return 0;
}
```

### C: Wrapping a Payload with `_prefix_hex` Using Pure `bedins_build_packet()`

If you want to build the 8-byte Radiotap + 24-byte 802.11 Data header explicitly and prepend it to `CustomMeshBeacon` (`9001`), pass `_prefix_hex`:

```c
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

int main(void) {
    char err[256];
    bedins_engine_t *eng = bedins_create();
    if (bedins_add_file(eng, "examples/custom_ota.trs", err, sizeof(err)) != 0) {
        fprintf(stderr, "Load error: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    /* 8B Radiotap (00 00 08 00 00 00 00 00) + 24B 802.11 Data (fc=0x0008 LE) */
    const char *wifi_prefix =
        "0000080000000000"
        "08000000"
        "ffffffffffff"
        "02cafebabe01"
        "020000000001"
        "0000";

    bedins_kv_t kvs[] = {
        { "_prefix_hex", wifi_prefix },
        { "magic",       "NHM1" },
        { "node_id",     "101" },
        { "msg_seq",     "99" },
        { "flags",       "0x01" },
        { "payload",     "wrapped-ota" },
    };

    uint8_t *frame = NULL;
    size_t frame_len = 0;
    if (bedins_build_packet(eng, 9001, kvs, 6, &frame, &frame_len, err, sizeof(err)) == 0) {
        printf("Built %zu-byte 802.11 + CustomMeshBeacon frame\n", frame_len);
        free(frame);
    } else {
        fprintf(stderr, "Build error: %s\n", err);
    }

    bedins_destroy(eng);
    return 0;
}
```

### Python: Two-Node Ping/Pong Loop (`nethat_sdk.py`)

```python
import time
import nethat_sdk as rw

# Node B: Listen for PeerOtaQuery (9050) and automatically transmit PeerOtaReply (9051)
rw.start_capture(source="mon0", mode="live", bpf="")
last_id = 0

print("Listening for PeerOtaQuery (9050) on mon0...")
while True:
    res = rw.packets(since=last_id, limit=50)
    for pkt in res.get("packets", []):
        last_id = max(last_id, pkt["id"])
        if pkt.get("bedcode_id") == 9050:
            peer_mac = pkt.get("src") or "ff:ff:ff:ff:ff:ff"
            print(f"[RX Query #{pkt['id']}] from {peer_mac}: {pkt.get('summary')}")
            tx = rw.inject_send(
                iface="mon0",
                bedcode_id=9051,
                fields={
                    "addr1": peer_mac,
                    "addr2": "02:ca:fe:00:00:02",
                    "addr3": "02:ca:fe:ff:ff:00",
                    "magic": "P2PR",
                    "src_node": 2,
                    "req_id": 1001,
                    "answer": "24.6C",
                },
            )
            print(" -> Sent PeerOtaReply:", tx)
    time.sleep(0.15)
```

### JavaScript: Build & Send Custom OTA Frames (`inject_driver.js`)

```js
import { createHttpDriver } from './drivers/http.js';
import { createInjectDriver } from './drivers/inject_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const inject = createInjectDriver(http);

const fields = [
  { key: 'magic', value: 'NHM1' },
  { key: 'node_id', value: '202' },
  { key: 'msg_seq', value: '1' },
  { key: 'flags', value: '0x03' },
  { key: 'payload', value: 'hello-from-js' },
];

const built = await inject.build(9001, fields);
console.log('Preview hex:', built.hex);

const sent = await inject.sendOnce({ iface: 'mon0', bedcodeId: 9001, fields });
console.log('Transmitted:', sent);
```

### curl: Load, Build, and Inject in Three Commands

```bash
# 1. Load the custom .trs file
curl -s -X POST http://127.0.0.1:8080/api/bedins/load \
  -H "Content-Type: application/json" \
  -d '{"path": "examples/custom_ota.trs"}' | jq .

# 2. Preview the synthesized bytes
curl -s -X POST http://127.0.0.1:8080/api/inject/build \
  -H "Content-Type: application/json" \
  -d '{
    "bedcode_id": 9001,
    "fields": [
      {"key": "magic", "value": "NHM1"},
      {"key": "node_id", "value": "101"},
      {"key": "msg_seq", "value": "7"},
      {"key": "flags", "value": "0x01"},
      {"key": "payload", "value": "curl-ota-test"}
    ]
  }' | jq .

# 3. Transmit over mon0
curl -s -X POST http://127.0.0.1:8080/api/inject/send \
  -H "Content-Type: application/json" \
  -d '{
    "iface": "mon0",
    "bedcode_id": 9001,
    "fields": [
      {"key": "magic", "value": "NHM1"},
      {"key": "node_id", "value": "101"},
      {"key": "msg_seq", "value": "7"},
      {"key": "flags", "value": "0x01"},
      {"key": "payload", "value": "curl-ota-test"}
    ]
  }' | jq .
```

---

## Common Pitfalls & Best Practices

| Pitfall | Why It Happens | How to Fix |
| :--- | :--- | :--- |
| **Receiver sees zero frames** | Channel mismatch or `wlp1s0` is still UP and scanning. | Set `wlp1s0` DOWN and lock `mon0` to the same channel on both hosts. |
| **Locally administered MACs** | Using a real vendor OUI can collide with nearby devices. | Set the `0x02` bit in the first byte (e.g., `02:ca:fe:ba:be:01`). |
| **Magic byte collision** | A 1- or 2-byte magic prefix matches random traffic. | Use at least a 4-byte magic prefix (`"NHM1"`) in `when bytes[0, 4]`. |
| **Packet dropped by driver** | Frame shorter than minimum 802.11 / Ethernet size or invalid Radiotap. | Include an 802.11 MAC envelope or use `ethertype 0x88b5` on Ethernet. |

---

## Wire Layout Comparison: `mon0` vs. Ethernet (`0x88b5`)

Depending on your lab hardware, you can run custom Trail protocols over either **Wi-Fi Monitor Mode** or **Wired/Virtual Ethernet (`veth`)**.

### Option A: Wi-Fi Monitor Mode (`mon0`, `IEEE802_11_RADIO`)

```
+--------------------+----------------------+----------------------------------+------------------+
| TX Radiotap (8 B)  | 802.11 MAC (24 B)    | Your Custom Payload (up to ~2200B)| Hardware FCS (4B)|
| flags, rate        | fc=0x0008/0x00d0     | magic ("NHM1") + fields + TLVs    | Added by radio   |
|                    | addr1, addr2, addr3  |                                  |                  |
+--------------------+----------------------+----------------------------------+------------------+
```

### Option B: Ethernet / `veth` (`eth0` / `veth0`, `EN10MB`)

If you don't have a monitor-mode Wi-Fi card handy, create a `veth` pair in the **Interfaces** tab (`Alt+5`) and use IEEE's reserved **Local Experimental EtherType `0x88b5`**:

```trs
protocol CustomEthTelemetry {
    id 9002
    when ethertype == 0x88b5
    layer "CUSTOM_ETH"
    category "Custom/Lab"
    endian big
    short "Custom Layer-2 Ethernet telemetry frame (no IP/UDP)"

    builder {
        field dst_mac mac     label "Destination MAC" default "ff:ff:ff:ff:ff:ff"
        field src_mac mac     label "Source MAC"      default "02:00:00:00:00:01"
        field sensor  u16     label "Sensor ID"       default "42"
        field temp_c  i16     label "Temp (0.1 C)"    default "235"
        field note    ascii   label "Note"            default "rack-a"
    }

    field sensor u16  label "Sensor ID"
    field temp_c i16  label "Temperature (0.1 C)"
    field note   rest label "Note" format ascii

    summary "Sensor #{sensor} temp={temp_c}: {note}"
}
```

---

## Complete C Receiver + Transmitter Pair

Below is a minimal C receiver using `bedrock_open()` + `nethat_bridge_decode()` that listens for `CustomMeshBeacon` (`id 9001`) frames on `mon0`:

```c
#include "nethat_bridge.h"
#include <stdio.h>
#include <string.h>

typedef struct {
    const bedins_engine_t *eng;
    const char *dlt;
} rx_ctx_t;

static void on_frame(const bedrock_packet_t *pkt, void *ud) {
    rx_ctx_t *ctx = (rx_ctx_t *)ud;
    bedcode_packet_t c_pkt;
    bedins_parsed_t trs_pkt;

    if (nethat_bridge_decode(ctx->eng, ctx->dlt, pkt, &c_pkt, &trs_pkt) == 0) {
        if (trs_pkt.bedcode_id == 9001) {
            printf("OTA Mesh Frame (%u B): %s\n", pkt->captured_len, trs_pkt.summary);
        }
    }
}

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedins_engine_t *eng = bedins_create();
    if (bedins_add_file(eng, "examples/custom_ota.trs", err, sizeof(err)) != 0) {
        fprintf(stderr, "TRS load error: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    bedrock_session_t *sess = NULL;
    if (bedrock_open("mon0", NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Bedrock open error: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    rx_ctx_t ctx = { .eng = eng, .dlt = bedrock_session_datalink_name(sess) };
    bedrock_capture(sess, 0, on_frame, &ctx, err, sizeof(err));

    bedrock_close(sess);
    bedins_destroy(eng);
    return 0;
}
```

---

## Multi-Node Addressing Patterns on `mon0`

Because `addr1`, `addr2`, and `addr3` are just 6-byte fields in the 802.11 MAC header, you can encode logical routing directly without IP:

- **Broadcast (`ff:ff:ff:ff:ff:ff` in `addr1`):** Every listening node on the channel receives the frame.
- **Unicast Peer (`02:00:00:00:00:02` in `addr1`):** Allows BPF hardware/kernel filtering (`wlan addr1 02:00:00:00:00:02`) so each node only wakes up for frames addressed to its own 6-byte ID.
- **Cluster / Network ID (`addr3`):** Use `addr3` as a shared 6-byte mesh group ID so multiple independent labs can share the same RF channel without cross-talk.

---

## Receiving & Logging Custom OTA Packets with Bedpy & Alpine

Once your custom `.trs` protocol is loaded in `readwire-http`, you can process incoming OTA frames in real time using either **Bedpy (`Alt+7`)** or the **Alpine Linux Terminal (`Alt+4`)**.

### Option 1: Poll Captured OTA Frames via `nethat_sdk.py`

```python
import time
import nethat_sdk as rw

rw.start_capture(source="mon0", mode="live", bpf="")
last_id = 0

while True:
    res = rw.packets(since=last_id, limit=50)
    for pkt in res.get("packets", []):
        last_id = max(last_id, pkt["id"])
        if pkt.get("bedcode_id") == 9001 or "Mesh #" in pkt.get("summary", ""):
            print(f"[OTA] #{pkt['id']} {pkt['src']} -> {pkt['dst']} | {pkt['summary']}")
    time.sleep(0.25)
```

### Option 2: Analyze Exported Packets Inside Alpine (`Alt+4`)

Click **Sync Packets** in the **Terminal** ribbon (or call `POST /api/terminal/sync-packets`), then inspect `/readwire/packets/latest.json` with `jq` right inside the Alpine shell:

```sh
jq '.packets[] | select(.bedcode_id == 9001) | {id, src, dst, summary}' /readwire/packets/latest.json
```

---

## Troubleshooting Wi-Fi Monitor Mode Injection

1. **Driver Does Not Support Monitor Injection:** Some consumer Wi-Fi chipsets (or VMs without USB passthrough) can capture in monitor mode but silently drop injected frames. Test with a known-working USB adapter (`ath9k_htc`, `rt2800usb`, `rtl8812au`, or `mac80211_hwsim` for virtual kernel-space Wi-Fi testing).
2. **`mac80211_hwsim` Virtual Lab Tip:** On Linux, `sudo modprobe mac80211_hwsim radios=2` creates two virtual Wi-Fi radios (`wlan0` and `wlan1`) that hear each other's monitor-mode frames in software—no RF hardware or antennas required!
3. **Verify on a Second Receiver:** Always confirm your OTA frames are actually leaving the antenna by capturing on a second `mon0` interface (or second `mac80211_hwsim` radio) tuned to the exact same channel.

---

## End-to-End Lab Checklist: Two-Node OTA Mesh Test

Follow this quick checklist when testing a custom OTA protocol between two Linux hosts (or two `mac80211_hwsim` virtual radios):

1. **Same `.trs` File on Both Nodes:** Place `custom_ota.trs` in `trs_lib/` (or load via `POST /api/bedins/load`) on both Node A and Node B.
2. **Disable Managed Interference:** On both nodes, bring `wlp1s0` **DOWN** in the **Interfaces** tab (`Alt+5`) so NetworkManager does not change channels during background scans.
3. **Lock Monitor Channel:** Create `mon0` and tune both nodes to the exact same channel (for example, Channel `6` = `2437 MHz`) via `POST /api/interfaces/channel`.
4. **Start Capture on Node B:** Open **Capture (`Alt+1`)** on Node B, select `mon0`, and start capturing (leave BPF blank at first to verify RF traffic is arriving).
5. **Inject from Node A:** Open **Inject (`Alt+8`)** on Node A, select `CustomMeshBeacon (9001)`, click **Send Once** (or configure `interval_ms = 500`, `count = 10` and start a job), and watch `Mesh #101 seq=...` appear live in Node B's Capture table and `.trs` tree!

> **Security Reminder:** Custom `.trs` protocols on `mon0` are unencrypted unless you encrypt the payload bytes yourself before passing them to `bedins_build_packet()`. Never transmit sensitive credentials inside unencrypted lab frames.
