# Custom Over-the-Air Protocols with Trail

Two nodes that share the same `.trs` file can invent and exchange completely private binary protocols over **Ethernet** (`ethertype 0x88b5`) or **Wi-Fi Monitor Mode** (`mon0`) that standard dissectors (Wireshark, OS stacks) cannot parse.

## How Much Freedom Do You Have on `mon0`?

On monitor-mode Wi-Fi, the radio chip only needs a thin ~24-byte 802.11 MAC envelope (`fc = 0x0008` Data or `0x00d0` Action, `duration`, `addr1`, `addr2`, `addr3`, `seq_ctrl`) plus an 8-byte local Radiotap header so `mac80211` transmits the frame and appends the 4-byte hardware FCS. Everything inside the remaining **~2,200 bytes** is 100% yours:
- No IP, TCP, UDP, ARP, or DHCP required.
- No AP association or WPA2 handshake required.
- Custom 6-byte node IDs in `addr1` / `addr2` / `addr3`.

## Example (`examples/custom_ota.trs`)

```trs
protocol CustomMeshBeacon {
    id 9001
    when bytes[0, 4] == "4e 48 4d 31"
    layer "CUSTOM_MESH"
    category "Custom/Mesh"
    endian big
    short "Custom peer-to-peer mesh heartbeat"

    builder {
        field magic   ascii[4] label "Protocol Magic"  default "NHM1"
        field node_id u16      label "Sender Node ID"  default "101"
        field msg_seq u32      label "Sequence Number" default "1"
        field flags   u8       label "Mesh Flags"      default "0x01" format hex
        field payload ascii    label "Message Text"    default "hello-mesh"
    }

    field magic   ascii[4] label "Protocol Magic"
    field node_id u16      label "Sender Node ID"
    field msg_seq u32      label "Sequence Number"
    field flags   u8       label "Mesh Flags" format hex
    field payload rest     label "Message Text" format ascii

    summary "Mesh #{node_id} seq={msg_seq}: {payload}"
}
```
