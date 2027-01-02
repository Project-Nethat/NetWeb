# HTTP, TLS & SSH (Trail IDs 7010, 7020, 7030)

## HTTP (`id 7010`)

Matched by ASCII magic (`GET `, `POST `, `HTTP/`). Carries plaintext request lines (`GET /api/packets HTTP/1.1`), headers, and JSON/HTML bodies.

## TLS (`id 7030`)

Matched by byte magic `0x1603` (TLS Handshake) or `0x1703` (TLS Application Data):

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `content_type` | 1 B (`u8`) | `20` ChangeCipherSpec, `21` Alert, `22` Handshake, `23` Application Data (encrypted). |
| `version` | 2 B (`u16`) | Legacy record version (`0x0301` TLS 1.0, `0x0303` TLS 1.2/1.3). |
| `record_len` | 2 B (`u16`) | Length of the TLS fragment. |

## SSH (`id 7020`)

Matched by `ascii[0, 4] == "SSH-"`. The initial banner (`SSH-2.0-OpenSSH_9.x`) is plaintext; after key exchange, all SSH packets are encrypted.
