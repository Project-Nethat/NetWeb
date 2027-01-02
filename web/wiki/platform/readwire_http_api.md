# `readwire-http` JavaScript & Python Driver API

Every view in the Readwire Web Workbench (`web/src/`) and every external automation script talks to the `readwire-http` C11 server strictly through its **HTTP/1.1 + Server-Sent Events (SSE)** API. Instead of hand-crafting `fetch()` or `urllib.request` calls, Readwire ships two complete, zero-dependency client libraries:

- **JavaScript ES Module Drivers (`web/src/drivers/*.js`):** Seven composable factory modules (`createHttpDriver`, `createCaptureDriver`, `createStreamDriver`, `createRulesDriver`, `createInjectDriver`, `createBedpyDriver`, `createTerminalDriver`) used by the browser UI and reusable in Node 18+ or Deno.
- **Python SDK (`drivers/python/nethat_sdk.py`):** A single-file, standard-library-only (`urllib.request`, `json`, `os`) Python 3 client that respects `NETHAT_API` (default `http://127.0.0.1:8080`) and works both on the host and inside the Alpine Linux terminal (`/workspace/nethat_sdk.py`).

> **Related Docs:** For raw HTTP/SSE wire schemas and `curl` commands, see [REST & SSE Endpoint Reference](readwire_http_rest_sse.md). For in-process C embedding without HTTP, see `drivers/c/nethat_bridge.{h,c}`.

---

## 1. Base HTTP Transport (`web/src/drivers/http.js`)

All JSON-based JavaScript drivers wrap an `http` object created by `createHttpDriver(baseUrl = '')`:

| Property / Method | Signature | Behavior |
| :--- | :--- | :--- |
| `http.baseUrl` | `string` | The configured base URL (empty string `''` for same-origin browser requests, or e.g. `'http://127.0.0.1:8080'`). |
| `http.get(path)` | `async (path: string) => Promise<object>` | Issues `GET ${baseUrl}${path}`. Parses JSON; throws `Error(data.error \|\| 'HTTP <status>')` if `!res.ok \|\| data.ok === false`. |
| `http.post(path, body)` | `async (path: string, body?: object) => Promise<object>` | Issues `POST ${baseUrl}${path}` with `Content-Type: application/json` and `JSON.stringify(body)` when `body !== undefined`. Throws on non-2xx or `data.ok === false`. |

```js
import { createHttpDriver } from './drivers/http.js';

// Same-origin in the browser, or explicit host in standalone scripts
const http = createHttpDriver('http://127.0.0.1:8080');

try {
  const status = await http.get('/api/status');
  console.log('Capture running:', status.running, 'Source:', status.source);
} catch (err) {
  console.error('API error:', err.message);
}
```

---

## 2. Capture, Interfaces, Filters & PCAP (`web/src/drivers/capture_driver.js`)

`createCaptureDriver(http)` exposes **21 methods** covering host/virtual interfaces, BPF presets & validation, capture lifecycle, ring/disk paging, conversation extraction, and `.pcap` import/export.

### Complete Method Reference

| Method | Parameters | HTTP Endpoint | Description |
| :--- | :--- | :--- | :--- |
| `listInterfaces()` | — | `GET /api/interfaces` | Lists host NICs, loopback/up/running flags, and IP addresses. |
| `listVirtualInterfaces()` | — | `GET /api/interfaces/virtual` | Lists `capabilities` (`ip`, `iw`, `root`) and managed `virtual[]` interfaces. |
| `createVirtualInterface(spec)` | `spec: { name, type, parent?, peer?, ip_cidr?, vlan_id?, channel?, mtu?, bring_up? }` | `POST /api/interfaces/virtual` | Creates a `dummy`, `veth`, `vlan`, or `monitor` interface. |
| `deleteVirtualInterface(name)` | `name: string` | `POST /api/interfaces/delete` | Deletes a virtual interface. |
| `setInterfaceState(name, up)` | `name: string, up: boolean\|number` | `POST /api/interfaces/state` | Brings interface UP (`1`) or DOWN (`0`). |
| `renameInterface(name, newName)` | `name: string, newName: string` | `POST /api/interfaces/rename` | Renames an interface via `ip link set`. |
| `setInterfaceChannel(name, channel)` | `name: string, channel: number\|string` | `POST /api/interfaces/channel` | Tunes a Wi-Fi monitor interface to RF channel `1..196`. |
| `listPresets()` | — | `GET /api/filters/presets` | Returns the 19 built-in BPF filter presets. |
| `validateFilter(filter)` | `filter: string` | `POST /api/filter/validate` | Root-free BPF syntax check (`{ valid, filter, error }`). |
| `getStatus()` | — | `GET /api/status` | Returns current capture state, source, datalink, and totals. |
| `getStats()` | — | `GET /api/stats` | Returns `pps`, `bps`, `protocols[]`, `top_talkers[]`, `top_ports[]`, and `timeseries`. |
| `getPackets(since = 0, limit = 50)` | `since?: number, limit?: number` | `GET /api/packets?since=...&limit=...` | Fetches packets from the 50-slot in-memory ring with `id > since`. |
| `getPacketsPage(offset = 0, limit = 50)` | `offset?: number, limit?: number` | `GET /api/packets/page?offset=...&limit=...` | Reads a page directly from Bedrock's disk-backed `.pcap` recording. |
| `getConversation(a, b, limit = 300)` | `a: string, b?: string, limit?: number` | `GET /api/capture/conversation?a=...&b=...&limit=...` | Extracts packets between `a` and `b` (or all packets involving `a` if `b` is empty). |
| `savePcap(path)` | `path: string` | `POST /api/capture/save` | Saves the recorded `.pcap` to a server-side filesystem path. |
| `uploadPcap(file)` | `file: Blob \| File \| Uint8Array` | `POST /api/capture/upload` | Uploads raw binary `.pcap` bytes via `fetch('/api/capture/upload')` and opens it offline. |
| `downloadPcapUrl()` | — | *(returns `'/api/capture/download'`)* | Returns the URL to download the active session `.pcap`. |
| `start(payload)` | `payload: { mode: 'live'\|'file', source: string, filter?: string }` | `POST /api/capture/start` | Starts live interface capture or offline `.pcap` replay. |
| `stop()` | — | `POST /api/capture/stop` | Stops the active capture session cleanly. |
| `applyFilter(filter)` | `filter: string` | `POST /api/capture/filter` | Compiles and applies a BPF filter live and re-filters the ring buffer. |
| `clear()` | — | `POST /api/capture/clear` | Clears the in-memory ring buffer and resets stats. |

```js
import { createHttpDriver } from './drivers/http.js';
import { createCaptureDriver } from './drivers/capture_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const capture = createCaptureDriver(http);

// 1. Create a monitor interface on wlan0, channel 6, and bring wlan0 down
await capture.setInterfaceState('wlan0', false);
await capture.createVirtualInterface({
  name: 'mon0',
  type: 'monitor',
  parent: 'wlan0',
  channel: 6,
  bring_up: 1,
});

// 2. Validate BPF filter, start capture, and page through disk .pcap
const check = await capture.validateFilter('type mgt subtype beacon');
if (check.valid) {
  await capture.start({ mode: 'live', source: 'mon0', filter: check.filter });
}

const page1 = await capture.getPacketsPage(0, 50);
console.log('First page packets:', page1.packets.length);
```

---

## 3. Real-Time SSE Stream Driver (`web/src/drivers/stream_driver.js`)

`createStreamDriver(baseUrl = '')` wraps the browser's `EventSource` against `/api/stream?since=0`.

| Method | Parameters | Behavior |
| :--- | :--- | :--- |
| `connect(handlers)` | `{ onOpen?, onError?, onPacket?, onStats?, onStatus?, onClear? }` | Closes any existing `EventSource`, opens `${baseUrl}/api/stream?since=0`, and dispatches parsed JSON payloads to each callback. |
| `close()` | — | Closes the active `EventSource` and resets internal state to `null`. |

```js
import { createStreamDriver } from './drivers/stream_driver.js';

const stream = createStreamDriver('http://127.0.0.1:8080');

stream.connect({
  onOpen: () => console.log('SSE stream connected'),
  onError: () => console.warn('SSE reconnecting or closed'),
  onPacket: (pkt) => console.log(`#${pkt.id} [${pkt.protocol}] ${pkt.src} -> ${pkt.dst}: ${pkt.summary}`),
  onStats: (st) => console.log(`PPS: ${st.pps} | Total: ${st.total_packets}`),
  onStatus: (s) => console.log('Status changed:', s.running),
  onClear: () => console.log('Ring buffer cleared'),
});

// Later, when shutting down:
// stream.close();
```

---

## 4. Trail `.trs` Rules Driver (`web/src/drivers/rules_driver.js`)

`createRulesDriver(http)` inspects and hot-reloads the `.trs` rule library:

| Method | Parameters | HTTP Endpoint | Description |
| :--- | :--- | :--- | :--- |
| `getState()` | — | `GET /api/bedins` | Returns `{ path, file_count, index_count, entries[] }`. |
| `loadPath(path)` | `path: string` | `POST /api/bedins/load` | Hot-loads a `.trs` file or directory and returns `{ ok, state }`. |

```js
import { createHttpDriver } from './drivers/http.js';
import { createRulesDriver } from './drivers/rules_driver.js';

const rules = createRulesDriver(createHttpDriver('http://127.0.0.1:8080'));
const state = await rules.getState();
console.log(`Loaded ${state.file_count} .trs files (${state.index_count} dispatch rules)`);

// Hot-reload after editing a custom .trs file
await rules.loadPath('trs_lib');
```

---

## 5. Packet Synthesis & Scheduled Injection (`web/src/drivers/inject_driver.js`)

`createInjectDriver(http)` exposes **9 methods** for inspecting `.trs` builder schemas, synthesizing raw frames, sending one-shot packets, and managing up to 16 background injection jobs.

| Method | Parameters | HTTP Endpoint | Description |
| :--- | :--- | :--- | :--- |
| `listSchemas()` | — | `GET /api/inject/schemas` | Lists all `.trs` protocols with `builder` schemas. |
| `getSchema(bedcodeId)` | `bedcodeId: number\|string` | `GET /api/inject/schema?id=...` | Returns fields, enums, flags, defaults, and `action` shortcuts for `bedcodeId`. |
| `build(bedcodeId, fields)` | `bedcodeId: number, fields: Array<{key, value}>` | `POST /api/inject/build` | Synthesizes raw wire bytes and returns `{ ok, length, hex }`. |
| `sendOnce(opts)` | `{ iface, bedcodeId?, fields?, hex? }` | `POST /api/inject/send` | Synthesizes (or uses raw `hex`) and transmits once on `iface`. |
| `listJobs()` | — | `GET /api/inject/jobs` | Lists all configured injection jobs (`{ ok, jobs[] }`). |
| `saveJob(job)` | `job: { id?, name?, iface, bedcode_id?, use_raw_hex?, raw_hex?, interval_ms?, count?, fields?, vars? }` | `POST /api/inject/jobs` | Creates (when `id` omitted/`0`) or updates a job; returns `{ ok, id, jobs[] }`. |
| `startJob(id)` | `id: number` | `POST /api/inject/jobs/start` | Starts background periodic TX for job `id`. |
| `stopJob(id)` | `id: number` | `POST /api/inject/jobs/stop` | Stops background TX for job `id`. |
| `deleteJob(id)` | `id: number` | `POST /api/inject/jobs/delete` | Deletes job `id`. |

```js
import { createHttpDriver } from './drivers/http.js';
import { createInjectDriver } from './drivers/inject_driver.js';

const inject = createInjectDriver(createHttpDriver('http://127.0.0.1:8080'));

// Build a Probe Request (5020) without transmitting
const built = await inject.build(5020, [
  { key: 'addr1', value: 'ff:ff:ff:ff:ff:ff' },
  { key: 'addr2', value: '02:ca:fe:ba:be:01' },
  { key: 'ssid', value: 'Readwire_Lab' },
]);
console.log(`Built ${built.length} bytes: ${built.hex}`);

// Create and start a scheduled Beacon job cycling two SSIDs every 100 ms
const created = await inject.saveJob({
  name: 'Dual-SSID Lab',
  iface: 'mon0',
  bedcode_id: 5010,
  interval_ms: 100,
  count: 50,
  fields: [{ key: 'ssid', value: '{net}' }],
  vars: [{ name: 'net', values: ['Lab_Alpha', 'Lab_Beta'] }],
});
await inject.startJob(created.id);
```

---

## 6. Bedpy Multi-Instance Driver (`web/src/drivers/bedpy_driver.js`)

`createBedpyDriver(http)` controls up to **12** isolated Python 3 interpreter instances:

| Method | Parameters | HTTP Endpoint | Description |
| :--- | :--- | :--- | :--- |
| `listInstances()` | — | `GET /api/python/instances` | Lists all active Bedpy instances (`id`, `active`, `name`, `filename`). |
| `createInstance(name = '')` | `name?: string` | `POST /api/python/instances` | Creates a new isolated Python namespace. |
| `closeInstance(id)` | `id: number` | `POST /api/python/close` | Closes instance `id`. |
| `renameInstance(id, name)` | `id: number, name: string` | `POST /api/python/rename` | Renames instance `id`. |
| `getState(id = 0, since = 0, includeScript = false)` | `id?, since?, includeScript?` | `GET /api/python?id=...&since=...&include_script=...` | Fetches console lines with `seq > since` and optionally the loaded script source. |
| `loadScript(id, filename, script)` | `id: number, filename: string, script: string` | `POST /api/python/load` | Compiles and runs `script` inside instance `id`, activating any `@nethat.on_*` hooks. |
| `stop(id = 0)` | `id?: number` | `POST /api/python/stop` | Clears all registered packet hooks in instance `id`. |
| `exec(id, input)` | `id: number, input: string` | `POST /api/python/exec` | Evaluates a single REPL expression or statement in instance `id`. |
| `clearConsole(id = 0)` | `id?: number` | `POST /api/python/clear` | Clears console output for instance `id`. |

```js
import { createHttpDriver } from './drivers/http.js';
import { createBedpyDriver } from './drivers/bedpy_driver.js';

const bedpy = createBedpyDriver(createHttpDriver('http://127.0.0.1:8080'));
const created = await bedpy.createInstance('eapol-monitor');
const instId = created.state.id;

await bedpy.loadScript(instId, 'eapol.py', `
import nethat
@nethat.on_id(4000)
def on_eapol(pkt):
    nethat.alert(f"EAPOL #{pkt['id']}: {pkt['summary']}")
`);

await bedpy.exec(instId, 'print("Hook active:", nethat.stats().get("running"))');
const state = await bedpy.getState(instId, 0, false);
console.log(state.console.map((l) => l.text).join('\n'));
```

---

## 7. Alpine & Host PTY Terminal Driver (`web/src/drivers/terminal_driver.js`)

`createTerminalDriver(http, baseUrl = '')` manages Alpine rootfs bootstrapping, packet sync, file uploads, PTY lifecycle, and multi-session SSE streams.

| Method | Parameters | HTTP Endpoint / Behavior |
| :--- | :--- | :--- |
| `getStatus()` | — | `GET /api/terminal/status` |
| `listSessions()` | — | `GET /api/terminal/sessions` |
| `bootstrapAlpine()` | — | `POST /api/terminal/alpine/bootstrap` |
| `syncPackets()` | — | `POST /api/terminal/sync-packets` |
| `uploadFile(destPath, file)` | `destPath: string, file: Blob \| File` | `POST /api/terminal/upload?path=...` (direct `fetch` with raw body). |
| `start(mode = 'alpine', cols = 100, rows = 28, name = '')` | `mode?, cols?, rows?, name?` | `POST /api/terminal/start` |
| `stop(id = 0)` | `id?: number` | `POST /api/terminal/stop` |
| `close(id)` | `id: number` | `POST /api/terminal/close` |
| `rename(id, name)` | `id: number, name: string` | `POST /api/terminal/rename` |
| `resize(id, cols, rows)` | `id: number, cols: number, rows: number` | `POST /api/terminal/resize` |
| `sendText(id, text)` | `id: number, text: string` | UTF-8 encodes `text` → base64 → `POST /api/terminal/input`. |
| `connectStream(id, callbacks)` | `id, { since?, onOutput?, onState?, onClosed?, onError? }` | Opens `EventSource('/api/terminal/stream?id=...&since=...')`, decodes base64 `output` into `Uint8Array`, and tracks stream in `streams` Map. |
| `hasStream(id)` | `id: number` | Returns `true` if an `EventSource` is open for `id`. |
| `closeStream(id)` | `id: number` | Closes the `EventSource` for `id`. |
| `closeAllStreams()` | — | Closes every open terminal `EventSource`. |

```js
import { createHttpDriver } from './drivers/http.js';
import { createTerminalDriver } from './drivers/terminal_driver.js';

const baseUrl = 'http://127.0.0.1:8080';
const term = createTerminalDriver(createHttpDriver(baseUrl), baseUrl);

const st = await term.getStatus();
if (st.alpine.state !== 'ready') {
  await term.bootstrapAlpine();
}

const started = await term.start('alpine', 100, 28, 'probe-shell');
const sid = started.pty.id;

term.connectStream(sid, {
  onOutput: (bytes) => process.stdout?.write?.(bytes) ?? console.log(new TextDecoder().decode(bytes)),
  onClosed: () => console.log('Terminal closed'),
});

await term.sendText(sid, 'nethat-api status\n');
```

---

## 8. Python SDK (`drivers/python/nethat_sdk.py`)

`nethat_sdk.py` uses only the Python standard library (`urllib.request`, `json`, `os`) and defaults to `os.environ.get("NETHAT_API", "http://127.0.0.1:8080")`. Every function accepts an optional `base_url=None` keyword argument to target a different host/port without mutating `os.environ`.

### Complete Python Function Reference

| Function | HTTP Endpoint | Description |
| :--- | :--- | :--- |
| `status(base_url=None)` | `GET /api/status` | Current capture state, source, filter, and datalink. |
| `stats(base_url=None)` | `GET /api/stats` | Packet/byte totals, PPS, BPS, top talkers, top ports, time-series. |
| `interfaces(base_url=None)` | `GET /api/interfaces` | List host interfaces, flags, and addresses. |
| `presets(base_url=None)` | `GET /api/filters/presets` | Built-in BPF filter presets. |
| `packets(since=0, limit=100, base_url=None)` | `GET /api/packets` | Fetch decoded packets with `id > since`. |
| `start_capture(source, mode="live", bpf="", base_url=None)` | `POST /api/capture/start` | Start live interface capture or offline `.pcap` replay. |
| `stop_capture(base_url=None)` | `POST /api/capture/stop` | Stop active capture. |
| `apply_filter(bpf, base_url=None)` | `POST /api/capture/filter` | Apply BPF filter live and re-filter the ring buffer. |
| `clear_packets(base_url=None)` | `POST /api/capture/clear` | Clear ring buffer and reset counters. |
| `bedins(base_url=None)` | `GET /api/bedins` | Inspect loaded `.trs` files and dispatch index. |
| `inject_schemas(base_url=None)` | `GET /api/inject/schemas` | List all `.trs` builder schemas. |
| `inject_schema(bedcode_id, base_url=None)` | `GET /api/inject/schema` | Fetch one `.trs` builder schema by ID. |
| `inject_build(bedcode_id, fields, base_url=None)` | `POST /api/inject/build` | Synthesize raw packet bytes from a Python `dict` of `fields`. |
| `inject_send(iface, bedcode_id=0, fields=None, hex_str="", base_url=None)` | `POST /api/inject/send` | Synthesize from `fields` or send raw `hex_str` once on `iface`. |
| `inject_jobs(base_url=None)` | `GET /api/inject/jobs` | List configured background injection jobs. |
| `bedpy_instances(base_url=None)` | `GET /api/python/instances` | List all Bedpy Python 3 instances. |
| `bedpy_exec(inst_id, code, base_url=None)` | `POST /api/python/exec` | Execute Python code in Bedpy instance `inst_id`. |

### End-to-End Python Automation Example

```python
import time
import urllib.error
import nethat_sdk as rw

NODE = "http://127.0.0.1:8080"

# 1. Inspect interfaces & .trs rules
ifaces = rw.interfaces(base_url=NODE)["interfaces"]
print("Available NICs:", [i["name"] for i in ifaces if i["up"]])
print("Loaded .trs rules:", rw.bedins(base_url=NODE)["index_count"])

# 2. Start capture on mon0 with a beacon filter
rw.clear_packets(base_url=NODE)
rw.start_capture(source="mon0", mode="live", bpf="type mgt subtype beacon", base_url=NODE)
time.sleep(1.5)

# 3. Read captured packets & live stats
pkts = rw.packets(since=0, limit=10, base_url=NODE)["packets"]
for p in pkts:
    print(f"#{p['id']} [{p['protocol']}] {p['src']} -> {p['dst']} | {p['summary']}")

print("Live PPS:", rw.stats(base_url=NODE)["pps"])

# 4. Synthesize first, inspect hex, then transmit
built = rw.inject_build(
    5020,
    {"addr1": "ff:ff:ff:ff:ff:ff", "addr2": "02:ca:fe:ba:be:01", "ssid": "Readwire_Lab"},
    base_url=NODE,
)
print(f"Synthesized {built['length']} bytes: {built['hex'][:40]}...")

try:
    rw.inject_send(
        iface="mon0",
        bedcode_id=5020,
        fields={"addr1": "ff:ff:ff:ff:ff:ff", "addr2": "02:ca:fe:ba:be:01", "ssid": "Readwire_Lab"},
        base_url=NODE,
    )
except urllib.error.HTTPError as e:
    print("TX failed:", e.code, e.read().decode())

# 5. Drive an embedded Bedpy instance remotely
insts = rw.bedpy_instances(base_url=NODE)["instances"]
if insts:
    rw.bedpy_exec(insts[0]["id"], "nethat.alert('Triggered from nethat_sdk.py')", base_url=NODE)

rw.stop_capture(base_url=NODE)
```

---

## 9. C Bridge & Integration Best Practices

- **Direct C Integration (`drivers/c/nethat_bridge.h`):** If you are writing a high-throughput C tool on the same host and want zero HTTP serialization overhead, link against `nethat_bridge.{h,c}` to call `nethat_bridge_decode(eng, dlt, pkt, &c_pkt, &trs_pkt)` directly in-process.
- **Error Handling in JS vs. Python:** `http.js` automatically parses `data.error` and throws `new Error(...)` on any non-2xx response or `ok: false`. In Python, `urllib.request.urlopen()` raises `urllib.error.HTTPError` on 4xx/5xx responses; read `e.read().decode()` and parse JSON `["error"]` to surface server validation messages cleanly.
- **Remote Nodes & `NETHAT_API`:** Keep `readwire-http` bound to `127.0.0.1` and forward port `8080` over SSH (`ssh -L 8080:127.0.0.1:8080 probe`), then point `NETHAT_API=http://127.0.0.1:8080` or `createHttpDriver('http://127.0.0.1:8080')` at the tunnel.
