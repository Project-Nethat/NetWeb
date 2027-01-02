# `readwire-http` Workbench Complete Guide

**`readwire-http`** (`github.com/readwire/readwire-http`) is the desktop-grade Web Workbench, multi-threaded C11 HTTP/SSE server (`libnethat_server.a`), rootless Alpine Linux PTY bridge, and embedded Python 3 hook engine (`libbedpy.a`). Every view in the UI is zero-build vanilla ES modules (`web/src/`) talking exclusively to the server through the modular REST/SSE drivers in `web/src/drivers/`.

> **Design Principle:** You never have to leave the browser to tune a Wi-Fi channel, inspect a `.trs` bitfield, follow a TCP/802.11 conversation, run a Python packet hook, craft a custom OTA frame, or open an Alpine Linux shell.

---

## 1. Navigation: Menu Bar, Ribbon & Keyboard Shortcuts

The Workbench follows a familiar desktop **Menu Bar + Contextual Ribbon** layout:

- **Top Menu Bar:** `File`, `Capture`, `Edit`, `View`, `Terminal`, `Tools`, `Wiki`. Clicking a menu switches the Ribbon to grouped actions for that context (for example, `File` surfaces **Open (Host)…**, **Upload (Device)…**, **Save (Host)**, **Save As…**, and **Download `.pcap`**).
- **9 Workbench Tabs (`Alt+1`–`Alt+9`):**

| Shortcut | Tab | Primary Purpose |
| :--- | :--- | :--- |
| `Alt+1` | **Capture** | Live/offline capture, BPF filtering, 50-row paging, `.trs` protocol tree, and byte dump. |
| `Alt+2` | **Activities** | High-level classified network events (`activity_engine.js`) with quick jump to Capture. |
| `Alt+3` | **Analytics** | Live packet/byte totals, PPS, protocol breakdown, top talkers, and top ports. |
| `Alt+4` | **Terminal** | Multi-tab rootless Alpine Linux & Host PTY terminals with file upload and packet sync. |
| `Alt+5` | **Interfaces** | Manage host NICs (UP/DOWN, Rename, Wi-Fi Channel) and create virtual `monitor` / `dummy` / `veth` interfaces. |
| `Alt+6` | **Rules** | Browse loaded `.trs` files, inspect the dispatch index, and hot-reload rules from disk. |
| `Alt+7` | **Bedpy** | Multi-instance persistent Python 3 scripting & live packet-hook REPL. |
| `Alt+8` | **Inject** | Zero-hex `.trs` packet builder, MAC Helper, Guardrails, Replies panel, and scheduled TX jobs. |
| `Alt+9` | **Wiki** | Built-in ArchWiki-style searchable encyclopedia for IEEE 802, IP/L4, L7, and Readwire APIs. |

---

## 2. Capture Workbench (`Alt+1`) & Lossless Paging

### Source & BPF Toolbar

- **Source Mode:** Switch between **Live Interface** (`eth0`, `mon0`, etc.) and **`.pcap` File** (server-side path or uploaded from your browser via `File -> Upload (Device)…`).
- **Filter Presets (`Filter Presets…`):** Opens a categorized picker of common BPF expressions (802.11 Management/Beacons/Probes, EAPOL, ARP, DNS, HTTP, TLS) so you do not have to memorize BPF syntax.
- **Live BPF Bar:** Press `Enter` or click **Apply** to compile and apply a BPF filter against the active session's real datalink (`EN10MB` vs `IEEE802_11_RADIO`) and re-filter the current view immediately.

### Live Tail vs. Disk Paging

Rendering 100,000 DOM rows in a browser tab would freeze any UI. Instead, Bedrock streams 100% of captured packets straight to a `.pcap` file on disk while the Capture table shows a crisp **50-row window**:

- **Live Tail:** Auto-scrolls with the newest 50 packets arriving over SSE (`/api/stream`).
- **◀ Prev 50 / Next 50 ▶:** Queries `/api/packets/page?offset=...&limit=50` so you can browse any part of a multi-gigabyte capture with zero UI lag.

### Three-Tab Inspector & Byte Dump

Clicking any packet updates two synchronized panes:

1. **Inspector (`bedins` / `c` / `json`):**
   - **`.trs` Tree:** Interactive nested tree from `bedins_parse_to_json()` with layman `short`/`long`/`hint` descriptions. Hovering or clicking a field highlights its exact byte span in the byte dump!
   - **C Decode:** Fast flat summary from `bedcode.h`.
   - **JSON:** Raw JSON representation for copying into scripts.
2. **Frame Bytes (`Hex` / `Bin` / `ASCII`):** Switchable via the Ribbon (`Edit` or `Capture` tab) to inspect raw bytes in hexadecimal, binary bitstreams, or printable ASCII.

---

## 3. Context Menus: Deep Investigation in One Right-Click

Right-clicking any row in the **Capture** table (or any node in the `.trs` tree) opens a rich context menu:

- **Follow Conversation:** Opens a dedicated conversation modal showing all packets exchanged between `src` and `dst` (fetched from `/api/capture/conversation`) alongside an interactive **Data Sent Over Time** SVG graph.
  - Right-click the SVG graph to switch between **5 chart modes**, **Pause/Play** live updates, **drag along the X-axis** to zoom into a microsecond burst, or open the **Bigger Dialogue** view.
- **Packet Specific Actions:** Automatically appears when the packet's `.trs` rule defines an `action` (e.g., `Probe Req -> Probe Resp`, `ARP Req -> ARP Reply`, `TCP -> RST / SYN+ACK`). Selecting it opens **Inject** pre-populated with peer addresses swapped and protocol defaults intact.
- **Translate Unencrypted Data:** Scans the packet for printable ASCII/UTF-8 strings and 802.11 Supported Rates, decoding them cleanly while flagging encrypted or high-entropy payloads.
- **Edit & Send:** Loads the captured packet directly into the **Inject** builder and automatically recalculates TX Radiotap headers so you can tweak a single field and re-transmit.
- **Copy Summary / Copy JSON:** Copies the packet's summary line or full JSON object to your clipboard.

---

## 4. Interfaces Workbench (`Alt+5`)

Before capturing Wi-Fi management frames or custom OTA protocols, you need a clean monitor interface:

- **Physical NICs:** Toggle **UP / DOWN**, **Rename** interfaces, or set the **Wi-Fi Channel** (`1–14` on 2.4 GHz, `36–165` on 5 GHz) for monitor interfaces.
- **Virtual Interfaces:** Create and delete `monitor` (e.g., `mon0` attached to `phy0`), `dummy` (isolated loopback-like L2 testing), and `veth` (paired virtual Ethernet cables for local testing without hardware).

> **Wi-Fi Tip:** If `wlp1s0` and `mon0` share the same `phy0` radio, bring `wlp1s0` **DOWN** in the **Interfaces** tab so NetworkManager cannot hop channels behind your back while you capture or inject on `mon0`.

---

## 5. Inject Workbench (`Alt+8`)

The **Inject** tab turns every `.trs` `builder { ... }` block into a zero-hex packet synthesizer and scheduler:

- **Multi-Tab Jobs:** Keep multiple packet templates open side-by-side (for example, a Beacon broadcaster in Tab 1 and an ARP Responder in Tab 2).
- **Smart Controls:** `flags` render as interactive checkbox grids; `enum` renders as labeled dropdowns; `tlv` fields render as clean text/number inputs without manual length math.
- **MAC Helper Dropdown (`▾`):** Present on every MAC address input in both **Inject** and **Filter Presets**. It lists captured Access Points (with Beacon SSID and channel) and Stations; right-click any entry for **Show Basic Information** or **Follow Conversation**.
- **Guardrail Strip:** Real-time pre-flight validator (`packet_validator.js`) that warns you about common mistakes (for example, sending a Beacon at `1000 ms` instead of `100 ms`, using a truncated Country IE, or targeting a `DOWN` interface) and offers one-click **Fix** buttons.
- **Dynamic `{var}` Arrays:** Put `{mac}` or `{seq}` in any field and define cycling value lists or ranges in the Variables table to fuzz or sweep across channels/MACs automatically.
- **Inject Replies Panel:** When crafting request-type frames—specifically **Probe Request (`5020`)**, **RTS (`5040`)**, **Authentication (`5030`)**, **Association Request (`5033`)**, **ARP (`1010` op=1)**, **ICMP Echo (`3020` type=8)**, or **TCP/UDP (`3000`/`3010`)**—a live **Replies** panel below the builder automatically filters and displays matching peer responses (`Probe Response 5021`, `CTS 5041`, `Assoc Response 5034`, `ARP Reply`, `ICMP Echo Reply`, etc.).

---

## 6. Bedpy (`Alt+7`) & Alpine Terminal (`Alt+4`)

### Bedpy Multi-Instance Python Runtime (`Alt+7`)

- Create multiple isolated Python 3 interpreter instances, rename tabs, load `.py` scripts from disk or editor, execute REPL snippets, and stop/clear consoles independently.
- Ideal for stateful protocol responders (e.g., `scripts/eapol_handshake_logger.py` or `scripts/wifi_beacon_eapol_correlator.py`).

### Rootless Alpine Linux Terminal (`Alt+4`)

- Click **Bootstrap Alpine** once to initialize a lightweight Alpine Linux rootfs, then open as many **New Alpine** (or **New Host**) PTY tabs as you need.
- **Upload File…:** Push scripts or `.pcap` files straight into the Alpine filesystem.
- **Sync Packets:** Exports the latest captured packets to `/readwire/packets/latest.json` inside the Alpine environment so standard Linux CLI tools (`jq`, `python3`, `awk`) can process live traffic immediately.

---

## 7. Automating Workbench Workflows via C, Python, JS & curl

Everything you click in the Workbench is backed by public APIs:

### C: Bridge Capture & Synthesis (`nethat_bridge.h`)

```c
#include "nethat_bridge.h"

void reply_to_probe(const bedins_engine_t *eng, bedrock_session_t *sess, const char *client_mac) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedins_kv_t kvs[] = {
        { "addr1", client_mac },
        { "addr2", "02:ca:fe:ba:be:01" },
        { "addr3", "02:ca:fe:ba:be:01" },
        { "ssid",  "Readwire_Lab" },
    };
    size_t sent = 0;
    nethat_bridge_build_and_send(eng, sess, 5021, kvs, 4, &sent, err, sizeof(err));
}
```

### Python: Automate Bedpy & Capture (`nethat_sdk.py`)

```python
import nethat_sdk as rw

# Create a named Bedpy instance and run a quick check
inst = rw.bedpy_instances()
print("Bedpy instances:", inst)
res = rw.bedpy_exec(0, "print('Hello from Bedpy!')")
print(res)
```

### JavaScript: Sync Packets to Alpine & Subscribe to SSE

```js
import { createHttpDriver } from './drivers/http.js';
import { createTerminalDriver } from './drivers/terminal_driver.js';
import { createStreamDriver } from './drivers/stream_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const term = createTerminalDriver(http, 'http://127.0.0.1:8080');
const stream = createStreamDriver('http://127.0.0.1:8080');

await term.syncPackets(); // writes /readwire/packets/latest.json
stream.connect({
  onPacket: (pkt) => console.log('Live packet:', pkt.id, pkt.summary),
});
```

### curl: Sync Packets & Query Conversation History

```bash
# Export latest packets into Alpine's /readwire/packets/latest.json
curl -s -X POST http://127.0.0.1:8080/api/terminal/sync-packets -H "Content-Type: application/json" -d '{}' | jq .

# Query all packets between two MAC addresses (Follow Conversation)
curl -s "http://127.0.0.1:8080/api/capture/conversation?a=02:ca:fe:ba:be:01&b=ff:ff:ff:ff:ff:ff&limit=100" | jq .
```

---

## 8. Activities (`Alt+2`), Analytics (`Alt+3`), Rules (`Alt+6`) & Wiki (`Alt+9`)

### Activities (`Alt+2`)

While the **Capture** view shows every raw frame, **Activities** (`activity_engine.js`) distills raw traffic into high-level network events—such as APs discovered via Beacons, Probe sweeps, Authentication/Association handshakes, EAPOL 4-Way Handshakes, ARP discoveries, and DNS queries—so you can spot what happened on a busy channel in seconds.

### Analytics (`Alt+3`)

Provides real-time telemetry powered by `GET /api/stats` and SSE `stats` events:
- **Total Packets & Total Bytes** across the session
- **Packets Per Second (PPS)** live rate
- **Protocol Distribution** (Ethernet, 802.11, IPv4, TCP, UDP, DNS, etc.)
- **Top Talkers** (most active source/destination MACs and IPs)
- **Top Ports** (most active TCP/UDP service ports)

### Rules (`Alt+6`)

Displays every loaded `.trs` file in `trs_lib/`, the total indexed protocol count, and a live table of registered `.trs` rules. Use **Reload Rules** in the Ribbon after editing any `.trs` file on disk to hot-swap the dispatch index without restarting the server.

### Wiki (`Alt+9`)

An offline-first, ArchWiki-style Markdown reader (`wiki_view.js`) backed by `/wiki/wiki_manifest.json`. Type any keyword (`beacon`, `radiotap`, `bedrock_open`, `custom`, `eapol`, `bpf`) into the filter bar to jump straight to the matching protocol or API reference.

---

## 9. Recommended End-to-End Lab Workflow

Here is how the pieces fit together during a typical wireless or protocol-analysis session:

1. **Prepare Interface (`Alt+5`):** Bring `wlp1s0` **DOWN**, create or select `mon0`, and tune it to your target channel (e.g., Channel `6`).
2. **Start Capture (`Alt+1`):** Select `mon0`, pick a preset from **Filter Presets…** (or leave BPF blank), and click **Start**.
3. **Inspect & Follow:** Click any packet to explore its `.trs` tree and highlighted hex bytes. Right-click a row and choose **Follow Conversation** to watch the **Data Sent Over Time** SVG graph, or choose **Translate Unencrypted Data** to extract readable strings.
4. **Craft & Reply (`Alt+8`):** Right-click a Probe Request or ARP Request and pick **Packet Specific Actions** (or **Edit & Send**). Watch the **Replies** panel below the builder light up as peers respond in real time.
5. **Script & Automate (`Alt+7` / `Alt+4`):** Drop into **Bedpy** to run a Python packet hook, or open an **Alpine Terminal**, click **Sync Packets**, and slice `/readwire/packets/latest.json` with `jq`.

---

## 10. Quick Reference: Keyboard Shortcuts & Ribbon Menus

| Shortcut / Menu | Action |
| :--- | :--- |
| `Alt+1` – `Alt+9` | Switch directly between **Capture**, **Activities**, **Analytics**, **Terminal**, **Interfaces**, **Rules**, **Bedpy**, **Inject**, and **Wiki**. |
| `File` Menu | Open host `.pcap`, upload device `.pcap`, save/download `.pcap`, start/stop/clear capture. |
| `Capture` Menu | Start/stop/clear, switch Inspector (`.trs` Tree / C Decode / JSON), switch Byte Format (`Hex` / `Bin` / `ASCII`), Follow Conversation, Edit & Send. |
| `Edit` Menu | Packet actions (Follow Conversation, Edit & Send, Copy Summary, Copy JSON) and Byte Format toggles. |
| `View` Menu | Jump to any of the 9 Workbench views. |
| `Terminal` Menu | Bootstrap Alpine, start Alpine/Host PTY, stop active PTY, Paste Text, Upload File, Sync Packets. |
| `Tools` Menu | Open Interfaces, Rules Tree, Reload `.trs`, Bedpy Console, Packet Injector, or Refresh All. |
| `Wiki` Menu | Jump to Quick Start, Wi-Fi & Radiotap, Beacons & Probes, BPF Filters, Trail (`.trs`), or Custom OTA. |
