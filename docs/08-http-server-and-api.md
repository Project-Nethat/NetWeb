# 08 — HTTP Server & REST / SSE API Reference

`server/` implements a completely self-contained **HTTP/1.1 + Server-Sent Events (SSE)** server using POSIX sockets and `pthread` (one detached worker thread per connection, `SIGPIPE` ignored so closed tabs never crash the server).

- Public header: [nethat_server.h](file:///home/psycatwrist/Projects/Readwire/server/include/nethat_server.h)
- HTTP router: [http_server.c](file:///home/psycatwrist/Projects/Readwire/server/src/http_server.c)
- Capture manager: [capture_mgr.c](file:///home/psycatwrist/Projects/Readwire/server/src/capture_mgr.c)
- Virtual interfaces: [viface_mgr.c](file:///home/psycatwrist/Projects/Readwire/server/src/viface_mgr.c)

Static assets are strictly allow-listed to `/`, `/index.html`, `/styles.css`, and `/app.js` — no arbitrary filesystem reads.

---

## Capture & Telemetry Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/interfaces` | List all discovered network interfaces (`name`, `description`, `up`, `running`, `loopback`, `addresses`). |
| `GET` | `/api/filters/presets` | List all 19 common BPF filter presets. |
| `POST` | `/api/filter/validate` | Body: `{"filter":"tcp port 443"}`. Root-free syntax validation. |
| `GET` | `/api/status` | Current capture state (`running`, `mode`, `source`, `filter`, `datalink`, `total_packets`, `total_bytes`, `error`). |
| `GET` | `/api/stats` | Full analytics snapshot (`protocols`, `top_talkers`, `top_ports`, 60s `timeseries.packets` & `bytes`). |
| `GET` | `/api/packets?since=0&limit=200` | Fetch buffered packets with `id > since` (each includes `bedins_tree` & `fields`). |
| `POST` | `/api/capture/start` | Body: `{"mode":"live"\|"file","source":"lo","filter":""}`. |
| `POST` | `/api/capture/stop` | Stop the active capture cleanly. |
| `POST` | `/api/capture/filter` | Body: `{"filter":"udp port 53"}`. Validates & restarts live capture or re-replays offline `.pcap`. |
| `POST` | `/api/capture/clear` | Clear packet ring buffer and reset analytics counters. |
| `GET` | `/api/stream?since=0` | **SSE real-time stream** emitting `event: packet` (batches up to 32) and `event: stats` (every 1 s). |

---

## Python 3 Scripting Endpoints (`bedpy`)

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/python?since=0&include_script=0` | Returns `active`, `filename`, `console[]` lines with `seq > since`, and optionally `script`. |
| `POST` | `/api/python/load` | JSON body: `{"filename":"script.py","script":"..."}`. Clears previous hooks and runs script. |
| `POST` | `/api/python/upload?filename=foo.py` | **Raw UTF-8 `.py` body** (up to 256 KB). Sanitizes filename, executes & returns state. |
| `POST` | `/api/python/stop` | Clears all registered Python packet hooks. |
| `POST` | `/api/python/exec` | JSON body: `{"input":"nethat.stats()['total_packets']"}`. REPL eval with persistent globals. |
| `POST` | `/api/python/clear` | Clears the Python console buffer. |

---

## `.trs` Rules Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/bedins` | Returns loaded `path`, `file_count`, `index_count`, and full `entries[]` (`bedcode_id`, `condition`, `protocol`, `file`). |
| `POST` | `/api/bedins/load` | JSON body: `{"path":"trs_lib"}`. Loads a file or folder recursively and atomically swaps the live engine. |

---

## Virtual & Wi-Fi Monitor Interface Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/interfaces/virtual` | Lists virtual/monitor interfaces created in this session. |
| `POST` | `/api/interfaces/virtual` | Creates `dummy`, `veth`, `vlan`, or `monitor` via safe `fork()` + `execvp()` (`ip` / `iw`). |
| `POST` | `/api/interfaces/delete` | Body: `{"name":"nh0"}`. Deletes a created virtual interface. |

---

## Quick `curl` Examples

```bash
# Validate a BPF filter
curl -s -X POST http://127.0.0.1:8080/api/filter/validate \
  -H "Content-Type: application/json" \
  -d '{"filter":"ether proto 0x888e"}'

# Replay a .pcap file
curl -s -X POST http://127.0.0.1:8080/api/capture/start \
  -H "Content-Type: application/json" \
  -d '{"mode":"file","source":"/tmp/sample.pcap","filter":""}'

# Upload and arm a Python script directly from disk
curl -s -X POST "http://127.0.0.1:8080/api/python/upload?filename=eapol_handshake_logger.py" \
  -H "Content-Type: text/plain" \
  --data-binary @scripts/eapol_handshake_logger.py

# Stream live SSE events
curl -N http://127.0.0.1:8080/api/stream
```

---

Next: [09 — Web UI & Workflows](09-web-ui-and-workflows.md)
