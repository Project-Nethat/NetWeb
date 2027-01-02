/**
 * Readwire Workbench Entry Point.
 * Wires together the reactive store, independent communication drivers,
 * command registry, MenuBar, contextual Ribbon, StatusBar, ContextMenu, and Views.
 */
import { createStore } from './core/store.js';
import { createCommandRegistry } from './core/commands.js';
import { attachShortcuts } from './core/keyboard.js';
import { createHttpDriver } from './drivers/http.js';
import { createCaptureDriver } from './drivers/capture_driver.js';
import { createStreamDriver } from './drivers/stream_driver.js';
import { createRulesDriver } from './drivers/rules_driver.js';
import { createBedpyDriver } from './drivers/bedpy_driver.js';
import { createTerminalDriver } from './drivers/terminal_driver.js';
import { createInjectDriver } from './drivers/inject_driver.js';
import { createContextMenu } from './shell/context_menu.js';
import { createAppShell } from './shell/app_shell.js';
import { buildMenus } from './config/menus.js';
import { RIBBON_TABS, getRibbonGroups } from './config/ribbon.js';
import { createCaptureView } from './views/capture_view.js';
import { createAnalyticsView } from './views/analytics_view.js';
import { createTerminalPageView } from './views/terminal_view_page.js';
import { createInterfacesView } from './views/interfaces_view.js';
import { createRulesView } from './views/rules_view.js';
import { createPythonView } from './views/python_view.js';
import { createInjectView } from './views/inject_view.js';
import { createWikiView } from './views/wiki_view.js';
import { createActivitiesView } from './views/activities_view.js';
import { openConversationModal } from './views/conversation_modal.js';
import { classifyPacketActivity } from './core/activity_engine.js';

const http = createHttpDriver('');
const drivers = {
  capture: createCaptureDriver(http),
  stream: createStreamDriver(''),
  rules: createRulesDriver(http),
  bedpy: createBedpyDriver(http),
  terminal: createTerminalDriver(http, ''),
  inject: createInjectDriver(http),
};

const commands = createCommandRegistry();
const store = createStore({
  activeView: 'capture',
  ribbonGroup: '',
  sseConnected: false,
  capture: { running: false, source: '' },
  stats: { total_packets: 0, total_bytes: 0, pps: 0, protocols: [], talkers: [], ports: [] },
  packets: [],
  activities: [],
  schemas: [],
  selectedPacket: null,
  inspectorTab: 'bedins',
  dumpFormat: 'hex',
  interfaces: [],
  presets: [],
  rules: { file_count: 0, index_count: 0, entries: [] },
  terminal: { alpine: { state: 'missing' }, pty: { running: false, mode: 'alpine', cols: 100, rows: 28 } },
  alert: null,
  commands,
});

const contextMenu = createContextMenu();

const captureView = createCaptureView({ store, drivers, commands, contextMenu });
const activitiesView = createActivitiesView({ store, commands });
const analyticsView = createAnalyticsView({ store, contextMenu });
const terminalView = createTerminalPageView({ store, drivers, commands, contextMenu });
const interfacesView = createInterfacesView({ store, drivers, commands, contextMenu });
const rulesView = createRulesView({ store, drivers, commands });
const pythonView = createPythonView({ store, drivers, contextMenu });
const injectView = createInjectView({ store, drivers, contextMenu, commands });
const wikiView = createWikiView();

const views = {
  capture: captureView,
  activities: activitiesView,
  analytics: analyticsView,
  terminal: terminalView,
  interfaces: interfacesView,
  rules: rulesView,
  python: pythonView,
  inject: injectView,
  wiki: wikiView,
};

let shell = null;

async function refreshAll() {
  try {
    const [ifaces, presets, status, stats, rules, term, schemasRes] = await Promise.all([
      drivers.capture.listInterfaces().catch(() => ({ interfaces: [] })),
      drivers.capture.listPresets().catch(() => ({ presets: [] })),
      drivers.capture.getStatus().catch(() => ({})),
      drivers.capture.getStats().catch(() => ({})),
      drivers.rules.getState().catch(() => ({})),
      drivers.terminal.getStatus().catch(() => ({})),
      drivers.inject.listSchemas().catch(() => ({ schemas: [] })),
    ]);
    store.setState({
      interfaces: ifaces.interfaces || [],
      presets: presets.presets || [],
      capture: status,
      stats,
      rules,
      schemas: schemasRes.schemas || store.getState().schemas || [],
      terminal: term.alpine ? { alpine: term.alpine, pty: term.pty } : store.getState().terminal,
    });
  } catch (err) {
    store.setState({ alert: { kind: 'err', text: err.message } });
  }
}

let alpinePoll = null;
async function pollTerminalStatus() {
  try {
    const term = await drivers.terminal.getStatus();
    if (term.alpine) {
      store.setState({ terminal: { alpine: term.alpine, pty: term.pty } });
      if (term.alpine.state === 'bootstrapping' && !alpinePoll) {
        alpinePoll = setInterval(async () => {
          const t = await drivers.terminal.getStatus().catch(() => null);
          if (!t?.alpine) return;
          store.setState({ terminal: { alpine: t.alpine, pty: t.pty } });
          if (t.alpine.state !== 'bootstrapping') {
            clearInterval(alpinePoll);
            alpinePoll = null;
          }
        }, 1000);
      }
    }
  } catch { /* ignore */ }
}

const nav = (id, shortcut) => ({ id: `nav.${id}`, shortcut, run: () => { store.setState({ ribbonGroup: '' }); shell?.selectView(id); } });
commands.register(nav('capture', 'Alt+1'));
commands.register(nav('activities', 'Alt+2'));
commands.register(nav('analytics', 'Alt+3'));
commands.register(nav('terminal', 'Alt+4'));
commands.register(nav('interfaces', 'Alt+5'));
commands.register(nav('rules', 'Alt+6'));
commands.register(nav('python', 'Alt+7'));
commands.register(nav('inject', 'Alt+8'));
commands.register(nav('wiki', 'Alt+9'));
commands.register({ id: 'activities.clear', run: () => store.setState({ activities: [] }) });
commands.register({
  id: 'wiki.topic',
  run: (topicId) => {
    shell?.selectView('wiki');
    if (topicId) wikiView.selectTopic(topicId);
  },
});

let lastSavedPcapPath = '';
commands.register({
  id: 'capture.openFile',
  shortcut: 'Ctrl+O',
  run: async () => {
    const path = window.prompt('Open .pcap file path on host:', lastSavedPcapPath || '/tmp/capture.pcap');
    if (!path || !path.trim()) return;
    try {
      shell?.selectView('capture');
      captureView.setFileSource(path.trim());
      const res = await drivers.capture.start({ mode: 'file', source: path.trim(), filter: '' });
      store.setState({ capture: res.status || { running: true, source: path.trim(), mode: 'file' }, alert: { kind: 'ok', text: `Opened ${path.trim()}` } });
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  },
});
commands.register({
  id: 'capture.saveAs',
  shortcut: 'Ctrl+Shift+A',
  run: async () => {
    const path = window.prompt('Save recorded capture (.pcap) to host path:', lastSavedPcapPath || '/tmp/nethat_capture.pcap');
    if (!path || !path.trim()) return;
    try {
      const res = await drivers.capture.savePcap(path.trim());
      lastSavedPcapPath = res.path || path.trim();
      store.setState({ alert: { kind: 'ok', text: `Saved full capture to ${lastSavedPcapPath}` } });
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  },
});
commands.register({
  id: 'capture.save',
  shortcut: 'Ctrl+S',
  run: async () => {
    if (!lastSavedPcapPath) {
      commands.run('capture.saveAs');
      return;
    }
    try {
      const res = await drivers.capture.savePcap(lastSavedPcapPath);
      store.setState({ alert: { kind: 'ok', text: `Saved capture to ${res.path || lastSavedPcapPath}` } });
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  },
});
commands.register({
  id: 'capture.upload',
  run: () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.pcap,.pcapng,.cap';
    inp.addEventListener('change', async () => {
      const file = inp.files?.[0];
      if (!file) return;
      try {
        shell?.selectView('capture');
        const res = await drivers.capture.uploadPcap(file);
        captureView.setFileSource(res.path || file.name);
        store.setState({
          capture: res.status || { running: true, source: res.path, mode: 'file' },
          alert: { kind: 'ok', text: `Uploaded and opened ${file.name}` },
        });
      } catch (err) {
        store.setState({ alert: { kind: 'err', text: err.message } });
      }
    });
    inp.click();
  },
});
commands.register({
  id: 'capture.download',
  run: () => {
    const a = document.createElement('a');
    a.href = drivers.capture.downloadPcapUrl();
    a.download = 'nethat_capture.pcap';
    document.body.appendChild(a);
    a.click();
    a.remove();
  },
});

commands.register({
  id: 'app.refreshAll',
  run: refreshAll,
});
commands.register({
  id: 'capture.start',
  shortcut: 'Ctrl+Shift+S',
  isEnabled: () => !store.getState().capture?.running,
  run: async (override) => {
    try {
      const payload = (override && override.source)
        ? { mode: 'live', filter: '', ...override }
        : captureView.getStartPayload();
      if (!payload.source) throw new Error('Select a network interface or .pcap file first.');
      const res = await drivers.capture.start(payload);
      store.setState({ capture: res.status || { running: true, source: payload.source }, alert: null });
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  },
});
commands.register({
  id: 'capture.stop',
  shortcut: 'Ctrl+Shift+X',
  isEnabled: () => !!store.getState().capture?.running,
  run: async () => {
    try {
      const res = await drivers.capture.stop();
      store.setState({ capture: res.status || { running: false, source: '' } });
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  },
});
commands.register({
  id: 'capture.clear',
  shortcut: 'Ctrl+L',
  run: async () => {
    await drivers.capture.clear().catch(() => {});
    store.setState({ packets: [], selectedPacket: null });
  },
});
commands.register({ id: 'inspector.trs', run: () => store.setState({ inspectorTab: 'bedins' }) });
commands.register({ id: 'inspector.c', run: () => store.setState({ inspectorTab: 'c' }) });
commands.register({ id: 'inspector.json', run: () => store.setState({ inspectorTab: 'json' }) });
commands.register({ id: 'dump.hex', run: () => store.setState({ dumpFormat: 'hex' }) });
commands.register({ id: 'dump.bin', run: () => store.setState({ dumpFormat: 'bin' }) });
commands.register({ id: 'dump.ascii', run: () => store.setState({ dumpFormat: 'ascii' }) });

commands.register({
  id: 'packet.followConversation',
  isEnabled: (explicitPkt) => {
    const p = explicitPkt || store.getState().selectedPacket;
    return !!(p && p.src);
  },
  run: (explicitPkt) => {
    const pkt = explicitPkt || store.getState().selectedPacket;
    if (!pkt?.src) return;
    openConversationModal({
      addrA: pkt.src,
      addrB: pkt.dst || '',
      drivers,
      store,
      contextMenu,
      onSelectPacket: (p) => {
        store.setState({ selectedPacket: p });
        shell?.selectView('capture');
      },
    });
  },
});
commands.register({
  id: 'packet.runAction',
  run: async (pkt, action) => {
    if (!pkt || !action) return;
    store.setState({ selectedPacket: pkt, ribbonGroup: '' });
    shell?.selectView('inject');
    await injectView.openFromAction(pkt, action);
  },
});
commands.register({
  id: 'packet.editAndSend',
  shortcut: 'Ctrl+Shift+E',
  isEnabled: () => !!store.getState().selectedPacket,
  run: async (explicitPkt) => {
    const pkt = explicitPkt || store.getState().selectedPacket;
    if (!pkt) return;
    store.setState({ selectedPacket: pkt });
    shell?.selectView('inject');
    await injectView.openFromPacket(pkt);
  },
});
commands.register({
  id: 'packet.copySummary',
  shortcut: 'Ctrl+Shift+C',
  isEnabled: () => !!store.getState().selectedPacket,
  run: () => {
    const p = store.getState().selectedPacket;
    if (p) navigator.clipboard?.writeText(p.summary || '');
  },
});
commands.register({
  id: 'packet.copyJson',
  isEnabled: () => !!store.getState().selectedPacket,
  run: () => {
    const p = store.getState().selectedPacket;
    if (p) navigator.clipboard?.writeText(JSON.stringify(p, null, 2));
  },
});
commands.register({
  id: 'rules.reload',
  run: async () => {
    try {
      await drivers.rules.loadPath('trs_lib');
      await refreshAll();
      store.setState({ alert: { kind: 'ok', text: 'Reloaded .trs standard library.' } });
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  },
});
commands.register({
  id: 'python.stop',
  run: () => drivers.bedpy.stop().catch(() => {}),
});

commands.register({ id: 'terminal.refreshStatus', run: pollTerminalStatus });
commands.register({
  id: 'terminal.bootstrap',
  run: async () => {
    try {
      shell?.selectView('terminal');
      const res = await drivers.terminal.bootstrapAlpine();
      store.setState({ terminal: { alpine: res.alpine, pty: res.pty }, alert: null });
      pollTerminalStatus();
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  },
});
commands.register({
  id: 'terminal.startAlpine',
  run: async () => {
    shell?.selectView('terminal');
    await terminalView.startNewSession('alpine');
  },
});
commands.register({
  id: 'terminal.startHost',
  run: async () => {
    shell?.selectView('terminal');
    await terminalView.startNewSession('host');
  },
});
commands.register({
  id: 'terminal.stop',
  run: async () => {
    await terminalView.stopActive();
  },
});
commands.register({
  id: 'terminal.paste',
  run: async () => {
    let txt = '';
    if (navigator.clipboard?.readText) {
      try { txt = await navigator.clipboard.readText(); } catch { /* ignore */ }
    }
    if (!txt) txt = window.prompt('Paste text to send to active terminal:') || '';
    if (!txt) return;
    const sid = store.getState().terminal?.pty?.id || 0;
    await drivers.terminal.sendText(sid, txt).catch((err) => {
      store.setState({ alert: { kind: 'err', text: err.message } });
    });
  },
});
commands.register({
  id: 'terminal.upload',
  run: () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.addEventListener('change', async () => {
      const file = inp.files?.[0];
      if (!file) return;
      const dest = window.prompt('Destination path inside Alpine filesystem:', `/workspace/${file.name}`);
      if (!dest || !dest.trim()) return;
      try {
        const res = await drivers.terminal.uploadFile(dest.trim(), file);
        store.setState({ alert: { kind: 'ok', text: `Uploaded ${file.name} (${res.bytes} bytes) to Alpine:${res.path}` } });
      } catch (err) {
        store.setState({ alert: { kind: 'err', text: err.message } });
      }
    });
    inp.click();
  },
});
commands.register({
  id: 'terminal.syncPackets',
  run: async () => {
    try {
      await drivers.terminal.syncPackets();
      store.setState({ alert: { kind: 'ok', text: 'Exported live packets to /nethat/packets/latest.json inside Alpine.' } });
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  },
});

shell = createAppShell({
  mountEl: document.getElementById('app'),
  store,
  commands,
  contextMenu,
  menus: buildMenus({ commands, store }),
  ribbonTabs: RIBBON_TABS,
  getRibbonGroups,
  views,
});

attachShortcuts(commands, {
  onEscape: (e) => contextMenu.handleKey(e),
});
document.addEventListener('keydown', (e) => {
  if (contextMenu.isOpen() && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter')) {
    contextMenu.handleKey(e);
  }
});

/* Coalesce high-rate SSE packets in 150ms batches to prevent UI/DOM lag during bursts. */
let pendingPkts = [];
let flushTimer = null;
function flushPendingPackets() {
  flushTimer = null;
  if (pendingPkts.length === 0) return;
  const batch = pendingPkts;
  pendingPkts = [];
  store.setState((s) => {
    const next = [...s.packets, ...batch];
    if (next.length > 50) next.splice(0, next.length - 50);

    let nextActs = s.activities || [];
    for (const pkt of batch) {
      const act = classifyPacketActivity(pkt);
      if (act) {
        const last = nextActs[nextActs.length - 1];
        if (last && last.kind === act.kind && last.actor === act.actor) {
          nextActs = [...nextActs.slice(0, -1), { ...last, count: last.count + 1, ts_us: pkt.ts_us || pkt.timestamp_us, packet: pkt }];
        } else {
          nextActs = [...nextActs, { ...act, count: 1, ts_us: pkt.ts_us || pkt.timestamp_us, protocol: pkt.protocol, packet: pkt }];
          if (nextActs.length > 250) nextActs = nextActs.slice(-250);
        }
      }
    }
    return { packets: next, activities: nextActs };
  });
}

drivers.stream.connect({
  onOpen: () => store.setState({ sseConnected: true }),
  onError: () => store.setState({ sseConnected: false }),
  onPacket: (pkt) => {
    pendingPkts.push(pkt);
    if (!flushTimer) {
      flushTimer = setTimeout(flushPendingPackets, 150);
    }
  },
  onStats: (stats) => store.setState({ stats }),
  onStatus: (capture) => store.setState({ capture }),
  onClear: () => {
    pendingPkts = [];
    store.setState({ packets: [], activities: [], selectedPacket: null });
  },
});

refreshAll();
pollTerminalStatus();
