# `readwire-http` REST, SSE & Python/JS Driver API

Every view in the Readwire Web Workbench (`web/src/`) and every external automation script talks to the `readwire-http` C11 server strictly through its **HTTP/1.1 + Server-Sent Events (SSE)** API. You can drive Readwire using:

- **Direct HTTP / `curl`** against `http://127.0.0.1:8080`
- **Python SDK** (`drivers/python/nethat_sdk.py`, configurable via `NETHAT_API`)
- **JavaScript ES Module Drivers** (`web/src/drivers/*.js`)
- **C Bridge** (`drivers/c/nethat_bridge.{h,c}`) for direct in-process Bedrock + Trail integration

> **Response Envelope:** JSON endpoints return `{ "ok": true, ... }` on success and `{ "ok": false, "error": "..." }` with an appropriate HTTP status code on failure.

---

## 1. Network Interface Management

| Method & Path | Request Body / Query | Purpose |
| :--- | :--- | :--- |
| `GET /api/interfaces` | — | Lists all host network interfaces, addresses, and UP/DOWN state. |
| `GET /api/interfaces/virtual` | — | Lists virtual interfaces managed by Readwire. |
| `POST /api/interfaces/virtual` | `{"type":"monitor"\|"dummy"\|"veth", "name":"mon0", ...}` | Creates a virtual `monitor`, `dummy`, or `veth` interface. |
| `POST /api/interfaces/delete` | `{"name":"mon0"}` | Deletes a virtual interface. |
| `POST /api/interfaces/state` | `{"name":"mon0", "up":1}` | Brings an interface UP (`1`) or DOWN (`0`). |
| `POST /api/interfaces/rename` | `{"name":"wlan0", "new_name":"mon0"}` | Renames a network interface. |
| `POST /api/interfaces/channel` | `{"name":"mon0", "channel":6}` | Tunes a monitor-mode Wi-Fi interface to the specified RF channel. |

---

## 2. Capture, BPF Filtering, Paging & PCAP Files

| Method & Path | Request Body / Query | Purpose |
| :--- | :--- | :--- |
| `GET /api/status` | — | Returns current capture state (`running`, `source`, `mode`, `datalink`, `filter`). |
| `GET /api/stats` | — | Returns `total_packets`, `total_bytes`, `pps`, `protocols[]`, `talkers[]`, and `ports[]`. |
| `GET /api/filters/presets` | — | Returns categorized built-in BPF filter presets. |
| `POST /api/filter/validate` | `{"filter":"tcp port 443"}` | Root-free BPF syntax check via `bedrock_validate_filter()`. |
| `POST /api/capture/start` | `{"mode":"live"\|"file", "source":"mon0", "filter":"..."}` | Starts live interface capture or offline `.pcap` replay. |
| `POST /api/capture/stop` | `{}` | Stops the active capture session cleanly. |
| `POST /api/capture/filter` | `{"filter":"arp"}` | Compiles and applies a BPF filter live against the session's DLT and re-filters the ring. |
| `POST /api/capture/clear` | `{}` | Clears the in-memory packet ring buffer and resets stats. |
| `GET /api/packets` | `?since=0&limit=50` | Fetches packets with `id > since` (up to `limit`). |
| `GET /api/packets/page` | `?offset=0&limit=50` | Reads a 50-row page from Bedrock's disk-backed `.pcap` recording. |
| `GET /api/capture/conversation` | `?a=MAC1&b=MAC2&limit=300` | Returns packets between `a` and `b` (or all traffic involving `a` if `b` is empty). |
| `POST /api/capture/save` | `{"path":"/tmp/out.pcap"}` | Saves the recorded `.pcap` capture to a server-side path. |
| `POST /api/capture/upload` | Raw binary `.pcap` body | Uploads a `.pcap` file from the client and opens it for inspection. |
| `GET /api/capture/download` | — | Downloads the current `.pcap` recording as a binary file. |

---

## 3. Real-Time SSE Stream (`/api/stream`)

Connect an `EventSource` to `GET /api/stream?since=0` to receive real-time events without polling:

| Event Name | Payload | When Emitted |
| :--- | :--- | :--- |
| `packet` | Decoded packet JSON (`id`, `src`, `dst`, `protocol`, `summary`, `hex`, `bedcode_id`, etc.) | On each newly captured packet. |
| `stats` | Telemetry JSON (`total_packets`, `total_bytes`, `pps`, `protocols`, `talkers`, `ports`) | Periodically while capture is active. |
| `status` | Capture status JSON (`running`, `source`, `datalink`, `filter`) | When capture starts, stops, or changes filter. |
| `clear` | `{}` | When `/api/capture/clear` is called. |

---

## 4. Trail Rules, Synthesis & Scheduled Injection

| Method & Path | Request Body / Query | Purpose |
| :--- | :--- | :--- |
| `GET /api/bedins` | — | Returns loaded `.trs` file count, index count, and rule entries. |
| `POST /api/bedins/load` | `{"path":"trs_lib"}` | Hot-loads or reloads a `.trs` file or directory at runtime. |
| `GET /api/inject/schemas` | — | Lists all `.trs` protocols with `builder` schemas and `action` shortcuts. |
| `GET /api/inject/schema` | `?id=5020` | Returns one protocol's `builder` fields, `enum` maps, `flags` masks, and defaults. |
| `POST /api/inject/build` | `{"bedcode_id":5020, "fields":[{"key":"ssid","value":"Lab"}]}` | Synthesizes raw wire bytes and returns `{ "hex": "...", "len": ... }`. |
| `POST /api/inject/send` | `{"iface":"mon0", "bedcode_id":5020, "fields":[...], "hex":""}` | Synthesizes (or uses raw `hex`) and transmits once on `iface`. |
| `GET /api/inject/jobs` | — | Lists all configured injection jobs and their `sent`/`err` counters. |
| `POST /api/inject/jobs` | Job object (`id`, `iface`, `bedcode_id`, `fields`, `interval_ms`, `count`, ...) | Creates or updates an injection job. |
| `POST /api/inject/jobs/start` | `{"id":1}` | Starts a background periodic injection job. |
| `POST /api/inject/jobs/stop` | `{"id":1}` | Stops a running injection job. |
| `POST /api/inject/jobs/delete` | `{"id":1}` | Deletes an injection job. |

---

## 5. Bedpy Python Engine & Alpine Terminal APIs

### Bedpy (`/api/python/*`)

| Method & Path | Request Body / Query | Purpose |
| :--- | :--- | :--- |
| `GET /api/python/instances` | — | Lists all persistent Python 3 interpreter instances. |
| `POST /api/python/instances` | `{"name":"Watcher"}` | Creates a new isolated Bedpy instance. |
| `POST /api/python/close` | `{"id":1}` | Closes a Bedpy instance. |
| `POST /api/python/rename` | `{"id":1, "name":"Logger"}` | Renames a Bedpy instance. |
| `GET /api/python` | `?id=0&since=0&include_script=0` | Fetches console output since `since` (and optionally the loaded script). |
| `POST /api/python/load` | `{"id":0, "filename":"hook.py", "script":"..."}` | Loads and runs a Python script inside instance `id`. |
| `POST /api/python/exec` | `{"id":0, "input":"print(1+1)"}` | Executes a Python statement/expression in the instance's REPL. |
| `POST /api/python/stop` | `{"id":0}` | Interrupts execution in instance `id`. |
| `POST /api/python/clear` | `{"id":0}` | Clears console output for instance `id`. |

### Alpine Linux & Host PTY (`/api/terminal/*`)

| Method & Path | Request Body / Query | Purpose |
| :--- | :--- | :--- |
| `GET /api/terminal/status` | — | Returns Alpine rootfs bootstrap state and active PTY summary. |
| `GET /api/terminal/sessions` | — | Lists all open terminal PTY sessions. |
| `POST /api/terminal/alpine/bootstrap` | `{}` | Downloads/initializes the rootless Alpine Linux environment. |
| `POST /api/terminal/sync-packets` | `{}` | Exports latest captured packets to `/readwire/packets/latest.json` inside Alpine. |
| `POST /api/terminal/upload` | `?path=/root/script.py` + raw file body | Uploads a file directly into the terminal filesystem. |
| `POST /api/terminal/start` | `{"mode":"alpine"\|"host", "cols":100, "rows":28, "name":""}` | Spawns a new PTY session. |
| `POST /api/terminal/input` | `{"id":1, "b64":"bHMK"}` | Sends base64-encoded keystrokes to PTY `id`. |
| `POST /api/terminal/resize` | `{"id":1, "cols":120, "rows":35}` | Resizes PTY `id`. |
| `POST /api/terminal/rename` | `{"id":1, "name":"Shell 1"}` | Renames PTY `id`. |
| `POST /api/terminal/stop` / `close` | `{"id":1}` | Stops or closes PTY `id`. |
| `GET /api/terminal/stream` | `?id=1&since=0` | SSE stream emitting `output` (`{b64, seq}`), `state`, and `closed` events. |

---

## 6. Copy-Pasteable Examples (Python, JS, curl, C)

### Python (`drivers/python/nethat_sdk.py`)

`nethat_sdk.py` uses only the Python standard library (`urllib.request`, `json`) and respects the `NETHAT_API` environment variable (default `http://127.0.0.1:8080`).

```python
import os
import nethat_sdk as rw

# Optional: point to a remote Readwire instance
os.environ["NETHAT_API"] = "http://127.0.0.1:8080"

print("Interfaces:", rw.interfaces())
rw.start_capture(source="mon0", mode="live", bpf="wlan type mgt subtype beacon")

for pkt in rw.packets(since=0, limit=10).get("packets", []):
    print(pkt["id"], pkt["src"], "->", pkt["dst"], "|", pkt["summary"])

# Build and transmit a Probe Request (5020)
rw.inject_send(
    iface="mon0",
    bedcode_id=5020,
    fields={"addr1": "ff:ff:ff:ff:ff:ff", "addr2": "02:ca:fe:ba:be:01", "ssid": "Readwire_Lab"},
)
```

### JavaScript (`web/src/drivers/*.js`)

```js
import { createHttpDriver } from './drivers/http.js';
import { createCaptureDriver } from './drivers/capture_driver.js';
import { createStreamDriver } from './drivers/stream_driver.js';
import { createInjectDriver } from './drivers/inject_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const capture = createCaptureDriver(http);
const stream = createStreamDriver('http://127.0.0.1:8080');
const inject = createInjectDriver(http);

stream.connect({
  onOpen: () => console.log('SSE connected'),
  onPacket: (pkt) => console.log(`[${pkt.protocol}] ${pkt.src} -> ${pkt.dst}: ${pkt.summary}`),
  onStats: (st) => console.log('PPS:', st.pps),
});

await capture.start({ mode: 'live', source: 'mon0', filter: 'wlan type mgt' });
await inject.sendOnce({
  iface: 'mon0',
  bedcodeId: 5020,
  fields: [
    { key: 'addr1', value: 'ff:ff:ff:ff:ff:ff' },
    { key: 'addr2', value: '02:ca:fe:ba:be:01' },
    { key: 'ssid', value: 'Readwire_Lab' },
  ],
});
```

### curl (REST + SSE)

```bash
# Subscribe to live SSE packet & stats stream
curl -N "http://127.0.0.1:8080/api/stream?since=0"

# Tune mon0 to channel 6 and start capture
curl -s -X POST http://127.0.0.1:8080/api/interfaces/channel \
  -H "Content-Type: application/json" -d '{"name":"mon0","channel":6}' | jq .

curl -s -X POST http://127.0.0.1:8080/api/capture/start \
  -H "Content-Type: application/json" \
  -d '{"mode":"live","source":"mon0","filter":"wlan type mgt subtype beacon"}' | jq .

# Fetch latest 20 packets
curl -s "http://127.0.0.1:8080/api/packets?since=0&limit=20" | jq '.packets[] | {id, src, dst, summary}'
```

### C (`drivers/c/nethat_bridge.h`)

If you are embedding Bedrock + Trail directly in C without HTTP overhead:

```c
#include "nethat_bridge.h"

int process_live_frame(const bedins_engine_t *eng, bedrock_session_t *sess,
                       const bedrock_packet_t *pkt) {
    bedcode_packet_t c_pkt;
    bedins_parsed_t trs_pkt;
    const char *dlt = bedrock_session_datalink_name(sess);

    return nethat_bridge_decode(eng, dlt, pkt, &c_pkt, &trs_pkt);
}
```

---

## 7. Complete Python & JS Driver Method Reference

### Python SDK (`drivers/python/nethat_sdk.py`)

| Function | HTTP Endpoint | Description |
| :--- | :--- | :--- |
| `rw.status(base_url=None)` | `GET /api/status` | Current capture state and DLT. |
| `rw.stats(base_url=None)` | `GET /api/stats` | Packet/byte totals, PPS, top talkers & ports. |
| `rw.interfaces(base_url=None)` | `GET /api/interfaces` | List host interfaces and states. |
| `rw.presets(base_url=None)` | `GET /api/filters/presets` | Built-in BPF filter presets. |
| `rw.packets(since=0, limit=100, base_url=None)` | `GET /api/packets` | Fetch packets since ID `since`. |
| `rw.start_capture(source, mode="live", bpf="", base_url=None)` | `POST /api/capture/start` | Start live or `.pcap` file capture. |
| `rw.stop_capture(base_url=None)` | `POST /api/capture/stop` | Stop active capture. |
| `rw.apply_filter(bpf, base_url=None)` | `POST /api/capture/filter` | Apply live BPF filter. |
| `rw.clear_packets(base_url=None)` | `POST /api/capture/clear` | Clear ring buffer & stats. |
| `rw.bedins(base_url=None)` | `GET /api/bedins` | Inspect loaded `.trs` engine state. |
| `rw.inject_schemas(base_url=None)` | `GET /api/inject/schemas` | List all `.trs` builder schemas. |
| `rw.inject_schema(bedcode_id, base_url=None)` | `GET /api/inject/schema` | Fetch one `.trs` builder schema. |
| `rw.inject_build(bedcode_id, fields, base_url=None)` | `POST /api/inject/build` | Synthesize raw packet bytes from `dict` fields. |
| `rw.inject_send(iface, bedcode_id=0, fields=None, hex_str="", base_url=None)` | `POST /api/inject/send` | Synthesize or send raw hex once on `iface`. |
| `rw.inject_jobs(base_url=None)` | `GET /api/inject/jobs` | List configured background injection jobs. |
| `rw.bedpy_instances(base_url=None)` | `GET /api/python/instances` | List Bedpy Python 3 instances. |
| `rw.bedpy_exec(inst_id, code, base_url=None)` | `POST /api/python/exec` | Execute Python code in Bedpy instance `inst_id`. |

### JavaScript Drivers (`web/src/drivers/`)

| Module | Factory Function | Key Methods |
| :--- | :--- | :--- |
| `http.js` | `createHttpDriver(baseUrl)` | `get(path)`, `post(path, body)` |
| `capture_driver.js` | `createCaptureDriver(http)` | `listInterfaces`, `createVirtualInterface`, `setInterfaceState`, `setInterfaceChannel`, `validateFilter`, `start`, `stop`, `applyFilter`, `getPackets`, `getPacketsPage`, `getConversation`, `savePcap`, `uploadPcap` |
| `stream_driver.js` | `createStreamDriver(baseUrl)` | `connect({ onOpen, onError, onPacket, onStats, onStatus, onClear })`, `close()` |
| `rules_driver.js` | `createRulesDriver(http)` | `getState()`, `loadPath(path)` |
| `inject_driver.js` | `createInjectDriver(http)` | `listSchemas()`, `getSchema(id)`, `build(id, fields)`, `sendOnce(...)`, `listJobs()`, `saveJob(job)`, `startJob(id)`, `stopJob(id)`, `deleteJob(id)` |
| `bedpy_driver.js` | `createBedpyDriver(http)` | `listInstances()`, `createInstance(name)`, `closeInstance(id)`, `renameInstance(id, name)`, `getState(id, since, includeScript)`, `loadScript(id, filename, script)`, `stop(id)`, `exec(id, input)`, `clearConsole(id)` |
| `terminal_driver.js` | `createTerminalDriver(http, baseUrl)` | `getStatus()`, `listSessions()`, `bootstrapAlpine()`, `syncPackets()`, `uploadFile(destPath, file)`, `start(...)`, `sendText(id, text)`, `resize(id, cols, rows)`, `connectStream(id, ...)` |

---

## 8. Common API Integration Tips

- **Remote Hosts & `NETHAT_API`:** By default, `nethat_sdk.py` connects to `http://127.0.0.1:8080`. Set `NETHAT_API=http://192.168.1.50:8080` in your environment—or pass `base_url=...` to any SDK function—to control a headless Readwire node over the network.
- **Handling `ok: false`:** In `http.js`, any non-2xx HTTP status or JSON body with `ok: false` automatically throws an `Error(data.error)`. In `curl` scripts, pipe through `jq -e '.ok == true'` to fail fast on invalid BPF filters or missing interfaces.
- **SSE Reconnection:** `EventSource` in browsers reconnects automatically if the connection drops; in `curl -N` or Python SSE clients, pass `?since=<last_packet_id>` when reconnecting so you never miss packets captured during a brief disconnect.

---

## 9. Quick Verification Script (`curl` + `jq`)

Paste this snippet into any terminal to verify that a running `readwire-http` server is healthy and inspect its interfaces, capture status, and loaded `.trs` schemas in one shot:

```bash
BASE="http://127.0.0.1:8080"
echo "=== Status ==="
curl -s "$BASE/api/status" | jq '{running, source, mode, datalink, filter}'

echo "=== Interfaces ==="
curl -s "$BASE/api/interfaces" | jq '.interfaces[] | {name, up}'

echo "=== Loaded .trs Schemas ==="
curl -s "$BASE/api/inject/schemas" | jq '.schemas | length'
```

If all three commands return clean JSON, your `readwire-http` server, Bedrock capture backend, and Trail `.trs` engine are all up and ready for automation.
