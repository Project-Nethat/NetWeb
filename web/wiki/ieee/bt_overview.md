# Bluetooth & WPAN Overview (IEEE 802.15)

When people think of wireless networking, they usually picture **Wi-Fi (IEEE 802.11)**—high-speed, power-hungry radios designed to stream 4K video across a house. But look around your desk right now: your wireless mouse, mechanical keyboard, earbuds, smartwatch, smart lightbulbs, and door sensors all talk wirelessly without ever touching Wi-Fi.

They belong to the **IEEE 802.15** family of **Wireless Personal Area Networks (WPANs)**—short-range, ultra-low-power radios sharing the license-free **2.4 GHz ISM band** (`2.400–2.4835 GHz`). Because these protocols optimize for *milliwatts of battery life* and *tiny microcontrollers* rather than gigabit throughput, their framing, channels, and capture workflows look completely different from Ethernet and Wi-Fi.

---

## Everyday Intuition: Megaphones vs. Walkie-Talkies vs. Sticky Notes

Think of the 2.4 GHz radio spectrum as a busy public park:
* **Wi-Fi (802.11)** is a megaphone: wide 20/40/80 MHz channels, huge packets (up to 2,304 bytes), high transmit power, and a battery that drains in hours if left transmitting.
* **Bluetooth Classic (BR/EDR, 802.15.1)** is a private walkie-talkie pair: two devices lock onto a synchronized **frequency-hopping** schedule, jumping across 79 narrow 1 MHz channels **1,600 times per second** so they can stream continuous audio (A2DP) or voice (HFP) without interference.
* **Bluetooth Low Energy (BLE, 802.15.1)** is a smartwatch glancing at a bulletin board: it sleeps 99.9% of the time, wakes up for a fraction of a millisecond on one of **3 Advertising Channels (`37, 38, 39`)** to shout *"I'm a heart-rate sensor!"*, and only hops into a connection when a phone asks for data.
* **IEEE 802.15.4 (Zigbee, Thread, Matter)** is a neighborhood relay chain: tiny 127-byte sticky notes passed from battery-powered door sensors to mains-powered smart plugs, forming a self-healing low-power mesh.

---

## The IEEE 802.15 Family at a Glance

| Standard | Common Names | Channels & Modulation | Data Rate | Typical Use Cases |
| :--- | :--- | :--- | :--- | :--- |
| **IEEE 802.15.1** | **Bluetooth Classic (BR/EDR)** | **79 channels** (1 MHz spacing, `2402–2480 MHz`), GFSK / π/4-DQPSK / 8DPSK, Adaptive Frequency Hopping (AFH) | 1–3 Mbps | Wireless headphones (A2DP), hands-free calling (HFP/SCO), legacy serial (SPP), game controllers |
| **IEEE 802.15.1** | **Bluetooth Low Energy (BLE 4.x / 5.x)** | **40 channels** (2 MHz spacing, `2402–2480 MHz`): 3 Advertising (`37, 38, 39`) + 37 Data (`0–36`), GFSK | 125 kbps (Coded), 1 Mbps, 2 Mbps | Fitness trackers, AirTags/beacons, HID keyboards/mice, medical sensors, BLE GATT peripherals |
| **IEEE 802.15.4** | **Zigbee, Thread, 6LoWPAN, Matter** | **16 channels** in 2.4 GHz (`11–26`, 5 MHz spacing, O-QPSK DSSS); also sub-GHz (`868/915 MHz`) | 250 kbps (2.4 GHz) | Smart home meshes (Philips Hue, Aqara), Thread border routers, industrial telemetry |

---

## Why 2.4 GHz Coexistence Matters

All three technologies—Wi-Fi (channels 1–13), Bluetooth, and 802.15.4—share the exact same **83.5 MHz slice of 2.4 GHz spectrum** (`2400–2483.5 MHz`). Look closely at how BLE and 802.15.4 cleverly dodge Wi-Fi's three non-overlapping 20 MHz channels (`1`, `6`, `11`):

```text
Frequency (MHz):  2402      2412       2426      2437       2462      2480
Wi-Fi (20 MHz):   |---- Ch 1 ----|     |---- Ch 6 ----|     |---- Ch 11 ----|
BLE Adv Chs:      ^ Ch 37              ^ Ch 38                        ^ Ch 39
802.15.4 Chs:     11 12 13 14   15 16 17 18 19   20 21 22 23 24   25 26
                                ^ Zigbee Ch 15   ^ Ch 20          ^ Ch 25/26
```

* **BLE Advertising Channels (`37` = 2402 MHz, `38` = 2426 MHz, `39` = 2480 MHz)** sit *precisely in the quiet gaps* between Wi-Fi channels 1, 6, and 11!
* **802.15.4 Channels `15`, `20`, `25`, and `26`** also sit in those exact inter-channel gaps—which is why smart home hubs default Zigbee/Thread to channel `15`, `20`, or `25` when Wi-Fi is busy.

---

## How Linux & Readwire Capture Bluetooth: Host (`hci0`) vs. Over-the-Air

A common point of confusion when opening Readwire for Bluetooth analysis is: *"Why can't I just put my laptop's Bluetooth adapter into monitor mode like `mon0` on Wi-Fi?"*

The answer lies in how Bluetooth chips are built. Unlike Wi-Fi cards—which expose raw 802.11 frames to the OS driver—Bluetooth controllers run the entire **Link Layer, Baseband, and Frequency Hopping state machine inside closed firmware** on the radio chip itself. Your Linux kernel (`BlueZ`) never sees raw 2.4 GHz RF frames from a standard laptop Bluetooth chip; it only speaks a command/event/data protocol called **HCI (Host Controller Interface)**.

That gives you **two fundamentally different capture vantage points**, each suited to different tasks:

### 1. Host-Side Capture (`hci0` / `bluetooth0` — HCI H4)

* **What it captures:** Every **HCI Command**, **HCI Event**, **ACL Data** (L2CAP, ATT, GATT, SMP, RFCOMM), and **SCO/eSCO Audio** packet exchanged between your Linux machine (`BlueZ`) and its local Bluetooth radio.
* **DLT / Link-Layer Type:** `DLT_BLUETOOTH_HCI_H4_WITH_PHDR` (`201`) or `DLT_BLUETOOTH_HCI_H4` (`187`).
* **Advantages:**
  * Works out of the box on any Linux laptop with zero extra hardware!
  * Captures **decrypted** ATT/GATT payloads and SMP pairing exchanges *before* encryption or *after* decryption on the local host.
  * Shows exact BlueZ state transitions (scanning, connecting, MTU negotiation, GATT characteristic reads/writes).
* **Limitations:**
  * Only sees traffic involving *your own computer*. You cannot sniff two third-party devices (like a phone talking to a smart lock) via `hci0`.
  * Does not show Link-Layer retransmissions, CRC failures, or hopping channel numbers.

### 2. Over-the-Air (OTA) Hardware Sniffing

* **What it captures:** Raw **IEEE 802.15.1 BLE** or **IEEE 802.15.4** RF frames directly from the air—including `Preamble`, `Access Address`, `PDU Header`, `AdvA`, `CRC`, and RSSI/channel metadata.
* **Hardware Required:**
  * **BLE:** Nordic **nRF52840 Dongle** (running nRF Sniffer firmware, ~$10), **Ubertooth One**, or **TI CC2652** / **BtleJack**.
  * **802.15.4 (Zigbee/Thread):** **nRF52840 Dongle** (with 802.15.4 sniffer firmware), **TI CC2531**, or **ZBOSS / Wireshark extcap** adapters.
* **Advantages:**
  * Sees third-party devices communicating with each other (`ADV_IND`, `SCAN_REQ`, `CONNECT_IND`, and connection hopping).
  * Shows exact RF channel (`0–39` for BLE, `11–26` for 802.15.4), RSSI, and malformed/corrupted packets.
* **Limitations:**
  * Because BLE connections hop across 37 channels every few milliseconds, a single-channel sniffer must catch the initial **`CONNECT_IND`** packet to learn the `HopInterval`, `HopIncrement`, and `ChannelMap`—otherwise it cannot follow the connection!
  * Encrypted connections (BLE SMP LTK or Zigbee NWK key) appear as ciphertext unless you supply the captured key.

---

## Address Types in Bluetooth: Public vs. Random

Unlike Ethernet MACs (where every NIC usually keeps one burned-in 48-bit MAC), Bluetooth—especially **BLE**—heavily uses **48-bit Random Addresses** (`TxAdd = 1`) to prevent passive tracking in public places:

| Address Type | `TxAdd` / `RxAdd` Bit | Top 2 Bits (`byte[5]` MSB) | Behavior |
| :--- | :--- | :--- | :--- |
| **Public Device Address** | `0` | Any (IEEE OUI) | Permanent, globally unique IEEE-registered MAC burned into the chip. |
| **Random Static Address** | `1` | `11` (`0xC0–0xFF`) | Fixed per boot (or permanent); does not change during a power cycle. |
| **Non-Resolvable Private (NRPA)** | `1` | `00` (`0x00–0x3F`) | Purely random, rotated periodically; used by one-way beacons. |
| **Resolvable Private (RPA)** | `1` | `01` (`0x40–0x7F`) | Rotates every ~15 minutes (used by iPhones, Androids, AirPods); only paired devices holding the **IRK (Identity Resolving Key)** can link it back to the real identity! |

> **Tip:** In BLE over-the-air captures, the 6-byte `AdvA` (Advertiser Address) is transmitted **Little-Endian** (reversed byte order compared to how it is displayed on screen). Readwire's BLE dissector automatically reverses it into standard `AA:BB:CC:DD:EE:FF` notation, but if you inspect raw hex bytes, remember to read the 6 bytes backwards!

---

## Readwire UI Workflows

1. **Capturing Local Bluetooth Activity (`hci0`):**
   * On Linux, ensure the `btmon` / kernel `bluetooth` monitor socket is accessible (or capture on `bluetooth0` / `hci0` in Readwire's interface list).
   * Toggle Bluetooth scanning or connect a pair of BLE headphones.
   * Watch `HCI_COMMAND` (`0x01`), `HCI_EVENT` (`0x04`), and `HCI_ACL_DATA` (`0x02`) stream into the Packet List.
2. **Capturing Over-the-Air BLE or 802.15.4:**
   * Connect an **nRF52840** sniffer via USB (extcap/named pipe) and open the resulting PCAP/stream in Readwire.
   * Filter for advertising beacons (`ble.pdu_type == 0`) or specific 802.15.4 PAN IDs (`wpan.dst_pan == 0x1234`).
3. **Correlating HCI Events with GATT Traffic:**
   * Look for `HCI_EVENT` `0x3E` (**LE Meta Event**) with subevent `0x02` (**LE Advertising Report**) to see nearby BLE devices, then follow `HCI_ACL_DATA` frames on the assigned 12-bit `Connection Handle` to read ATT/GATT characteristic values.

---

## Troubleshooting Bluetooth & WPAN Captures

| Symptom | Root Cause | Diagnostic & Fix |
| :--- | :--- | :--- |
| **`hci0` / `bluetooth0` not listed or Permission Denied** | Linux requires `CAP_NET_RAW` / `CAP_NET_ADMIN` (or `bluetooth` group / root) to open raw HCI monitor sockets. | Run `sudo setcap cap_net_raw,cap_net_admin=eip <capture-binary>` or check `rfkill list` / `hciconfig` to confirm the adapter is up. |
| **BLE sniffer sees `ADV_IND` beacons, but misses the connection** | The sniffer was listening on Channel 37 while the phone sent `CONNECT_IND` on Channel 38 or 39. | Retry the connection—advertising hops across 37/38/39 rapidly, so a 1-channel sniffer catches `CONNECT_IND` ~1 in 3 attempts. |
| **Phone MAC address keeps changing every 15 minutes** | **BLE Resolvable Private Address (RPA)** privacy rotation (`top 2 bits == 01`). | Normal privacy behavior on iOS/Android. Pair with the device or capture the SMP **Identity Information** (IRK) exchange to resolve it. |
| **Heavy packet loss on BLE or Zigbee** | **2.4 GHz Wi-Fi interference** (especially wide 40 MHz Wi-Fi channels overlapping BLE/802.15.4). | Move Wi-Fi AP to 20 MHz channel width (`1`, `6`, or `11`) and set Zigbee/Thread to Channel `15`, `20`, or `25`. |


---

## Bluetooth Classic (BR/EDR) vs. BLE: Architectural Differences

Although both **Bluetooth Classic** and **Bluetooth Low Energy** share the IEEE 802.15.1 umbrella and operate in the 2.4 GHz band, they are **incompatible at the radio/Link Layer**. A dual-mode chip (like the one in your laptop or smartphone) actually contains both protocol stacks, while a single-mode BLE sensor (like an AirTag or heart-rate strap) only implements BLE.

| Feature | Bluetooth Classic (BR/EDR) | Bluetooth Low Energy (BLE) |
| :--- | :--- | :--- |
| **Channels** | 79 channels × 1 MHz (`2402–2480 MHz`) | 40 channels × 2 MHz (`2402–2480 MHz`) |
| **Device Discovery** | Inquiry / Page scan (slow, ~1–10 seconds) | Dedicated Advertising Channels `37, 38, 39` (fast, `< 10 ms`) |
| **Connection Model** | Continuous synchronous/asynchronous piconet (`1` Central + up to `7` active Peripherals) | Connectionless broadcast **or** low-duty-cycle connection intervals (`7.5 ms – 4 s`) |
| **Upper Profiles** | RFCOMM (serial), A2DP (stereo audio), HFP (hands-free voice), HID, AVRCP | GATT / ATT (services & characteristics), BLE Mesh, LE Audio (LC3 / Auracast) |
| **Peak Power Draw** | ~30–100 mW (designed for rechargeable batteries) | ~1–15 mW peak, `< 10 µW` sleep (years on a CR2032 coin cell) |

---

## Linux Bluetooth Stack & `btmon` Integration

When you capture on `hci0` or `bluetooth0` in Readwire, you are tapping into the exact same kernel **Bluetooth Monitor Socket (`AF_BLUETOOTH`, `HCI_CHANNEL_MONITOR`)** used by `btmon`. Understanding the Linux tooling helps you set up clean, reproducible captures:

```bash
# Check Bluetooth adapter status, MAC address, and HCI version
hciconfig -a
btmgmt info

# Verify the Bluetooth radio is not soft- or hard-blocked
rfkill list bluetooth

# Capture raw HCI H4 traffic directly to a PCAP/btsnoop file with btmon
sudo btmon -w capture.btsnoop

# Scan for nearby BLE advertisers and inspect live RSSI/UUIDs
bluetoothctl --timeout 10 scan on
```

### Converting & Opening `btsnoop_hci.log` from Android

One of the most powerful real-world Bluetooth debugging tricks is pulling **`btsnoop_hci.log`** directly from an Android phone (via *Developer Options → Enable Bluetooth HCI snoop log* and `adb bugreport`), then opening that file in Readwire! Because `btsnoop` uses the exact same **HCI H4** packet types (`0x01` Command, `0x02` ACL, `0x03` SCO, `0x04` Event) as Linux `hci0`, Readwire decodes Android's L2CAP, ATT, GATT, SMP, and A2DP traffic identically to a live local capture.


---

## Practical Capture Checklist: Choosing the Right Bluetooth Setup

Before starting a capture in Readwire, match your goal to the right capture interface so you do not waste time looking at the wrong layer:

1. **Debugging a Linux app talking to a BLE sensor (e.g., Python `bleak` or BlueZ GATT):**
   * **Use:** Local **`hci0` / `bluetooth0`** capture.
   * **Why:** You get 100% of `HCI_COMMAND`, `HCI_EVENT`, and `HCI_ACL_DATA` frames—including unencrypted ATT/GATT handles, UUIDs, and exact BlueZ error codes (`0x0E`, `0x3E`, `0x05`)—with zero extra hardware.
2. **Debugging an Android app talking to a smartwatch or smart lock:**
   * **Use:** Android **Bluetooth HCI Snoop Log** (`btsnoop_hci.log`) imported into Readwire.
   * **Why:** Captures the phone's exact HCI H4 stream without needing an RF sniffer or worrying about channel hopping.
3. **Reverse-engineering a third-party BLE device (e.g., fitness band ↔ iPhone) or inspecting raw beacons:**
   * **Use:** Dedicated **nRF52840 USB Dongle** (nRF Sniffer) or **Ubertooth One**.
   * **Why:** Captures raw over-the-air `ADV_IND`, `SCAN_REQ`, `CONNECT_IND`, and connection-channel hopping directly from the 2.4 GHz spectrum.
4. **Debugging Zigbee, Thread, or Matter-over-Thread smart home meshes:**
   * **Use:** **nRF52840** (802.15.4 firmware) or **TI CC2531 / CC2652** tuned to the mesh's exact channel (`11–26`).
   * **Why:** Standard laptop Wi-Fi/Bluetooth cards cannot demodulate 802.15.4 O-QPSK signals at all.

By picking the right capture point from the start, every packet you see in Readwire maps cleanly to the exact layer where your bug or behavior lives.
