# Trail C API Reference (`bedcode.h` & `bedins.h`)

Trail is written in portable **C11** with **zero external dependencies** (standard C library only—no `libpcap`, no JSON library, no regex library). Link your application or shared library with `-lbedcode` (`libbedcode.a` or `libbedcode.so`).

---

## 1. Fast Built-In C Decoder (`bedcode.h`)

`bedcode.h` provides zero-allocation decoding of standard link, network, transport, and application protocols into a uniform `bedcode_packet_t` struct.

| Function | Signature / Purpose |
| :--- | :--- |
| `bedcode_link_from_name(name)` | Converts a datalink name string such as `"EN10MB"`, `"IEEE802_11_RADIO"`, or `"LINUX_SLL"` into a `bedcode_link_t` enum value. |
| `bedcode_decode(data, len, link, &out)` | Decodes `len` raw bytes at `data` for the given `bedcode_link_t` and populates `bedcode_packet_t` (`src_addr`, `dst_addr`, `protocol`, `summary`, `fields[]`). |

### Supported `bedcode_link_t` Values

| Datalink Name | `bedcode_link_t` Constant | Typical Source |
| :--- | :--- | :--- |
| `"EN10MB"` | `BEDCODE_LINK_ETHERNET` | Wired Ethernet (`eth0`), virtual `veth`/`dummy`, managed Wi-Fi (`wlp1s0`) |
| `"IEEE802_11_RADIO"` | `BEDCODE_LINK_RADIOTAP` | Monitor-mode Wi-Fi (`mon0`) with Radiotap header |
| `"LINUX_SLL"` | `BEDCODE_LINK_LINUX_SLL` | Linux cooked capture (`any` pseudo-interface) |

### Example: Fast Zero-Allocation Decode in C

```c
#include "bedcode.h"
#include <stdio.h>
#include <stdint.h>

void decode_frame(const uint8_t *raw_bytes, size_t raw_len, const char *dlt_name) {
    bedcode_link_t link = bedcode_link_from_name(dlt_name);
    bedcode_packet_t pkt;

    bedcode_decode(raw_bytes, raw_len, link, &pkt);
    printf("[%s] %s -> %s | %s\n",
           pkt.protocol, pkt.src_addr, pkt.dst_addr, pkt.summary);
}
```

---

## 2. Declarative `.trs` Engine (`bedins.h`)

`bedins.h` loads `.trs` files at runtime, indexes their `when` dispatch rules, dissects packets into structured trees or JSON, exports UI builder schemas, and synthesizes raw wire bytes from key/value pairs.

| Function | Plain-English Purpose | Memory Ownership |
| :--- | :--- | :--- |
| `bedins_create()` | Allocates and initializes a new `.trs` rule engine (`bedins_engine_t *`). | Caller frees with `bedins_destroy()`. |
| `bedins_destroy(eng)` | Frees the engine and all loaded `.trs` ASTs and dispatch tables. | Safe to call on `NULL`. |
| `bedins_add_file(eng, path, err, errsz)` | Parses and indexes a single `.trs` file. Returns `0` on success, non-zero on syntax/IO error (details written to `err`). | Engine owns loaded AST. |
| `bedins_add_dir(eng, dir, err, errsz)` | Recursively loads every `*.trs` file inside `dir` (e.g., `"trs_lib"`). | Engine owns loaded ASTs. |
| `bedins_parse_packet(eng, data, len, link, &out)` | Dissects a packet using loaded `.trs` rules into `bedins_parsed_t`. | Stack/caller struct. |
| `bedins_parse_to_json(eng, data, len, link, &json, err, errsz)` | Dissects a packet directly into a nested JSON protocol tree string. | Caller must `free(json)`. |
| `bedins_list_schemas_json(eng, &json, err, errsz)` | Exports all loaded `.trs` protocol schemas, categories, and `action` definitions as JSON. | Caller must `free(json)`. |
| `bedins_schema_json(eng, id, &json, err, errsz)` | Exports one protocol's `builder` fields, `enum` maps, `flags` masks, `default` values, and `hint` strings as JSON. | Caller must `free(json)`. |
| `bedins_build_packet(eng, id, kvs, n_kvs, &bytes, &len, err, errsz)` | Synthesizes raw wire bytes from a numeric `bedcode_id` and an array of `bedins_kv_t` (`{ key, value }`). | Caller must `free(bytes)`. |

> **Thread Safety Note:** Treat `bedins_engine_t` as immutable after loading all `.trs` files, or protect `bedins_add_file()` / `bedins_add_dir()` reloads with a read-write lock around `bedins_parse_packet()` and `bedins_build_packet()`.

---

## 3. Complete C Example: Synthesize, Export JSON Tree & Decode

The snippet below loads `trs_lib/`, synthesizes an 802.11 Probe Request (`id 5020`), parses those exact synthesized bytes back into a JSON protocol tree, and also runs `bedcode_decode()` for a one-line summary:

```c
#include "bedcode.h"
#include "bedins.h"
#include <stdio.h>
#include <stdlib.h>

int main(void) {
    char err[256];
    bedins_engine_t *eng = bedins_create();
    if (!eng) {
        fprintf(stderr, "Out of memory\n");
        return 1;
    }

    if (bedins_add_dir(eng, "trs_lib", err, sizeof(err)) != 0) {
        fprintf(stderr, "Failed to load trs_lib: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    bedins_kv_t kvs[] = {
        { "addr1", "ff:ff:ff:ff:ff:ff" },
        { "addr2", "02:ca:fe:ba:be:01" },
        { "ssid",  "Readwire_Lab" }
    };

    uint8_t *raw = NULL;
    size_t raw_len = 0;
    if (bedins_build_packet(eng, 5020, kvs, 3, &raw, &raw_len, err, sizeof(err)) != 0) {
        fprintf(stderr, "Build failed: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    /* 1. Fast C summary via bedcode.h */
    bedcode_packet_t pkt;
    bedcode_decode(raw, raw_len, bedcode_link_from_name("IEEE802_11_RADIO"), &pkt);
    printf("Summary: [%s] %s -> %s | %s\n", pkt.protocol, pkt.src_addr, pkt.dst_addr, pkt.summary);

    /* 2. Deep .trs JSON tree via bedins.h */
    char *tree_json = NULL;
    if (bedins_parse_to_json(eng, raw, raw_len, "IEEE802_11_RADIO", &tree_json, err, sizeof(err)) == 0) {
        printf("JSON Tree:\n%s\n", tree_json);
        free(tree_json);
    }

    free(raw);
    bedins_destroy(eng);
    return 0;
}
```

---

## 4. Combining Trail with Bedrock (`drivers/c/nethat_bridge.h`)

If you are building a C application that both captures/transmits and decodes/synthesizes, use the two helper functions in `drivers/c/nethat_bridge.h` instead of wiring `bedcode.h`, `bedins.h`, and `bedrock.h` manually:

| Bridge Function | What It Does |
| :--- | :--- |
| `nethat_bridge_decode(eng, dlt_name, raw_pkt, &out_c, &out_bedins)` | Runs `bedcode_decode()` (if `out_c != NULL`) and `bedins_parse_packet()` (if `out_bedins != NULL` and `eng != NULL`) on a `bedrock_packet_t`. |
| `nethat_bridge_build_and_send(eng, sess, id, kvs, n, &sent_len, err, errsz)` | Calls `bedins_build_packet()`, transmits the buffer via `bedrock_send()`, and frees the temporary buffer automatically. |

---

## 5. Equivalent Python, JS & curl Usage via `readwire-http`

When `readwire-http` is running, the server wraps `bedins.h` behind clean REST endpoints so you can call Trail from Python, JavaScript, or shell scripts without writing C.

### Python (`drivers/python/nethat_sdk.py`)

```python
import nethat_sdk as rw

# List all loaded .trs schemas (wraps bedins_list_schemas_json)
schemas = rw.inject_schemas()
print("Total schemas:", len(schemas.get("schemas", [])))

# Inspect one schema (wraps bedins_schema_json)
probe_req = rw.inject_schema(5020)
print("Probe Request fields:", [f["key"] for f in probe_req["schema"]["fields"]])

# Build raw bytes (wraps bedins_build_packet)
built = rw.inject_build(5020, {
    "addr1": "ff:ff:ff:ff:ff:ff",
    "addr2": "02:ca:fe:ba:be:01",
    "ssid": "Readwire_Lab",
})
print("Built length:", built["len"], "Hex:", built["hex"])
```

### JavaScript (`drivers/inject_driver.js` & `drivers/rules_driver.js`)

```js
import { createHttpDriver } from './drivers/http.js';
import { createRulesDriver } from './drivers/rules_driver.js';
import { createInjectDriver } from './drivers/inject_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const rules = createRulesDriver(http);
const inject = createInjectDriver(http);

const rulesState = await rules.getState();
const schema5020 = await inject.getSchema(5020);
const built = await inject.build(5020, [
  { key: 'addr1', value: 'ff:ff:ff:ff:ff:ff' },
  { key: 'addr2', value: '02:ca:fe:ba:be:01' },
  { key: 'ssid', value: 'Readwire_Lab' },
]);

console.log({ rulesState, schema5020, built });
```

### curl

```bash
# Equivalent to bedins_list_schemas_json()
curl -s http://127.0.0.1:8080/api/inject/schemas | jq .

# Equivalent to bedins_schema_json(eng, 5020, ...)
curl -s "http://127.0.0.1:8080/api/inject/schema?id=5020" | jq .

# Equivalent to bedins_build_packet(eng, 5020, ...)
curl -s -X POST http://127.0.0.1:8080/api/inject/build \
  -H "Content-Type: application/json" \
  -d '{
    "bedcode_id": 5020,
    "fields": [
      {"key": "addr1", "value": "ff:ff:ff:ff:ff:ff"},
      {"key": "addr2", "value": "02:ca:fe:ba:be:01"},
      {"key": "ssid", "value": "Readwire_Lab"}
    ]
  }' | jq .
```

---

## 6. Error Handling Checklist

- Always pass a non-`NULL` `err` buffer (at least 256 bytes) to `bedins_add_file()`, `bedins_add_dir()`, `bedins_parse_to_json()`, and `bedins_build_packet()`.
- Check return codes (`0` = success) before dereferencing `*json` or `*bytes`.
- Always `free()` buffers allocated by `bedins_parse_to_json()`, `bedins_list_schemas_json()`, `bedins_schema_json()`, and `bedins_build_packet()`.

---

## 7. Detailed Struct Reference (`bedcode.h` & `bedins.h`)

### `bedcode_packet_t` (`bedcode.h`)

`bedcode_decode()` populates a fixed-size, allocation-free `bedcode_packet_t` structure:

| Member | Type | Description |
| :--- | :--- | :--- |
| `src_addr` | `char[]` | Normalized source address (MAC or IP string). |
| `dst_addr` | `char[]` | Normalized destination address (MAC or IP string). |
| `protocol` | `char[]` | Uppercase short protocol label (`"TCP"`, `"DNS"`, `"802.11"`, `"EAPOL"`, etc.). |
| `summary` | `char[]` | Concise one-line human-readable summary. |
| `fields` | `bedcode_field_t[]` | Flat array of key/value header fields extracted by the built-in C decoder. |

### `bedins_kv_t` (`bedins.h`)

Used to pass form fields into `bedins_build_packet()`:

```c
typedef struct {
    const char *key;
    const char *value;
} bedins_kv_t;
```

- `key`: Must match a `field` or `tlv` name in the target protocol's `builder { ... }` block.
- `value`: String representation (e.g., `"ff:ff:ff:ff:ff:ff"`, `"100"`, `"0x0001"`, `"Readwire_Lab"`).

---

## 8. Understanding JSON Outputs

### `bedins_parse_to_json()`

Returns a JSON object describing the matched protocol layers, summary string, and nested field nodes. Each field node includes:

- `name` / `label`: Field identifier and human-friendly label.
- `value`: Formatted string value (including `enum` or `flags` annotations).
- `offset` / `len`: Exact byte range in the original packet buffer, enabling click-to-highlight in the Web Workbench's Hex/Bin/ASCII viewer.
- `children`: Nested fields when inside a `group { ... }` or `while` loop.

### `bedins_list_schemas_json()` & `bedins_schema_json()`

Exports protocol metadata for UI/CLI tooling:

- `bedcode_id`: Numeric protocol ID (`id` directive).
- `name`: Protocol name.
- `category`: Hierarchy path (e.g., `"IEEE 802.11/Management"`).
- `endian`: `"big"` or `"little"`.
- `short` / `long`: Plain-English descriptions.
- `fields[]`: Each `builder` field's `key`, `type`, `label`, `default`, `hint`, `enum` options, and `flags` bitmasks.
- `actions[]`: Paired reply actions (`target`, `swap`, `clear`).

---

## 9. Multi-File Loading & Hot-Reload Pattern

In long-running daemons (such as `readwire-http`), you can load a base directory and then overlay user-supplied `.trs` files:

```c
bedins_engine_t *eng = bedins_create();
char err[256];

/* 1. Load standard library */
if (bedins_add_dir(eng, "trs_lib", err, sizeof(err)) != 0) {
    fprintf(stderr, "trs_lib warning: %s\n", err);
}

/* 2. Load custom lab overrides */
if (bedins_add_file(eng, "examples/custom_ota.trs", err, sizeof(err)) != 0) {
    fprintf(stderr, "custom_ota warning: %s\n", err);
}
```

If a user edits a `.trs` file at runtime, create a fresh `bedins_engine_t`, load the updated files into it, verify there are no syntax errors, and atomically swap the active engine pointer before calling `bedins_destroy()` on the old engine. That way a typo in a `.trs` file never breaks live packet dissection.

---

## 10. Batch Dissecting a `.pcap` File with `bedrock.h` + `bedins.h`

The following complete C11 program opens an offline `.pcap` file with Bedrock, loads `trs_lib/` with Trail, and prints every packet's fast `bedcode` summary alongside its matched `.trs` protocol ID:

```c
#include "nethat_bridge.h"
#include <stdio.h>

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "Usage: %s <capture.pcap>\n", argv[0]);
        return 1;
    }

    char err[BEDROCK_ERRBUF_SIZE];
    bedins_engine_t *eng = bedins_create();
    if (!eng || bedins_add_dir(eng, "trs_lib", err, sizeof(err)) != 0) {
        fprintf(stderr, "Trail init failed: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    bedrock_session_t *sess = NULL;
    if (bedrock_open_file(argv[1], &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Bedrock open failed: %s\n", err);
        bedins_destroy(eng);
        return 1;
    }

    const char *dlt = bedrock_session_datalink_name(sess);
    bedrock_packet_t raw;
    uint64_t idx = 0;

    while (bedrock_next_packet(sess, &raw, err, sizeof(err)) == 1) {
        bedcode_packet_t fast;
        bedins_parsed_t deep;
        nethat_bridge_decode(eng, dlt, &raw, &fast, &deep);
        idx++;
        printf("#%llu [%s] %s -> %s | %s (trs_id=%u)\n",
               (unsigned long long)idx, fast.protocol, fast.src_addr, fast.dst_addr,
               fast.summary, deep.matched ? deep.bedcode_id : 0);
    }

    bedrock_close(sess);
    bedins_destroy(eng);
    return 0;
}
```

Compile and link with:

```bash
cc -std=c11 -O2 batch_dissect.c drivers/c/nethat_bridge.c -lbedcode -lbedrock -lpcap -o batch_dissect
```

---

## 11. Common C API Pitfalls & Solutions

| Pitfall | Symptom | Fix |
| :--- | :--- | :--- |
| **Forgetting `free(json)` or `free(bytes)`** | Gradual RSS memory growth in long-running loops. | Always `free()` heap strings/buffers returned by `bedins_*_json()` and `bedins_build_packet()`. |
| **Passing wrong `link` string** | Ethernet frames decoded as Radiotap (garbled fields). | Pass `bedrock_session_datalink_name(sess)` directly instead of hardcoding `"EN10MB"`. |
| **Ignoring `err` buffer** | Silent failure when `.trs` path is wrong. | Print `err` whenever `bedins_add_file()` or `bedins_build_packet()` returns non-zero. |

---

## 12. Quick Reference: All `bedcode.h` & `bedins.h` Functions

| Header | Function | Category | Returns |
| :--- | :--- | :--- | :--- |
| `bedcode.h` | `bedcode_link_from_name(name)` | Link Helper | `bedcode_link_t` |
| `bedcode.h` | `bedcode_decode(data, len, link, &out)` | Fast Decoder | `void` / `int` |
| `bedins.h` | `bedins_create()` | Lifecycle | `bedins_engine_t *` |
| `bedins.h` | `bedins_destroy(eng)` | Lifecycle | `void` |
| `bedins.h` | `bedins_add_file(eng, path, err, errsz)` | Rule Loading | `0` on success |
| `bedins.h` | `bedins_add_dir(eng, dir, err, errsz)` | Rule Loading | `0` on success |
| `bedins.h` | `bedins_parse_packet(eng, data, len, link, &out)` | Dissection | `0` on success |
| `bedins.h` | `bedins_parse_to_json(eng, data, len, link, &json, err, errsz)` | JSON Export | `0` on success (`free(json)`) |
| `bedins.h` | `bedins_list_schemas_json(eng, &json, err, errsz)` | Schema Export | `0` on success (`free(json)`) |
| `bedins.h` | `bedins_schema_json(eng, id, &json, err, errsz)` | Schema Export | `0` on success (`free(json)`) |
| `bedins.h` | `bedins_build_packet(eng, id, kvs, n_kvs, &bytes, &len, err, errsz)` | Synthesis | `0` on success (`free(bytes)`) |

### Minimal CMakeLists.txt Snippet

```cmake
cmake_minimum_required(VERSION 3.16)
project(trail_example C)
set(CMAKE_C_STANDARD 11)

add_executable(trail_example main.c)
target_include_directories(trail_example PRIVATE /path/to/Trail/include)
target_link_libraries(trail_example PRIVATE bedcode)
```

Whether you are writing a 40-line CLI tool or embedding Trail inside a high-throughput daemon, keeping `bedcode.h` on the fast path and `bedins.h` on the inspection/synthesis path gives you maximum speed with zero recompilation for new protocols.
