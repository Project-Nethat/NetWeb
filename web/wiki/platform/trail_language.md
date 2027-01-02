# Trail (.trs) Language Reference

Every `.trs` file lives in `trs_lib/` (or any custom directory) and defines one or more `protocol <Name>` blocks.

## Top-Level Protocol Directives

| Directive | Example | Purpose |
| :--- | :--- | :--- |
| `id` | `id 9001` | Unique numeric Trail protocol ID. |
| `when` | `when bytes[0, 4] == "4e 48 4d 31"` | Dispatch condition (`link`, `ethertype`, `ip_proto`, `port`, `wifi_fc`, `bytes[off,len]`, `ascii[off,len]`). |
| `layer` | `layer "CUSTOM_MESH"` | Short uppercase layer tag shown in trees/summaries. |
| `category` | `category "Custom/Mesh"` | Hierarchy path in the Inject protocol picker. |
| `endian` | `endian big` / `endian little` | Byte order for multi-byte integers (`u16`, `u32`, `u64`). |
| `short` / `long` | `short "..."` | Plain-English explanation shown in the UI. |
| `action` | `action "Reply" target 5021 swap clear "addr2"` | Adds a context-menu action under **Packet Specific Actions**. |
| `summary` | `summary "Mesh #{node_id}: {payload}"` | Format string for the packet table summary column. |

## Field Types & Control Flow

- **Integers:** `u8`, `u16`, `u32`, `u64`, `i8`, `i16`, `i32`
- **Addresses:** `mac` (6 B), `ipv4` (4 B), `ipv6` (16 B)
- **Buffers:** `ascii[len]`, `bytes[len]`, `rest` (all remaining bytes)
- **Computed:** `bits(var, shift, width)` and `expr(a & 0x00fc)`
- **TLV Builder:** `tlv <tag> <name> <type> label "..." default "..."`
- **Loops & Groups:** `while avail >= 2 { ... }`, `if <cond> { ... } else { ... }`, `group "Name" { ... }`, `next <var> = <expr>`, `skip <n>`, `seek <expr>`.
