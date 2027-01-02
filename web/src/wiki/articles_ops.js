/**
 * articles_ops.js — Filtering, Injection Safety, Bedpy, Alpine & Driver Notes.
 */
export const WIKI_OPS_ARTICLES = [
  {
    id: 'bpf-filtering',
    category: 'Expert Operations & SDK',
    level: 'Intermediate',
    title: 'BPF Filtering & Link-Layer Types (DLT_EN10MB vs IEEE802_11_RADIO)',
    summary: 'Why wlan filters require monitor mode, and how interactive Filter Presets work.',
    sections: [
      {
        heading: 'Why `type/subtype not supported on DLT_EN10MB` Happens',
        body: 'BPF primitives like `wlan type mgt subtype beacon` or `wlan addr2 ...` only exist on 802.11/Radiotap link types (`DLT_IEEE802_11_RADIO` on `mon0`). If you apply a `wlan ...` filter while actively capturing on an Ethernet or non-monitor interface (`DLT_EN10MB`), `libpcap` rejects it because Ethernet frames have no 802.11 Frame Control header.',
      },
      {
        heading: 'Interactive Filter Presets',
        body: 'Click **Filter Presets…** in Capture to browse hierarchical presets across Wi-Fi, Ethernet/L2, IPv4/IPv6, TCP/UDP/ICMP, L7 Apps, and Security. Presets with MAC/BSSID parameters include the **MAC Helper Dropdown** (`▾`) so you can pick a captured AP or Client directly.',
      },
    ],
  },
  {
    id: 'injection-safety-drivers',
    category: 'Expert Operations & SDK',
    level: 'Expert',
    title: 'Injection Guardrails, Drivers & Kernel Stability',
    summary: 'Preventing invalid frames, matching interfaces to protocols, and rtw89/mac80211 notes.',
    sections: [
      {
        heading: 'Pre-Send Guardrails',
        body: 'Before transmitting, Readwire validates:\n- **Interface Link Type:** Never inject 802.11+Radiotap (`50xx`) frames onto Ethernet/USB interfaces like `enp3s0f4u3` (which returns `EINVAL`).\n- **Radiotap Length:** `Edit & Send` automatically recalculates `rt_len = 8` and `rt_present = 0x00000000` when converting an RX capture frame (`rt_len = 38`) into a clean TX frame.\n- **Replies Panel:** Request/Response frames (`WiFiProbeReq`, `WiFiRTS`, `ARP Request`, `ICMP Echo`, `TCP/UDP`) automatically show live matching replies below the builder.',
      },
      {
        heading: 'Driver & Kernel Notes (`rtw89_8852bte`)',
        body: 'Always stop active injection jobs cleanly before tearing down or deleting a monitor interface (`mon0`). Deleting a virtual interface while a high-rate TX socket is still calling `sendto()` can trigger a null-pointer dereference inside `mac80211` / `rtw89_ops_tx`.',
      },
    ],
  },
  {
    id: 'bedpy-alpine-sdk',
    category: 'Expert Operations & SDK',
    level: 'Expert',
    title: 'Bedpy Python Hooks, Alpine Sandbox & C/Python Drivers',
    summary: 'Automate live packet analysis in Python, run tools in Alpine, or embed Bedrock + Trail in C.',
    sections: [
      {
        heading: 'Bedpy Real-Time Packet Hooks',
        body: 'In the **Bedpy** tab (`Alt+7`), define `on_packet(pkt)` to inspect every decoded `.trs` packet tree in real time, log anomalies, or trigger alerts without restarting the server.',
      },
      {
        heading: 'Alpine Linux Sandbox & REST/SSE API',
        body: 'Use the **Terminal** tab (`Alt+4`) to bootstrap an isolated Alpine rootfs (`~/.readwire` / `.readwire/alpine`), upload C/Python scripts directly into `/workspace`, and compile against the Readwire HTTP/SSE API (`/api/packets`, `/api/capture/conversation`, `/api/inject/jobs`).',
      },
    ],
  },
];
