# TCP — Transmission Control Protocol (Trail ID 3000)

**TCP (`ip_proto == 6`, id `3000`)** provides a reliable, ordered, congestion-controlled byte stream between two endpoints.

## Complete 20+ Byte Header Breakdown

| Field | Size | Meaning |
| :--- | :--- | :--- |
| `src_port` | 2 B (`u16`) | Sender's ephemeral or service port (`0–65535`). |
| `dst_port` | 2 B (`u16`) | Receiver's port (e.g. `80` HTTP, `443` HTTPS, `22` SSH). |
| `seq` | 4 B (`u32`) | **Sequence Number:** Byte offset of the first payload byte in this segment (or Initial Sequence Number on `SYN`). |
| `ack` | 4 B (`u32`) | **Acknowledgment Number:** Next sequence byte expected from the peer (valid when `ACK` flag is set). |
| `data_off_flags` | 2 B (`u16`) | Top 4 bits = **Data Offset** (header length in 32-bit words; `5` = 20 bytes); lower 9 bits = **TCP Flags**. |
| `window` | 2 B (`u16`) | Receive window size (flow-control buffer space). |
| `checksum` | 2 B (`u16`) | Pseudo-header + TCP header + payload checksum. |
| `urgent` | 2 B (`u16`) | Urgent pointer (only when `URG` flag is set). |
| `options` | `(data_off-5)*4` B | MSS, Window Scale, SACK Permitted, Timestamps. |

## TCP Control Flags

| Mask | Flag | Purpose |
| :--- | :--- | :--- |
| `0x001` | `FIN` | Graceful connection close (no more data from sender). |
| `0x002` | `SYN` | Synchronize sequence numbers (3-way handshake Step 1 & 2). |
| `0x004` | `RST` | Immediate connection abort / port closed. |
| `0x008` | `PSH` | Push buffered data to application immediately. |
| `0x010` | `ACK` | `ack` field is valid. |
| `0x020` | `URG` | `urgent` pointer is valid. |
| `0x040` | `ECE` | ECN-Echo (congestion signaled). |
| `0x080` | `CWR` | Congestion Window Reduced. |
| `0x100` | `NS` | ECN-nonce concealment protection. |
