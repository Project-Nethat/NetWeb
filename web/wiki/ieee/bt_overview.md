# Bluetooth & WPAN Overview (IEEE 802.15)

While IEEE 802.11 (Wi-Fi) targets high-throughput LANs, the **IEEE 802.15** family covers short-range, low-power **Wireless Personal Area Networks (WPANs)** in the 2.4 GHz ISM band:

| Standard | Common Name | Channels / Modulation | Typical Use |
| :--- | :--- | :--- | :--- |
| **IEEE 802.15.1** | Bluetooth Classic (BR/EDR) & BLE | 79 ch (Classic) / 40 ch (BLE, 2 MHz) | Audio headsets, keyboards, beacons, IoT sensors |
| **IEEE 802.15.4** | LR-WPAN (Zigbee, Thread, 6LoWPAN) | 16 ch (2.4 GHz, 250 kbps) | Smart home meshes, industrial sensors, Matter |

## How Linux Captures Bluetooth (`hci0`) vs. Over-the-Air BLE

1. **Host Controller Interface (`hci0` / `bluetooth0`):** Captures every command, event, ACL data, and SCO packet exchanged between the Linux kernel (BlueZ) and your local Bluetooth adapter (`DLT_BLUETOOTH_HCI_H4_WITH_PHDR`).
2. **Over-the-Air Sniffing:** Requires dedicated 2.4 GHz SDR / BLE sniffer hardware (e.g., nRF52840 / Ubertooth) because standard laptop Wi-Fi/Bluetooth combo chips do not expose raw 802.15.1 RF frames via `mon0`.
