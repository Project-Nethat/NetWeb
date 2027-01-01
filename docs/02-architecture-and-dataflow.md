# 02 — Architecture & Dataflow

NetHat is intentionally split into **independent, single-purpose modules** so each piece can be studied, tested, or reused on its own.

---

## High-Level Module Dependency Diagram

```mermaid
flowchart LR
    NIC["NIC / .pcap file"] --> Bedrock["bedrock/ (libpcap wrapper)"]
    Bedrock --> CaptureMgr["server/capture_mgr.c"]
    CaptureMgr --> Bedcode["bedcode/ (C decoder)"]
    CaptureMgr --> Bedins["bedcode/bedins (rule engine)"]
    BedinsLib["bedins_lib/ (22 .bedins files)"] --> Bedins
    CaptureMgr --> Bedpy["bedpy/ (Python 3.14 + nethat API)"]
    CaptureMgr --> Ring["512-slot Ring Buffer + Analytics"]
    Ring --> HTTP["server/http_server.c (HTTP/1.1 + SSE)"]
    HTTP --> Web["web/ (5-view SPA)"]
    Viface["server/viface_mgr.c (ip / iw)"] --> HTTP
```

### Strict Isolation Rules
| Module | Depends On | Does **NOT** Depend On |
|---|---|---|
| `bedrock/` | `libpcap` | `bedcode`, `bedpy`, `server` |
| `bedcode/` (incl. `bedins`) | C stdlib only (`curl` via `execvp` only if a `.bedins` file contains `download`/`fetch`) | `libpcap`, `libpython`, `server` |
| `bedpy/` | `bedins.h`, `libpython3.14`, `-pthread` | `libpcap`, `server` |
| `server/` | `bedrock`, `bedcode`, `bedpy`, POSIX sockets, `-pthread` | Any third-party web framework |
| `web/` | Browser built-ins only | External CDNs, npm, Node.js |

---

## Exact Lifecycle of One Captured Packet

When a packet arrives on `bedrock_capture()`'s background thread (`capture_thread_main` in `server/src/capture_mgr.c`), these steps happen in exact order:

```text
1. libpcap delivers (pcap_pkthdr, const u_char *bytes) to bedrock.
2. bedrock builds a clean bedrock_packet_t (timestamp_us, captured_len, wire_len, data)
   and invokes on_captured_packet().
3. bedcode_decode() runs compiled C dissectors -> bedcode_packet_t
   (protocol, src_addr, dst_addr, ports, summary, fields[] with byte offset/length).
4. Under bedins_lock:
   a. bedins_parse_packet() -> bedins_parsed_t (bedcode_id, bedcode_ids[], flat fields[])
   b. bedins_parse_to_json() -> heap-allocated exact nested JSON tree (bedins_json)
5. Optional metadata hints added ("bedcode-id", well-known "Service Hint").
6. If bedpy has active hooks and bedins_json != NULL:
   py_tree_copy = strdup(bedins_json)   // race-free copy before entering mgr->lock
7. Under mgr->lock:
   - Assign monotonically increasing packet id (1, 2, 3, ...)
   - Overwrite slot (id - 1) % 512 in mgr->ring[] (freeing any previous bedins_json)
   - Copy up to 512 bytes into sp->raw_preview[]
   - Update total_packets, total_bytes, truncated_count
   - Update protos[], talkers[], ports[], and 60-second time_bucket[]
   - pthread_cond_broadcast(&mgr->cond) -> wakes all waiting SSE browser streams
8. Release mgr->lock.
9. Outside mgr->lock, if bedpy is active:
   - Build bedpy_packet_t (using .bedins flat fields, or C fields fallback if empty)
   - Pass full raw bytes (NOT truncated to 512) + py_tree_copy
   - Call bedpy_dispatch(mgr->py, &pp) -> runs matching Python hooks
   - Free py_tree_copy
```

### Why Step 9 Runs Outside `mgr->lock`
Because Python scripts are allowed to call **`nethat.stats()`**, which calls `capture_mgr_serialize_stats_json()`, which acquires `mgr->lock`. If `bedpy_dispatch()` ran while holding `mgr->lock`, calling `nethat.stats()` inside a hook would immediately **deadlock**! Releasing `mgr->lock` first makes it completely safe.

---

## Concurrency & Locks

NetHat uses three mutexes with a strict lock hierarchy:

1. **`server->bedins_lock`**: Protects swapping/reloading the shared `bedins_engine_t *` pointer (e.g., when a user clicks **Load & Re-index** on `#/rules`) while the capture thread parses packets.
2. **`mgr->lock`**: Protects the 512-slot packet ring buffer, capture state flags, and analytics counters. Paired with `mgr->cond` so SSE streaming threads sleep efficiently (`pthread_cond_timedwait` up to 500 ms) instead of busy-polling.
3. **`bp->console_lock`** (in `bedpy`): Protects the 512-line Python console ring buffer shared between capture threads (which call `print()` / `nethat.alert()`), HTTP threads (which poll `/api/python`), and REPL evaluations.
4. **Python GIL**: After `Py_Initialize()` in `bedpy_create()`, NetHat calls `PyEval_SaveThread()` so the main thread releases the GIL. Every call into Python (`bedpy_load_script`, `bedpy_eval`, `bedpy_stop`, `bedpy_dispatch`) wraps itself in `PyGILState_Ensure()` / `PyGILState_Release()`.

---

## Memory Bounds (Anti-Leak & Anti-Hang Design)

| Buffer | Location | Capacity | Eviction Policy |
|---|---|---|---|
| Server packet ring | `capture_mgr_t.ring` | `512` packets | Overwrite oldest (`(id - 1) % 512`), freeing old `bedins_json` |
| Raw preview bytes (UI/SSE) | `stored_packet_t.raw_preview` | `512` bytes | Truncated for SSE payload; full packet bytes still go to `bedpy` |
| Analytics time buckets | `capture_mgr_t.buckets` | `60` seconds | Circular modulo `sec % 60` |
| Python console ring | `bedpy.console` | `512` lines | Overwrite oldest (`(seq - 1) % 512`) |
| Browser packet table | `web/app.js` `MAX_CLIENT_PACKETS` | `300` rows | Batched `rAF` flush every 80 ms + O(1) `firstElementChild.remove()` |
| SSE batch size | `handle_sse_stream()` | `32` packets/flush | Streams smoothly without starving stats updates |

---

Next: [03 — Bedrock Capture Engine](03-bedrock-capture-engine.md)
