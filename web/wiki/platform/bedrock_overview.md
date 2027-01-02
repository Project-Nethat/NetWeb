# Bedrock Overview & Zero-Decoder Design

**Bedrock** (`github.com/readwire/Bedrock`) is Readwire's pure C11 **packet capture, BPF filtering, PCAP recording, interface discovery, and raw frame transmission** library built on top of `libpcap`. If you think of Readwire as a two-part engine, Bedrock is the **muscle** that moves raw bytes cleanly between network hardware (or `.pcap` files) and memory, while Trail is the **brain** that decodes and synthesizes what those bytes mean.

> **Core Philosophy:** Bedrock **never** decodes packet payloads and **never** `#include`s Trail (`bedcode.h` or `bedins.h`). It only moves raw `const uint8_t *data` buffers, timestamps, lengths, and datalink metadata cleanly between network interfaces, `.pcap` files, and your application.

---

## Why Strict Separation of Concerns Matters

In many packet-capture tools, capture logic and protocol dissection are tangled together in the same source files. That coupling creates three real-world problems:

1. **Privilege Creep:** Packet capture on Linux requires elevated privileges (`CAP_NET_RAW` / `CAP_NET_ADMIN` or root), whereas protocol parsing does not. Keeping Bedrock strictly focused on I/O means you can run Trail's parser in an unprivileged process, sandbox, or unit test without ever touching `libpcap` or raw sockets.
2. **Link-Layer Independence:** Whether a packet arrives from a live Wi-Fi monitor interface (`mon0`), a wired Ethernet port (`eth0`), a virtual `veth` pair, or an archived `.pcap` file on disk, Bedrock hands your application the exact same `bedrock_packet_t` structure.
3. **Zero Recompilation for Protocols:** Because Bedrock has no knowledge of protocol internals, adding a new `.trs` protocol to Trail never requires touching or relinking Bedrock.

```
+-------------------------------------------------------------------+
|                        Your Application /                         |
|                  readwire-http / nethat_bridge.c                  |
+-------------------------------+-----------------------------------+
                                |
          raw bytes + DLT       |       decoded tree / synthesized bytes
                                v
+-------------------------------+-----------------------------------+
|  Bedrock (libbedrock + libpcap)  |  Trail (libbedcode, zero-deps) |
|  - bedrock_open / open_file      |  - bedcode_decode()            |
|  - bedrock_set_filter (BPF)      |  - bedins_parse_packet()       |
|  - bedrock_capture / next_packet |  - bedins_parse_to_json()      |
|  - bedrock_writer_* (.pcap)      |  - bedins_build_packet()       |
|  - bedrock_send_packet()         |                                |
+----------------------------------+--------------------------------+
```

---

## Key Capabilities of Bedrock

### 1. Unified Live & Offline Capture

Bedrock exposes the exact same callback loop (`bedrock_capture()`) and synchronous pull API (`bedrock_next_packet()`) whether you open a live NIC with `bedrock_open("mon0", ...)` or an offline capture file with `bedrock_open_file("trace.pcap", ...)`.

This means any analyzer, logger, or Bedpy/C pipeline you write works identically on live RF traffic and recorded `.pcap` test fixtures without changing a single line of capture code.

### 2. DLT-Aware Atomic BPF Filtering

Berkeley Packet Filters (BPF) depend heavily on the session's **datalink type (DLT)**. For example, a filter like `wlan type mgt subtype beacon` is valid on an `IEEE802_11_RADIO` (`mon0`) interface, while `tcp port 443` behaves differently on `EN10MB` (`eth0`) versus `IEEE802_11_RADIO`.

Bedrock solves two common BPF headaches:

- **Real-DLT Compilation (`bedrock_session_datalink_name()` + `bedrock_set_filter()`):** Bedrock compiles your BPF expression against the active session's actual DLT. If the expression has a syntax error or is incompatible with that link layer, Bedrock **rolls back cleanly** and leaves your previous filter intact instead of crashing or dropping the capture handle.
- **Root-Free Syntax Checking (`bedrock_validate_filter()`):** You can validate BPF expressions from unprivileged UI processes or CLI tools without opening a live NIC or holding `CAP_NET_RAW`.

### 3. Lossless Disk-Backed PCAP Recording (`bedrock_writer_*`)

High-throughput captures (such as busy 2.4 GHz / 5 GHz monitor channels or gigabit Ethernet bursts) can easily outpace a UI ring buffer. Bedrock provides `bedrock_writer_open()`, `bedrock_writer_write()`, and `bedrock_writer_close()` to stream every captured `bedrock_packet_t` straight to a standard `.pcap` file matching the session's exact datalink type.

In `readwire-http`, this powers **Capture & Paging**: the web UI displays a responsive 50-row live tail while Bedrock records 100% of packets to disk so you can page back with **◀ Prev 50** / **Next 50 ▶** without losing a single frame.

### 4. Raw Frame Injection (`bedrock_send_packet`)

Any open live `bedrock_session_t` can also transmit raw wire bytes via `bedrock_send_packet()` (or `bedrock_send()`). Bedrock does not inspect, modify, or validate protocol headers—it hands your exact byte buffer to `libpcap` / the kernel NIC driver.

- On **Ethernet (`EN10MB`)**, your buffer starts at the 14-byte Ethernet II header (Destination MAC, Source MAC, EtherType).
- On **Wi-Fi Monitor Mode (`IEEE802_11_RADIO`)**, your buffer starts with a minimal TX Radiotap header followed by the 802.11 MAC header and payload; the radio hardware appends the 4-byte FCS automatically.

### 5. Host Interface Discovery (`bedrock_list_interfaces`)

Bedrock enumerates host network interfaces along with their IPv4/IPv6 addresses and link flags (`UP`, `RUNNING`, `LOOPBACK`), freeing the list cleanly with `bedrock_free_interfaces()`.

---

## Understanding Datalink Types (DLTs) in Readwire

Choosing the right interface and understanding its DLT is the single most important step before capturing or filtering packets:

| Datalink Name | Typical Interfaces | Frame Starts With | Notes |
| :--- | :--- | :--- | :--- |
| `EN10MB` | `eth0`, `enp3s0`, `wlp1s0`, `dummy0`, `veth0` | 14-byte Ethernet II header | Standard wired/managed-Wi-Fi capture. OS strips 802.11 headers on managed Wi-Fi. |
| `IEEE802_11_RADIO` | `mon0`, `wlan0mon` | Variable Radiotap header + 802.11 MAC | Raw Wi-Fi airwaves capture. Required for Beacons, Probes, Auth, Deauth, RTS/CTS, and Custom OTA. |
| `LINUX_SLL` | `any` | 16-byte Linux cooked header | Captures across all host interfaces simultaneously (read-only; cannot inject on `any`). |

> **Tip:** To query the active session's DLT in C, call `bedrock_session_datalink_name(sess)` and pass that string straight into Trail's `bedcode_link_from_name()` or `bedins_parse_packet()`. That guarantees Bedrock and Trail always agree on how to interpret byte `0`.

---

## Permissions & Linux Capabilities

On Linux, opening a live interface for raw capture or injection requires `CAP_NET_RAW` and `CAP_NET_ADMIN` (for example, via `setcap cap_net_raw,cap_net_admin=eip` on the server binary, or running with `sudo`).

However, several Bedrock operations work **without root**:

- `bedrock_open_file()` — Reading `.pcap` files from disk.
- `bedrock_validate_filter()` — Checking BPF syntax before starting a capture.
- `bedrock_writer_*` — Writing `.pcap` files to user-writable paths.

---

## Quick-Start Examples Across C, Python, JS & curl

### C: Capture 5 Packets, Record to `.pcap`, and Decode with Trail

```c
#include "bedrock.h"
#include "nethat_bridge.h"
#include <stdio.h>

typedef struct {
    bedrock_writer_t *writer;
    const char *dlt;
} app_ctx_t;

static void on_packet(const bedrock_packet_t *pkt, void *ud) {
    app_ctx_t *ctx = (app_ctx_t *)ud;
    char err[BEDROCK_ERRBUF_SIZE];

    if (ctx->writer) {
        bedrock_writer_write(ctx->writer, pkt, err, sizeof(err));
    }

    bedcode_packet_t decoded;
    if (nethat_bridge_decode(NULL, ctx->dlt, pkt, &decoded, NULL) == 0) {
        printf("[%s] %s -> %s (%u B) | %s\n",
               decoded.protocol, decoded.src_addr, decoded.dst_addr,
               pkt->captured_len, decoded.summary);
    }
}

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;

    if (bedrock_open("mon0", NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Open failed: %s\n", err);
        return 1;
    }

    bedrock_set_filter(sess, "wlan type mgt subtype beacon", err, sizeof(err));

    bedrock_writer_t *writer = NULL;
    bedrock_writer_open(sess, "/tmp/beacons.pcap", &writer, err, sizeof(err));

    app_ctx_t ctx = {
        .writer = writer,
        .dlt = bedrock_session_datalink_name(sess),
    };

    bedrock_capture(sess, 5, on_packet, &ctx, err, sizeof(err));

    if (writer) bedrock_writer_close(writer);
    bedrock_close(sess);
    return 0;
}
```

### Python: Start a Live Capture & Apply a BPF Filter (`nethat_sdk.py`)

```python
import time
import nethat_sdk as rw

print("Interfaces:", [i["name"] for i in rw.interfaces().get("interfaces", [])])

# Start live capture on mon0 with a Beacon BPF filter
rw.start_capture(source="mon0", mode="live", bpf="wlan type mgt subtype beacon")
time.sleep(2)

# Fetch the latest captured packets
res = rw.packets(since=0, limit=10)
for pkt in res.get("packets", []):
    print(pkt["id"], pkt["src"], "->", pkt["dst"], "|", pkt["summary"])

# Update the BPF filter live without stopping the capture
rw.apply_filter("wlan type mgt subtype probe-req")
```

### JavaScript: Control Capture via `capture_driver.js`

```js
import { createHttpDriver } from './drivers/http.js';
import { createCaptureDriver } from './drivers/capture_driver.js';

const http = createHttpDriver('http://127.0.0.1:8080');
const capture = createCaptureDriver(http);

await capture.validateFilter('tcp port 443');
await capture.start({ mode: 'live', source: 'eth0', filter: 'tcp port 443' });

const status = await capture.getStatus();
console.log('Active capture:', status);
```

### curl: Start, Filter, Inspect Status, and Save a `.pcap`

```bash
# Start live capture on eth0
curl -s -X POST http://127.0.0.1:8080/api/capture/start \
  -H "Content-Type: application/json" \
  -d '{"mode":"live","source":"eth0","filter":"arp or icmp"}' | jq .

# Check capture status and DLT
curl -s http://127.0.0.1:8080/api/status | jq .

# Save recorded capture to disk
curl -s -X POST http://127.0.0.1:8080/api/capture/save \
  -H "Content-Type: application/json" \
  -d '{"path":"/tmp/session.pcap"}' | jq .

# Stop capture
curl -s -X POST http://127.0.0.1:8080/api/capture/stop -H "Content-Type: application/json" -d '{}' | jq .
```

---

## Troubleshooting Bedrock

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **`bedrock_open` fails with permission error** | Binary lacks `CAP_NET_RAW` / `CAP_NET_ADMIN`. | Run with `sudo` or grant capabilities to the executable. |
| **`bedrock_set_filter` rejects `wlan ...`** | Interface is `EN10MB` (e.g., `wlp1s0` or `eth0`), not monitor mode. | Use a monitor-mode interface (`mon0`) with `IEEE802_11_RADIO` DLT. |
| **Capture succeeds but 0 packets arrive** | Interface is `DOWN` or `mon0` is on the wrong Wi-Fi channel. | Bring interface `UP` and tune `mon0` to the target channel. |
| **`bedrock_send_packet` fails on `any`** | The Linux `any` pseudo-interface (`LINUX_SLL`) does not support TX. | Open a concrete interface (`eth0`, `mon0`, `veth0`) for injection. |

---

## Architecture Deep Dive: How `readwire-http` Uses Bedrock

Inside `readwire-http`, Bedrock is the sole component that touches `libpcap`, network sockets, and `.pcap` files on disk:

1. **Background Capture Thread:** Runs `bedrock_capture(sess, 0, ...)` on a dedicated worker thread. On every incoming packet, it writes the raw frame to a `bedrock_writer_t` `.pcap` file on disk first—guaranteeing zero packet loss even if the browser UI is slow or disconnected—and then pushes a compact decoded summary onto the SSE broadcast queue.
2. **Thread-Safe Stop & Filter Updates:** When you click **Stop** in the Ribbon or type a new BPF filter, the HTTP handler thread calls `bedrock_set_filter()` (which atomically rolls back if invalid) or `bedrock_stop()` to break out of `bedrock_capture()` without race conditions.
3. **Disk-Backed Paging:** When you click **◀ Prev 50** in the Capture view, the server opens the recorded `.pcap` via `bedrock_open_file()`, seeks/reads the requested 50-packet window, decodes it with Trail, and returns JSON—so the browser never has to hold hundreds of thousands of packets in JavaScript memory.
4. **Raw TX Guardrails:** When you click **Send Once** or start an injection job, `readwire-http` validates your interface state (`UP`/`DOWN`, monitor mode, channel) and hands the synthesized bytes to `bedrock_send_packet()`.

---

## BPF Filter Cheat Sheet by Datalink Type

Because Bedrock compiles BPF expressions against the session's real DLT, knowing which expressions belong to `EN10MB` versus `IEEE802_11_RADIO` saves hours of trial and error:

| Goal | `EN10MB` (Ethernet / Managed Wi-Fi) | `IEEE802_11_RADIO` (`mon0` Monitor Mode) |
| :--- | :--- | :--- |
| **Match specific MAC** | `ether host 02:ca:fe:ba:be:01` | `wlan host 02:ca:fe:ba:be:01` |
| **Match Beacons only** | *(Not visible on `EN10MB`)* | `wlan type mgt subtype beacon` |
| **Match Probe Requests** | *(Not visible on `EN10MB`)* | `wlan type mgt subtype probe-req` |
| **Match Auth & Deauth** | *(Not visible on `EN10MB`)* | `wlan type mgt subtype auth or wlan type mgt subtype deauth` |
| **Match EAPOL (WPA2 4-Way)** | `ether proto 0x888e` | `ether proto 0x888e` (works over 802.11 Data too) |
| **Match ARP / ICMP** | `arp or icmp` | `arp or icmp` |
| **Match TCP/UDP port** | `tcp port 443 or udp port 53` | `tcp port 443 or udp port 53` |

> **Tip:** Always test unfamiliar BPF filters with `bedrock_validate_filter()` (or `POST /api/filter/validate`) before deploying them in automated scripts. Remember that `bedrock_validate_filter()` validates against `DLT_EN10MB`, whereas `bedrock_set_filter()` validates against the live session's actual DLT (`IEEE802_11_RADIO` on `mon0`).

---

## Virtual Interfaces for Root-Safe & Hardware-Free Labs

You do not need physical Wi-Fi dongles or Ethernet switches to test Bedrock:

- **`dummy` Interface:** Ideal for testing raw L2 injection (`bedrock_send_packet`) and capture (`bedrock_open`) on a single machine without touching your real LAN.
- **`veth` Pair (`veth0` ↔ `veth1`):** Acts like a virtual Ethernet crossover cable. Inject frames into `veth0` with `bedrock_send_packet()` and capture them on `veth1` with `bedrock_capture()`.
- **`mac80211_hwsim` + `monitor`:** Simulates multiple 802.11 radios in the Linux kernel so you can test `IEEE802_11_RADIO` Beacons, Probe Requests, and `CustomMeshBeacon` OTA frames completely offline.

---

## Summary Checklist for Bedrock Users

1. **Keep Bedrock Decoder-Free:** Never add protocol parsing inside Bedrock; pass `bedrock_packet_t` buffers and `bedrock_session_datalink_name(sess)` to Trail (`bedcode.h` / `bedins.h`) or `nethat_bridge_decode()`.
2. **Validate Before Applying:** Use `bedrock_validate_filter()` in unprivileged UI/CLI code and rely on `bedrock_set_filter()` for atomic rollback on live sessions.
3. **Record Early, Page Later:** Open a `bedrock_writer_t` alongside live capture whenever you cannot afford to drop bursts, then replay with `bedrock_open_file()`.
4. **Match Hardware State:** Before capturing or injecting on `mon0`, verify the interface is `UP`, tuned to the target channel, and not fighting a managed `wlp1s0` interface on the same `wiphy`.
