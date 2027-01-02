# Bedrock Overview & Zero-Decoder Design

**Bedrock** (`github.com/readwire/Bedrock`) is Readwire's pure C11 **capture, BPF filtering, PCAP recording, and raw packet transmission** library built on `libpcap`.

## Strict Separation of Concerns

Bedrock **never** decodes packet payloads and **never** `#include`s Trail (`bedcode.h` / `bedins.h`). It only moves raw `const uint8_t *data` buffers cleanly between network interfaces / `.pcap` files and your application.

## Key Features

- **Live & Offline Capture:** Same callback/polling API works identically on live NICs (`eth0`, `mon0`) and offline `.pcap` files.
- **Atomic BPF Filtering (`bedrock_set_filter`):** Compiles against the session's real link-layer DLT (`EN10MB` vs `IEEE802_11_RADIO`) and rolls back safely if syntax is invalid.
- **PCAP Recording (`bedrock_writer_*`):** Streams every captured packet straight to disk so zero packets are lost even during bursts.
- **Raw Frame Injection (`bedrock_send_packet`):** Transmits raw synthesized bytes out of any open live `bedrock_session_t`.
