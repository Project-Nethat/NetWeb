# DHCP — Dynamic Host Configuration Protocol (Trail ID 7060)

Plug an Ethernet cable into a laptop or join a coffee-shop Wi-Fi network, and within half a second your device has an IPv4 address, a subnet mask, a default gateway, and DNS servers—without you typing a single number. The protocol making that magic happen is **DHCP (`UDP ports 67 & 68`, Trail ID `7060`, RFC 2131)**.

Why does DHCP use `0.0.0.0` and `255.255.255.255`? Think about the chicken-and-egg problem of a newly booted device: it has a hardware MAC address, **but it does not have an IP address yet**, and it does not know the router's IP address either! So the client shouts into the room using a Layer 2/Layer 3 broadcast (`src_ip = 0.0.0.0:68` → `dst_ip = 255.255.255.255:67`), and the local DHCP server hears the shout and hands it a temporary lease.

---

## The 4-Step DORA Exchange

Every new DHCP lease follows the classic **DORA** handshake, tied together by a single random 32-bit Transaction ID (`xid`):

| Step | Message | Direction (Src → Dst) | Ports | Plain-English Meaning |
| :--- | :--- | :--- | :--- | :--- |
| **1. D** | **DHCPDISCOVER** | Client (`0.0.0.0`) → Broadcast (`255.255.255.255`) | `68 → 67` | *"Hi, my MAC is `aa:bb:cc:dd:ee:ff`. Are there any DHCP servers here that can give me an IP?"* |
| **2. O** | **DHCPOFFER** | Server (`192.168.1.1`) → Client (`yiaddr` or Broadcast) | `67 → 68` | *"I'm `192.168.1.1`. I can offer you `192.168.1.42` for 24 hours, plus gateway & DNS."* |
| **3. R** | **DHCPREQUEST** | Client (`0.0.0.0`) → Broadcast (`255.255.255.255`) | `68 → 67` | *"Thanks `192.168.1.1`, I accept `192.168.1.42`!"* (Broadcast so any *other* DHCP servers know to cancel their offers.) |
| **4. A** | **DHCPACK** | Server (`192.168.1.1`) → Client | `67 → 68` | *"Confirmed! `192.168.1.42` is officially yours until the lease expires."* |

> [!NOTE]
> **Renewals skip D and O!** When 50% of the lease time has elapsed (**T1 timer**), the client sends a **unicast `DHCPREQUEST`** directly to the server's IP (`ciaddr = 192.168.1.42` → `192.168.1.1`), and the server replies with `DHCPACK`. If the server is unreachable by 87.5% of the lease (**T2 timer**), the client broadcasts `DHCPREQUEST` to any server.

---

## DHCP Relay Agents (`giaddr`) & Enterprise Subnets

In a home network, the Wi-Fi router is also the DHCP server, so broadcasts (`255.255.255.255`) reach it directly. In an office building or campus with 50 VLANs, you do not run 50 separate DHCP servers. Instead, you configure a **DHCP Relay Agent** (`ip helper-address` on Cisco/Aruba switches) on each VLAN's gateway router:
1. Client broadcasts `DHCPDISCOVER` (`giaddr = 0.0.0.0`, `hops = 0`).
2. The VLAN gateway router intercepts the broadcast, stamps its own VLAN interface IP into **`giaddr`** (e.g., `10.20.30.1`), increments **`hops`** to `1`, and forwards the packet as a **unicast UDP packet** (`67 → 67`) to the central DHCP server (`10.1.0.10`).
3. The central DHCP server reads **`giaddr`** to know *which* IP pool (`10.20.30.0/24`) to allocate from, and sends `DHCPOFFER` back to `giaddr:67`, which the relay forwards onto the client's VLAN!

### DHCPv6 (`UDP ports 546 & 547`) Quick Comparison

While DHCPv4 uses `67/68` and broadcast `255.255.255.255`, **DHCPv6 (RFC 8415)** uses **Client port `546` → Server port `547`** over multicast `ff02::1:2` (*All_DHCP_Relay_Agents_and_Servers*) and uses a 4-step **SARR** exchange (**S**olicit → **A**dvertise → **R**equest → **R**eply). It identifies clients by a **DUID** (DHCP Unique Identifier) rather than raw `chaddr`.

---

## Complete DHCP Field Breakdown (240+ Bytes)

DHCP evolved from an older protocol called **BOOTP**, which is why the first 236 bytes are a fixed legacy struct followed by a 4-byte **Magic Cookie** and variable-length **Options**:

| Offset | Field | Size | Type | Meaning & Technical Details |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `op` | 1 B | `u8` | `1` = `BOOTREQUEST` (Client → Server), `2` = `BOOTREPLY` (Server → Client). |
| `1` | `htype` | 1 B | `u8` | Hardware address type (`1` = Ethernet 10Mb). |
| `2` | `hlen` | 1 B | `u8` | Hardware address length (`6` bytes for Ethernet MAC). |
| `3` | `hops` | 1 B | `u8` | Set to `0` by client; incremented by **DHCP Relay Agents** (`ip helper-address`) when forwarding across subnets. |
| `4–7` | `xid` | 4 B | `u32` | Random **Transaction ID** tying all 4 DORA messages together. |
| `8–9` | `secs` | 2 B | `u16` | Seconds elapsed since the client began trying to acquire/renew a lease. |
| `10–11` | `flags` | 2 B | `u16` | Bit 15 (`0x8000`) = **Broadcast flag** (`1` asks the server to broadcast replies because the client's IP stack cannot receive unicast yet). |
| `12–15` | `ciaddr` | 4 B | `ipv4` | **Client IP Address:** Filled in *only* when the client already has an IP (e.g., during renewal). `0.0.0.0` during DORA. |
| `16–19` | `yiaddr` | 4 B | `ipv4` | **"Your" IP Address:** The IPv4 address being offered or assigned to the client by the server! |
| `20–23` | `siaddr` | 4 B | `ipv4` | **Next Server IP:** TFTP/PXE boot server IP (if network booting). |
| `24–27` | `giaddr` | 4 B | `ipv4` | **Relay Agent IP:** IP of the router/relay that forwarded the broadcast to a central DHCP server. |
| `28–43` | `chaddr` | 16 B | bytes | **Client Hardware Address:** Client's 6-byte MAC address, padded with 10 zero bytes to 16 B. |
| `44–107` | `sname` | 64 B | string | Optional legacy BOOTP server hostname (usually all zeros). |
| `108–235` | `file` | 128 B | string | Optional PXE boot filename (e.g., `pxelinux.0`, usually all zeros). |
| `236–239` | `magic_cookie` | 4 B | `u32` | Fixed **`0x63825363`** (`99.130.83.99`) identifying that DHCP TLV options follow immediately. |
| `240+` | `options` | `rest` | TLV | Variable-length Tag-Length-Value options ending with `0xFF` (`End`). |

---

## Essential DHCP Options (Tag-Length-Value)

Every DHCP option (except `0` Pad and `255` End) uses the format `[Code (1 B)] [Length (1 B)] [Value (Length B)]`.

### Option `53`: DHCP Message Type

| Value | Message Name | Meaning |
| :--- | :--- | :--- |
| `1` | **`DHCPDISCOVER`** | Client broadcasting to find servers. |
| `2` | **`DHCPOFFER`** | Server proposing an IP (`yiaddr`) + config. |
| `3` | **`DHCPREQUEST`** | Client accepting an offer or renewing a lease. |
| `4` | **`DHCPDECLINE`** | Client rejecting offered IP because it detected an ARP conflict! |
| `5` | **`DHCPACK`** | Server confirming the lease. |
| `6` | **`DHCPNAK`** | Server rejecting the request (e.g., client moved to a new subnet and asked for its old IP). |
| `7` | **`DHCPRELEASE`** | Client gracefully returning its IP before shutting down. |
| `8` | **`DHCPINFORM`** | Client already has a static IP and just wants DNS/proxy options. |

### Other High-Value DHCP Options

| Code | Name | Typical Contents |
| :--- | :--- | :--- |
| **`1`** | **Subnet Mask** | e.g., `255.255.255.0` (`ff ff ff 00`). |
| **`3`** | **Router (Default Gateway)** | e.g., `192.168.1.1`. |
| **`6`** | **Domain Name Server (DNS)** | One or more 4-byte IPv4 addresses (e.g., `1.1.1.1`, `8.8.8.8`). |
| **`12`** | **Host Name** | Client's hostname (e.g., `thinkpad-arch`). |
| **`15`** | **Domain Name** | Local search domain (e.g., `home.arpa` or `corp.local`). |
| **`50`** | **Requested IP Address** | Client puts the offered IP here in `DHCPREQUEST`. |
| **`51`** | **IP Address Lease Time** | 32-bit seconds (e.g., `86400` = 24 hours). |
| **`54`** | **DHCP Server Identifier** | IP of the chosen DHCP server (critical when 2 servers both sent Offers!). |
| **`55`** | **Parameter Request List** | List of option codes the client wants the server to return (`1, 3, 6, 15, 26, ...`). |
| **`61`** | **Client Identifier** | Unique client ID (often `0x01` + MAC address). |
| **`255`** | **End** | Marks the end of DHCP options. |

---

## Byte-by-Byte Hex Walkthrough: `DHCPOFFER`

Let us decode the key fields of a real `DHCPOFFER` (starting at byte `0` of the UDP payload, `src_port 67 → dst_port 68`):

```text
Offset  Hex Bytes                                         Decoded Section
------  ------------------------------------------------  --------------------------
0000:   02 01 06 00 39 03 f3 26 00 00 00 00 00 00 00 00   op..ciaddr (0–15)
0010:   c0 a8 01 2a c0 a8 01 01 00 00 00 00 aa bb cc dd   yiaddr, siaddr, giaddr, chaddr[0..3]
0020:   ee ff 00 00 00 00 00 00 00 00 00 00               chaddr[4..15]
...     (192 bytes of zeroed sname + file omitted)
00ec:   63 82 53 63                                       Magic Cookie (236–239)
00f0:   35 01 02                                          Opt 53: DHCPOFFER (2)
00f3:   36 04 c0 a8 01 01                                 Opt 54: Server ID 192.168.1.1
00f9:   33 04 00 01 51 80                                 Opt 51: Lease Time 86400s
00ff:   01 04 ff ff ff 00                                 Opt 1: Mask 255.255.255.0
0105:   03 04 c0 a8 01 01                                 Opt 3: Router 192.168.1.1
010b:   06 04 01 01 01 01                                 Opt 6: DNS 1.1.1.1
0111:   ff                                                Opt 255: End
```

Walk through the highlights:
- **`02`** (`op`): `2` = `BOOTREPLY` (Server → Client).
- **`01 06 00`**: Ethernet (`1`), 6-byte MAC (`6`), `0` relay hops.
- **`39 03 f3 26`** (`xid`): Transaction ID `0x3903f326`.
- **`c0 a8 01 2a`** (`yiaddr` at offset `0x0010`): **`192.168.1.42`** — the offered IP!
- **`aa bb cc dd ee ff`** (`chaddr` at offset `0x001c`): Client's MAC address.
- **`63 82 53 63`** (`magic_cookie` at offset `0x00ec`): Confirms DHCP options start at `0x00f0`.
- **`35 01 02`**: Option `53` (`0x35`), length `1`, value `2` (**`DHCPOFFER`**).
- **`33 04 00 01 51 80`**: Option `51` (`0x33`), length `4`, `0x00015180` = **`86400` seconds** (24 hours).

---

## Readwire UI Workflows

1. **Isolating All DHCP Traffic:**
   - Filter `src_port == 67 || dst_port == 67` (covers both `67 → 68` and `68 → 67`).
2. **Tracing a Single Client's Boot Sequence:**
   - Pick any `DHCPDISCOVER` packet, read its `xid` (or `chaddr` MAC) in the `.trs` tree, and filter `xid == 0x3903f326` to see the exact D → O → R → A timeline and measure server response latency.
3. **Auditing Rogue DHCP Servers:**
   - If two different `src_ip` addresses reply with `DHCPOFFER` (`Option 53 == 2`) to the same `xid`, you have a **rogue DHCP server** on the network (e.g., someone plugged a home router's LAN port into the office wall jack!).

---

## Security & Operational Edge Cases: DHCP Snooping & Starvation

Because DHCP trusts the first `DHCPOFFER` it hears and blindly hands out leases based on `chaddr` (client MAC address), two classic failure modes show up in enterprise captures:
1. **DHCP Starvation:** A misbehaving script or attacker floods the LAN with hundreds of `DHCPDISCOVER` packets, each with a randomized `chaddr` MAC address, exhausting every free IP in the server's pool so legitimate laptops get zero offers. In Readwire, filter `dst_port == 67` and look for rapid-fire `DHCPDISCOVER` bursts from dozens of different `chaddr` values—even though they all share the same L2 `src_mac`!
2. **DHCP Snooping & Option `82`:** Managed switches protect against rogue DHCP servers by enabling **DHCP Snooping** (blocking `DHCPOFFER`/`DHCPACK` on untrusted client ports) and optionally inserting **Option `82` (Relay Agent Information)** so the DHCP server knows the exact switch port and VLAN ID the request came from.

---

## Troubleshooting DHCP Issues

| Symptom | Root Cause | Diagnostic Clues in Readwire |
| :--- | :--- | :--- |
| **Device gets `169.254.x.x` (APIPA) instead of LAN IP** | No DHCP server reachable | Repeated `DHCPDISCOVER` packets with `secs` climbing (`0, 4, 8, 16...`) and **zero** `DHCPOFFER` replies. Check VLAN tagging or DHCP relay (`giaddr`). |
| **Client gets `DHCPNAK` (`Option 53 == 6`)** | Client requested an invalid IP for this subnet | Client sent `DHCPREQUEST` with `Option 50` from its previous Wi-Fi network; server NAKs it so the client restarts at `DHCPDISCOVER`. |
| **Client sends `DHCPDECLINE` (`Option 53 == 4`)** | IP address conflict on the LAN | Client received `DHCPOFFER`, sent a gratuitous ARP for `yiaddr`, got a reply from another host, and declined the offer. |
| **Clients get IPs, but DNS doesn't work** | Missing or wrong `Option 6` | Expand `options` in `DHCPACK`; check `Option 6` (DNS) and `Option 3` (Router). |
| **Client gets an IP, then immediately drops it** | Duplicate IP or DHCP Snooping mismatch | Look for `DHCPDECLINE` (`Option 53 == 4`) or an ARP reply for `yiaddr` from a different MAC right after `DHCPACK`. |

Next, explore the big three protocols of web browsing and remote administration in [HTTP, TLS & SSH](http_tls_ssh.md).
