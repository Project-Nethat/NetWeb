/**
 * Interactive time-series graph component for conversation traffic.
 * Supports multiple visualization modes, live pause/play, X-axis drag-to-zoom,
 * right-click advanced options menu, and an expanded full-size dialogue.
 */
import { clear, el } from './dom.js';
import { icon } from './icons.js';

export const GRAPH_MODES = [
  { id: 'stacked-bars', label: 'Stacked Bytes (Bars)' },
  { id: 'line-area', label: 'Continuous Line & Area' },
  { id: 'cumulative', label: 'Cumulative Data Sent' },
  { id: 'packet-rate', label: 'Packet Rate (pkts/bin)' },
  { id: 'direction-split', label: 'Direction Split (A→B vs B→A)' },
];

export function formatBytesShort(n) {
  if (n >= 1048576) return `${(n / 1048576).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${Math.round(n)} B`;
}

export function createInteractiveTrafficGraph({
  addrA = '',
  addrB = '',
  contextMenu = null,
  height = 120,
  allowExpand = true,
  initialState = null,
}) {
  const state = {
    mode: initialState?.mode || 'stacked-bars',
    bins: initialState?.bins || 32,
    paused: Boolean(initialState?.paused),
    zoomStartUs: initialState?.zoomStartUs ?? null,
    zoomEndUs: initialState?.zoomEndUs ?? null,
    packets: [],
    lastStats: null,
  };

  const container = el('div', { style: 'display:flex;flex-direction:column;gap:6px;' });
  const headerRow = el('div', {
    style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:11px;',
  });
  const plotHost = el('div', { style: 'position:relative;user-select:none;' });
  const hintRow = el('div', {
    class: 'muted',
    style: 'display:flex;align-items:center;justify-content:space-between;font-size:10.5px;',
  });

  container.appendChild(headerRow);
  container.appendChild(plotHost);
  container.appendChild(hintRow);

  function computeSeries() {
    const pkts = state.packets;
    if (!pkts || pkts.length === 0) return null;

    let minTs = Infinity;
    let maxTs = -Infinity;
    for (const p of pkts) {
      const ts = Number(p.ts_us || p.timestamp_us || 0);
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }

    const winStart = state.zoomStartUs !== null ? Math.max(minTs, state.zoomStartUs) : minTs;
    const winEnd = state.zoomEndUs !== null ? Math.min(maxTs, state.zoomEndUs) : maxTs;
    const spanUs = Math.max(1, winEnd - winStart);
    const zoomedPkts = pkts.filter((p) => {
      const ts = Number(p.ts_us || p.timestamp_us || 0);
      return ts >= winStart && ts <= winEnd;
    });

    const binCount = (zoomedPkts.length <= 1 || winEnd === winStart)
      ? 1
      : Math.min(state.bins, Math.max(8, zoomedPkts.length));
    const bins = Array.from({ length: binCount }, () => ({ a: 0, b: 0, countA: 0, countB: 0, count: 0 }));

    let totalA = 0;
    let totalB = 0;
    for (const p of zoomedPkts) {
      const ts = Number(p.ts_us || p.timestamp_us || 0);
      const len = Number(p.wire_len || p.cap_len || 0);
      const isAtoB = String(p.src || '').toLowerCase() === String(addrA || '').toLowerCase();
      if (isAtoB) totalA += len;
      else totalB += len;
      let idx = binCount === 1 ? 0 : Math.floor(((ts - winStart) / spanUs) * binCount);
      if (idx >= binCount) idx = binCount - 1;
      if (idx < 0) idx = 0;
      if (isAtoB) {
        bins[idx].a += len;
        bins[idx].countA++;
      } else {
        bins[idx].b += len;
        bins[idx].countB++;
      }
      bins[idx].count++;
    }

    // Cumulative series
    let cumA = 0;
    let cumB = 0;
    for (const b of bins) {
      cumA += b.a;
      cumB += b.b;
      b.cumA = cumA;
      b.cumB = cumB;
    }

    return {
      minTs,
      maxTs,
      winStart,
      winEnd,
      spanUs,
      durationSec: (winEnd - winStart) / 1e6,
      offsetStartSec: (winStart - minTs) / 1e6,
      offsetEndSec: (winEnd - minTs) / 1e6,
      totalA,
      totalB,
      bins,
      binCount,
      visibleCount: zoomedPkts.length,
    };
  }

  function render() {
    clear(headerRow);
    clear(plotHost);
    clear(hintRow);

    const s = computeSeries();
    if (!s) {
      plotHost.appendChild(el('div', { class: 'muted', style: 'padding:12px;text-align:center;', text: 'No conversation packets to graph yet.' }));
      return;
    }
    state.lastStats = s;

    const modeMeta = GRAPH_MODES.find((m) => m.id === state.mode) || GRAPH_MODES[0];
    const isZoomed = state.zoomStartUs !== null && state.zoomEndUs !== null;

    headerRow.appendChild(el('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
      el('strong', { text: 'Data Sent Over Time' }),
      el('span', { class: 'chip', text: modeMeta.label }),
      state.paused ? el('span', { class: 'chip warn', text: 'PAUSED' }) : el('span', { class: 'chip ok', text: 'LIVE' }),
      isZoomed ? el('span', { class: 'chip info', text: `Zoom: ${s.offsetStartSec.toFixed(2)}s–${s.offsetEndSec.toFixed(2)}s` }) : null,
    ]));

    headerRow.appendChild(el('div', { class: 'mono muted', style: 'display:flex;gap:10px;flex-wrap:wrap;align-items:center;' }, [
      el('span', { text: `Total: ${formatBytesShort(s.totalA + s.totalB)}` }),
      el('span', { style: 'color:#38bdf8;', text: `■ A→B: ${formatBytesShort(s.totalA)}` }),
      el('span', { style: 'color:#34d399;', text: `■ B→A: ${formatBytesShort(s.totalB)}` }),
      el('span', { text: `Span: ${s.durationSec.toFixed(2)}s` }),
      isZoomed ? el('button', {
        type: 'button',
        class: 'btn',
        style: 'padding:1px 6px;font-size:10.5px;',
        text: 'Reset Zoom',
        onClick: () => {
          state.zoomStartUs = null;
          state.zoomEndUs = null;
          render();
        },
      }) : null,
      allowExpand ? el('button', {
        type: 'button',
        class: 'btn',
        style: 'padding:1px 6px;font-size:10.5px;',
        text: 'Expand ⤢',
        onClick: () => openExpanded(),
      }) : null,
    ]));

    const W = 820;
    const H = Math.max(96, height);
    const padL = 8;
    const padR = 8;
    const padT = 10;
    const padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const step = plotW / s.binCount;

    let bodySvg = '';
    if (state.mode === 'stacked-bars') {
      const maxVal = Math.max(1, ...s.bins.map((b) => b.a + b.b));
      const barW = Math.max(4, Math.min(28, step - 3));
      bodySvg = s.bins.map((b, i) => {
        const x = padL + i * step + (step - barW) / 2;
        const hTot = ((b.a + b.b) / maxVal) * plotH;
        const hA = (b.a / maxVal) * plotH;
        const hB = Math.max(0, hTot - hA);
        const t0 = (s.offsetStartSec + (i / s.binCount) * s.durationSec).toFixed(2);
        const t1 = (s.offsetStartSec + ((i + 1) / s.binCount) * s.durationSec).toFixed(2);
        return `<g><title>${t0}s–${t1}s: ${b.count} pkt(s), A→B ${b.a} B, B→A ${b.b} B</title>` +
          (hB > 0 ? `<rect x="${x.toFixed(1)}" y="${(padT + plotH - hTot).toFixed(1)}" width="${barW.toFixed(1)}" height="${hB.toFixed(1)}" rx="1.5" fill="#34d399" opacity="0.88"/>` : '') +
          (hA > 0 ? `<rect x="${x.toFixed(1)}" y="${(padT + plotH - hA).toFixed(1)}" width="${barW.toFixed(1)}" height="${hA.toFixed(1)}" rx="1.5" fill="#38bdf8" opacity="0.92"/>` : '') +
          `</g>`;
      }).join('');
    } else if (state.mode === 'line-area' || state.mode === 'cumulative') {
      const isCum = state.mode === 'cumulative';
      const maxVal = Math.max(1, ...s.bins.map((b) => Math.max(isCum ? b.cumA : b.a, isCum ? b.cumB : b.b)));
      const ptsA = s.bins.map((b, i) => {
        const x = padL + (s.binCount === 1 ? plotW / 2 : (i / (s.binCount - 1)) * plotW);
        const y = padT + plotH - ((isCum ? b.cumA : b.a) / maxVal) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      });
      const ptsB = s.bins.map((b, i) => {
        const x = padL + (s.binCount === 1 ? plotW / 2 : (i / (s.binCount - 1)) * plotW);
        const y = padT + plotH - ((isCum ? b.cumB : b.b) / maxVal) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      });
      const baseY = (padT + plotH).toFixed(1);
      const areaA = `${padL},${baseY} ${ptsA.join(' ')} ${(padL + plotW).toFixed(1)},${baseY}`;
      const areaB = `${padL},${baseY} ${ptsB.join(' ')} ${(padL + plotW).toFixed(1)},${baseY}`;
      const dots = s.bins.map((b, i) => {
        const x = padL + (s.binCount === 1 ? plotW / 2 : (i / (s.binCount - 1)) * plotW);
        const vA = isCum ? b.cumA : b.a;
        const vB = isCum ? b.cumB : b.b;
        const yA = padT + plotH - (vA / maxVal) * plotH;
        const yB = padT + plotH - (vB / maxVal) * plotH;
        const t = (s.offsetStartSec + (i / Math.max(1, s.binCount - 1)) * s.durationSec).toFixed(2);
        return `<circle cx="${x.toFixed(1)}" cy="${yA.toFixed(1)}" r="2.5" fill="#38bdf8"><title>${t}s A→B: ${vA} B</title></circle>` +
               `<circle cx="${x.toFixed(1)}" cy="${yB.toFixed(1)}" r="2.5" fill="#34d399"><title>${t}s B→A: ${vB} B</title></circle>`;
      }).join('');
      bodySvg = `
        <polygon points="${areaB}" fill="#34d399" opacity="0.16"/>
        <polygon points="${areaA}" fill="#38bdf8" opacity="0.20"/>
        <polyline points="${ptsB.join(' ')}" fill="none" stroke="#34d399" stroke-width="2"/>
        <polyline points="${ptsA.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="2"/>
        ${dots}`;
    } else if (state.mode === 'packet-rate') {
      const maxVal = Math.max(1, ...s.bins.map((b) => b.count));
      const barW = Math.max(4, Math.min(28, step - 3));
      bodySvg = s.bins.map((b, i) => {
        const x = padL + i * step + (step - barW) / 2;
        const h = (b.count / maxVal) * plotH;
        const t0 = (s.offsetStartSec + (i / s.binCount) * s.durationSec).toFixed(2);
        const t1 = (s.offsetStartSec + ((i + 1) / s.binCount) * s.durationSec).toFixed(2);
        return `<rect x="${x.toFixed(1)}" y="${(padT + plotH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="#a78bfa" opacity="0.9"><title>${t0}s–${t1}s: ${b.count} pkts</title></rect>`;
      }).join('');
    } else if (state.mode === 'direction-split') {
      const halfH = plotH / 2;
      const midY = padT + halfH;
      const maxSide = Math.max(1, ...s.bins.map((b) => Math.max(b.a, b.b)));
      const barW = Math.max(4, Math.min(28, step - 3));
      bodySvg = `<line x1="${padL}" y1="${midY.toFixed(1)}" x2="${W - padR}" y2="${midY.toFixed(1)}" stroke="rgba(255,255,255,0.25)" stroke-width="1"/>` +
        s.bins.map((b, i) => {
          const x = padL + i * step + (step - barW) / 2;
          const hA = (b.a / maxSide) * (halfH - 2);
          const hB = (b.b / maxSide) * (halfH - 2);
          const t0 = (s.offsetStartSec + (i / s.binCount) * s.durationSec).toFixed(2);
          const t1 = (s.offsetStartSec + ((i + 1) / s.binCount) * s.durationSec).toFixed(2);
          return `<g><title>${t0}s–${t1}s: A→B ${b.a} B, B→A ${b.b} B</title>` +
            (hA > 0 ? `<rect x="${x.toFixed(1)}" y="${(midY - hA).toFixed(1)}" width="${barW.toFixed(1)}" height="${hA.toFixed(1)}" rx="1.5" fill="#38bdf8"/>` : '') +
            (hB > 0 ? `<rect x="${x.toFixed(1)}" y="${midY.toFixed(1)}" width="${barW.toFixed(1)}" height="${hB.toFixed(1)}" rx="1.5" fill="#34d399"/>` : '') +
            `</g>`;
        }).join('');
    }

    const svgEl = el('div', {
      html: `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block;background:rgba(0,0,0,0.18);border-radius:4px;cursor:crosshair;">
        <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="rgba(255,255,255,0.16)" stroke-width="1"/>
        <line x1="${padL}" y1="${padT + plotH / 2}" x2="${W - padR}" y2="${padT + plotH / 2}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3 3" stroke-width="1"/>
        ${bodySvg}
        <rect class="zoom-sel" x="0" y="${padT}" width="0" height="${plotH}" fill="rgba(56,189,248,0.22)" stroke="#38bdf8" stroke-width="1" visibility="hidden"/>
        <text x="${padL + 2}" y="${H - 5}" fill="rgba(255,255,255,0.55)" font-size="9.5" font-family="monospace">${s.offsetStartSec.toFixed(2)}s</text>
        <text x="${W - padR - 2}" y="${H - 5}" text-anchor="end" fill="rgba(255,255,255,0.55)" font-size="9.5" font-family="monospace">${s.offsetEndSec.toFixed(2)}s</text>
      </svg>`,
    });

    // Drag-to-zoom X-axis region
    const svg = svgEl.querySelector('svg');
    const selRect = svg?.querySelector('.zoom-sel');
    if (svg && selRect) {
      let dragStartPx = null;
      const toSvgX = (clientX) => {
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0) return padL;
        return Math.max(padL, Math.min(W - padR, ((clientX - rect.left) / rect.width) * W));
      };
      svg.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || s.winEnd <= s.winStart) return;
        dragStartPx = toSvgX(e.clientX);
        selRect.setAttribute('x', dragStartPx.toFixed(1));
        selRect.setAttribute('width', '0');
        selRect.setAttribute('visibility', 'visible');
      });
      svg.addEventListener('mousemove', (e) => {
        if (dragStartPx === null) return;
        const curX = toSvgX(e.clientX);
        const x0 = Math.min(dragStartPx, curX);
        const w = Math.abs(curX - dragStartPx);
        selRect.setAttribute('x', x0.toFixed(1));
        selRect.setAttribute('width', w.toFixed(1));
      });
      const finishDrag = (e) => {
        if (dragStartPx === null) return;
        const endX = toSvgX(e.clientX);
        const x0 = Math.min(dragStartPx, endX);
        const x1 = Math.max(dragStartPx, endX);
        dragStartPx = null;
        selRect.setAttribute('visibility', 'hidden');
        if (x1 - x0 >= 10 && s.winEnd > s.winStart) {
          const f0 = (x0 - padL) / plotW;
          const f1 = (x1 - padL) / plotW;
          state.zoomStartUs = Math.round(s.winStart + f0 * s.spanUs);
          state.zoomEndUs = Math.round(s.winStart + f1 * s.spanUs);
          render();
        }
      };
      svg.addEventListener('mouseup', finishDrag);
      svg.addEventListener('mouseleave', () => {
        if (dragStartPx !== null) {
          dragStartPx = null;
          selRect.setAttribute('visibility', 'hidden');
        }
      });
      svg.addEventListener('dblclick', () => {
        if (state.zoomStartUs !== null) {
          state.zoomStartUs = null;
          state.zoomEndUs = null;
          render();
        }
      });
    }

    plotHost.appendChild(svgEl);
    hintRow.appendChild(el('span', { text: 'Drag horizontally on graph to zoom X-axis · Double-click to reset · Right-click for advanced options' }));
    hintRow.appendChild(el('span', { class: 'mono', text: `${s.visibleCount} pkts shown · ${s.binCount} bins` }));
  }

  function openExpanded() {
    const expGraph = createInteractiveTrafficGraph({
      addrA,
      addrB,
      contextMenu,
      height: 360,
      allowExpand: false,
      initialState: { ...state },
    });
    expGraph.setPackets(state.packets, true);

    const modeSel = el('select', { class: 'select' },
      GRAPH_MODES.map((m) => el('option', { value: m.id, text: m.label, selected: m.id === expGraph.getState().mode })));
    modeSel.addEventListener('change', () => expGraph.setMode(modeSel.value));

    const binSel = el('select', { class: 'select' },
      [16, 32, 64].map((n) => el('option', { value: String(n), text: `${n} bins`, selected: n === expGraph.getState().bins })));
    binSel.addEventListener('change', () => expGraph.setBins(Number(binSel.value)));

    const pauseBtn = el('button', {
      type: 'button',
      class: 'btn',
      text: expGraph.getState().paused ? '▶ Play Live' : '⏸ Pause Live',
      onClick: () => {
        const nextPaused = !expGraph.getState().paused;
        expGraph.setPaused(nextPaused);
        pauseBtn.textContent = nextPaused ? '▶ Play Live' : '⏸ Pause Live';
      },
    });

    const resetBtn = el('button', {
      type: 'button',
      class: 'btn',
      text: 'Reset X-Zoom',
      onClick: () => expGraph.resetZoom(),
    });

    const close = () => {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    };

    const dialog = el('div', {
      class: 'modal-dialog',
      style: 'width:min(1120px,96vw);',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Expanded Traffic Graph',
      onClick: (e) => e.stopPropagation(),
    }, [
      el('div', { class: 'modal-header' }, [
        el('span', { class: 'mono', text: `Traffic Graph: ${addrA} ↔ ${addrB}` }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-icon', html: icon('x'), onClick: close }),
      ]),
      el('div', { class: 'pane-toolbar' }, [
        el('label', { text: 'Visualization' }), modeSel,
        el('label', { text: 'Resolution' }), binSel,
        pauseBtn,
        resetBtn,
      ]),
      el('div', { style: 'padding:14px;' }, [expGraph.el]),
      el('div', { class: 'modal-footer' }, [
        el('button', { type: 'button', class: 'btn btn-primary', text: 'Close', onClick: close }),
      ]),
    ]);
    const backdrop = el('div', { class: 'modal-backdrop', onClick: close }, [dialog]);
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey);

    // Mirror live updates while expanded modal is open
    const syncTimer = setInterval(() => {
      if (!document.body.contains(backdrop)) {
        clearInterval(syncTimer);
        return;
      }
      if (!expGraph.getState().paused) {
        expGraph.setPackets(state.packets);
      }
    }, 1000);
  }

  if (contextMenu) {
    contextMenu.bindContextMenu(container, () => [
      {
        label: state.paused ? 'Play Live Visualization' : 'Pause Live Visualization',
        icon: 'activity',
        action: () => {
          state.paused = !state.paused;
          render();
        },
      },
      allowExpand ? {
        label: 'Open in Bigger Dialogue',
        icon: 'code',
        action: () => openExpanded(),
      } : null,
      {
        label: 'Visualization Type',
        icon: 'activity',
        submenu: GRAPH_MODES.map((m) => ({
          label: `${state.mode === m.id ? '✓ ' : ''}${m.label}`,
          action: () => {
            state.mode = m.id;
            render();
          },
        })),
      },
      {
        label: 'Time Resolution',
        icon: 'filter',
        submenu: [16, 32, 64].map((n) => ({
          label: `${state.bins === n ? '✓ ' : ''}${n} time bins`,
          action: () => {
            state.bins = n;
            render();
          },
        })),
      },
      {
        label: 'Reset X-Axis Zoom',
        icon: 'filter',
        disabled: state.zoomStartUs === null,
        action: () => {
          state.zoomStartUs = null;
          state.zoomEndUs = null;
          render();
        },
      },
      { type: 'separator' },
      {
        label: 'Copy Graph Summary',
        icon: 'copy',
        disabled: !state.lastStats,
        action: () => {
          const st = state.lastStats;
          if (!st) return;
          navigator.clipboard?.writeText(
            `Conversation ${addrA} <-> ${addrB}: Total ${formatBytesShort(st.totalA + st.totalB)} (A->B ${formatBytesShort(st.totalA)}, B->A ${formatBytesShort(st.totalB)}), ${st.visibleCount} pkts over ${st.durationSec.toFixed(2)}s`,
          );
        },
      },
    ].filter(Boolean));
  }

  return {
    el: container,
    setPackets(pkts, force = false) {
      if (state.paused && !force) return;
      state.packets = Array.isArray(pkts) ? pkts : [];
      render();
    },
    setMode(m) { state.mode = m; render(); },
    setBins(n) { state.bins = n; render(); },
    setPaused(p) { state.paused = Boolean(p); render(); },
    resetZoom() { state.zoomStartUs = null; state.zoomEndUs = null; render(); },
    getState() { return state; },
  };
}
