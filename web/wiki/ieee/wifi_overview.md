# IEEE 802.11 (Wi-Fi) Architecture & Monitor Mode

Unlike wired Ethernet where two devices share a dedicated cable, **IEEE 802.11 (Wi-Fi)** broadcasts radio frames into shared airwaves. Because anyone within range can hear—and collide with—anyone else, Wi-Fi requires extra management and control machinery before a single byte of IP data can move.

## Basic Service Set (BSS) & Addressing

- **Access Point (AP):** The central coordinator (router or phone hotspot) that advertises the network and bridges traffic.
- **Station (STA / Client):** A phone, laptop, or IoT sensor connecting to an AP.
- **BSSID:** The 6-byte MAC address of the AP's radio interface.
- **SSID:** The human-readable network name (up to 32 bytes), e.g., `Readwire_Lab`.

## The Three 802.11 Frame Categories

Every 802.11 frame starts with a 2-byte **Frame Control (`fc`)** field. Bits `2–3` select the frame type, and bits `4–7` select the subtype:

| Type (`fc_type`) | Meaning | Examples (`wifi_fc = fc & 0x00fc`) |
| :--- | :--- | :--- |
| `0` (**Management**) | Discovery, authentication, and joining a network | Beacon (`0x80`), Probe Req (`0x40`), Probe Resp (`0x50`), Auth (`0xb0`), Deauth (`0xc0`), Assoc Req (`0x00`), Assoc Resp (`0x10`), Action (`0xd0`) |
| `1` (**Control**) | Airtime reservation and link-layer receipts | RTS (`0xb4`), CTS (`0xc4`), ACK (`0xd4`), BlockAck (`0x94`) |
| `2` (**Data**) | Carrying user traffic or power-save polls | Data (`0x08`), Null Data (`0x48`), QoS Data (`0x88`) |

## Managed Mode vs. Monitor Mode (`mon0`)

1. **Managed Mode (`wlp1s0`):** Associated with one AP. Hardware filters out all frames not addressed to your MAC, and Linux translates remaining Data frames into Ethernet II (`EN10MB`).
2. **Monitor Mode (`mon0`):** Tuned to a specific RF channel (e.g., Channel 1 = `2412 MHz`). Every frame heard on that channel is passed up to Readwire wrapped in a **Radiotap** header (`IEEE802_11_RADIO`).

> **Tip:** If `wlp1s0` and `mon0` share the same physical radio (`wiphy0`), leaving `wlp1s0` UP lets NetworkManager run background scans that hop `wiphy0` across channels. Bring `wlp1s0` **Down** in the **Interfaces** tab for stable `mon0` capture and injection.
