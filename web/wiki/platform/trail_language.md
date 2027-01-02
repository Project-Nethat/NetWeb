# Trail (`.trs`) Language Reference

Every `.trs` file lives in `trs_lib/` (or any custom directory you load with `bedins_add_dir()`) and defines one or more `protocol <Name> { ... }` blocks. A single `.trs` definition powers **three** things simultaneously:

1. **Packet Dissection:** Matching incoming packets and turning raw bytes into a nested, human-readable protocol tree.
2. **UI Explanations & Actions:** Surfacing plain-English `short`/`long` descriptions, bitfield `flags`, `enum` labels, and one-click **Packet Specific Actions** (like `Send Probe Response` or `Send ARP Reply`).
3. **Packet Synthesis (`builder`):** Generating interactive forms in the **Inject** tab (`Alt+8`) and synthesizing valid wire bytes via `bedins_build_packet()`.

> **Tip:** You never need to recompile C code when you edit or add a `.trs` file. Save the file and click **Reload Rules** in the **Rules** tab (`Alt+6`), or `POST /api/bedins/load`.

---

## Anatomy of a `.trs` File

A `.trs` file is plain UTF-8 text using C-style `{ ... }` blocks and `#` or `//` comments. Each `protocol <Name>` block contains metadata directives, an optional `builder { ... }` block, field declarations, and a `summary` template:

```trs
protocol ExampleHeader {
    id 9010
    when ethertype == 0x88b5
    layer "EXAMPLE"
    category "Custom/Lab"
    endian big
    short "Minimal custom Ethernet lab protocol"
    long "Demonstrates dispatch, bitfields, enums, TLVs, and builder synthesis."

    builder {
        field version u8    label "Version" default "1"
        field op      u8    label "Opcode"  default "1" enum { 1 = "Ping", 2 = "Pong" }
        field payload ascii label "Message" default "hello"
    }

    field version u8   label "Version"
    field op      u8   label "Opcode"  enum { 1 = "Ping", 2 = "Pong" }
    field payload rest label "Message" format ascii

    summary "Example op={op} v{version}: {payload}"
}
```

---

## Top-Level Protocol Directives

| Directive | Example | Purpose |
| :--- | :--- | :--- |
| `id` | `id 9001` | Unique numeric Trail protocol ID (`bedcode_id`). |
| `when` | `when bytes[0, 4] == "4e 48 4d 31"` | Dispatch condition determining when this protocol matches a frame or payload. |
| `layer` | `layer "CUSTOM_MESH"` | Short uppercase layer tag displayed in the protocol tree and summaries. |
| `category` | `category "Custom/Mesh"` | Slash-separated hierarchy path shown in the Inject protocol picker. |
| `endian` | `endian big` / `endian little` | Default byte order for multi-byte integers (`u16`, `u32`, `u64`, `i16`, `i32`). |
| `short` | `short "802.11 Beacon"` | Concise one-line plain-English description shown in tooltips and headers. |
| `long` | `long "Broadcast periodically..."` | Extended explanation displayed in the Rules inspector and Inject info strip. |
| `action` | `action "Reply" target 5021 swap clear "addr2"` | Adds a context-menu shortcut under **Packet Specific Actions**. |
| `summary` | `summary "Mesh #{node_id}: {payload}"` | Template string using `{field_name}` placeholders for the packet table summary. |

---

## Dispatch Conditions (`when`)

The `when` directive tells `bedins` *when* to invoke your protocol dissector. You can match on link-layer type, standard protocol headers, or arbitrary byte/ASCII signatures:

| Condition | Meaning | Example |
| :--- | :--- | :--- |
| `link` | Matches the capture datalink (`EN10MB`, `IEEE802_11_RADIO`, `LINUX_SLL`). | `when link == "IEEE802_11_RADIO"` |
| `ethertype` | Matches the 16-bit Ethernet II EtherType. | `when ethertype == 0x88b5` |
| `ip_proto` | Matches the IPv4 Protocol or IPv6 Next Header number. | `when ip_proto == 17` |
| `port` | Matches either source or destination TCP/UDP port. | `when port == 5353` |
| `wifi_fc` | Matches masked 802.11 Frame Control (`fc & 0x00fc`). | `when wifi_fc == 0x80` |
| `bytes[off, len]` | Matches raw hex bytes at byte offset `off` for `len` bytes. | `when bytes[0, 4] == "4e 48 4d 31"` |
| `ascii[off, len]` | Matches an ASCII string at byte offset `off`. | `when ascii[0, 4] == "NHM1"` |

---

## Field Types & Computed Values

Inside a `protocol` block, `field <name> <type> [options...]` reads bytes sequentially from the current cursor and advances the cursor automatically.

### Primitive & Address Types

| Type | Size | Description |
| :--- | :--- | :--- |
| `u8`, `u16`, `u32`, `u64` | 1, 2, 4, 8 B | Unsigned integers decoded using the protocol's `endian` setting. |
| `i8`, `i16`, `i32` | 1, 2, 4 B | Signed two's-complement integers. |
| `mac` | 6 B | IEEE 802 MAC address formatted as `aa:bb:cc:dd:ee:ff`. |
| `ipv4` | 4 B | IPv4 address formatted as dotted-quad (`192.168.1.1`). |
| `ipv6` | 16 B | IPv6 address formatted in standard colon-hex notation. |

### Buffer & Variable-Length Types

| Type | Size | Description |
| :--- | :--- | :--- |
| `ascii[len]` | `len` B | Fixed-length ASCII string (non-printable bytes escaped safely). |
| `bytes[len]` | `len` B | Fixed-length raw byte slice formatted as hex. |
| `rest` | Remaining bytes | Consumes all remaining bytes from the current cursor to the end of the slice. |

### Computed Fields (`bits` & `expr`)

When a protocol packs multiple values into a single byte or 16-bit word, use `bits()` or `expr()` without advancing the byte cursor:

- `bits(var, shift, width)` — Extracts `width` bits starting at bit `shift` (0 = LSB) from previously read field `var`.
  ```trs
  field fc u16 label "Frame Control" format hex
  field fc_type    bits(fc, 2, 2) label "Type" enum { 0 = "Mgmt", 1 = "Ctrl", 2 = "Data" }
  field fc_subtype bits(fc, 4, 4) label "Subtype"
  ```
- `expr(<expression>)` — Evaluates arithmetic or bitwise expressions over previously read fields (for example, `expr(ihl * 4)` or `expr(a & 0x00fc)`).

---

## Field Annotations: `label`, `format`, `enum`, `flags`, `hint`, `default`

Annotations turn raw numbers into self-documenting trees and rich UI controls:

- **`label "Text"`:** Human-friendly display name in the protocol tree and Inject form.
- **`format <fmt>`:** Controls rendering (`hex`, `dec`, `ascii`, `bin`).
- **`default "val"`:** Pre-populated value inside `builder { ... }` so packets build cleanly on the first click.
- **`hint "Text"`:** Extra guidance shown beneath the input in the Inject workbench.
- **`enum { k = "Label", ... }`:** Maps integer values to names in the tree and renders a dropdown menu in the Inject builder.
  ```trs
  field op u16 label "ARP Opcode" enum {
      1 = "ARP Request",
      2 = "ARP Reply"
  }
  ```
- **`flags { mask = "Label", ... }`:** Decodes bitmasks into individual flag rows in the tree and renders an interactive checkbox grid in the Inject builder.
  ```trs
  field tcp_flags u8 label "TCP Flags" format hex flags {
      0x01 = "FIN (Finish)",
      0x02 = "SYN (Synchronize)",
      0x04 = "RST (Reset)",
      0x08 = "PSH (Push)",
      0x10 = "ACK (Acknowledgment)",
      0x20 = "URG (Urgent)"
  }
  ```

---

## Control Flow, Groups & Cursor Navigation

Real protocols have optional headers, lengths, and repeating lists. Trail provides clean control-flow primitives:

- **`group "Name" { ... }`:** Groups nested fields under a collapsible node in the protocol tree.
- **`if <cond> { ... } else { ... }`:** Conditionally parses fields based on earlier values or remaining byte count (`avail`).
- **`while avail >= N { ... }`:** Loops until fewer than `N` bytes remain in the packet. Ideal for parsing 802.11 Information Elements or DHCP Options.
- **`skip <n>`:** Advances the cursor forward by `n` bytes without emitting a field.
- **`seek <expr>`:** Moves the cursor to an absolute byte offset.
- **`next <var> = <expr>`:** Assigns a computed variable for use in subsequent `if`, `seek`, or `summary` expressions.

---

## Interactive `builder { ... }` & `tlv` Directives

Inside `protocol <Name>`, the `builder { ... }` block defines the **synthesis schema** used by `bedins_build_packet()` and the **Inject** tab (`Alt+8`).

### Standard Builder Fields

Each `field` inside `builder { ... }` specifies its key, wire type, UI `label`, and `default`:

```trs
builder {
    field addr1 mac   label "Destination MAC" default "ff:ff:ff:ff:ff:ff"
    field addr2 mac   label "Source MAC"      default "02:ca:fe:ba:be:01"
    field ssid  ascii label "SSID"            default "Readwire_Lab"
}
```

### TLV Builder Directive (`tlv`)

For protocols that use Tag-Length-Value extensions (such as 802.11 Information Elements, DHCP Options, or LLDP TLVs), use `tlv` inside `builder { ... }`:

```trs
tlv <tag_number> <field_key> <value_type> label "<Label>" default "<Default>"
```

When the user fills in a `tlv` field in the UI (or passes its key in `bedins_kv_t` / JSON `fields`), Trail automatically prepends the 1-byte tag and 1-byte length (or protocol-appropriate TLV framing) and omits the TLV if the user clears the value.

---

## Paired Reply `action` Directives

The `action` directive powers **Packet Specific Actions** in the Capture table's right-click menu:

```trs
action "Send Probe Response" target 5021 swap clear "addr2"
```

When a user right-clicks a captured packet matching this protocol and picks the action:
1. Readwire opens the **Inject** tab pre-selected to `target` protocol ID (`5021` Probe Response).
2. `swap` exchanges source and destination addresses (`addr1` ↔ `addr2` or `src_ip` ↔ `dst_ip`).
3. `clear "addr2"` clears a field you should supply yourself (or leaves it ready for the MAC Helper dropdown).

---

## Working with `.trs` Files in C, Python, JS & curl

### C: Load a Directory and Inspect a Schema

```c
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

int main(void) {
    char err[256];
    bedins_engine_t *eng = bedins_create();
    if (bedins_add_dir(eng, "trs_lib", err, sizeof(err)) != 0) {
        fprintf(stderr, "Failed to load trs_lib: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    char *schema_json = NULL;
    if (bedins_schema_json(eng, 9001, &schema_json, err, sizeof(err)) == 0) {
        printf("Schema 9001:\n%s\n", schema_json);
        free(schema_json);
    }

    bedins_destroy(eng);
    return 0;
}
```

### Python: Inspect Rules and Build from a `.trs` Schema (`nethat_sdk.py`)

```python
import nethat_sdk as rw

print("Rule engine state:", rw.bedins())
schema = rw.inject_schema(9001)
for f in schema.get("schema", {}).get("fields", []):
    print(f["key"], "->", f["label"], "(default:", f.get("default"), ")")
```

### JavaScript: Reload `.trs` Rules via `rules_driver.js`

```js
import { createHttpDriver } from './drivers/http.js';
import { createRulesDriver } from './drivers/rules_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const rules = createRulesDriver(http);

const updated = await rules.loadPath('trs_lib');
console.log('Reloaded files:', updated.file_count, 'Protocols:', updated.index_count);
```

### curl: Reload `.trs` Files and Fetch a Protocol Schema

```bash
# Reload a specific .trs file or directory at runtime
curl -s -X POST http://127.0.0.1:8080/api/bedins/load \
  -H "Content-Type: application/json" \
  -d '{"path": "examples/custom_ota.trs"}' | jq .

# Fetch the builder schema for protocol ID 9001
curl -s "http://127.0.0.1:8080/api/inject/schema?id=9001" | jq .
```

---

## Deep Dive: Expressions, Conditions & TLV Loops

### Supported Operators in `if`, `while`, `expr`, and `when`

Trail's expression evaluator supports standard C-style arithmetic, bitwise, and comparison operators:

| Category | Operators | Example |
| :--- | :--- | :--- |
| **Arithmetic** | `+`, `-`, `*`, `/`, `%` | `next hdr_len = ihl * 4` |
| **Bitwise** | `&`, `|`, `^`, `~`, `<<`, `>>` | `expr((fc & 0x00fc) >> 2)` |
| **Comparison** | `==`, `!=`, `<`, `<=`, `>`, `>=` | `if avail >= 2 { ... }` |
| **Logical** | `&&`, `||`, `!` | `when link == "EN10MB" && ethertype == 0x88b5` |

### Built-In Cursor Variable: `avail`

`avail` always evaluates to the number of unread bytes remaining between the current cursor position and the end of the packet slice. Using `while avail >= 2` is the idiomatic way to parse variable-length Tag-Length-Value (TLV) lists without risking out-of-bounds reads:

```trs
group "Information Elements" {
    while avail >= 2 {
        field ie_tag u8 label "IE Tag"
        field ie_len u8 label "IE Length"
        if avail >= ie_len {
            field ie_val bytes[ie_len] label "IE Data"
        } else {
            field ie_trunc rest label "Truncated IE Data"
        }
    }
}
```

If a malformed or truncated packet arrives where `ie_len` exceeds `avail`, the `else` branch safely consumes the remaining bytes and stops the loop cleanly instead of crashing or reading garbage memory.

---

## Builder Resolution & Validation Rules

When `bedins_build_packet(eng, id, kvs, n_kvs, &bytes, &len, err, errsz)` runs, Trail constructs the wire buffer according to the `builder { ... }` block:

1. **Key Matching:** Each `bedins_kv_t` entry `{ key, value }` is matched by name against the `field` and `tlv` keys in `builder { ... }`.
2. **Default Fallback:** Any `builder` field omitted from `kvs` automatically uses its `default "..."` value.
3. **Type Conversion:**
   - `mac`: Accepts `aa:bb:cc:dd:ee:ff` or `aa-bb-cc-dd-ee-ff`.
   - `ipv4` / `ipv6`: Accepts standard dotted-quad or colon-hex strings.
   - `u8`..`u64` / `i8`..`i32`: Accepts decimal (`100`) or hexadecimal (`0x0064`) strings, encoded in the protocol's `endian` order.
   - `ascii` / `ascii[len]`: Encodes UTF-8/ASCII text (zero-padded or truncated to `len` when fixed-length).
   - `bytes` / `bytes[len]`: Parses space-separated or compact hex strings (e.g., `"de ad be ef"` or `"deadbeef"`).
4. **TLV Emission:** For `tlv <tag> <key> <type>`, if the value is non-empty, Trail emits `[tag (1 B)] [len (1 B)] [encoded value]`. Passing an empty string `""` omits that TLV completely.

---

## Debugging `.trs` Files Checklist

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **Protocol never matches** | `when` condition is too narrow or wrong offset. | Verify byte offset relative to payload start and check `endian`. |
| **`bedins_add_file` fails** | Missing closing `}` or unquoted string in `label`/`short`. | Read the `err` string—Trail reports the exact file and line number. |
| **Fields show garbled numbers** | `endian big` vs `endian little` mismatch. | 802.11 MAC/Radiotap fields are `little`; IP/TCP/UDP/Ethernet are `big`. |
| **Inject form missing a field** | Field was declared in the dissector body but not in `builder { ... }`. | Add a matching `field` or `tlv` entry inside `builder { ... }`. |

---

## Best Practices for Writing Clean `.trs` Dissectors

1. **Always Set `endian` Explicitly:** Never assume the default byte order. Write `endian big` for Internet/Ethernet protocols and `endian little` for 802.11 MAC/Radiotap or x86-native structs.
2. **Use `group "..." { ... }` for Logical Sections:** Breaking a 30-field header into groups like `"MAC Header"`, `"Fixed Parameters"`, and `"Information Elements"` keeps the UI tree readable and makes byte-range highlighting intuitive.
3. **Write Helpful `short`, `long`, and `hint` Text:** Assume a newcomer is reading the tree at 2 AM. Explaining *why* a field exists (e.g., `"1 TU = 1024 microseconds; 100 TU = 102.4 ms"`) turns raw hex into a learning tool.
4. **Provide Safe `default` Values in `builder { ... }`:** Every `builder` field should have a valid default so clicking **Build Hex** or **Send Once** immediately produces a well-formed packet without requiring the user to guess magic numbers.
5. **Guard Variable-Length Slices with `if avail >= ...`:** Never read `bytes[len]` or `ascii[len]` blindly without checking `avail >= len` if the length came from untrusted wire data.

---

## Complete Field-Type & Format Reference Matrix

| Syntax | Reads | Typical `format` | Notes |
| :--- | :--- | :--- | :--- |
| `u8` / `u16` / `u32` / `u64` | 1 / 2 / 4 / 8 B | `dec` or `hex` | Respects `endian big` / `endian little`. |
| `i8` / `i16` / `i32` | 1 / 2 / 4 B | `dec` | Signed two's-complement integer. |
| `mac` | 6 B | `mac` | Rendered as `aa:bb:cc:dd:ee:ff`. |
| `ipv4` | 4 B | `ip` | Rendered as `a.b.c.d`. |
| `ipv6` | 16 B | `ip` | Rendered in standard colon-hex notation. |
| `ascii[N]` | `N` B | `ascii` | Fixed-width ASCII string. |
| `bytes[N]` | `N` B | `hex` | Fixed-width raw byte slice; `N` may be a prior field name. |
| `rest` | `avail` B | `hex` or `ascii` | Consumes all remaining bytes in the current slice. |
| `bits(var, shift, width)` | 0 B (computed) | `dec` or `hex` | Extracts bitfield without moving cursor. |
| `expr(a op b)` | 0 B (computed) | `dec` or `hex` | Computes derived lengths, flags, or offsets. |

---

## Complete Annotated `.trs` Walkthrough: Custom Sensor Protocol with TLVs

To see how `when`, `endian`, `bits()`, `enum`, `flags`, `group`, `while avail`, `builder`, `tlv`, and `action` fit together in a single file, here is a complete, ready-to-load `.trs` protocol:

```trs
protocol LabSensorFrame {
    id 9020
    when bytes[0, 4] == "4c 53 46 31"
    layer "LAB_SENSOR"
    category "Custom/Sensors"
    endian big
    short "Lab environmental telemetry frame with optional TLV extensions"
    long "Carries a 1-byte version/flags header, 16-bit sensor ID, 16-bit reading, and optional TLVs."

    action "Send Ack" target 9021 swap clear "sensor_id"

    builder {
        field magic     ascii[4] label "Magic"     default "LSF1"
        field hdr_byte  u8       label "Hdr Byte"  default "0x11" format hex
        field sensor_id u16      label "Sensor ID" default "42"
        field reading   i16      label "Reading"   default "245"
        tlv 1 location  ascii    label "Location"  default "bench-1"
        tlv 2 interval  u16      label "Interval"  default "1000"
    }

    group "Header" {
        field magic     ascii[4] label "Magic"
        field hdr_byte  u8       label "Header Byte" format hex
        field version   bits(hdr_byte, 4, 4) label "Version"
        field hdr_flags bits(hdr_byte, 0, 4) label "Flags" format hex flags {
            0x01 = "Metric Units",
            0x02 = "Battery Low",
            0x04 = "Alert Active"
        }
        field sensor_id u16 label "Sensor ID"
        field reading   i16 label "Reading"
    }

    group "Optional TLVs" {
        while avail >= 2 {
            field tlv_tag u8 label "TLV Tag" enum { 1 = "Location", 2 = "Interval (ms)" }
            field tlv_len u8 label "TLV Length"
            if avail >= tlv_len {
                field tlv_val bytes[tlv_len] label "TLV Value"
            } else {
                field tlv_trunc rest label "Truncated TLV"
            }
        }
    }

    summary "Sensor #{sensor_id} v{version}: reading={reading}"
}
```

Save this file into `trs_lib/lab_sensor.trs`, click **Reload Rules** (`Alt+6`), and open **Inject** (`Alt+8`) under **Custom → Sensors** to build and transmit it with zero manual hex.
