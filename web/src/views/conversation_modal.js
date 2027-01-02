/**
 * "Follow Conversation" live modal: displays all packets between two endpoints
 * from packet #1 up to the latest captured packet, auto-updating while live.
 */
import { clear, el } from '../core/dom.js';
import { formatTimeUs } from '../core/format.js';
import { icon } from '../core/icons.js';

function formatBytesShort(n) {
  if (n >= 1048576) return `${(n / 1048576).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function renderTrafficGraph(container, pkts, addrA) {
  clear(container);
  if (!pkts || pkts.length === 0) {
    container.classList.add('hidden');
    return;
  }
  container.classList.remove('hidden');

  let minTs = Infinity;
  let maxTs = -Infinity;
  let totalA = 0;
  let totalB = 0;
  for (const p of pkts) {
    const ts = Number(p.ts_us || p.timestamp_us || 0);
    const len = Number(p.wire_len || p.cap_len || 0);
    const isAtoB = String(p.src || '').toLowerCase() === String(addrA || '').toLowerCase();
    if (isAtoB) totalA += len;
    else totalB += len;
    if (ts < minTs) minTs = ts;
    if (ts > maxTs) maxTs = ts;
  }

  const spanUs = Math.max(1, maxTs - minTs);
  const binCount = pkts.length === 1 || maxTs === minTs ? 1 : Math.min(32, Math.max(8, pkts.length));
  const bins = Array.from({ length: binCount }, () => ({ a: 0, b: 0, count: 0 }));

  for (const p of pkts) {
    const ts = Number(p.ts_us || p.timestamp_us || 0);
    const len = Number(p.wire_len || p.cap_len || 0);
    const isAtoB = String(p.src || '').toLowerCase() === String(addrA || '').toLowerCase();
    let idx = binCount === 1 ? 0 : Math.floor(((ts - minTs) / spanUs) * binCount);
    if (idx >= binCount) idx = binCount - 1;
    if (idx < 0) idx = 0;
    if (isAtoB) bins[idx].a += len;
    else bins[idx].b += len;
    bins[idx].count++;
  }

  const maxBinBytes = Math.max(1, ...bins.map((b) => b.a + b.b));
  const durationSec = (maxTs - minTs) / 1e6;

  const statsRow = el('div', {
    style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:11px;margin-bottom:6px;',
  }, [
    el('strong', { text: 'Data Sent Over Time' }),
    el('div', { class: 'mono muted', style: 'display:flex;gap:12px;flex-wrap:wrap;' }, [
      el('span', { text: `Total: ${formatBytesShort(totalA + totalB)}` }),
      el('span', { style: 'color:#38bdf8;', text: `■ A→B: ${formatBytesShort(totalA)}` }),
      el('span', { style: 'color:#34d399;', text: `■ B→A: ${formatBytesShort(totalB)}` }),
      el('span', { text: `Span: ${durationSec.toFixed(2)}s` }),
      el('span', { text: `Peak/bin: ${formatBytesShort(maxBinBytes)}` }),
    ]),
  ]);

  const W = 760;
  const H = 96;
  const padL = 4;
  const padR = 4;
  const padT = 8;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const step = plotW / binCount;
  const barW = Math.max(4, Math.min(28, step - 3));

  const barsSvg = bins.map((b, i) => {
    const x = padL + i * step + (step - barW) / 2;
    const hTotal = ((b.a + b.b) / maxBinBytes) * plotH;
    const hA = (b.a / maxBinBytes) * plotH;
    const hB = Math.max(0, hTotal - hA);
    const yB = padT + plotH - hTotal;
    const yA = padT + plotH - hA;
    const t0 = ((i / binCount) * durationSec).toFixed(2);
    const t1 = (((i + 1) / binCount) * durationSec).toFixed(2);
    const tip = `${t0}s–${t1}s: ${b.count} pkt(s), A→B ${b.a} B, B→A ${b.b} B`;
    return `<g>
      <title>${tip}</title>
      ${hB > 0 ? `<rect x="${x.toFixed(1)}" y="${yB.toFixed(1)}" width="${barW.toFixed(1)}" height="${hB.toFixed(1)}" rx="1.5" fill="#34d399" opacity="0.88"/>` : ''}
      ${hA > 0 ? `<rect x="${x.toFixed(1)}" y="${yA.toFixed(1)}" width="${barW.toFixed(1)}" height="${hA.toFixed(1)}" rx="1.5" fill="#38bdf8" opacity="0.92"/>` : ''}
    </g>`;
  }).join('');

  const svgWrap = el('div', {
    html: `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:110px;display:block;background:rgba(0,0,0,0.18);border-radius:4px;">
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="rgba(255,255,255,0.15)" stroke-width="1"/>
      <line x1="${padL}" y1="${padT + plotH / 2}" x2="${W - padR}" y2="${padT + plotH / 2}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3 3" stroke-width="1"/>
      ${barsSvg}
      <text x="${padL + 2}" y="${H - 4}" fill="rgba(255,255,255,0.55)" font-size="9" font-family="monospace">0.00s</text>
      <text x="${W - padR - 2}" y="${H - 4}" text-anchor="end" fill="rgba(255,255,255,0.55)" font-size="9" font-family="monospace">${durationSec.toFixed(2)}s</text>
    </svg>`,
  });

  container.appendChild(statsRow);
  container.appendChild(svgWrap);
}

export function openConversationModal({ addrA, addrB, drivers, store, onSelectPacket }) {
  const body = el('tbody');
  const graphBox = el('div', {
    class: 'hidden',
    style: 'padding:10px 14px;border-bottom:1px solid var(--border);background:var(--surface-2, rgba(255,255,255,0.02));',
  });
  const countChip = el('span', { class: 'chip info', text: 'Loading…' });
  const liveChk = el('input', { type: 'checkbox', checked: true });
  let timer = null;
  let closed = false;

  async function refresh() {
    if (closed) return;
    try {
      const res = await drivers.capture.getConversation(addrA, addrB, 300);
      const pkts = Array.isArray(res.packets) ? res.packets : [];
      countChip.textContent = `${pkts.length} packet${pkts.length === 1 ? '' : 's'} (since #1)`;
      renderTrafficGraph(graphBox, pkts, addrA);
      clear(body);
      if (pkts.length === 0) {
        body.appendChild(el('tr', {}, [
          el('td', { colspan: '6', class: 'muted', style: 'text-align:center;padding:20px;', text: 'No conversation packets found between these endpoints.' }),
        ]));
        return;
      }
      for (const p of pkts) {
        const isAtoB = String(p.src || '').toLowerCase() === String(addrA || '').toLowerCase();
        const dirChip = el('span', {
          class: `chip ${isAtoB ? 'ok' : 'info'}`,
          text: isAtoB ? 'A → B' : 'B → A',
        });
        const tr = el('tr', {
          style: 'cursor:pointer;',
          onClick: () => {
            onSelectPacket?.(p);
            close();
          },
        }, [
          el('td', { class: 'mono', text: String(p.id) }),
          el('td', { class: 'mono muted', text: formatTimeUs(p.ts_us || p.timestamp_us) }),
          el('td', {}, [dirChip]),
          el('td', {}, [el('span', { class: 'chip', text: p.protocol || 'UNK' })]),
          el('td', { class: 'mono', text: String(p.wire_len || p.cap_len || 0) }),
          el('td', { class: 'selectable', text: p.summary || '' }),
        ]);
        body.appendChild(tr);
      }
    } catch (err) {
      countChip.textContent = err.message;
    }
  }

  const close = () => {
    closed = true;
    if (timer) clearInterval(timer);
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  };

  timer = setInterval(() => {
    if (liveChk.checked && store.getState().capture?.running) {
      refresh();
    }
  }, 1200);

  const dialog = el('div', {
    class: 'modal-dialog',
    style: 'width:min(900px,95vw);',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Follow Conversation',
    onClick: (e) => e.stopPropagation(),
  }, [
    el('div', { class: 'modal-header' }, [
      el('span', { class: 'mono', text: `Conversation: ${addrA}  ↔  ${addrB}` }),
      el('div', { style: 'display:flex;align-items:center;gap:10px;' }, [
        countChip,
        el('label', { class: 'checkbox-row', style: 'margin:0;font-size:11px;' }, [liveChk, el('span', { text: 'Live Follow' })]),
        el('button', { type: 'button', class: 'btn btn-ghost btn-icon', html: icon('x'), onClick: close }),
      ]),
    ]),
    graphBox,
    el('div', { class: 'pane-scroll', style: 'height:360px;' }, [
      el('table', { class: 'data-table' }, [
        el('thead', {}, [el('tr', {}, [
          el('th', { text: '#' }),
          el('th', { text: 'Time' }),
          el('th', { text: 'Dir' }),
          el('th', { text: 'Proto' }),
          el('th', { text: 'Len' }),
          el('th', { text: 'Summary (click row to inspect)' }),
        ])]),
        body,
      ]),
    ]),
    el('div', { class: 'modal-footer' }, [
      el('button', { type: 'button', class: 'btn', text: 'Refresh', onClick: refresh }),
      el('button', { type: 'button', class: 'btn btn-primary', text: 'Close', onClick: close }),
    ]),
  ]);

  const backdrop = el('div', { class: 'modal-backdrop', onClick: close }, [dialog]);
  document.body.appendChild(backdrop);
  document.addEventListener('keydown', onKey);
  refresh();
}
