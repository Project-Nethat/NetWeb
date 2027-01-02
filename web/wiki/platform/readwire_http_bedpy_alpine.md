# Bedpy Embedded Python 3 & Alpine Linux Terminal Internals

Beyond passive capture and GUI packet crafting, `readwire-http` embeds two programmable environments directly inside the server:

1. **Bedpy (`libbedpy.a`):** An in-process CPython 3 runtime hosting up to **12 isolated persistent Python namespaces** that receive every captured packet in real time via `@nethat.on_id()` and `@nethat.on_packet()` decorators.
2. **Alpine Linux & Host PTY Terminal (`alpine_mgr.c`, `pty_mgr.c`, `http_terminal.c`):** A rootless `bubblewrap` (`bwrap`) Alpine Linux 3.21.3 container (plus host shell mode) streamed over HTTP/SSE to a custom zero-dependency VT100/xterm emulator in `web/src/terminal/`.

> **Note:** For the core C11 HTTP server, socket accept loop, and capture/injection managers, see [Server Internals](readwire_http_server_internals.md). For raw JSON schemas of every `/api/python/*` and `/api/terminal/*` route, see [REST & SSE Endpoint Reference](readwire_http_rest_sse.md).

---

## 1. Bedpy Architecture (`bedpy.h` & `bedpy.c`)

`bedpy` links against `libpython3` (`Python.h`) and exposes a native CPython extension module (`_nethat_native`) plus a pure-Python wrapper (`nethat`) created per interpreter instance.

### Limits & Data Types (`bedpy.h`)

| Symbol | Value / Definition | Purpose |
| :--- | :--- | :--- |
| `BEDPY_MAX_INSTANCES` | `12` | Maximum simultaneous isolated Python instances (`bp->insts[]`). |
| `BEDPY_CONSOLE_MAX` | `512` | Circular console history buffer lines per instance. |
| `BEDPY_LINE_LEN` | `512` | Maximum characters per console line (longer lines are truncated). |
| `BEDPY_MAX_SCRIPT` | `131072` | Maximum script source size (128 KiB) stored per instance. |
| `bedpy_console_line_t` | `{ uint64_t seq; char level[12]; char text[512]; }` | Console entry with `level` in `"out"`, `"alert"`, `"err"`, `"in"`. |
| `bedpy_inst_info_t` | `{ uint32_t id; char name[48]; char filename[128]; int active; uint64_t next_seq; }` | Metadata returned by `bedpy_inst_list()` and `bedpy_inst_get_info()`. |
| `bedpy_stats_cb` | `char *(*bedpy_stats_cb)(void *user_data)` | Optional callback returning a heap-allocated JSON snapshot for `nethat.stats()`. |

The C-to-Python packet descriptor `bedpy_packet_t` carries both the fast `bedcode` summary and the full Trail `.trs` tree:

```c
typedef struct bedpy_packet {
    uint64_t seq_id;
    uint64_t ts_us;
    uint32_t length;
    int truncated;
    uint32_t bedcode_id;
    const uint32_t *bedcode_ids;
    size_t bedcode_id_count;
    const char *protocol;
    const char *summary;
    const uint8_t *raw;
    size_t raw_len;
    const bedins_flat_field_t *fields;
    size_t field_count;
    const char *bedins_json;  /* Optional nested JSON string -> pkt["tree"] */
} bedpy_packet_t;
```

Under the hood, `_nethat_native` registers four C methods (`_write`, `_write_inst`, `_clear_console`, `_stats_json`). When a Python exception is raised during script compilation, evaluation, or packet dispatch, `report_py_error()` fetches `(type, val, tb)` via `PyErr_Fetch()`, formats the full stack trace using Python's `traceback.format_exception()`, and pushes each line into the owning instance's console buffer at level `"err"`.

### CPython Initialization, GIL & Stream Redirection

When `bedpy_create()` runs:
1. It registers `_nethat_native` via `PyImport_AppendInittab("_nethat_native", PyInit_nethat_native)` and calls `Py_Initialize()`.
2. It executes `k_bootstrap_py` in a temporary dictionary, which replaces `sys.stdout` and `sys.stderr` with `_ConsoleStream('out')` and `_ConsoleStream('err')`. Every newline-terminated write routes through `_native._write(level, line)` into the currently bound instance's ring buffer (`g_cur_inst_id`).
3. It extracts `_init_inst_globals` (`g_init_inst_fn`), creates **default instance `#1`** named `"default"` (`"default.py"`), and releases the GIL via `bp->main_tstate = PyEval_SaveThread()`.

> **Lock Ordering Rule:** Whenever C code touches CPython objects and `bp->lock`, it **must** acquire the Python GIL (`PyGILState_Ensure()`) *before* locking `bp->lock`, and release `bp->lock` before calling `PyGILState_Release()`. `bedpy_destroy()` restores `main_tstate` with `PyEval_RestoreThread()` and calls `Py_Finalize()`.

### Instance Isolation (`bedpy_inst_t`)

Each instance holds its own:
- `globals`: A fresh `PyDict_New()` seeded with `__builtins__`, `__name__ = "__main__"`, and its own `nethat` module object built by `_make_nethat(inst_id)`.
- `all_hooks` and `id_hooks`: Closures inside `_make_nethat(inst_id)` so `@nethat.on_id()` and `@nethat.on_packet()` registrations never collide across tabs.
- `console[BEDPY_CONSOLE_MAX]`: Independent circular buffer with monotonically increasing `next_seq` (starting at `1`).
- `active`: Automatically set to `1` when `_hook_count() > 0` after `bedpy_inst_load_script()` or `bedpy_inst_eval()`, and `0` when `bedpy_inst_stop()` calls `nethat.clear_hooks()`.

Before running user code or dispatching a packet to an instance, `bind_inst_nethat_gil(it)` sets `g_cur_inst_id = it->id` and binds `sys.modules['nethat']` to that instance's `nethat` module, while `log` and `alert` are also injected directly into `it->globals`.

### The `nethat` Python Module API

Inside any Bedpy script or REPL session, `import nethat` provides:

| Function / Decorator | Signature | Behavior |
| :--- | :--- | :--- |
| `@nethat.on_packet` | `on_packet(fn=None)` | Registers `fn(pkt)` to run on every captured packet (after `on_id` hooks). |
| `@nethat.on_id(bid)` | `on_id(bedcode_id, fn=None)` | Registers `fn(pkt)` to run whenever `int(bedcode_id)` appears in `pkt["bedcode_ids"]`. |
| `nethat.has_id(pkt, bid)` | `has_id(pkt, bid) -> bool` | Returns `True` if `int(bid)` is present in `pkt.get("bedcode_ids", ())`. |
| `nethat.clear_hooks()` | `clear_hooks()` | Removes all `on_packet` and `on_id` callbacks in the current instance. |
| `nethat.clear_console()` | `clear_console()` | Clears the current instance's console ring buffer. |
| `nethat.log(*args)` | `log(*args)` | Writes a space-joined `"out"` line to the current instance's console. |
| `nethat.alert(*args)` | `alert(*args)` | Writes a space-joined `"alert"` line to the current instance's console. |
| `nethat.stats()` | `stats() -> dict` | Invokes `bedpy_stats_cb` (`py_stats_callback` in `http_server.c`) and parses `/api/stats` JSON into a Python `dict`. |
| `nethat.send_tcp(host, port, data, timeout=3.0)` | `-> bytes` | Opens a TCP socket, sends `data` (`str` or `bytes`), and returns up to 4096 bytes of response. |
| `nethat.send_udp(host, port, data)` | `-> int` | Sends a UDP datagram to `(host, int(port))` and returns bytes sent. |
| `nethat.http_post(url, payload, timeout=5.0)` | `-> dict` | Sends an HTTP `POST` (`dict`/`list` as JSON, `str` as `text/plain`, else `application/octet-stream`) and returns `{"status": int, "body": str}`. |

### The `pkt` Dictionary Schema (`bedpy_dispatch`)

When `capture_mgr.c` captures a packet and at least one Bedpy instance has `active != 0`, `bedpy_dispatch()` builds a single shared Python `dict` under the GIL and calls `nethat._dispatch(d)` on every active instance (deduplicating callbacks per packet via `ran = set()`):

| Key | Python Type | Source |
| :--- | :--- | :--- |
| `id` | `int` | `pkt->seq_id` (monotonic capture ID). |
| `bedcode_id` | `int` | Primary `.trs` protocol ID (e.g., `4000` for EAPOL, `5010` for Beacon, `0` if unmatched). |
| `bedcode_ids` | `list[int]` | Full stack of matched `.trs` IDs from outer link layer to inner protocol. |
| `ts_us` | `int` | Packet timestamp in microseconds. |
| `length` | `int` | Wire length in bytes. |
| `truncated` | `bool` | `True` if `captured_len < wire_len`. |
| `protocol` | `str` | Primary protocol name (e.g., `"EAPOL"`, `"TCP"`, `"UNKNOWN"`). |
| `summary` | `str` | One-line C decoder summary. |
| `fields` | `dict[str, str]` | Flat map of `.trs` (or fallback `bedcode`) `key -> value` strings. |
| `bytes` | `bytes` | Raw captured frame bytes. |
| `hex` | `str` | Lowercase hex string of up to the first 512 raw bytes. |
| `tree` | `dict \| list \| None` | Parsed JSON from `bedins_parse_to_json()` (`None` if unavailable). |

### Multi-Instance & Legacy C API (`bedpy.h`)

The modern multi-instance functions (`bedpy_inst_create`, `bedpy_inst_close`, `bedpy_inst_rename`, `bedpy_inst_load_script`, `bedpy_inst_stop`, `bedpy_inst_eval`, `bedpy_inst_clear_console`, `bedpy_inst_read_console`, `bedpy_inst_list`, `bedpy_inst_get_info`, `bedpy_inst_get_script`) operate on any `id`, where `id == 0` selects the first active slot (default instance `#1`). The legacy single-instance wrappers (`bedpy_load_script`, `bedpy_stop`, `bedpy_eval`, etc.) simply forward to `bedpy_inst_*(bp, 0, ...)`.

Note how `bedpy_inst_eval()` implements REPL semantics: it echoes `>>> <input>` at level `"in"`, first tries `Py_CompileString(input, "<console>", Py_eval_input)` so expressions print their `repr()`, and falls back to `Py_single_input` for statements (`import`, assignments, `for` loops).

---

## 2. Bedpy UI (`python_view.js`) & Standalone SDK (`nethat_sdk.py`)

### Multi-Tab Workbench (`web/src/views/python_view.js`)

`createPythonView({ store, drivers, contextMenu })` manages the **Bedpy (`Alt+7`)** tab:
- **Local Draft Cache:** Maintains a `Map<number, { meta, draft, consoleText }>` keyed by instance ID so switching tabs or leaving the Bedpy view preserves unsaved editor edits (`saveDraft()`).
- **1.5-Second Console Polling:** When `onShow()` runs, it calls `syncAllInstances()` and starts a `1500 ms` `setInterval` calling `refreshInstance(activeId, false)`. `onHide()` saves the current draft and clears the timer.
- **Tab Context Menu:** Right-clicking any tab offers **Rename Instance**, **Clear Console**, **Stop Hooks**, and **Close Instance** (disabled when only 1 instance remains).
- **REPL Input:** Pressing `Enter` in the bottom input calls `drivers.bedpy.exec(activeId, code)` and updates the console pane immediately.

### Standalone Python SDK (`drivers/python/nethat_sdk.py`)

For scripts running *outside* Bedpy—either on the host or inside the Alpine Linux terminal—`drivers/python/nethat_sdk.py` provides a zero-dependency HTTP client using only `urllib.request`, `json`, and `os`:

- Respects `NETHAT_API` (default `http://127.0.0.1:8080`) or a per-call `base_url=` parameter.
- Exposes 17 functions: `status`, `stats`, `interfaces`, `presets`, `packets`, `start_capture`, `stop_capture`, `apply_filter`, `clear_packets`, `bedins`, `inject_schemas`, `inject_schema`, `inject_build`, `inject_send`, `inject_jobs`, `bedpy_instances`, and `bedpy_exec`.

---

## 3. Alpine Linux Rootfs Manager (`alpine_mgr.c`)

`alpine_mgr_t` provisions and manages a rootless Alpine Linux userspace using **Bubblewrap (`bwrap`)**, giving users `apk`, `python3`, `build-base` (`gcc`), `curl`, `tcpdump`, `iproute2`, and `iw` without requiring a Docker daemon.

### State Machine & Directory Layout

```c
typedef enum alpine_state {
    ALPINE_MISSING = 0,
    ALPINE_BOOTSTRAPPING,
    ALPINE_READY,
    ALPINE_ERROR
} alpine_state_t;
```

`alpine_mgr_init()` resolves `am->base_dir` in order:
1. Explicit `base_dir` argument (if non-empty).
2. `NETHAT_ALPINE_DIR` environment variable.
3. `<project_root>/.readwire/alpine` derived from `/proc/self/exe` (stripping trailing `/bin` if present), so running `readwire-http` with `sudo` shares the exact same workspace as your normal user rather than switching to `/root`.
4. Fallback `.readwire/alpine` in the current working directory.

Inside `base_dir`, it creates three subdirectories:
- `rootfs/` — Extracted Alpine Linux `3.21.3` (`x86_64`) minirootfs.
- `workspace/` — Persistent `/workspace` inside the container (where scripts and `nethat_sdk.py` live).
- `packets/` — Read/write bind mount mapped to `/nethat/packets` inside the container.

If `<rootfs>/bin/sh` and `<rootfs>/sbin/apk` already exist at startup, `am->state` transitions straight to `ALPINE_READY` and `alpine_install_helpers()` refreshes helper scripts.

### Bootstrap Flow (`alpine_mgr_start_bootstrap`)

1. Checks `has_bwrap` (`/usr/bin/bwrap` or `/bin/bwrap`). If missing, returns an error immediately.
2. Spawns a detached `bootstrap_thread_main()` thread:
   - Downloads `alpine-minirootfs-3.21.3-x86_64.tar.gz` from `dl-cdn.alpinelinux.org` via `curl -fsSL --max-time 120`.
   - Extracts it into `rootfs/` via `tar -xzf ... -C <rootfs_dir>` and removes the tarball.
   - Calls `alpine_install_helpers()`, which:
     - Copies host `/etc/resolv.conf` into `<rootfs>/etc/resolv.conf` for DNS resolution.
     - Writes `/etc/profile.d/nethat.sh` setting `NETHAT_API`, `TERM=xterm-256color`, `PS1`, and the startup banner.
     - Installs `/usr/local/bin/nethat-api` (`0755`), a BusyBox-compatible `sh` + `curl`/`wget` CLI wrapping `/api/status`, `/api/stats`, `/api/interfaces`, `/api/presets`, `/api/bedins`, `/api/packets`, `/api/capture/*`, `/api/python*`, `/api/inject/*`, `raw-get`, and `raw-post`.
     - Seeds `/workspace/nethat_sdk.py` if not already present.
   - Runs `bwrap` (with `--unshare-user --uid 0 --gid 0` when `geteuid() != 0`, plus `--share-net`) to execute `/sbin/apk add --no-cache build-base python3 curl tcpdump iproute2 iw`. Even if offline causes `apk` to fail, `am->state` becomes `ALPINE_READY` with a note that base package installation was skipped.

### Packet Sync (`alpine_mgr_sync_packets_file`)

Whenever a terminal session starts or `POST /api/terminal/sync-packets` is called, `alpine_mgr_sync_packets_file()` serializes the current 50-packet ring (`{"packets":[...]}`) into `<packets_dir>/latest.json.tmp` and atomically `rename()`s it to `<packets_dir>/latest.json` (visible inside Alpine at `/nethat/packets/latest.json`).

---

## 4. PTY Session Manager (`pty_mgr.c`) & Terminal HTTP/SSE Bridge (`http_terminal.c`)

### PTY Pool & Ring Buffer (`pty_mgr.c`)

`pty_mgr_t` supports up to **12** concurrent PTY sessions (`NH_MAX_PTY_SESSIONS`), each backed by a **256 KiB** circular output buffer (`NH_PTY_BUF_SIZE = 256 * 1024`) tracked by `write_seq` and `min_seq`.

When `pty_mgr_create_session()` runs:
1. Clamps `cols` to `20..320` (default `100` in UI) and `rows` to `6..120` (default `28` in UI).
2. Allocates a pseudoterminal master via `posix_openpt(O_RDWR | O_NOCTTY)`, `grantpt()`, `unlockpt()`, and `ptsname()`, and sets initial window size with `ioctl(mfd, TIOCSWINSZ, &ws)`.
3. Forks a child process that creates a new session (`setsid()`), opens the slave PTY, sets `TIOCSCTTY`, duplicates `stdin`/`stdout`/`stderr`, exports `TERM=xterm-256color` and `NETHAT_API`, and `execvp()`s either:
   - **`mode == "alpine"`:** `bwrap` (with `--unshare-user --uid 0 --gid 0` if non-root) binding `rootfs/` to `/`, `--dev /dev`, `--proc /proc`, `--tmpfs /tmp`, `workspace/` to `/workspace`, `packets/` to `/nethat/packets`, `--share-net`, `--die-with-parent`, `--chdir /workspace`, and running `/bin/sh -l`.
   - **`mode == "host"`:** `$SHELL -l` (falling back to `/bin/sh -l`).
4. Spawns a detached `pty_reader_main()` thread that polls `master_fd` with `select()` (100 ms timeout), pushes bytes into `s->buf` via `ring_push_locked()`, broadcasts `s->cond`, and on EOF reaps `child_pid` with `waitpid()` to record `s->exit_code`.

Stopping or closing a session (`session_stop_internal`) sets `s->stop_req = 1`, sends `SIGHUP` then `SIGTERM` to `child_pid`, and waits up to 600 ms (`40 * 15 ms`) for `pty_reader_main` to exit before freeing `s`.

### HTTP/SSE Bridge (`http_terminal.c`)

`handle_terminal_route()` serves all `/api/terminal/*` endpoints:
- **Base64 Transport:** Terminal input (`POST /api/terminal/input` with `{"id": 1, "b64": "..."}`) and SSE output (`event: output` with `{"id": 1, "seq": ..., "b64": "..."}`) use an inline RFC 4648 base64 codec (`b64_encode`/`b64_decode`) so arbitrary binary bytes, UTF-8, and control characters (`\x03`, `\x1b[A`) pass cleanly inside JSON.
- **File Upload (`POST /api/terminal/upload?path=...`):** Rejects `..` path traversal, maps `/workspace/<rel>` to `alpine->workspace_dir/<rel>`, `/<abs>` to `alpine->rootfs_dir/<abs>`, and relative paths to `alpine->workspace_dir/<rel>`, then writes the raw request body (up to `NH_MAX_REQ_BODY` = 256 KiB).
- **Terminal SSE Stream (`GET /api/terminal/stream?id=1&since=0`):**
  - Verifies the session exists (`pty_mgr_find`), sends `text/event-stream` headers, and loops while `!(*stop_flag)`.
  - If `cursor < s->min_seq`, fast-forwards `cursor = s->min_seq`.
  - Waits up to **120 ms** on `pthread_cond_timedwait(&s->cond, &s->lock, &ts)` when idle.
  - Emits `event: output` (chunks up to `8192` bytes), `event: state` (`{"id":...,"running":...,"exit_code":...}`) when `running` changes, `event: closed` if the session was removed, or `: ping\n\n` keepalives.

---

## 5. Frontend VT100/xterm Emulator (`web/src/terminal/`)

Rather than bundling a heavy external library like `xterm.js`, Readwire implements a clean, four-module ES6 terminal emulator:

| Module | Responsibility | Key Details |
| :--- | :--- | :--- |
| `screen_buffer.js` | Cell grid, cursor, attributes & scrollback | Default `100×28` grid with `800`-line `scrollback[]`. Each cell stores `{ ch, fg, bg, bold }`. Supports `clearLine(0\|1\|2)`, `clearScreen(0\|1\|2\|3)`, `reset()`, and `resize(newCols, newRows)`. |
| `ansi_parser.js` | Streaming UTF-8 + ANSI CSI/OSC parser | Uses `TextDecoder('utf-8', { fatal: false })` in `stream: true` mode. Handles `\r`, `\n`, `\b`, `\t`, `ESC c` reset, `OSC` (`ESC ] ... BEL/ESC`), and `CSI` sequences: `m` (SGR 0/1/22, 30–37, 39, 40–47, 49, 90–97, 100–107), `A`/`B`/`C`/`D` cursor move, `G` column, `H`/`f` cursor position, `J` erase display, `K` erase line, `s`/`u` save/restore cursor. |
| `key_encode.js` | `KeyboardEvent` → VT100 sequence | Maps `Alt+<char>` to `\x1b<char>`, `Ctrl+A..Z` (`64..95`) to `\x01..\x1f`, `Enter` → `\r`, `Backspace` → `\x7f`, `Tab` → `\t`, `Escape` → `\x1b`, Arrows (`\x1b[A..D`), `Home`/`End` (`\x1b[H`/`\x1b[F`), `Delete` (`\x1b[3~`), `PageUp`/`PageDown` (`\x1b[5~`/`\x1b[6~`). |
| `terminal_view.js` | DOM viewport, `ResizeObserver` & clipboard | Batches DOM updates with `requestAnimationFrame` (rendering the last 200 scrollback rows + active grid). Uses a hidden `'MMMMMMMMMM'` probe `<span>` inside a `ResizeObserver` to compute `cols` (`40..220`) and `rows` (`10..80`) and invoke `onResize(cols, rows)`. Handles `Ctrl+C`/`Ctrl+Shift+C` copy, `Ctrl+V`/`paste`, `Alt+1..8` tab pass-through, and a right-click context menu (`Copy Selection`, `Paste`, `Send Ctrl+C`, `Clear Screen`, `Restart Alpine Shell`). |

---

## 6. Practical Examples

### Bedpy Hook: Correlating EAPOL Handshakes with Beacons

Paste this into a Bedpy tab (**Load Script**) to track AP SSIDs from Beacons (`5010`) and alert whenever an EAPOL (`4000`) frame arrives for a known BSSID:

```python
import nethat

ap_ssids = {}

@nethat.on_id(5010)
def record_beacon(pkt):
    f = pkt.get("fields", {})
    bssid = f.get("addr3") or f.get("bssid")
    ssid = f.get("ssid", "<hidden>")
    if bssid:
        ap_ssids[bssid.lower()] = ssid

@nethat.on_id(4000)
def on_eapol(pkt):
    f = pkt.get("fields", {})
    src = (f.get("src") or "").lower()
    dst = (f.get("dst") or "").lower()
    ssid = ap_ssids.get(src) or ap_ssids.get(dst) or "unknown-AP"
    nethat.alert(f"EAPOL frame #{pkt['id']} ({ssid}): {pkt['summary']}")
```

### Alpine Terminal: Using `nethat-api` and `nethat_sdk.py`

Once Alpine is bootstrapped (`Alt+4`), you can query live packets from `/nethat/packets/latest.json` or talk directly to the HTTP API over `NETHAT_API`:

```sh
# Inside the Alpine Linux terminal (/workspace)
nethat-api status
nethat-api start mon0 live "type mgt subtype beacon"

# Inspect synced packets written by alpine_mgr_sync_packets_file()
python3 -c "
import json, nethat_sdk as rw
with open('/nethat/packets/latest.json') as f:
    pkts = json.load(f)['packets']
print('Synced packets:', len(pkts))
print('Live PPS:', rw.stats().get('pps'))
"
```

---

## 7. Troubleshooting & Operational Notes

- **Missing `bwrap` (`bubblewrap`):** `alpine_mgr_init()` checks `/usr/bin/bwrap` and `/bin/bwrap`. If `has_bwrap` is `false`, `POST /api/terminal/alpine/bootstrap` returns `500` (`"bubblewrap (bwrap) is not installed on the host"`), while `host` mode terminals (`$SHELL -l`) continue to work normally. Install `bubblewrap` via your distribution's package manager and restart `readwire-http`.
- **Offline `apk` Bootstrap:** If the minirootfs tarball downloads (or was pre-cached) but `apk add` fails due to an offline network, `alpine_mgr` still transitions to `ALPINE_READY` so BusyBox `/bin/sh` and `nethat-api` remain usable. You can run `apk update && apk add python3` later once connectivity is restored.
- **Sharing `/workspace` Across `sudo`:** Because `alpine_mgr_init()` places `.readwire/alpine` relative to `/proc/self/exe` (unless `NETHAT_ALPINE_DIR` is set), launching `sudo ./build/readwire-http` reuses the exact same `rootfs/`, `workspace/`, and `packets/` directories as an unprivileged run.
- **PTY Ring Buffer Wraparound:** Each PTY session buffers the most recent **256 KiB** (`NH_PTY_BUF_SIZE`) of output. If a slow SSE consumer falls behind `s->min_seq`, `handle_terminal_stream()` automatically fast-forwards `cursor = s->min_seq` so the stream recovers cleanly instead of reading overwritten bytes.
