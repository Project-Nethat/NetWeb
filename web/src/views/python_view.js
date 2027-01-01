/**
 * Multi-Instance Persistent Bedpy Python Scripting Workbench:
 *   - Up to 12 isolated Python namespaces (independent globals, hooks, console)
 *   - All active instances receive every captured packet in parallel
 *   - Preserves editor drafts, hooks & console output across view switches & reloads
 */
import { clear, el } from '../core/dom.js';
import { icon } from '../core/icons.js';

const DEFAULT_SCRIPT = `import nethat

@nethat.on_id(4000)
def on_eapol(pkt):
    nethat.alert(f"EAPOL packet len={pkt.get('length')} summary={pkt.get('summary')}")
`;

export function createPythonView({ store, drivers, contextMenu }) {
  const tabStrip = el('div', { class: 'term-tabs' });
  const editor = el('textarea', { class: 'textarea', style: 'flex:1 1 auto;', spellcheck: 'false' });
  const replInp = el('input', { class: 'input mono', placeholder: 'Python expression or statement…', style: 'flex:1 1 auto;' });
  const outEl = el('pre', { class: 'console-out selectable', text: 'Bedpy output console ready.\n' });
  const editorTitle = el('span', { text: 'Script Editor (bedpy)' });

  /** @type {Map<number, { meta: any, draft: string, consoleText: string }>} */
  const cache = new Map();
  let activeId = null;
  let pollTimer = null;

  function saveDraft() {
    if (activeId && cache.has(activeId)) {
      cache.get(activeId).draft = editor.value;
    }
  }

  editor.addEventListener('input', saveDraft);

  function renderTabs() {
    clear(tabStrip);
    for (const [id, entry] of cache.entries()) {
      const m = entry.meta;
      const dot = el('span', { class: `status-dot ${m.active ? 'ok' : ''}` });
      const label = el('span', { class: 'mono', text: m.name || `py-${id}` });
      const closeBtn = el('button', {
        type: 'button',
        class: 'term-tab-close',
        title: 'Close instance',
        html: icon('x'),
        onClick: async (e) => {
          e.stopPropagation();
          await closeInstance(id);
        },
      });
      const tab = el('div', {
        class: `term-tab${id === activeId ? ' active' : ''}`,
        onClick: () => selectInstance(id),
      }, [dot, label, closeBtn]);

      contextMenu.bindContextMenu(tab, () => [
        {
          label: 'Rename Instance',
          icon: 'code',
          action: async () => {
            const next = window.prompt('Rename Bedpy instance:', m.name || `py-${id}`);
            if (next && next.trim()) {
              await drivers.bedpy.renameInstance(id, next.trim()).catch(() => {});
              m.name = next.trim();
              renderTabs();
            }
          },
        },
        {
          label: 'Clear Console',
          icon: 'trash',
          action: async () => {
            await drivers.bedpy.clearConsole(id).catch(() => {});
            entry.consoleText = '';
            if (activeId === id) outEl.textContent = '';
          },
        },
        { type: 'separator' },
        {
          label: 'Stop Hooks',
          icon: 'stop',
          disabled: !m.active,
          action: async () => {
            await drivers.bedpy.stop(id).catch(() => {});
            m.active = false;
            renderTabs();
          },
        },
        { label: 'Close Instance', icon: 'x', disabled: cache.size <= 1, action: () => closeInstance(id) },
      ]);
      tabStrip.appendChild(tab);
    }

    tabStrip.appendChild(el('button', {
      type: 'button',
      class: 'btn term-tab-add',
      html: `${icon('plus')}<span>Instance</span>`,
      title: 'Create isolated persistent Python instance',
      onClick: createNewInstance,
    }));
  }

  function renderConsoleLines(lines) {
    return lines.map((l) => l.text || '').join('\n') + (lines.length ? '\n' : '');
  }

  async function selectInstance(id) {
    saveDraft();
    if (!cache.has(id)) return;
    activeId = id;
    const entry = cache.get(id);
    editor.value = entry.draft;
    outEl.textContent = entry.consoleText || '';
    editorTitle.textContent = `Script Editor — ${entry.meta.name || `py-${id}`} (${entry.meta.filename || 'script.py'})`;
    renderTabs();
    await refreshInstance(id, !entry.draft);
  }

  async function refreshInstance(id, includeScript = false) {
    try {
      const res = await drivers.bedpy.getState(id, 0, includeScript);
      if (!res || !res.id) return;
      const entry = cache.get(res.id) || { meta: res, draft: DEFAULT_SCRIPT, consoleText: '' };
      entry.meta = { id: res.id, name: res.name, filename: res.filename, active: res.active };
      if (includeScript && typeof res.script === 'string' && res.script.length > 0) {
        entry.draft = res.script;
        if (activeId === res.id) editor.value = res.script;
      }
      if (Array.isArray(res.console)) {
        entry.consoleText = renderConsoleLines(res.console);
        if (activeId === res.id) outEl.textContent = entry.consoleText;
      }
      cache.set(res.id, entry);
      if (Array.isArray(res.instances)) syncInstanceList(res.instances);
      renderTabs();
    } catch { /* ignore */ }
  }

  function syncInstanceList(list) {
    const ids = new Set(list.map((x) => x.id));
    for (const localId of [...cache.keys()]) {
      if (!ids.has(localId)) cache.delete(localId);
    }
    for (const info of list) {
      if (cache.has(info.id)) {
        cache.get(info.id).meta = { ...cache.get(info.id).meta, ...info };
      } else {
        cache.set(info.id, { meta: { ...info }, draft: DEFAULT_SCRIPT, consoleText: '' });
      }
    }
  }

  async function syncAllInstances() {
    try {
      const res = await drivers.bedpy.listInstances();
      const list = Array.isArray(res.instances) ? res.instances : [];
      syncInstanceList(list);
      if (!activeId || !cache.has(activeId)) {
        const first = list[0]?.id;
        if (first) await selectInstance(first);
      } else {
        await refreshInstance(activeId, false);
      }
      renderTabs();
    } catch { /* ignore */ }
  }

  async function createNewInstance() {
    try {
      const res = await drivers.bedpy.createInstance('');
      if (res.state?.id) {
        syncInstanceList(res.state.instances || []);
        await selectInstance(res.state.id);
      }
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  }

  async function closeInstance(id) {
    if (cache.size <= 1) return;
    await drivers.bedpy.closeInstance(id).catch(() => {});
    cache.delete(id);
    if (activeId === id) {
      const next = cache.keys().next().value || null;
      activeId = null;
      if (next) await selectInstance(next);
    }
    renderTabs();
  }

  const runBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
    text: 'Load Script',
    onClick: async () => {
      if (!activeId) return;
      saveDraft();
      const entry = cache.get(activeId);
      try {
        const res = await drivers.bedpy.loadScript(activeId, entry?.meta?.filename || 'script.py', editor.value);
        if (res.state) {
          entry.meta.active = !!res.state.active;
          entry.consoleText = renderConsoleLines(res.state.console || []);
          outEl.textContent = entry.consoleText;
          renderTabs();
        }
        store.setState({ alert: { kind: 'ok', text: `Loaded hooks in '${entry?.meta?.name || activeId}'.` } });
      } catch (err) {
        store.setState({ alert: { kind: 'err', text: err.message } });
        await refreshInstance(activeId, false);
      }
    },
  });

  const stopBtn = el('button', {
    type: 'button',
    class: 'btn btn-danger',
    text: 'Stop',
    onClick: async () => {
      if (!activeId) return;
      const res = await drivers.bedpy.stop(activeId).catch(() => null);
      if (res && cache.has(activeId)) {
        cache.get(activeId).meta.active = false;
        cache.get(activeId).consoleText = renderConsoleLines(res.console || []);
        outEl.textContent = cache.get(activeId).consoleText;
        renderTabs();
      }
    },
  });

  const execCurrent = async () => {
    const code = replInp.value.trim();
    if (!code || !activeId) return;
    try {
      const res = await drivers.bedpy.exec(activeId, code);
      const lines = res.state?.console || [];
      const text = renderConsoleLines(lines);
      if (cache.has(activeId)) cache.get(activeId).consoleText = text;
      outEl.textContent = text;
      replInp.value = '';
    } catch (err) {
      outEl.textContent += `! ${err.message}\n`;
    }
  };
  replInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      execCurrent();
    }
  });
  const execBtn = el('button', { type: 'button', class: 'btn', text: 'Exec', onClick: execCurrent });

  const root = el('div', { class: 'split-v' }, [
    tabStrip,
    el('div', { class: 'split-h', style: 'grid-template-columns:1.1fr 1fr;' }, [
      el('div', { class: 'pane border-right' }, [
        el('div', { class: 'pane-header' }, [editorTitle, el('div', { style: 'display:flex;gap:4px;' }, [runBtn, stopBtn])]),
        editor,
      ]),
      el('div', { class: 'pane' }, [
        el('div', { class: 'pane-header', text: 'Console Output' }),
        el('div', { class: 'pane-scroll' }, [outEl]),
        el('div', { class: 'pane-toolbar border-top' }, [replInp, execBtn]),
      ]),
    ]),
  ]);

  return {
    el: root,
    onShow() {
      syncAllInstances();
      if (!pollTimer) {
        pollTimer = setInterval(() => {
          if (activeId) refreshInstance(activeId, false);
        }, 1500);
      }
    },
    onHide() {
      saveDraft();
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    },
  };
}
