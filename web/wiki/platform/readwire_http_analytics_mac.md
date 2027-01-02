# `readwire-http` Analytics, Conversations, Activities & MAC Directory Guide

Beyond raw packet tables, `readwire-http` includes a suite of analytical and identity-tracking tools designed to answer higher-level questions immediately: *Who is talking to whom? How many bytes moved during that burst? Is that MAC address an Access Point or a phone? What actually happened on this Wi-Fi channel over the last minute?*

This guide covers the **Follow Conversation** modal (`conversation_modal.js`), the interactive **SVG Traffic Graph** (`traffic_graph.js`, `traffic_graph_svg.js`), the **Network Activities** semantic log (`activity_engine.js`, `activities_view.js`), the **Analytics** dashboard (`analytics_view.js`), and the **Live MAC Directory & Picker** (`mac_directory.js`, `mac_picker.js`, `mac_info_modal.js`).

---

## 1. Follow Conversation Modal (`conversation_modal.js`)

Right-clicking any packet row in **Capture** (or in the **Inject Replies** panel) and choosing **Follow Conversation** opens `openConversationModal()` for endpoints `addrA` and `addrB`.

### Full-History Retrieval & Live Follow

Unlike the 50-row **Capture** live tail, the Conversation modal queries `drivers.capture.getConversation(addrA, addrB, 300)` (`GET /api/capture/conversation?a=...&b=...&limit=300`), pulling matching packets starting from **Packet #1** of the session up to the latest captured frame. The modal opens at `width: min(900px, 95vw)` with a `360px` scrollable packet table below the interactive graph, a **Refresh** button for manual snapshots, and `Escape` / backdrop-click dismissal.

- **Direction Chips:** Each row compares `p.src` against `addrA` (case-insensitively) and renders either a green `A → B` (`ok`) chip or a blue `B → A` (`info`) chip.
- **Live Follow Toggle:** When the **Live Follow** checkbox in the modal header is checked and a capture is running (`store.getState().capture?.running`), a `1200 ms` timer automatically refreshes both the packet table and the embedded traffic graph.
- **Click-to-Inspect:** Clicking any row in the conversation table selects that packet (`onSelectPacket(p)`), switches the Workbench back to **Capture**, and closes the modal so you can inspect its `.trs` tree and raw bytes immediately.
- **Single-Endpoint Mode:** When invoked from the MAC Helper with `addrB = ''`, the modal header switches to `Traffic for Endpoint: <addrA>` (`addrB ? Conversation: ... : Traffic for Endpoint: ...`) and displays all frames involving that MAC.

---

## 2. Interactive SVG Traffic Graph (`traffic_graph.js` & `traffic_graph_svg.js`)

Embedded at the top of the **Follow Conversation** modal is `createInteractiveTrafficGraph()`, a zero-dependency SVG time-series component rendered by `renderTrafficSvgBody()`.

### Five Visualization Modes (`GRAPH_MODES`)

Right-click anywhere on the graph (or use the toolbar inside **Bigger Dialogue**) to switch between five chart types:

| Mode ID | Label | Visual Encoding | Best Used For |
| :--- | :--- | :--- | :--- |
| **`stacked-bars`** | **Stacked Bytes (Bars)** | Vertical bars per time bin with `A→B` (`#38bdf8` sky blue) on bottom and `B→A` (`#34d399` emerald) stacked on top. | Default view; spotting asymmetric request/response bursts. |
| **`line-area`** | **Continuous Line & Area** | Smooth polylines for `A→B` and `B→A` with translucent polygon fills and interactive hover `<circle>` dots. | Comparing continuous throughput trends between two peers. |
| **`cumulative`** | **Cumulative Data Sent** | Running byte totals (`cumA`, `cumB`) over the conversation window. | Measuring total upload vs. download volume over a session. |
| **`packet-rate`** | **Packet Rate (pkts/bin)** | Violet (`#a78bfa`) bars plotting `b.count` regardless of frame size. | Detecting high-PPS control/beacon floods or small-packet scans. |
| **`direction-split`** | **Direction Split (A→B vs B→A)** | Butterfly chart with a center baseline: `A→B` bars grow upward, `B→A` bars grow downward. | Isolating simultaneous bidirectional traffic without stacking. |

Every bar and vertex includes an SVG `<title>` tooltip showing the exact time slice (`t0s–t1s`), packet count, and directional byte counts.

### Time Binning, X-Axis Drag-to-Zoom & Bigger Dialogue

`computeSeries()` buckets packets between `winStart` and `winEnd` into `Math.min(state.bins, Math.max(8, zoomedPkts.length))` bins (with `state.bins` defaulting to `32` and configurable to `16`, `32`, or `64` bins).

- **X-Axis Drag-to-Zoom:** Left-click and drag horizontally across the SVG plot to draw a translucent selection box (`.zoom-sel`). Releasing after at least `10 px` converts the pixel range into microsecond timestamps (`zoomStartUs`..`zoomEndUs`) and re-bins only the packets inside that slice. Double-click the graph (or click **Reset Zoom**) to restore the full time span.
- **Pause / Play Live:** Right-clicking and choosing **Pause Live Visualization** freezes the graph (`PAUSED` amber chip) so incoming packets do not shift the X-axis while you examine a spike.
- **Open in Bigger Dialogue (`Expand ⤢`):** Opens a `1120px`-wide modal (`height: 360px`) with dedicated **Visualization**, **Resolution (`16`/`32`/`64` bins)**, **Pause/Play**, and **Reset X-Zoom** controls, synchronized every `1000 ms` with the parent conversation.
- **Copy Graph Summary:** Copies a single-line summary (`Conversation A <-> B: Total X (A->B Y, B->A Z), N pkts over Ts`) to the clipboard.

---

## 3. Semantic Network Activities (`activity_engine.js` & `activities_view.js`, `Alt+2`)

Raw packet captures on a busy wireless channel can contain thousands of repetitive Beacons, Null Data frames, and ACKs. The **Activities** tab (`Alt+2`) distills those raw frames into human-meaningful connection and state events via `classifyPacketActivity(pkt)` in `web/src/core/activity_engine.js`.

### Activity Classification Table

| Match (`bedcode_id` / `protocol`) | Activity Kind | Badge | Meaning |
| :--- | :--- | :--- | :--- |
| `5070` / `QOS` | **Connected** | `ok` | Exchanging QoS Data (active Wi-Fi connection). |
| `5060` / `NULL` | **Power State** | `info` | Wi-Fi sleep/wake Null Data signal. |
| `5030` / `WIFI_AUTH` | **Authenticating** | `warn` | 802.11 Authentication exchange. |
| `5033`, `5034` / `ASSOC` | **Associating** | `warn` | 802.11 Association handshake. |
| `5031`, `5032` / `DEAUTH`, `DISASSOC` | **Disconnected** | `err` | 802.11 Deauthentication / Disassociation. |
| `5020`, `5021` / `PROBE` | **SSID Probing** | `info` | Wi-Fi Probe Request / Response. |
| `5010` / `BEACON` | **AP Advertising** | `info` | Broadcasting Wi-Fi Beacon. |
| `4000`, `4010` / `EAPOL` | **WPA Handshake** | `warn` | EAPOL 4-Way Key Exchange. |
| `1010` / `ARP` | **MAC Resolution** | `info` | ARP address lookup/reply. |
| `7020` / `DHCP` | **IP Lease (DHCP)** | `info` | DHCP address assignment. |
| `7000`, `7030` / `DNS`, `MDNS` | **Name Lookup** | `info` | DNS / mDNS query. |
| `3000` / `TCP` | **TCP Session** | `ok` / `err` | TCP connection activity (`err` when summary contains `RST`). |
| `7050` / `TLS` | **Encrypted TLS** | `ok` | TLS encrypted session. |
| `7040` / `HTTP` | **Web Traffic** | `info` | HTTP request/response. |
| `3020`, `3040` / `ICMP` | **Diagnostics** | `info` | ICMP ping/control. |

### Coalescing, Filtering & Evidentiary Inspection

In `main.js`, `flushPendingPackets()` coalesces consecutive activities that share the same `kind` and `actor` by incrementing `count` and updating `ts_us` and `packet`, keeping up to `250` distinct activity entries in `store.activities`.

In `activities_view.js`:
- **Live Filter Bar:** Filter by activity kind, actor MAC/IP, detail text, or protocol (e.g., `Connected`, `Authenticating`, or a MAC address).
- **Reverse-Chronological Log (up to 150 rows):** Shows `Time`, `Activity` chip, `Endpoints`, `Meaning`, a **`Pkt #<id>`** jump button (which selects the packet and switches to **Capture**), and **`Hits`** (`count×`).
- **Evidentiary Packet Details:** Clicking any activity row populates the bottom JSON pane with the exact `packet_id`, `protocol`, `summary`, and `fields` that proved the event.

---

## 4. Analytics Dashboard (`analytics_view.js`, `Alt+3`)

The **Analytics** tab (`Alt+3`) provides real-time session telemetry driven by `store.stats` (updated via `GET /api/stats` and SSE `stats` events).

### KPI Cards & Horizontal Bar Breakdowns

- **Four KPI Cards:** **Total Packets**, **Total Bytes** (`formatBytes`), **Throughput** (`pps` in packets/sec), and **Active Protocols** (count of distinct protocols observed).
- **Three Breakdown Panes (up to 24 items each):**
  1. **Protocols:** Packet counts per decoded protocol (`name` / `count`).
  2. **Top Talkers:** Most active source/destination addresses (`addr` / `count`).
  3. **Top Ports:** Most active `proto:port` pairs (`TCP:443`, `UDP:53`, etc.).
- **Pause / Play Live Graphs:** Both the toolbar button (`⏸ Pause Live Graphs` / `▶ Play Live Graphs`) and the right-click context menu toggle `livePaused`. While paused, `analytics_view.js` caches `lastStatsSnapshot` and immediately applies it when you resume.

---

## 5. Live MAC Directory (`mac_directory.js`)

Reading raw hex MAC addresses like `28:b3:71:2c:59:28` in a busy capture is slow and error-prone. `buildMacDirectory(packets)` in `web/src/core/mac_directory.js` scans captured packets in memory to build a sorted directory of every non-broadcast MAC address (`ff:ff:ff:ff:ff:ff` is excluded).

### Role Inference & 802.11 Enrichment

For each discovered MAC, `buildMacDirectory()` tracks `packets`, `bytes`, `firstTs`, `lastTs`, and a `peers` frequency map (computing `topPeer`), then enriches the entry from `.bedins_tree` fields and `summary` strings:

- **Access Point (`role: 'AP'`):** Triggered by Beacons (`5010`) or Probe Responses (`5021`). Extracts advertised `ssidList`, `bssid`, `channel` (`ds_channel` or `ch N`), `beaconInterval`, `capabilities`, `signalDbm` (`-XX dBm`), `security`, and `beaconCount`.
- **Client Station (`role: 'Client'`):** Triggered by Probe Requests (`5020`) or Association Requests (`5033`). Extracts `probedList` (excluding `<broadcast>`) and `probeReqCount`.
- **Peer (`role: 'Peer'`):** Default role for Ethernet/IP-only MACs that have not sent Wi-Fi management frames.

Entries are sorted with **Access Points first**, then by **packet count descending**.

### IEEE 802 Address Bit Decoding (`describeMacFlags`)

`describeMacFlags(mac)` inspects the least-significant bits of the first octet:
- **Bit 0 (`0x01`):** `Unicast` vs. `Multicast` (or `Broadcast` for `ff:ff:ff:ff:ff:ff`).
- **Bit 1 (`0x02`):** `Universal (OUI)` (factory-burned hardware address) vs. `Locally Administered / Randomized` (modern phone Wi-Fi privacy MACs or lab-spoofed `02:...` addresses).

---

## 6. MAC Helper Dropdown (`mac_picker.js`) & Device Info Modal (`mac_info_modal.js`)

`createMacInput()` in `web/src/core/mac_picker.js` wraps a standard monospace `<input>` (which still accepts manual MACs or `{var}` templates) with a `▾` picker button. It is embedded in every `type: 'mac'` field in **Inject** and every `mac`/`bssid` parameter in **Filter Presets…**.

### Using the MAC Helper Dropdown

Clicking `▾` opens a searchable floating directory (`Captured MACs (N)`) showing each device's **Role chip** (`AP` / `Client` / `Peer`), **MAC address**, **primary SSID** (or `probes: <ssid>`), **channel**, and **packet count**:
- **Left-click** any row to fill the input and close the dropdown.
- **Right-click** any row to open a context menu with:
  - `Select <mac>`
  - `Show Basic Information` → opens `openMacInfoModal()`
  - `Follow Conversation` → opens `openConversationModal()` for that MAC
  - `Follow Conversation with <topPeer>` → opens the 2-way conversation with its busiest peer
  - `Copy MAC Address`

### Device Information Modal (`mac_info_modal.js`)

`openMacInfoModal({ entry, commands })` presents a clean summary card for any selected MAC:
- **Header Chips:** MAC address, Role (`Access Point (AP)`, `Client (Station)`, or `Network Peer`), and IEEE flags (`Unicast`, `Universal (OUI)` or `Locally Administered / Randomized`).
- **Traffic & Activity Summary:** Packets Seen, Total Bytes, First Seen, Last Seen, and Top Peer MAC.
- **Role-Specific Section:**
  - For **APs:** Advertised SSID(s), BSSID, Channel, Security / Cipher, Beacon Interval (`TU`), Capabilities, Last Signal, and Beacons Observed.
  - For **Clients:** Probe Requests Sent and Probed SSIDs.
- **Quick Pivot:** Includes a **Follow Conversation** button in the modal footer to jump straight into the conversation timeline for that device.

---

## 7. Step-by-Step Investigation Workflow

1. **Spot High-Level Events (`Alt+2`):** Open **Activities** while capturing on `mon0`. Filter for `Authenticating` or `WPA Handshake` to see which station is joining which AP, then click `Pkt #<id>` to inspect the exact frame.
2. **Identify Devices (`Alt+8` or `Filter Presets…`):** Click any MAC input's `▾` button, right-click an AP or Client, and choose **Show Basic Information** to check whether the client is using a randomized MAC and which SSIDs it has probed.
3. **Analyze Burst Traffic:** From **Capture** (`Alt+1`) or the MAC Helper, click **Follow Conversation**, switch the SVG graph to **Direction Split** or **Line & Area**, drag along the X-axis to zoom into a 200 ms handshake window, and click **Expand ⤢** for a full-screen view.

---

## 8. SVG Geometry, Coordinate Mapping & Graph Context Menu

### Plot Geometry (`traffic_graph.js` & `traffic_graph_svg.js`)

`createInteractiveTrafficGraph()` renders a responsive `<svg viewBox="0 0 820 H">` element with fixed internal padding (`padL = 8`, `padR = 8`, `padT = 10`, `padB = 20`, `plotW = 804`, `plotH = H - 30`). Bar widths in `stacked-bars`, `packet-rate`, and `direction-split` are computed dynamically as `Math.max(4, Math.min(28, step - 3))` where `step = plotW / s.binCount`, ensuring bars remain crisp whether you choose `16`, `32`, or `64` bins.

For X-axis drag-to-zoom, `toSvgX(clientX)` maps mouse events from screen pixels into the `820`-unit SVG coordinate space:

```js
Math.max(padL, Math.min(W - padR, ((clientX - rect.left) / rect.width) * W))
```

When you release the mouse after dragging at least `10` SVG units, the normalized fractions `f0 = (x0 - padL) / plotW` and `f1 = (x1 - padL) / plotW` are converted into microsecond bounds (`zoomStartUs` and `zoomEndUs`) relative to `s.winStart` and `s.spanUs`.

### Graph Right-Click Context Menu Reference

| Menu Item | Action |
| :--- | :--- |
| **Pause / Play Live Visualization** | Toggles `state.paused`; when paused, `setPackets()` ignores incoming live updates unless `force = true`. |
| **Open in Bigger Dialogue** | Launches the `1120px`-wide expanded modal with toolbar controls for mode, resolution, pause/play, and zoom reset. |
| **Visualization Type** | Submenu listing all 5 `GRAPH_MODES` with a `✓` marker on the active mode. |
| **Time Resolution** | Submenu switching `state.bins` between `16`, `32`, and `64` time bins. |
| **Reset X-Axis Zoom** | Clears `zoomStartUs` and `zoomEndUs` (disabled when not zoomed). |
| **Copy Graph Summary** | Copies total bytes, `A→B` bytes, `B→A` bytes, packet count, and duration to clipboard. |

---

## 9. How `mac_directory.js` & `mac_picker.js` Handle Live Updates and Menus

### Metadata Extraction in `buildMacDirectory()`

In addition to reading structured `.bedins_tree` fields (`ssid`, `ds_channel`, `beacon_interval`, `capabilities`, `addr3`), `buildMacDirectory(packets)` parses hints from the C decoder's `summary` string when a `.trs` field is absent:
- Channel numbers matching `/ch\s+(\d+)/i`
- Signal strength matching `/(-\d+\s*dBm)/i`
- Security suite tags at the end of Beacon/Probe Response summaries (e.g., `WPA2-PSK`, `Open`)

For each entry, `primaryName` resolves to `ssidList[0]` for Access Points or `probes: <probedList[0]>` for Client Stations that have sent Probe Requests.

### Popup Lifecycle in `createMacInput()`

When you click `▾` next to a MAC input, `openPopup()` positions `.popup-menu` below the input (clamped within `window.innerWidth` and `window.innerHeight`) and attaches `mousedown` and `keydown` (`Escape`) listeners. Importantly, `onDocMouseDown` checks `if (e.target.closest?.('.popup-menu')) return;` so right-clicking a MAC row to open **Show Basic Information** or **Follow Conversation** does not prematurely destroy the context menu before your click registers.

---

## 10. Troubleshooting Workflow: Auditing Randomized Client MACs

Modern phones and laptops randomize their MAC address per SSID or per scan. Using **Activities**, **MAC Directory**, and **Device Information** together makes them easy to spot:

1. Open **Capture** (`Alt+1`) on `mon0` and let Probe Requests accumulate for 10–15 seconds.
2. Open **Filter Presets…** (or **Inject** `Alt+8`), click any `▾` MAC Helper button, and scan the list of **Client** rows.
3. Right-click a Client MAC and choose **Show Basic Information**. Look at the IEEE address chips at the top:
   - **`Locally Administered / Randomized`** indicates bit 1 (`0x02`) of the first octet is set—typical of iOS/Android/Windows MAC randomization or lab-generated `02:...` addresses.
   - **`Universal (OUI)`** indicates a factory-assigned hardware OUI.
4. Check **Probed SSIDs** in the **Client Station Details** card to see which network names that randomized MAC is actively searching for, then click **Follow Conversation** in the modal footer to trace its full Probe/Auth/Assoc timeline.

---

## 11. Interpreting Analytics & Activities Together

While **Analytics** (`Alt+3`) gives you aggregate counts and **Activities** (`Alt+2`) gives you chronological state transitions, combining the two reveals patterns that neither view shows alone:

- **High PPS with Low Protocol Diversity:** If **Throughput** spikes in **Analytics** while **Protocols** is dominated by a single entry (such as `BEACON` or `PROBE_REQ`), switch to **Activities** (`Alt+2`) and filter by `SSID Probing` or `AP Advertising`. You will immediately see whether a single client MAC is sweeping dozens of probes per second (`count×` climbing rapidly) or whether multiple APs are beaconing on the channel.
- **Spotting Connection Drops During Bulk Transfers:** In **Analytics**, look at **Top Talkers** to identify the busiest endpoint pair, then open **Follow Conversation** for that pair from **Capture** (`Alt+1`). Switch the SVG graph to **Packet Rate (pkts/bin)** and compare it against **Activities** filtered for `Disconnected` (`5031`/`5032`) or `TCP Session` (`RST`). Any sudden drop to zero in the SVG timeline aligned with a `Disconnected` chip pinpoints the exact frame that tore down the link.
- **Exporting for Offline Scripting:** Remember that **Sync Packets** in the **Terminal** ribbon (`Alt+4`) writes `/nethat/packets/latest.json` inside Alpine, so any MAC address or top talker you discover in **Analytics** or the **MAC Directory** can be queried directly with `jq` or Python without leaving the Workbench.
