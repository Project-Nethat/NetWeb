/** Desktop Menu Bar definitions (File, Edit, View, Capture, Terminal, Tools, Help). */

export function buildMenus({ commands, store }) {
  const item = (id, label, icon, shortcut, extra = {}) => ({
    label,
    icon,
    shortcut,
    action: () => commands.run(id),
    disabled: () => {
      const c = commands.get(id);
      return c?.isEnabled ? !c.isEnabled() : false;
    },
    ...extra,
  });

  return [
    {
      id: 'file',
      label: 'File',
      items: () => [
        item('capture.openFile', 'Open .pcap File (Host)…', 'book', 'Ctrl+O'),
        item('capture.upload', 'Upload .pcap (This Device)…', 'download', ''),
        item('capture.save', 'Save Capture (Host)', 'download', 'Ctrl+S'),
        item('capture.saveAs', 'Save Capture As (Host)…', 'download', 'Ctrl+Shift+A'),
        item('capture.download', 'Download .pcap (This Device)', 'download', ''),
        { type: 'separator' },
        item('capture.start', 'Start Capture', 'play', 'Ctrl+Shift+S'),
        item('capture.stop', 'Stop Capture', 'stop', 'Ctrl+Shift+X'),
        { type: 'separator' },
        item('terminal.syncPackets', 'Sync Packets to Alpine', 'download', ''),
        item('rules.reload', 'Reload .bedins Rules', 'refresh', ''),
        { type: 'separator' },
        item('capture.clear', 'Clear Packet Buffer', 'trash', 'Ctrl+L'),
      ],
    },
    {
      id: 'edit',
      label: 'Edit',
      items: () => [
        item('packet.editAndSend', 'Edit and Send Selected', 'send', 'Ctrl+Shift+E'),
        item('packet.copySummary', 'Copy Selected Summary', 'copy', 'Ctrl+Shift+C'),
        item('packet.copyJson', 'Copy Selected JSON', 'code', ''),
        { type: 'separator' },
        {
          label: 'Dump Format',
          icon: 'layers',
          submenu: [
            item('dump.hex', 'Hex + ASCII', '', ''),
            item('dump.bin', 'Binary', '', ''),
            item('dump.ascii', 'ASCII Only', '', ''),
          ],
        },
      ],
    },
    {
      id: 'view',
      label: 'View',
      items: () => [
        item('nav.capture', 'Capture Workbench', 'radar', 'Alt+1'),
        item('nav.activities', 'Network Activities', 'activity', 'Alt+2'),
        item('nav.analytics', 'Analytics', 'activity', 'Alt+3'),
        item('nav.terminal', 'Alpine Terminal', 'terminal', 'Alt+4'),
        item('nav.interfaces', 'Interfaces', 'network', 'Alt+5'),
        item('nav.rules', 'Rules Library', 'book', 'Alt+6'),
        { type: 'separator' },
        item('nav.python', 'Bedpy Scripting', 'code', 'Alt+7'),
        item('nav.inject', 'Packet Injection', 'send', 'Alt+8'),
        item('nav.help', 'Help & Learning Center', 'info', 'Alt+9'),
      ],
    },
    {
      id: 'terminal',
      label: 'Terminal',
      items: () => [
        item('terminal.bootstrap', 'Bootstrap Alpine Linux', 'download', ''),
        item('terminal.startAlpine', 'Start Alpine Shell', 'terminal', ''),
        item('terminal.startHost', 'Start Host Shell', 'box', ''),
        { type: 'separator' },
        item('terminal.stop', 'Stop PTY Session', 'stop', ''),
        item('terminal.upload', 'Upload File to Alpine…', 'download', ''),
        item('terminal.syncPackets', 'Export latest.json to /nethat/packets', 'refresh', ''),
      ],
    },
    {
      id: 'tools',
      label: 'Tools',
      items: () => [
        item('nav.interfaces', 'Virtual Interface Manager', 'network', ''),
        item('nav.rules', 'Inspect Dispatch Index', 'book', ''),
        item('nav.python', 'Python Hook Runner', 'code', ''),
        { type: 'separator' },
        {
          label: 'Refresh Telemetry',
          icon: 'refresh',
          action: () => commands.run('app.refreshAll'),
        },
      ],
    },
    {
      id: 'help',
      label: 'Help',
      items: () => [
        { type: 'heading', label: 'NetHat Learning Center' },
        item('nav.help', 'Open Help Center (Ribbon)', 'info', 'Alt+8'),
        { label: 'Quick Start Guide', icon: 'play', action: () => commands.run('help.topic', 'quickstart') },
        { label: 'Wi-Fi 802.11 & Kernel Guardrails', icon: 'radar', action: () => commands.run('help.topic', 'wifi') },
        { label: 'BPF Filter Reference', icon: 'filter', action: () => commands.run('help.topic', 'bpf') },
        { label: 'Shortcuts & Safety', icon: 'info', action: () => commands.run('help.topic', 'shortcuts') },
      ],
    },
  ];
}
