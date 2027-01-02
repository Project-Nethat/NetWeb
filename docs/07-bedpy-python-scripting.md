# 07 — `bedpy` Python 3 Scripting & `nethat` API

Readwire embeds a **full CPython 3.14 interpreter** (`bedpy/`). Every standard library module (`socket`, `json`, `urllib.request`, `struct`, `hashlib`, `pathlib`, `datetime`, etc.) is available — so you can log packets to disk, parse raw binary protocols, or send alerts over TCP/UDP/HTTP to another server IP.

- Header: [bedpy.h](file:///home/psycatwrist/Projects/Readwire/bedpy/include/bedpy.h)
- Implementation: [bedpy.c](file:///home/psycatwrist/Projects/Readwire/bedpy/src/bedpy.c)
- Sample script: [eapol_handshake_logger.py](file:///home/psycatwrist/Projects/Readwire/scripts/eapol_handshake_logger.py)

---

## How `bedpy` Works Under the Hood

1. At server startup, `bedpy_create()` registers a tiny native C module (`_nethat_native`) via `PyImport_AppendInittab()` and calls `Py_Initialize()`.
2. A bootstrap script redirects `sys.stdout` and `sys.stderr` to Readwire's thread-safe **512-line console ring buffer**, and builds the `nethat` Python module.
3. The startup thread releases Python's **GIL** (`PyEval_SaveThread()`).
4. Whenever a packet arrives (on the capture thread) or you run code (on an HTTP thread), `bedpy` acquires the GIL (`PyGILState_Ensure()`), runs Python, flushes stdout/stderr, and releases the GIL.

---

## Complete `nethat` Module API

| Function / Decorator | Description |
|---|---|
| `@nethat.on_id(bedcode_id)` | Calls `fn(pkt)` whenever `bedcode_id` appears in `pkt["bedcode_ids"]`. Also works without `@`: `nethat.on_id(4000, fn)`. |
| `@nethat.on_packet` | Calls `fn(pkt)` for **every** captured packet. |
| `nethat.has_id(pkt, bid)` | Returns `True` if numeric ID `bid` is in `pkt["bedcode_ids"]`. |
| `nethat.log(*args)` / `print(*args)` | Writes normal output line(s) to the Terminal console. |
| `nethat.alert(*args)` | Writes a highlighted alert line to the Terminal console. |
| `nethat.stats()` | Returns live capture telemetry as a Python `dict` (`total_packets`, `total_bytes`, `pps`, `bps`, `protocols`, `top_talkers`, `top_ports`, `timeseries`). |
| `nethat.send_tcp(host, port, data, timeout=3.0)` | Connects over TCP, sends `str`/`bytes`, returns up to 4096 bytes of reply. |
| `nethat.send_udp(host, port, data)` | Sends a UDP datagram to `(host, port)`. |
| `nethat.http_post(url, payload, timeout=5.0)` | Sends HTTP POST (`dict`/`list` auto-encoded as JSON). Returns `{"status": int, "body": str}`. |
| `nethat.clear_hooks()` | Unregisters all packet hooks. |
| `nethat.clear_console()` | Clears the console output buffer. |

*(Each callback is deduplicated per packet — even if decorated with multiple matching IDs, it runs at most once per packet.)*

---

## The `pkt` Dictionary — Every Field Explained

When your hook `def handler(pkt):` runs, `pkt` contains:

| Key | Type | Description |
|---|---|---|
| `pkt["id"]` | `int` | Sequential capture packet number (`1, 2, 3, ...`) |
| `pkt["bedcode_id"]` | `int` | Highest matched numeric `bedcode-id` (`0` if unmatched) |
| `pkt["bedcode_ids"]` | `list[int]` | Full matched stack, e.g. `[1000, 2000, 3000, 7010]` or `[5000, 5010]` |
| `pkt["protocol"]` | `str` | Short protocol name (e.g. `"TCP"`, `"EAPOL"`, `"BEACON"`) |
| `pkt["summary"]` | `str` | One-line human summary |
| `pkt["length"]` | `int` | Wire length in bytes |
| `pkt["ts_us"]` | `int` | Capture timestamp in microseconds |
| `pkt["truncated"]` | `bool` | `True` if frame ended mid-header |
| `pkt["bytes"]` | `bytes` | **Full raw captured bytes** (not truncated to 512) |
| `pkt["hex"]` | `str` | Lowercase hex string (first 512 bytes) |
| `pkt["fields"]` | `dict[str, str]` | Fast flat `key -> value` lookup (capped at 80 fields; deeper layers overwrite duplicate keys) |
| `pkt["tree"]` | `dict \| None` | **Exact full nested JSON tree** from `bedins_parse_to_json()` — **zero key collisions, includes `label`, `offset`, `length`, `source`, `bedcode_id`, and `children`** |

### `pkt["fields"]` vs `pkt["tree"]`

Use `pkt["fields"]` for quick scripts where key names are unique (like `dst_port`, `nonce`, `ssid`). Use `pkt["tree"]` whenever you need **every single key-value pair without collisions** or byte offsets:

```python
import nethat

def walk_tree(node):
    for f in node.get("fields", []):
        yield node.get("name", ""), node.get("bedcode_id", 0), f
    for child in node.get("children", []):
        yield from walk_tree(child)

@nethat.on_packet
def dump_all_fields(pkt):
    tree = pkt["tree"]
    if not tree:
        return
    for root in tree.get("nodes", []):
        for proto, bid, f in walk_tree(root):
            print(f"[{proto} id={bid}] {f['label']} = {f['value']} (@{f['offset']}:{f['length']})")
```

---

## Practical Recipes

### 1. Wi-Fi Beacon Scanner (`id 5010`)
```python
import nethat

seen = {}

@nethat.on_id(5010)
def on_beacon(pkt):
    bssid = pkt["fields"].get("addr3", "unknown")
    ssid = pkt["fields"].get("ssid", "<hidden>")
    ch = pkt["fields"].get("ds_channel", "?")
    if bssid not in seen:
        seen[bssid] = (ssid, ch)
        nethat.alert(f"New AP: {ssid} ({bssid}) on channel {ch}")
```

### 2. Detect Deauth Floods (`id 5031`)
```python
import nethat

deauth_count = 0

@nethat.on_id(5031)
def on_deauth(pkt):
    global deauth_count
    deauth_count += 1
    reason = pkt["fields"].get("reason_code", "?")
    src = pkt["fields"].get("addr2", "?")
    dst = pkt["fields"].get("addr1", "?")
    if deauth_count >= 5:
        nethat.alert(f"[DEAUTH x{deauth_count}] {src} -> {dst} ({reason})")
```

### 3. Forward Alerts to a Remote Server IP
```python
import nethat

@nethat.on_id(7020)  # SSH banners
def on_ssh(pkt):
    payload = {"pkt_id": pkt["id"], "banner": pkt["fields"].get("banner", "")}
    nethat.http_post("http://192.168.1.50:9000/events", payload)
```

### 4. Built-in WPA2 EAPOL 4-Way Handshake Logger
Upload [scripts/eapol_handshake_logger.py](file:///home/psycatwrist/Projects/Readwire/scripts/eapol_handshake_logger.py) in **`#/terminal` → Upload `.py`** (or pick it from the **Templates** dropdown). It:
- Hooks `@nethat.on_id(4000)` (plus Wi-Fi LLC/SNAP fallback)
- Classifies **M1/4, M2/4, M3/4, M4/4**
- Logs **AP/STA MAC**, **replay counter**, **ANonce**, **SNonce**, and **MIC**
- Tracks per-pair handshake completion and alerts `[HANDSHAKE COMPLETE 4/4]`
- Appends structured JSON Lines to `/tmp/nethat_eapol_handshakes.jsonl`
- Provides `handshake_summary()` for the interactive REPL (`>>> handshake_summary()`)

---

## Uploading & Running Scripts

- **From the UI:** Go to **`#/terminal`** → click **Upload `.py`** (streams raw UTF-8 straight to `POST /api/python/upload?filename=...`, up to 256 KB).
- **Keyboard shortcuts:** `Tab` inserts 4 spaces; `Ctrl+Enter` runs the editor script.
- **REPL:** Type any expression (`nethat.stats()['total_packets']`, `len(seen)`, `handshake_summary()`) and use `↑`/`↓` for history.

---

Next: [08 — HTTP Server & REST/SSE API](08-http-server-and-api.md)
