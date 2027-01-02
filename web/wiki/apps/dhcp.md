# DHCP — Dynamic Host Configuration Protocol (Trail ID 7060)

**DHCP (`UDP ports 67 & 68`, id `7060`)** automatically assigns an IPv4 address, subnet mask, default gateway, and DNS servers to a newly connected device using the 4-step **DORA** exchange: **D**iscover (broadcast) → **O**ffer → **R**equest → **A**CK.

## Complete Field Breakdown

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `op` | 1 B (`u8`) | `1` = `BOOTREQUEST` (Client → Server), `2` = `BOOTREPLY` (Server → Client). |
| `htype` / `hlen` | 2 B | Hardware type (`1` = Ethernet) and MAC length (`6`). |
| `hops` | 1 B | Relay agent hop count. |
| `xid` | 4 B (`u32`) | Random Transaction ID tying DORA messages together. |
| `secs` / `flags` | 4 B | Elapsed seconds and `0x8000` Broadcast flag. |
| `ciaddr` | 4 B (`ipv4`) | Client's current IP (if renewing). |
| `yiaddr` | 4 B (`ipv4`) | **"Your" IP:** The IP address being offered/assigned to the client! |
| `siaddr` / `giaddr` | 8 B | Next server IP / Relay agent IP. |
| `chaddr` | 16 B | Client's 6-byte MAC address (padded to 16 B). |
| `sname` / `file` | 192 B | Legacy BOOTP server name & boot file (PXE). |
| `magic_cookie` | 4 B (`u32`) | Fixed `0x63825363` (`99.130.83.99`) identifying DHCP options. |
| `options` | `rest` | TLV Options: `53` (Message Type 1–8), `50` (Requested IP), `54` (Server ID), `51` (Lease Time), `12` (Hostname). |
