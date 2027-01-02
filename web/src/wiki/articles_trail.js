/**
 * articles_trail.js — Trail (.trs) Language Guide & Custom Over-the-Air Protocols.
 */
export const WIKI_TRAIL_ARTICLES = [
  {
    id: 'trail-syntax',
    category: 'Trail (.trs) Dissectors',
    level: 'Intermediate',
    title: 'Trail (.trs) Language Reference',
    summary: 'Write declarative dissectors and packet builders without recompiling C.',
    sections: [
      {
        heading: 'Anatomy of a .trs File',
        body: 'Each `.trs` file defines one or more `protocol <Name>` blocks:\n- `id <number>`: Unique numeric Trail ID (e.g. `9001`).\n- `when <cond>`: Dispatch rule (`link == "EN10MB"`, `ethertype == 0x88b5`, `wifi_fc == 0x80`, `bytes[0, 4] == "4e 48 4d 31"`, `ascii[0, 4] == "GET "`).\n- `endian big | little`: Byte order for integer fields.\n- `action "..." target <id> swap clear "..." set "..."`: Paired reply actions in the UI.',
      },
      {
        heading: 'Fields, Types, Enums, Flags & Loops',
        body: 'Supported field types: `u8`, `u16`, `u32`, `u64`, `i8`, `i16`, `i32`, `mac`, `ipv4`, `ipv6`, `ascii[len]`, `bytes[len]`, `rest`, `bits(var, shift, width)`, and `expr(...)`.\nUse `while avail >= 2 { ... }` for TLV loops, `group "Name" { ... }` for collapsible UI tree nodes, and `builder { ... }` to expose a zero-hex interactive form in Inject.',
      },
    ],
  },
  {
    id: 'trail-custom-ota',
    category: 'Trail (.trs) Dissectors',
    level: 'Expert',
    title: 'Custom Private Over-the-Air Protocols with Trail',
    summary: 'Design private peer-to-peer wireless protocols that only nodes sharing your .trs file can decode.',
    sections: [
      {
        heading: 'How Much Freedom Do You Have?',
        body: 'Over `mon0` monitor mode, the Wi-Fi hardware only requires a thin ~24-byte 802.11 MAC envelope (`fc`, `duration`, `addr1`, `addr2`, `addr3`, `seq_ctrl`) plus an 8-byte local Radiotap header so the NIC transmits it and computes the 4-byte hardware FCS. Everything inside the remaining ~2,200 bytes is 100% yours: no IP, no TCP/UDP, no DHCP, and no AP association needed.',
      },
      {
        heading: 'Example Template (`examples/custom_ota.trs`)',
        body: '```trs\nprotocol CustomMeshBeacon {\n    id 9001\n    when bytes[0, 4] == "4e 48 4d 31"\n    layer "CUSTOM_MESH"\n    endian big\n    builder {\n        field magic   ascii[4] label "Magic"   default "NHM1"\n        field node_id u16      label "Node ID" default "101"\n        field msg_seq u32      label "Seq"     default "1"\n        field payload ascii    label "Text"    default "hello-mesh"\n    }\n    field magic   ascii[4] label "Magic"\n    field node_id u16      label "Node ID"\n    field msg_seq u32      label "Seq"\n    field payload rest     label "Text" format ascii\n    summary "Mesh #{node_id} seq={msg_seq}: {payload}"\n}\n```',
      },
      {
        heading: 'Selective `trs_lib/` Installation',
        body: 'You do not need every protocol loaded in RAM. Use `readwire-installer` to install only the `trs_lib` categories you use (e.g., `WiFi` + `Ethernet`), or load a custom folder from the **Rules** tab.',
      },
    ],
  },
];
