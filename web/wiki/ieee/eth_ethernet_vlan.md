# Ethernet II & 802.1Q VLAN (Trail IDs 1000, 1001)

## Ethernet II (`id 1000`)

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `dst_mac` | 6 B (`mac`) | Destination hardware MAC (`ff:ff:ff:ff:ff:ff` for broadcast). |
| `src_mac` | 6 B (`mac`) | Source hardware MAC. |
| `ethertype` | 2 B (`u16`, Big) | Identifies the inner protocol: `0x0800` IPv4, `0x0806` ARP, `0x8100` 802.1Q VLAN, `0x86dd` IPv6, `0x888e` EAPOL, `0x88cc` LLDP, `0x88b5` Local Experimental. |

## IEEE 802.1Q VLAN Tag (`id 1001`)

When `ethertype == 0x8100`, a 4-byte VLAN tag is inserted before the real inner EtherType:

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `tci` | 2 B (`u16`) | Tag Control Information: 3-bit **PCP** (QoS Priority `0–7`), 1-bit **DEI** (Drop Eligible), 12-bit **VID** (`vlan_id = tci & 0x0fff`, VLAN `1–4094`). |
| `inner_ethertype` | 2 B (`u16`) | Real EtherType of the encapsulated payload (`0x0800`, `0x0806`, etc.), which Trail chains via `next ethertype = inner_ethertype`. |
