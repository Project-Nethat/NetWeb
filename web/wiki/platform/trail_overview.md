# Trail Architecture & Philosophy

**Trail** (`github.com/readwire/Trail`) is Readwire's standalone, **zero-`libpcap`**, pure C11 packet decoder and declarative `.trs` dissector/synthesis engine.

## Why Trail Exists

Traditional packet analyzers bake protocol dissectors into monolithic C plugins that require recompiling the entire application whenever you add a field or a custom protocol. Trail solves this with two layers:

1. **Fast Built-In C Decoders (`bedcode.h`):** Zero-allocation decoding of Ethernet, Radiotap, 802.11, EAPOL, IPv4/IPv6, TCP/UDP/ICMP, DNS, DHCP, HTTP, and TLS into a uniform `bedcode_packet_t` summary.
2. **Declarative `.trs` Engine (`bedins.h`):** Human-readable `.trs` rule files loaded at runtime from `trs_lib/` (no compiler needed!). Each `.trs` protocol defines:
   - Dispatch rule (`when ethertype == 0x800`, `when wifi_fc == 0x80`, `when bytes[0, 4] == ...`)
   - Field tree & layman descriptions (`short`, `long`, `hint`, `enum`, `flags`)
   - Interactive `builder { ... }` forms for **zero-hex packet synthesis** (`bedins_build_packet()`)
   - Paired reply `action` shortcuts (`Send Probe Response`, `Send Deauth`, `Send ARP Reply`, `Send TCP RST`).
