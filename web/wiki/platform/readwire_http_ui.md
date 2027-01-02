# `readwire-http` Workbench Complete Guide

**`readwire-http`** (`github.com/readwire/readwire-http`) is the desktop-grade Web Workbench, multi-threaded C11 HTTP/SSE server (`libnethat_server.a`), rootless Alpine Linux PTY bridge, and embedded Python 3 hook engine (`libbedpy.a`). Every view in the UI is built from zero-build vanilla ES modules under `web/src/`, communicating exclusively with the backend through modular REST and Server-Sent Events (SSE) drivers in `web/src/drivers/`.

> **Design Principle:** You never have to leave the browser to tune a Wi-Fi channel, inspect a `.trs` bitfield, follow a TCP or 802.11 conversation, run a Python packet hook, craft a custom OTA frame, or open an Alpine Linux shell.

---

## 1. Workbench Architecture & Entry Point (`main.js`)

Unlike bundler-heavy single-page applications, the Readwire Workbench loads directly as native browser ES modules starting at `web/src/main.js`. There is no Webpack, Vite, or transpilation step: editing a module and refreshing the browser immediately reflects your changes.

At startup, `main.js` instantiates and wires together six foundational subsystems:

1. **HTTP & Domain Drivers (`web/src/drivers/`):**
   - `createHttpDriver('')` provides the shared JSON `get` / `post` transport.
   - `createCaptureDriver(http)` wraps `/api/interfaces`, `/api/filters/presets`, `/api/status`, `/api/stats`, `/api/packets/page`, `/api/capture/conversation`, and `/api/capture/{start,stop,filter,clear,save,upload,download}`.
   - `createStreamDriver('')` manages the persistent `EventSource` SSE connection (`/api/stream`) for live packets, stats, status, and clear events.
   - `createRulesDriver(http)`, `createBedpyDriver(http)`, `createTerminalDriver(http, '')`, and `createInjectDriver(http)` isolate each workbench domain behind clean async methods.
2. **Reactive Store (`core/store.js`):** Holds the single source of truth for all views, ribbon states, and telemetry.
3. **Command Registry (`core/commands.js`):** Maps string command IDs (such as `capture.start` or `packet.editAndSend`) to handlers, enablement predicates, and keyboard shortcuts.
4. **Context Menu Manager (`shell/context_menu.js`):** Provides a single shared floating popup/submenu engine with viewport collision detection and keyboard navigation.
5. **Views (`web/src/views/`):** All nine Workbench views are instantiated once at boot (`captureView`, `activitiesView`, `analyticsView`, `terminalView`, `interfacesView`, `rulesView`, `pythonView`, `injectView`, `wikiView`) so their DOM state, scroll positions, and form inputs persist when you switch tabs.
6. **App Shell (`shell/app_shell.js`):** Mounts the four-zone desktop frame, binds hash routing, and dispatches `onShow` / `onHide` lifecycle hooks.

After mounting the shell, `main.js` attaches global keyboard shortcuts (`attachShortcuts`), connects the SSE stream, runs `refreshAll()` (fetching interfaces, filter presets, capture status, stats, `.trs` rules, terminal status, and injector schemas in parallel via `Promise.all`), and starts `pollTerminalStatus()`.

---

## 2. Four-Zone App Shell (`app_shell.js` & `alert_bar.js`)

`createAppShell()` in `web/src/shell/app_shell.js` organizes the browser viewport into a fixed, non-scrolling desktop frame:

| Zone | Element / Module | Height | Responsibility |
| :--- | :--- | :--- | :--- |
| **1. Top Menu Bar** | `shell/menu_bar.js` | `~30px` | Office-style top menus (`File`, `Capture`, `Edit`, `View`, `Terminal`, `Tools`, `Wiki`), live stream badge, and active view indicator. |
| **2. Contextual Ribbon** | `shell/ribbon.js` | `~58px` | Top-level view tabs (`Alt+1`–`Alt+9`) plus divider-separated action groups for the active menu or view. |
| **3. Alert Bar & Workspace** | `shell/alert_bar.js` + `<main class="workspace">` | `flex-grow` | Dismissible status/error banner above the multi-view container where each view lives in its own `<section class="workspace-view">`. |
| **4. Bottom Status Bar** | `shell/status_bar.js` | `~26px` | Micro-telemetry: SSE connection dot, capture state, active source, packet/byte counters, Alpine state, and active view. |

### View Persistence & Lifecycle Hooks

Each of the nine views is wrapped in `<section class="workspace-view" data-view="<id>">` inside `<main class="workspace">`. Switching views toggles the `.active` CSS class rather than destroying and recreating DOM nodes. This means you can start a capture, switch to **Inject** to craft a frame, jump to **Terminal** to run `jq`, and return to **Capture** without losing your selected packet or filter text.

To avoid wasted background work, `syncActiveView(state)` invokes `views[currentView]?.onHide()` on the outgoing view and `views[next]?.onShow?.()` on the incoming view. For example, `inject_view.js` uses `onShow` to start its 800 ms job-status polling timer and `onHide` to clear it when you leave the **Inject** tab.

### Hash Routing

`app_shell.js` synchronizes `store.getState().activeView` with `window.location.hash` using `#/<view>` routes (such as `#/capture`, `#/inject`, or `#/wiki`). Both `hashchange` events and initial page loads are parsed safely: any unknown route falls back to `'capture'`.

### Dismissible Alert Bar (`alert_bar.js`)

Between the Ribbon and the Workspace sits `createAlertBar({ store })`. Whenever any command or view sets `store.setState({ alert: { kind: 'ok' | 'err', text: '...' } })`, the bar reveals itself with `role="alert"` and the appropriate severity styling. Clicking the `×` button clears `alert: null` in the store and hides the banner again.

---

## 3. Top Menu Bar (`menu_bar.js` & `config/menus.js`)

`createMenuBar()` renders the seven top-level triggers defined in `web/src/config/menus.js`:

- `File` (`id: 'file'`)
- `Capture` (`id: 'capture'`)
- `Edit` (`id: 'edit'`)
- `View` (`id: 'view'`)
- `Terminal` (`id: 'terminal'`)
- `Tools` (`id: 'tools'`)
- `Wiki` (`id: 'wiki'`)

Clicking any menu trigger sets `store.setState({ ribbonGroup: m.id })`, which immediately swaps the Ribbon below it to display that menu's grouped commands without changing your active workspace tab. When `ribbonGroup` is empty (`''`, such as after clicking a Ribbon tab or pressing `Alt+1`–`Alt+9`), the Menu Bar highlights the contextual default: `'terminal'` when viewing Terminal, `'wiki'` when viewing Wiki, and `'capture'` for other views.

On the right side of the Menu Bar, two live badges give an at-a-glance health check:
- **Connection Badge:** Shows `Live stream` when `s.sseConnected` is `true`, or `Offline` if the SSE stream drops.
- **View Badge:** Displays the uppercase name of `s.activeView` (e.g., `CAPTURE`, `INJECT`).

---

## 4. Contextual Ribbon (`ribbon.js` & `config/ribbon.js`)

The Ribbon (`web/src/shell/ribbon.js`) combines two strips: the **View Tab Strip** (`role="tablist"`) and the **Command Groups Strip** (`.ribbon-groups`).

### The 9 Workbench Tabs (`RIBBON_TABS`)

| Shortcut | Tab ID | Label | Primary Purpose |
| :--- | :--- | :--- | :--- |
| `Alt+1` | `capture` | **Capture** | Live/offline capture, BPF filtering, 50-row paging, `.trs` protocol tree, and byte dump. |
| `Alt+2` | `activities` | **Activities** | High-level classified network events (`activity_engine.js`) with quick jump to Capture. |
| `Alt+3` | `analytics` | **Analytics** | Live packet/byte totals, PPS, protocol breakdown, top talkers, and top ports. |
| `Alt+4` | `terminal` | **Terminal** | Multi-tab rootless Alpine Linux & Host PTY terminals with file upload and packet sync. |
| `Alt+5` | `interfaces` | **Interfaces** | Manage host NICs (UP/DOWN, Rename, Wi-Fi Channel) and create virtual `monitor` / `dummy` / `veth` / `vlan` interfaces. |
| `Alt+6` | `rules` | **Rules** | Browse loaded `.trs` files in a nested folder tree, inspect dispatch conditions, and hot-reload rules from disk. |
| `Alt+7` | `python` | **Bedpy** | Multi-instance persistent Python 3 scripting & live packet-hook REPL. |
| `Alt+8` | `inject` | **Inject** | Zero-hex `.trs` packet builder, MAC Helper, Guardrails, Replies panel, and scheduled TX jobs. |
| `Alt+9` | `wiki` | **Wiki** | Built-in ArchWiki-style searchable encyclopedia for IEEE 802, IP/L4, L7, and Readwire APIs. |

### Ribbon Groups, Split Buttons & Memoized Rendering

`getRibbonGroups(activeView, state)` in `web/src/config/ribbon.js` resolves `const ribbonKey = state.ribbonGroup || activeView` and returns an array of `{ label, actions }` objects. Each action renders as either:
- **Standard Ribbon Button:** Supports `primary`, `danger`, `ghost`, `iconOnly`, `disabled(state)`, and `toggled(state)` flags. Clicking runs `act.onClick(state)` if defined, or `commands.run(act.cmd)`.
- **Split Button (`type: 'split'`):** Renders a primary action button paired with a chevron dropdown button (`chevD`). Clicking the chevron opens a floating menu via `contextMenu.openBelow(dropBtn, act.menu(state))`—used in the **Capture** ribbon's **Copy** button (`Copy Summary` / `Copy JSON`).

To prevent unnecessary DOM churn during high-rate packet bursts, `ribbon.js` computes a composite `lastKey` string from `activeView`, `ribbonGroup`, `capture.running`, `selectedPacket.id`, `terminal.pty.running`, `terminal.alpine.state`, `dumpFormat`, and `inspectorTab`. The Ribbon only re-renders when one of those eight values actually changes.

### Complete Menu & View Ribbon Reference

| Ribbon Key | Groups & Actions |
| :--- | :--- |
| **`file`** | **PCAP Files:** `Open (Host)…`, `Upload (Device)…`, `Save (Host)`, `Save As…`, `Download .pcap`<br>**Session:** `Start Capture`, `Stop Capture`, `Clear Buffer` |
| **`capture`** | **Session:** `Start`, `Stop`, `Clear`<br>**Inspector:** `.trs Tree`, `C Decode`, `JSON`<br>**Bytes:** `Hex`, `Bin`, `ASCII`<br>**Packet:** `Follow Conv`, `Edit & Send`, `Copy` (split: `Copy Summary` / `Copy JSON`) |
| **`edit`** | **Packet Actions:** `Follow Conversation`, `Edit & Send`, `Copy Summary`, `Copy JSON`<br>**Byte Format:** `Hex`, `Bin`, `ASCII` |
| **`view`** | **Workbenches:** One-click buttons for all 9 views (`Capture` through `Wiki`) |
| **`terminal`** | **Alpine Linux:** `Bootstrap Alpine` / `Alpine Ready`, `New Alpine`, `New Host`, `Stop Active`<br>**Platform Bridge:** `Paste Text`, `Upload File…`, `Sync Packets`, `Refresh` |
| **`tools`** | **System & Library:** `Interfaces`, `Rules Tree`, `Reload .trs`, `Bedpy Console`, `Packet Injector`, `Refresh All` |
| **`wiki`** | **Encyclopedia:** `Quick Start`, `Wi-Fi & Radiotap`, `Beacons & Probes`, `BPF Filters`, `Trail (.trs)`, `Custom OTA`<br>**Jump To:** `Capture`, `Injector`, `Interfaces` |
| **`activities`** | **Network Activities:** `Capture View`, `Clear Log` |
| **`analytics`** | **Telemetry:** `Refresh`, `Clear Buffer` |
| **`interfaces`** | **Interfaces:** `Refresh List` |
| **`rules`** | **Bedins Library:** `Reload Rules` |
| **`inject`** | **Packet Synthesis:** `Refresh Schemas`, `Open Rules` |
| **`python`** | **Bedpy Runtime:** `Refresh`, `Stop Script` |

---

## 5. Bottom Status Bar (`status_bar.js`)

`createStatusBar({ store })` renders a compact `~26px` footer split into left and right telemetry clusters:

- **Left Cluster:**
  1. **SSE Indicator:** Green (`ok`) or red (`err`) dot with `SSE Live` or `Offline`.
  2. **Capture State:** `Capturing` when `s.capture?.running` is truthy, otherwise `Idle`.
  3. **Active Source:** Interface name or `.pcap` path (`s.capture?.source || 'No source'`).
  4. **Packet Counter:** `${s.packets.length} / ${s.stats?.total_packets || 0} pkts`, showing the in-memory live window alongside the total session count.
- **Right Cluster:**
  1. **Alpine Status:** `Alpine: <state>` (plus `(<N> live)` when active PTY sessions exist).
  2. **Total Bytes:** Formatted via `formatBytes(s.stats?.total_bytes || 0)`.
  3. **Active View:** Current `s.activeView` identifier.
  4. **Version Tag:** `v0.2 workbench`.

---

## 6. Floating Context Menus (`context_menu.js`)

Every right-click menu and Ribbon split-button dropdown in the Workbench is powered by `createContextMenu()` in `web/src/shell/context_menu.js`.

### Features & Positioning

- **Viewport Collision Detection (`positionPopup`):** Before becoming visible, the menu is measured via `getBoundingClientRect()`. If it would overflow the right or bottom edge of `window.innerWidth` / `window.innerHeight`, it is clamped inward with a `6px` margin. Nested submenus (`preferRightOfRect`) open to the right of their parent item by default, flipping to the left if insufficient horizontal space remains.
- **Item Types:** Supports clickable actions (with `icon`, `label`, right-aligned `shortcut`, and `disabled` boolean or predicate), `type: 'separator'`, `type: 'heading'`, and nested `submenu` arrays opened on `mouseenter`.
- **Keyboard & Dismissal:**
  - `ArrowDown` / `ArrowUp` cycles through enabled items, skipping disabled entries.
  - `Enter` activates the focused item.
  - `Escape`, window `resize`, or clicking outside `.popup-menu` (except `.menu-trigger`) closes all open menus.
- **Binding Helper:** Views attach menus cleanly via `contextMenu.bindContextMenu(targetEl, getItems)`, which calls `e.preventDefault()`, stops propagation, and opens at `(e.clientX, e.clientY)`.

---

## 7. Reactive Store, Command Registry & Keyboard Shortcuts

### Reactive Store (`core/store.js`)

`createStore(initial)` implements a minimal, zero-dependency pub/sub store:
- `getState()` returns the current immutable state snapshot.
- `setState(patch)` accepts either a partial object or an updater function `(state) => nextPatch`, merges it into a shallow copy (`state = { ...state, ...next }`), and notifies every subscriber.
- `subscribe(fn)` registers a listener and returns an unsubscribe function.

The initial state in `main.js` tracks: `activeView`, `ribbonGroup`, `sseConnected`, `capture`, `stats`, `packets`, `activities`, `schemas`, `selectedPacket`, `inspectorTab`, `dumpFormat`, `interfaces`, `presets`, `rules`, `terminal`, `alert`, and `commands`.

### Command Registry (`core/commands.js`)

`createCommandRegistry()` decouples UI widgets from action implementations. Any button, menu item, or shortcut calls `commands.run(id, ...args)`:
- `register(def)` stores `{ id, shortcut?, isEnabled?, run }`.
- `run(id, ...args)` checks `cmd.isEnabled(...args)` if present and aborts silently if disabled, otherwise invokes `cmd.run(...args)`.
- `list()` returns all registered commands so `keyboard.js` can match shortcuts dynamically.

### Global Keyboard Shortcuts (`core/keyboard.js`)

`attachShortcuts(commands, { onEscape })` normalizes `keydown` events into combos (`Ctrl+Shift+Alt+KEY`) with two important ergonomics guards:
1. **Terminal Passthrough:** If focus is inside `.term-viewport`, all shortcuts *without* `Alt` are ignored so `Ctrl+C`, `Ctrl+L`, and `Ctrl+S` go straight to your Alpine or Host shell. `Alt+1`–`Alt+9` still switch tabs immediately.
2. **Input Field Guard:** When typing inside `<input>`, `<textarea>`, or `<select>`, bare single-key shortcuts without `Ctrl`, `Meta`, or `Alt` are skipped.
3. **Escape Priority:** `Escape` is routed to `onEscape(e)` first (which closes any open `contextMenu` via `contextMenu.handleKey(e)`).

| Shortcut | Command ID | Action |
| :--- | :--- | :--- |
| `Alt+1` – `Alt+9` | `nav.<view>` | Switch directly between all 9 Workbench tabs. |
| `Ctrl+O` | `capture.openFile` | Open a `.pcap` file on the host filesystem. |
| `Ctrl+S` | `capture.save` | Save full capture to the last used host path (or prompt via Save As). |
| `Ctrl+Shift+A` | `capture.saveAs` | Save full capture to a new host `.pcap` path. |
| `Ctrl+Shift+S` | `capture.start` | Start live or file capture (when idle). |
| `Ctrl+Shift+X` | `capture.stop` | Stop active capture (when running). |
| `Ctrl+L` | `capture.clear` | Clear server capture buffer and UI packet table. |
| `Ctrl+Shift+E` | `packet.editAndSend` | Open the selected packet in the **Inject** builder. |
| `Ctrl+Shift+C` | `packet.copySummary` | Copy the selected packet's summary string to clipboard. |

---

## 8. 50-Packet Paging & High-Rate SSE Coalescing

Rendering 100,000 DOM rows in a browser tab would freeze any UI. Readwire avoids this with a two-tier streaming and paging architecture across `main.js` and `capture_view.js`:

1. **150 ms SSE Batching (`main.js`):**
   - Incoming `onPacket` events from `/api/stream` are pushed into `pendingPkts` instead of triggering a DOM update per packet.
   - A `150 ms` timer (`flushPendingPackets`) flushes the batch in one `store.setState` call, keeping at most the newest **50 packets** in `store.packets` (`if (next.length > 50) next.splice(0, next.length - 50)`).
   - Simultaneously, `flushPendingPackets` feeds each packet through `classifyPacketActivity(pkt)` and coalesces consecutive matching activities (up to `250` entries in `store.activities`).
2. **100 ms + `requestAnimationFrame` Table Render (`capture_view.js`):**
   - In `live` mode (`pageMode === 'live'`), `capture_view.js` schedules row renders at most once per `100 ms` aligned to `requestAnimationFrame`, displaying `packets.slice(-50)`.
3. **Lossless Disk Paging (`◀ Prev 50` / `Next 50 ▶` / `Live Tail`):**
   - Meanwhile, Bedrock writes 100% of captured packets to disk.
   - Clicking **◀ Prev 50** switches `pageMode` to `'paged'` and calls `drivers.capture.getPacketsPage(offset, 50)` (`GET /api/packets/page?offset=...&limit=50`).
   - The header counter updates to `Showing <start>–<end> of <total> recorded`, and **Live Tail** becomes visible so you can snap back to real-time tailing with one click. Advancing **Next 50 ▶** past the final page automatically restores `pageMode = 'live'`.

---

## 9. File Workflows: Open, Upload, Save, Save As & Download

The `File` menu in `config/ribbon.js` (and its keyboard shortcuts in `main.js`) gives you five distinct ways to move `.pcap` captures between your browser, the server host, and Bedrock:

| Action | Shortcut | Direction | Endpoint / Mechanism |
| :--- | :--- | :--- | :--- |
| **Open (Host)…** | `Ctrl+O` | Host disk → Server | Prompts for a server-side path (default `/tmp/capture.pcap`), switches to **Capture**, sets `.pcap File` mode, and calls `drivers.capture.start({ mode: 'file', source, filter: '' })`. |
| **Upload (Device)…** | — | Browser → Server | Opens a native file picker (`.pcap,.pcapng,.cap`), uploads via `POST /api/capture/upload`, populates the file source input, and immediately starts dissecting the uploaded file. |
| **Save (Host)** | `Ctrl+S` | Server → Host disk | Calls `drivers.capture.savePcap(lastSavedPcapPath)` (`POST /api/capture/save`). If no path has been saved yet in this session, automatically delegates to **Save As…**. |
| **Save As…** | `Ctrl+Shift+A` | Server → Host disk | Prompts for a destination path (default `/tmp/nethat_capture.pcap`), writes the full disk-backed capture via `POST /api/capture/save`, and remembers `lastSavedPcapPath`. |
| **Download .pcap** | — | Server → Browser | Triggers a direct browser download from `/api/capture/download` with filename `nethat_capture.pcap`. |

> **Tip:** Because Bedrock streams all captured packets to its session `.pcap` on disk, **Save (Host)** and **Download .pcap** export the *entire* capture—not just the 50 packets currently visible in Live Tail.

---

## 10. End-to-End Lab Workflow Example

Here is how the Workbench shell ties all nine tabs together during a typical analysis session:

1. **Open a Capture or Go Live:** Press `Alt+5` (**Interfaces**) to bring a monitor interface like `mon0` **UP** on Channel `6`, then press `Alt+1` (**Capture**) and `Ctrl+Shift+S` to start capturing. Alternatively, open the **File** menu and click **Upload (Device)…** to analyze a `.pcap` from your laptop.
2. **Page Without Lag:** Let traffic run; the Status Bar shows total recorded packets climbing while the Capture table stays responsive at 50 rows. Click **◀ Prev 50** to inspect earlier frames, then **Live Tail** to return.
3. **Investigate & Pivot:** Select a packet to highlight its `.trs` tree and raw bytes, or right-click to open **Follow Conversation** or **Translate Unencrypted Data**. Press `Ctrl+Shift+E` (**Edit & Send**) to jump straight to **Inject** (`Alt+8`) with that packet's fields pre-populated.
4. **Automate & Export:** Switch to **Terminal** (`Alt+4`), click **Sync Packets** in the **Terminal** ribbon to export `/nethat/packets/latest.json` into Alpine, slice it with `jq` or Python, and finally press `Ctrl+S` to save the full `.pcap` on the host.
