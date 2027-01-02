# Trail Architecture & Philosophy

**Trail** (`github.com/readwire/Trail`) is Readwire's standalone, **zero-`libpcap`**, pure C11 packet decoder and declarative `.trs` dissector and synthesis engine. Whether you are building a lightweight embedded sniffer, writing a custom wireless protocol lab, or powering the Readwire Workbench, Trail gives you both wire-speed C decoding and runtime-extensible protocol definitions without ever touching a compiler when you add a new protocol.

> **Design Goal:** Separate *how bytes are decoded and built* (Trail) from *how bytes are captured and transmitted* (Bedrock). Because Trail has **zero external dependencies**—not even `libpcap`—it compiles anywhere a C11 compiler exists, including bare-metal Linux, Alpine containers, and unit-test harnesses.

---

## Why Trail Exists

Traditional packet analyzers (such as Wireshark or `tcpdump`) bake protocol dissectors into monolithic C codebases or tightly coupled plugin ABIs. If you invent a 12-byte custom sensor protocol, or want to tweak a field description so a teammate understands what `0x0010` in an 802.11 Capabilities field actually means, you usually face a painful cycle:

1. Edit C dissector source code.
2. Recompile the entire analyzer or plugin `.so`.
3. Write a completely separate script or hex-string generator if you also want to *transmit* that protocol.

Trail eliminates that friction with a **two-layer architecture** that handles both **dissection** (bytes → human-readable tree) and **synthesis** (form fields → valid wire bytes) from the exact same source of truth.

---

## The Two-Layer Architecture

| Layer | Header | Purpose | When It Runs |
| :--- | :--- | :--- | :--- |
| **Layer 1: Fast Built-In C Decoders** | `bedcode.h` | Zero-allocation decoding of core link, network, transport, and application headers into a flat `bedcode_packet_t` summary. | On every packet at wire speed, ideal for tables, stats, and BPF-free filtering. |
| **Layer 2: Declarative `.trs` Engine** | `bedins.h` | Runtime-loaded `.trs` rule files from `trs_lib/` (or any custom directory) that produce deep protocol trees, layman hints, paired reply actions, and synthesized packets. | On demand for packet inspection, JSON export, UI form generation, and `bedins_build_packet()`. |

### Layer 1: Fast Built-In C Decoders (`bedcode.h`)

`bedcode.h` is intentionally lean and allocation-free. You hand it a raw byte buffer, its length, and a link-layer identifier (`bedcode_link_t`), and it populates a stack-allocated `bedcode_packet_t` containing:

- **Source & Destination Addresses (`src_addr`, `dst_addr`):** Normalized MAC or IP strings (`BEDCODE_ADDR_LEN` = 46 bytes, sized for full IPv6 text) ready for display or conversation matching.
- **Transport Ports (`src_port`, `dst_port`, `has_ports`):** Extracted `uint16_t` ports whenever TCP or UDP is reached.
- **Protocol Name (`protocol`):** Uppercase protocol tag up to 15 characters (`BEDCODE_PROTO_LEN` = 16, e.g., `TCP`, `DNS`, `802.11`, `EAPOL`, `ARP`).
- **One-Line Summary (`summary`):** Concise human-readable summary (`BEDCODE_SUMMARY_LEN` = 192) for packet tables.
- **Byte Accounting (`wire_or_cap_len`, `payload_offset`, `payload_len`, `truncated`):** Exact offsets separating headers from upper-layer payload, plus a truncation flag if any header was cut short.
- **Core Fields (`fields[]`):** Up to `BEDCODE_MAX_FIELDS` (80) `bedcode_field_t` entries without a single heap allocation. Each entry records `layer` (16 bytes), `key` (32 bytes), `value` (128 bytes), and raw packet span `[offset, offset + length)`.

Supported built-in decoder subsystems in `trail/src/` include:

- **Link & Framing (`l2/`):** Ethernet II (`EN10MB`), 802.1Q VLAN, Linux Cooked Capture (`LINUX_SLL`), ARP, and Raw IP (`RAW` / `RAWIP`).
- **Wireless (`wifi/` & `eapol/`):** Radiotap (`IEEE802_11_RADIO`), IEEE 802.11 management/control/data frames, Information Elements (IEs) including SSID, security suites, and channel, plus 802.1X EAPOL and EAP.
- **Network (`l3/`):** IPv4 and IPv6 with protocol dispatch.
- **Transport & Control (`l4/`):** TCP, UDP, ICMP, ICMPv6, and IGMP.
- **Application (`l7/`):** DNS, DHCP, NTP, HTTP, SSH, generic text services, and TLS.

### Layer 2: Declarative `.trs` Engine (`bedins.h`)

`bedins.h` parses human-readable `.trs` files at runtime into an indexed abstract syntax tree (`bedins_engine_t`). Each `.trs` file in `trs_lib/` can define one or more `protocol <Name>` blocks with:

- **Dispatch Rules (`when`):** Match on link type (`link == "EN10MB"`, `link == "IEEE802_11_RADIO"`), `ethertype`, `ip_proto`, `port`, `wifi_fc`, raw `bytes[off, len]`, or `ascii[off, len]`.
- **Deep Field Trees:** Nested `group` blocks, bitfield extraction (`bits(var, shift, width)`), computed expressions (`expr(...)`), conditional branches (`if` / `else`), and bounded loops (`while avail >= 2`).
- **Layman Explanations:** Built-in `short`, `long`, `hint`, `enum`, and `flags` annotations so anyone—from a first-year student to a kernel engineer—can understand what every bit means.
- **Interactive `builder { ... }` Forms:** Automatically generates UI forms via `bedins_schema_json()` and powers `bedins_build_packet()` for **zero-hex packet synthesis**.
- **Paired Reply `action` Shortcuts:** Context-menu actions such as `Send Probe Response`, `Send Deauth`, `Send ARP Reply`, or `Send TCP RST` that pre-fill a reply frame with peer addresses swapped.

---

## Protocol ID Numbering Convention

Every `.trs` protocol declares a numeric `id` (also referred to as `bedcode_id` in the HTTP/Python/JS APIs). Keeping IDs organized by layer makes it easy to browse schemas and avoid collisions:

| ID Range | Layer / Domain | Examples |
| :--- | :--- | :--- |
| `1000–1099` | IEEE 802.3 & Layer 2 | `1000` Ethernet II, `1001` 802.1Q VLAN, `1010` ARP, `1020` LLDP, `1030` Wake-on-LAN |
| `2000–2099` | Layer 3 (Internet) | `2000` IPv4, `2010` IPv6, `2020` IGMP |
| `3000–3299` | Layer 4 (Transport & Control) | `3000` TCP, `3010` UDP, `3020` ICMP, `3030` ICMPv6, `3040` GRE, `3050` SCTP |
| `4000–4099` | Authentication & Security | `4000` 802.1X EAPOL / WPA2 4-Way Handshake |
| `5000–5099` | IEEE 802.11 (Wi-Fi) | `5000` Radiotap, `5010` Beacon, `5020` Probe Req, `5021` Probe Resp, `5030` Auth, `5031` Deauth, `5033` Assoc Req, `5040` RTS, `5060` Data |
| `7000–7199` | Layer 7 (Applications) | `7000` DNS, `7010` HTTP, `7020` TLS, `7030` SSH, `7060` DHCP, `7080` mDNS, `7090` SSDP |
| `9000+` | Custom & Over-the-Air Lab | `9001` `CustomMeshBeacon` (`examples/custom_ota.trs`) |

> **Tip:** Always assign custom or experimental protocols IDs in the `9000+` range. If a custom `.trs` file reuses an existing ID such as `5010`, `bi_find_proto_by_id()` will return the first loaded match during schema lookup and packet synthesis.

---

## How Trail Connects to Bedrock & `readwire-http`

Trail never opens a network socket or reads a `.pcap` file directly. Instead:

1. **In pure C applications**, you use `drivers/c/nethat_bridge.{h,c}` (or call `bedcode.h`, `bedins.h`, and `bedrock.h` directly) to pass `bedrock_packet_t` buffers into `nethat_bridge_decode()`, and to pass synthesized `bedins_build_packet()` buffers into `bedrock_send()`.
2. **In `readwire-http`**, the embedded C11 server loads `trs_lib/` into a `bedins_engine_t` at startup, decodes every captured packet, and exposes `.trs` schemas, rule reloading, packet synthesis, and live injection over REST and SSE.

```text
[NIC / .pcap] ---> Bedrock (raw bytes) ---> Trail bedcode.h (fast summary)
                                       \-> Trail bedins.h  (deep .trs tree + JSON)
[UI / SDK / C] --> Trail bedins_build_packet() --> Bedrock bedrock_send() --> [Wire / Air]
```

### Data Flow Across Capture, Inspection, and Synthesis

To see how the pieces fit together in practice, consider the three core lifecycle paths in a Trail-powered application:

1. **Live Capture Hot Path:** Bedrock delivers `(data, len, link_name)` from a live interface or `.pcap` file. The caller maps `link_name` to `bedcode_link_t` via `bedcode_link_from_name()` and invokes `bedcode_decode()`. Within microseconds—and without touching the heap—`bedcode_packet_t` yields `src_addr`, `dst_addr`, `src_port`, `dst_port`, `protocol`, and `summary` for table rendering and live analytics.
2. **Deep Packet Inspection Path:** When a user selects a packet in the UI or requests full dissection over an API, the caller passes the same `(data, len, link_name)` to `bedins_parse_to_json()` (for nested UI trees) or `bedins_parse_packet()` (for stack-allocated C consumption with `bedins_parsed_t`). The `.trs` engine walks its dispatch index, executes matching protocol blocks, tracks exact byte offsets, and records the full matched `bedcode_ids[]` stack (up to `BEDINS_MAX_STACK_IDS` = 12 layers).
3. **Packet Synthesis Path:** When a user opens the **Inject** panel or triggers a paired reply `action`, the UI fetches `bedins_schema_json(engine, bedcode_id, ...)` to render typed inputs, enum dropdowns, bitfield flags, and `hint` tooltips. Submitting the form calls `bedins_build_packet()`, which encodes each `bedins_kv_t` pair according to the protocol's declared endianness and passes the resulting byte buffer to Bedrock for transmission.

---

## Complete Public API Surface

### `bedcode.h` (Layer 1)

| Symbol | Role | Allocation / Threading Notes |
| :--- | :--- | :--- |
| `bedcode_link_from_name(name)` | Converts `"EN10MB"`, `"LINUX_SLL"`, `"RAW"`, `"RAWIP"`, `"IEEE802_11_RADIO"` to `bedcode_link_t`. | Pure string compare; returns `BEDCODE_LINK_UNKNOWN` on `NULL` or unknown name. |
| `bedcode_decode(data, len, link, out)` | Zero-allocation decoder populating `bedcode_packet_t`. | Zeroes `out`, decodes headers, calls `build_summary()`. Returns `0` or `-1`. |
| `bedcode_add_field(pkt, layer, key, fmt, ...)` | Appends a derived/synthetic field (`offset=0, length=0`). | Fails with `-1` if `pkt->field_count >= BEDCODE_MAX_FIELDS` (80). |
| `bedcode_add_field_at(pkt, layer, key, off, len, fmt, ...)` | Appends a field with exact `[offset, offset+length)` span. | Clamps `offset` and `length` to `uint16_t` max (`65535`). |
| `bedcode_find_field(pkt, layer, key)` | Linear search over `pkt->fields[]`. | Pass `layer = NULL` to match `key` across all layers. |

### `bedins.h` (Layer 2)

| Symbol | Role | Ownership / Notes |
| :--- | :--- | :--- |
| `bedins_create()` / `bedins_destroy(eng)` | Allocates/frees an empty `bedins_engine_t`. | `bedins_create()` enables remote `fetch` by default (`fetch_enabled = 1`). |
| `bedins_set_base_dir(eng, dir)` | Sets download target directory for `fetch`/`download` directives. | Strips trailing slashes automatically (except `"/"`). |
| `bedins_set_fetch_enabled(eng, enabled)` | Enables (`1`) or disables (`0`) remote `.trs` fetching. | Useful in air-gapped or strict offline environments. |
| `bedins_fetched_count(eng)` | Returns count of remote `.trs` files downloaded in session. | Read-only diagnostic counter. |
| `bedins_add_file(eng, path, err, sz)` | Parses one `.trs` file, indexes its `when` rules, runs `fetch` directives. | Returns `0` on success, `-1` with message in `errbuf`. |
| `bedins_add_dir(eng, dir, err, sz)` | Recursively loads all `*.trs` files under `dir` (max depth 8). | Returns number of files loaded (`>= 0`) or `-1` on error. |
| `bedins_index_count(eng)` / `bedins_file_count(eng)` | Reports total dispatch index entries vs distinct `.trs` files. | One file with 3 `protocol` blocks yields 3+ index entries. |
| `bedins_index_entry_info(...)` / `bedins_index_entry_id(...)` | Inspects an index entry's condition string, protocol name, file path, and `bedcode_id`. | Bounds-checked; returns `-1` or `0` if `idx` is out of range. |
| `bedins_parse_packet(eng, data, len, link, out)` | Parses packet into stack-friendly `bedins_parsed_t`. | Populates `bedcode_id`, `bedcode_ids[]`, `protocol`, `summary`, and flattened `fields[]`. |
| `bedins_parse_to_json(eng, data, len, link, out_json, err, sz)` | Parses packet into nested hierarchical JSON tree. | Caller must `free(*out_json)`. |
| `bedins_list_schemas_json(eng, out_json, err, sz)` | Lists all loaded protocols with non-zero `bedcode_id`. | Caller must `free(*out_json)`. |
| `bedins_schema_json(eng, id, out_json, err, sz)` | Exports full field metadata, enums, flags, and `actions` for `id`. | Caller must `free(*out_json)`. |
| `bedins_build_packet(eng, id, kvs, n, out_bytes, out_len, err, sz)` | Synthesizes wire bytes from `bedins_kv_t` array. | Supports `_prefix_hex` and `_payload_hex`. Caller must `free(*out_bytes)`. |

---

## Quick-Start Examples (C, Python, JS, curl)

### C: Decode with `bedcode.h` and `bedins.h` via `nethat_bridge.h`

```c
#include "nethat_bridge.h"
#include <stdio.h>

void handle_packet(const bedins_engine_t *eng, const char *dlt, const bedrock_packet_t *raw) {
    bedcode_packet_t summary;
    bedins_parsed_t parsed;

    if (nethat_bridge_decode(eng, dlt, raw, &summary, &parsed) == 0) {
        printf("[%s] %s -> %s | %s (stack depth=%zu, top_id=%u)\n",
               summary.protocol, summary.src_addr, summary.dst_addr, summary.summary,
               parsed.bedcode_id_count, parsed.bedcode_id);
    }
}
```

### Python: Inspect Loaded `.trs` Rules and Synthesize a Beacon (`nethat_sdk.py`)

```python
import nethat_sdk as rw

# 1. Check loaded .trs engine state
rules_state = rw.bedins()
print("Loaded files:", rules_state.get("file_count"), "Indexed protocols:", rules_state.get("index_count"))

# 2. Fetch the 802.11 Beacon (5010) builder schema
beacon_schema = rw.inject_schema(5010)
print("Schema title:", beacon_schema.get("schema", {}).get("name"))

# 3. Synthesize raw bytes without writing a single byte of hex
built = rw.inject_build(5010, {
    "addr1": "ff:ff:ff:ff:ff:ff",
    "addr2": "02:ca:fe:ba:be:01",
    "addr3": "02:ca:fe:ba:be:01",
    "ssid": "Readwire_Lab",
    "channel": "6",
})
print("Synthesized hex:", built.get("hex"))
```

### JavaScript: Load Rules and Build a Packet Using Modular Drivers

```js
import { createHttpDriver } from './drivers/http.js';
import { createRulesDriver } from './drivers/rules_driver.js';
import { createInjectDriver } from './drivers/inject_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const rules = createRulesDriver(http);
const inject = createInjectDriver(http);

const state = await rules.getState();
console.log('Indexed .trs protocols:', state.index_count);

const res = await inject.build(5010, [
  { key: 'addr1', value: 'ff:ff:ff:ff:ff:ff' },
  { key: 'addr2', value: '02:ca:fe:ba:be:01' },
  { key: 'ssid', value: 'Readwire_Lab' },
]);
console.log('Built packet length:', res.len, 'Hex:', res.hex);
```

### curl: Query `.trs` State and Build a Packet from the Shell

```bash
# Inspect loaded .trs files and indexed protocols
curl -s http://127.0.0.1:8080/api/bedins | jq .

# List all available .trs builder schemas
curl -s http://127.0.0.1:8080/api/inject/schemas | jq '.schemas[] | {id: .bedcode_id, name, category}'

# Synthesize an 802.11 Probe Request (5020)
curl -s -X POST http://127.0.0.1:8080/api/inject/build \
  -H "Content-Type: application/json" \
  -d '{
    "bedcode_id": 5020,
    "fields": [
      {"key": "addr1", "value": "ff:ff:ff:ff:ff:ff"},
      {"key": "addr2", "value": "02:aa:bb:cc:dd:ee"},
      {"key": "ssid", "value": "Readwire_Lab"}
    ]
  }' | jq .
```

---

## Deep Dive: How `bedcode.h` and `bedins.h` Work Together

Understanding the division of labor between Trail's two headers helps you write faster, cleaner tools:

1. **Stage 1 (`bedcode_decode`):** Runs in microseconds with zero heap allocations (`malloc`/`free` are never called). It inspects the link layer (`BEDCODE_LINK_ETHERNET`, `BEDCODE_LINK_RADIOTAP`, `BEDCODE_LINK_LINUX_SLL`, or `BEDCODE_LINK_RAW`), peels off outer headers (Radiotap → 802.11 → LLC/SNAP → IPv4/IPv6 → TCP/UDP → L7), and fills `bedcode_packet_t`.
   - `readwire-http` uses Stage 1 to populate the Capture table columns (`Src`, `Dst`, `Protocol`, `Summary`) and update live Analytics (`protocols[]`, `talkers[]`, `ports[]`) even at high packet rates.
2. **Stage 2 (`bedins_parse_packet` / `bedins_parse_to_json`):** Runs the `.trs` AST engine against the same raw packet buffer.
   - `bedins` starts by looking up `link` (e.g., `"EN10MB"`, `"IEEE802_11_RADIO"`) in its pre-built dispatch index (`bi_index_lookup()`), or falling back to magic-byte rules (`bi_index_lookup_bytes()`) when no link rule matches.
   - As each protocol block executes, `next <key> <expr>` statements chain into inner protocols (such as Ethernet → IPv4 → TCP → HTTP), building a nested `bi_rt_node_t` tree where every field carries its exact `[offset, length)` byte span.
   - The UI uses those byte spans to highlight the exact bytes in the Hex/Bin/ASCII dump when you hover over any decoded field.

### Concrete Dual-Stage Example: Ethernet II + IPv4 + TCP SYN

Suppose Bedrock hands Trail a 54-byte Ethernet II frame carrying a TCP SYN from `192.168.1.50:54321` to `93.184.216.34:443`:

- **Stage 1 (`bedcode_decode` with `BEDCODE_LINK_ETHERNET`):**
  - `out.protocol` becomes `"TCP"` (the highest decoded layer).
  - `out.src_addr` = `"192.168.1.50"`, `out.dst_addr` = `"93.184.216.34"`.
  - `out.has_ports` = `1`, `out.src_port` = `54321`, `out.dst_port` = `443`.
  - `out.payload_offset` = `54`, `out.payload_len` = `0`.
  - `build_summary()` notices `out->has_ports != 0` and finds the `"TCP"` / `"Flags"` field (`"SYN"`), producing:
    `"192.168.1.50:54321 -> 93.184.216.34:443 [SYN] len=0"`.
- **Stage 2 (`bedins_parse_to_json` with `"EN10MB"`):**
  - `run_root_parse()` sets runtime variable `link = "EN10MB"` and dispatches to `Ethernet II` (`id 1000`).
  - Ethernet II reads `dst_mac` (6 bytes at offset 0), `src_mac` (6 bytes at offset 6), `ethertype` (2 bytes at offset 12, value `0x0800`), then executes `next ethertype ethertype`.
  - `bi_index_lookup()` matches `ethertype == 0x0800` → `IPv4` (`id 2000`), which decodes 20 bytes and executes `next ip_proto protocol` (`6` → `TCP`, `id 3000`).
  - The resulting JSON contains `bedcode_id: 3000`, `bedcode_ids: [1000, 2000, 3000]`, and three nested `nodes[]` with exact offsets `[0..14]`, `[14..34]`, and `[34..54]`.

### Built-In C Decoder Coverage (`bedcode.h`)

| Protocol / Layer | What `bedcode_decode()` Extracts |
| :--- | :--- |
| **Ethernet II / 802.1Q** | Destination MAC, Source MAC, EtherType, VLAN ID (`802.1Q`) |
| **Radiotap** | Header length, channel frequency, signal dBm (when present), flags |
| **IEEE 802.11** | Frame Control type/subtype, `addr1`/`addr2`/`addr3`, SSID (for Beacons/Probes) |
| **EAPOL (802.1X)** | Key descriptor version, WPA2 4-Way Handshake message number (M1–M4) |
| **IPv4 / IPv6** | Source IP, Destination IP, TTL/Hop Limit, Next Protocol, Fragmentation |
| **TCP / UDP / ICMP** | Source/Destination Ports, TCP Flags (`SYN`, `ACK`, `FIN`, `RST`), ICMP Type/Code |
| **DNS / DHCP / HTTP / TLS** | Query/Response names, DHCP message type, HTTP method/path/status, TLS SNI/version |

---

## Building Standalone C Projects with Trail

Because Trail has zero external dependencies, integrating it into your own C11 project is straightforward:

```bash
# Compile and link a standalone Trail analyzer
cc -std=c11 -O2 -I/path/to/Trail/include my_decoder.c -L/path/to/Trail/build -lbedcode -o my_decoder
```

If you also want to capture live packets or `.pcap` files in the same C binary, add Bedrock (`-lbedrock -lpcap`) and `drivers/c/nethat_bridge.c`:

```bash
cc -std=c11 -O2 \
  -I/path/to/Trail/include -I/path/to/Bedrock/include -I/path/to/readwire-http/drivers/c \
  my_sniffer.c /path/to/readwire-http/drivers/c/nethat_bridge.c \
  -lbedcode -lbedrock -lpcap -o my_sniffer
```

---

## End-to-End Lab: Adding a Protocol Without Recompiling

1. **Create `trs_lib/lab_ping.trs`** with a `protocol LabPing` block (`id 9050`, `when bytes[0, 4] == "50 49 4e 47"`).
2. **Hot-reload in `readwire-http`:**
   - **UI:** Press `Alt+6` (**Rules**) and click **Reload Rules**.
   - **curl:** `curl -s -X POST http://127.0.0.1:8080/api/bedins/load -H "Content-Type: application/json" -d '{"path":"trs_lib/lab_ping.trs"}'`
3. **Verify the schema:**
   - **Python:** `python3 -c "import nethat_sdk as rw; print(rw.inject_schema(9050))"`
   - **JS:** `await inject.getSchema(9050)`
4. **Synthesize and send:** Press `Alt+8` (**Inject**), pick `LabPing`, and click **Send Once**. Every node sharing `lab_ping.trs` immediately dissects the frame with full field descriptions and byte-range highlighting.

---

## Choosing Between `bedcode.h` and `bedins.h`

| Question | Use `bedcode.h` | Use `bedins.h` |
| :--- | :--- | :--- |
| **Do I need zero heap allocations?** | Yes (`bedcode_packet_t` lives on the stack). | No (JSON, AST trees, and `bedins_build_packet` allocate buffers). |
| **Do I want to add a custom protocol without recompiling?** | No (built-in protocols only). | Yes (edit `.trs` files in `trs_lib/` and reload). |
| **Do I need exact byte offsets for UI highlighting?** | Partial (`bedcode_field_t` tracks `uint16_t` spans up to 80 fields). | Yes (full hierarchical `nodes[]` tree with nested groups and bitfields). |
| **Do I need to synthesize packets from form fields?** | No (decoder only). | Yes (`bedins_build_packet()` + `builder { ... }`). |
| **Do I need paired reply shortcuts (`action`)?** | No. | Yes (`action "..." target <id> swap ...`). |

---

## Design FAQ

### Why `.trs` Instead of Lua or Shared-Object Plugins?

1. **Same Definition for Decode + Build:** A Lua dissector only *reads* packets. Writing a `.trs` file with a `builder { ... }` block gives you both a dissector and an interactive packet generator—plus `flags` checkboxes, `enum` dropdowns, `hint` tooltips, and `action` reply shortcuts—from a single 30-line text file.
2. **Safety & Predictability:** `.trs` is declarative and bounded by packet length (`avail`). `while` loops are capped at 64 iterations and automatically break if `ctx->offset` stops advancing, and recursive protocol chaining (`next`) is capped at `BI_MAX_DEPTH` (8). There is no arbitrary pointer arithmetic and no GC pauses.
3. **Zero Runtime Dependencies:** Embedding Lua or Python inside a low-level C11 decoder library would break Trail's ability to compile everywhere with just `-lbedcode`.

### Can I Ship Custom `.trs` Files with My Project?

Yes! Keep the standard `trs_lib/` directory intact and place your custom protocols in a separate folder (for example, `my_protocols/`). Call `bedins_add_dir(eng, "trs_lib", ...)` followed by `bedins_add_dir(eng, "my_protocols", ...)`, or load individual files via `POST /api/bedins/load`.

### What Happens When Two `.trs` Rules Match the Same Packet?

Trail evaluates dispatch rules in index order and lets the most specific match (such as a custom magic-byte rule on `bytes[0, 4]` or a specific `wifi_fc` / `port`) present its protocol tree alongside outer link/network layers, so you see the full encapsulation stack (for example, **Radiotap → 802.11 → CustomMeshBeacon**) in the inspector.

---

## Troubleshooting & Common Questions

- **Why does `bedcode_decode()` show a packet as `802.11`, while `.trs` shows `CustomMeshBeacon`?**
  `bedcode.h` only decodes standard built-in protocols. Your custom `.trs` rules run in `bedins.h` on top of the raw bytes and match on `when bytes[0, 4] == ...` or `when ethertype == ...`.
- **Do I need to restart `readwire-http` after editing a `.trs` file?**
  No. Click **Reload Rules** in the **Rules** tab (`Alt+6`), or `POST /api/bedins/load` with the file or directory path, and the dispatch index updates immediately.
- **Can I use Trail in a standalone C binary without `readwire-http`?**
  Yes. Link your C11 program against `-lbedcode` only. You do not need `libpcap`, `libbedrock`, or Python.

---

## Performance & Memory Characteristics

Trail is engineered to run comfortably on everything from an embedded Raspberry Pi or OpenWrt router to a multi-core workstation:

- **Zero-Allocation Hot Path (`bedcode_decode`):** Because `bedcode_packet_t` is a fixed-size struct allocated on the caller's stack, decoding 100,000 packets per second produces zero `malloc`/`free` pressure and zero memory fragmentation.
- **Indexed Dispatch (`bedins_engine_t`):** Loading `.trs` files happens once at startup (or on explicit `Reload Rules`). During packet inspection, `bedins` checks pre-indexed `when` predicates (`link`, `ethertype`, `wifi_fc`, `ip_proto`, `port`, `bytes[off, len]`, `ascii[off, len]`) rather than re-parsing text files per packet.
- **On-Demand JSON Generation:** `bedins_parse_to_json()` is only invoked when a user clicks a packet in the UI or when a script explicitly requests deep field-tree JSON, keeping live capture overhead minimal.

---

## Further Reading

- [Trail Decoder Internals](trail_decoder_internals.md) — Deep dive into `src/core/` (`dispatch.c`, `fields.c`, `format.c`, `link.c`) and the `.trs` AST, dispatch index, and runtime execution engine (`bedins_ast.h`, `index.c`, `exec.c`, `rt_vars.c`, `rt_tree.c`).
- [Trail Runtime Synthesis & Schemas](trail_runtime_synthesis.md) — How `schema_json.c`, `encode_value.c`, and `build_packet.c` export UI schemas, encode primitive/address/TLV fields, and synthesize encapsulated packets.

---

## Summary Checklist for New Trail Developers

1. Start with `bedcode.h` when you only need `src_addr`, `dst_addr`, `protocol`, and `summary`.
2. Add `bedins.h` when you want runtime-extensible `.trs` dissectors, byte-range highlighting, `builder` synthesis, or JSON trees.
3. Keep custom protocol IDs in `9000+` (`examples/custom_ota.trs`) so they never collide with standard IEEE/IETF IDs (`1000–7199`).
4. Use `drivers/c/nethat_bridge.{h,c}` in C or `nethat_sdk.py` in Python whenever you want Trail and Bedrock wired together out of the box.
