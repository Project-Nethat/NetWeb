# Trail Decoder Internals

This page documents the internal mechanics of **Trail's** two decoding pipelines:

1. **Layer 1 (`bedcode.h` & `src/core/`):** The zero-allocation, stack-only C11 decoder (`dispatch.c`, `fields.c`, `format.c`, `link.c`, `decode_internal.h`).
2. **Layer 2 (`bedins.h` & `src/bedins/`):** The declarative `.trs` AST, dispatch index, and runtime execution engine (`bedins_ast.h`, `index.c`, `exec.c`, `rt_vars.c`, `rt_tree.c`, `api.c`).

For a high-level architectural introduction, see [Trail Architecture & Philosophy](trail_overview.md). For packet synthesis and JSON schema export, see [Trail Runtime Synthesis & Schemas](trail_runtime_synthesis.md).

---

## Part 1: Layer 1 Core Decoder (`src/core/`)

Layer 1 is designed to run on every captured packet without calling `malloc()`, `calloc()`, or `free()`. Every decoded result lives inside a caller-allocated `bedcode_packet_t` struct defined in `include/bedcode.h`.

### Memory Layout & Compile-Time Bounds

`bedcode_packet_t` uses fixed-size character arrays so callers can allocate it on the stack or inside a ring-buffer slot:

| Constant | Value | Purpose |
| :--- | :--- | :--- |
| `BEDCODE_MAX_FIELDS` | `80` | Maximum `bedcode_field_t` entries per packet. |
| `BEDCODE_LAYER_LEN` | `16` | Maximum layer tag length including NUL (e.g., `"IPv4"`, `"TCP"`). |
| `BEDCODE_KEY_LEN` | `32` | Maximum field key length including NUL (e.g., `"Flags"`, `"TTL"`). |
| `BEDCODE_VALUE_LEN` | `128` | Maximum formatted field value length including NUL. |
| `BEDCODE_ADDR_LEN` | `46` | Maximum address string length (sized for full IPv6 text + NUL). |
| `BEDCODE_PROTO_LEN` | `16` | Maximum top-level `protocol` string length. |
| `BEDCODE_SUMMARY_LEN` | `192` | Maximum one-line `summary` string length. |

Each `bedcode_field_t` stores `layer`, `key`, `value`, plus `uint16_t offset` and `uint16_t length` so UIs can highlight raw packet bytes without re-parsing.

### Link-Layer Mapping (`link.c`)

Because Trail has **zero `libpcap` dependencies**, it never includes `<pcap.h>` or `DLT_*` constants. Instead, `link.c` implements `bedcode_link_from_name(const char *datalink_name)`, which maps libpcap-style datalink names to `bedcode_link_t`:

| Input String (`datalink_name`) | Returned `bedcode_link_t` | Underlying Framing |
| :--- | :--- | :--- |
| `"EN10MB"` | `BEDCODE_LINK_ETHERNET` | Standard 14-byte Ethernet II (with 802.1Q VLAN support). |
| `"LINUX_SLL"` | `BEDCODE_LINK_LINUX_SLL` | Linux "cooked" capture v1 (16-byte pseudo-header). |
| `"RAW"` or `"RAWIP"` | `BEDCODE_LINK_RAW` | Raw IPv4/IPv6 packet with no L2 header. |
| `"IEEE802_11_RADIO"` | `BEDCODE_LINK_RADIOTAP` | Radiotap header followed by IEEE 802.11 MAC frame. |
| `NULL` or anything else | `BEDCODE_LINK_UNKNOWN` | Emits `"Unsupported link type"` field. |

### Top-Level Dispatch & Summary Generation (`dispatch.c`)

`bedcode_decode(const uint8_t *data, size_t len, bedcode_link_t link_type, bedcode_packet_t *out)` is the single entry point for Layer 1:

1. **Guard & Zero-Init:** If `data == NULL || out == NULL`, it returns `-1`. Otherwise it runs `memset(out, 0, sizeof(*out))`, sets `wire_or_cap_len = len`, `payload_len = len`, and initializes `out->protocol` to `"UNKNOWN"`.
2. **Link-Layer Switch:**
   - `BEDCODE_LINK_ETHERNET` → `bedcode_decode_ethernet(data, len, out)`
   - `BEDCODE_LINK_LINUX_SLL` → `bedcode_decode_linux_sll(data, len, out)`
   - `BEDCODE_LINK_RADIOTAP` → `bedcode_decode_radiotap(data, len, out)`
   - `BEDCODE_LINK_RAW` → Inspects the high nibble of byte 0 (`uint8_t version = (uint8_t)(data[0] >> 4)`): `4` dispatches to `bedcode_decode_ipv4()`, `6` dispatches to `bedcode_decode_ipv6()`. If `len == 0`, sets `out->truncated = 1`.
   - `BEDCODE_LINK_UNKNOWN` / `default` → Calls `bedcode_add_field(out, "LINK", "Status", "Unsupported link type")`.
3. **Summary Synthesis (`build_summary()`):** After protocol sub-decoders finish, `build_summary(out)` builds `out->summary` using a strict four-tier precedence:
   - **Tier 1 (Sub-Decoder Override):** If `out->summary[0] != '\0'` (for instance, ARP, ICMP, or 802.11 management decoders already wrote a tailored summary), `build_summary()` returns immediately without overwriting it.
   - **Tier 2 (Transport Ports):** If `out->has_ports != 0`, it searches for a TCP `"Flags"` field via `bedcode_find_field(out, "TCP", "Flags")`. If found, it formats `"<src_addr>:<src_port> -> <dst_addr>:<dst_port> [<Flags>] len=<payload_len>"`. Otherwise (e.g., UDP), it formats `"<src_addr>:<src_port> -> <dst_addr>:<dst_port> len=<payload_len>"`.
   - **Tier 3 (Network/Link Addresses):** If both `src_addr` and `dst_addr` are non-empty, it formats `"<protocol> <src_addr> -> <dst_addr> (<wire_or_cap_len> bytes)"`.
   - **Tier 4 (Fallback):** Formats `"<protocol> (<wire_or_cap_len> bytes)"`, appending `" [truncated]"` if `out->truncated` is non-zero.

### Field Table Management (`fields.c`)

All sub-decoders and external callers record decoded fields through `fields.c`:

- **`bedcode_add_field(pkt, layer, key, fmt, ...)`:** Convenience wrapper that calls `add_field_v(..., offset=0, length=0, ...)`, ideal for synthetic or derived annotations.
- **`bedcode_add_field_at(pkt, layer, key, offset, length, fmt, ...)`:** Records the exact `[offset, offset + length)` byte range in the original packet buffer.
- **`add_field_v()`:**
  - Rejects `NULL` `pkt`, `key`, or `fmt` with `-1`.
  - Enforces the `BEDCODE_MAX_FIELDS` (80) ceiling; if full, returns `-1` cleanly without overflowing.
  - Defaults `layer` to `"CUSTOM"` when `NULL` is passed.
  - Clamps `offset` and `length` to `65535u` (`uint16_t` maximum) so jumbo frames never wrap silently to small offsets.
  - Formats `f->value` safely with `vsnprintf()`.
- **`bedcode_find_field(pkt, layer, key)`:** Performs a linear scan over `pkt->fields[0 .. field_count - 1]`. Passing `layer == NULL` matches `key` across all layers; passing a specific layer name (such as `"TCP"`) restricts the match to that layer.

### Endian-Safe Readers & Formatting (`decode_internal.h` & `format.c`)

To remain strictly portable C11 without unaligned pointer casts or undefined behavior, `decode_internal.h` provides inline byte-assembling readers:

- **Big-Endian (Network Byte Order):** `bedcode_read_u16()`, `bedcode_read_u32()`, `bedcode_read_u64()`.
- **Little-Endian (Radiotap & IEEE 802.11):** `bedcode_read_u16_le()`, `bedcode_read_u32_le()`, `bedcode_read_u64_le()`.

`format.c` supplies the formatting primitives shared across `src/l2/`, `src/wifi/`, `src/eapol/`, `src/l3/`, `src/l4/`, and `src/l7/`:

- `bedcode_copy_str(dst, dst_size, src)` — `snprintf`-based bounded copy (`NULL` becomes `""`).
- `bedcode_set_proto(out, proto)` — Updates `out->protocol`.
- `bedcode_format_mac(mac, buf, len)` — Lowercase colon-separated hex (`%02x:%02x:%02x:%02x:%02x:%02x`).
- `bedcode_format_ipv4(ip, buf, len)` — Dotted-decimal `%u.%u.%u.%u`.
- `bedcode_format_ipv6(ip, buf, len)` — Wraps POSIX `inet_ntop(AF_INET6, ip, buf, (socklen_t)len)` and falls back to `"::"` on error.
- `bedcode_format_hex(bytes, n, buf, buf_size)` — Emits contiguous lowercase hex pairs up to `buf_size`.
- `bedcode_format_ascii_safe(bytes, n, buf, buf_size)` — Preserves printable ASCII (`32 <= c <= 126`) and replaces control/non-ASCII bytes with `'.'`.

---

## Part 2: Layer 2 `.trs` AST & Indexing (`bedins_ast.h`, `index.c`)

While Layer 1 is compiled C, Layer 2 (`bedins.h`) is a runtime-loaded declarative virtual machine. `.trs` text files are lexed (`lexer.c`) and parsed (`parse_expr.c`, `parse_stmt.c`, `parse_file.c`) into an in-memory AST defined in `src/bedins/bedins_ast.h`.

### AST Data Structures (`bedins_ast.h`)

A loaded `.trs` file becomes a `bi_file_t` containing:

- `path` (`BI_PATH_LEN` = 256)
- `fetches[]` (`bi_fetch_t`: `url`, `dest`, `do_sync`)
- `protos[]` (`bi_protocol_t`)

Each `bi_protocol_t` represents one `protocol <Name>` block:

| Member | Type / Limit | Meaning |
| :--- | :--- | :--- |
| `id` | `uint32_t` | Numeric `bedcode_id` (`0` if unset). |
| `name` | `char[48]` | Protocol display name (e.g., `"Beacon"`). |
| `layer` | `char[48]` | Layer tag (e.g., `"802.11"`, `"TCP"`). |
| `category` | `char[96]` | Optional UI hierarchy override (e.g., `"WiFi/Control"`). |
| `short_desc` / `long_desc` | `char[160]` / `char[480]` | Layman explanations for UI tooltips and docs. |
| `big_endian` | `int` | `1` = big-endian (default), `0` = little-endian. |
| `summary_tmpl` | `char[192]` | Template string with `{var}` placeholders. |
| `whens[]` | `bi_cond_t*` | Array of dispatch predicates (`when ...`). |
| `body` | `bi_block_t` | Statements executed during packet dissection. |
| `has_builder` / `build_body` | `int` / `bi_block_t` | Optional dedicated `builder { ... }` block for synthesis. |
| `actions[]` | `bi_action_t*` | Paired reply shortcuts (`label`, `target_id`, `swap_addrs`, `clear_fields`, `preset_fields`, `desc`). |

#### Statements (`bi_stmt_kind_t`) and Field Types (`bi_field_kind_t`)

A `bi_block_t` is a dynamic array of `bi_stmt_t` nodes supporting seven statement kinds:

1. `BI_STMT_FIELD` — Reads a typed field (or TLV when `is_tlv == 1`), formats it (`BI_FMT_DEFAULT`, `HEX`, `DEC`, `BIN`, `ASCII`), binds it to a runtime variable, and appends it to the current AST output node.
2. `BI_STMT_SKIP` — Advances `ctx->offset` by `move_expr` bytes (clamped to `ctx->len`).
3. `BI_STMT_SEEK` — Sets `ctx->offset` to an absolute byte position (clamped to `ctx->len`).
4. `BI_STMT_NEXT` — Chains dissection to the next protocol layer using `next_key` and `next_expr` (or `bytes` magic matching).
5. `BI_STMT_IF` — Evaluates `cond` (`bi_cond_t`) and executes `then_body` or `else_body`.
6. `BI_STMT_GROUP` — Creates a named child node (`group_name`) and executes `group_body`, recording the group's total byte length.
7. `BI_STMT_WHILE` — Repeats `then_body` while `cond` is true, bounded by safety guards.

`BI_STMT_FIELD` supports 15 `bi_field_kind_t` types: `u8`, `u16`, `u32`, `u64`, `i8`, `i16`, `i32`, `mac`, `ipv4`, `ipv6`, `bytes`, `ascii`, `rest`, `bits` (`bits(src_var, shift, width)`), and `expr` (`src_var (+|-|*|/|&) rhs`).

#### Condition Operators (`bi_cmp_op_t`)

Both `when` dispatch rules and `if`/`while` statements share `bi_cond_t`:

- Numeric/string comparisons: `BI_OP_EQ` (`==`), `BI_OP_NE` (`!=`), `BI_OP_LT` (`<`), `BI_OP_LE` (`<=`), `BI_OP_GT` (`>`), `BI_OP_GE` (`>=`).
- Bitmask tests: `BI_OP_BIT_NZ` (`(var & mask) != 0`), `BI_OP_BIT_Z` (`(var & mask) == 0`).
- Payload magic checks: `BI_OP_BYTES_EQ`, `BI_OP_BYTES_NE`, `BI_OP_ASCII_EQ`, `BI_OP_ASCII_NE` (up to `BI_PAT_MAX` = 16 bytes per pattern).

### Engine Lifecycle & Dispatch Indexing (`index.c`)

`bedins_engine_t` maintains two dynamic tables: `files[]` (loaded `bi_file_t` structs) and `index[]` (flattened `bi_index_entry_t` dispatch rules).

1. **Creation & Configuration:**
   - `bedins_create()` allocates a zeroed `bedins_engine_t` with `fetch_enabled = 1`.
   - `bedins_set_base_dir(eng, dir)` stores the download directory and strips trailing slashes (preserving `"/"`).
   - `bedins_set_fetch_enabled(eng, enabled)` toggles remote `fetch`/`download` execution.
   - `bedins_destroy(eng)` frees every `bi_file_t` via `bi_free_file()`, then frees `files`, `index`, and `engine`.
2. **Loading Files (`bedins_add_file()`):**
   - Calls `bi_parse_file(file_path, &parsed, errbuf, errbuf_size)`.
   - Copies any `parsed.fetches` into a temporary heap buffer (`fetches_copy`) **before** appending `parsed` to `engine->files`—a deliberate `realloc`-safety measure because executing `fetch` directives may recursively call `bedins_add_file()` and reallocate `engine->files`.
   - Grows `engine->files[]` (initial cap 8, doubling) and stores `parsed` at `fidx`.
   - Loops over every `protocol` in `parsed` and every `when` condition in `pr->whens[]`, appending a `bi_index_entry_t` (initial cap 16, doubling) that maps `(cond_key, op, num_val/str_val/pattern)` back to `(file_idx, proto_idx, bedcode_id)`.
   - Executes `bi_execute_fetches()` if `fetch_n > 0`.
3. **Loading Directories (`bedins_add_dir()`):**
   - Sets `base_dir` to `dir_path` if not already configured.
   - Calls `add_dir_recursive()` up to depth `8`, loading every regular file whose name ends with `.trs`.
4. **Index Inspection:**
   - `bedins_file_count()` and `bedins_index_count()` return `file_count` and `index_count`.
   - `bedins_index_entry_info(eng, idx, ...)` formats a human-readable condition string (e.g., `bytes[0,4] == 0x50494e47`, `ascii[0,4] == "HTTP"`, `link == "EN10MB"`, or `ethertype == 0x800`), along with `proto->name` and `file->path`.
   - `bedins_index_entry_id(eng, idx)` returns `bedcode_id`.
5. **Dispatch Lookups:**
   - `bi_index_lookup(eng, key, is_string, num_val, str_val, &fidx, &pidx)` scans `engine->index[]` for `BI_OP_EQ` entries matching `key` and either `str_val` or `num_val`.
   - `bi_index_lookup_bytes(eng, data, len, base_off, &fidx, &pidx)` scans `engine->index[]` for `BI_OP_BYTES_EQ` or `BI_OP_ASCII_EQ` entries and tests them at `data + base_off + byte_off` using `bi_match_bytes_cond()`.

---

## Part 3: Layer 2 Runtime Execution (`api.c`, `exec.c`, `rt_vars.c`, `rt_tree.c`)

When a packet arrives at Layer 2, `bedins_parse_packet()` or `bedins_parse_to_json()` in `api.c` orchestrates the dissection.

### Root Parsing & Radiotap FCS Stripping (`api.c`)

`run_root_parse()` initializes a stack-allocated `bi_rt_ctx_t`:

- **Effective Length (`radiotap_effective_len()`):** When `link_name` is `"IEEE802_11_RADIO"` and `len >= 8`, it reads the Radiotap header length (`data[2..3]` little-endian) and `present0` bitmask (`data[4..7]`). It skips any extended `present` words (`bit 31 == 0x80000000u`), aligns past TSFT (`present0 & (1u << 0)`, 8-byte aligned + 8 bytes), and checks the Radiotap Flags byte (`present0 & (1u << 1)`). If bit `0x10u` (FCS at end) is set and `len >= rt_len + 4`, it sets `ctx->len = len - 4` so the trailing 4-byte 802.11 FCS is never misinterpreted as payload or TLV bytes.
- **Initial Context:** `ctx->big_endian = 1`, `ctx->highest_proto = "UNKNOWN"`, and runtime variable `"link"` is bound to `link_name`.
- **Root Node & First Dispatch:** Creates a root `bi_rt_node_t` named `"Frame"` (`layer = "FRAME"`). It first tries `bi_index_lookup(engine, "link", 1, 0, link_name, &fidx, &pidx)`. If no `link` rule matches, it falls back to `bi_index_lookup_bytes(engine, data, len, 0, &fidx, &pidx)`.

### Runtime Variables, Expressions & Templates (`rt_vars.c`)

`bi_rt_ctx_t` holds up to `BI_MAX_VARS` (64) `bi_rt_var_t` variables (`name`, `is_str`, `num`, `str[128]`):

- `bi_var_set_num()` / `bi_var_set_str()` update an existing variable in-place or append a new slot if `var_count < BI_MAX_VARS`.
- `bi_get_num_var()` resolves three dynamic pseudo-variables before checking `vars[]`:
  - `"avail"` → `(ctx->len > ctx->offset) ? (ctx->len - ctx->offset) : 0`
  - `"offset"` → `ctx->offset`
  - `"len"` → `ctx->len`
- `bi_eval_expr()` evaluates literals or `lhs op rhs` (`+`, `-`, `*`, `/`, `&`). Subtraction clamps at `0` on underflow (`lhs < rhs`), and division returns `0` if `rhs == 0`.
- `bi_eval_cond()` evaluates `BI_OP_BYTES_*` / `BI_OP_ASCII_*` relative to `ctx->offset`, string `==`/`!=`, and numeric/bitmask operators.
- `bi_render_summary()` substitutes `{var}` tokens in `proto->summary_tmpl` using each variable's formatted `str` representation.

### Statement Execution & Chaining (`exec.c`)

`bi_exec_protocol(ctx, file_idx, proto_idx, parent)` pushes a protocol frame onto the dissection tree:

1. Saves `ctx->big_endian`, sets `ctx->big_endian = proto->big_endian`, and increments `ctx->depth`.
2. Creates a `bi_rt_node_t` for `proto->name` / `proto->layer` at `start_off = ctx->offset` and sets `node->bedcode_id = proto->id`.
3. If `proto->id != 0`, updates `ctx->highest_id = proto->id` and appends `proto->id` to `ctx->stack_ids[]` (up to `BEDINS_MAX_STACK_IDS` = 12).
4. Updates `ctx->highest_proto` to `proto->layer` and runs `exec_block(ctx, &proto->body, node, file->path)`.
5. Sets `node->length = ctx->offset - start_off`, renders `ctx->summary` if it is still empty and `proto->summary_tmpl` is non-empty, attaches `node` to `parent`, and restores `ctx->depth` and `ctx->big_endian`.

Inside `exec_block()`, each statement kind behaves as follows:

- **`BI_STMT_SKIP` / `BI_STMT_SEEK`:** Adjust `ctx->offset`, clamped to `ctx->len`.
- **`BI_STMT_IF`:** Evaluates `st->cond` and recurses into `then_body` or `else_body`.
- **`BI_STMT_WHILE`:** Loops up to **64 iterations** while `bi_eval_cond()` holds. Records `before = ctx->offset` before each iteration and breaks immediately if `ctx->offset <= before` so malformed packets can never trigger an infinite loop.
- **`BI_STMT_GROUP`:** Allocates a child `bi_rt_node_t` with `st->group_name`, executes `st->group_body`, computes `child->length`, and attaches it to `node`.
- **`BI_STMT_NEXT`:**
  - Enforces `ctx->depth < BI_MAX_DEPTH` (8).
  - If `next_key` is `"bytes"`, calls `bi_index_lookup_bytes()` at `ctx->offset`.
  - Otherwise evaluates `next_expr`, binds it to `next_key`, and calls `bi_index_lookup(ctx->engine, st->next_key, 0, val, "", ...)`.
  - **Smart `port` Fallback:** When `next_key` is `"port"` (e.g., `dst_port` = ephemeral `54321`) and no rule matches `dst_port`, `exec_block()` checks `src_port` (e.g., `53` for DNS or `123` for NTP) so server-to-client replies dissect automatically. If neither port matches, it falls back to `bi_index_lookup_bytes()` at `ctx->offset` so payload magic rules (HTTP, SSH, TLS) still trigger on non-standard ports.
- **`BI_STMT_FIELD`:**
  - `BI_FT_BITS` extracts `(src >> bit_shift) & mask` from an existing numeric variable with `length = 0`.
  - `BI_FT_EXPR` evaluates `val_expr` with `length = 0`.
  - Wire-backed types compute `flen` (`1`, `2`, `4`, `8`, `6`, `16`, `len_expr`, or `avail`). If `foff + flen > ctx->len`, it sets `ctx->truncated = 1`, records `"<truncated>"` for the remaining bytes, sets `ctx->offset = ctx->len`, and returns early.
  - Integers are decoded according to `ctx->big_endian` and formatted by `format_int_value()` (flags list → enum label + value → `hex`/`bin`/signed/unsigned decimal).
  - `BI_FT_BYTES` and `BI_FT_REST` preview up to 32 bytes (appending `"..."` if longer), or ASCII if `fmt == BI_FMT_ASCII`.

### Tree Serialization & Flattening (`rt_tree.c`)

`rt_tree.c` manages `bi_rt_node_t` lifetimes and produces both output formats:

- **`bi_emit_node_json(node, jb)`:** Recursively serializes `bedcode_id`, `name`, `layer`, `source`, `offset`, `length`, `fields[]`, and `children[]` into a `bi_jbuf_t`, used by `bedins_parse_to_json()`.
- **`bi_flatten_node(node, out)`:** Recursively copies fields (up to `BEDINS_MAX_FIELDS` = 80) into `bedins_parsed_t->fields[]`, used by `bedins_parse_packet()`.

---

## Concrete Walkthrough: Dissecting a 42-Byte ARP Request

Consider a 42-byte Ethernet II ARP Request (`EN10MB`) asking who has `192.168.1.1`:

```hex
0000: ff ff ff ff ff ff  02 aa bb cc dd ee  08 06          # Ethernet II (14B)
000e: 00 01 08 00 06 04  00 01                              # ARP header (8B)
0016: 02 aa bb cc dd ee  c0 a8 01 0a                        # Sender MAC + IP (10B)
0020: 00 00 00 00 00 00  c0 a8 01 01                        # Target MAC + IP (10B)
```

1. **`bedins_parse_to_json(eng, data, 42, "EN10MB", &json, err, sizeof(err))`:**
   - `run_root_parse()` sets `link = "EN10MB"` and `ctx->len = 42`.
   - `bi_index_lookup(eng, "link", 1, 0, "EN10MB", ...)` matches `Ethernet II` (`id 1000`).
2. **Executing `Ethernet II` (`offset = 0`, `depth = 1`):**
   - Reads `dst_mac` (`ff:ff:ff:ff:ff:ff`, `off=0, len=6`), `src_mac` (`02:aa:bb:cc:dd:ee`, `off=6, len=6`), `ethertype` (`0x0806`, `off=12, len=2`).
   - `offset` is now `14`. Executes `next ethertype ethertype`.
   - `bi_index_lookup(eng, "ethertype", 0, 0x0806, "", ...)` matches `ARP` (`id 1010`).
3. **Executing `ARP` (`offset = 14`, `depth = 2`):**
   - Decodes `hw_type` (`1`), `proto_type` (`0x0800`), `hw_len` (`6`), `proto_len` (`4`), `opcode` (`Request (1)`), `sender_mac`, `sender_ip` (`192.168.1.10`), `target_mac`, `target_ip` (`192.168.1.1`).
   - `offset` reaches `42`; `ARP` node gets `offset = 14, length = 28`.
   - `ctx->highest_id = 1010`, `ctx->stack_ids = [1000, 1010]`, `ctx->highest_proto = "ARP"`.
4. **JSON Output:**
   - `bi_emit_node_json()` emits the `Ethernet II` node (`offset: 0, length: 42`) with `ARP` (`offset: 14, length: 28`) nested inside `children[]`, and `bedins_parse_to_json()` frees the AST tree before returning the JSON string.
