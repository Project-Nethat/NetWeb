# 05 — `.bedins` Declarative Dissector Language Guide

`.bedins` is NetHat's custom human-readable language for defining **packet parsing schemes**, **dispatch conditions**, **`bedcode-id`s**, and **remote library downloads** — without editing or recompiling C code.

- Public API: [bedins.h](file:///home/psycatwrist/Projects/NetHat/bedcode/include/bedins.h)
- Parser: [bedins_parse.c](file:///home/psycatwrist/Projects/NetHat/bedcode/src/bedins_parse.c)
- Engine: [bedins_engine.c](file:///home/psycatwrist/Projects/NetHat/bedcode/src/bedins_engine.c)

---

## How the Dispatch Index Works

Instead of scanning every `.bedins` file for every packet:
1. When you load files/folders via `bedins_add_file()` or `bedins_add_dir()`, the engine reads every `when` condition from every `protocol` block.
2. It inserts those conditions into a **flat dispatch index table** pointing directly back to `(file_idx, proto_idx)`.
3. One `.bedins` file may declare **multiple** `protocol` blocks (like `WiFi/Management/auth_assoc.bedins` declaring 5 protocols) — each creates its own index entry pointing back to that file.
4. When a packet arrives, `bedins` looks up the link type (e.g. `link == "EN10MB"` or `link == "IEEE802_11_RADIO"`), executes that protocol block, and follows `next` statements straight through the index table.

---

## Anatomy of a `protocol` Block

```text
# Comments start with # or //

protocol MyProto {
    id 9001                      # Numeric bedcode-id (used by Python @nethat.on_id)
    when port == 9001            # Index condition(s) — multiple `when` lines allowed
    when ascii[0, 4] == "MYPR"   # Byte/ASCII magic condition
    layer "MYPROTO"              # Short layer name shown in UI & pkt["protocol"]
    endian big                   # "big" (default) or "little"

    field magic   bytes[4] label "Magic Bytes"
    field version u8       label "Version"
    field flags   u8       label "Flags" flags {
        0x01: "Encrypted",
        0x02: "Compressed"
    }
    field kind    u8       label "Message Kind" enum {
        1: "Hello",
        2: "Data",
        3: "Bye"
    }
    field plen    u16      label "Payload Length"

    if plen > 0 {
        group "Payload" {
            field data bytes[plen] label "Body"
        }
    }

    summary "MyProto v{version} {kind} ({plen} B)"
}
```

---

## Conditions (`when` and `if` / `while`)

| Syntax | Example | Notes |
|---|---|---|
| Equality / inequality | `when ethertype == 0x888e` | Supports `==`, `!=`, `<`, `<=`, `>`, `>=` |
| String match | `when link == "EN10MB"` | Used for datalink names (`EN10MB`, `IEEE802_11_RADIO`) |
| Bit test (`if` / `while`) | `if (flags & 0x10) != 0` | Tests a bitmask on a previously read variable |
| Raw hex bytes | `when bytes[0, 2] == 0x1603` | Relative to current parse offset; `0` = start of layer |
| Spaced hex string | `when bytes[0, 4] == "de ad be ef"` | Spaces, colons, dashes, underscores allowed |
| ASCII prefix | `when ascii[0, 4] == "SSH-"` | Exact ASCII byte match (up to 16 bytes) |

> **Tip:** Inside `tcp.bedins`, `next bytes = 0` triggers a magic lookup at the TCP payload offset — so `when ascii[0, 4] == "GET "` in `http.bedins` matches at the start of the HTTP payload, **not** byte 0 of the Ethernet frame! Note also that `bytes[off, len]` / `ascii[off, len]` inside a `when` dispatch rule only matches `==` (use `!=` inside `if` / `while`), and when a `link` rule like `EN10MB` matches first, byte rules run only once a parent calls `next bytes = 0` (or the `next port` fallback).

---

## Field Types & Modifiers

### Types
| Type | Size | Description |
|---|---|---|
| `u8`, `u16`, `u32`, `u64` | 1, 2, 4, 8 B | Unsigned integers (respects `endian`) |
| `i8`, `i16`, `i32` | 1, 2, 4 B | Signed integers |
| `mac` | 6 B | Formatted `aa:bb:cc:dd:ee:ff` |
| `ipv4` | 4 B | Formatted `10.0.0.1` |
| `ipv6` | 16 B | Compressed IPv6 notation |
| `bytes[len]` | dynamic | Hex string (max 32 bytes shown inline; full span recorded) |
| `ascii[len]` | dynamic | Safe printable ASCII string |
| `rest` | `avail` B | All remaining bytes to end of packet |
| `bits(var, shift, width)` | 0 B | Extracts a bitfield from an integer variable already read |
| `expr(a OP b)` | 0 B | Computes `+`, `-`, `*`, `/`, or `&` on variables/literals |

### Built-in Read-Only Variables
- `avail`: bytes remaining (`len - offset`)
- `offset`: current byte offset from start of frame
- `len`: total packet length

### Optional Modifiers
- `label "Friendly Name"` — display label in UI tree & `pkt["tree"]`
- `format hex | dec | bin | ascii` — custom display formatting
- `enum { 1: "One", 2: "Two" }` — appends human name (`One (1)`)
- `flags { 0x01: "FIN", 0x02: "SYN" }` — formats active bits as comma-separated list

---

## Control Flow & Chaining

| Statement | Purpose |
|---|---|
| `skip <expr>` | Advances `offset` by N bytes without emitting a field |
| `seek <expr>` | Jumps `offset` to an absolute byte position (e.g. `seek rt_len`) |
| `group "Name" { ... }` | Creates a nested child node in the JSON tree |
| `if <cond> { ... } else { ... }` | Conditional parsing |
| `while <cond> { ... }` | Loops up to 64 iterations (stops automatically if `offset` doesn't advance) |
| `next <key> = <expr>` | Hands off parsing to the indexed protocol matching `<key> == <value>` |

---

## Remote Download, Save & Sync Directives

A `.bedins` file can act as a **bootstrap manifest** that downloads other `.bedins` files over HTTP/HTTPS, creates missing nested folders automatically, saves them atomically, and immediately indexes them into `bedcode`:

```text
download "https://example.com/lib/ftp.bedins" save "IP/TCP/FTP/ftp.bedins" sync
fetch    "https://example.com/lib/ssh.bedins" to   "IP/TCP/SSH/ssh.bedins"
download "https://example.com/extra.bedins"   save "Custom/extra.bedins"   nosync
```

- `download` and `fetch` are synonyms; `save` and `to` are synonyms.
- `sync` (default) immediately parses & indexes the saved file into the running engine; `nosync` saves to disk only.
- **Built-in security guards:**
  - Only `http://` and `https://` URLs allowed (enforced via C validator + `curl --proto =http,https`).
  - Destination must be a **relative `*.bedins` path** with safe characters (`[A-Za-z0-9._/-]`) — leading `/`, `\`, and `..` traversal are rejected.
  - Runs `curl` via `fork()` + `execvp()` (never through a shell), with 30s timeout and 4 MB max filesize, into a temp file before atomic `rename()`.
  - Nested manifest depth capped at `4`.

Test a manifest with the CLI:
```bash
./bin/bedcode sync my_manifest.bedins --dir bedins_lib
./bin/bedcode validate my_manifest.bedins --no-fetch   # syntax & URL/path check only
```

---

Next: [06 — `.bedins` Standard Library](06-bedins-standard-library.md)
