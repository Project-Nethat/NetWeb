# `readwire-http` Server Internals (`libnethat_server.a`)

The `readwire-http` backend is a self-contained, multi-threaded **C11 HTTP/1.1 and Server-Sent Events (SSE)** daemon (`libnethat_server.a` plus the `readwire-http` CLI binary). Rather than pulling in an external web framework, reverse proxy, or runtime dependency, the server binds directly via POSIX sockets, dispatches each client connection onto a detached `pthread`, and coordinates four core subsystems: **live/offline Bedrock packet capture** (`capture_mgr.c`), **Trail `.trs` synthesis and scheduled TX** (`inject_mgr.c`), **Linux virtual interface management** (`viface_mgr.c`), and **sandboxed Alpine Linux / host PTY terminals** (`alpine_mgr.c`, `pty_mgr.c`) alongside **embedded Python 3 scripting** (`bedpy`).

> **Note:** This article covers the core C11 server architecture, CLI startup, socket binding, static asset serving, JSON serialization, capture/injection/interface managers, and mutex/threading rules. For the embedded Python 3 engine and Alpine/PTY terminal subsystem, see [Bedpy & Alpine Terminal Internals](readwire_http_bedpy_alpine.md). For the complete HTTP/SSE wire specification, see [REST & SSE Endpoint Reference](readwire_http_rest_sse.md).

---

## 1. Public Server Lifecycle API (`nethat_server.h`)

External C programs—including `main.c`—interact with the server solely through the opaque handle `nethat_server_t` declared in `server/include/nethat_server.h`:

```c
#define NETHAT_DEFAULT_HOST    "127.0.0.1"
#define NETHAT_DEFAULT_PORT    8080
#define NETHAT_DEFAULT_WEB_DIR "web"

typedef struct nethat_server_config {
    char host[64];         /* Bind IPv4/IPv6 address, default "127.0.0.1" */
    uint16_t port;         /* TCP port (1..65535), default 8080 */
    char web_dir[256];     /* Directory containing index.html, styles, and web/src */
} nethat_server_config_t;
```

| Function | Signature / Purpose | Thread Safety & Behavior |
| :--- | :--- | :--- |
| `nethat_server_config_default()` | Returns `nethat_server_config_t` initialized to `127.0.0.1:8080` and `"web"`. | Pure value return; safe anywhere. |
| `nethat_server_create()` | `(const nethat_server_config_t *config, nethat_server_t **out_server, char *errbuf, size_t errbuf_size)` | Binds the listening socket, initializes all managers, loads `trs_lib/`, and starts `bedpy`. Does not accept connections yet. |
| `nethat_server_port()` | `uint16_t nethat_server_port(const nethat_server_t *server)` | Returns the bound TCP port (or `0` if `server == NULL`). |
| `nethat_server_host()` | `const char *nethat_server_host(const nethat_server_t *server)` | Returns `server->cfg.host` (or `NULL` if `server == NULL`). |
| `nethat_server_run()` | `int nethat_server_run(nethat_server_t *server)` | Blocks in a `poll()` + `accept()` loop until `nethat_server_stop()` is called. Returns `0` on graceful exit, `-1` on fatal socket error. |
| `nethat_server_stop()` | `void nethat_server_stop(nethat_server_t *server)` | Sets `stop_flag = 1` and broadcasts `mgr.cond` to wake sleeping SSE streams. Safe from a signal handler or another thread. |
| `nethat_server_destroy()` | `void nethat_server_destroy(nethat_server_t *server)` | Stops all subsystems in reverse dependency order, closes `listen_fd`, and frees `server`. Safe on `NULL`. |

Inside `server/src/http_server.c`, `struct nethat_server` holds all subsystem state in one flat allocation:

```c
struct nethat_server {
    nethat_server_config_t cfg;
    int listen_fd;
    uint16_t bound_port;
    volatile sig_atomic_t stop_flag;
    capture_mgr_t mgr;
    viface_mgr_t vm;
    alpine_mgr_t alpine;
    pty_mgr_t pty;
    inject_mgr_t inject;
    pthread_mutex_t bedins_lock;
    bedins_engine_t *bedins;
    char bedins_path[256];
    bedpy_t *py;
};
```

---

## 2. CLI Entrypoint, Flags & Asset Discovery (`main.c`)

`server/src/main.c` wraps `nethat_server.h` in a friendly CLI binary (`readwire-http`).

### Command-Line Options

| Flag | Long Flag | Argument | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `-H` | `--host` | `<addr>` | `127.0.0.1` | IPv4 or IPv6 address passed to `getaddrinfo()`. |
| `-p` | `--port` | `<port>` | `8080` | TCP port validated strictly in `1..65535` via `parse_port()`. |
| `-w` | `--web-dir` | `<dir>` | `web` | Filesystem directory containing `index.html` and `src/`. |
| — | `--no-prompt` | *(none)* | off | Skips interactive host/port prompts even when `stdin` is a TTY. |
| `-h` | `--help` | *(none)* | — | Prints usage summary and exits with code `0`. |

### Interactive Prompts vs. Headless Mode

When `main.c` is invoked in an interactive terminal (`isatty(STDIN_FILENO)` is true) and `--no-prompt` was not passed, it prompts for any value not already supplied on the command line:

1. If neither `-H` nor `--host` was given, it prints `Bind address [127.0.0.1]: ` and trims surrounding whitespace. Pressing `Enter` keeps `127.0.0.1`.
2. If neither `-p` nor `--port` was given, it loops on `Port [8080]: ` until the user presses `Enter` (default `8080`) or enters a valid integer in `1..65535`.

In automated scripts, systemd units, or `sudo` wrappers where you want zero interactive input, always pass `--no-prompt` (or pipe `/dev/null` to `stdin`):

```bash
sudo ./build/readwire-http --host 127.0.0.1 --port 8080 --no-prompt
```

### Automatic `web/` and `trs_lib/` Path Resolution

Both `main.c` (for `cfg.web_dir`) and `http_server.c` (for `server->bedins_path`) handle the case where `readwire-http` is launched from `$PATH` or outside the repository root:

- **`web_dir` (`main.c`):** If `access(cfg.web_dir, R_OK) != 0`, `main.c` reads `/proc/self/exe`, strips the binary filename, and probes `<exe_dir>/../web` followed by `<exe_dir>/web`.
- **`trs_lib` (`nethat_server_create`):** Similarly, if `access("trs_lib", R_OK) != 0`, `http_server.c` reads `/proc/self/exe` and probes `<exe_dir>/../trs_lib` and `<exe_dir>/trs_lib`, loading all `.trs` definitions via `bedins_add_dir()`.

### Signal Handling

`main.c` installs `handle_signal()` for both `SIGINT` and `SIGTERM`, which calls `nethat_server_stop(g_server)`. Meanwhile, `nethat_server_create()` calls `signal(SIGPIPE, SIG_IGN)` so that closing a browser tab mid-SSE stream never kills the daemon with `SIGPIPE`.

---

## 3. Socket Binding (`127.0.0.1` vs. `0.0.0.0`) & HTTP Connection Lifecycle (`http_server.c`)

### Address Resolution & `SO_REUSEADDR`

`nethat_server_create()` resolves `cfg.host` and `cfg.port` using `getaddrinfo()` with `ai_family = AF_UNSPEC`, `ai_socktype = SOCK_STREAM`, and `ai_flags = AI_PASSIVE`. It iterates through the returned `addrinfo` list, enables `SO_REUSEADDR` on each candidate socket, and calls `bind()` + `listen(fd, 32)`.

### `127.0.0.1` vs. `0.0.0.0` Binding Implications

Choosing between `127.0.0.1` and `0.0.0.0` affects both security and internal helper URLs:

| Setting | Reachability | Security Posture | Alpine `NETHAT_API` URL |
| :--- | :--- | :--- | :--- |
| `127.0.0.1` (default) | Localhost only | Safe on untrusted LANs/Wi-Fi; no unauthenticated remote access. | `http://127.0.0.1:<port>` |
| `0.0.0.0` (or `::`) | All host interfaces | Exposes capture, injection, Bedpy REPL, and PTY terminals to the network! Use only on isolated lab networks or behind an SSH tunnel. | Automatically rewritten to `http://127.0.0.1:<port>` for `alpine_mgr_init()`. |

> **Warning:** `readwire-http` has no built-in authentication layer. Binding to `0.0.0.0` allows any host that can reach the port to start captures, inject raw frames, execute Python in Bedpy, or open an Alpine/host shell. Prefer SSH port forwarding (`ssh -L 8080:127.0.0.1:8080 user@probe`) over binding directly to `0.0.0.0`.

### Accept Loop & Per-Connection Worker Threads

`nethat_server_run()` does not block forever in `accept()`. Instead, it polls `listen_fd` with `poll(&pfd, 1, 250)` (250 ms timeout) so that `server->stop_flag` is checked at least four times per second even when idle.

For every accepted `client_fd`:
1. A `conn_task_t` (`{ server, fd }`) is heap-allocated.
2. `pthread_create(&th, NULL, conn_thread_main, task)` spawns a worker thread and immediately calls `pthread_detach(th)`.
3. Inside `conn_thread_main()`, `SO_RCVTIMEO` is set to **5 seconds** (`tv_sec = 5`) so slow or stalled clients cannot hang request parsing indefinitely.
4. `read_http_request()` reads headers up to `NH_MAX_REQ_HEADER` (**16,384 bytes**) until `\r\n\r\n`, parses `METHOD /path?query HTTP/1.1`, extracts `Content-Length`, and reads up to `NH_MAX_REQ_BODY` (**262,144 bytes / 256 KiB**) into a heap buffer.
5. The router checks routes in order:
   1. `handle_terminal_route()` (`/api/terminal/*`)
   2. `handle_inject_route()` (`/api/inject/*`)
   3. `GET /` or `GET /index.html` → `serve_static_file(..., "index.html")`
   4. `GET <non-/api/*>` → `serve_static_file(...)`
   5. `/api/python*`, `/api/bedins*`, `/api/interfaces*`, `/api/filters*`, `/api/capture*`, `/api/packets*`, `/api/status`, `/api/stats`, `/api/stream`
   6. Fallback `404 Not Found` JSON error.
6. After the handler returns, `free(body)` and `close(fd)` run unconditionally. Every non-SSE HTTP response sends `Connection: close` and `Cache-Control: no-store`.

### Built-In BPF Filter Presets (`k_filter_presets`)

`GET /api/filters/presets` serializes the static `k_filter_presets[]` table compiled into `http_server.c` (19 entries covering `""` All Traffic, HTTP/HTTPS/Web, DNS, SSH, TCP/UDP/ICMP/ARP, `ether proto 0x888e` for EAPOL, `type mgt subtype beacon`, `probe-req`, `deauth`/`disassoc`, TCP `SYN`/`RST`, IPv4/IPv6, and `not port 22`).

Meanwhile, `POST /api/filter/validate` tests the supplied expression with `bedrock_validate_filter()` (which compiles against `DLT_EN10MB`) and, if that rejects an 802.11 expression, falls back to `pcap_open_dead(DLT_IEEE802_11_RADIO, 65535)` so monitor-mode filters like `type mgt subtype beacon` validate cleanly even when no capture is running.

### Live SSE Stream Loop (`/api/stream`)

`handle_sse_stream()` keeps the TCP socket open and streams Server-Sent Events:

1. Sends `HTTP/1.1 200 OK` with `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache`, `Connection: keep-alive`, and `X-Accel-Buffering: no`.
2. Parses `?since=<id>` (default `0`) and immediately emits an initial `event: stats` snapshot.
3. Enters a loop checking `!server->stop_flag`:
   - Under `mgr->lock`, inspects `mgr->next_id - 1`. If `newest < last_id` (meaning `/api/capture/clear` or a new capture reset `next_id` to `1`), it resets `last_id = 0`.
   - Serializes up to **32 packets per batch** from `mgr->ring` into a temporary `strbuf_t` as `id: <id>\nevent: packet\ndata: {...}\n\n`.
   - If no new packets are available, waits up to **500 ms** on `pthread_cond_timedwait(&mgr->cond, &mgr->lock, &ts)`.
   - **Crucially, `mgr->lock` is released before calling `send_all()`**, preventing slow network clients from stalling packet capture.
   - Every 1,000,000 µs (1 second), emits an `event: stats` snapshot; on idle 500 ms wakeups between stats ticks, sends `: keepalive\n\n` to detect closed sockets.

---

## 4. Capture Manager & Live Analytics (`capture_mgr.c`)

`capture_mgr_t` owns the single active `bedrock_session_t`, the disk `.pcap` recorder (`bedrock_writer_t`), the 50-packet in-memory ring buffer, and rolling analytics.

### Key Constants & Data Structures

| Constant / Type | Value / Role | Details |
| :--- | :--- | :--- |
| `NH_RING_SIZE` | `50` | Number of recent `stored_packet_t` slots kept in `mgr->ring`. |
| `NH_RAW_PREVIEW_MAX` | `512` | Max raw bytes cached per packet in `sp->raw_preview` for instant hex dumps and live BPF re-filtering. |
| `NH_TIME_BUCKETS` | `60` | 1-second circular buckets for 60-second PPS/BPS time-series charts. |
| `NH_MAX_PROTO_ITEMS` | `16` | Distinct protocol counters in `mgr->protos[]`. |
| `NH_MAX_TALKERS` | `64` | Distinct source/destination address counters in `mgr->talkers[]`. |
| `NH_MAX_PORTS` | `64` | Distinct `(port, proto)` counters in `mgr->ports[]`. |

Each `stored_packet_t` stores:
- `id` (monotonically increasing from `1`), `timestamp_us`, `captured_len`, `wire_len`
- `bedcode_id` and `bedcode_ids[BEDINS_MAX_STACK_IDS]` (`bedcode_id_count`)
- `raw_preview[512]` (`raw_preview_len`)
- `bedcode_packet_t decoded` (flat C dissection)
- `char *bedins_json` (heap-allocated nested JSON tree from `bedins_parse_to_json()`)

### Packet Ingestion Pipeline (`on_captured_packet`)

Every packet delivered by `bedrock_capture()` passes through a deterministic 6-stage pipeline:

1. **Fast C Decode:** `bedcode_decode(raw->data, raw->captured_len, mgr->link_type, &decoded)` populates protocol, addresses, ports, summary, and flat fields.
2. **Trail `.trs` Dissection:** Acquires `mgr->bedins_lock`, calls `bedins_parse_packet()` (for `bedcode_id`, `bedcode_ids[]`, and flat fields) and `bedins_parse_to_json()` (for the nested `bedins_tree`), then releases `mgr->bedins_lock`.
3. **Metadata Enrichment:** Appends `META / bedcode-id` if `bp.bedcode_id != 0`, and adds `META / Service Hint` for well-known ports (`22` SSH, `53` DNS, `67`/`68` DHCP, `80` HTTP, `123` NTP, `443` HTTPS/TLS, `3306` MySQL, `5432` PostgreSQL, `8080` HTTP-Alt).
4. **Disk Recording & Ring Insertion (under `mgr->lock`):**
   - Writes the raw packet to `mgr->recorder` (`/tmp/readwire_session_<pid>.pcap` during live capture) so disk paging never loses packets even when the 50-slot ring wraps.
   - Assigns `id = mgr->next_id++`, overwrites `mgr->ring[(id - 1) % NH_RING_SIZE]`, frees the previous `bedins_json`, updates `total_packets`, `total_bytes`, `truncated_count`, `protos[]`, `talkers[]`, `ports[]`, and the 1-second `buckets[]` slot.
   - Calls `pthread_cond_broadcast(&mgr->cond)` to wake SSE listeners, then unlocks `mgr->lock`.
5. **Embedded Python Dispatch (outside `mgr->lock`):** If `bedpy_is_active(mgr->py)` is true, constructs a `bedpy_packet_t` (falling back to `decoded.fields` if `.trs` produced no fields) and calls `bedpy_dispatch(mgr->py, &pp)`.

### Live BPF Re-Filtering (`capture_mgr_apply_filter`)

When a user changes the BPF filter mid-capture:
- If a live capture is running (`mgr->running && !mgr->is_offline && mgr->session != NULL`), `bedrock_set_filter()` compiles and installs the new BPF program directly against the session's real datalink (`DLT_EN10MB` vs `DLT_IEEE802_11_RADIO`). If an 802.11 `wlan` filter fails on `DLT_EN10MB`, it appends a helpful hint recommending a monitor interface like `mon0`.
- Next, `filter_existing_ring_locked()` opens a `pcap_open_dead(dlt, 65535)` compiler for `mgr->datalink`, runs `pcap_offline_filter()` against each packet's `raw_preview` in `mgr->ring`, compacts the matching packets with renumbered IDs `1..kept_n`, and calls `rebuild_analytics_from_ring_locked()`.

### Lossless Disk Paging & Conversations

- `capture_mgr_serialize_page_json()` opens `session_pcap` (or the offline file) via `bedrock_open_file()`, skips to `offset`, and streams up to `limit` (default `50`, max `250`) freshly decoded packets into JSON.
- `capture_mgr_serialize_conversation_json()` scans the recorded `.pcap` (falling back to `mgr->ring` if no `.pcap` exists yet) and returns up to `max_count` (default `300`, max `500`) packets matching `(src == a && dst == b) || (src == b && dst == a)`, or any packet involving `a` when `b` is empty.

---

## 5. Injection Manager & TX Guardrails (`inject_mgr.c`)

`inject_mgr_t` handles both one-shot synthesis/TX (`POST /api/inject/build`, `POST /api/inject/send`) and up to **16** concurrent background injection jobs (`NH_MAX_INJECT_JOBS`).

### Job Limits & Template Expansion

| Limit Constant | Value | Meaning |
| :--- | :--- | :--- |
| `NH_MAX_INJECT_JOBS` | `16` | Maximum simultaneous saved/running injection tabs. |
| `NH_MAX_INJECT_KVS` | `32` | Maximum field key/value overrides per job. |
| `NH_MAX_INJECT_VARS` | `12` | Maximum dynamic `{var}` arrays per job. |
| `NH_MAX_VAR_VALUES` | `64` | Maximum values per `{var}` array (up to 127 chars each). |

Each background job runs in a detached thread (`inject_thread_main()`) that opens a `bedrock_open(iface, ...)` TX handle once, loops until `stop_req` or `sent_count >= target_count` (when `target_count > 0`), and sleeps in 50 ms increments between frames (minimum `interval_ms` is **10 ms**).

On every tick, `expand_template()` substitutes `{varName}` placeholders using `vars[vi].values[tick % vars[vi].value_count]`, allowing multiple variables to cycle independently across raw hex templates or `.trs` field values.

### Kernel & Link-Layer TX Guardrails (`validate_tx_guardrails`)

Before any packet is handed to `bedrock_send()`, `validate_tx_guardrails()` inspects `/sys/class/net/<iface>/type` and `/sys/class/net/<iface>/device/driver`:

1. **Monitor Mode (`ARPHRD_IEEE80211_RADIOTAP`, type `803`):**
   - Rejects frames shorter than **18 bytes**.
   - Requires Radiotap version byte `bytes[0] == 0`.
   - Parses little-endian `rt_len = bytes[2] | (bytes[3] << 8)` and enforces `rt_len >= 8` and `rt_len + 10 <= len`, blocking malformed headers that could trigger kernel `mac80211` bugs.
   - Detects `rtw89*` Realtek Wi-Fi drivers and clamps `interval_ms` to at least **50 ms** to prevent `rtw89_ops_tx` NULL-vif race panics during high-rate monitor TX.
2. **Ethernet (`ARPHRD_ETHER`, type `1`):**
   - Rejects frames shorter than **14 bytes** (minimum Ethernet II header).

---

## 6. Virtual Interface Manager (`viface_mgr.c`)

`viface_mgr_t` tracks up to **32** virtual interfaces (`NH_MAX_VIFACES`) and executes `ip` (`iproute2`) and `iw` directly via `fork()` + `execvp()`—**never through a shell**—capturing combined `stdout`/`stderr` over a pipe on failure.

### Input Validation Rules

- **Interface Name (`is_valid_ifname`):** Non-empty, 1–15 characters (`IFNAMSIZ - 1`), not `.` or `..`, restricted to `[A-Za-z0-9_.-]`.
- **IP/CIDR (`is_valid_cidr`):** Optional; up to 64 characters of `[0-9A-Fa-f.:/]`.
- **MTU:** `0` (leave default) or `68..9000`.
- **VLAN ID:** `1..4094` (for `type: "vlan"`).
- **Wi-Fi Channel:** `0` (leave default) or `1..196` (for `type: "monitor"`).

### Supported Virtual Interface Types

| `spec.type` | Underlying Command | Extra Behavior |
| :--- | :--- | :--- |
| `"dummy"` | `ip link add <name> type dummy` | Applies optional `ip_cidr`, `mtu`, and `bring_up`. Rolls back (`ip link del`) if options fail. |
| `"veth"` | `ip link add <name> type veth peer name <peer>` | Defaults `<peer>` to `<name[:11]>-p` if omitted; brings up both ends when `bring_up != 0`. |
| `"vlan"` | `ip link add link <parent> name <name> type vlan id <vlan_id>` | Requires valid `parent` and `vlan_id` in `1..4094`. |
| `"monitor"` | `iw dev <parent> interface add <name> type monitor` | Requires `iw` in `$PATH` and valid Wi-Fi `parent`. Optionally sets `mtu`, `up`, and `iw dev <name> set channel <ch>`. |

Other operations:
- `viface_mgr_delete()`: Uses `iw dev <name> del` for recorded monitor interfaces (with `ip link del` fallback).
- `viface_mgr_set_state()`: Runs `ip link set dev <name> up|down`.
- `viface_mgr_rename()`: Brings interface `down`, runs `ip link set dev <old> name <new>`, and brings it back `up`.
- `viface_mgr_set_channel()`: Runs `iw dev <name> set channel <ch>`.

---

## 7. Static Asset Server & JSON Utilities (`static_fs.c`, `json_util.c`)

### Static File Serving (`static_fs.c`)

`static_load_file()` safely serves files out of `cfg.web_dir`:
1. Strips a leading `/` and maps empty paths to `index.html`.
2. `is_safe_rel_path()` rejects any path containing empty segments, `.` or `..`, backslashes, or characters outside `[A-Za-z0-9._-]`.
3. `stat()` verifies the target is a regular file (`S_ISREG`) no larger than **8 MiB** (`8 * 1024 * 1024` bytes).
4. `static_mime_type()` maps `.html`, `.css`, `.js`/`.mjs`, `.json`, `.svg`, `.png`, `.jpg`/`.jpeg`, `.ico`, `.woff2`, and `.txt`/`.md` (defaulting to `application/octet-stream`).

### Dynamic String Buffer & Minimal JSON Parser (`json_util.c`)

To avoid heavy third-party JSON dependencies, `json_util.c` provides two lightweight primitives:
- **`strbuf_t`:** An auto-growing string buffer starting at 512 bytes and doubling capacity on demand. If `realloc()` fails, `sb->oom` latches to `1` so subsequent appends become safe no-ops. `sb_append_json_str()` escapes `"`, `\`, `\b`, `\f`, `\n`, `\r`, `\t`, and control bytes `< 0x20` as `\u00XX`.
- **`json_get_string()` / `json_get_int()`:** Targeted key extractors that scan for `"key" : ...` without building a full DOM. `json_get_int()` also recognizes JSON booleans (`true` → `1`, `false` → `0`).

---

## 8. Threading & Mutex Hierarchy

Because `readwire-http` runs concurrent HTTP workers, a capture thread, SSE stream threads, injection sender threads, PTY reader threads, and an Alpine bootstrap thread, locks are strictly ordered to prevent deadlocks:

| Mutex | Protects | Ordering / Non-Blocking Rule |
| :--- | :--- | :--- |
| `mgr->lock` | `capture_mgr_t` ring, session handle, recorder, analytics, `mgr->cond` | **Never held during socket `send_all()` or `bedpy_dispatch()`.** Released before Python GIL acquisition. |
| `server->bedins_lock` | `server->bedins` (`bedins_engine_t *`) | Held only during `.trs` parse/build/schema calls and hot-reload swap in `handle_bedins_load()`. Never nested inside `mgr->lock`. |
| `vm->lock` | `viface_mgr_t.items[]` | Held only for in-memory list updates/serialization; external `ip`/`iw` `fork/exec` runs unlocked. |
| `inject->pool_lock` → `j->lock` | `inject_mgr_t.jobs[]` pool → individual `inject_job_t` | Always acquire `pool_lock` before `j->lock` when serializing; release `pool_lock` before `job_stop_internal()` or `pthread_mutex_destroy()`. |
| `alpine->lock` | `alpine_mgr_t` state, messages, error string | Never held during `curl`/`tar`/`bwrap` subprocess execution. |
| `pm->pool_lock` → `s->lock` | `pty_mgr_t.sessions[]` pool → individual `pty_session_t` & `s->cond` | `pool_lock` may wrap `s->lock` during serialization; `s->lock` is released before `write(master_fd)` or `nh_send_all()`. |
| `bp->lock` + Python GIL | `bedpy_t.insts[]` and CPython interpreter state | Always acquire the **Python GIL (`PyGILState_Ensure`) before `bp->lock`** when both are needed, preventing GIL/mutex inversions. |
