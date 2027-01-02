/**
 * "Follow Conversation" live modal: displays all packets between two endpoints
 * from packet #1 up to the latest captured packet, auto-updating while live.
 */
import { clear, el } from '../core/dom.js';
import { formatTimeUs } from '../core/format.js';
import { icon } from '../core/icons.js';
import { createInteractiveTrafficGraph } from '../core/traffic_graph.js';

export function openConversationModal({ addrA, addrB, drivers, store, contextMenu = null, onSelectPacket }) {
  const body = el('tbody');
  const graph = createInteractiveTrafficGraph({
    addrA,
    addrB,
    contextMenu,
    height: 120,
    allowExpand: true,
  });
  const graphBox = el('div', {
    class: 'hidden',
    style: 'padding:10px 14px;border-bottom:1px solid var(--border);background:var(--surface-2, rgba(255,255,255,0.02));',
  }, [graph.el]);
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
      graphBox.classList.toggle('hidden', pkts.length === 0);
      if (pkts.length > 0) {
        graph.setPackets(pkts);
      }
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
      el('span', { class: 'mono', text: addrB ? `Conversation: ${addrA}  ↔  ${addrB}` : `Traffic for Endpoint: ${addrA}` }),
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
