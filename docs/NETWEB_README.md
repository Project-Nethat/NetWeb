# NetWeb v1.0

The Web Workbench, HTTP/SSE Server, Embedded Python Runtime (`bedpy`), Cross-Platform CLI Manager, and Driver Bridge for the **NetHat** ecosystem (`https://github.com/Project-Nethat/NetWeb`).

## Architecture & Module Independence

`NetWeb` connects **[Bedrock](https://github.com/psycatwrist/Bedrock)** (capture/TX) and **[Bedcode](https://github.com/psycatwrist/Bedcode)** (dissection/synthesis) strictly through standalone driver modules in [`drivers/`](drivers/):

- **`server/`** — Multi-threaded C11 HTTP/1.1 + SSE server (`libnethat_server.a`), session `.pcap` disk recorder, paged packet reader, interface manager (`ip`/`iw`), TX frame guardrails, and rootless Alpine Linux PTY bridge.
- **`web/`** — Zero-build Workbench/Ribbon SPA (`Capture`, `Analytics`, `Terminal`, `Interfaces`, `Rules`, `Bedpy`, `Inject`, `Help`) communicating solely through `web/src/drivers/`.
- **`bedpy/`** — Multi-instance embedded Python 3 hook & REPL engine (`libbedpy.a`).
- **`drivers/`** — Standalone C (`nethat_bridge.{h,c}`), Python (`nethat_sdk.py`), and Web (`*.js`) driver modules.
- **`scripts/`** — Ready-to-run Python scripts (`eapol_handshake_logger.py`, `wifi_beacon_eapol_correlator.py`, `alpine_beacon_eapol_watch.py`).

## Installation

Use the standalone native installer binary from **[Project-Nethat/Nethat-Installer](https://github.com/Project-Nethat/Nethat-Installer)**.
