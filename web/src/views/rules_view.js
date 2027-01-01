/**
 * Hierarchical & Interactive .bedins Rules Library Workbench view.
 * Organizes rules into a nested folder tree matching their file paths,
 * with search, expandable folders, and an interactive rule inspector.
 */
import { clear, el } from '../core/dom.js';

export function createRulesView({ store, drivers, commands }) {
  const pathInp = el('input', { class: 'input mono', value: 'bedins_lib', style: 'flex:1 1 240px;' });
  const searchInp = el('input', { class: 'input', placeholder: 'Filter rules by protocol, ID, path, or condition…', style: 'flex:1 1 220px;' });
  const loadBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
    text: 'Load Path',
    onClick: async () => {
      try {
        await drivers.rules.loadPath(pathInp.value.trim());
        store.setState({ alert: { kind: 'ok', text: `Loaded .bedins rules from ${pathInp.value.trim()}` } });
        commands.run('app.refreshAll');
      } catch (err) {
        store.setState({ alert: { kind: 'err', text: err.message } });
      }
    },
  });

  const meta = el('span', { class: 'mono muted', text: '0 files · 0 rules' });
  const treePane = el('div', { class: 'pane-scroll', style: 'padding:8px;' });
  const detailPane = el('div', { class: 'pane-scroll', style: 'padding:14px;' });

  const expanded = new Set(['bedins_lib', 'bedins_lib/WiFi', 'bedins_lib/Ethernet', 'bedins_lib/IP']);
  let selectedEntry = null;

  function buildPathTree(entries) {
    const root = { name: 'bedins_lib', path: 'bedins_lib', dirs: new Map(), files: new Map() };
    for (const e of entries) {
      const fullPath = String(e.file || 'other.bedins');
      const parts = fullPath.split('/').filter(Boolean);
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        if (i === 0 && seg === 'bedins_lib') continue;
        const subPath = `${node.path}/${seg}`;
        if (!node.dirs.has(seg)) {
          node.dirs.set(seg, { name: seg, path: subPath, dirs: new Map(), files: new Map() });
        }
        node = node.dirs.get(seg);
      }
      const fname = parts[parts.length - 1] || 'unknown.bedins';
      if (!node.files.has(fname)) node.files.set(fname, []);
      node.files.get(fname).push(e);
    }
    return root;
  }

  function renderDetail() {
    clear(detailPane);
    if (!selectedEntry) {
      detailPane.appendChild(el('div', { class: 'empty-state', text: 'Select any rule in the nested library tree to inspect its dispatch condition and metadata.' }));
      return;
    }
    const e = selectedEntry;
    detailPane.appendChild(el('div', { style: 'display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;' }, [
      el('h3', { style: 'margin:0;font-size:15px;', text: e.protocol || 'Protocol' }),
      e.bedcode_id ? el('span', { class: 'chip info', text: `bedcode-id ${e.bedcode_id}` }) : null,
    ]));
    detailPane.appendChild(el('div', { class: 'builder-section' }, [
      el('div', { class: 'builder-section-title', text: 'Dispatch Rule' }),
      el('div', { class: 'builder-field-row' }, [
        el('strong', { text: 'Source File' }),
        el('span', { class: 'mono selectable', text: e.file || '—' }),
      ]),
      el('div', { class: 'builder-field-row' }, [
        el('strong', { text: 'Condition' }),
        el('span', { class: 'chip mono selectable', text: e.condition || '(always)' }),
      ]),
      el('div', { class: 'builder-field-row' }, [
        el('strong', { text: 'Numeric ID' }),
        el('span', { class: 'mono', text: e.bedcode_id ? String(e.bedcode_id) : '—' }),
      ]),
    ]));
  }

  function renderTree() {
    clear(treePane);
    const r = store.getState().rules || {};
    const entries = r.entries || [];
    const q = searchInp.value.trim().toLowerCase();
    const filtered = q
      ? entries.filter((e) => `${e.bedcode_id || ''} ${e.protocol || ''} ${e.condition || ''} ${e.file || ''}`.toLowerCase().includes(q))
      : entries;

    meta.textContent = `${r.file_count || 0} files · ${filtered.length}/${r.index_count || entries.length} rules`;
    if (filtered.length === 0) {
      treePane.appendChild(el('div', { class: 'empty-state', text: 'No matching .bedins rules found.' }));
      return;
    }

    const rootNode = buildPathTree(filtered);

    const renderDir = (dir, depth = 0) => {
      const isOpen = q || expanded.has(dir.path);
      const wrap = el('div', { style: `margin-left:${depth * 12}px;` });
      const hdr = el('div', {
        class: 'picker-dir',
        onClick: () => {
          if (expanded.has(dir.path)) expanded.delete(dir.path);
          else expanded.add(dir.path);
          renderTree();
        },
      }, [
        el('span', { class: 'mono', text: isOpen ? '▾' : '▸' }),
        el('strong', { text: dir.name }),
      ]);
      wrap.appendChild(hdr);

      if (isOpen) {
        for (const sub of [...dir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
          wrap.appendChild(renderDir(sub, depth + 1));
        }
        for (const [fname, rules] of [...dir.files.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
          const filePath = `${dir.path}/${fname}`;
          const fOpen = q || expanded.has(filePath);
          const fHdr = el('div', {
            class: 'picker-dir',
            style: `margin-left:${(depth + 1) * 12}px;color:var(--text-primary);`,
            onClick: () => {
              if (expanded.has(filePath)) expanded.delete(filePath);
              else expanded.add(filePath);
              renderTree();
            },
          }, [
            el('span', { class: 'mono', text: fOpen ? '▾' : '▸' }),
            el('span', { class: 'mono', text: fname }),
            el('span', { class: 'chip', style: 'margin-left:auto;font-size:9.5px;', text: `${rules.length}` }),
          ]);
          wrap.appendChild(fHdr);

          if (fOpen) {
            for (const rule of rules) {
              const isSel = selectedEntry === rule;
              wrap.appendChild(el('div', {
                class: `picker-leaf${isSel ? ' active' : ''}`,
                style: `margin-left:${(depth + 2) * 12}px;`,
                onClick: () => {
                  selectedEntry = rule;
                  renderTree();
                  renderDetail();
                },
              }, [
                el('span', { class: 'chip info', style: 'font-size:10px;', text: rule.bedcode_id ? String(rule.bedcode_id) : '—' }),
                el('strong', { text: rule.protocol || 'Rule' }),
                el('span', { class: 'mono muted', style: 'margin-left:auto;font-size:10.5px;', text: rule.condition || '' }),
              ]));
            }
          }
        }
      }
      return wrap;
    };

    treePane.appendChild(renderDir(rootNode, 0));
  }

  searchInp.addEventListener('input', renderTree);
  store.subscribe(renderTree);
  renderDetail();

  const root = el('div', { class: 'split-v' }, [
    el('div', { class: 'pane-toolbar' }, [
      el('label', { text: 'Rules Path' }), pathInp, loadBtn,
      el('label', { text: 'Search' }), searchInp,
      meta,
    ]),
    el('div', { class: 'split-h', style: 'flex:1 1 auto;grid-template-columns:1.35fr 0.95fr;' }, [
      el('div', { class: 'pane border-right' }, [
        el('div', { class: 'pane-header', text: 'Hierarchical .bedins Library Tree' }),
        treePane,
      ]),
      el('div', { class: 'pane' }, [
        el('div', { class: 'pane-header', text: 'Rule Inspector' }),
        detailPane,
      ]),
    ]),
  ]);

  return { el: root };
}
