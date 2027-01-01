# 10 — CLI Reference & Troubleshooting

---

## `bin/nethat` — Local Web Server

```bash
./bin/nethat                              # Interactive host [127.0.0.1] & port [8080] prompt
./bin/nethat -H 127.0.0.1 -p 9090         # Custom host and port
./bin/nethat -H 0.0.0.0 -p 8080 --no-prompt
./bin/nethat -w ./web --no-prompt         # Custom web asset directory
sudo ./bin/nethat                         # Needed for live interface capture / virtual ifaces
```

---

## `bin/bedcode` — `.bedins` Dissector CLI

```bash
# Build & display the dispatch index table (with numeric bedcode-ids)
./bin/bedcode index bedins_lib

# Validate syntax and fetch URL/path rules without downloading anything
./bin/bedcode validate bedins_lib --no-fetch

# Execute download/fetch/save/sync directives inside a bootstrap .bedins manifest
./bin/bedcode sync manifest.bedins --dir bedins_lib

# Decode a raw hex packet directly into nested JSON
./bin/bedcode parse <hex_bytes> --rules bedins_lib --link EN10MB
./bin/bedcode parse <hex_bytes> --rules bedins_lib --link IEEE802_11_RADIO
```

*(Flags `--dir DIR` and `--no-fetch` work before or after positional file/directory arguments.)*

---

## Standalone Example Binaries (`examples/`)

| Binary | Command | Demonstrates |
|---|---|---|
| `bin/list_ifaces` | `./bin/list_ifaces` | `bedrock_list_interfaces()` |
| `bin/open_session` | `sudo ./bin/open_session lo` | `bedrock_open()` / `bedrock_close()` |
| `bin/test_filter` | `./bin/test_filter` | Root-free `bedrock_validate_filter()` |
| `bin/capture` | `sudo ./bin/capture lo 5 "tcp or udp"` | `bedrock_capture()` callback loop |
| `bin/capture_decode` | `sudo ./bin/capture_decode lo 5` | `bedrock` + `bedcode` together |
| `bin/bedins_cli` | `./bin/bedins_cli bedins_lib` | Minimal `bedins.h` C example |

---

## Common Issues & Fixes

### 1. `Permission denied` when starting live capture
Linux requires `CAP_NET_RAW` to sniff interfaces. Either:
- Run with `sudo ./bin/nethat`, **or**
- Use **`.pcap File Replay`** (works with zero privileges), **or**
- Grant capabilities: `sudo setcap cap_net_raw,cap_net_admin=eip ./bin/nethat`.

### 2. Wi-Fi monitor interface creation says `iw` not found
Install `iw` on Arch (`sudo pacman -S iw`) or Debian/Ubuntu (`sudo apt install iw`). Also note you need `sudo` (`CAP_NET_ADMIN`) to create `dummy`, `veth`, `vlan`, or `monitor` interfaces.

### 3. `.bedins` `download` / `fetch` says `invalid save path` or `invalid download URL`
Safety guards reject:
- URLs that aren't `http://` or `https://` (no `file://`, `ftp://`, or spaces)
- Save paths starting with `/`, containing `..`, `\`, or not ending in `.bedins`
Use paths like `"IP/TCP/FTP/ftp.bedins"`.

### 4. Python hook doesn't fire on Wi-Fi EAPOL / Beacons
- Make sure your capture datalink is `IEEE802_11_RADIO` (monitor mode).
- Use `@nethat.on_id(5010)` for Beacons, `@nethat.on_id(5031)` for Deauth, and `@nethat.on_id(4000)` for EAPOL (which now chains from both Ethernet `1000` and Wi-Fi `5000`).
- Verify `nethat.alert()` or `print()` output appears in `#/terminal` — any Python exception traceback prints right into the console in red.

### 5. Rebuilding after editing C headers
Always run `make clean && make` if you change structs in `bedrock.h`, `bedcode.h`, `bedins.h`, or `bedpy.h`, to guarantee zero ABI mismatches between object files.

---

Back to [Documentation Index](README.md)
