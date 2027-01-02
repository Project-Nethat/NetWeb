# Trail Runtime Synthesis & Schemas

In most packet tools, **dissecting** a protocol and **synthesizing** one live in completely separate codebases. **Trail** unifies both in `bedins.h`: the exact same `.trs` protocol definition that dissects incoming packets also drives interactive UI form generation (`schema_json.c`) and zero-hex wire-byte synthesis (`encode_value.c` and `build_packet.c`).

This page documents the internal synthesis and schema export subsystems in `trail/src/bedins/`:

- `encode_internal.h` — Shared `bi_bbuf_t` dynamic byte buffer and encoder prototypes.
- `encode_value.c` — Primitive, signed/unsigned integer, address, hex, and ASCII encoders.
- `build_packet.c` — Protocol lookup, `builder { ... }` vs `body` selection, TLV framing, and `_prefix_hex`/`_payload_hex` encapsulation.
- `schema_json.c` — JSON schema export, category derivation, enum/flag metadata, and paired reply `action` descriptors.

For the architectural overview, see [Trail Architecture & Philosophy](trail_overview.md). For dissection internals, see [Trail Decoder Internals](trail_decoder_internals.md).

---

## Architecture of Zero-Hex Packet Synthesis

When a user or script wants to build a packet for protocol `bedcode_id`, Trail executes a three-step pipeline:

1. **Discovery (`bedins_list_schemas_json()`):** Enumerates all loaded `.trs` protocols with `id != 0`, grouping them by `category` and reporting `field_count` and `actions[]`.
2. **Introspection (`bedins_schema_json()`):** Exports the ordered list of editable fields for a specific `bedcode_id`, including each field's `type`, `endian`, `default`, `hint`, `is_tlv`, `tlv_tag`, `fixed_len`, `enums[]`, and `flags[]`.
3. **Synthesis (`bedins_build_packet()`):** Accepts an array of `bedins_kv_t` (`{key, value}`) pairs, resolves missing values from `default_val`, encodes each field into wire-order bytes using `bi_encode_value()`, wraps TLVs, and optionally prepends `_prefix_hex` or appends `_payload_hex`.

> **Key Design Choice:** Derived read-only fields (`BI_FT_BITS` and `BI_FT_EXPR`) are automatically skipped during both schema export (`schema_json.c`) and packet synthesis (`build_packet.c`). Callers only supply real wire-backed fields.

---

## Dynamic Byte Buffer (`bi_bbuf_t`)

Because synthesized packets vary in length (especially when TLVs or `_payload_hex` payloads are included), `encode_internal.h` defines a lightweight growable byte buffer `bi_bbuf_t`:

```c
typedef struct bi_bbuf {
    uint8_t *data;
    size_t   len;
    size_t   cap;
    int      oom;
} bi_bbuf_t;
```

`encode_value.c` manages `bi_bbuf_t` through four helpers:

- **`bi_bb_init(bb)`:** Resets `data = NULL`, `len = 0`, `cap = 0`, `oom = 0`.
- **`bb_reserve(bb, extra)`:** Static helper that checks `bb->oom` first. If `len + extra > cap`, it starts at `128` bytes and doubles capacity until `ncap >= need`. On `realloc()` failure, it sets `bb->oom = 1` (a sticky error flag) and returns `0`.
- **`bi_bb_push(bb, src, n)`:** Appends `n` bytes from `src` if `n > 0` and `bb_reserve()` succeeds.
- **`bi_bb_push_zeros(bb, n)`:** Appends `n` zero bytes (`memset(..., 0, n)`), used for `skip N` statements and fixed-length field zero-padding.

Using a sticky `oom` flag means individual `bi_bb_push()` calls do not need boilerplate return-code checks on every byte; `encode_block()` and `bedins_build_packet()` simply check `out.oom` once before returning the final buffer.

---

## Primitive & Address Encoding (`encode_value.c`)

`encode_value.c` translates human-readable `const char *val` strings into wire-order bytes according to the `bi_stmt_t` field type (`st->ftype`) and protocol endianness (`big_endian`).

### Type & Format Name Helpers

- `bi_ftype_name(t)` maps `bi_field_kind_t` to `"u8"`, `"u16"`, `"u32"`, `"u64"`, `"i8"`, `"i16"`, `"i32"`, `"mac"`, `"ipv4"`, `"ipv6"`, `"bytes"`, `"ascii"`, `"rest"`, `"bits"`, `"expr"`, or `"unknown"`.
- `bi_fmt_name(f)` maps `bi_fmt_t` to `"hex"`, `"dec"`, `"bin"`, `"ascii"`, or `"default"`.

### Hex String Parser (`bi_parse_hex_bytes()`)

`bi_parse_hex_bytes(const char *s, bi_bbuf_t *out)` is shared by `mac`, `bytes`, `rest`, `_prefix_hex`, and `_payload_hex`:

1. If `s == NULL`, returns `0` immediately.
2. Skips an optional leading `"0x"` or `"0X"` prefix.
3. Skips common human delimiters: `' '`, `':'`, `'-'`, `'_'`, `'\t'`, and `'\n'`.
4. Reads two hex nibbles at a time (`hi`, `lo`) and pushes `(uint8_t)((hi << 4) | lo)` into `out`.
5. **Strict Validation:** If an odd number of hex digits or any non-hex character appears, it returns `-1` immediately.

### Field-by-Field Encoding Rules (`bi_encode_value()`)

| Field Kind | Accepted Input Formats | Endianness & Padding Rules | Error Conditions |
| :--- | :--- | :--- | :--- |
| `u8`, `u16`, `u32`, `u64` | Decimal (`"443"`), hex (`"0x01bb"`), octal (`"010"`), empty (`0`), or **case-insensitive enum label** (e.g., `"SYN"`, `"Request"`). | `write_int()` emits 1, 2, 4, or 8 bytes in big-endian (`big_endian != 0`) or little-endian (`big_endian == 0`). | Non-numeric/non-enum string or value exceeding `0xFF`, `0xFFFF`, `0xFFFFFFFF`, or `UINT64_MAX`. |
| `i8`, `i16`, `i32` | Signed decimal/hex/octal via `strtoll(val, &end, 0)`, or empty (`0`). | Two's-complement cast to `uint64_t` and written via `write_int()` in protocol endianness. | Invalid integer or value outside `[INTn_MIN, INTn_MAX]`. |
| `mac` | Any hex string with delimiters (`"02:ca:fe:ba:be:01"`, `"02-ca-fe-ba-be-01"`, `"02cafebabe01"`), or empty (`00:00:00:00:00:00`). | Always 6 bytes in network/wire order. | `bi_parse_hex_bytes()` fails or decoded length `!= 6`. |
| `ipv4` | Dotted-decimal string parsed via `inet_pton(AF_INET, ...)`, or empty (`0.0.0.0`). | Always 4 bytes in network order. | `inet_pton()` returns `!= 1`. |
| `ipv6` | Colon-hex IPv6 string parsed via `inet_pton(AF_INET6, ...)`, or empty (`::`). | Always 16 bytes in network order. | `inet_pton()` returns `!= 1`. |
| `ascii` | UTF-8 / ASCII text string. | If `fixed_len > 0` (`has_len_expr && len_expr.has_literal`), truncates to `fixed_len` or right-pads with `0x00`. Otherwise emits exact `strlen(val)` bytes. | Never fails (empty string emits `fixed_len` zeros or 0 bytes). |
| `bytes` | Hex string parsed by `bi_parse_hex_bytes()`. | If `fixed_len > 0`, truncates to `fixed_len` or right-pads with `0x00`. Otherwise emits exact decoded bytes. | Invalid hex string. |
| `rest` | Raw text if `st->fmt == BI_FMT_ASCII`; otherwise hex bytes via `bi_parse_hex_bytes()`. | Variable length; emits nothing when empty. | Invalid hex payload (when not `BI_FMT_ASCII`). |

#### Enum Label Resolution (`parse_u64_with_enum()`)

When encoding unsigned integers, `parse_u64_with_enum()` first scans `st->enums[]` using `strcasecmp(st->enums[i].label, s)`. This allows callers (and UI dropdowns) to pass either `"TCP"` or `"6"`, or `"Probe Request"` or `"4"`, without knowing the numeric constant. If no enum label matches, it falls back to `strtoull(s, &end, 0)` so `0x`-prefixed hex and decimal strings both work seamlessly.

---

## Packet Synthesis Pipeline (`build_packet.c`)

`bedins_build_packet()` is the public entry point for packet synthesis:

```c
int bedins_build_packet(const bedins_engine_t *engine,
                        uint32_t bedcode_id,
                        const bedins_kv_t *kvs,
                        size_t kv_count,
                        uint8_t **out_bytes,
                        size_t *out_len,
                        char *errbuf,
                        size_t errbuf_size);
```

### Step 1: Protocol Lookup & Active Block Selection

1. Validates `engine != NULL`, `out_bytes != NULL`, `out_len != NULL`, and `bedcode_id != 0`.
2. Calls `bi_find_proto_by_id(engine, bedcode_id, &fidx, &pidx)`, which scans `engine->files[]` and `protos[]` for the first matching `id`. If not found, writes `"bedcode_id %u not found"` to `errbuf` and returns `-1`.
3. Calls `bi_active_build_block(pr)`:
   - If the `.trs` protocol declared an explicit `builder { ... }` block (`pr->has_builder == 1`), Trail uses `pr->build_body`.
   - Otherwise, Trail reuses `pr->body` directly.

Why have a separate `builder { ... }` block? Some protocols have complex dissection-only logic (such as `while avail >= 2` TLV loops, `if`/`else` branches, or `next` chaining) that cannot be linearly serialized. Declaring `builder { ... }` lets a protocol keep arbitrary dissection rules in its main body while exposing a clean, flat, ordered list of fields and TLVs for synthesis.

### Step 2: Optional `_prefix_hex`

Before encoding the protocol's fields, `bedins_build_packet()` checks `kv_find(kvs, kv_count, "_prefix_hex")`. If present and non-empty, it parses those hex bytes into `out` first. This is useful for prepending a fixed Radiotap header or custom framing header before an 802.11 management frame.

### Step 3: Walking Statements (`encode_block()`)

`encode_block()` iterates over every statement in the active block:

- **`BI_STMT_SKIP`:** If `move_expr.has_literal`, appends that many `0x00` bytes via `bi_bb_push_zeros()`.
- **`BI_STMT_GROUP`:** Recurses into `st->group_body`.
- **`BI_STMT_FIELD`:**
  - Skips `BI_FT_BITS` and `BI_FT_EXPR` (derived fields).
  - Looks up `st->name` in `kvs[]` via `kv_find()`. If missing or empty (`""`) and `st->default_val[0] != '\0'`, substitutes `st->default_val`.
  - **Non-TLV fields:** Calls `bi_encode_value(st, big_endian, val, out, errbuf, errbuf_size)`.
  - **TLV fields (`st->is_tlv == 1`):**
    1. If `val` is empty (`NULL` or `""`), the TLV is normally **omitted** from the wire buffer.
    2. **Special Case — IEEE 802.11 Probe Request (`proto_id == 5020`, `tlv_tag == 0`):** An 802.11 Probe Request requires Information Element Tag `0` (SSID) to be present even for broadcast wildcard scans. When `ssid` is empty, `encode_block()` emits `{ 0x00, 0x00 }` (Tag 0, Length 0).
    3. Otherwise, it encodes `val` into a temporary `bi_bbuf_t tmp`.
    4. Checks `tmp.len > 255` and returns an error (`"TLV '%s' (tag %u) is %zu bytes, exceeding 255-byte limit"`) if exceeded, because 8-bit TLV length fields cannot represent >255 bytes.
    5. If `tmp.len > 0`, emits the 2-byte TLV header `[st->tlv_tag, (uint8_t)tmp.len]` followed by `tmp.data[0..tmp.len-1]`.

### Step 4: Optional `_payload_hex` & Ownership

After `encode_block()` finishes, `bedins_build_packet()` checks `kv_find(kvs, kv_count, "_payload_hex")`. If present and non-empty, it appends the parsed hex bytes to `out`. Finally, it checks `out.oom`, sets `*out_bytes = out.data` and `*out_len = out.len`, and returns `0`. The caller owns `*out_bytes` and must `free()` it.

---

## Schema Export & Paired Actions (`schema_json.c`)

`schema_json.c` powers both the **Inject** UI form builder and API clients (`GET /api/inject/schemas`, `GET /api/inject/schema/:id`).

### Category Derivation (`derive_category()`)

Each schema belongs to a category for UI grouping:

1. If the protocol explicitly declared `category "..."` in `.trs`, that string is used verbatim.
2. Otherwise, `derive_category()` searches the `.trs` file path for `"trs_lib/"` and extracts the subdirectory path between `"trs_lib/"` and the last `'/'` (for example, `trs_lib/WiFi/beacon.trs` → `"WiFi"`, `trs_lib/IP/TCP/tcp.trs` → `"IP/TCP"`).
3. If neither applies, it falls back to `"Other"`.

### Listing All Schemas (`bedins_list_schemas_json()`)

`bedins_list_schemas_json()` iterates over every loaded `bi_file_t` and `bi_protocol_t`, skipping protocols with `pr->id == 0`. For each numbered protocol, it emits a compact summary object containing `bedcode_id`, `name`, `layer`, `category`, `short_desc`, `long_desc`, `endian`, `has_builder`, `file`, `field_count` (computed by `count_block_fields()`, which recursively counts wire-backed `BI_STMT_FIELD` items inside `BI_STMT_GROUP` blocks while excluding `BI_FT_BITS` and `BI_FT_EXPR`), and `actions[]`:

```json
{
  "schemas": [
    {
      "bedcode_id": 5020,
      "name": "Probe Request",
      "layer": "802.11",
      "category": "WiFi",
      "short_desc": "Scans for nearby Wi-Fi access points",
      "long_desc": "Sent by client stations to discover SSIDs...",
      "endian": "little",
      "has_builder": true,
      "file": "trs_lib/WiFi/probe_req.trs",
      "field_count": 7,
      "actions": [
        {
          "label": "Send Probe Response",
          "target_id": 5021,
          "swap_addrs": true,
          "clear": "",
          "set": "",
          "desc": "Reply to this station with a matching Probe Response"
        }
      ]
    }
  ]
}
```

### Detailed Schema Export (`bedins_schema_json()`)

When a caller requests a specific `bedcode_id`, `bedins_schema_json()` locates `(fidx, pidx)` via `bi_find_proto_by_id()` and emits the full metadata object including `summary` (the protocol's `summary_tmpl`), the complete `fields[]` array, and `actions[]`. Both functions allocate a `bi_jbuf_t` and check `jb.oom` before transferring ownership of `jb.data` to the caller.

### Field Metadata (`emit_schema_fields()`)

`emit_schema_fields()` walks `bi_active_build_block(pr)`, flattening `BI_STMT_GROUP` blocks by passing `st->group_name` down as `cur_section` (unless the field itself overrides `st->section`). For each wire-backed field, it emits:

```json
{
  "name": "ssid",
  "label": "SSID",
  "section": "Tagged Parameters",
  "type": "ascii",
  "fmt": "default",
  "endian": "little",
  "hint": "Network name (empty for wildcard)",
  "default": "Readwire_Lab",
  "is_tlv": true,
  "tlv_tag": 0,
  "fixed_len": 0,
  "enums": [],
  "flags": []
}
```

Any `enums[]` or `flags[]` defined on the field include `key`, `label`, and `desc` (the layman explanation shown in UI tooltips and checkboxes).

### Paired Reply Actions (`emit_proto_actions()`)

Protocols can declare `action` blocks so users can right-click a captured packet (such as a Probe Request, ARP Request, or TCP SYN) and immediately generate a matching reply:

| JSON Key | AST Source (`bi_action_t`) | Purpose |
| :--- | :--- | :--- |
| `label` | `a->label` | Button / context-menu label (e.g., `"Send Probe Response"`). |
| `target_id` | `a->target_id` | Destination `bedcode_id` to synthesize (e.g., `5021` for Probe Resp). |
| `swap_addrs` | `a->swap_addrs` | When `true`, swaps source/destination addresses from the selected packet. |
| `clear` | `a->clear_fields` | Comma-separated field keys to clear before pre-filling. |
| `set` | `a->preset_fields` | Key/value presets to apply (e.g., `"opcode=2"` for ARP Reply). |
| `desc` | `a->desc` | Layman explanation of what the reply action does. |

For example, when a user right-clicks a captured **ARP Request (`1010`)** in the Readwire Workbench and selects **Send ARP Reply**, the UI reads the `actions[]` entry (`target_id: 1010`, `swap_addrs: true`, `set: "opcode=2"`). It opens the **Inject** form for `1010`, copies `sender_mac`/`sender_ip` into `target_mac`/`target_ip` (and vice versa), sets `opcode` to `2` (`Reply`), and calls `bedins_build_packet()` to synthesize a valid ARP Reply without the user typing a single address or hex byte.

Similarly, on an **802.11 Probe Request (`5020`)**, the **Send Probe Response** action (`target_id: 5021`, `swap_addrs: true`) swaps `addr1` and `addr2` so the synthesized Probe Response is addressed directly back to the scanning station. On a **TCP (`3000`)** segment, a **Send TCP RST** action swaps `src_port`/`dst_port` (and outer IP addresses), clears unrelated option fields via `clear`, and presets `flags` to `0x04` (`RST`).

---

## Using Synthesis via `readwire-http` & `nethat_sdk.py`

In `readwire-http`, `schema_json.c` and `build_packet.c` are exposed directly over HTTP:

- `GET /api/inject/schemas` → calls `bedins_list_schemas_json()`
- `GET /api/inject/schema/:id` → calls `bedins_schema_json()`
- `POST /api/inject/build` → converts JSON `fields` into `bedins_kv_t[]` and calls `bedins_build_packet()`, returning `{"len": ..., "hex": "..."}`.

From Python (`nethat_sdk.py`), you can chain discovery, synthesis, and validation in a few lines:

```python
import nethat_sdk as rw

# 1. Inspect available fields for ARP (1010)
schema = rw.inject_schema(1010)["schema"]
print([f["name"] for f in schema["fields"]])

# 2. Synthesize an ARP Reply using enum label "Reply" (2)
pkt = rw.inject_build(1010, {
    "opcode": "Reply",
    "sender_mac": "02:11:22:33:44:55",
    "sender_ip": "192.168.1.1",
    "target_mac": "02:aa:bb:cc:dd:ee",
    "target_ip": "192.168.1.10",
})
print("ARP Reply bytes:", pkt["len"], pkt["hex"])
```

---

## Concrete Walkthrough 1: Synthesizing an 802.11 Probe Request (`5020`)

Suppose we call `bedins_build_packet()` for `bedcode_id = 5020` (IEEE 802.11 Probe Request, `endian little`) with:

- `addr1` = `"ff:ff:ff:ff:ff:ff"` (Broadcast DA)
- `addr2` = `"02:aa:bb:cc:dd:ee"` (SA)
- `addr3` = `"ff:ff:ff:ff:ff:ff"` (Broadcast BSSID)
- `ssid` = `"LabNet"` (`tlv_tag = 0`, `type = ascii`)

Tracing `encode_block()` byte-by-byte:

1. **Frame Control (`u16`, default `0x0040`, little-endian):** `write_int(0x0040, 2, 0)` → `40 00`
2. **Duration (`u16`, default `0`, little-endian):** `00 00`
3. **Address 1 (`mac`):** `ff ff ff ff ff ff`
4. **Address 2 (`mac`):** `02 aa bb cc dd ee`
5. **Address 3 (`mac`):** `ff ff ff ff ff ff`
6. **Sequence Control (`u16`, default `0`):** `00 00`
7. **SSID TLV (`is_tlv = 1`, `tlv_tag = 0`, `ascii`):**
   - `tmp` encodes `"LabNet"` → `4c 61 62 4e 65 74` (6 bytes, `<= 255`).
   - Header `[0x00, 0x06]` + value → `00 06 4c 61 62 4e 65 74`.
   - *(If `ssid` had been `""`, the special `proto_id == 5020 && tlv_tag == 0` rule would emit `00 00` instead.)*

Resulting 32-byte frame:

```hex
40 00 00 00 ff ff ff ff ff ff 02 aa bb cc dd ee
ff ff ff ff ff ff 00 00 00 06 4c 61 62 4e 65 74
```

---

## Concrete Walkthrough 2: Multi-Layer Encapsulation with `_payload_hex`

To build an **Ethernet II (`1000`) → Custom (`9050`)** packet in C without hardcoding Ethernet headers in hex, synthesize the inner layer first and pass it as `_payload_hex` to the outer layer:

```c
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

int build_wrapped_frame(const bedins_engine_t *eng, uint8_t **frame_out, size_t *frame_len) {
    char err[256];

    /* 1. Synthesize inner protocol (e.g. id 9050) */
    bedins_kv_t inner_kvs[] = {
        { "magic", "PING" },
        { "seq",   "1"    }
    };
    uint8_t *inner = NULL;
    size_t inner_len = 0;
    if (bedins_build_packet(eng, 9050, inner_kvs, 2, &inner, &inner_len, err, sizeof(err)) != 0) {
        fprintf(stderr, "inner build failed: %s\n", err);
        return -1;
    }

    /* 2. Convert inner bytes to hex string for _payload_hex */
    char *hex = malloc(inner_len * 2 + 1);
    for (size_t i = 0; i < inner_len; i++) {
        sprintf(hex + i * 2, "%02x", inner[i]);
    }
    free(inner);

    /* 3. Wrap inside Ethernet II (id 1000) */
    bedins_kv_t eth_kvs[] = {
        { "dst_mac",      "ff:ff:ff:ff:ff:ff" },
        { "src_mac",      "02:11:22:33:44:55" },
        { "ethertype",    "0x88b5"            },
        { "_payload_hex", hex                 }
    };
    int rc = bedins_build_packet(eng, 1000, eth_kvs, 4, frame_out, frame_len, err, sizeof(err));
    free(hex);
    return rc;
}
```

---

## Error Handling & Edge Cases

| Scenario | Behavior in `encode_value.c` / `build_packet.c` |
| :--- | :--- |
| **Unknown `bedcode_id`** | Returns `-1`; `errbuf` receives `"bedcode_id <id> not found"`. |
| **Integer overflow (e.g., `u8` = `256`)** | Returns `-1`; `errbuf` reports `"value 256 out of range for u8 '<name>' (max 255)"`. |
| **Signed integer out of range (e.g., `i8` = `-129`)** | Returns `-1`; `errbuf` reports `"value -129 out of range for i8 '<name>'"`. |
| **Odd-length hex string (e.g., `"0x123"`)** | `bi_parse_hex_bytes()` returns `-1`; `errbuf` reports `"invalid hex bytes for '<name>'"`. |
| **MAC not equal to 6 bytes** | `parse_mac()` returns `-1`; `errbuf` reports `"invalid MAC for '<name>'"`. |
| **TLV payload > 255 bytes** | `encode_block()` returns `-1`; `errbuf` reports `"TLV '<name>' (tag <t>) is <n> bytes, exceeding 255-byte limit"`. |
| **Empty optional TLV (non-5020/tag-0)** | TLV is cleanly omitted from the output buffer (0 bytes emitted). |
| **Fixed-length `ascii` or `bytes` shorter than `fixed_len`** | Right-padded with `0x00` bytes via `bi_bb_push_zeros()` up to `fixed_len`. |
| **Fixed-length `ascii` or `bytes` longer than `fixed_len`** | Truncated cleanly to `fixed_len` bytes. |
