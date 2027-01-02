# `readwire-http` REST & SSE Endpoint Reference

Every feature of the Readwire Web Workbench, Python SDK (`nethat_sdk.py`), and Alpine CLI (`nethat-api`) is powered by the **HTTP/1.1 + Server-Sent Events (SSE)** API served by `http_server.c`, `http_inject.c`, and `http_terminal.c`.

> **Tip:** All examples below assume the default bind address `http://127.0.0.1:8080`. Request headers are capped at **16,384 bytes** (`NH_MAX_REQ_HEADER`) and request bodies at **262,144 bytes / 256 KiB** (`NH_MAX_REQ_BODY`). Non-SSE responses include `Cache-Control: no-store` and `Connection: close`.

---

## 1. Conventions & Error Envelope

- **Success Responses:** Return HTTP `200 OK` with `Content-Type: application/json; charset=utf-8` (except binary `.pcap` downloads and static files). Most mutation endpoints include `"ok": true`.
- **Error Responses:** Return `400 Bad Request`, `404 Not Found`, `409 Conflict`, or `500 Internal Server Error` with a uniform JSON body:
  ```json
  { "ok": false, "error": "human-readable explanation" }
  ```
- **Static Web Assets (`http_server.c`):**
  - `GET /` and `GET /index.html` → serves `<web_dir>/index.html` (`text/html; charset=utf-8`).
  - `GET /<rel_path>` (any path not starting with `/api/`) → serves `<web_dir>/<rel_path>` via `static_load_file()` (max 8 MiB, alphanumeric/`._-` only, no `..`). Returns `404` JSON error if missing.

---

## 2. Capture, BPF Filtering, Paging & PCAP Endpoints (`http_server.c`)

### `GET /api/status`
Returns the current capture session state.

**Response (`200 OK`):**
```json
{
  "running": true,
  "mode": "live",
  "source": "mon0",
  "filter": "type mgt subtype beacon",
  "datalink": "IEEE802_11_RADIO",
  "total_packets": 1420,
  "total_bytes": 284910,
  "truncated": 0,
  "saved_pcap": "",
  "has_recording": true,
  "error": ""
}
```
```bash
curl -s http://127.0.0.1:8080/api/status | jq .
```

### `GET /api/stats`
Returns cumulative counters, top protocols, top talkers, top ports, and a 60-second rolling time-series (`NH_TIME_BUCKETS = 60`).

**Response (`200 OK`):**
```json
{
  "running": true,
  "mode": "live",
  "source": "mon0",
  "filter": "",
  "datalink": "IEEE802_11_RADIO",
  "error": "",
  "total_packets": 1420,
  "total_bytes": 284910,
  "truncated": 0,
  "pps": 42,
  "bps": 8412,
  "elapsed_sec": 33.8,
  "last_id": 1420,
  "protocols": [{ "name": "802.11", "count": 1390, "bytes": 278000 }],
  "top_talkers": [{ "addr": "aa:bb:cc:dd:ee:ff", "count": 612, "bytes": 120400 }],
  "top_ports": [{ "port": 443, "proto": "TCP", "count": 28 }],
  "timeseries": { "packets": [0, 12, 42], "bytes": [0, 2400, 8412] }
}
```
```bash
curl -s http://127.0.0.1:8080/api/stats | jq '{pps, total_packets, protocols}'
```

### `GET /api/filters/presets`
Returns the 19 built-in BPF filter presets from `k_filter_presets[]`.

**Response (`200 OK`):**
```json
{
  "presets": [
    { "label": "All Traffic", "filter": "", "description": "Capture every packet on the interface" },
    { "label": "Wi-Fi Beacons", "filter": "type mgt subtype beacon", "description": "Access point beacon broadcasts (monitor mode)" }
  ]
}
```
```bash
curl -s http://127.0.0.1:8080/api/filters/presets | jq '.presets[] | {label, filter}'
```

### `POST /api/filter/validate`
Validates a BPF filter expression without root privileges (`bedrock_validate_filter()`, with `DLT_IEEE802_11_RADIO` fallback for 802.11 filters).

**Request Body:** `{ "filter": "type mgt subtype beacon" }`  
**Response (`200 OK`):** `{ "valid": true, "filter": "type mgt subtype beacon", "error": "" }` (or `"valid": false` with libpcap syntax error).
```bash
curl -s -X POST http://127.0.0.1:8080/api/filter/validate \
  -H "Content-Type: application/json" -d '{"filter":"tcp port 443"}' | jq .
```

### `POST /api/capture/start`
Stops any active capture and starts a new live or offline `.pcap` session.

**Request Body:**
```json
{
  "mode": "live",
  "source": "mon0",
  "filter": "type mgt subtype beacon"
}
```
*(Accepts `"interface"` as a fallback alias for `"source"`; `"mode"` may be `"live"` or `"file"`.)*  
**Response (`200 OK`):** `{ "ok": true, "status": { ... } }` (`400 Bad Request` if `source` is missing or `bedrock_open` / BPF compile fails).
```bash
curl -s -X POST http://127.0.0.1:8080/api/capture/start \
  -H "Content-Type: application/json" \
  -d '{"mode":"live","source":"eth0","filter":"port 53"}' | jq .
```

### `POST /api/capture/stop`
Stops the active capture thread and closes the `bedrock_session_t` and `.pcap` recorder.

**Request Body:** `{}`  
**Response (`200 OK`):** `{ "ok": true, "status": { ... } }`
```bash
curl -s -X POST http://127.0.0.1:8080/api/capture/stop -d '{}' | jq .
```

### `POST /api/capture/filter`
Compiles and applies a BPF filter live against the active session's real datalink, then re-filters the 50-packet in-memory ring buffer and rebuilds analytics.

**Request Body:** `{ "filter": "arp" }`  
**Response (`200 OK`):** `{ "ok": true, "filter": "arp", "status": { ... }, "stats": { ... }, "packets": [ ... ] }` (`400` on invalid BPF).
```bash
curl -s -X POST http://127.0.0.1:8080/api/capture/filter \
  -H "Content-Type: application/json" -d '{"filter":"icmp or arp"}' | jq '.packets | length'
```

### `POST /api/capture/clear`
Clears the 50-packet ring buffer, resets counters and `next_id` to `1`, and wakes SSE listeners.

**Request Body:** `{}`  
**Response (`200 OK`):** `{ "ok": true }`
```bash
curl -s -X POST http://127.0.0.1:8080/api/capture/clear -d '{}' | jq .
```

### `GET /api/packets`
Fetches packets from the in-memory ring buffer (`NH_RING_SIZE = 50`) with `id > since`.

**Query Parameters:** `since` (uint64, default `0`), `limit` (uint64, default `200`).  
**Response (`200 OK`):** `{ "packets": [ <stored_packet_json>, ... ] }` where each packet contains `id`, `ts_us`, `cap_len`, `wire_len`, `bedcode_id`, `bedcode_ids[]`, `protocol`, `src`, `dst`, `has_ports`, `src_port`, `dst_port`, `payload_offset`, `payload_len`, `truncated`, `summary`, `fields[]`, `bedins_tree`, and `hex`.
```bash
curl -s "http://127.0.0.1:8080/api/packets?since=0&limit=10" | jq '.packets[] | {id, protocol, summary}'
```

### `GET /api/packets/page`
Reads a page of packets directly from the recorded `.pcap` file on disk (`/tmp/readwire_session_<pid>.pcap` or offline file).

**Query Parameters:** `offset` (uint64, default `0`), `limit` (uint64, default `50`, clamped to `50` if `0` or `> 250`).  
**Response (`200 OK`):** `{ "packets": [ ... ] }` (`500` if disk `.pcap` cannot be opened).
```bash
curl -s "http://127.0.0.1:8080/api/packets/page?offset=50&limit=50" | jq '.packets | length'
```

### `GET /api/capture/conversation`
Extracts packets exchanged between address `a` and address `b` (or all packets involving `a` if `b` is omitted/empty) from the recorded `.pcap` (falling back to the ring buffer).

**Query Parameters:** `a` (URL-encoded address), `b` (URL-encoded address, optional), `limit` (uint64, default `300`, max `500`).  
**Response (`200 OK`):** `{ "packets": [ ... ] }`
```bash
curl -s "http://127.0.0.1:8080/api/capture/conversation?a=192.168.1.10&b=192.168.1.1&limit=100" | jq .
```

### `POST /api/capture/save`
Copies the current recorded `.pcap` to a server-side filesystem path.

**Request Body:** `{ "path": "/tmp/lab_capture.pcap" }`  
**Response (`200 OK`):** `{ "ok": true, "path": "/tmp/lab_capture.pcap" }` (`400` if no session recording exists or write fails).
```bash
curl -s -X POST http://127.0.0.1:8080/api/capture/save \
  -H "Content-Type: application/json" -d '{"path":"/tmp/lab.pcap"}' | jq .
```

### `POST /api/capture/upload`
Uploads a raw binary `.pcap` file (minimum 24 bytes, max 256 KiB per `NH_MAX_REQ_BODY`) to `/tmp/nethat_upload_<pid>.pcap` and immediately opens it as an offline capture.

**Request Body:** Raw binary `.pcap` bytes.  
**Response (`200 OK`):** `{ "ok": true, "path": "/tmp/nethat_upload_1234.pcap", "status": { ... } }`
```bash
curl -s -X POST http://127.0.0.1:8080/api/capture/upload --data-binary @sample.pcap | jq .
```

### `GET /api/capture/download`
Downloads the active session `.pcap` file with `Content-Type: application/vnd.tcpdump.pcap`. Returns `404` if no capture has been recorded yet.
```bash
curl -s http://127.0.0.1:8080/api/capture/download -o session.pcap
```

---

## 3. Live Packet & Telemetry SSE Stream (`GET /api/stream`)

Connect an `EventSource` or streaming HTTP client to `GET /api/stream?since=0` (`since` defaults to `0`).

| SSE Event Name | Payload Schema | When Emitted |
| :--- | :--- | :--- |
| `stats` | Full `GET /api/stats` JSON object | Immediately on connect, then every **1 second** (`1,000,000 µs`). |
| `packet` | Full `<stored_packet_json>` object (with `id: <seq>`) | Whenever new packets arrive in `mgr->ring` (batched up to **32** per flush). |
| `: keepalive` | SSE comment heartbeat | Every **500 ms** when idle between `stats` ticks. |

```bash
curl -N "http://127.0.0.1:8080/api/stream?since=0"
```

---

## 4. Network Interface Management (`http_server.c`)

### `GET /api/interfaces`
Lists all host interfaces discovered by `bedrock_list_interfaces()`.

**Response (`200 OK`):**
```json
{
  "interfaces": [
    {
      "name": "eth0",
      "description": "",
      "loopback": false,
      "up": true,
      "running": true,
      "addresses": ["192.168.1.42", "fe80::1"]
    }
  ]
}
```
```bash
curl -s http://127.0.0.1:8080/api/interfaces | jq '.interfaces[] | {name, up, addresses}'
```

### `GET /api/interfaces/virtual`
Lists system capabilities (`ip`, `iw`, `root`) and virtual interfaces tracked by `viface_mgr_t`.

**Response (`200 OK`):**
```json
{
  "capabilities": { "ip": true, "iw": true, "root": true },
  "virtual": [
    { "name": "mon0", "type": "monitor", "parent": "wlan0", "peer": "", "ip_cidr": "", "vlan_id": 0, "channel": 6, "mtu": 0, "up": true }
  ]
}
```
```bash
curl -s http://127.0.0.1:8080/api/interfaces/virtual | jq .
```

### `POST /api/interfaces/virtual`
Creates a virtual `dummy`, `veth`, `vlan`, or `monitor` interface.

**Request Body:**
```json
{
  "name": "mon0",
  "type": "monitor",
  "parent": "wlan0",
  "peer": "",
  "ip_cidr": "",
  "vlan_id": 0,
  "channel": 6,
  "mtu": 0,
  "bring_up": 1
}
```
**Response (`200 OK`):** `{ "ok": true, "name": "mon0", "state": { ... } }` (`400` on validation or `ip`/`iw` error).
```bash
curl -s -X POST http://127.0.0.1:8080/api/interfaces/virtual \
  -H "Content-Type: application/json" \
  -d '{"name":"mon0","type":"monitor","parent":"wlan0","channel":6,"bring_up":1}' | jq .
```

### `POST /api/interfaces/delete`
Deletes a virtual interface (`iw dev <name> del` for monitor interfaces, `ip link del <name>` otherwise).

**Request Body:** `{ "name": "mon0" }`  
**Response (`200 OK`):** `{ "ok": true, "state": { ... } }`
```bash
curl -s -X POST http://127.0.0.1:8080/api/interfaces/delete \
  -H "Content-Type: application/json" -d '{"name":"mon0"}' | jq .
```

### `POST /api/interfaces/state`
Brings an interface UP (`up: 1`) or DOWN (`up: 0`).

**Request Body:** `{ "name": "wlan0", "up": 0 }`  
**Response (`200 OK`):** `{ "ok": true }`
```bash
curl -s -X POST http://127.0.0.1:8080/api/interfaces/state \
  -H "Content-Type: application/json" -d '{"name":"wlan0","up":0}' | jq .
```

### `POST /api/interfaces/rename`
Renames an interface (`ip link set down` → `name <new_name>` → `up`).

**Request Body:** `{ "name": "wlan0", "new_name": "wlan_lab" }`  
**Response (`200 OK`):** `{ "ok": true }`
```bash
curl -s -X POST http://127.0.0.1:8080/api/interfaces/rename \
  -H "Content-Type: application/json" -d '{"name":"dummy0","new_name":"lab0"}' | jq .
```

### `POST /api/interfaces/channel`
Tunes a Wi-Fi monitor interface to channel `1..196` via `iw dev <name> set channel <channel>`.

**Request Body:** `{ "name": "mon0", "channel": 6 }`  
**Response (`200 OK`):** `{ "ok": true }`
```bash
curl -s -X POST http://127.0.0.1:8080/api/interfaces/channel \
  -H "Content-Type: application/json" -d '{"name":"mon0","channel":36}' | jq .
```

---

## 5. Trail `.trs` Rules & Synthesis / Injection (`http_server.c`, `http_inject.c`)

### `GET /api/bedins`
Returns the loaded `.trs` directory/file path, file count, dispatch index count, and every index entry.

**Response (`200 OK`):**
```json
{
  "path": "trs_lib",
  "file_count": 24,
  "index_count": 48,
  "entries": [
    { "bedcode_id": 5010, "condition": "type == 0 && subtype == 8", "protocol": "802.11 Beacon", "file": "trs_lib/wifi/beacon.trs" }
  ]
}
```
```bash
curl -s http://127.0.0.1:8080/api/bedins | jq '{file_count, index_count}'
```

### `POST /api/bedins/load`
Hot-reloads a `.trs` file or directory into a fresh `bedins_engine_t` and atomically swaps `server->bedins` under `bedins_lock`.

**Request Body:** `{ "path": "trs_lib" }`  
**Response (`200 OK`):** `{ "ok": true, "state": { ... } }` (`400` if path is missing or `.trs` parse fails).
```bash
curl -s -X POST http://127.0.0.1:8080/api/bedins/load \
  -H "Content-Type: application/json" -d '{"path":"trs_lib"}' | jq .
```

### `GET /api/inject/schemas`
Lists all `.trs` protocols that define a `builder { ... }` block (`bedins_list_schemas_json()`).
```bash
curl -s http://127.0.0.1:8080/api/inject/schemas | jq '.schemas[] | {id, name}'
```

### `GET /api/inject/schema`
Returns the builder schema (fields, types, enums, flags, defaults, and `action` shortcuts) for `?id=<bedcode_id>`. Returns `404` if not found.
```bash
curl -s "http://127.0.0.1:8080/api/inject/schema?id=5020" | jq .
```

### `POST /api/inject/build`
Synthesizes raw wire bytes from a `bedcode_id` and field overrides without transmitting.

**Request Body:**
```json
{
  "bedcode_id": 5020,
  "fields": [
    { "key": "addr1", "value": "ff:ff:ff:ff:ff:ff" },
    { "key": "addr2", "value": "02:ca:fe:ba:be:01" },
    { "key": "ssid", "value": "Readwire_Lab" }
  ]
}
```
**Response (`200 OK`):** `{ "ok": true, "length": 48, "hex": "00000800..." }` (`400` on synthesis error).
```bash
curl -s -X POST http://127.0.0.1:8080/api/inject/build \
  -H "Content-Type: application/json" \
  -d '{"bedcode_id":1010,"fields":[{"key":"op","value":"1"},{"key":"tpa","value":"192.168.1.1"}]}' | jq .
```

### `POST /api/inject/send`
Synthesizes from `bedcode_id` + `fields` (or decodes `hex` if non-empty), validates TX guardrails, and transmits once on `iface` (or `interface`).

**Request Body:**
```json
{
  "iface": "mon0",
  "bedcode_id": 5020,
  "fields": [{ "key": "ssid", "value": "Readwire_Lab" }],
  "hex": ""
}
```
**Response (`200 OK`):** `{ "ok": true, "length": 48, "hex": "00000800..." }` (`400` if guardrail or `bedrock_send` fails).
```bash
curl -s -X POST http://127.0.0.1:8080/api/inject/send \
  -H "Content-Type: application/json" \
  -d '{"iface":"veth0","bedcode_id":1010,"fields":[{"key":"op","value":"1"}]}' | jq .
```

### `GET /api/inject/jobs`
Lists all configured injection jobs (up to `NH_MAX_INJECT_JOBS = 16`).

**Response (`200 OK`):**
```json
{
  "ok": true,
  "jobs": [
    {
      "id": 1, "name": "Beacon Lab", "iface": "mon0", "bedcode_id": 5010,
      "use_raw_hex": false, "raw_hex": "", "interval_ms": 100, "count": 0,
      "running": true, "sent": 42, "errors": 0, "last_len": 84,
      "last_error": "", "last_hex": "00000800...",
      "fields": [{ "key": "ssid", "value": "{net}" }],
      "vars": [{ "name": "net", "values": ["LabA", "LabB"] }]
    }
  ]
}
```
```bash
curl -s http://127.0.0.1:8080/api/inject/jobs | jq .
```

### `POST /api/inject/jobs`
Creates a new injection job (when `id` is `0` or omitted) or updates an existing job `id`. Returns `409 Conflict` if all 16 slots are full.

**Request Body:** Any subset of `id`, `name`, `iface` (or `interface`), `bedcode_id`, `use_raw_hex`, `raw_hex`, `interval_ms`, `count`, `fields[]`, `vars[]`.  
**Response (`200 OK`):** `{ "ok": true, "id": 1, "jobs": [ ... ] }`
```bash
curl -s -X POST http://127.0.0.1:8080/api/inject/jobs \
  -H "Content-Type: application/json" \
  -d '{"name":"ARP Ping","iface":"veth0","bedcode_id":1010,"interval_ms":500,"count":10,"fields":[{"key":"op","value":"1"}]}' | jq .
```

### `POST /api/inject/jobs/start`, `/stop`, `/delete`
Starts, stops, or deletes job `id`. All three take `{ "id": 1 }` and return `{ "ok": true, "jobs": [ ... ] }` (`start` returns `400` if `iface` is empty or job ID is invalid).
```bash
curl -s -X POST http://127.0.0.1:8080/api/inject/jobs/start -H "Content-Type: application/json" -d '{"id":1}' | jq .
curl -s -X POST http://127.0.0.1:8080/api/inject/jobs/stop  -H "Content-Type: application/json" -d '{"id":1}' | jq .
curl -s -X POST http://127.0.0.1:8080/api/inject/jobs/delete -H "Content-Type: application/json" -d '{"id":1}' | jq .
```

---

## 6. Bedpy Python 3 Engine Endpoints (`http_server.c`)

### `GET /api/python/instances` & `POST /api/python/instances`
- `GET /api/python/instances` → `{ "instances": [{ "id": 1, "active": false, "name": "default", "filename": "default.py" }] }`
- `POST /api/python/instances` with `{ "name": "Watcher" }` → creates a new isolated instance (max 12; `409 Conflict` if full) and returns `{ "ok": true, "state": { ... } }`.
```bash
curl -s http://127.0.0.1:8080/api/python/instances | jq .
curl -s -X POST http://127.0.0.1:8080/api/python/instances -H "Content-Type: application/json" -d '{"name":"eapol-watch"}' | jq .
```

### `POST /api/python/close` & `POST /api/python/rename`
- `POST /api/python/close` with `{ "id": 2 }` → `{ "ok": true, "instances": [ ... ] }`
- `POST /api/python/rename` with `{ "id": 2, "name": "Logger" }` → `{ "ok": true, "instances": [ ... ] }`

### `GET /api/python`
Fetches instance state and console lines with `seq > since`.

**Query Parameters:** `id` (default `0`, selects first active slot), `since` (default `0`), `include_script` (`0` or `1`, default `0`).  
**Response (`200 OK`):**
```json
{
  "id": 1, "active": true, "name": "default", "filename": "hook.py",
  "console": [{ "seq": 1, "level": "out", "text": "Loaded 'hook.py' (hooks active)." }],
  "instances": [ ... ]
}
```
```bash
curl -s "http://127.0.0.1:8080/api/python?id=1&since=0&include_script=1" | jq .
```

### `POST /api/python/load`, `/upload`, `/exec`, `/stop`, `/clear`

| Endpoint | Request Body / Query | Response |
| :--- | :--- | :--- |
| `POST /api/python/load` | `{"id":1, "filename":"hook.py", "script":"..."}` | `200` or `400` `{ "ok": bool, "error": "...", "state": { ... } }` |
| `POST /api/python/upload?filename=hook.py` | Raw Python source body (legacy default instance) | `200` or `400` `{ "ok": bool, "filename": "...", "error": "...", "state": { ... } }` |
| `POST /api/python/exec` | `{"id":1, "input":"print(nethat.stats()['pps'])"}` | `200` `{ "ok": bool, "error": "...", "state": { ... } }` |
| `POST /api/python/stop` | `{"id":1}` | `200` `{ "id":1, "active":false, ... }` |
| `POST /api/python/clear` | `{"id":1}` | `200` `{ "ok": true }` |

```bash
curl -s -X POST http://127.0.0.1:8080/api/python/exec \
  -H "Content-Type: application/json" \
  -d '{"id":1,"input":"nethat.alert(\"hello from curl\")"}' | jq .
```

---

## 7. Alpine Linux & Host PTY Terminal Endpoints (`http_terminal.c`)

### `GET /api/terminal/status` & `GET /api/terminal/sessions`
Both return the Alpine rootfs state, the focused PTY (`?id=0`), and the full `sessions[]` array:
```json
{
  "ok": true,
  "alpine": { "state": "ready", "has_bwrap": true, "version": "3.21.3", "rootfs": "...", "workspace": "...", "message": "...", "error": "" },
  "pty": { "id": 1, "running": true, "pid": 4321, "cols": 100, "rows": 28, "exit_code": 0, "seq": 128, "mode": "alpine", "name": "alpine-1" },
  "sessions": [ ... ]
}
```
```bash
curl -s http://127.0.0.1:8080/api/terminal/status | jq .
```

### `POST /api/terminal/alpine/bootstrap`
Starts background download/extraction of Alpine 3.21.3 minirootfs (`500` if `bwrap` is missing). Returns the `status` envelope above.
```bash
curl -s -X POST http://127.0.0.1:8080/api/terminal/alpine/bootstrap -d '{}' | jq .
```

### `POST /api/terminal/sync-packets`
Atomically writes the latest 50 captured packets to `<packets_dir>/latest.json` (mounted at `/nethat/packets/latest.json` inside Alpine).

**Response (`200 OK`):** `{ "ok": true, "path": "/nethat/packets/latest.json" }`

### `POST /api/terminal/upload?path=<dest>`
Writes the raw request body into the Alpine rootfs/workspace (`..` rejected with `400`).

**Response (`200 OK`):** `{ "ok": true, "path": "/workspace/tool.py", "bytes": 1024 }`
```bash
curl -s -X POST "http://127.0.0.1:8080/api/terminal/upload?path=/workspace/test.py" \
  --data-binary @test.py | jq .
```

### `POST /api/terminal/start`, `/stop`, `/close`, `/rename`, `/input`, `/resize`

| Endpoint | Request Body | Response / Notes |
| :--- | :--- | :--- |
| `POST /api/terminal/start` | `{"mode":"alpine"\|"host", "cols":100, "rows":28, "name":""}` | `200` status envelope (`409` if Alpine not ready or 12-session limit reached). |
| `POST /api/terminal/stop` | `{"id":1}` | Sends `SIGHUP`/`SIGTERM` and returns status envelope. |
| `POST /api/terminal/close` | `{"id":1}` | Stops and frees PTY session `id`, returning status envelope. |
| `POST /api/terminal/rename` | `{"id":1, "name":"Shell 1"}` | Renames session `id` and returns status envelope. |
| `POST /api/terminal/input` | `{"id":1, "b64":"bHMK"}` | Base64-decodes input and writes to `master_fd`. Returns `{"ok":true}` (`409` if stopped). |
| `POST /api/terminal/resize` | `{"id":1, "cols":120, "rows":35}` | Calls `TIOCSWINSZ` (clamped `20..320` × `6..120`), returns `{"ok":true}`. |

```bash
# Send "ls\n" (base64 "bHMK") to PTY session 1
curl -s -X POST http://127.0.0.1:8080/api/terminal/input \
  -H "Content-Type: application/json" -d '{"id":1,"b64":"bHMK"}' | jq .
```

### `GET /api/terminal/stream`
SSE stream for PTY session `?id=1&since=0` (`404` if session not found).

| Event Name | Payload Schema | When Emitted |
| :--- | :--- | :--- |
| `output` | `{"id":1,"seq":256,"b64":"..."}` | When new PTY bytes are available (up to 8,192 raw bytes per event). |
| `state` | `{"id":1,"running":false,"exit_code":0}` | When the child process starts or exits. |
| `closed` | `{}` | When the session is closed via `/api/terminal/close`. |
| `: ping` | SSE comment heartbeat | Every **120 ms** when idle. |

```bash
curl -N "http://127.0.0.1:8080/api/terminal/stream?id=1&since=0"
```
