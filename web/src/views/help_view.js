/**
 * Comprehensive Interactive Help & Learning Center (with its own Ribbon).
 */
import { clear, el } from '../core/dom.js';

const TOPICS = [
  {
    id: 'quickstart',
    title: 'Quick Start & Workflow',
    badge: 'Basics',
    summary: 'How Capture, .bedins Dissection, Filter Presets, and Zero-Hex Injection fit together.',
    sections: [
      {
        heading: '1. Capturing Live or Offline Traffic',
        body: 'Select an interface (e.g. eth0, wlan0, or mon0) in Capture and click Start. Every packet is streamed to a session .pcap file on disk so nothing is discarded, while the table shows a fast 100-row window with Prev/Next paging.',
      },
      {
        heading: '2. File Menu: Open, Save, Save As & Download',
        body: 'Use File -> Save (Ctrl+S) or Save As… to persist the full session .pcap to a path on the host, Download .pcap to save via your browser, or File -> Open .pcap… (Ctrl+O) to analyze an existing trace offline.',
      },
      {
        heading: '3. Edit and Send (Clone & Modify)',
        body: 'Right-click any captured packet -> "Edit and Send". NetHat maps the packet via Frame Control / EtherType / IP Protocol tables to its .bedins builder, recalculates Radiotap header lengths, strips invalid short Country IEs, and opens it ready to inject.',
      },
    ],
  },
  {
    id: 'wifi',
    title: 'Wi-Fi 802.11 & Radiotap Lab',
    badge: 'Wireless',
    summary: 'Monitor mode, Beacons, Probe Requests/Responses, EAPOL 4-Way Handshakes, and Android discovery rules.',
    sections: [
      {
        heading: 'Creating & Managing Monitor Interfaces',
        body: 'Open Interfaces -> Create Interface -> Type: monitor -> select your Wi-Fi parent (e.g. wlp1s0) and channel (1–14 for 2.4 GHz, 36–165 for 5 GHz). Click any interface row to Bring UP/DOWN, Rename, Set Channel, or Delete.',
      },
      {
        heading: 'Why Phones Miss Spoofed Beacons (Checklist)',
        body: '1) Interval: set Interval (ms) to 100 ms (matching 100 TU). 2) Unique BSSID: never reuse a nearby real AP\'s BSSID or wpa_supplicant overwrites it. 3) Country IE (Tag 7): IEEE 802.11 requires >= 6 bytes (3-char country + triplet); leave blank to omit. 4) Privacy vs RSN: keep Capabilities Privacy bit (0x0010) in sync with Tag 48.',
      },
      {
        heading: 'Kernel Driver Safety (rtw89 / mac80211)',
        body: 'Some PCI Wi-Fi drivers (notably rtw89_8852bte) have a kernel bug in rtw89_ops_tx if monitor injection runs while a sibling managed interface (wlp*) is actively associating/roaming. NetHat enforces Radiotap length checks and a 50 ms minimum interval on rtw89, and recommends keeping wlp* idle or using a dedicated USB Wi-Fi adapter.',
      },
    ],
  },
  {
    id: 'bpf',
    title: 'BPF Capture Filters',
    badge: 'Filters',
    summary: 'Master Berkeley Packet Filter (BPF) expressions and interactive presets.',
    sections: [
      {
        heading: 'Interactive Filter Presets',
        body: 'Click "Filter Presets…" in Capture to browse hierarchical presets across Wi-Fi, Ethernet/L2, IPv4/IPv6, TCP/UDP/ICMP, L7 Apps, and Security. Presets with parameters prompt you interactively and build the BPF expression automatically.',
      },
      {
        heading: 'Common BPF Building Blocks',
        body: 'Combine primitives with "and", "or", "not":\n• host 192.168.1.1 and tcp port 443\n• wlan type mgt subtype beacon\n• ether proto 0x888e (WPA EAPOL)\n• tcp[tcpflags] & (tcp-syn|tcp-ack) == tcp-syn\n• net 10.0.0.0/8 and not port 22',
      },
    ],
  },
  {
    id: 'bedins',
    title: '.bedins Language & Rules Tree',
    badge: 'Bedcode',
    summary: 'How .bedins files define both packet dissection and zero-hex packet synthesis.',
    sections: [
      {
        heading: 'Hierarchical Rules Library',
        body: 'Open the Rules tab to browse bedins_lib/ as a nested folder tree matching the exact file paths. Click any rule to inspect its bedcode-id, dispatch condition, endianness, and layman description.',
      },
      {
        heading: 'Zero-Hex Builder Blocks',
        body: 'Any protocol with a builder { ... } block exposes labeled inputs, enum dropdowns, capability bitmask checkboxes, and optional TLV tags. Dynamic {var} arrays cycle multiple values simultaneously on every scheduled send.',
      },
    ],
  },
  {
    id: 'terminal',
    title: 'Alpine Terminal & Python SDK',
    badge: 'Automation',
    summary: 'Rootless Alpine Linux environment, nethat-api CLI, and Bedpy real-time packet hooks.',
    sections: [
      {
        heading: 'Alpine Linux Sandbox',
        body: 'NetHat runs a rootless Alpine Linux 3.21.3 rootfs via bubblewrap (bwrap) with apk package support, /workspace/nethat_sdk.py, /usr/local/bin/nethat-api, and live packet exports in /nethat/packets/latest.json.',
      },
      {
        heading: 'Bedpy Real-Time Hooks',
        body: 'Use the Bedpy tab to run Python 3 scripts with @on_packet and @on_id(5010) decorators across isolated multi-instance consoles.',
      },
    ],
  },
  {
    id: 'shortcuts',
    title: 'Keyboard Shortcuts & Guardrails',
    badge: 'Reference',
    summary: 'All keyboard shortcuts and built-in safety guardrails.',
    sections: [
      {
        heading: 'Keyboard Shortcuts',
        body: '• Alt+1 .. Alt+8: Switch between Capture, Analytics, Terminal, Interfaces, Rules, Bedpy, Inject, Help\n• Ctrl+Shift+S / Ctrl+Shift+X: Start / Stop Capture\n• Ctrl+O / Ctrl+S / Ctrl+Shift+A: Open / Save / Save As .pcap\n• Ctrl+Shift+E: Edit and Send selected packet\n• Ctrl+L: Clear packet buffer\n• Esc: Close active modal or menu',
      },
      {
        heading: 'Built-In Guardrails',
        body: 'NetHat validates integer bounds, MAC/IP syntax, TLV 255-byte limits, Radiotap header lengths, interface link-type compatibility, Beacon BSSID collisions, Country IE length (>= 6 bytes), and TCP flag combinations before transmission.',
      },
    ],
  },
];

export function createHelpView() {
  let activeTopicId = 'quickstart';
  const searchInp = el('input', { class: 'input', placeholder: 'Search help topics…', style: 'width:260px;' });
  const navList = el('div', { class: 'pane-scroll', style: 'padding:8px;' });
  const articleEl = el('div', { class: 'pane-scroll', style: 'padding:16px;' });

  function renderNav() {
    clear(navList);
    const q = searchInp.value.trim().toLowerCase();
    for (const t of TOPICS) {
      const hay = `${t.title} ${t.summary} ${t.sections.map((s) => `${s.heading} ${s.body}`).join(' ')}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      const item = el('div', {
        class: `picker-leaf${t.id === activeTopicId ? ' active' : ''}`,
        style: 'padding:8px 10px;margin-bottom:4px;',
        onClick: () => {
          activeTopicId = t.id;
          renderNav();
          renderArticle();
        },
      }, [
        el('div', { style: 'flex:1;' }, [
          el('div', { style: 'font-weight:600;', text: t.title }),
          el('div', { class: 'muted', style: 'font-size:10.5px;', text: t.badge }),
        ]),
      ]);
      navList.appendChild(item);
    }
  }

  function renderArticle() {
    clear(articleEl);
    const t = TOPICS.find((x) => x.id === activeTopicId) || TOPICS[0];
    articleEl.appendChild(el('div', { style: 'display:flex;align-items:center;gap:8px;margin-bottom:6px;' }, [
      el('h2', { style: 'margin:0;font-size:16px;', text: t.title }),
      el('span', { class: 'chip info', text: t.badge }),
    ]));
    articleEl.appendChild(el('p', { class: 'muted', style: 'margin:0 0 14px 0;font-size:12px;', text: t.summary }));

    for (const s of t.sections) {
      articleEl.appendChild(el('div', { class: 'builder-section', style: 'margin-bottom:10px;' }, [
        el('div', { class: 'builder-section-title', text: s.heading }),
        el('div', { style: 'white-space:pre-line;font-size:12px;line-height:1.55;padding:6px 2px;', text: s.body }),
      ]));
    }
  }

  searchInp.addEventListener('input', renderNav);
  renderNav();
  renderArticle();

  const root = el('div', { class: 'split-v' }, [
    el('div', { class: 'pane-toolbar' }, [
      el('strong', { text: 'NetHat Learning Center' }),
      searchInp,
    ]),
    el('div', { class: 'split-h', style: 'flex:1 1 auto;grid-template-columns:260px 1fr;' }, [
      el('div', { class: 'pane border-right' }, [
        el('div', { class: 'pane-header', text: 'Topics' }),
        navList,
      ]),
      el('div', { class: 'pane' }, [
        el('div', { class: 'pane-header', text: 'Documentation & Guides' }),
        articleEl,
      ]),
    ]),
  ]);

  return {
    el: root,
    selectTopic(id) {
      if (TOPICS.some((t) => t.id === id)) {
        activeTopicId = id;
        renderNav();
        renderArticle();
      }
    },
  };
}
