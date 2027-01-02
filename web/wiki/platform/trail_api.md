# Trail C API Reference (`bedcode.h` & `bedins.h`)

Trail has **zero external dependencies** (standard C11 library only). Link with `-lbedcode` (`libbedcode.a` / `libbedcode.so`).

## 1. Fast Built-In C Decoder (`bedcode.h`)

| Function | Plain-English Purpose |
| :--- | :--- |
| `bedcode_link_from_name(name)` | Converts `"EN10MB"`, `"IEEE802_11_RADIO"`, `"LINUX_SLL"` to `bedcode_link_t`. |
| `bedcode_decode(data, len, link, &out)` | Decodes raw packet bytes into `bedcode_packet_t` (`src_addr`, `dst_addr`, `protocol`, `summary`, `fields[]`). |

```c
#include "bedcode.h"
bedcode_packet_t pkt;
bedcode_decode(raw_bytes, raw_len, BEDCODE_LINK_ETHERNET, &pkt);
printf("[%s] %s -> %s | %s\n", pkt.protocol, pkt.src_addr, pkt.dst_addr, pkt.summary);
```

## 2. Declarative `.trs` Engine (`bedins.h`)

| Function | Plain-English Purpose |
| :--- | :--- |
| `bedins_create()` | Allocates a new `.trs` rule engine instance. |
| `bedins_destroy(eng)` | Frees the engine and all loaded `.trs` ASTs. |
| `bedins_add_file(eng, path, err, errsz)` | Loads a single `.trs` file into the dispatch index. |
| `bedins_add_dir(eng, dir, err, errsz)` | Recursively loads every `*.trs` file in `dir` (e.g. `trs_lib`). |
| `bedins_parse_packet(eng, data, len, link, &out)` | Parses a packet using `.trs` rules into `bedins_parsed_t`. |
| `bedins_parse_to_json(eng, data, len, link, &json, err, errsz)` | Parses a packet directly into a nested JSON protocol tree (`free(json)` when done). |
| `bedins_list_schemas_json(eng, &json, err, errsz)` | Exports all loaded `.trs` protocol schemas & actions as JSON. |
| `bedins_schema_json(eng, id, &json, err, errsz)` | Exports one protocol's `builder` fields, enums, flags, and hints as JSON. |
| `bedins_build_packet(eng, id, kvs, n_kvs, &bytes, &len, err, errsz)` | Synthesizes raw wire bytes from a `bedcode_id` and `bedins_kv_t` array (`free(bytes)`). |

### Example: Synthesize & Decode a Custom Packet in C

```c
char err[256];
bedins_engine_t *eng = bedins_create();
bedins_add_dir(eng, "trs_lib", err, sizeof(err));

bedins_kv_t kvs[] = {
    { "addr1", "ff:ff:ff:ff:ff:ff" },
    { "addr2", "02:ca:fe:ba:be:01" },
    { "ssid",  "Readwire_Lab" }
};
uint8_t *raw = NULL;
size_t raw_len = 0;
if (bedins_build_packet(eng, 5020, kvs, 3, &raw, &raw_len, err, sizeof(err)) == 0) {
    char *tree_json = NULL;
    bedins_parse_to_json(eng, raw, raw_len, "IEEE802_11_RADIO", &tree_json, err, sizeof(err));
    printf("%s\n", tree_json);
    free(tree_json);
    free(raw);
}
bedins_destroy(eng);
```
