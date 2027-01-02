# IEEE 802 Standards Overview

The **IEEE 802** family of standards defines how devices share physical media (copper cables, fiber optics, and radio waves) and exchange Layer-2 (Data Link) frames. In Readwire, understanding the IEEE 802 split explains why different interfaces expose different link-layer headers (`DLT_EN10MB` vs `DLT_IEEE802_11_RADIO`) and why BPF filters behave differently across them.

## Major IEEE 802 Working Groups

| Standard | Technology | Typical Linux Interface | Link-Layer Type (DLT) |
| :--- | :--- | :--- | :--- |
| **IEEE 802.3** | Wired Ethernet & VLAN (`802.1Q`) | `eth0`, `enp*`, `veth*` | `EN10MB` |
| **IEEE 802.11** | Wireless LAN (Wi-Fi) | `mon0` (monitor) / `wlp*` (managed) | `IEEE802_11_RADIO` / `EN10MB` |
| **IEEE 802.15.1** | Bluetooth Classic & BLE | `hci0` (BlueZ HCI) | `BLUETOOTH_HCI_H4_WITH_PHDR` |
| **IEEE 802.15.4** | Low-Rate WPAN (Zigbee, Thread, 6LoWPAN) | `wpan0` | `IEEE802_15_4_WITHFCS` |
| **IEEE 802.1X** | Port-Based Network Access Control (EAPOL) | Wired & Wi-Fi | Carried over `0x888e` |

## The Two Sublayers of Layer 2

IEEE 802 splits the Data Link Layer into two halves:

1. **MAC (Media Access Control):** Handles hardware addressing (48-bit MAC addresses), framing, collision avoidance (`RTS`/`CTS` in Wi-Fi, CSMA/CA), and hardware error detection (`FCS` / CRC-32).
2. **LLC (Logical Link Control — IEEE 802.2):** Sits immediately above the MAC header in Wi-Fi Data frames (`aa aa 03 00 00 00` SNAP header) to tell the receiver which Layer-3 EtherType (`0x0800` IPv4, `0x86dd` IPv6, `0x888e` EAPOL) is inside.

## Why Interface Mode Matters in Readwire

- On a **wired NIC** (`eth0`), the kernel delivers 14-byte Ethernet II frames (`EN10MB`).
- On a **managed Wi-Fi NIC** (`wlp1s0`), the kernel strips the 802.11 MAC header and presents fake Ethernet II (`EN10MB`) frames to user space—you cannot see Beacons, Probe Requests, or EAPOL handshakes from other devices.
- On a **monitor-mode Wi-Fi NIC** (`mon0`), the radio delivers raw **Radiotap + 802.11** (`IEEE802_11_RADIO`) frames directly from the airwaves.
