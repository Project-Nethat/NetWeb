# 09 — Web UI & Workflows (5-View SPA)

The browser interface (`web/`) uses **zero external CDNs or frameworks** — it works 100% offline with a crisp monochrome obsidian & warm stone palette and hash routing (`#/page`).

A persistent left navigation rail keeps live stream status, capture state, and packet count visible across every page (plus a subtle dot on **Terminal** whenever Python hooks are active).

---

## Page 1: Capture Workbench (`#/capture`)

Your main Wireshark-style workspace:
- **Control Bar:** Switch between `Live Interface` and `.pcap File Replay`, pick from 19 common BPF presets, type custom BPF expressions with live root-free validation, `Start` / `Stop` / `Clear`, `Pause View` (freezes DOM updates while capture & Python hooks keep running), and `Export JSON`.
- **Packet Stream Table:** Shows `#`, `ID` (`bedcode-id`), `Time`, `Protocol`, `Source`, `Destination`, `Len`, `Summary`, plus quick protocol chips and text search.
  - *Anti-lag design:* Incoming SSE packets batch inside an 80 ms `requestAnimationFrame` queue, cap at `300` rows, and evict old rows incrementally in O(1) (`firstElementChild.remove()`).
- **Draggable Horizontal Splitter:** Drag up/down to give more vertical room to either the packet table or the inspector.
- **Packet Inspector:**
  - Switch between **`.bedins Tree`** (exact recursive hierarchy with guide lines, `bedcode-id`, byte span, source file), **`Rich C Decode`** (compiled `bedcode` fields including Wi-Fi RSN/BSS Load & TLS SNI), and **`Raw JSON`**.
  - **6 Raw Dump Formats:** `Hex + ASCII`, `Binary`, `ASCII Only`, `Decimal`, `Base64`, `C Array`.
  - **Bidirectional Highlighting:** Hover any tree node or field to highlight its exact bytes in the dump — click to pin. Hover any raw byte to inspect its hex/dec/bin/ASCII representation and highlight every matching tree field.

---

## Page 2: Traffic Analytics (`#/analytics`)

Dedicated telemetry view (automatically redraws HiDPI canvases on navigate/resize):
- **6-KPI Grid:** Total Packets, Total Traffic, Packet Rate (`pkt/s`), Throughput (`B/s`), Protocols Seen, Truncated Frames.
- **60-Second Timeline Chart:** Toggle between `pkt/s` and `B/s`.
- **Protocol Distribution Donut + Legend:** Shows packet counts, percentages, and byte volume.
- **Top Talkers & Top Ports:** Ranked bar lists by source address and L4 port.

---

## Page 3: Python 3 Terminal (`#/terminal`)

Full-page embedded CPython 3.14 scripting environment:
- **Upload `.py`** — pick any local Python file (up to 256 KB); uploads raw UTF-8 to `/api/python/upload`, loads it into the editor, and runs it immediately.
- **Download `.py`** — save the current editor contents back to disk.
- **Starter Templates:**
  - *WPA2 EAPOL 4-Way Handshake Logger* (default)
  - *TCP / TLS 443 Watcher*
  - *DNS Query Logger*
  - *HTTP Request Inspector*
  - *Remote TCP / HTTP Forwarder*
- **Editor:** `Tab` inserts 4 spaces, `Ctrl+Enter` runs the script.
- **Collapsible API Reference:** Built-in cheat sheet of `nethat` helpers, `pkt` keys, and `bedcode-id`s.
- **Interactive I/O Console & REPL:** Auto-scrolling output with `>>>` REPL input and `↑`/`↓` command history.

---

## Page 4: Network Interfaces (`#/interfaces`)

- **Discovered Interfaces Table:** Shows every adapter, flags (`UP`, `RUNNING`, `LOOPBACK`), IP addresses, description, and a one-click **`Capture`** button that selects it and jumps to `#/capture`.
- **Create Virtual / Monitor Interface:** Supports:
  - `dummy` (virtual loopback-like adapter)
  - `veth` (paired virtual Ethernet cables)
  - `vlan` (802.1Q tagged interface on a parent NIC)
  - `monitor` (Wi-Fi monitor mode interface — requires `iw` and `sudo`)
  All commands run safely via `fork()` + `execvp()` with strict name/CIDR/MTU/VLAN/channel allow-listing.

---

## Page 5: `.bedins` Rules (`#/rules`)

- **Loader Bar:** Enter any `.bedins` file or folder (default `bedins_lib`) and click **Load & Re-index** to hot-swap the running dissector engine without restarting the server.
- **Searchable Dispatch Index Table:** Filter by `bedcode-id`, protocol, match condition, or source file path.
- **Syntax Quick Reference:** Always handy right beside the table.

---

Next: [10 — CLI & Troubleshooting](10-cli-and-troubleshooting.md)
