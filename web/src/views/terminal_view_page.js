/**
 * Multi-Session Persistent Alpine Linux Terminal View:
 *   - Unlimited concurrent Alpine / Host sessions (up to 12 server-side)
 *   - Each session keeps its own PTY, SSE stream, and VT100 buffer alive
 *     even when switching tabs or leaving the Terminal view from the Ribbon
 *   - Re-attaches automatically to running server sessions after a browser reload
 */
import { clear, el } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { createTerminalWidget } from '../terminal/terminal_view.js';

export function createTerminalPageView({ store, drivers, commands, contextMenu }) {
  const statusChip = el('span', { class: 'chip', text: 'Alpine: checking…' });
  const msgEl = el('span', { class: 'muted', text: 'Multiple persistent Alpine & Host shells.' });
  const tabStrip = el('div', { class: 'term-tabs' });
  const hostContainer = el('div', { class: 'term-stack' });
  const emptyPane = el('div', {
    class: 'empty-state',
    style: 'margin:auto;max-width:460px;',
    text: 'No active terminal sessions. Click "+ Alpine" to open an apk-enabled Alpine Linux shell, or "+ Host" for a host shell. Sessions stay alive even when you switch views.',
  });
  hostContainer.appendChild(emptyPane);

  /** @type {Map<number, { meta: any, widget: any, wrap: HTMLElement }>} */
  const sessions = new Map();
  let activeId = null;

  function updateStoreSummary() {
    const list = [...sessions.values()].map((s) => s.meta);
    const active = activeId ? sessions.get(activeId)?.meta : list[0];
    const prev = store.getState().terminal || {};
    store.setState({
      terminal: {
        ...prev,
        sessions: list,
        pty: active || { running: false, id: 0, mode: 'alpine', cols: 100, rows: 28 },
      },
    });
  }

  function renderTabs() {
    clear(tabStrip);
    for (const [id, entry] of sessions.entries()) {
      const m = entry.meta;
      const dot = el('span', { class: `status-dot ${m.running ? 'ok' : 'err'}` });
      const label = el('span', { class: 'mono', text: m.name || `${m.mode}-${id}` });
      const closeBtn = el('button', {
        type: 'button',
        class: 'term-tab-close',
        title: 'Close & terminate session',
        html: icon('x'),
        onClick: async (e) => {
          e.stopPropagation();
          await closeSession(id);
        },
      });
      const tab = el('div', {
        class: `term-tab${id === activeId ? ' active' : ''}`,
        onClick: () => selectSession(id),
      }, [dot, label, closeBtn]);

      contextMenu.bindContextMenu(tab, () => [
        {
          label: 'Rename Session',
          icon: 'code',
          action: async () => {
            const next = window.prompt('Rename terminal session:', m.name || `${m.mode}-${id}`);
            if (next && next.trim()) {
              await drivers.terminal.rename(id, next.trim()).catch(() => {});
              m.name = next.trim();
              renderTabs();
            }
          },
        },
        { label: 'Clear Buffer', icon: 'trash', action: () => entry.widget.reset() },
        { type: 'separator' },
        { label: 'Stop Process', icon: 'stop', disabled: !m.running, action: () => drivers.terminal.stop(id).catch(() => {}) },
        { label: 'Close Tab', icon: 'x', action: () => closeSession(id) },
      ]);
      tabStrip.appendChild(tab);
    }

    tabStrip.appendChild(el('button', {
      type: 'button',
      class: 'btn term-tab-add',
      html: `${icon('plus')}<span>Alpine</span>`,
      title: 'Open new persistent Alpine Linux session',
      onClick: () => startNewSession('alpine'),
    }));
    tabStrip.appendChild(el('button', {
      type: 'button',
      class: 'btn btn-ghost term-tab-add',
      html: `${icon('plus')}<span>Host</span>`,
      title: 'Open new persistent host shell session',
      onClick: () => startNewSession('host'),
    }));
  }

  function selectSession(id) {
    if (!sessions.has(id)) return;
    activeId = id;
    emptyPane.classList.add('hidden');
    for (const [sid, entry] of sessions.entries()) {
      entry.wrap.classList.toggle('active', sid === id);
    }
    renderTabs();
    updateStoreSummary();
    setTimeout(() => {
      const entry = sessions.get(id);
      if (entry) {
        entry.widget.measureAndResize();
        entry.widget.focus();
      }
    }, 20);
  }

  function attachSession(meta) {
    const id = meta.id;
    if (sessions.has(id)) {
      sessions.get(id).meta = { ...sessions.get(id).meta, ...meta };
      renderTabs();
      return sessions.get(id);
    }

    const widget = createTerminalWidget({
      contextMenu,
      onInput: (text) => {
        if (sessions.get(id)?.meta?.running) {
          drivers.terminal.sendText(id, text).catch(() => {});
        }
      },
      onResize: (cols, rows) => {
        if (sessions.get(id)?.meta?.running) {
          drivers.terminal.resize(id, cols, rows).catch(() => {});
        }
      },
      onRestartAlpine: () => startNewSession('alpine'),
    });

    const wrap = el('div', { class: 'term-instance' }, [widget.el]);
    hostContainer.appendChild(wrap);
    emptyPane.classList.add('hidden');

    const entry = { meta: { ...meta }, widget, wrap };
    sessions.set(id, entry);

    drivers.terminal.connectStream(id, {
      since: 0,
      onOutput: (bytes) => widget.writeBytes(bytes),
      onState: (st) => {
        const cur = sessions.get(id);
        if (!cur) return;
        cur.meta = { ...cur.meta, ...st };
        renderTabs();
        updateStoreSummary();
      },
      onClosed: () => removeLocalSession(id),
    });

    renderTabs();
    return entry;
  }

  function removeLocalSession(id) {
    drivers.terminal.closeStream(id);
    const entry = sessions.get(id);
    if (!entry) return;
    entry.widget.destroy();
    entry.wrap.remove();
    sessions.delete(id);
    if (activeId === id) {
      const next = sessions.keys().next().value || null;
      activeId = next;
      if (next) selectSession(next);
      else emptyPane.classList.remove('hidden');
    }
    renderTabs();
    updateStoreSummary();
  }

  async function closeSession(id) {
    await drivers.terminal.close(id).catch(() => {});
    removeLocalSession(id);
  }

  async function startNewSession(mode = 'alpine') {
    try {
      const rect = hostContainer.getBoundingClientRect();
      const cols = Math.max(60, Math.min(200, Math.floor((rect.width - 24) / 7.5) || 100));
      const rows = Math.max(14, Math.min(60, Math.floor((rect.height - 20) / 17) || 28));
      const res = await drivers.terminal.start(mode, cols, rows);
      if (res.alpine) {
        const prev = store.getState().terminal || {};
        store.setState({ terminal: { ...prev, alpine: res.alpine }, alert: null });
      }
      if (res.pty?.id) {
        attachSession(res.pty);
        selectSession(res.pty.id);
      }
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  }

  async function syncSessionsFromServer() {
    try {
      const res = await drivers.terminal.listSessions();
      if (res.alpine) {
        const prev = store.getState().terminal || {};
        store.setState({ terminal: { ...prev, alpine: res.alpine } });
      }
      const list = Array.isArray(res.sessions) ? res.sessions : [];
      const serverIds = new Set(list.map((s) => s.id));
      for (const localId of [...sessions.keys()]) {
        if (!serverIds.has(localId)) removeLocalSession(localId);
      }
      for (const meta of list) attachSession(meta);
      if (!activeId && list.length > 0) selectSession(list[0].id);
      else renderTabs();
      updateStoreSummary();
    } catch { /* ignore */ }
  }

  const quick = (label, cmd) => el('button', {
    type: 'button',
    class: 'btn',
    text: label,
    onClick: () => {
      if (!activeId || !sessions.get(activeId)?.meta?.running) return;
      drivers.terminal.sendText(activeId, `${cmd}\r`).catch(() => {});
      sessions.get(activeId)?.widget.focus();
    },
  });

  const root = el('div', { class: 'term-shell' }, [
    el('div', { class: 'term-banner' }, [
      el('div', { style: 'display:flex;align-items:center;gap:8px;min-width:0;' }, [statusChip, msgEl]),
      el('div', { style: 'display:flex;gap:6px;flex:0 0 auto;' }, [
        el('button', { type: 'button', class: 'btn', text: 'Bootstrap Alpine', onClick: () => commands.run('terminal.bootstrap') }),
        el('button', { type: 'button', class: 'btn', text: 'Sync Packets', onClick: () => commands.run('terminal.syncPackets') }),
      ]),
    ]),
    tabStrip,
    hostContainer,
    el('div', { class: 'term-quickbar' }, [
      el('span', { class: 'muted mono', style: 'font-size:10px;', text: 'Quick:' }),
      quick('nethat-api status', 'nethat-api status'),
      quick('nethat-api packets', 'nethat-api packets 0 10'),
      quick('nethat-api stats', 'nethat-api stats'),
      quick('apk add tools', 'apk add --no-cache curl jq python3 bash'),
      quick('ls /nethat/packets', 'ls -lh /nethat/packets && head -c 400 /nethat/packets/latest.json; echo'),
    ]),
  ]);

  renderTabs();

  store.subscribe((s) => {
    const a = s.terminal?.alpine || {};
    statusChip.textContent = `Alpine: ${a.state || 'unknown'}${a.version ? ` ${a.version}` : ''}`;
    statusChip.className = `chip ${a.state === 'ready' ? 'ok' : a.state === 'error' ? 'err' : a.state === 'bootstrapping' ? 'warn' : ''}`;
    msgEl.textContent = a.error || a.message || `${sessions.size} persistent session${sessions.size === 1 ? '' : 's'} active.`;
  });

  return {
    el: root,
    startNewSession,
    stopActive: () => (activeId ? drivers.terminal.stop(activeId) : Promise.resolve()),
    resetBuffer: () => activeId && sessions.get(activeId)?.widget.reset(),
    getSize: () => (activeId ? sessions.get(activeId)?.widget.getSize() : { cols: 100, rows: 28 }),
    onShow() {
      syncSessionsFromServer();
      setTimeout(() => {
        if (activeId && sessions.get(activeId)) {
          sessions.get(activeId).widget.measureAndResize();
          sessions.get(activeId).widget.focus();
        }
      }, 30);
    },
  };
}
