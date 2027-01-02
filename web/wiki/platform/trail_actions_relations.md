# Trail Actions, Protocol Relations & Reply Matching

Capturing a packet is only half the story. In real-world troubleshooting, wireless lab testing, and protocol reverse-engineering, you often see a frame on the wire—an **802.11 Probe Request**, a **Beacon**, an **ARP Who-has**, or an **ICMP Echo Request**—and immediately want to craft the corresponding response, follow-up, or peer frame without manually copying six MAC addresses, flipping source and destination ports, or recalculating Radiotap header lengths.

Trail solves this end-to-end across three cooperating layers:

1. **Declarative `.trs` `action` Directives:** Each `protocol` block in `trs_lib/` can declare one or more `action` rules that describe how to transform a captured packet into a new target protocol schema (`target`, `swap`, `clear`, `set`, `desc`).
2. **Protocol ID Routing & Builder Extraction (`packet_to_builder.js`):** When you inspect or right-click a captured packet, Readwire resolves the deepest protocol ID (`identifyTrailIdFromPacket`), translates decoded tree fields and TLVs into `builder` form inputs (`extractBuilderFromPacket`), and applies address-swapping and field-clearing rules (`extractActionBuilderFromPacket`).
3. **Live Reply Matching (`inject_replies.js`):** When you transmit a packet from the **Inject** workbench, `getExpectedReplyInfo(job)` inspects the outbound protocol ID and addresses/ports to automatically filter and highlight incoming peer replies in real time.

> **Note:** In Trail's `.trs` grammar (`parse_stmt.c`), paired protocol transitions are declared with the `action` keyword inside a `protocol { ... }` block. Together with the frontend routing tables and reply matchers, these form Trail's **actions and protocol relations** system.

---

## 1. The `.trs` `action` Directive

Inside any `protocol <Name> { ... }` block, you can add one or more `action` statements. Each `action` registers a context-menu entry under **Packet Specific Actions** in both the **Capture** table (`capture_view.js`) and the **Inject** live-reply table (`inject_view.js`).

### Exact Syntax

```trs
action "<Label>" target <bedcode_id> [swap] [clear "<f1,f2,...>"] [set "<k1=v1,k2=v2,...>"] [desc "<Description>"]
```

Every `action` statement has two required parts and four optional modifiers:

| Component | Required? | Meaning | Example |
| :--- | :--- | :--- | :--- |
| `"<Label>"` | Yes | Human-readable label shown in the right-click **Packet Specific Actions** submenu. | `"Send Probe Response"` |
| `target <id>` | Yes | Numeric `bedcode_id` of the destination `.trs` protocol schema to open in **Inject**. | `target 5021` |
| `swap` | No | Swaps peer address and port pairs (`addr1` ↔ `addr2`, `dst_mac` ↔ `src_mac`, `dst_ip` ↔ `src_ip`, `dst_port` ↔ `src_port`, `tha` ↔ `sha`, `tpa` ↔ `spa`, `ra` ↔ `ta`). | `swap` |
| `clear "<fields>"` | No | Comma-separated list of builder field keys to blank out so the user fills in their own local value. | `clear "addr2,addr3"` |
| `set "<k=v,...>"` | No | Comma-separated `key=value` overrides applied *after* copying and swapping. | `set "op=2"` |
| `desc "<text>"` | No | Tooltip / explanatory text exported in `actions[]` JSON for the UI. | `desc "Reply to this ARP Request"` |

> **Tip:** Modifiers (`swap`, `clear`, `set`, `desc`) can appear in any order after `target <bedcode_id>`. The parser in `trail/src/bedins/parse_stmt.c` loops over optional modifier keywords until it encounters the next statement.

### How `schema_json.c` Exports `actions[]`

When `bedins_list_schemas_json()` or `bedins_schema_json()` runs, `emit_proto_actions()` in `trail/src/bedins/schema_json.c` serializes every `action` into an `actions` array on the schema JSON object:

```json
{
  "bedcode_id": 5020,
  "name": "WiFiProbeReq",
  "actions": [
    {
      "label": "Send Probe Response",
      "target_id": 5021,
      "swap_addrs": true,
      "clear": "addr2,addr3",
      "set": "",
      "desc": "Reply to this scanning client with a Probe Response (fill your AP MAC/BSSID)"
    },
    {
      "label": "Send Deauth Frame",
      "target_id": 5031,
      "swap_addrs": true,
      "clear": "addr2,addr3,reason_code",
      "set": "",
      "desc": "Send a Deauth targeting this client MAC"
    }
  ]
}
```

Because `actions` live directly inside the `.trs` file, adding a new protocol relationship requires zero C recompilation and zero JavaScript edits—save the `.trs` file, click **Reload Rules** (`Alt+6`), and the new context-menu action appears immediately.

---

## 2. Real-World `.trs` Action Patterns

### Wi-Fi Management & Control Relations

Wi-Fi frames have asymmetric roles: a client sends a **Probe Request (`5020`)** or **Authentication (`5030`)**, and an Access Point replies with a **Probe Response (`5021`)** or **Association Response (`5034`)**. Here is how `trs_lib/WiFi/Beacon/beacon.trs`, `probe.trs`, and `auth_assoc.trs` wire these relationships together:

1. **Beacon (`5010`) → Probe Request (`5020`), Deauth (`5031`), or Clone as Probe Response (`5021`)**
   ```trs
   action "Send Probe Request" target 5020 swap clear "addr2" desc "Ask this AP directly for its network capabilities"
   action "Send Deauth Frame" target 5031 clear "addr1,reason_code" desc "Craft a Deauthentication frame for this BSSID (fill target client MAC)"
   action "Clone as Probe Response" target 5021 clear "addr1" desc "Reuse this AP's SSID, channel, and RSN in a Probe Response"
   ```
   Notice that **"Clone as Probe Response"** intentionally omits `swap` and only clears `addr1` (Destination MAC): you want to keep the AP's `addr2`, `addr3`, `ssid`, `channel`, and `rsn` intact while targeting a specific scanning client.

2. **Probe Request (`5020`) → Probe Response (`5021`)**
   ```trs
   action "Send Probe Response" target 5021 swap clear "addr2,addr3" desc "Reply to this scanning client with a Probe Response (fill your AP MAC/BSSID)"
   ```
   Here `swap` moves the scanning client's `addr2` (Source MAC) into `addr1` (Destination MAC), and `clear "addr2,addr3"` clears the AP's own transmitter MAC and BSSID so you can pick a local radio MAC via the Inject MAC helper.

3. **Probe Response (`5021`) → Probe Request (`5020`) or Clone as Beacon (`5010`)**
   ```trs
   action "Send Probe Request" target 5020 swap clear "addr2" desc "Send a follow-up Probe Request to this AP"
   action "Clone as Beacon" target 5010 set "addr1=ff:ff:ff:ff:ff:ff" desc "Broadcast this AP's Probe Response as a Beacon"
   ```
   In **"Clone as Beacon"**, `set "addr1=ff:ff:ff:ff:ff:ff"` overwrites the unicast client `addr1` from the Probe Response with the 802.11 broadcast address required for Beacons.

### Ethernet & IP Self-Referential Actions (`ARP`)

A protocol can also target **itself** (`target` equal to its own `id`) while changing an opcode or flag. In `trs_lib/Ethernet/ARP/arp.trs` (`id 1010`):

```trs
action "Send ARP Reply" target 1010 swap clear "sha,spa" set "op=2" desc "Reply to this ARP Request (fill your Sender MAC & IP)"
action "Send ARP Request" target 1010 swap clear "sha,spa" set "op=1,dst_mac=ff:ff:ff:ff:ff:ff,tha=00:00:00:00:00:00" desc "Query the sender's IP address"
```

Look closely at what **"Send ARP Reply"** does:
- `swap` exchanges `dst_mac` ↔ `src_mac` and `tha` ↔ `sha` and `tpa` ↔ `spa`. That moves the requester's `sha`/`spa` into `tha`/`tpa`.
- `clear "sha,spa"` blanks out the responder's own MAC and IP so you don't accidentally spoof the requester's own address.
- `set "op=2"` switches the ARP Operation dropdown from `1` (Request) to `2` (Reply).

---

## 3. Protocol ID Routing (`packet_to_builder.js`)

Before Readwire can open a captured packet in the **Inject** builder—or look up its `actions[]`—it must know the **most specific** `bedcode_id` for that packet. A raw Wi-Fi frame might carry `bedcode_id = 5000` (the outer Radiotap wrapper) or an Ethernet frame might carry `bedcode_id = 1000` (outer Ethernet II) when only the outer layer was matched or when C-level `bedcode` ran without a leaf `.trs` match.

`readwire-http/web/src/core/packet_to_builder.js` solves this with three authoritative dispatch tables and `identifyTrailIdFromPacket(pkt)`.

### Authoritative Dispatch Tables

#### Wi-Fi Frame Control (`WIFI_FC_TO_BEDCODE_ID`)

802.11 Frame Control is a 16-bit little-endian field at `raw[rtLen] | (raw[rtLen + 1] << 8)`. Masking with `0x00fc` isolates the 2-bit **Type** and 4-bit **Subtype** (ignoring protocol version and ToDS/FromDS/Retry/Protected bits):

| Masked FC (`fc & 0x00fc`) | `bedcode_id` | 802.11 Frame Type |
| :--- | :--- | :--- |
| `0x0000` | `5033` | Association Request |
| `0x0010` | `5034` | Association Response |
| `0x0040` | `5020` | Probe Request |
| `0x0050` | `5021` | Probe Response |
| `0x0080` | `5010` | Beacon |
| `0x00a0` | `5032` | Disassociation |
| `0x00b0` | `5030` | Authentication |
| `0x00c0` | `5031` | Deauthentication |
| `0x00d0` | `5050` | Action |
| `0x0094` | `5043` | BlockAck |
| `0x00b4` | `5040` | RTS |
| `0x00c4` | `5041` | CTS |
| `0x00d4` | `5042` | ACK |
| `0x0048` | `5060` | Null Data |
| `0x0088` | `5070` | QoS Data |

#### Ethernet II EtherType (`ETHERTYPE_TO_BEDCODE_ID`)

For Ethernet II frames (`raw.length >= 14`), bytes 12–13 hold the big-endian EtherType:

| EtherType | `bedcode_id` | Protocol |
| :--- | :--- | :--- |
| `0x0800` | `2000` | IPv4 (checked deeper for `IP_PROTO_TO_BEDCODE_ID`) |
| `0x0806` | `1010` | ARP |
| `0x0842` | `1060` | Wake-on-LAN |
| `0x8100` | `1040` | 802.1Q VLAN |
| `0x86dd` | `2010` | IPv6 |
| `0x888e` | `4000` | EAPOL |
| `0x88cc` | `1050` | LLDP |

#### IPv4 Protocol (`IP_PROTO_TO_BEDCODE_ID`)

When EtherType is `0x0800` and `raw.length >= 24`, byte 23 (`raw[23]`) holds the IPv4 Protocol number:

| IPv4 Protocol | `bedcode_id` | Protocol |
| :--- | :--- | :--- |
| `1` | `3020` | ICMP |
| `2` | `3030` | IGMP |
| `6` | `3000` | TCP |
| `17` | `3010` | UDP |
| `47` | `2020` | GRE |
| `58` | `3040` | ICMPv6 |
| `132` | `3050` | SCTP |

### How `identifyTrailIdFromPacket(pkt)` Resolves the ID

1. Reads `btId = Number(pkt?.bedins_tree?.bedcode_id || pkt?.bedcode_id || 0)`.
2. If `btId` is non-zero **and** is not a generic wrapper (`5000` Radiotap or `1000` Ethernet), it returns `btId` immediately—trusting `.trs` leaf dissectors (including custom `9000+` protocols!).
3. Otherwise, if `btId === 5000` or `pkt.protocol` includes `'802.11'`, it reads the little-endian Radiotap length `rtLen = raw[2] | (raw[3] << 8)`, extracts `fc = raw[rtLen] | (raw[rtLen + 1] << 8)`, masks `fc & 0x00fc`, and looks up `WIFI_FC_TO_BEDCODE_ID`.
4. Otherwise, if `raw.length >= 14`, it checks Ethernet II `etype = (raw[12] << 8) | raw[13]`, drills into `IP_PROTO_TO_BEDCODE_ID[raw[23]]` for IPv4, or returns `ETHERTYPE_TO_BEDCODE_ID[etype]`.
5. Falls back to `btId || 0` if no specific mapping matches.

---

## 4. From Captured Packet to Builder Form (`extractBuilderFromPacket` & `extractActionBuilderFromPacket`)

Once Readwire knows the target `bedcode_id` and fetches its JSON schema, `packet_to_builder.js` converts the captured packet's `bedins_tree` into pre-filled builder fields.

### Step 1: Flattening the Tree & TLV Tags (`collectTreeFields`)

`collectTreeFields(nodes, outMap, tlvMap)` recursively walks `pkt.bedins_tree.nodes`. As it scans `node.fields`:
- It watches for `ie_tag` and remembers its numeric tag ID (stripping any `" (6)"` enum suffix via `stripEnumSuffix`).
- It skips `ie_len` because `bedins_build_packet()` emits TLV length bytes automatically.
- When it encounters `ie_data`, `ssid`, `ds_channel`, or `country` immediately following an `ie_tag`, it stores the value in `tlvMap.set(lastTag, val)`.
- All other fields are stored in `outMap` (first-seen wins, preserving outer header values when inner layers reuse a key).

### Step 2: Alias Mapping, Cleaning & Radiotap Recalculation (`extractBuilderFromPacket`)

For each field `sf` in `schema.fields`:
1. **Lookup:** Checks `tlvMap` if `sf.is_tlv`, then `decodedMap`, then `KEY_ALIASES` (`present` → `rt_present`, `ethertype` → `etype`, `ds_channel` → `channel`).
2. **Default Fallback:** If missing or empty, falls back to `sf.default`.
3. **Value Normalization:**
   - **Country IE (Tag 7):** IEEE 802.11 requires at least 6 bytes (12 hex chars). If the decoded tree only extracted a 2-letter code like `"IN"`, `extractBuilderFromPacket` omits it so the builder doesn't emit a malformed Country IE.
   - **Flags (`sf.flags?.length`):** `parseFlagsBitmask()` converts comma-separated flag names (e.g., `"ESS, Privacy"`) back into a hex bitmask (e.g., `"0x0011"`).
   - **Enums & Integers:** `stripEnumSuffix()` strips `"Request (1)"` down to `"1"`.
4. **Radiotap Recalculation (`recalcRadiotapFields`):** Captured frames often have 24–56 byte Radiotap headers with `TSFT`, `Rate`, `Antenna Signal`, and `RX Flags`. A builder schema usually emits a compact 8-byte TX Radiotap header (`rt_version`, `rt_pad`, `rt_len`, `rt_present`). `recalcRadiotapFields()` sums the byte widths of all `rt_*` fields in the schema, sets `rt_version = "0"`, `rt_pad = "0"`, `rt_len = String(rtBytes)`, and resets `rt_present = "0x00000000"` so the radio driver never reads garbage offsets.

### Step 3: Applying an Action (`extractActionBuilderFromPacket`)

When the user triggers a `.trs` `action` (`{ target_id, swap_addrs, clear, set }`), `extractActionBuilderFromPacket(pkt, targetSchema, action)` performs four additional transformations:

1. **Cross-Protocol Guard:** If `targetId !== srcId` (for example, Probe Request `5020` → Probe Response `5021`, or Beacon `5010` → Deauth `5031`), it **never** inherits `fc`, `ethertype`, `proto`, `type`, `code`, `op`, `flags`, `rt_version`, `rt_pad`, `rt_len`, `rt_present`, or `seq_ctrl` from the source packet. Instead, it resets those keys to `targetSchema`'s own defaults so you don't accidentally send a Deauth with a Beacon's `0x0080` Frame Control!
2. **Address & Port Swapping (`swap_addrs`):** Swaps seven standard peer pairs:
   - `addr1` ↔ `addr2` (802.11 Receiver/Destination ↔ Transmitter/Source)
   - `dst_mac` ↔ `src_mac` (Ethernet II)
   - `dst_ip` ↔ `src_ip` (IPv4/IPv6)
   - `dst_port` ↔ `src_port` (TCP/UDP)
   - `tha` ↔ `sha` (ARP Hardware Addresses)
   - `tpa` ↔ `spa` (ARP Protocol Addresses)
   - `ra` ↔ `ta` (802.11 Control frames like RTS/CTS)
   - **Broadcast Safety:** If swapping would place `ff:ff:ff:ff:ff:ff` into a transmitter/sender key (`addr2`, `addr3`, `src_mac`, `sha`), it clears that field to `""` instead.
3. **Preset Overrides (`action.set`):** Parses `k=v` pairs and writes them into the field map.
4. **Field Clearing (`action.clear`):** Blanks out any comma-separated keys listed in `clear`.
5. **Final Radiotap Recalculation:** Runs `recalcRadiotapFields(targetSchema, fields)` on the resulting target field list.

---

## 5. Live Reply Matching (`inject_replies.js`)

When you send a packet from the **Inject** tab, the backend creates an Inject job (`job`) containing `bedcode_id` and `fields` (`[{ key, value }, ...]`). The UI passes this `job` to `getExpectedReplyInfo(job)` in `readwire-http/web/src/core/inject_replies.js` to decide:
- Whether this protocol expects peer replies at all (returning `null` if not, such as an ARP Reply or ICMP Echo Reply).
- What title and filter hint to display in the **Live Replies** panel.
- A `match(pkt)` predicate function tested against every incoming captured packet.

### Supported Reply Matchers in `getExpectedReplyInfo(job)`

| Outbound `bedcode_id` | Condition | Expected Reply | Address / Field Matching Logic |
| :--- | :--- | :--- | :--- |
| `5020` (Probe Req) | Always | `Probe Responses` (`5021`) | `p.bedcode_id === 5021` (or summary includes `"Probe Response"`) and `p.dst === addr2` |
| `5040` (RTS) | Always | `CTS Replies` (`5041`) | `p.bedcode_id === 5041` (or summary includes `"CTS"`) and (`p.dst === ta` or `p.src === addr1`) |
| `5030` (Auth) | Always | `Authentication Replies` (`5030` / `5031`) | `p.bedcode_id` is `5030` or `5031`, `p.dst === addr2`, and (`addr1` is broadcast or `p.src === addr1`) |
| `5033` (Assoc Req) | Always | `Association Responses` (`5034` / `5031`) | `p.bedcode_id` is `5034` or `5031` and `p.dst === addr2` |
| `1010` (ARP) | `op !== '2'` | `ARP Replies` (`1010`) | `p.bedcode_id === 1010` and (`p.src === tpa` or `p.dst === sha`) |
| `3020` (ICMP) | `type === '8'` or unset | `ICMP Echo Replies` (`3020`) | `p.bedcode_id === 3020` (or `ICMP`) and `p.src === dst_ip` and `p.dst === src_ip` |
| `3000`, `3010`, `3100`, `3200` | Always | `Peer Replies` | Reverse 4-tuple: `p.src === dst_ip`, `p.dst === src_ip`, `p.src_port === dst_port`, `p.dst_port === src_port` |

> **Note:** `sameMacOrIp(a, b)` trims whitespace and compares case-insensitively (`toLowerCase()`), so `02:CA:FE:BA:BE:01` and `02:ca:fe:ba:be:01` match reliably.

---

## 6. End-to-End Walkthrough: Designing a Two-Way Custom `.trs` Pair

Suppose you are building a custom ping/pong protocol over monitor-mode Wi-Fi or raw Ethernet (`ethertype 0x88b5`) with **Ping (`9100`)** and **Pong (`9101`)**. You can wire them together with `action` directives so right-clicking any captured Ping immediately pre-fills a Pong addressed back to the sender:

```trs
protocol CustomLabPing {
    id 9100
    when bytes[0, 4] == "50 49 4e 47"
    layer "LAB_PING"
    category "Custom/Lab"
    endian big
    short "Custom lab Ping request"

    action "Send Lab Pong" target 9101 swap clear "node_id" set "msg=pong" desc "Reply to this Ping with a Lab Pong"

    builder {
        field dst_mac mac      label "Destination MAC" default "ff:ff:ff:ff:ff:ff"
        field src_mac mac      label "Source MAC"      default "02:00:00:00:00:01"
        field etype   u16      label "EtherType"       default "0x88b5" format hex
        field magic   ascii[4] label "Magic"           default "PING"
        field node_id u16      label "Sender Node ID"  default "1"
        field seq     u32      label "Sequence"        default "1"
        field msg     ascii    label "Message"         default "ping"
    }

    field magic   ascii[4] label "Magic"
    field node_id u16      label "Sender Node ID"
    field seq     u32      label "Sequence"
    field msg     rest     label "Message" format ascii

    summary "LabPing #{node_id} seq={seq}: {msg}"
}

protocol CustomLabPong {
    id 9101
    when bytes[0, 4] == "50 4f 4e 47"
    layer "LAB_PONG"
    category "Custom/Lab"
    endian big
    short "Custom lab Pong reply"

    action "Send Follow-Up Ping" target 9100 swap clear "node_id" set "msg=ping" desc "Send another Ping back to this responder"

    builder {
        field dst_mac mac      label "Destination MAC" default "02:00:00:00:00:01"
        field src_mac mac      label "Source MAC"      default "02:00:00:00:00:02"
        field etype   u16      label "EtherType"       default "0x88b5" format hex
        field magic   ascii[4] label "Magic"           default "PONG"
        field node_id u16      label "Responder ID"    default "2"
        field seq     u32      label "Sequence"        default "1"
        field msg     ascii    label "Message"         default "pong"
    }

    field magic   ascii[4] label "Magic"
    field node_id u16      label "Responder ID"
    field seq     u32      label "Sequence"
    field msg     rest     label "Message" format ascii

    summary "LabPong #{node_id} seq={seq}: {msg}"
}
```

### What Happens When You Right-Click `LabPing`?

1. `identifyTrailIdFromPacket(pkt)` sees `pkt.bedins_tree.bedcode_id === 9100` (not `5000` or `1000`) and returns `9100`.
2. `capture_view.js` reads `schema.actions` for `9100` and renders **"Send Lab Pong"** under **Packet Specific Actions**.
3. Clicking **"Send Lab Pong"** calls `extractActionBuilderFromPacket(pkt, schema9101, action)`:
   - Copies `seq` directly from the captured Ping.
   - Resets `magic` to `"PONG"` (since `9101 !== 9100` and `magic` is in `9101`'s schema defaults; or `set "magic=PONG"` if you want to be explicit).
   - Swaps `dst_mac` ↔ `src_mac`, addressing the Pong directly to the original sender.
   - Clears `node_id` so the responder enters `2`.
   - Sets `msg` to `"pong"`.

---

## 7. Programmatic Use in JavaScript & Debugging Checklist

If you are building custom views or automation scripts in `readwire-http/web/src/`, you can import the routing and extraction helpers directly:

```js
import {
  identifyTrailIdFromPacket,
  extractBuilderFromPacket,
  extractActionBuilderFromPacket,
} from '../core/packet_to_builder.js';
import { getExpectedReplyInfo } from '../core/inject_replies.js';

// 1. Identify deepest protocol ID for a captured packet
const id = identifyTrailIdFromPacket(capturedPkt);

// 2. Fetch schema from /api/inject/schema?id=<id> and pre-fill builder
const prefilled = extractBuilderFromPacket(capturedPkt, schema);

// 3. Apply a specific action from schema.actions[0]
const actionPrefilled = extractActionBuilderFromPacket(
  capturedPkt,
  targetSchema,
  schema.actions[0]
);

// 4. Match incoming replies for an active Inject job
const replySpec = getExpectedReplyInfo(activeJob);
if (replySpec) {
  const replies = recentPackets.filter(replySpec.match);
  console.log(replySpec.title, replies.length);
}
```

### Troubleshooting Actions & Reply Matching

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **Right-click shows "No paired actions for this frame"** | The `.trs` protocol has no `action` lines, or `identifyTrailIdFromPacket` resolved a generic wrapper (`5000`/`1000`). | Add `action "..." target <id>` to the leaf `.trs` protocol and verify `when` matches the frame. |
| **Swapped `addr2` or `src_mac` is blank** | The original packet had `ff:ff:ff:ff:ff:ff` as `addr1`/`dst_mac` (broadcast). | Expected safety behavior! Pick your local radio MAC from the Inject MAC helper. |
| **Injected Wi-Fi frame is dropped by driver** | Stale `rt_len` or `rt_present` from a captured RX Radiotap header. | Ensure `recalcRadiotapFields()` runs (automatic in `extractBuilderFromPacket` and `extractActionBuilderFromPacket`). |
| **Live Replies panel stays empty** | `getExpectedReplyInfo` doesn't cover that custom `9000+` ID, or `addr2`/`src_ip` didn't match. | Filter in **Capture** (`Alt+1`) or add a custom matcher case in `inject_replies.js`. |
