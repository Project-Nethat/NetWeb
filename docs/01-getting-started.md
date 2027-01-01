# 01 — Getting Started

This guide explains NetHat from scratch, assumes **zero prior packet-analysis experience**, and walks you through building and running your first capture.

---

## What Is a Packet?

Whenever your computer loads a webpage, sends a chat message, or connects to Wi-Fi, data is broken into small chunks called **packets** (or **frames** at the link layer). Think of a packet like nested envelopes:

```text
+-------------------------------------------------------------------+
| Ethernet Frame  (Who on the local LAN sent/received it: MACs)     |
|  +-------------------------------------------------------------+  |
|  | IPv4 / IPv6 Packet  (Source & destination IP addresses)     |  |
|  |  +-------------------------------------------------------+  |  |
|  |  | TCP / UDP Segment  (Source & destination port numbers)|  |  |
|  |  |  +-------------------------------------------------+  |  |  |
|  |  |  | Application Data  (HTTP, DNS, TLS, SSH, FTP...) |  |  |  |
|  |  |  +-------------------------------------------------+  |  |  |
|  |  +-------------------------------------------------------+  |  |
|  +-------------------------------------------------------------+  |
+-------------------------------------------------------------------+
```

NetHat:
1. **Captures** those raw bytes from a network interface (or a saved `.pcap` file) using **`bedrock`**.
2. **Decodes** each nested envelope into human-readable fields and a JSON tree using **`bedcode`** + **`.bedins`**.
3. **Streams** them live to a clean browser dashboard using **`server`** + **`web`**.
4. **Scripts** automated reactions (alerts, logging, network forwarding) in **Python 3** using **`bedpy`**.

---

## Beginner Glossary

| Term | Plain-English Meaning |
|---|---|
| **Interface (`eth0`, `wlan0`, `lo`)** | A network adapter (physical or virtual). `lo` is loopback (traffic to/from your own machine). |
| **BPF Filter** | A tiny fast rule passed to the kernel (e.g. `tcp port 443`) so you only capture packets you care about. |
| **`.pcap` File** | Standard saved recording of raw captured packets. You can replay it without `sudo`. |
| **MAC Address** | 6-byte hardware address on a local network (e.g. `6e:22:f7:fb:1c:7c`). |
| **IP Address** | Logical address used for routing across networks (IPv4 like `10.0.0.1` or IPv6 like `::1`). |
| **Port** | Number identifying which app/service on a machine receives the data (e.g. `80` HTTP, `443` HTTPS, `53` DNS, `22` SSH). |
| **Endianness** | Byte order of multi-byte numbers. Network protocols are usually **big-endian**; Wi-Fi Radiotap/802.11 is **little-endian**. |
| **Monitor Mode** | Special Wi-Fi adapter mode that captures raw radio frames (Beacons, Probe Requests, EAPOL 4-way handshakes) even before joining a network. |
| **`bedcode-id`** | Numeric identifier assigned to each `.bedins` protocol definition (e.g. `4000` for EAPOL, `5010` for Wi-Fi Beacon). |

---

## Prerequisites (Linux)

Install the build toolchain and libraries:

- **Arch Linux:**
  ```bash
  sudo pacman -S gcc make libpcap python curl
  # Optional, only needed to create Wi-Fi monitor interfaces from the UI:
  sudo pacman -S iw
  ```
- **Debian / Ubuntu:**
  ```bash
  sudo apt install build-essential libpcap-dev python3-dev curl iw
  ```

---

## Building & Running Tests

From the NetHat repository root:

```bash
make          # Compiles all static libraries, bin/nethat, bin/bedcode, examples, tests
make test     # Runs all 4 root-free unit test suites
```

Expected passing output ends with:
```text
All bedcode tests passed!
All .bedins engine tests passed!
[PASS] test_bedpy (decorator, on_id, fields, REPL)
```

---

## Starting the NetHat Web App

### Option A: Interactive prompt
```bash
./bin/nethat
```
It asks for:
- Bind address (press Enter for `127.0.0.1`)
- Port (press Enter for `8080`)

### Option B: Flags (great for scripts)
```bash
./bin/nethat -H 127.0.0.1 -p 8080 --no-prompt
```

### Option C: Live capture permissions
Reading live packets from Linux network interfaces requires `root` or `CAP_NET_RAW`:
```bash
sudo ./bin/nethat -H 127.0.0.1 -p 8080 --no-prompt
```
*(Or grant capabilities once so you don't need `sudo`: `sudo setcap cap_net_raw,cap_net_admin=eip ./bin/nethat` — note `make clean && make` resets this.)*

Open your browser at **`http://127.0.0.1:8080`**.

---

## Your First 2-Minute Walkthrough

1. On **`#/capture`**:
   - Choose **Live Interface** (e.g. `lo` or `wlan0`) **or** switch **Source** to **`.pcap File Replay`** and enter a path to a `.pcap` file.
   - Optionally pick a preset from **Common Filters** (e.g. `DNS (port 53)`).
   - Click **Start Capture**.
   - Click any row in the packet table and hover over fields in the **Decoded Hierarchy** tree — the exact matching bytes light up in the raw dump!
2. Click **Analytics** (`#/analytics`) to see the 60-second rate chart, protocol donut, top talkers, and top ports.
3. Click **Terminal** (`#/terminal`) to run Python scripts reacting to live packets — click **Run Script** to arm the preloaded WPA2 EAPOL 4-way handshake logger!
4. Click **Rules** (`#/rules`) to search the compiled `bedcode-id` dispatch index.

Next: [02 — Architecture & Dataflow](02-architecture-and-dataflow.md)
