/**
 * "Network Activities" Workbench View:
 * Logs high-level network states inferred from captured packets (Authenticating,
 * Associating, Active Connection, WPA Handshake, Probing, Disconnected, etc.)
 * alongside the exact packet that proved each activity.
 */
import { clear, el } from '../core/dom.js';
import { formatTimeUs } from '../core/format.js';

export function createActivitiesView({ store, commands }) {
  const filterInp = el('input', { class: 'input', placeholder: 'Filter activities (e.g. Connected, Authenticating, MAC)…', style: 'flex:1 1 260px;' });
  const countChip = el('span', { class: 'mono muted', text: '0 activities' });
  const body = el('tbody');
  const detailEl = el('pre', { class: 'console-out selectable', text: 'Click any activity row to inspect its source packet.' });

  let selectedAct = null;

  function render() {
    const acts = store.getState().activities || [];
    const q = filterInp.value.trim().toLowerCase();
    const list = q
      ? acts.filter((a) => `${a.kind} ${a.actor} ${a.detail} ${a.protocol}`.toLowerCase().includes(q))
      : acts;

    countChip.textContent = `${list.length} activit${list.length === 1 ? 'y' : 'ies'}`;
    clear(body);
    if (list.length === 0) {
      body.appendChild(el('tr', {}, [
        el('td', { colspan: '6', class: 'muted', style: 'text-align:center;padding:24px;', text: 'No network activities recorded yet. Start a capture to see live connection, authentication, and protocol events.' }),
      ]));
      return;
    }

    for (const a of list.slice().reverse().slice(0, 150)) {
      const tr = el('tr', {
        class: selectedAct === a ? 'selected' : '',
        style: 'cursor:pointer;',
        onClick: () => {
          selectedAct = a;
          detailEl.textContent = JSON.stringify({
            activity: a.kind,
            actors: a.actor,
            detail: a.detail,
            packet_id: a.packet?.id,
            protocol: a.packet?.protocol,
            summary: a.packet?.summary,
            fields: a.packet?.fields || [],
          }, null, 2);
          render();
        },
      }, [
        el('td', { class: 'mono muted', text: formatTimeUs(a.ts_us) }),
        el('td', {}, [el('span', { class: `chip ${a.badge}`, text: a.kind })]),
        el('td', { class: 'mono', text: a.actor }),
        el('td', { text: a.detail }),
        el('td', { class: 'mono' }, [
          a.packet ? el('button', {
            type: 'button',
            class: 'btn',
            style: 'padding:1px 6px;font-size:10.5px;',
            text: `Pkt #${a.packet.id}`,
            onClick: (e) => {
              e.stopPropagation();
              store.setState({ selectedPacket: a.packet });
              commands.run('nav.capture');
            },
          }) : el('span', { text: '—' }),
        ]),
        el('td', { class: 'mono muted', text: `${a.count}×` }),
      ]);
      body.appendChild(tr);
    }
  }

  filterInp.addEventListener('input', render);
  let lastLen = -1;
  store.subscribe((s) => {
    const curLen = `${(s.activities || []).length}:${s.activities?.[s.activities.length - 1]?.count || 0}`;
    if (curLen !== lastLen) {
      lastLen = curLen;
      render();
    }
  });

  return {
    el: el('div', { class: 'split-v' }, [
      el('div', { class: 'pane-toolbar' }, [
        el('strong', { text: 'Network Activities' }),
        filterInp,
        countChip,
      ]),
      el('div', { class: 'pane', style: 'flex:1 1 62%;' }, [
        el('div', { class: 'pane-header', text: 'Inferred Connection & Protocol Activity Log' }),
        el('div', { class: 'pane-scroll' }, [
          el('table', { class: 'data-table' }, [
            el('thead', {}, [el('tr', {}, [
              el('th', { text: 'Time' }),
              el('th', { text: 'Activity' }),
              el('th', { text: 'Endpoints' }),
              el('th', { text: 'Meaning' }),
              el('th', { text: 'Source Packet' }),
              el('th', { text: 'Hits' }),
            ])]),
            body,
          ]),
        ]),
      ]),
      el('div', { class: 'pane border-top', style: 'flex:1 1 38%;' }, [
        el('div', { class: 'pane-header', text: 'Evidentiary Packet Details' }),
        el('div', { class: 'pane-scroll' }, [detailEl]),
      ]),
    ]),
  };
}
