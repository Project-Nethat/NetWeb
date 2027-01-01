/** Ribbon tab definitions and contextual command groups per active view. */

export const RIBBON_TABS = [
  { id: 'capture',    label: 'Capture',    icon: 'radar',    shortcut: 'Alt+1' },
  { id: 'analytics',  label: 'Analytics',  icon: 'activity', shortcut: 'Alt+2' },
  { id: 'terminal',   label: 'Terminal',   icon: 'terminal', shortcut: 'Alt+3' },
  { id: 'interfaces', label: 'Interfaces', icon: 'network',  shortcut: 'Alt+4' },
  { id: 'rules',      label: 'Rules',      icon: 'book',     shortcut: 'Alt+5' },
  { id: 'python',     label: 'Bedpy',      icon: 'code',     shortcut: 'Alt+6' },
  { id: 'inject',     label: 'Inject',     icon: 'send',     shortcut: 'Alt+7' },
  { id: 'help',       label: 'Help',       icon: 'info',     shortcut: 'Alt+8' },
];

export function getRibbonGroups(activeView, state) {
  if (activeView === 'capture') {
    if (activeView === 'help') {
    return [
      {
        label: 'Topics',
        actions: [
          { label: 'Quick Start', icon: 'play', onClick: () => state.commands?.run('help.topic', 'quickstart') },
          { label: 'Wi-Fi & Radiotap', icon: 'radar', onClick: () => state.commands?.run('help.topic', 'wifi') },
          { label: 'BPF Filters', icon: 'filter', onClick: () => state.commands?.run('help.topic', 'bpf') },
          { label: '.bedins Rules', icon: 'book', onClick: () => state.commands?.run('help.topic', 'bedins') },
          { label: 'Terminal & SDK', icon: 'terminal', onClick: () => state.commands?.run('help.topic', 'terminal') },
          { label: 'Shortcuts & Safety', icon: 'info', onClick: () => state.commands?.run('help.topic', 'shortcuts') },
        ],
      },
      {
        label: 'Jump To',
        actions: [
          { label: 'Capture', icon: 'radar', cmd: 'nav.capture' },
          { label: 'Injector', icon: 'send', cmd: 'nav.inject' },
          { label: 'Interfaces', icon: 'network', cmd: 'nav.interfaces' },
        ],
      },
    ];
  }

  return [
      {
        label: 'Session',
        actions: [
          { label: 'Start', icon: 'play', cmd: 'capture.start', primary: true, disabled: (s) => !!s.capture?.running },
          { label: 'Stop', icon: 'stop', cmd: 'capture.stop', danger: true, disabled: (s) => !s.capture?.running },
          { label: 'Clear', icon: 'trash', cmd: 'capture.clear', ghost: true },
        ],
      },
      {
        label: 'Inspector',
        actions: [
          { label: '.bedins Tree', cmd: 'inspector.bedins', toggled: (s) => s.inspectorTab === 'bedins' },
          { label: 'C Decode', cmd: 'inspector.c', toggled: (s) => s.inspectorTab === 'c' },
          { label: 'JSON', cmd: 'inspector.json', toggled: (s) => s.inspectorTab === 'json' },
        ],
      },
      {
        label: 'Bytes',
        actions: [
          { label: 'Hex', cmd: 'dump.hex', toggled: (s) => s.dumpFormat === 'hex' },
          { label: 'Bin', cmd: 'dump.bin', toggled: (s) => s.dumpFormat === 'bin' },
          { label: 'ASCII', cmd: 'dump.ascii', toggled: (s) => s.dumpFormat === 'ascii' },
        ],
      },
      {
        label: 'Packet',
        actions: [
          { label: 'Edit & Send', icon: 'send', cmd: 'packet.editAndSend', disabled: (s) => !s.selectedPacket },
          {
            type: 'split',
            label: 'Copy',
            icon: 'copy',
            cmd: 'packet.copySummary',
            disabled: (s) => !s.selectedPacket,
            menu: () => [
              { label: 'Copy Summary', icon: 'copy', action: () => state.commands?.run('packet.copySummary') },
              { label: 'Copy JSON', icon: 'code', action: () => state.commands?.run('packet.copyJson') },
            ],
          },
        ],
      },
    ];
  }

  if (activeView === 'terminal') {
    if (activeView === 'help') {
    return [
      {
        label: 'Topics',
        actions: [
          { label: 'Quick Start', icon: 'play', onClick: () => state.commands?.run('help.topic', 'quickstart') },
          { label: 'Wi-Fi & Radiotap', icon: 'radar', onClick: () => state.commands?.run('help.topic', 'wifi') },
          { label: 'BPF Filters', icon: 'filter', onClick: () => state.commands?.run('help.topic', 'bpf') },
          { label: '.bedins Rules', icon: 'book', onClick: () => state.commands?.run('help.topic', 'bedins') },
          { label: 'Terminal & SDK', icon: 'terminal', onClick: () => state.commands?.run('help.topic', 'terminal') },
          { label: 'Shortcuts & Safety', icon: 'info', onClick: () => state.commands?.run('help.topic', 'shortcuts') },
        ],
      },
      {
        label: 'Jump To',
        actions: [
          { label: 'Capture', icon: 'radar', cmd: 'nav.capture' },
          { label: 'Injector', icon: 'send', cmd: 'nav.inject' },
          { label: 'Interfaces', icon: 'network', cmd: 'nav.interfaces' },
        ],
      },
    ];
  }

  return [
      {
        label: 'Alpine Linux',
        actions: [
          {
            label: state.terminal?.alpine?.state === 'ready' ? 'Alpine Ready' : 'Bootstrap Alpine',
            icon: 'download',
            cmd: 'terminal.bootstrap',
            primary: state.terminal?.alpine?.state !== 'ready',
            disabled: (s) => s.terminal?.alpine?.state === 'bootstrapping' || s.terminal?.alpine?.state === 'ready',
          },
          {
            label: 'New Alpine',
            icon: 'terminal',
            cmd: 'terminal.startAlpine',
            primary: state.terminal?.alpine?.state === 'ready',
          },
          { label: 'New Host', icon: 'box', cmd: 'terminal.startHost' },
          { label: 'Stop Active', icon: 'stop', cmd: 'terminal.stop', danger: true, disabled: (s) => !s.terminal?.pty?.running },
        ],
      },
      {
        label: 'Platform Bridge',
        actions: [
          { label: 'Paste Text', icon: 'copy', cmd: 'terminal.paste' },
          { label: 'Upload File…', icon: 'download', cmd: 'terminal.upload' },
          { label: 'Sync Packets', icon: 'refresh', cmd: 'terminal.syncPackets' },
          { label: 'Refresh', icon: 'activity', cmd: 'terminal.refreshStatus', ghost: true },
        ],
      },
    ];
  }

  if (activeView === 'analytics') {
    if (activeView === 'help') {
    return [
      {
        label: 'Topics',
        actions: [
          { label: 'Quick Start', icon: 'play', onClick: () => state.commands?.run('help.topic', 'quickstart') },
          { label: 'Wi-Fi & Radiotap', icon: 'radar', onClick: () => state.commands?.run('help.topic', 'wifi') },
          { label: 'BPF Filters', icon: 'filter', onClick: () => state.commands?.run('help.topic', 'bpf') },
          { label: '.bedins Rules', icon: 'book', onClick: () => state.commands?.run('help.topic', 'bedins') },
          { label: 'Terminal & SDK', icon: 'terminal', onClick: () => state.commands?.run('help.topic', 'terminal') },
          { label: 'Shortcuts & Safety', icon: 'info', onClick: () => state.commands?.run('help.topic', 'shortcuts') },
        ],
      },
      {
        label: 'Jump To',
        actions: [
          { label: 'Capture', icon: 'radar', cmd: 'nav.capture' },
          { label: 'Injector', icon: 'send', cmd: 'nav.inject' },
          { label: 'Interfaces', icon: 'network', cmd: 'nav.interfaces' },
        ],
      },
    ];
  }

  return [
      {
        label: 'Telemetry',
        actions: [
          { label: 'Refresh', icon: 'refresh', cmd: 'app.refreshAll', primary: true },
          { label: 'Clear Buffer', icon: 'trash', cmd: 'capture.clear', danger: true },
        ],
      },
    ];
  }

  if (activeView === 'interfaces') {
    if (activeView === 'help') {
    return [
      {
        label: 'Topics',
        actions: [
          { label: 'Quick Start', icon: 'play', onClick: () => state.commands?.run('help.topic', 'quickstart') },
          { label: 'Wi-Fi & Radiotap', icon: 'radar', onClick: () => state.commands?.run('help.topic', 'wifi') },
          { label: 'BPF Filters', icon: 'filter', onClick: () => state.commands?.run('help.topic', 'bpf') },
          { label: '.bedins Rules', icon: 'book', onClick: () => state.commands?.run('help.topic', 'bedins') },
          { label: 'Terminal & SDK', icon: 'terminal', onClick: () => state.commands?.run('help.topic', 'terminal') },
          { label: 'Shortcuts & Safety', icon: 'info', onClick: () => state.commands?.run('help.topic', 'shortcuts') },
        ],
      },
      {
        label: 'Jump To',
        actions: [
          { label: 'Capture', icon: 'radar', cmd: 'nav.capture' },
          { label: 'Injector', icon: 'send', cmd: 'nav.inject' },
          { label: 'Interfaces', icon: 'network', cmd: 'nav.interfaces' },
        ],
      },
    ];
  }

  return [
      {
        label: 'Interfaces',
        actions: [
          { label: 'Refresh List', icon: 'refresh', cmd: 'app.refreshAll', primary: true },
        ],
      },
    ];
  }

  if (activeView === 'rules') {
    if (activeView === 'help') {
    return [
      {
        label: 'Topics',
        actions: [
          { label: 'Quick Start', icon: 'play', onClick: () => state.commands?.run('help.topic', 'quickstart') },
          { label: 'Wi-Fi & Radiotap', icon: 'radar', onClick: () => state.commands?.run('help.topic', 'wifi') },
          { label: 'BPF Filters', icon: 'filter', onClick: () => state.commands?.run('help.topic', 'bpf') },
          { label: '.bedins Rules', icon: 'book', onClick: () => state.commands?.run('help.topic', 'bedins') },
          { label: 'Terminal & SDK', icon: 'terminal', onClick: () => state.commands?.run('help.topic', 'terminal') },
          { label: 'Shortcuts & Safety', icon: 'info', onClick: () => state.commands?.run('help.topic', 'shortcuts') },
        ],
      },
      {
        label: 'Jump To',
        actions: [
          { label: 'Capture', icon: 'radar', cmd: 'nav.capture' },
          { label: 'Injector', icon: 'send', cmd: 'nav.inject' },
          { label: 'Interfaces', icon: 'network', cmd: 'nav.interfaces' },
        ],
      },
    ];
  }

  return [
      {
        label: 'Bedins Library',
        actions: [
          { label: 'Reload Rules', icon: 'refresh', cmd: 'rules.reload', primary: true },
        ],
      },
    ];
  }

  if (activeView === 'inject') {
    if (activeView === 'help') {
    return [
      {
        label: 'Topics',
        actions: [
          { label: 'Quick Start', icon: 'play', onClick: () => state.commands?.run('help.topic', 'quickstart') },
          { label: 'Wi-Fi & Radiotap', icon: 'radar', onClick: () => state.commands?.run('help.topic', 'wifi') },
          { label: 'BPF Filters', icon: 'filter', onClick: () => state.commands?.run('help.topic', 'bpf') },
          { label: '.bedins Rules', icon: 'book', onClick: () => state.commands?.run('help.topic', 'bedins') },
          { label: 'Terminal & SDK', icon: 'terminal', onClick: () => state.commands?.run('help.topic', 'terminal') },
          { label: 'Shortcuts & Safety', icon: 'info', onClick: () => state.commands?.run('help.topic', 'shortcuts') },
        ],
      },
      {
        label: 'Jump To',
        actions: [
          { label: 'Capture', icon: 'radar', cmd: 'nav.capture' },
          { label: 'Injector', icon: 'send', cmd: 'nav.inject' },
          { label: 'Interfaces', icon: 'network', cmd: 'nav.interfaces' },
        ],
      },
    ];
  }

  return [
      {
        label: 'Packet Synthesis',
        actions: [
          { label: 'Refresh Schemas', icon: 'refresh', cmd: 'app.refreshAll', primary: true },
          { label: 'Open Rules', icon: 'book', cmd: 'nav.rules' },
        ],
      },
    ];
  }

  if (activeView === 'help') {
    return [
      {
        label: 'Topics',
        actions: [
          { label: 'Quick Start', icon: 'play', onClick: () => state.commands?.run('help.topic', 'quickstart') },
          { label: 'Wi-Fi & Radiotap', icon: 'radar', onClick: () => state.commands?.run('help.topic', 'wifi') },
          { label: 'BPF Filters', icon: 'filter', onClick: () => state.commands?.run('help.topic', 'bpf') },
          { label: '.bedins Rules', icon: 'book', onClick: () => state.commands?.run('help.topic', 'bedins') },
          { label: 'Terminal & SDK', icon: 'terminal', onClick: () => state.commands?.run('help.topic', 'terminal') },
          { label: 'Shortcuts & Safety', icon: 'info', onClick: () => state.commands?.run('help.topic', 'shortcuts') },
        ],
      },
      {
        label: 'Jump To',
        actions: [
          { label: 'Capture', icon: 'radar', cmd: 'nav.capture' },
          { label: 'Injector', icon: 'send', cmd: 'nav.inject' },
          { label: 'Interfaces', icon: 'network', cmd: 'nav.interfaces' },
        ],
      },
    ];
  }

  return [
    {
      label: 'Bedpy Runtime',
      actions: [
        { label: 'Refresh', icon: 'refresh', cmd: 'app.refreshAll', primary: true },
        { label: 'Stop Script', icon: 'stop', cmd: 'python.stop', danger: true },
      ],
    },
  ];
}
