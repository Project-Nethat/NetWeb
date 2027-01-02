# Trail `bedins.h` C API Reference

`bedins.h` is Trail's declarative `.trs` dissector, schema-introspection, and packet-synthesis engine. Whereas `bedcode.h` provides fast, hardcoded C decoders for standard protocols, `bedins.h` loads human-readable `.trs` files at runtime, builds an internal dispatch index from each protocol's `when` conditions, dissects raw packets into either flat C structs or nested JSON trees, exports `builder` schemas, and synthesizes ready-to-transmit wire bytes from key/value inputs.

> **Tip:** Because `.trs` files are loaded dynamically via `bedins_add_file()` or `bedins_add_dir()`, you can add, edit, or reload protocol definitions without recompiling your C application.

---

## 1. Header, Linkage & C++ Compatibility

Include `bedins.h` and link against `-lbedcode` (which bundles both `bedcode` and `bedins`):

```c
#include "bedins.h"
```

All declarations in `bedins.h` are wrapped in `extern "C"` for C++ compatibility.

```bash
cc -std=c11 -O2 -I/path/to/trail/include my_engine.c -L/path/to/trail/build -lbedcode -o my_engine
```

---

## 2. Constants & Data Structures

### Constants

| Macro | Value | Purpose |
| :--- | :--- | :--- |
| `BEDINS_MAX_STACK_IDS` | `12` | Maximum number of matched protocol IDs recorded in `bedins_parsed_t.bedcode_ids[]`. |
| `BEDINS_MAX_FIELDS` | `80` | Maximum number of flattened fields stored in `bedins_parsed_t.fields[]`. |

### Opaque Handle: `bedins_engine_t`

```c
typedef struct bedins_engine bedins_engine_t;
```

Opaque handle owning all loaded `.trs` files, parsed ASTs, and the dispatch index. Create with `bedins_create()` and release with `bedins_destroy()`.

> **Thread Safety:** Treat `bedins_engine_t *` as **immutable after loading**: call `bedins_add_file()` / `bedins_add_dir()` during initialization (or under a write lock), then safely share `const bedins_engine_t *` across reader threads for `bedins_parse_packet()`, `bedins_parse_to_json()`, `bedins_schema_json()`, and `bedins_build_packet()`.

### `bedins_flat_field_t` (`struct bedins_flat_field`)

Flattened field entry populated by `bedins_parse_packet()` for direct C or embedded scripting consumption without parsing JSON.

```c
typedef struct bedins_flat_field {
    char layer[48];
    char key[48];
    char value[160];
    size_t offset;
    size_t length;
} bedins_flat_field_t;
```

| Member | Type | Description |
| :--- | :--- | :--- |
| `layer` | `char[48]` | Layer tag from the `.trs` `layer "..."` directive (e.g., `"BEACON"`, `"ARP"`). |
| `key` | `char[48]` | Field identifier from `field <key> ...` (e.g., `"ssid"`, `"spa"`). |
| `value` | `char[160]` | Formatted value string (including enum labels or flag lists when declared). |
| `offset` | `size_t` | Byte offset from the start of the raw packet buffer. |
| `length` | `size_t` | Byte span length in the raw packet (`0` for computed `bits()`/`expr()` fields). |

### `bedins_parsed_t` (`struct bedins_parsed`)

Stack-friendly parsed packet result returned by `bedins_parse_packet()`.

```c
typedef struct bedins_parsed {
    uint32_t bedcode_id;                        /* Highest matched numeric ID */
    uint32_t bedcode_ids[BEDINS_MAX_STACK_IDS]; /* Full matched stack of IDs */
    size_t bedcode_id_count;
    char protocol[48];
    char summary[256];
    int truncated;
    bedins_flat_field_t fields[BEDINS_MAX_FIELDS];
    size_t field_count;
} bedins_parsed_t;
```

| Member | Type | Description |
| :--- | :--- | :--- |
| `bedcode_id` | `uint32_t` | Highest (innermost) matched numeric `.trs` `id`, or `0` if no rule matched. |
| `bedcode_ids` | `uint32_t[12]` | Full protocol stack of matched IDs from outer to inner (e.g., `[5000, 5010]`). |
| `bedcode_id_count` | `size_t` | Number of valid entries in `bedcode_ids[]` (`0` to `BEDINS_MAX_STACK_IDS`). |
| `protocol` | `char[48]` | Name of the highest matched `.trs` protocol, or `"UNKNOWN"`. |
| `summary` | `char[256]` | Evaluated `summary "..."` template string (falls back to `protocol` if unset). |
| `truncated` | `int` | Non-zero if a `.trs` rule hit end-of-packet before completing a field. |
| `fields` | `bedins_flat_field_t[80]` | Flattened fields from all matched protocol layers. |
| `field_count` | `size_t` | Number of valid entries in `fields[]`. |

### `bedins_kv_t` (`struct bedins_kv`)

Key/value pair passed to `bedins_build_packet()` to synthesize raw packet bytes.

```c
typedef struct bedins_kv {
    const char *key;
    const char *value;
} bedins_kv_t;
```

---

## 3. Engine Lifecycle & Fetch Configuration

### `bedins_create()`

```c
bedins_engine_t *bedins_create(void);
```

Allocates and initializes an empty `.trs` engine (with remote `download`/`fetch` enabled by default). Returns `NULL` on out-of-memory.

### `bedins_destroy()`

```c
void bedins_destroy(bedins_engine_t *engine);
```

Frees all loaded `.trs` files, dispatch index entries, and the engine handle itself. Passing `NULL` is a safe no-op.

### `bedins_set_base_dir()`

```c
int bedins_set_base_dir(bedins_engine_t *engine, const char *dir_path);
```

Sets the base directory where `.trs` `download`/`fetch` directives save downloaded files. By default, this is the directory containing the loaded manifest file (or `trs_lib` when loading a directory). Returns `0` on success or `-1` on invalid arguments.

### `bedins_set_fetch_enabled()`

```c
void bedins_set_fetch_enabled(bedins_engine_t *engine, int enabled);
```

Enables (`1`, default) or disables (`0`) execution of top-level `download`/`fetch` directives during `bedins_add_file()` and `bedins_add_dir()`. Disable fetching in offline or sandboxed environments.

### `bedins_fetched_count()`

```c
size_t bedins_fetched_count(const bedins_engine_t *engine);
```

Returns the total number of remote `.trs` files downloaded during this engine's lifetime.

---

## 4. Loading & Inspecting the Dispatch Index

### `bedins_add_file()`

```c
int bedins_add_file(bedins_engine_t *engine,
                    const char *file_path,
                    char *errbuf,
                    size_t errbuf_size);
```

Parses and indexes a single `.trs` file. If `fetch` is enabled and the file contains top-level `download`/`fetch` directives, downloads those files into the base directory and loads them into the engine as well.

- **Returns:** `0` on success, or `-1` on syntax/IO error (with a human-readable message written to `errbuf`).

### `bedins_add_dir()`

```c
int bedins_add_dir(bedins_engine_t *engine,
                   const char *dir_path,
                   char *errbuf,
                   size_t errbuf_size);
```

Recursively scans `dir_path` for `*.trs` files and loads/indexes each one.

- **Returns:** Number of files loaded (`>= 0`) on success, or `-1` on error (details in `errbuf`).

> **Important:** Notice the return convention difference! `bedins_add_file()` returns `0` on success, whereas `bedins_add_dir()` returns the **count of loaded files** (`>= 0`) on success and `-1` on error. Always check `< 0` (or `!= 0` vs `< 0`) accordingly!

### `bedins_index_count()` & `bedins_file_count()`

```c
size_t bedins_index_count(const bedins_engine_t *engine);
size_t bedins_file_count(const bedins_engine_t *engine);
```

- `bedins_index_count()`: Returns the number of entries in the internal dispatch index. One `.trs` file declaring three `protocol` blocks produces three index entries.
- `bedins_file_count()`: Returns the number of distinct `.trs` files currently registered in `engine`.

### `bedins_index_entry_info()` & `bedins_index_entry_id()`

```c
int bedins_index_entry_info(const bedins_engine_t *engine,
                            size_t idx,
                            char *out_cond, size_t cond_sz,
                            char *out_proto, size_t proto_sz,
                            char *out_file, size_t file_sz);

uint32_t bedins_index_entry_id(const bedins_engine_t *engine, size_t idx);
```

- `bedins_index_entry_info()`: Copies the `when` condition string, protocol name, and source `.trs` file path for index entry `idx` (`0 <= idx < bedins_index_count(engine)`). Any output buffer may be `NULL` if you don't need it. Returns `0` on success or `-1` if `idx` is out of bounds.
- `bedins_index_entry_id()`: Returns the numeric `bedcode_id` for index entry `idx` (or `0` if unset / out of bounds).

---

## 5. Dissecting Packets

Both `bedins_parse_packet()` and `bedins_parse_to_json()` share the same root dispatch logic (`api.c`):
1. If `link_name` is `"IEEE802_11_RADIO"` and the Radiotap Flags field (`present0 & (1u << 1)`) has bit `0x10` (FCS-at-end) set, Trail automatically trims the trailing 4-byte 802.11 FCS from the effective length so payload dissectors don't treat FCS bytes as trailing TLV data.
2. Trail looks up a `.trs` protocol matching `when link == "<link_name>"` first; if none matches, it falls back to `bytes[...]` signature rules.
3. Matched protocols recursively dispatch inner protocols via `next` keys (`ethertype`, `ip_proto`, `port`, `wifi_fc`, etc.).

### `bedins_parse_packet()`

```c
int bedins_parse_packet(const bedins_engine_t *engine,
                        const uint8_t *data,
                        size_t len,
                        const char *link_name,
                        bedins_parsed_t *out);
```

Dissects raw bytes into a stack-allocated `bedins_parsed_t` struct. Always populates `bedcode_id`, `bedcode_ids[]`, `protocol`, `summary`, `truncated`, and `fields[]`.

- **Parameters:**
  - `engine`: Initialized `.trs` engine.
  - `data`, `len`: Raw packet buffer and byte length.
  - `link_name`: Datalink string (e.g., `"EN10MB"`, `"IEEE802_11_RADIO"`, `"LINUX_SLL"`, `"RAW"`).
  - `out`: Caller-allocated `bedins_parsed_t`.
- **Returns:** `0` on success, `-1` if `engine == NULL`, `data == NULL`, or `out == NULL`.

### `bedins_parse_to_json()`

```c
int bedins_parse_to_json(const bedins_engine_t *engine,
                         const uint8_t *data,
                         size_t len,
                         const char *link_name,
                         char **out_json,
                         char *errbuf,
                         size_t errbuf_size);
```

Dissects raw bytes and serializes the full nested protocol tree (`nodes[]`, `groups`, `fields` with `offset`/`length`) into a heap-allocated JSON string.

- **Ownership:** Caller **must** release `*out_json` with `free()`.
- **Returns:** `0` on success, `-1` on invalid arguments or OOM.

---

## 6. Schema Introspection & Packet Synthesis

### `bedins_list_schemas_json()`

```c
int bedins_list_schemas_json(const bedins_engine_t *engine,
                             char **out_json,
                             char *errbuf,
                             size_t errbuf_size);
```

Returns a heap-allocated JSON object `{"schemas":[...]}` listing every loaded `.trs` protocol with a non-zero `id`, including `bedcode_id`, `name`, `layer`, `category`, `short_desc`, `long_desc`, `endian`, `has_builder`, `file`, `field_count`, and `actions[]`. Caller must `free(*out_json)`.

### `bedins_schema_json()`

```c
int bedins_schema_json(const bedins_engine_t *engine,
                       uint32_t bedcode_id,
                       char **out_json,
                       char *errbuf,
                       size_t errbuf_size);
```

Returns a heap-allocated JSON schema for the single protocol matching `bedcode_id`, including its full `fields[]` array (with `name`, `label`, `section`, `type`, `fmt`, `endian`, `hint`, `default`, `is_tlv`, `tlv_tag`, `fixed_len`, `enums[]`, `flags[]`) and `actions[]`. Caller must `free(*out_json)`.

### `bedins_build_packet()`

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

Synthesizes a wire-ready raw packet byte buffer from the `.trs` protocol identified by `bedcode_id` (using its `builder { ... }` block if present, or its body block otherwise) and caller-supplied `kvs[]`.

- **Supported Field Types:** `u8`, `u16`, `u32`, `u64`, `i8`, `i16`, `i32`, `mac`, `ipv4`, `ipv6`, `bytes`, `ascii`, `rest`.
- **TLV Fields:** Automatically emits `[tag (1 B)][len (1 B)][value]` when non-empty (max 255 bytes; omits when empty, except IEEE 802.11 Probe Request `5020` Tag `0` which emits `00 00` for wildcard SSID).
- **Encapsulation Helpers:**
  - Pass `{"_prefix_hex", "<hex>"}` to prepend raw outer header bytes *before* the protocol's own fields.
  - Pass `{"_payload_hex", "<hex>"}` to append raw encapsulated inner bytes *after* the protocol's own fields.
- **Ownership:** Caller **must** release `*out_bytes` with `free()`.
- **Returns:** `0` on success, `-1` on error (details in `errbuf`).

---

## 7. Practical Copy-Pasteable C Examples

### Example 1: Load `trs_lib/`, Inspect Dispatch Index & Dissect a Packet

```c
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

int main(void) {
    char err[256];
    bedins_engine_t *eng = bedins_create();
    if (!eng) {
        fprintf(stderr, "OOM creating bedins engine\n");
        return 1;
    }

    int n_files = bedins_add_dir(eng, "trs_lib", err, sizeof(err));
    if (n_files < 0) {
        fprintf(stderr, "Failed to load trs_lib: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }
    printf("Loaded %d .trs files (%zu dispatch entries)\n",
           n_files, bedins_index_count(eng));

    /* Sample Ethernet II + ARP Request (42 bytes) */
    static const uint8_t arp_req[] = {
        0xff,0xff,0xff,0xff,0xff,0xff, 0x02,0x00,0x00,0x00,0x00,0x01, 0x08,0x06,
        0x00,0x01, 0x08,0x00, 0x06,0x04, 0x00,0x01,
        0x02,0x00,0x00,0x00,0x00,0x01, 10,0,0,5,
        0x00,0x00,0x00,0x00,0x00,0x00, 10,0,0,1
    };

    bedins_parsed_t parsed;
    if (bedins_parse_packet(eng, arp_req, sizeof(arp_req), "EN10MB", &parsed) == 0) {
        printf("Matched ID=%u (%s): %s\n",
               parsed.bedcode_id, parsed.protocol, parsed.summary);
        for (size_t i = 0; i < parsed.field_count; i++) {
            printf("  [%s] %s = %s (off=%zu len=%zu)\n",
                   parsed.fields[i].layer, parsed.fields[i].key,
                   parsed.fields[i].value, parsed.fields[i].offset,
                   parsed.fields[i].length);
        }
    }

    bedins_destroy(eng);
    return 0;
}
```

### Example 2: Export Nested JSON Tree (`bedins_parse_to_json()`)

```c
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

void dump_packet_json(const bedins_engine_t *eng,
                      const uint8_t *data, size_t len,
                      const char *link_name) {
    char *json = NULL;
    char err[256];

    if (bedins_parse_to_json(eng, data, len, link_name, &json, err, sizeof(err)) != 0) {
        fprintf(stderr, "Parse JSON failed: %s\n", err);
        return;
    }

    printf("%s\n", json);
    free(json);
}
```

### Example 3: Enumerate All Index Rules (`bedins_index_entry_info()`)

```c
#include "bedins.h"
#include <stdio.h>

void print_dispatch_table(const bedins_engine_t *eng) {
    size_t count = bedins_index_count(eng);
    printf("Total indexed protocols: %zu (across %zu files)\n",
           count, bedins_file_count(eng));

    for (size_t i = 0; i < count; i++) {
        char cond[128], proto[64], file[256];
        if (bedins_index_entry_info(eng, i, cond, sizeof(cond),
                                    proto, sizeof(proto),
                                    file, sizeof(file)) == 0) {
            uint32_t id = bedins_index_entry_id(eng, i);
            printf("  [%3zu] id=%-5u %-18s when (%s)  [%s]\n",
                   i, id, proto, cond, file);
        }
    }
}
```

### Example 4: Synthesize an ARP Reply with `bedins_build_packet()`

```c
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

int build_arp_reply(const bedins_engine_t *eng) {
    bedins_kv_t kvs[] = {
        { "dst_mac", "02:00:00:00:00:01" },
        { "src_mac", "02:00:00:00:00:02" },
        { "op",      "2" },
        { "sha",     "02:00:00:00:00:02" },
        { "spa",     "10.0.0.1" },
        { "tha",     "02:00:00:00:00:01" },
        { "tpa",     "10.0.0.5" },
    };

    uint8_t *bytes = NULL;
    size_t len = 0;
    char err[256];

    if (bedins_build_packet(eng, 1010, kvs, 7, &bytes, &len, err, sizeof(err)) != 0) {
        fprintf(stderr, "Build failed: %s\n", err);
        return -1;
    }

    printf("Built %zu-byte ARP Reply:", len);
    for (size_t i = 0; i < len; i++) {
        printf(" %02x", bytes[i]);
    }
    printf("\n");

    free(bytes);
    return 0;
}
```

### Example 5: Layering Two Schemas with `_payload_hex`

When you want to wrap an inner protocol synthesized by `bedins_build_packet()` inside an outer protocol, format the inner bytes as hex and pass them via `_payload_hex`:

```c
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

void build_layered_frame(const bedins_engine_t *eng) {
    char err[256];
    uint8_t *inner = NULL;
    size_t inner_len = 0;

    bedins_kv_t inner_kvs[] = {
        { "magic",   "NHM1" },
        { "node_id", "101" },
        { "msg_seq", "1" },
        { "flags",   "0x01" },
        { "payload", "hello" },
    };
    if (bedins_build_packet(eng, 9001, inner_kvs, 5, &inner, &inner_len, err, sizeof(err)) != 0) {
        fprintf(stderr, "Inner build failed: %s\n", err);
        return;
    }

    char *hex = malloc(inner_len * 2 + 1);
    for (size_t i = 0; i < inner_len; i++) {
        sprintf(hex + i * 2, "%02x", inner[i]);
    }
    free(inner);

    /* Wrap inside an Ethernet II frame (1000) or custom header via _payload_hex */
    bedins_kv_t outer_kvs[] = {
        { "dst_mac",      "ff:ff:ff:ff:ff:ff" },
        { "src_mac",      "02:00:00:00:00:01" },
        { "etype",        "0x88b5" },
        { "_payload_hex", hex },
    };
    uint8_t *frame = NULL;
    size_t frame_len = 0;
    if (bedins_build_packet(eng, 1000, outer_kvs, 4, &frame, &frame_len, err, sizeof(err)) == 0) {
        printf("Layered frame ready: %zu bytes\n", frame_len);
        free(frame);
    }
    free(hex);
}
```

### Example 6: Offline Mode (`bedins_set_fetch_enabled(eng, 0)`) & Schema Inspection

```c
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

int main(void) {
    char err[256];
    bedins_engine_t *eng = bedins_create();

    /* Disable remote .trs fetch in air-gapped environments */
    bedins_set_fetch_enabled(eng, 0);
    bedins_set_base_dir(eng, "/opt/readwire/trs_lib");

    if (bedins_add_dir(eng, "/opt/readwire/trs_lib", err, sizeof(err)) < 0) {
        fprintf(stderr, "Load error: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    char *schemas_json = NULL;
    if (bedins_list_schemas_json(eng, &schemas_json, err, sizeof(err)) == 0) {
        printf("Available builder schemas:\n%s\n", schemas_json);
        free(schemas_json);
    }

    bedins_destroy(eng);
    return 0;
}
```

---

## 8. JSON Output Formats (`bedins_parse_to_json()` & `bedins_schema_json()`)

Understanding the exact JSON shapes emitted by `api.c` and `schema_json.c` makes it easy to integrate Trail with web frontends, Python scripts, or `jq` pipelines.

### Output of `bedins_parse_to_json()`

`api.c` emits a root JSON object containing the matched ID stack, highest protocol name, original capture length, truncation flag, summary, and nested `nodes[]` tree:

```json
{
  "bedcode_id": 5010,
  "bedcode_ids": [5000, 5010],
  "protocol": "WiFiBeacon",
  "length": 148,
  "truncated": false,
  "summary": "Beacon: Readwire_Lab (ch 6, BSSID 02:de:ad:be:ef:01)",
  "nodes": [
    {
      "name": "Radiotap",
      "layer": "RADIOTAP",
      "fields": [
        { "key": "rt_version", "label": "Version", "value": "0", "offset": 0, "length": 1 }
      ],
      "children": [ ... ]
    }
  ]
}
```

### Output of `bedins_schema_json()`

`schema_json.c` exports the protocol's metadata, `summary` template, `fields[]` (from `builder { ... }` if present, otherwise the dissector body), and `actions[]`:

```json
{
  "bedcode_id": 1010,
  "name": "ARP",
  "layer": "ARP",
  "category": "Ethernet/ARP",
  "short_desc": "Asks 'Who has this IP address?' to learn a device's hardware MAC address",
  "long_desc": "...",
  "endian": "big",
  "has_builder": true,
  "file": "trs_lib/Ethernet/ARP/arp.trs",
  "summary": "ARP {op}: {spa} -> {tpa}",
  "fields": [
    {
      "name": "op",
      "label": "Operation",
      "section": "2. ARP Body",
      "type": "u16",
      "fmt": "dec",
      "endian": "big",
      "hint": "Choose Request (ask) or Reply (answer)",
      "default": "1",
      "is_tlv": false,
      "tlv_tag": 0,
      "fixed_len": 0,
      "enums": [
        { "key": 1, "label": "Request", "desc": "Who has Target IP? Tell Sender IP" },
        { "key": 2, "label": "Reply", "desc": "Announces Sender IP lives at Sender MAC" }
      ],
      "flags": []
    }
  ],
  "actions": [
    {
      "label": "Send ARP Reply",
      "target_id": 1010,
      "swap_addrs": true,
      "clear": "sha,spa",
      "set": "op=2",
      "desc": "Reply to this ARP Request (fill your Sender MAC & IP)"
    }
  ]
}
```

### Example 7: Building an 802.11 Probe Request (`5020`) with TLVs

This example synthesizes an IEEE 802.11 Probe Request (`id 5020`). Notice that passing an empty `ssid` (`""`) triggers `build_packet.c`'s special wildcard SSID rule (`00 00`), while passing `"Readwire_Lab"` emits `[0x00, 0x0c, "Readwire_Lab"]`:

```c
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

void build_probe_request(const bedins_engine_t *eng, const char *target_ssid) {
    char err[256];
    bedins_kv_t kvs[] = {
        { "addr1", "ff:ff:ff:ff:ff:ff" },
        { "addr2", "02:ca:fe:ba:be:01" },
        { "addr3", "ff:ff:ff:ff:ff:ff" },
        { "ssid",  target_ssid ? target_ssid : "" },
        { "rates", "82848b96" },
    };

    uint8_t *frame = NULL;
    size_t frame_len = 0;
    if (bedins_build_packet(eng, 5020, kvs, 5, &frame, &frame_len, err, sizeof(err)) != 0) {
        fprintf(stderr, "Probe Request build failed: %s\n", err);
        return;
    }

    printf("Built %zu-byte 802.11 Probe Request (SSID='%s')\n",
           frame_len, target_ssid ? target_ssid : "<wildcard>");
    free(frame);
}
```

---

## 9. Memory Management & Error-Handling Checklist

| API Function | Success Return | Error Return | Heap Memory Caller Must `free()` |
| :--- | :--- | :--- | :--- |
| `bedins_create()` | Non-`NULL` handle | `NULL` | Release with `bedins_destroy(engine)` |
| `bedins_add_file()` | `0` | `-1` (`errbuf` filled) | None |
| `bedins_add_dir()` | Loaded file count (`>= 0`) | `-1` (`errbuf` filled) | None |
| `bedins_index_entry_info()` | `0` | `-1` | None |
| `bedins_parse_packet()` | `0` | `-1` | None (stack-allocated `bedins_parsed_t`) |
| `bedins_parse_to_json()` | `0` | `-1` (`errbuf` filled) | `free(*out_json)` |
| `bedins_list_schemas_json()` | `0` | `-1` (`errbuf` filled) | `free(*out_json)` |
| `bedins_schema_json()` | `0` | `-1` (`errbuf` filled) | `free(*out_json)` |
| `bedins_build_packet()` | `0` | `-1` (`errbuf` filled) | `free(*out_bytes)` |
