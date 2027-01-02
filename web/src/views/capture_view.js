/** Capture Workbench view: source/filter bar, dense packet table, protocol tree & byte dump. */
import { clear, el, escapeHtml } from '../core/dom.js';
import { formatTimeUs, hexToBytes } from '../core/format.js';
import { icon } from '../core/icons.js';
import { identifyTrailIdFromPacket } from '../core/packet_to_builder.js';
import { collectTranslatablePacketItems, isLikelyHexString, translateBytes } from '../core/translate_data.js';
import { openFilterPresetPicker } from './filter_picker.js';
import { openTranslateModal } from './translate_modal.js';

export function createCaptureView({ store, drivers, commands, contextMenu }) {
  const modeSel = el('select', { class: 'select' }, [
    el('option', { value: 'live', text: 'Live Interface' }),
    el('option', { value: 'file', text: '.pcap File' }),
  ]);
  const ifaceSel = el('select', { class: 'select', style: 'min-width:140px;' });
  const fileInp = el('input', { class: 'input hidden', placeholder: '/path/to/capture.pcap', style: 'min-width:200px;' });
  const presetBtn = el('button', {
    type: 'button',
    class: 'btn',
    html: `${icon('filter')}<span>Filter Presets…</span>${icon('chevD')}`,
    onClick: () => openFilterPresetPicker({
      currentFilter: filterInp.value.trim(),
      store,
      contextMenu,
      commands,
      onApply: (expr) => {
        filterInp.value = expr;
        applyCurrentFilter();
      },
    }),
  });
  const filterInp = el('input', { class: 'input mono', placeholder: 'BPF filter (e.g. tcp port 443)', style: 'flex:1 1 200px;min-width:160px;' });
  async function applyCurrentFilter() {
    const expr = filterInp.value.trim();
    try {
      const res = await drivers.capture.applyFilter(expr);
      const filtered = Array.isArray(res.packets) ? res.packets : store.getState().packets;
      const curSelId = store.getState().selectedPacket?.id || 0;
      const stillPresent = filtered.find((p) => p.id === curSelId) || null;
      store.setState({
        packets: filtered,
        selectedPacket: stillPresent,
        stats: res.stats || store.getState().stats,
        capture: res.status || store.getState().capture,
        alert: {
          kind: 'ok',
          text: expr
            ? `Filter applied: ${expr} (${filtered.length} matching packet${filtered.length === 1 ? '' : 's'})`
            : `Filter cleared (${filtered.length} packet${filtered.length === 1 ? '' : 's'})`,
        },
      });
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  }

  filterInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyCurrentFilter();
    }
  });

  const applyBtn = el('button', {
    type: 'button',
    class: 'btn',
    text: 'Apply',
    onClick: applyCurrentFilter,
  });

  modeSel.addEventListener('change', () => {
    const isFile = modeSel.value === 'file';
    ifaceSel.classList.toggle('hidden', isFile);
    fileInp.classList.toggle('hidden', !isFile);
  });

  const toolbar = el('div', { class: 'pane-toolbar' }, [
    el('label', { text: 'Source' }), modeSel, ifaceSel, fileInp,
    presetBtn,
    el('label', { text: 'BPF' }), filterInp, applyBtn,
  ]);

  const PAGE_SIZE = 50;
  let pageMode = 'live'; // 'live' (tail) or 'paged' (disk/history offset)
  let pageOffset = 0;
  let pagedRows = [];

  const prevPageBtn = el('button', { type: 'button', class: 'btn', style: 'padding:1px 6px;font-size:10.5px;', text: '◀ Prev 50' });
  const nextPageBtn = el('button', { type: 'button', class: 'btn', style: 'padding:1px 6px;font-size:10.5px;', text: 'Next 50 ▶' });
  const liveTailBtn = el('button', { type: 'button', class: 'btn btn-primary', style: 'padding:1px 6px;font-size:10.5px;', text: 'Live Tail' });

  const tableBody = el('tbody');
  const tableCount = el('span', { class: 'mono muted', text: '0 rows' });
  const treeEl = el('div', { class: 'tree-root' }, [el('div', { class: 'empty-state', text: 'Select a packet to inspect its protocol tree.' })]);
  const dumpEl = el('div', { class: 'hexdump' }, [el('div', { class: 'empty-state', text: 'Raw frame bytes appear here.' })]);
  const inspectorTitle = el('span', { text: 'Protocol Tree (.trs)' });
  const dumpTitle = el('span', { text: 'Frame Bytes (Hex)' });

  let hlStart = -1;
  let hlEnd = -1;

  function renderDump(pkt, fmt) {
    clear(dumpEl);
    dumpTitle.textContent = `Frame Bytes (${(fmt || 'hex').toUpperCase()})`;
    if (!pkt) {
      dumpEl.appendChild(el('div', { class: 'empty-state', text: 'Select a packet to view raw bytes.' }));
      return;
    }
    const bytes = hexToBytes(pkt.hex || pkt.raw_hex || '');
    if (bytes.length === 0) {
      dumpEl.appendChild(el('div', { class: 'empty-state', text: 'No raw byte preview available.' }));
      return;
    }
    const perLine = fmt === 'bin' ? 6 : 16;
    const lines = [];
    for (let off = 0; off < bytes.length; off += perLine) {
      const offStr = off.toString(16).padStart(4, '0');
      let mid = '';
      let asc = '';
      for (let i = 0; i < perLine; i++) {
        const idx = off + i;
        if (idx >= bytes.length) {
          mid += fmt === 'bin' ? '         ' : '   ';
          asc += ' ';
          continue;
        }
        const b = bytes[idx];
        const inHl = hlStart >= 0 && idx >= hlStart && idx < hlEnd;
        const tok = fmt === 'bin'
          ? b.toString(2).padStart(8, '0')
          : fmt === 'ascii'
            ? (b >= 32 && b < 127 ? escapeHtml(String.fromCharCode(b)) : '.')
            : b.toString(16).padStart(2, '0');
        mid += inHl ? `<span class="hex-byte hl">${tok}</span> ` : `<span class="hex-byte">${tok}</span> `;
        asc += b >= 32 && b < 127 ? escapeHtml(String.fromCharCode(b)) : '.';
      }
      lines.push(`<div class="hex-line"><span class="hex-off">${offStr}</span><span>${mid}</span><span class="muted">${fmt === 'ascii' ? '' : asc}</span></div>`);
    }
    dumpEl.innerHTML = lines.join('');
  }

  function buildTreeNode(node) {
    const kids = el('div', { class: 'tree-children' });
    const header = el('div', { class: 'tree-row' }, [
      el('span', { class: 'mono', text: '▾' }),
      el('strong', { text: node.name || node.layer || 'Node' }),
      node.bedcode_id ? el('span', { class: 'chip info', text: `ID ${node.bedcode_id}` }) : null,
      el('span', { class: 'tree-off', text: `@${node.offset || 0}:${node.length || 0}` }),
    ]);
    header.addEventListener('click', () => kids.classList.toggle('hidden'));
    header.addEventListener('mouseenter', () => {
      hlStart = node.offset ?? -1;
      hlEnd = hlStart >= 0 ? hlStart + (node.length || 0) : -1;
      renderDump(store.getState().selectedPacket, store.getState().dumpFormat);
    });

    const fields = node.fields || [];
    for (let fi = 0; fi < fields.length; fi++) {
      const f = fields[fi];
      let ieHint = '';
      for (let prev = fi - 1; prev >= 0; prev--) {
        if (fields[prev].key === 'ie_tag') {
          ieHint = String(fields[prev].value || '');
          break;
        }
      }
      const frow = el('div', { class: 'tree-row' }, [
        el('span', { class: 'tree-key', text: `${f.label || f.key}:` }),
        el('span', { class: 'tree-val', text: String(f.value ?? '') }),
        el('span', { class: 'tree-off', text: `@${f.offset || 0}:${f.length || 0}` }),
      ]);
      frow.addEventListener('mouseenter', () => {
        hlStart = f.offset ?? -1;
        hlEnd = hlStart >= 0 ? hlStart + (f.length || 0) : -1;
        renderDump(store.getState().selectedPacket, store.getState().dumpFormat);
      });
      contextMenu.bindContextMenu(frow, () => {
        const pkt = store.getState().selectedPacket;
        const pktBytes = hexToBytes(pkt?.hex || pkt?.raw_hex || '');
        const fOff = Number(f.offset || 0);
        const fLen = Number(f.length || 0);
        const valStr = String(f.value ?? '');
        let fieldBytes = null;
        if (isLikelyHexString(valStr)) {
          fieldBytes = hexToBytes(valStr);
        } else if (fLen > 0 && fOff >= 0 && fOff + fLen <= pktBytes.length) {
          fieldBytes = pktBytes.slice(fOff, fOff + fLen);
        }
        const hexStr = fieldBytes
          ? Array.from(fieldBytes, (b) => b.toString(16).padStart(2, '0')).join(' ')
          : '';
        return [
          {
            label: 'Translate / Decode Data',
            icon: 'code',
            disabled: !fieldBytes || fieldBytes.length === 0,
            action: () => {
              const tr = translateBytes(fieldBytes, `${f.label || f.key || ''} ${ieHint}`);
              openTranslateModal({
                title: `Translate Element: ${ieHint ? `${ieHint} › ` : ''}${f.label || f.key}`,
                items: [{
                  title: `${node.name || node.layer || 'Node'} › ${ieHint ? `${ieHint} › ` : ''}${f.label || f.key}`,
                  offset: fOff,
                  length: fieldBytes.length,
                  hex: hexStr,
                  ...tr,
                }],
              });
            },
          },
          {
            label: 'Copy Field Value',
            icon: 'copy',
            action: () => navigator.clipboard?.writeText(valStr),
          },
          {
            label: 'Copy Field Hex',
            icon: 'copy',
            disabled: !hexStr,
            action: () => navigator.clipboard?.writeText(hexStr),
          },
        ];
      });
      kids.appendChild(frow);
    }
    for (const ch of node.children || []) kids.appendChild(buildTreeNode(ch));
    return el('div', { class: 'tree-node' }, [header, kids]);
  }

  function renderInspector(pkt, tab) {
    clear(treeEl);
    inspectorTitle.textContent = tab === 'c'
      ? 'Rich C Decode (bedcode.h)'
      : tab === 'json'
        ? 'Raw Packet JSON'
        : 'Protocol Tree (.trs)';
    if (!pkt) {
      treeEl.appendChild(el('div', { class: 'empty-state', text: 'Select a packet to inspect.' }));
      return;
    }
    if (tab === 'json') {
      treeEl.appendChild(el('pre', { class: 'console-out selectable', text: JSON.stringify(pkt, null, 2) }));
      return;
    }
    if (tab === 'c') {
      for (const f of pkt.fields || []) {
        const row = el('div', { class: 'tree-row' }, [
          el('span', { class: 'chip', text: f.layer || '' }),
          el('span', { class: 'tree-key', text: f.key }),
          el('span', { class: 'tree-val', text: f.value }),
          el('span', { class: 'tree-off', text: `@${f.offset || 0}:${f.length || 0}` }),
        ]);
        row.addEventListener('mouseenter', () => {
          hlStart = f.offset ?? -1;
          hlEnd = hlStart >= 0 ? hlStart + (f.length || 0) : -1;
          renderDump(pkt, store.getState().dumpFormat);
        });
        treeEl.appendChild(row);
      }
      return;
    }
    const nodes = pkt.bedins_tree?.nodes || pkt.bedins?.nodes || [];
    if (nodes.length === 0) {
      treeEl.appendChild(el('div', { class: 'empty-state', text: 'No .trs rule matched this packet. Switch to "C Decode" in the Ribbon to inspect the built-in decoder.' }));
      return;
    }
    for (const n of nodes) treeEl.appendChild(buildTreeNode(n));
  }

  async function loadDiskPage(offset) {
    const total = Number(store.getState().capture?.total_packets || store.getState().packets.length || 0);
    const clamped = Math.max(0, Math.min(offset, Math.max(0, total - 1)));
    try {
      const res = await drivers.capture.getPacketsPage(clamped, PAGE_SIZE);
      pageMode = 'paged';
      pageOffset = clamped;
      pagedRows = Array.isArray(res.packets) ? res.packets : [];
      renderRows(store.getState().packets, store.getState().selectedPacket?.id || 0);
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  }

  prevPageBtn.addEventListener('click', () => {
    const total = Number(store.getState().capture?.total_packets || store.getState().packets.length || 0);
    const curStart = pageMode === 'live' ? Math.max(0, total - PAGE_SIZE) : pageOffset;
    loadDiskPage(Math.max(0, curStart - PAGE_SIZE));
  });
  nextPageBtn.addEventListener('click', () => {
    const total = Number(store.getState().capture?.total_packets || store.getState().packets.length || 0);
    const nextOff = pageOffset + PAGE_SIZE;
    if (nextOff + PAGE_SIZE >= total) {
      pageMode = 'live';
      renderRows(store.getState().packets, store.getState().selectedPacket?.id || 0);
    } else {
      loadDiskPage(nextOff);
    }
  });
  liveTailBtn.addEventListener('click', () => {
    pageMode = 'live';
    renderRows(store.getState().packets, store.getState().selectedPacket?.id || 0);
  });

  function renderRows(packets, selId) {
    const totalRecorded = Number(store.getState().capture?.total_packets || packets.length || 0);
    const slice = pageMode === 'paged' ? pagedRows : packets.slice(-PAGE_SIZE);
    if (pageMode === 'paged') {
      tableCount.textContent = `Showing ${pageOffset + 1}–${pageOffset + slice.length} of ${totalRecorded} recorded`;
    } else {
      tableCount.textContent = totalRecorded > slice.length
        ? `Live tail (${slice.length} of ${totalRecorded} recorded)`
        : `${slice.length} rows`;
    }
    prevPageBtn.disabled = (pageMode === 'paged' ? pageOffset <= 0 : totalRecorded <= PAGE_SIZE);
    nextPageBtn.disabled = (pageMode === 'live');
    liveTailBtn.classList.toggle('hidden', pageMode === 'live');

    const frag = document.createDocumentFragment();
    if (slice.length === 0) {
      frag.appendChild(el('tr', {}, [
        el('td', { colspan: '7', class: 'muted', style: 'text-align:center;padding:24px;', text: 'No packets captured yet. Choose an interface and click Start in the Ribbon.' }),
      ]));
    }
    for (const p of slice) {
      const tr = el('tr', {
        class: p.id === selId ? 'selected' : '',
        onClick: () => store.setState({ selectedPacket: p }),
      }, [
        el('td', { class: 'mono', text: String(p.id) }),
        el('td', { class: 'mono muted', text: formatTimeUs(p.ts_us || p.timestamp_us) }),
        el('td', { text: p.src || '—' }),
        el('td', { text: p.dst || '—' }),
        el('td', {}, [el('span', { class: 'chip', text: p.protocol || 'UNK' })]),
        el('td', { class: 'mono', text: String(p.wire_len || p.cap_len || p.captured_len || 0) }),
        el('td', { class: 'selectable', text: p.summary || '' }),
      ]);
      contextMenu.bindContextMenu(tr, () => {
        store.setState({ selectedPacket: p });
        const bid = identifyTrailIdFromPacket(p);
        const schemas = store.getState().schemas || [];
        const sc = schemas.find((x) => Number(x.bedcode_id) === Number(bid));
        const actions = Array.isArray(sc?.actions) ? sc.actions : [];
        const actionSub = actions.length > 0
          ? actions.map((act) => ({
            label: act.label,
            icon: 'send',
            action: () => commands.run('packet.runAction', p, act),
          }))
          : [{ label: 'No paired actions for this frame', disabled: true }];

        return [
          { label: 'Follow Conversation', icon: 'activity', disabled: !p.src || !p.dst, action: () => commands.run('packet.followConversation', p) },
          { label: 'Packet Specific Actions', icon: 'send', submenu: actionSub },
          {
            label: 'Translate Unencrypted Data',
            icon: 'code',
            action: () => openTranslateModal({
              title: `Packet #${p.id} — Unencrypted Data Translation`,
              items: collectTranslatablePacketItems(p),
            }),
          },
          { label: 'Edit and Send', icon: 'code', action: () => commands.run('packet.editAndSend', p) },
          { type: 'separator' },
          { label: 'Copy Summary', icon: 'copy', action: () => commands.run('packet.copySummary') },
          { label: 'Copy Full JSON', icon: 'code', action: () => commands.run('packet.copyJson') },
          { type: 'separator' },
          { label: 'Filter by Source IP/MAC', icon: 'filter', disabled: !p.src, action: () => { filterInp.value = `host ${p.src}`; } },
          { label: 'Open Alpine Terminal', icon: 'terminal', action: () => commands.run('nav.terminal') },
          { type: 'separator' },
          { label: 'Clear Buffer', icon: 'trash', action: () => commands.run('capture.clear') },
        ];
      });
      frag.appendChild(tr);
    }
    clear(tableBody);
    tableBody.appendChild(frag);
  }

  const root = el('div', { class: 'split-v' }, [
    toolbar,
    el('div', { class: 'pane capture-top' }, [
      el('div', { class: 'pane-header' }, [
        el('span', { text: 'Captured Packets' }),
        el('div', { style: 'display:flex;align-items:center;gap:6px;margin-left:auto;' }, [
          tableCount, prevPageBtn, nextPageBtn, liveTailBtn,
        ]),
      ]),
      el('div', { class: 'pane-scroll' }, [
        el('table', { class: 'data-table' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', { text: '#' }),
            el('th', { text: 'Time' }),
            el('th', { text: 'Source' }),
            el('th', { text: 'Destination' }),
            el('th', { text: 'Proto' }),
            el('th', { text: 'Len' }),
            el('th', { text: 'Summary' }),
          ])]),
          tableBody,
        ]),
      ]),
    ]),
    el('div', { class: 'split-h capture-bottom border-top' }, [
      el('div', { class: 'pane border-right' }, [
        el('div', { class: 'pane-header' }, [inspectorTitle]),
        el('div', { class: 'pane-scroll' }, [treeEl]),
      ]),
      el('div', { class: 'pane' }, [
        el('div', { class: 'pane-header' }, [dumpTitle]),
        el('div', { class: 'pane-scroll' }, [dumpEl]),
      ]),
    ]),
  ]);

  let lastPktKey = '';
  let lastSelId = -1;
  let lastTab = '';
  let lastFmt = '';
  let renderTimer = null;

  function scheduleRowsRender(packets, selId) {
    if (renderTimer) return;
    renderTimer = setTimeout(() => {
      renderTimer = null;
      const cur = store.getState();
      requestAnimationFrame(() => renderRows(cur.packets, cur.selectedPacket?.id || 0));
    }, 100);
  }

  store.subscribe((s) => {
    if (s.interfaces?.length && ifaceSel.options.length !== s.interfaces.length) {
      const prev = ifaceSel.value;
      clear(ifaceSel);
      for (const it of s.interfaces) {
        ifaceSel.appendChild(el('option', { value: it.name, text: `${it.name}${it.up ? ' (up)' : ''}` }));
      }
      if (prev) ifaceSel.value = prev;
    }
    if (s.selectedIface && modeSel.value === 'live' && ifaceSel.value !== s.selectedIface) {
      if ([...ifaceSel.options].some((o) => o.value === s.selectedIface)) {
        ifaceSel.value = s.selectedIface;
      }
    }
    const selId = s.selectedPacket?.id || 0;
    const pktKey = `${s.packets.length}:${s.packets[s.packets.length - 1]?.id || 0}:${s.capture?.total_packets || 0}`;
    if (pktKey !== lastPktKey || selId !== lastSelId) {
      lastPktKey = pktKey;
      if (selId !== lastSelId) {
        renderRows(s.packets, selId);
      } else if (pageMode === 'live') {
        scheduleRowsRender(s.packets, selId);
      }
    }
    if (selId !== lastSelId || s.inspectorTab !== lastTab) {
      lastTab = s.inspectorTab;
      hlStart = -1; hlEnd = -1;
      renderInspector(s.selectedPacket, s.inspectorTab);
    }
    if (selId !== lastSelId || s.dumpFormat !== lastFmt) {
      lastSelId = selId;
      lastFmt = s.dumpFormat;
      renderDump(s.selectedPacket, s.dumpFormat);
    }
  });

  return {
    el: root,
    setFileSource: (path) => {
      modeSel.value = 'file';
      ifaceSel.classList.add('hidden');
      fileInp.classList.remove('hidden');
      fileInp.value = path;
      pageMode = 'live';
    },
    getStartPayload: () => ({
      mode: modeSel.value,
      source: modeSel.value === 'file' ? fileInp.value.trim() : ifaceSel.value,
      filter: filterInp.value.trim(),
    }),
  };
}
