# ARP — Address Resolution Protocol (Trail ID 1010)

**ARP (`ethertype == 0x0806`, id `1010`)** translates a known Layer-3 IPv4 address (like `192.168.1.1`) into an unknown Layer-2 MAC address on the local subnet.

## Complete 28-Byte Payload Breakdown

| Field | Size | Typical Value | Meaning |
| :--- | :--- | :--- | :--- |
| `htype` | 2 B (`u16`) | `1` | Hardware Type (`1` = Ethernet). |
| `ptype` | 2 B (`u16`) | `0x0800` | Protocol Type (`0x0800` = IPv4). |
| `hlen` | 1 B (`u8`) | `6` | Hardware address length in bytes (6 for MAC). |
| `plen` | 1 B (`u8`) | `4` | Protocol address length in bytes (4 for IPv4). |
| `op` | 2 B (`u16`) | `1` or `2` | `1` = **ARP Request** ("Who has TPA?"), `2` = **ARP Reply** ("SPA is at SHA"). |
| `sha` | 6 B (`mac`) | Sender MAC | Sender Hardware Address. |
| `spa` | 4 B (`ipv4`) | Sender IP | Sender Protocol Address. |
| `tha` | 6 B (`mac`) | `00:00:00:00:00:00` (Req) | Target Hardware Address. |
| `tpa` | 4 B (`ipv4`) | Target IP | Target Protocol Address. |

## Gratuitous ARP & Paired Actions

- **Gratuitous ARP:** A host sends an ARP Request or Reply with `spa == tpa` (its own IP) to announce a MAC change or detect IP conflicts.
- **Readwire Action:** Right-click any ARP Request and select **Packet Specific Actions → Send ARP Reply** (`op=2`, swapped `sha`/`spa` ↔ `tha`/`tpa`).
