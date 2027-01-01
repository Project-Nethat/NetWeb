/**
 * Interactive Hierarchical Protocol Schema Picker Modal.
 * Lets users browse protocols by interface/layer tree with search and
 * beginner-friendly short & long explanations for EVERY hierarchy level and frame.
 */
import { clear, el } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { getHierarchyDoc } from '../config/protocol_hierarchy.js';

function buildTree(schemas, query) {
  const q = (query || '').trim().toLowerCase();
  const root = { name: 'Root', path: '', children: new Map(), items: [] };

  for (const sc of schemas) {
    const hay = `${sc.bedcode_id} ${sc.name} ${sc.layer} ${sc.category} ${sc.short_desc} ${sc.long_desc}`.toLowerCase();
    if (q && !hay.includes(q)) continue;

    const parts = (sc.category || 'Other').split('/').filter(Boolean);
    let node = root;
    let curPath = '';
    for (const part of parts) {
      curPath = curPath ? `${curPath}/${part}` : part;
      if (!node.children.has(part)) {
        node.children.set(part, { name: part, path: curPath, children: new Map(), items: [] });
      }
      node = node.children.get(part);
    }
    node.items.push(sc);
  }
  return root;
}

export function openSchemaPicker({ schemas, selectedId, onSelect }) {
  let focusedSchema = schemas.find((s) => s.bedcode_id === Number(selectedId)) || schemas[0] || null;
  let focusedCategory = focusedSchema?.category || '';

  const searchInp = el('input', {
    class: 'input',
    placeholder: 'Search by ID (5010), name (Beacon), or purpose (password, ping, printer)…',
    style: 'width:100%;',
  });
  const treePane = el('div', { class: 'pane-scroll', style: 'padding:6px;' });
  const detailPane = el('div', { class: 'pane-scroll', style: 'padding:14px;' });
  const useBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
    text: 'Use Selected Packet',
    onClick: () => {
      if (focusedSchema) {
        onSelect?.(focusedSchema);
        close();
      }
    },
  });

  function renderDetails() {
    clear(detailPane);
    const catPath = focusedSchema ? (focusedSchema.category || '') : focusedCategory;
    if (catPath) {
      const crumbs = [];
      const parts = catPath.split('/').filter(Boolean);
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        const doc = getHierarchyDoc(acc);
        crumbs.push(el('div', { class: 'picker-crumb-card' }, [
          el('div', { class: 'picker-crumb-path', text: acc.replaceAll('/', ' › ') }),
          el('div', { style: 'font-weight:500;color:var(--text-primary);', text: doc.short }),
          doc.long ? el('div', { class: 'muted', style: 'margin-top:2px;font-size:11px;', text: doc.long }) : null,
        ]));
      }
      detailPane.appendChild(el('div', { class: 'picker-section-title', text: 'Layer Hierarchy & Why It Exists' }));
      crumbs.forEach((c) => detailPane.appendChild(c));
    }

    if (focusedSchema) {
      detailPane.appendChild(el('div', { class: 'picker-section-title', style: 'margin-top:12px;', text: 'Selected Packet Frame' }));
      detailPane.appendChild(el('div', { class: 'picker-frame-card' }, [
        el('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
          el('span', { class: 'chip info', text: `ID ${focusedSchema.bedcode_id}` }),
          el('strong', { style: 'font-size:14px;', text: focusedSchema.name }),
          el('span', { class: 'chip', text: `${focusedSchema.endian}-endian` }),
          el('span', { class: 'chip', text: `${focusedSchema.field_count} fields` }),
        ]),
        el('div', { style: 'margin-top:8px;font-weight:500;color:var(--text-primary);', text: focusedSchema.short_desc || focusedSchema.layer }),
        focusedSchema.long_desc
          ? el('div', { style: 'margin-top:6px;color:var(--text-stone);line-height:1.5;', text: focusedSchema.long_desc })
          : null,
        el('div', { class: 'mono muted', style: 'margin-top:10px;font-size:10px;', text: `Source: ${focusedSchema.file}` }),
      ]));
    }
    useBtn.disabled = !focusedSchema;
  }

  function renderBranch(node, depth = 0) {
    const frag = document.createDocumentFragment();
    const sortedDirs = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const dir of sortedDirs) {
      const doc = getHierarchyDoc(dir.path);
      const kids = el('div', { class: 'picker-children' });
      const head = el('div', {
        class: `picker-dir${!focusedSchema && focusedCategory === dir.path ? ' active' : ''}`,
        style: `padding-left:${depth * 12 + 6}px;`,
        onClick: () => {
          focusedCategory = dir.path;
          focusedSchema = null;
          kids.classList.toggle('hidden');
          renderDetails();
        },
      }, [
        el('span', { class: 'mono muted', text: '▾' }),
        el('strong', { text: dir.name }),
        el('span', { class: 'picker-dir-short', text: doc.short }),
      ]);
      kids.appendChild(renderBranch(dir, depth + 1));
      frag.appendChild(head);
      frag.appendChild(kids);
    }

    const sortedItems = [...node.items].sort((a, b) => a.bedcode_id - b.bedcode_id);
    for (const sc of sortedItems) {
      const row = el('div', {
        class: `picker-leaf${focusedSchema?.bedcode_id === sc.bedcode_id ? ' active' : ''}`,
        style: `padding-left:${depth * 12 + 12}px;`,
        onClick: () => {
          focusedSchema = sc;
          focusedCategory = sc.category || '';
          renderTree();
          renderDetails();
        },
        onDblclick: () => {
          onSelect?.(sc);
          close();
        },
      }, [
        el('span', { class: 'chip info', text: String(sc.bedcode_id) }),
        el('span', { style: 'font-weight:500;', text: sc.name }),
        el('span', { class: 'picker-leaf-short', text: sc.short_desc || '' }),
      ]);
      frag.appendChild(row);
    }
    return frag;
  }

  function renderTree() {
    clear(treePane);
    const tree = buildTree(schemas, searchInp.value);
    if (tree.children.size === 0 && tree.items.length === 0) {
      treePane.appendChild(el('div', { class: 'empty-state', text: 'No protocols match your search.' }));
      return;
    }
    treePane.appendChild(renderBranch(tree, 0));
  }

  searchInp.addEventListener('input', renderTree);

  const close = () => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  };

  const dialog = el('div', {
    class: 'modal-dialog',
    style: 'width:min(880px, 95vw);height:min(620px, 86vh);',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Choose Packet Format',
    onClick: (e) => e.stopPropagation(),
  }, [
    el('div', { class: 'modal-header' }, [
      el('span', { text: 'Choose Packet Format (.bedins Protocol Hierarchy)' }),
      el('button', { type: 'button', class: 'btn btn-ghost btn-icon', html: icon('x'), onClick: close }),
    ]),
    el('div', { class: 'pane-toolbar' }, [searchInp]),
    el('div', { class: 'split-h', style: 'flex:1 1 auto;grid-template-columns:1.15fr 1fr;' }, [
      el('div', { class: 'pane border-right' }, [
        el('div', { class: 'pane-header', text: 'Interface & Protocol Tree' }),
        treePane,
      ]),
      el('div', { class: 'pane' }, [
        el('div', { class: 'pane-header', text: 'Beginner Guide & Frame Info' }),
        detailPane,
      ]),
    ]),
    el('div', { class: 'modal-footer', style: 'padding:10px 14px;background:var(--surface-panel);' }, [
      el('button', { type: 'button', class: 'btn', text: 'Cancel', onClick: close }),
      useBtn,
    ]),
  ]);

  const backdrop = el('div', { class: 'modal-backdrop', onClick: close }, [dialog]);
  document.body.appendChild(backdrop);
  document.addEventListener('keydown', onKey);
  renderTree();
  renderDetails();
  searchInp.focus();
}
