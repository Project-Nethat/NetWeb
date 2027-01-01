/** Slim fixed bottom Status Bar (~26px) showing left/right micro-telemetry. */
import { el } from '../core/dom.js';
import { formatBytes } from '../core/format.js';

export function createStatusBar({ store }) {
  const sseDot = el('span', { class: 'status-dot' });
  const sseText = el('span', { text: 'Connecting…' });
  const capText = el('span', { text: 'Idle' });
  const srcText = el('span', { class: 'muted', text: 'No source' });
  const pktText = el('span', { class: 'mono', text: '0 pkts' });

  const viewText = el('span', { class: 'mono', text: 'capture' });
  const termText = el('span', { class: 'mono muted', text: 'Alpine: checking' });
  const byteText = el('span', { class: 'mono', text: '0 B' });
  const verText = el('span', { class: 'muted', text: 'v0.2 workbench' });

  const root = el('footer', { class: 'status-bar' }, [
    el('div', { class: 'status-side' }, [
      el('span', { class: 'status-item' }, [sseDot, sseText]),
      el('span', { class: 'status-item' }, [capText]),
      el('span', { class: 'status-item' }, [srcText]),
      el('span', { class: 'status-item' }, [pktText]),
    ]),
    el('div', { class: 'status-side' }, [
      el('span', { class: 'status-item' }, [termText]),
      el('span', { class: 'status-item' }, [byteText]),
      el('span', { class: 'status-item' }, [viewText]),
      el('span', { class: 'status-item' }, [verText]),
    ]),
  ]);

  store.subscribe((s) => {
    sseDot.className = `status-dot ${s.sseConnected ? 'ok' : 'err'}`;
    sseText.textContent = s.sseConnected ? 'SSE Live' : 'Offline';
    capText.textContent = s.capture?.running ? 'Capturing' : 'Idle';
    srcText.textContent = s.capture?.source || 'No source';
    pktText.textContent = `${s.packets.length} / ${s.stats?.total_packets || 0} pkts`;
    byteText.textContent = formatBytes(s.stats?.total_bytes || 0);
    viewText.textContent = s.activeView;
    const alpineState = s.terminal?.alpine?.state || 'unknown';
    const liveCount = (s.terminal?.sessions || []).filter((x) => x.running).length;
    termText.textContent = `Alpine: ${alpineState}${liveCount > 0 ? ` (${liveCount} live)` : ''}`;
  });

  return { el: root };
}
