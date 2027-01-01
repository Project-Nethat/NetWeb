# NetHat Documentation

Welcome to the complete NetHat documentation. Every guide is written so a **complete beginner** can follow along from first principles — starting with *"What is a packet?"* and building all the way up to writing custom `.bedins` protocol dissectors, embedding C libraries, querying the HTTP/SSE API, and scripting live traffic in Python 3.

## Documentation Map

| Guide | What You Will Learn |
|---|---|
| [01 — Getting Started](01-getting-started.md) | What NetHat is, beginner networking glossary, prerequisites, building, running your first capture (with and without `sudo`). |
| [02 — Architecture & Dataflow](02-architecture-and-dataflow.md) | How `bedrock`, `bedcode`, `bedins`, `bedpy`, `server`, and `web` fit together, threading, mutex lock ordering, ring buffer, and SSE streaming. |
| [03 — Bedrock Capture Engine](03-bedrock-capture-engine.md) | Exact internals of the C `libpcap` wrapper, every public struct and function, BPF filtering, offline `.pcap` replay/writing, and runnable C examples. |
| [04 — Bedcode C Decoder](04-bedcode-c-decoder.md) | Zero-`libpcap` L2–L7, Wi-Fi Radiotap/802.11, and EAPOL decoder internals, byte-span tracking (`offset`/`length`), API reference, and C examples. |
| [05 — `.bedins` Language Guide](05-bedins-language-guide.md) | Full grammar for writing declarative packet dissectors: `when`, `bytes[]`/`ascii[]`, field types, `bits()`, `expr()`, `enum`/`flags`, `if`/`while`/`group`/`next`, and `download`/`fetch`/`save`/`sync`. |
| [06 — `.bedins` Standard Library](06-bedins-standard-library.md) | Nested folder layout of `bedins_lib/`, complete `bedcode-id` table (22 files, 39 rules), Wi-Fi management frames, EAPOL chaining, and how to test new rules. |
| [07 — `bedpy` Python 3 Scripting](07-bedpy-python-scripting.md) | Embedded CPython 3.14 internals, GIL handling, complete `nethat` module API, `pkt["fields"]` vs `pkt["tree"]`, networking helpers, and real scripts (incl. WPA2 EAPOL 4-way handshake logger). |
| [08 — HTTP Server & REST/SSE API](08-http-server-and-api.md) | POSIX socket + `pthread` server internals, every REST and Server-Sent Events endpoint, JSON schemas, and `curl` / Python examples. |
| [09 — Web UI & Workflows](09-web-ui-and-workflows.md) | Walkthrough of all 5 SPA pages (`#/capture`, `#/analytics`, `#/terminal`, `#/interfaces`, `#/rules`), Wireshark-style byte highlighting, virtual/Wi-Fi monitor interfaces, and anti-lag rendering. |
| [10 — CLI & Troubleshooting](10-cli-and-troubleshooting.md) | Every flag and command for `bin/nethat`, `bin/bedcode`, and `examples/*`, Linux permissions (`CAP_NET_RAW`), `iw` for Wi-Fi monitor mode, and common pitfalls. |

## Suggested Learning Path

### If you are new to packet analysis
1. Read [01 — Getting Started](01-getting-started.md) and start the web dashboard.
2. Explore [09 — Web UI & Workflows](09-web-ui-and-workflows.md) to capture/replay traffic and click through the protocol tree.
3. Learn how rules work in [06 — `.bedins` Standard Library](06-bedins-standard-library.md) and try a script in [07 — `bedpy` Python 3 Scripting](07-bedpy-python-scripting.md).

### If you want to extend NetHat with new protocols
1. Read [05 — `.bedins` Language Guide](05-bedins-language-guide.md).
2. Check existing `bedcode-id` ranges in [06 — `.bedins` Standard Library](06-bedins-standard-library.md).
3. Validate with `./bin/bedcode index bedins_lib` and `./bin/bedcode parse`.

### If you want to understand or embed the C engines
1. Read [02 — Architecture & Dataflow](02-architecture-and-dataflow.md).
2. Dive into [03 — Bedrock](03-bedrock-capture-engine.md), [04 — Bedcode](04-bedcode-c-decoder.md), and [08 — HTTP Server & API](08-http-server-and-api.md).
