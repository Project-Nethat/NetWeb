/**
 * articles_start.js — Beginner & Architecture articles for the Readwire Wiki.
 */
export const WIKI_START_ARTICLES = [
  {
    id: 'quickstart',
    category: 'Getting Started',
    level: 'Beginner',
    title: 'Readwire Quickstart & First Capture',
    summary: 'Launch Readwire, capture your first packets, filter traffic, and inspect decoded protocol trees.',
    sections: [
      {
        heading: 'What is Readwire?',
        body: 'Readwire is a modular, zero-bloat network packet analyzer, protocol dissector, and packet synthesizer. Unlike monolithic tools, it separates packet capture (Bedrock), protocol decoding & synthesis (Trail / .trs), and the browser-based workbench (readwire-http) so each layer can be used standalone or together.',
      },
      {
        heading: 'Step-by-Step First Capture',
        body: '1. Start Readwire with capture privileges: `sudo readwire -H 0.0.0.0 -p 8080`.\n2. Open the Capture tab (`Alt+1`), pick an interface (e.g. `eth0`, `any`, or a monitor-mode Wi-Fi interface like `mon0`), and click **Start** in the Ribbon.\n3. Click any packet row to inspect its `.trs` Protocol Tree and highlighted Frame Bytes.\n4. Right-click any packet for **Follow Conversation**, **Packet Specific Actions**, **Translate Unencrypted Data**, or **Edit & Send**.',
      },
      {
        heading: 'Handling Large Captures Without Lag',
        body: 'Every packet is streamed directly to a session `.pcap` file on disk while the Capture table renders a fast 50-row window. Use **◀ Prev 50**, **Next 50 ▶**, and **Live Tail** in the table header to page through arbitrarily large captures without slowing down your browser.',
      },
    ],
  },
  {
    id: 'architecture',
    category: 'Getting Started',
    level: 'Intermediate',
    title: 'Modular Architecture: Bedrock, Trail & readwire-http',
    summary: 'How the four independent Readwire repositories communicate strictly through clean driver bridges.',
    sections: [
      {
        heading: 'The Four Repositories',
        body: '- **Bedrock (`github.com/readwire/Bedrock`):** Pure `libpcap` capture, BPF compilation, interface enumeration, PCAP recording, and raw frame injection.\n- **Trail (`github.com/readwire/Trail`):** Zero-`libpcap` C11 packet decoder, `.trs` declarative rule engine, schema exporter, and zero-hex packet synthesizer.\n- **readwire-http (`github.com/readwire/readwire-http`):** Embedded HTTP/SSE C11 server, Bedpy Python hook runtime, Alpine sandbox manager, and the Wireshark/Ribbon Web UI.\n- **readwire-installer (`github.com/readwire/readwire-installer`):** Cross-platform Go TUI installer & sync manager with selective `trs_lib` and optional Wiki installation.',
      },
      {
        heading: 'Driver-Only Coupling',
        body: 'Bedrock and Trail never `#include` each other. Applications connect them through thin driver bridges (`drivers/c/nethat_bridge.c`, `drivers/python/nethat_sdk.py`, `drivers/web/*.js`).',
      },
    ],
  },
  {
    id: 'workbench-tour',
    category: 'Getting Started',
    level: 'Beginner',
    title: 'Workbench UI Tour: Ribbon, Context Menus & MAC Helper',
    summary: 'Navigate the Microsoft-style Ribbon, Follow Conversation graph, Data Translation, and MAC Directory.',
    sections: [
      {
        heading: 'Ribbon & Action Bar',
        body: 'Clicking any top menu (`File`, `Capture`, `Edit`, `View`, `Terminal`, `Tools`, `Wiki`) reveals its dedicated Ribbon bar. Shortcut keys `Alt+1` through `Alt+9` jump directly between Capture, Activities, Analytics, Terminal, Interfaces, Rules, Bedpy, Inject, and Wiki.',
      },
      {
        heading: 'Follow Conversation & Traffic Graph',
        body: 'Right-click any packet (or any MAC in the MAC Helper dropdown) and choose **Follow Conversation**. The dialog plots **Data Sent Over Time** (`A→B` vs `B→A`). Right-click the graph itself to switch between 5 chart modes (Stacked Bars, Continuous Line & Area, Cumulative Data Sent, Packet Rate, Direction Split), Pause/Play live updates, drag horizontally on the X-axis to zoom, or open it in a larger dialog.',
      },
      {
        heading: 'MAC Helper Dropdown & Device Information',
        body: 'Every MAC field in **Inject** and **Filter Presets** includes a `▾` button listing captured MACs with detected roles (**AP**, **Client**, **Peer**) and Beacon SSIDs. Right-click any MAC entry for **Show Basic Information** (channel, security, capabilities, signal, probed SSIDs) or **Follow Conversation**.',
      },
    ],
  },
];
