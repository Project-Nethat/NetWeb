/**
 * Pure SVG rendering helpers for the 5 conversation traffic visualization modes:
 *   - stacked-bars    : stacked A->B + B->A byte bars per time bin
 *   - line-area       : continuous A->B and B->A lines with translucent area fill
 *   - cumulative      : running total bytes over time
 *   - packet-rate     : packet count per time bin
 *   - direction-split : butterfly chart (A->B above center, B->A below center)
 */

export function renderTrafficSvgBody(mode, s, dims) {
  const { W, padL, padR, padT, plotW, plotH } = dims;
  const step = plotW / s.binCount;

  if (mode === 'stacked-bars') {
    const maxVal = Math.max(1, ...s.bins.map((b) => b.a + b.b));
    const barW = Math.max(4, Math.min(28, step - 3));
    return s.bins.map((b, i) => {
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
  }

  if (mode === 'line-area' || mode === 'cumulative') {
    const isCum = mode === 'cumulative';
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
    return `
      <polygon points="${areaB}" fill="#34d399" opacity="0.16"/>
      <polygon points="${areaA}" fill="#38bdf8" opacity="0.20"/>
      <polyline points="${ptsB.join(' ')}" fill="none" stroke="#34d399" stroke-width="2"/>
      <polyline points="${ptsA.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="2"/>
      ${dots}`;
  }

  if (mode === 'packet-rate') {
    const maxVal = Math.max(1, ...s.bins.map((b) => b.count));
    const barW = Math.max(4, Math.min(28, step - 3));
    return s.bins.map((b, i) => {
      const x = padL + i * step + (step - barW) / 2;
      const h = (b.count / maxVal) * plotH;
      const t0 = (s.offsetStartSec + (i / s.binCount) * s.durationSec).toFixed(2);
      const t1 = (s.offsetStartSec + ((i + 1) / s.binCount) * s.durationSec).toFixed(2);
      return `<rect x="${x.toFixed(1)}" y="${(padT + plotH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="#a78bfa" opacity="0.9"><title>${t0}s–${t1}s: ${b.count} pkts</title></rect>`;
    }).join('');
  }

  if (mode === 'direction-split') {
    const halfH = plotH / 2;
    const midY = padT + halfH;
    const maxSide = Math.max(1, ...s.bins.map((b) => Math.max(b.a, b.b)));
    const barW = Math.max(4, Math.min(28, step - 3));
    return `<line x1="${padL}" y1="${midY.toFixed(1)}" x2="${W - padR}" y2="${midY.toFixed(1)}" stroke="rgba(255,255,255,0.25)" stroke-width="1"/>` +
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

  return '';
}
