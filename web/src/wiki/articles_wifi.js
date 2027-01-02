/**
 * articles_wifi.js — Complete IEEE 802.11 Wireless & Security Wiki articles.
 */
export const WIKI_WIFI_ARTICLES = [
  {
    id: 'wifi-monitor-radiotap',
    category: 'IEEE 802.11 & Wireless',
    level: 'Beginner',
    title: 'Monitor Mode, Radiotap Headers & 802.11 FCS',
    summary: 'Why mon0 uses DLT_IEEE802_11_RADIO, how Radiotap works, and how trailing 4-byte FCS is handled.',
    sections: [
      {
        heading: 'Managed Mode vs Monitor Mode',
        body: 'In normal managed mode (`wlp1s0`), the Wi-Fi card only passes Ethernet-translated (`DLT_EN10MB`) frames for your own connection. In **Monitor Mode** (`mon0`, `DLT_IEEE802_11_RADIO`), the radio passes raw 802.11 Management, Control, and Data frames over the air, prepended with a **Radiotap** metadata header (TSFT, Rate, Channel MHz, Signal dBm, and Flags).',
      },
      {
        heading: 'The Trailing 4-Byte FCS (CRC-32)',
        body: 'Monitor captures with `RADIOTAP_F_FCS` (`0x10` in Radiotap Flags) include the 4-byte hardware CRC-32 at the end of every frame. Trail automatically strips those 4 trailing bytes before running `.trs` Information Element loops so the final IE never overflows into the FCS.',
      },
      {
        heading: 'Channel Contention & Radio Sharing',
        body: 'If `wlp1s0` and `mon0` share the same `wiphy0` radio, leaving `wlp1s0` UP allows NetworkManager/`wpa_supplicant` to hop channels during background scans. For reliable `mon0` injection, bring `wlp1s0` down in the **Interfaces** tab and lock `mon0` to your target channel.',
      },
    ],
  },
  {
    id: 'wifi-beacons-probes',
    category: 'IEEE 802.11 & Wireless',
    level: 'Intermediate',
    title: 'Beacons, Probe Requests & Probe Responses',
    summary: 'Anatomy of Wi-Fi discovery frames and common pitfalls that stop phones/APs from seeing them.',
    sections: [
      {
        heading: 'Beacon Checklist for Android / Linux Discovery',
        body: 'If your injected Beacon (`5010`) does not appear in a phone\'s Wi-Fi scan list, check these four rules:\n1. **No Truncated Country IE (Tag 7):** IEEE 802.11 requires Country IEs to be >= 6 bytes (3-char country + triplet). Leave Country blank if not providing a full triplet.\n2. **Unique BSSID (`addr2` & `addr3`):** Never reuse a nearby real AP\'s BSSID—`wpa_supplicant` keys scan entries by BSSID.\n3. **Interval (`100 ms`):** Match `beacon_interval = 100 TU` with `interval_ms = 100` so active/passive dwell windows catch it.\n4. **RSN / Privacy Consistency:** If `Privacy (0x0010)` is checked, include a valid WPA2-PSK RSN IE; for an Open network, clear RSN and uncheck Privacy.',
      },
      {
        heading: 'Probe Request Rules (5020)',
        body: 'Per IEEE 802.11, **Tag 0 (SSID)** is mandatory even for wildcard scans (`00 00`). Trail automatically emits `00 00` when `ssid` is blank. For broadcast scans, set both `addr1` (DA) and `addr3` (BSSID) to `ff:ff:ff:ff:ff:ff`.',
      },
    ],
  },
  {
    id: 'wifi-control-auth-wpa2',
    category: 'IEEE 802.11 & Wireless',
    level: 'Expert',
    title: 'Control Frames, Deauth & WPA2 4-Way Handshake (EAPOL)',
    summary: 'RTS/CTS rules, Authentication/Deauthentication, and capturing/verifying WPA2 EAPOL-Key MICs.',
    sections: [
      {
        heading: 'Control Frames (RTS / CTS / ACK / BlockAck)',
        body: 'An **RTS (`5040`)** must always have a unicast **Receiver (`RA` / `addr1`)** equal to the target AP\'s BSSID—broadcast RTS frames (`ff:ff:ff:ff:ff:ff`) are ignored per IEEE 802.11 to prevent simultaneous CTS collisions. **CTS (`5041`)** and **ACK (`5042`)** are 10-byte MAC frames (`fc + duration + ra`).',
      },
      {
        heading: 'WPA2 4-Way Handshake & EAPOL-Key (`4000`)',
        body: 'When a client authenticates and associates to a WPA2-PSK AP, `radiotap.trs` detects LLC/SNAP `aa aa 03 00 00 00 88 8e` and chains to `eapol.trs` (`id 4000`). Capturing Msg 1 (`ANonce`) and Msg 2 (`SNonce`, `MIC`, and raw EAPOL frame) alongside the AP Beacon (`SSID`, `AA`) provides everything needed for offline PBKDF2-HMAC-SHA1 PMK + PTK + MIC verification.',
      },
    ],
  },
];
