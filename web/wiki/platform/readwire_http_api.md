# readwire-http REST, SSE & Python/JS Driver API

Every UI tab in Readwire talks to the server exclusively through modular REST/SSE drivers (`drivers/web/*.js`, `drivers/python/nethat_sdk.py`).

## Core HTTP Endpoints

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/interfaces` | List host network interfaces and UP/DOWN status. |
| `POST /api/interfaces/action` | Up, Down, Rename, Create/Delete virtual interfaces (`monitor`, `dummy`, `veth`). |
| `GET /api/status` & `GET /api/stats` | Current capture state, DLT, packet/byte totals, top talkers & ports. |
| `POST /api/capture/start` | Body: `{"mode":"live"|"file","source":"mon0","filter":"..."}`. |
| `POST /api/capture/stop` / `clear` | Stop capture or clear ring buffer. |
| `POST /api/capture/filter` | Apply BPF filter live against the session's DLT + filter ring. |
| `GET /api/packets?limit=50` | Latest packets; `/api/packets/page?offset=0&limit=50` for disk paging. |
| `GET /api/capture/conversation?a=MAC1&b=MAC2` | All packets between `a` and `b` (or all traffic for `a` if `b` is empty). |
| `GET /api/stream` | Server-Sent Events (`packet`, `stats`, `status`, `clear`). |
| `GET /api/bedins/schemas` & `/api/bedins/schema?id=5020` | List/inspect `.trs` builder schemas & actions. |
| `POST /api/inject/build` & `/api/inject/send` | Synthesize or transmit a packet from a `bedcode_id` + field values. |
| `GET /api/inject/jobs` & `POST /api/inject/jobs/start` | Manage background injection jobs. |

## Python SDK Example (`drivers/python/nethat_sdk.py`)

```python
import nethat_sdk as rw

print(rw.interfaces())
rw.start_capture(mode="live", source="mon0", filt="wlan type mgt subtype beacon")
pkts = rw.packets(limit=20)
for p in pkts:
    print(p["id"], p["src"], p["summary"])
```
