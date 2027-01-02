/**
 * Hierarchical & Interactive BPF Filter Preset Picker Modal.
 * Supports nested categories, search, and interactive `{param}` value prompts.
 */
import { clear, el } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { createMacInput } from '../core/mac_picker.js';
import { FILTER_PRESET_TREE } from '../config/filter_presets.js';

export function openFilterPresetPicker({ currentFilter = '', store = null, contextMenu = null, commands = null, onApply }) {
  const searchInp = el('input', {
    class: 'input',
    placeholder: 'Search presets (e.g. beacon, syn, dns, bssid, cidr)…',
    style: 'width:100%;',
  });
  const treePane = el('div', { class: 'pane-scroll', style: 'padding:8px;' });
  const detailPane = el('div', { class: 'pane-scroll', style: 'padding:12px;' });
  const errEl = el('div', { class: 'modal-error hidden' });
  const applyBtn = el('button', { type: 'button', class: 'btn btn-primary', text: 'Apply Filter' });

  let selectedPreset = null;
  let paramValues = {};
  const expanded = new Set(['wifi', 'wifi-mgmt', 'ip', 'ip-v4']);

  function buildExpr(preset) {
    if (!preset) return '';
    let expr = preset.template;
    for (const p of preset.params || []) {
      const val = (paramValues[p.key] ?? p.default ?? '').trim();
      expr = expr.replaceAll(`{${p.key}}`, val || `<${p.key}>`);
    }
    return expr;
  }

  function renderDetail() {
    clear(detailPane);
    errEl.classList.add('hidden');
    if (!selectedPreset) {
      detailPane.appendChild(el('div', { class: 'empty-state', text: 'Choose a preset on the left to configure and apply its BPF filter.' }));
      applyBtn.disabled = true;
      return;
    }

    detailPane.appendChild(el('h3', { style: 'margin:0 0 4px 0;font-size:13.5px;', text: selectedPreset.label }));
    detailPane.appendChild(el('div', { class: 'muted', style: 'font-size:11.5px;margin-bottom:10px;', text: selectedPreset.desc || '' }));

    const previewPre = el('pre', {
      class: 'console-out selectable mono',
      style: 'margin-top:8px;padding:8px;',
      text: buildExpr(selectedPreset),
    });

    if (selectedPreset.params?.length) {
      for (const p of selectedPreset.params) {
        if (paramValues[p.key] === undefined) paramValues[p.key] = p.default || '';
        const isMacParam = (p.key === 'mac' || p.key === 'bssid');
        let ctrlEl;
        let inputEl;
        if (isMacParam && store) {
          const mc = createMacInput({
            value: paramValues[p.key],
            placeholder: p.placeholder || 'aa:bb:cc:dd:ee:ff',
            store,
            contextMenu,
            commands,
            onChange: (v) => {
              paramValues[p.key] = v;
              previewPre.textContent = buildExpr(selectedPreset);
              errEl.classList.add('hidden');
            },
          });
          ctrlEl = mc.el;
          inputEl = mc.input;
        } else {
          inputEl = el('input', {
            class: 'input mono',
            value: paramValues[p.key],
            placeholder: p.placeholder || '',
            style: 'width:100%;',
          });
          inputEl.addEventListener('input', () => {
            paramValues[p.key] = inputEl.value;
            previewPre.textContent = buildExpr(selectedPreset);
            errEl.classList.add('hidden');
          });
          ctrlEl = inputEl;
        }
        inputEl.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            applyBtn.click();
          }
        });
        detailPane.appendChild(el('div', { class: 'field', style: 'margin-bottom:8px;' }, [
          el('label', { text: p.label }),
          ctrlEl,
        ]));
      }
    }

    detailPane.appendChild(el('div', { class: 'muted', style: 'font-size:10.5px;margin-top:6px;', text: 'Generated BPF expression:' }));
    detailPane.appendChild(previewPre);
    applyBtn.disabled = false;
  }

  function matchesQuery(preset, q) {
    if (!q) return true;
    const hay = `${preset.label} ${preset.desc || ''} ${preset.template}`.toLowerCase();
    return hay.includes(q);
  }

  function renderTree() {
    clear(treePane);
    const q = searchInp.value.trim().toLowerCase();

    const renderGroup = (node, depth = 0) => {
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const presets = (node.presets || []).filter((p) => matchesQuery(p, q));

      if (q && !hasChildren && presets.length === 0) return null;
      if (q && hasChildren) {
        const kidEls = node.children.map((c) => renderGroup(c, depth + 1)).filter(Boolean);
        if (kidEls.length === 0 && presets.length === 0) return null;
        const wrap = el('div', { style: `margin-left:${depth * 10}px;` }, [
          el('div', { class: 'picker-dir' }, [el('strong', { text: node.label })]),
          ...kidEls,
        ]);
        return wrap;
      }

      const isOpen = q || expanded.has(node.id);
      const header = el('div', {
        class: 'picker-dir',
        style: `margin-left:${depth * 10}px;`,
        onClick: () => {
          if (expanded.has(node.id)) expanded.delete(node.id);
          else expanded.add(node.id);
          renderTree();
        },
      }, [
        el('span', { class: 'mono', text: isOpen ? '▾' : '▸' }),
        el('strong', { text: node.label }),
      ]);

      const box = el('div', {}, [header]);
      if (isOpen) {
        if (hasChildren) {
          for (const ch of node.children) {
            const cEl = renderGroup(ch, depth + 1);
            if (cEl) box.appendChild(cEl);
          }
        }
        for (const pr of presets) {
          const isSel = selectedPreset?.id === pr.id;
          const row = el('div', {
            class: `picker-leaf${isSel ? ' active' : ''}`,
            style: `margin-left:${(depth + 1) * 12}px;`,
            onClick: () => {
              selectedPreset = pr;
              paramValues = {};
              renderTree();
              renderDetail();
            },
          }, [
            el('span', { text: pr.label }),
            pr.params?.length ? el('span', { class: 'chip info', style: 'margin-left:auto;font-size:9.5px;', text: 'interactive' }) : null,
          ]);
          box.appendChild(row);
        }
      }
      return box;
    };

    for (const rootCat of FILTER_PRESET_TREE) {
      const node = renderGroup(rootCat, 0);
      if (node) treePane.appendChild(node);
    }
  }

  const close = () => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  };

  applyBtn.addEventListener('click', () => {
    if (!selectedPreset) return;
    for (const p of selectedPreset.params || []) {
      const v = (paramValues[p.key] ?? p.default ?? '').trim();
      if (!v) {
        errEl.textContent = `Please enter a value for "${p.label}".`;
        errEl.classList.remove('hidden');
        return;
      }
    }
    const expr = buildExpr(selectedPreset);
    close();
    onApply?.(expr);
  });

  searchInp.addEventListener('input', renderTree);
  renderTree();
  renderDetail();

  const dialog = el('div', {
    class: 'modal-dialog',
    style: 'width:min(780px,94vw);',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Interactive Filter Presets',
    onClick: (e) => e.stopPropagation(),
  }, [
    el('div', { class: 'modal-header' }, [
      el('span', { text: 'Interactive BPF Filter Presets' }),
      el('button', { type: 'button', class: 'btn btn-ghost btn-icon', html: icon('x'), onClick: close }),
    ]),
    el('div', { style: 'padding:8px 12px;border-bottom:1px solid var(--border);' }, [
      searchInp,
      currentFilter ? el('div', { class: 'muted mono', style: 'font-size:10.5px;margin-top:4px;', text: `Current: ${currentFilter}` }) : null,
    ]),
    el('div', { class: 'split-h', style: 'height:340px;grid-template-columns:1fr 1.05fr;' }, [
      el('div', { class: 'pane border-right' }, [treePane]),
      el('div', { class: 'pane' }, [detailPane]),
    ]),
    errEl,
    el('div', { class: 'modal-footer' }, [
      el('button', { type: 'button', class: 'btn', text: 'Clear Filter', onClick: () => { close(); onApply?.(''); } }),
      el('button', { type: 'button', class: 'btn', text: 'Cancel', onClick: close }),
      applyBtn,
    ]),
  ]);

  const backdrop = el('div', { class: 'modal-backdrop', onClick: close }, [dialog]);
  document.body.appendChild(backdrop);
  document.addEventListener('keydown', onKey);
  searchInp.focus();
}
