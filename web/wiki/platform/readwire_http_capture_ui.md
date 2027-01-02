# `readwire-http` Capture, Filters, Translation & Interfaces Guide

The **Capture** (`Alt+1`) and **Interfaces** (`Alt+5`) workbenches form the acquisition and dissection core of `readwire-http`. Together they let you prepare physical or virtual network interfaces, filter high-rate traffic with interactive BPF presets, page through multi-gigabyte captures at 50 rows per window, dissect nested `.trs` protocol trees byte-for-byte, translate cleartext payloads safely, and pivot any captured frame straight into the packet injector.

> **Architecture Note:** Every control described here lives in zero-build ES modules under `web/src/views/` and `web/src/core/`, backed by `capture_driver.js` and `stream_driver.js`.

---

## 1. Interfaces Workbench (`interfaces_view.js`, `Alt+5`)

Before capturing Wi-Fi management frames or testing custom Layer 2 protocols, you need an appropriately configured interface. `createInterfacesView()` in `web/src/views/interfaces_view.js` lists all host and virtual interfaces returned by `GET /api/interfaces` and provides both an interactive **Action Bar** and a **right-click Context Menu**.

### Managing Existing Interfaces

Clicking any row selects that interface and reveals the contextual `actionBar` above the table; right-clicking opens the same actions at your cursor:

| Action | Availability | Driver Call & Behavior |
| :--- | :--- | :--- |
| **Bring UP / DOWN** | All interfaces | `drivers.capture.setInterfaceState(name, !up)` (`POST /api/interfaces/state`) toggles link state. |
| **Rename Interface…** | All interfaces | Prompts for a new name and calls `drivers.capture.renameInterface(name, newName)`. |
| **Set Wi-Fi Channel…** | Wi-Fi & monitor NICs (`mon*`, `wl*`, `wlan*`, or wireless/monitor description) | Prompts for channel `1–196` and calls `drivers.capture.setInterfaceChannel(name, channel)`. |
| **Delete Interface** | Virtual/monitor interfaces (`mon*`, `dummy*`, `veth*`, `*.vlan`, or listed in `virtualInterfaces`) | Confirms and calls `drivers.capture.deleteVirtualInterface(name)`. |

> **Wi-Fi Tip:** If a managed interface such as `wlp1s0` shares the same physical radio (`phy0`) as `mon0`, bring `wlp1s0` **DOWN** in the **Interfaces** tab before tuning `mon0` to a channel. Otherwise NetworkManager or `wpa_supplicant` may hop channels in the background.

### Creating Virtual Interfaces (`Create Interface` Modal)

Clicking **Create Interface** opens a modal form supporting four virtual interface types (`POST /api/interfaces/virtual`). The form dynamically shows or hides fields depending on the selected type so you only fill in what the kernel needs:

| Type | Required / Contextual Fields | Use Case |
| :--- | :--- | :--- |
| **`dummy`** | `name`, optional `ip_cidr`, `mtu`, `bring_up` | Isolated virtual L2 interface for local packet injection and `.trs` testing without physical hardware. |
| **`monitor`** | `name`, `parent` (existing wireless NIC), optional `channel`, `bring_up` | Creates an IEEE 802.11 monitor-mode interface (e.g., `mon0`) with Radiotap headers enabled. |
| **`veth`** | `name`, `peer` (e.g., `veth1`), optional `ip_cidr`, `mtu`, `bring_up` | Creates a connected virtual Ethernet cable pair—inject on one end and capture on the other. |
| **`vlan`** | `name`, `parent`, `vlan_id` (`1–4094`), optional `ip_cidr`, `mtu`, `bring_up` | Creates an 802.1Q VLAN-tagged sub-interface on top of a parent NIC. |

When submitted, `interfaces_view.js` posts `{ name, type, parent, peer, ip_cidr, vlan_id, channel, mtu, bring_up }` (`bring_up` is `1` or `0`), displays any backend error inside `.modal-error`, and on success triggers `app.refreshAll` so the new interface immediately appears in both **Capture** (`Alt+1`) and **Inject** (`Alt+8`).

### Detection Rules for Deletable & Wireless Interfaces

To prevent accidental removal of physical host NICs, `isDeletable(it)` only enables **Delete Interface** when an interface is either listed in `store.virtualInterfaces` or matches the naming pattern `/^(mon\d*|dummy\d*|veth\d*|\w+\.\d+)$/i`. Similarly, `isWifiOrMonitor(it)` enables **Set Wi-Fi Channel…** when the interface name starts with `mon`, `wl`, or `wlan`, or when its description mentions `wireless` or `monitor`.

---

## 2. Capture Workbench (`capture_view.js`, `Alt+1`)

`createCaptureView()` is divided into four synchronized regions:

1. **Source & BPF Toolbar:** Switch between **Live Interface** (`ifaceSel`, populated from `store.interfaces`) and **`.pcap` File** (`fileInp` path input), open **Filter Presets…**, or type a raw BPF expression and press `Enter` or **Apply**.
2. **Captured Packets Table:** Displays `#`, `Time` (`formatTimeUs`), `Source`, `Destination`, `Proto` chip, `Len` (`wire_len` / `cap_len`), and `Summary`, with `◀ Prev 50`, `Next 50 ▶`, and `Live Tail` paging controls in the pane header.
3. **Protocol Inspector (Bottom Left):** Switches between `.trs Tree`, `C Decode`, and `JSON` via the **Capture** Ribbon.
4. **Frame Bytes Dump (Bottom Right):** Switches between `Hex`, `Bin`, and `ASCII` via the **Capture** or **Edit** Ribbon.

### Live BPF Filtering

Typing a BPF expression into the `BPF` input and pressing `Enter` (or clicking **Apply**) calls `drivers.capture.applyFilter(expr)` (`POST /api/capture/filter`). The backend compiles the filter against the active session's real datalink (`EN10MB` for Ethernet or `IEEE802_11_RADIO` for monitor-mode Wi-Fi), re-filters the capture, updates `store.packets`, `store.stats`, and `store.capture`, and shows an alert banner with the exact count of matching packets.

### 50-Packet Paging (`live` vs. `paged`)

To keep the DOM fast even when capturing hundreds of thousands of frames, `capture_view.js` sets `PAGE_SIZE = 50`:
- In **`live` mode**, the table renders `packets.slice(-50)` and throttles high-rate SSE updates to `100 ms` aligned with `requestAnimationFrame`.
- Clicking **◀ Prev 50** switches `pageMode` to `'paged'` and fetches `drivers.capture.getPacketsPage(offset, 50)` (`GET /api/packets/page?offset=...&limit=50`) directly from Bedrock's disk-backed `.pcap` index.
- The header displays `Showing <start>–<end> of <total> recorded` and reveals the **Live Tail** button so you can jump back to real-time tailing at any moment.

---

## 3. Interactive BPF Filter Presets (`filter_picker.js` & `filter_presets.js`)

You do not need to memorize `libpcap` BPF syntax to isolate specific frames. Clicking **Filter Presets…** in the Capture toolbar opens `openFilterPresetPicker()`, a split-pane modal backed by `FILTER_PRESET_TREE` in `web/src/config/filter_presets.js`.

### Preset Categories

| Top-Level Category | Subcategories & Highlights |
| :--- | :--- |
| **Wi-Fi (802.11)** | **Management Frames:** All Management (`wlan type mgt`), Beacons, Probe Requests, Probe Responses, Authentication, Deauth & Disassoc, Assoc Req & Resp, Action Frames (`subtype 0xd0`).<br>**Control & Data:** All Control, RTS/CTS, All Data, QoS Data, WPA/WPA2/WPA3 EAPOL (`ether proto 0x888e`).<br>**By Radio MAC / BSSID:** Specific BSSID (`wlan addr3 {bssid}`), Transmitter (`wlan addr2 {mac}`), Receiver (`wlan addr1 {mac}`), Any Role (`wlan host {mac}`). |
| **Ethernet & L2** | ARP Only, Broadcast (`ether broadcast`), Multicast (`ether multicast`), 802.1Q VLAN (`vlan`), LLDP (`0x88cc`), Specific MAC (`ether host {mac}`), Custom EtherType (`ether proto {etype}`). |
| **IPv4 & IPv6** | **IPv4 Hosts & Subnets:** All IPv4, Single Host (`host {ip}`), Source/Dest Host, Conversation Between Two Hosts (`host {ip1} and host {ip2}`), Subnet CIDR (`net {cidr}`).<br>**IPv6 & ICMPv6:** All IPv6 (`ip6`), ICMPv6 / NDP (`icmp6`). |
| **Transport (TCP / UDP / ICMP)** | **TCP & Flags:** All TCP, Specific Port, Port Range (`tcp portrange {p1}-{p2}`), SYN Only, SYN+ACK, RST, FIN.<br>**UDP & ICMP:** All UDP, Specific UDP Port, All ICMP, ICMP Echo (Ping). |
| **Application (L7)** | DNS (`53`), HTTP (`80`/`8080`), HTTPS/TLS (`443`), DHCP (`67`/`68`), mDNS (`5353`), SSH (`22`), NTP (`123`), MQTT (`1883`/`8883`), SNMP (`161`/`162`), SSDP/UPnP (`1900`). |
| **Security & Forensics** | Cleartext Protocols (`21, 23, 80, 110, 143`), Exclude SSH Noise (`not tcp port 22`), Host + Port Combo, Exclude Host (`not host {ip}`). |

### Interactive `{param}` Prompts & MAC Helper Integration

Presets marked with an `interactive` chip define `params: [{ key, label, placeholder, default }]`. Selecting one renders live form inputs on the right pane and updates the **Generated BPF expression** preview in real time.

When a parameter key is `mac` or `bssid`, `filter_picker.js` automatically embeds `createMacInput()` (`mac_picker.js`), giving you a `▾` dropdown of every Access Point (with SSID and channel) and Client Station already seen in the capture! Pressing `Enter` or clicking **Apply Filter** validates that all required parameters are non-empty, closes the modal, writes the expression into the Capture BPF bar, and applies it immediately.

---

## 4. `.trs` Tree Dissection, C Decode & Byte Dump

Clicking any packet row updates both bottom panes synchronously:

### Three Inspector Modes

1. **`.trs Tree` (`inspectorTab === 'bedins'`):**
   - Renders `pkt.bedins_tree.nodes` recursively via `buildTreeNode(node)`.
   - Each node header shows a collapse toggle (`▾`), layer/node name, optional `ID <bedcode_id>` chip, and byte span `@offset:length`. Clicking a node header collapses or expands its children.
   - Each field row displays `label/key`, `value`, and `@offset:length`.
   - **No-match fallback:** If no `.trs` rule matched the frame, an empty-state message prompts you to switch to **C Decode** in the Ribbon.
2. **`C Decode` (`inspectorTab === 'c'`):**
   - Renders the flat `pkt.fields` array produced by Bedrock's built-in `bedcode.h` C decoder, showing `[layer] key value @offset:length`.
3. **`JSON` (`inspectorTab === 'json'`):**
   - Displays the complete selectable JSON object (`JSON.stringify(pkt, null, 2)`) for debugging or copying into Bedpy/SDK scripts.

### Synchronized Byte Highlighting (`renderDump`)

Hovering (`mouseenter`) over *any* node header or field row in `.trs Tree` or `C Decode` sets `hlStart = offset` and `hlEnd = offset + length` and re-renders the **Frame Bytes** pane. Matching bytes are wrapped in `<span class="hex-byte hl">`, letting you see the exact byte range of an 802.11 Information Element, TCP flag byte, or IPv4 header field in **Hex** (16 bytes/line), **Bin** (6 bytes/line, 8-bit binary), or **ASCII** (16 chars/line).

---

## 5. Right-Click Context Menus: Capture Rows & `.trs` Tree Fields

Both the packet table and individual `.trs` tree fields expose tailored right-click menus:

### Packet Row Context Menu

Right-clicking any row in the **Captured Packets** table selects that packet and opens:

- **Follow Conversation:** Opens `openConversationModal()` for `src ↔ dst` (disabled if `src` or `dst` is missing).
- **Packet Specific Actions:** Uses `identifyTrailIdFromPacket(p)` to look up the matching schema in `store.schemas`. If that `.trs` rule defines `actions` (such as `Probe Req -> Probe Resp` or `ARP Req -> ARP Reply`), each action appears in a submenu and invokes `commands.run('packet.runAction', p, act)`.
- **Translate Unencrypted Data:** Runs `collectTranslatablePacketItems(p)` and opens `openTranslateModal()`.
- **Edit and Send:** Invokes `commands.run('packet.editAndSend', p)` to open the packet in **Inject**.
- **Copy Summary / Copy Full JSON:** Copies the summary string or formatted JSON to the clipboard.
- **Filter by Source IP/MAC:** Populates the BPF bar with `host <p.src>`.
- **Open Alpine Terminal / Clear Buffer:** Quick navigation and buffer reset.

### `.trs` Tree Field Context Menu

Right-clicking any leaf field inside the `.trs Tree` inspector extracts that specific field's bytes (either by parsing hex string values via `isLikelyHexString()` or slicing `pktBytes.slice(fOff, fOff + fLen)`) and tracks any preceding `ie_tag` for context. Its menu offers:
- **Translate / Decode Data:** Runs `translateBytes(fieldBytes, labelHint)` and opens `openTranslateModal()` focused solely on that single element.
- **Copy Field Value / Copy Field Hex:** Copies the decoded value or space-separated hex bytes.

---

## 6. Translating Unencrypted Data (`translate_data.js` & `translate_modal.js`)

Network frames often carry readable ASCII or UTF-8 inside vendor-specific Information Elements, HTTP/DNS payloads, or raw byte fields—alongside genuinely encrypted or compressed blobs. `translate_data.js` separates the two automatically.

### How `translateBytes(bytes, labelHint)` Works

1. **Printability & UTF-8 Decode:** Counts printable ASCII characters (`32..126`, plus tab/LF/CR) to compute `ratio = printable / bytes.length`, builds an ASCII preview (replacing non-printable bytes with `·`), and decodes UTF-8 via `TextDecoder('utf-8', { fatal: false })`.
2. **Contiguous String Extraction:** Extracts all contiguous printable ASCII runs of `>= 3` characters into `strings`.
3. **802.11 Supported Rates Decoding (`decode80211Rates`):** When `labelHint` contains `rate` and `bytes.length <= 16`, decodes each byte as `(b & 0x7f) * 0.5` Mbps, appending `*` for basic/mandatory rates (`(b & 0x80) !== 0`), e.g. `1*, 2*, 5.5*, 11*, 6, 12, 24, 48 Mbps`.
4. **Shannon Entropy Guard:** Computes `shannonEntropy(bytes)` in bits per byte. If `bytes.length >= 16 && entropy > 7.1 && ratio < 0.35` (or if the packet protocol is `TLS` or `SSH` for a `payload` field), `encrypted` is flagged `true` and plaintext translation is skipped.

### Modal Presentation (`openTranslateModal`)

Each discovered item renders as a card showing:
- Title, byte length, and offset (`title (length B @offset)`).
- Status chip: `ok` (`Unencrypted Printable Text`), `warn` (`Encrypted / High-Entropy` or `Encrypted (TLS/SSH)`), or neutral (`Partially Translatable` / `Binary / Non-text`).
- Special protocol decoding (such as `802.11 Rates: ...`) when applicable.
- Decoded ASCII/UTF-8 `<pre>` block and extracted string list (omitted for encrypted items).
- Collapsible `<details>` **Raw Hex** view.

---

## 7. Edit & Send Workflow (`packet_to_builder.js` & `inject_view.js`)

Selecting **Edit and Send** (from the Capture row menu, Ribbon, or `Ctrl+Shift+E`) bridges **Capture** and **Inject** seamlessly:

1. **Protocol Identification (`identifyTrailIdFromPacket`):** Inspects `pkt.bedins_tree.bedcode_id`, ignoring generic wrappers (`5000` Radiotap, `1000` Ethernet) when a deeper protocol can be resolved from raw Radiotap + 802.11 Frame Control (`WIFI_FC_TO_BEDCODE_ID`), Ethernet II EtherType (`ETHERTYPE_TO_BEDCODE_ID`), or IPv4 Protocol (`IP_PROTO_TO_BEDCODE_ID`).
2. **Field Extraction (`extractBuilderFromPacket`):** Walks `pkt.bedins_tree.nodes` to populate matching builder fields and TLVs (automatically skipping `ie_len` bytes since the builder computes TLV lengths, and omitting truncated `< 6`-byte Country IEs).
3. **TX Radiotap Recalculation (`recalcRadiotapFields`):** Captured Wi-Fi frames include RX Radiotap metadata (TSFT, channel flags, antenna signal dBm) that should not be blindly re-transmitted. `recalcRadiotapFields()` resets `rt_version=0`, `rt_pad=0`, `rt_present=0x00000000`, and sets `rt_len` to the exact byte width of the builder's compact Radiotap fields.
4. **New Inject Window:** Creates a dedicated tab named `edit-<proto>-<pkt.id>` (or `edit-pkt-<id>` in **Raw Hex** mode if no `.trs` schema matches) so you can tweak any field, click **Build Hex** to verify, and click **Send Once** or **Start Schedule**.

---

## 8. Step-by-Step Workflow: Capture, Filter, Translate & Replay

1. **Prepare `mon0` (`Alt+5`):** Click **Create Interface**, choose `monitor`, select `wlp1s0` as Parent, name it `mon0`, set Channel `6`, and click **Create Interface**. Bring `wlp1s0` **DOWN** if it shares the radio.
2. **Capture & Filter (`Alt+1`):** Select `mon0` in the Source bar, click **Start** in the Ribbon, then click **Filter Presets…** → **Wi-Fi (802.11)** → **Management Frames** → **Probe Requests** and click **Apply Filter**.
3. **Dissect & Translate:** Click a Probe Request row to inspect its `.trs Tree` and watch the hex bytes highlight as you hover over `SSID` or `Supported Rates`. Right-click **Supported Rates** (`ie_data`) → **Translate / Decode Data** to read the exact Mbps list.
4. **Modify & Re-Inject:** Right-click the Probe Request row → **Edit and Send**. Change the `ssid` field in the newly opened **Inject** tab, verify with **Build Hex**, and click **Send Once**.

---

## 9. Detailed Reference: Byte Dump Formatting & `collectTranslatablePacketItems()`

### Frame Bytes Rendering (`renderDump`)

`renderDump(pkt, fmt)` in `web/src/views/capture_view.js` converts `pkt.hex || pkt.raw_hex` into a byte array via `hexToBytes()` and formats each row with a 4-digit hex offset (`0000`, `0010`, …):

| Format (`dumpFormat`) | Bytes per Line | Byte Token Formatting | Right-Side ASCII Column |
| :--- | :--- | :--- | :--- |
| **`hex`** (default) | `16` | Two-digit lowercase hex (`b.toString(16).padStart(2, '0')`). | Printable ASCII (`32..126`), `.` for non-printable bytes. |
| **`bin`** | `6` | 8-bit zero-padded binary (`b.toString(2).padStart(8, '0')`). | Printable ASCII (`32..126`), `.` for non-printable bytes. |
| **`ascii`** | `16` | Printable character escaped via `escapeHtml()` or `.`. | Omitted (since the main column already shows ASCII). |

Whenever `hlStart >= 0 && idx >= hlStart && idx < hlEnd`, the byte token is wrapped in `<span class="hex-byte hl">...</span>`, giving instant visual feedback as your mouse moves across `.trs Tree` or `C Decode` fields.

### How `collectTranslatablePacketItems(pkt)` Finds Candidates

When you right-click a packet row and choose **Translate Unencrypted Data**, `collectTranslatablePacketItems(pkt)` in `web/src/core/translate_data.js` recursively walks `pkt.bedins_tree.nodes` (or `pkt.bedins.nodes`) and also checks the packet's top-level payload:

1. **Tag-Aware Field Pairing:** Tracks the most recent `ie_tag` value (`lastIeTag`) as it iterates through a node's `fields`, so an `ie_data` field is labeled `<lastIeTag> Data` in the modal (for example, `Supported Rates (1) Data` or `Vendor Specific (221) Data`).
2. **Candidate Selection:** A field is included if its value passes `isLikelyHexString(valStr)` (even-length hex of 2+ chars) and either its key includes `data`, `payload`, `options`, or `raw`, or the hex string contains `a-fA-F` / is at least 6 hex digits long; alternatively, if `isDataField` is true and `f.offset`/`f.length` slices cleanly within `pktBytes`.
3. **Top-Level Payload Slice:** If `pkt.payload_len > 0` and `payload_offset + payload_len <= pktBytes.length`, that slice is appended as `<PROTO> Payload`.
4. **Protocol-Level Encryption Override:** If `pkt.protocol` is `TLS` or `SSH`, any field named `payload` (as well as the top-level payload slice) is immediately marked `encrypted: true`, `translatable: false`, and `status: "Encrypted (TLS)"` or `"Encrypted (SSH)"` so ciphertext is never misread as random printable characters.

---

## 10. Practical BPF Preset Recipes

Here are two common workflows using **Filter Presets…** (`filter_picker.js`):

- **Isolating a Single AP's WPA2 4-Way Handshake:**
  1. Open **Filter Presets…**, expand **Wi-Fi (802.11)** → **By Radio MAC / BSSID**, and select **Specific BSSID (AP)**.
  2. Click the `▾` MAC Helper button next to **BSSID MAC**, pick your target Access Point by its SSID, and click **Apply Filter** (`wlan addr3 <bssid>`).
  3. To narrow further to only the key exchange frames, reopen **Filter Presets…**, choose **Wi-Fi (802.11)** → **Control & Data** → **WPA/WPA2/WPA3 EAPOL** (`ether proto 0x888e`), or combine them manually in the BPF bar as `(wlan addr3 <bssid>) and (ether proto 0x888e)`.
- **Spotting Refused TCP Connections & Port Scans:**
  1. Open **Filter Presets…**, expand **Transport (TCP / UDP / ICMP)** → **TCP & Flags**, and select **TCP RST (Refused / Aborted)** (`tcp[tcpflags] & tcp-rst != 0`).
  2. Click **Apply Filter** to isolate every reset segment, then right-click any suspicious row and choose **Follow Conversation** to inspect the preceding `SYN` / `RST` exchange.
