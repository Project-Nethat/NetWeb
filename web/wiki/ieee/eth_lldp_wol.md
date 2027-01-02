# LLDP & Wake-on-LAN (Trail IDs 1020, 1030)

## LLDP — Link Layer Discovery Protocol (`ethertype == 0x88cc`, id 1020)

Switches, routers, and phones broadcast LLDP frames every ~30 seconds to advertise their identity, port ID, management IP, and capabilities directly to neighbors without needing IP routing.

- **Structure:** Sequence of TLVs (`[7-bit Type | 9-bit Length] [Value]`) ending with `End of LLDPDU (Type 0, Len 0)`.
- **Mandatory TLVs:** `1` (Chassis ID), `2` (Port ID), `3` (Time-To-Live in seconds).

## Wake-on-LAN (`ethertype == 0x0842`, id 1030)

A **WoL Magic Packet** wakes a sleeping PC's Ethernet card:
- **6-byte Sync Stream:** `ff ff ff ff ff ff`
- **Target MAC repeated 16 times:** `16 × 6 = 96` bytes (`102` bytes total payload).
