# `readwire-http` Packet Injector, Protocol Tree, Validator & Rules Guide

The **Inject** (`Alt+8`) and **Rules** (`Alt+6`) workbenches turn Readwire's `.trs` (Trail) protocol definitions into a zero-hex packet synthesizer, guardrail validator, scheduled transmitter, and live reply monitor. You never have to calculate TLV byte lengths, Radiotap header sizes, or bitmask hex values by hand—every `.trs` `builder { ... }` block renders as an interactive form with real-time validation.

---

## 1. Inject Workbench (`inject_view.js`, `Alt+8`)

`createInjectView()` in `web/src/views/inject_view.js` supports multiple concurrent injection windows (tabs) backed by `/api/inject/jobs`.

### Multi-Tab Injection Windows

At the top of **Inject**, the tab strip (`.term-tabs`) lists every saved job with a live status dot (green `ok` while `job.running` is true). Click **+ Window** (`createWindow()`) to create a new job tab—defaulting to `5010` (Beacon) at `100 ms` if available, or the first loaded schema at `1000 ms`—or right-click any tab to **Rename Window**, **Stop Schedule**, or **Delete Window**.

When you click **Start Schedule**, `persistJob(job)` serializes the window's `id`, `name`, `iface`, `bedcode_id`, `use_raw_hex`, `raw_hex`, `interval_ms`, `count`, `fields` (after running `recalcRadiotapFields`), and non-empty `vars` to `POST /api/inject/jobs`, then calls `startJob(job.id)`. While the **Inject** view is visible, `onShow()` polls `drivers.inject.listJobs()` every `800 ms` to keep sent counts, error counts, `last_error`, and `last_hex` synchronized; `onHide()` clears the polling timer when you switch to another tab.

### Toolbar Controls

| Control | Purpose |
| :--- | :--- |
| **Interface** | Target TX interface (`mon0`, `dummy0`, `eth0`, etc.) populated from `store.interfaces`. |
| **Mode** | Switch between **`.trs Builder`** (structured zero-hex fields) and **`Raw Hex`** (`rawHexInp` textarea, supporting `{var}` placeholders). |
| **Protocol (`Choose protocol…`)** | Opens `openSchemaPicker()` (`inject_picker.js`) to browse the `.trs` protocol hierarchy. |
| **Interval (ms)** | Transmission interval for scheduled jobs (minimum `10 ms`; defaults to `100 ms` for Wi-Fi Beacons `5010`, `1000 ms` for others). |
| **Count (`0=∞`)** | Number of frames to send when running a schedule (`0` transmits continuously until stopped). |
| **Build Hex** | Calls `drivers.inject.build(bedcode_id, fields)` without transmitting, displaying exact byte length, endianness, and hex in **Synthesized Raw Bytes**. |
| **Send Once** | Calls `drivers.inject.sendOnce(...)` to transmit a single frame immediately onto the selected interface. |
| **Start Schedule / Stop** | Saves the job (`saveJob`) and starts or stops the backend periodic transmitter (`startJob` / `stopJob`). |

### Smart Zero-Hex Controls (`renderFieldsPanel`)

When a `.trs` schema is loaded, `renderFieldsPanel()` groups its fields by `section` and renders specialized widgets based on field metadata:

- **`flags` → Interactive Checkbox Grid (`renderFlagsWidget`):** Displays each flag bit as a card with its label, hex mask (`0x...`), and layman description, plus a synchronized **Combined bitmask** input (which also accepts `{var}` templates).
- **`enum` → Labeled Dropdown (`renderEnumWidget`):** Lists every enum value (`0x0001 — ...` or integer) with its description underneath, plus a **`Custom / {var}…`** option for custom values or variable templates.
- **`type === 'mac'` → MAC Helper Input (`createMacInput`):** Provides manual entry alongside the `▾` dropdown of captured APs and Stations.
- **`is_tlv` → Auto-Length TLV Input:** Accepts plain text or hex (e.g., `ssid`, `rsn`); leaving a TLV blank omits it cleanly, and the backend computes `ie_tag` + `ie_len` automatically.
- **Fallback Wrapping Layers (`!activeSchema.has_builder`):** For protocols without an explicit `builder {}` block, renders **Outer Prefix (Hex)** (`_prefix_hex`) and **Inner Payload (Hex)** (`_payload_hex`) inputs.

### Dynamic `{var}` Arrays

Put `{name}` (such as `{ssid}` or `{mac}`) into any field—or into Raw Hex—and click **+ Variable** in the **Dynamic `{var}` Arrays** table. Enter a variable name and comma-separated values (e.g. `Lab_1, Lab_2, Lab_3`). On each scheduled send, the backend cycles through each variable's value list simultaneously.

---

## 2. Protocol Schema Picker & Hierarchy Docs (`inject_picker.js` & `protocol_hierarchy.js`)

Clicking **Choose protocol…** opens `openSchemaPicker()`, a split-pane modal organized by `.trs` `category` paths (`Link`, `Ethernet`, `WiFi`, `IP`).

### Search & Tree Navigation

- **Instant Search:** Filter by `bedcode_id` (e.g. `5010`), protocol name (`Beacon`), layer, category, or layman description keywords (`password`, `ping`, `printer`).
- **Two-Pane Beginner Guide:** Selecting any folder or frame on the left renders a breadcrumb trail of `HIERARCHY_DOCS` (`protocol_hierarchy.js`) on the right, explaining *why* each layer exists (`Link/Loopback`, `Ethernet/ARP`, `WiFi/Radiotap`, `IP/TCP/TLS`, `IP/UDP/mDNS`, etc.), followed by the **Selected Packet Frame** card (`bedcode_id`, `endian`, `field_count`, `short_desc`, `long_desc`, and source `.trs` file). Double-clicking any leaf frame selects it and closes the modal.

---

## 3. Capture-to-Builder Conversion & Radiotap TX (`packet_to_builder.js`)

`web/src/core/packet_to_builder.js` powers both **Edit and Send** (`extractBuilderFromPacket`) and **Packet Specific Actions** (`extractActionBuilderFromPacket`).

### Protocol Resolution (`identifyTrailIdFromPacket`)

Because a captured frame may have been tagged only with a generic wrapper (`5000` Radiotap or `1000` Ethernet), `identifyTrailIdFromPacket(pkt)` resolves the most specific `bedcode_id` using three authoritative dispatch tables:

| Layer / Table | Mapped Protocols |
| :--- | :--- |
| **`WIFI_FC_TO_BEDCODE_ID`** | `0x0080` Beacon (`5010`), `0x0040` Probe Req (`5020`), `0x0050` Probe Resp (`5021`), `0x00b0` Auth (`5030`), `0x00c0` Deauth (`5031`), `0x00a0` Disassoc (`5032`), `0x0000` Assoc Req (`5033`), `0x0010` Assoc Resp (`5034`), `0x00b4` RTS (`5040`), `0x00c4` CTS (`5041`), `0x00d4` ACK (`5042`), `0x0094` BlockAck (`5043`), `0x00d0` Action (`5050`), `0x0048` Null Data (`5060`), `0x0088` QoS Data (`5070`). |
| **`ETHERTYPE_TO_BEDCODE_ID`** | `0x0800` IPv4 (`2000`), `0x0806` ARP (`1010`), `0x0842` Wake-on-LAN (`1060`), `0x8100` 802.1Q VLAN (`1040`), `0x86dd` IPv6 (`2010`), `0x888e` EAPOL (`4000`), `0x88cc` LLDP (`1050`). |
| **`IP_PROTO_TO_BEDCODE_ID`** | `1` ICMP (`3020`), `2` IGMP (`3030`), `6` TCP (`3000`), `17` UDP (`3010`), `47` GRE (`2020`), `58` ICMPv6 (`3040`), `132` SCTP (`3050`). |

### TX Radiotap Recalculation (`recalcRadiotapFields`)

Captured Wi-Fi packets carry RX Radiotap headers (`rt_len` often 24–56 bytes) containing hardware timestamps, antenna dBm, and channel flags. If you re-injected those raw RX `rt_len` and `rt_present` values with a compact 8-byte builder Radiotap header, the kernel would misparse the 802.11 Frame Control offset. `recalcRadiotapFields()` automatically computes the exact byte width of the builder's `rt_*` fields, sets `rt_version = 0`, `rt_pad = 0`, `rt_len = rtBytes`, and clears `rt_present = 0x00000000`.

### Action Swapping (`extractActionBuilderFromPacket`)

When triggering a `.trs` `action` (e.g., `Probe Req -> Probe Resp` or `ARP Req -> ARP Reply`):
1. If `targetId !== srcId`, protocol-specific header fields (`fc`, `ethertype`, `proto`, `type`, `code`, `op`, `flags`, `rt_*`, `seq_ctrl`) are reset to the target schema's defaults rather than copied from the source frame.
2. If `action.swap_addrs` is true, peer pairs (`addr1`/`addr2`, `dst_mac`/`src_mac`, `dst_ip`/`src_ip`, `dst_port`/`src_port`, `tha`/`sha`, `tpa`/`spa`, `ra`/`ta`) are swapped, and broadcast `ff:ff:ff:ff:ff:ff` is cleared from transmitter/BSSID fields (`addr2`, `addr3`, `src_mac`, `sha`).
3. `action.set` overrides and `action.clear` field removals are applied, followed by `recalcRadiotapFields()`.

---

## 4. Real-Time Guardrails & Validator (`packet_validator.js`)

Above the builder sits the **Guardrail Strip**, powered by `validateInjectionConfig()` in `web/src/core/packet_validator.js`. Diagnostics are advisory (`err`, `warn`, `info`) so intentional fuzzing remains possible, and many include one-click **Fix** buttons.

### Validation Categories

- **Generic Field & Template Checks:**
  - Verifies every `{var}` placeholder exists in **Dynamic `{var}` Arrays** (`undef_var`).
  - Checks `INT_LIMITS` (`u8`..`u64`, `i8`..`i32`), valid 6-byte MACs (`bad_mac`), zero/multicast source MACs (`zero_src_mac`, `mcast_src_mac`), IPv4 syntax (`bad_ipv4`), even-length hex (`bad_hex`), and TLV length `<= 255` bytes (`tlv_len`).
- **Interface & Kernel Link Guardrails (`validateInterfaceLink`):**
  - Warns if the target interface is `DOWN` (`iface_down`), if 802.11 frames target a non-monitor interface (`wifi_non_mon`), or if Ethernet/IP frames target a monitor interface (`eth_on_mon`).
  - **Kernel TX Hazard (`kernel_mon_tx_hazard`):** Emits an `info` guardrail when injecting on `mon0` alongside a managed `wlp*`/`wlan*` sibling interface, reminding you that on shared Wi-Fi chips (such as `rtw89_8852bte`) keeping `wlp*` idle prevents kernel TX `NULL vif` panics.
- **Wi-Fi (802.11) Guardrails (`validateWifi`):**
  - **Country IE (`wifi_bad_country`):** Flags `< 6`-byte Country IEs (IEEE 802.11 requires at least 6 bytes) with a **Clear Country IE** fix button.
  - **SSID & Channel:** Checks `ssid.length <= 32` and channel `1–177`.
  - **Capabilities Privacy vs. RSN (`wifi_privacy_no_rsn`, `wifi_rsn_no_privacy`):** Catches mismatched Privacy bit (`0x0010`) and RSN IE with one-click fix buttons, and notes 802.1X Enterprise AKM (`00:0f:ac:01`) vs. WPA2-PSK.
  - **Beacon Discovery & BSSID Collision (`beacon_slow_interval`, `beacon_bssid_collision`):** Warns if Beacon `interval_ms > 200` (offering **Set 100 ms**), and checks captured Beacons to warn if your `addr3` BSSID collides with a live AP's different SSID (offering **Use Lab BSSID** `02:de:ad:be:ef:01`).
  - **Deauth/Disassoc Reason 0 (`wifi_reason_zero`):** Reminds that reason code `0` is reserved.
- **L2 / L3 / L4 & Flood Checks:**
  - Checks ARP `op=2` zero `tha`, `hlen=6`/`plen=4`, IPv4 `ttl=0`, TCP/UDP port `0`, invalid TCP `SYN+FIN` / `SYN+RST` combinations, and continuous fast floods (`interval_ms < 20` with `count = 0`).

---

## 5. Live Replies Panel (`inject_replies.js`)

When crafting a request-oriented frame, `getExpectedReplyInfo(job)` in `web/src/core/inject_replies.js` automatically reveals the **Replies** panel below the builder and filters incoming `store.packets` (latest 50, newest first) for matching peer responses:

| Sent Frame (`bedcode_id`) | Expected Reply & Matching Logic |
| :--- | :--- |
| **Probe Request (`5020`)** | **Probe Responses (`5021`)** addressed to `addr2`. |
| **RTS (`5040`)** | **CTS Replies (`5041`)** addressed to `ta` or from `addr1`. |
| **Authentication (`5030`)** | **Authentication Replies (`5030` / `5031`)** addressed to `addr2` (and from `addr1` if unicast). |
| **Association Request (`5033`)** | **Association Responses (`5034` / `5031`)** addressed to `addr2`. |
| **ARP Request (`1010`, `op != 2`)** | **ARP Replies (`1010`)** from `tpa` or to `sha`. |
| **ICMP Echo Request (`3020`, `type === 8`)** | **ICMP Echo Replies (`3020` / `ICMP`)** matching reversed `src_ip` / `dst_ip`. |
| **TCP / UDP / L4 (`3000`, `3010`, `3100`, `3200`)** | **Peer Replies** matching the reversed `(ip, port)` 4-tuple. |

Every row in the **Replies** table supports the full Capture right-click context menu (**Follow Conversation**, **Packet Specific Actions**, **Translate Unencrypted Data**, **Edit and Send**, **Copy Summary**, **Copy Full JSON**).

---

## 6. `.trs` Rules Library Workbench (`rules_view.js`, `Alt+6`)

`createRulesView()` in `web/src/views/rules_view.js` lets you inspect and hot-reload the `.trs` dispatch index without restarting `readwire-http`:

- **Load Path & Hot Reload:** Enter a directory path (default `trs_lib`) and click **Load Path** (or **Reload .trs** in the **Tools** / **Rules** Ribbon) to call `drivers.rules.loadPath(path)` and refresh the entire Workbench.
- **Nested Folder Tree:** `buildPathTree()` organizes all loaded rules into expandable directories matching their disk paths (`trs_lib/WiFi`, `trs_lib/Ethernet`, `trs_lib/IP`, etc.).
- **Live Filter & Dispatch Inspector:** Search by `bedcode_id`, protocol name, `condition`, or file path. Clicking any rule displays its **Protocol**, **`bedcode-id` chip**, **Source File**, **Dispatch Condition** (e.g., `ether_type == 0x0806`), and **Numeric ID**.

---

## 7. Step-by-Step Workflow: Beacon & Probe Response Lab

1. **Verify Rules (`Alt+6`):** Open **Rules**, expand `trs_lib/WiFi`, and confirm `WiFi_Beacon` (`5010`) and `WiFi_Probe_Request` (`5020`) are indexed.
2. **Choose Protocol (`Alt+8`):** In **Inject**, select `mon0`, click **Choose protocol…**, search `5010`, and select **Beacon**.
3. **Resolve Guardrails:** Enter an SSID (e.g. `Readwire_Lab`). If the Guardrail Strip warns that `interval_ms` is `1000 ms`, click **Set 100 ms**. If your BSSID collides with a nearby AP, click **Use Lab BSSID**.
4. **Sweep & Transmit:** Put `{ssid}` in the SSID field, click **+ Variable**, add `ssid` with `Lab_A, Lab_B`, click **Build Hex** to inspect the synthesized bytes, and click **Start Schedule** to broadcast alternating Beacons.
5. **Test Replies:** Open a second **+ Window** for **Probe Request (`5020`)**, start Capture on `mon0`, click **Send Once**, and watch the **Replies — Probe Responses** panel populate live as nearby APs respond.

---

## 8. Complete Protocol Hierarchy Reference (`protocol_hierarchy.js`)

`HIERARCHY_DOCS` in `web/src/config/protocol_hierarchy.js` provides beginner-friendly short and long descriptions for every folder in `openSchemaPicker()`:

| Top Family | Sub-Paths Documented |
| :--- | :--- |
| **`Link`** | `Link/Loopback` (localhost `127.0.0.1`), `Link/LinuxSLL` (Linux "any interface" cooked capture wrapper). |
| **`Ethernet`** | `Ethernet/Frame` (base Ethernet II), `Ethernet/ARP`, `Ethernet/VLAN` (802.1Q), `Ethernet/EAPOL` (802.1X / WPA handshakes), `Ethernet/LLDP`, `Ethernet/WoL` (Wake-on-LAN). |
| **`WiFi`** | `WiFi/Radiotap`, `WiFi/Beacon`, `WiFi/Management`, `WiFi/Control`, `WiFi/Data`. |
| **`IP`** | `IP/IPv4`, `IP/IPv6`, `IP/GRE`, `IP/ICMP`, `IP/ICMPv6`, `IP/IGMP`, `IP/SCTP`, `IP/TCP` (`HTTP`, `TLS`, `SSH`, `FTP`, `SMTP`, `MQTT`), `IP/UDP` (`DNS`, `DHCP`, `NTP`, `Syslog`, `SNMP`, `mDNS`, `SSDP`). |

---

## 9. Complete Guardrail Diagnostic Reference (`packet_validator.js`)

Every diagnostic returned by `validateInjectionConfig()` carries a `severity`, `code`, `message`, and optional one-click `fix`:

| Category | Diagnostic Codes & Meaning |
| :--- | :--- |
| **Templates & Types** | `undef_var` (missing `{var}` in Variables table), `bad_int` / `int_range` (`INT_LIMITS` violation), `bad_mac` (must be 6 hex bytes), `zero_src_mac`, `mcast_src_mac` (odd first byte on `src_mac`/`addr2`/`addr3`/`sha`), `bad_ipv4`, `bad_hex`, `tlv_len` (`> 255` bytes). |
| **Raw Hex & Rate** | `raw_empty`, `raw_bad_hex`, `fast_flood` (`interval_ms < 20` with `count = 0`). |
| **Interface & Kernel** | `no_iface`, `iface_down`, `wifi_non_mon` (802.11 on non-monitor NIC), `eth_on_mon` (Ethernet/IP on monitor NIC), `kernel_mon_tx_hazard` (shared `wlp*` + `mon0` chip warning, e.g. `rtw89_8852bte`). |
| **Wi-Fi (802.11)** | `wifi_bad_country` (Country IE `< 6` bytes; fix: **Clear Country IE**), `wifi_ssid_len` (`> 32` bytes), `wifi_channel` (outside `1–177`), `wifi_privacy_no_rsn` (fix: **Set Open**), `wifi_rsn_no_privacy` (fix: **Enable Privacy Bit**), `wifi_rsn_eap` (802.1X AKM `00:0f:ac:01` notice), `beacon_slow_interval` (`> 200 ms`; fix: **Set 100 ms**), `beacon_bssid_collision` (fix: **Use Lab BSSID** `02:de:ad:be:ef:01`), `wifi_reason_zero`. |
| **L2 / L3 / L4** | `arp_reply_zero_tha`, `arp_hlen_plen` (expects `hlen=6, plen=4`), `ipv4_ttl_zero`, `port_zero`, `tcp_syn_fin`, `tcp_syn_rst`. |

---

## 10. Capture-to-Builder Field Mapping Details (`packet_to_builder.js`)

When **Edit and Send** (`extractBuilderFromPacket`) or a **Packet Specific Action** (`extractActionBuilderFromPacket`) converts a captured packet into builder inputs, it handles four subtle translations automatically:

1. **Decoder-to-Builder Aliases (`KEY_ALIASES`):** Maps decoder tree keys to builder field names (`present` → `rt_present`, `ethertype` → `etype`, `ds_channel` → `channel`), while ignoring `ie_data` unless paired with a preceding `ie_tag`.
2. **Enum & Flag Normalization:** `stripEnumSuffix()` strips human labels like `Broadcast (0x0001)` down to `0x0001`, and `parseFlagsBitmask()` converts comma-separated flag names back into a `0xXXXX` bitmask matching `schemaField.flags`.
3. **Radiotap Width Calculation (`FIELD_WIDTHS`):** Sums the byte widths of all `rt_*` fields in the target schema (`u8`/`i8`: 1, `u16`/`i16`: 2, `u32`/`i32`: 4, `u64`: 8, `mac`: 6, `ipv4`: 4, `ipv6`: 16, or `fixed_len`) to set `rt_len` accurately.
4. **Hot-Reloading Custom `.trs` Schemas (`rules_view.js`):** If you add a new `builder { ... }` or `action { ... }` block to a `.trs` file under `trs_lib/`, open **Rules** (`Alt+6`) and click **Load Path** (or **Reload .trs** in the Ribbon). The workbench calls `drivers.rules.loadPath('trs_lib')` and refreshes `store.schemas`, making your new protocol immediately selectable in **Inject**.

---

## 11. Step-by-Step Workflow: Dynamic `{var}` Sweeps & ARP/ICMP Reply Verification

Dynamic variables and the **Replies** panel work together across Ethernet and IP protocols just as cleanly as they do on Wi-Fi:

1. **Create an ARP Request Window (`Alt+8`):** Click **+ Window**, select a wired or virtual interface (such as `eth0` or `veth0`), click **Choose protocol…**, and pick **IP/Ethernet → Ethernet/ARP (`1010`)**.
2. **Configure Target Sweep with `{var}`:**
   - Set `op` to `1` (`ARP Request`), `sha` and `spa` to your interface's MAC and IP, and `tha` to `00:00:00:00:00:00`.
   - Enter `{target_ip}` in the `tpa` (Target Protocol Address) field.
   - In **Dynamic `{var}` Arrays**, click **+ Variable**, name it `target_ip`, and enter `192.168.1.1, 192.168.1.2, 192.168.1.254`.
3. **Verify Guardrails & Preview:** Check that the **Guardrail Strip** shows no `undef_var` or `bad_ipv4` errors, then click **Build Hex** to confirm the synthesized ARP frame is `42` bytes (or `28` bytes of ARP payload depending on layer wrapping).
4. **Capture & Watch Replies Live:** Ensure **Capture** (`Alt+1`) is running on the same interface, set **Interval(ms)** to `500` and **Count** to `3`, and click **Start Schedule**. As each ARP Request goes out, the **Replies — ARP Replies** panel at the bottom of **Inject** automatically captures and displays every responding host's ARP Reply (`op=2`) without you having to switch back to **Capture**.

---

## 12. Troubleshooting Common Guardrail & TX Issues

- **`kernel_mon_tx_hazard` when injecting on `mon0`:** If your laptop's built-in Wi-Fi card (such as `rtw89_8852bte`) has both `wlp1s0` and `mon0` active, open **Interfaces** (`Alt+5`) and bring `wlp1s0` **DOWN** before starting scheduled injection on `mon0`. For heavy continuous injection, a dedicated USB monitor-mode adapter avoids shared-radio contention altogether.
- **`beacon_bssid_collision` on phone scans:** Modern Android and iOS devices index Wi-Fi scan results by BSSID (`addr3`). If your lab Beacon reuses a real nearby router's MAC, the phone will overwrite your lab SSID with the real router's Beacon. Always click **Use Lab BSSID** (`02:de:ad:be:ef:01`) or use a locally administered `02:...` address.
- **No replies appearing in the Replies panel:** The **Replies** panel filters `store.packets` from the active **Capture** session. If the hint says `(start Capture on <iface> for live replies)`, switch to **Capture** (`Alt+1`), select the same interface, click **Start**, and return to **Inject** (`Alt+8`).
