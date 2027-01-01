/** Analytics Workbench view: KPI summary cards + Protocol / Talker / Port breakdowns. */
import { clear, el } from '../core/dom.js';
import { formatBytes } from '../core/format.js';

export function createAnalyticsView({ store }) {
  const kPkts = el('div', { class: 'kpi-val', text: '0' });
  const kBytes = el('div', { class: 'kpi-val', text: '0 B' });
  const kPps = el('div', { class: 'kpi-val', text: '0/s' });
  const kProtos = el('div', { class: 'kpi-val', text: '0' });

  const protoBody = el('div', { class: 'pane-scroll' });
  const talkerBody = el('div', { class: 'pane-scroll' });
  const portBody = el('div', { class: 'pane-scroll' });

  function renderBars(target, items, labelKey, valKey, unit = '') {
    clear(target);
    if (!items || items.length === 0) {
      target.appendChild(el('div', { class: 'empty-state', text: 'No data yet.' }));
      return;
    }
    const max = Math.max(1, ...items.map((x) => Number(x[valKey]) || 0));
    for (const it of items.slice(0, 24)) {
      const val = Number(it[valKey]) || 0;
      const pct = Math.max(2, Math.round((val / max) * 100));
      target.appendChild(el('div', { class: 'bar-row' }, [
        el('span', { class: 'mono', style: 'min-width:96px;overflow:hidden;text-overflow:ellipsis;', text: String(it[labelKey] ?? '') }),
        el('div', { class: 'bar-track' }, [el('div', { class: 'bar-fill', style: `width:${pct}%` })]),
        el('span', { class: 'mono muted', style: 'min-width:52px;text-align:right;', text: `${val}${unit}` }),
      ]));
    }
  }

  const root = el('div', { class: 'split-v' }, [
    el('div', { class: 'kpi-grid' }, [
      el('div', { class: 'kpi-card' }, [el('div', { class: 'kpi-label', text: 'Total Packets' }), kPkts]),
      el('div', { class: 'kpi-card' }, [el('div', { class: 'kpi-label', text: 'Total Bytes' }), kBytes]),
      el('div', { class: 'kpi-card' }, [el('div', { class: 'kpi-label', text: 'Throughput' }), kPps]),
      el('div', { class: 'kpi-card' }, [el('div', { class: 'kpi-label', text: 'Active Protocols' }), kProtos]),
    ]),
    el('div', { class: 'analytics-grid' }, [
      el('div', { class: 'pane border-right' }, [
        el('div', { class: 'pane-header', text: 'Protocols' }), protoBody,
      ]),
      el('div', { class: 'pane border-right' }, [
        el('div', { class: 'pane-header', text: 'Top Talkers' }), talkerBody,
      ]),
      el('div', { class: 'pane' }, [
        el('div', { class: 'pane-header', text: 'Top Ports' }), portBody,
      ]),
    ]),
  ]);

  store.subscribe((s) => {
    const st = s.stats || {};
    kPkts.textContent = String(st.total_packets || 0);
    kBytes.textContent = formatBytes(st.total_bytes || 0);
    kPps.textContent = `${Math.round(st.pps || 0)}/s`;
    kProtos.textContent = String((st.protocols || []).length);
    renderBars(protoBody, st.protocols || [], 'name', 'count');
    renderBars(talkerBody, st.top_talkers || st.talkers || [], 'addr', 'count');
    renderBars(portBody, (st.top_ports || st.ports || []).map((p) => ({ label: `${p.proto}:${p.port}`, count: p.count })), 'label', 'count');
  });

  return { el: root };
}
