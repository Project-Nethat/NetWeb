/** Top Office-style Ribbon Tab Bar (~30px): File, Capture, Edit, View, Terminal, Tools, Wiki. */
import { el } from '../core/dom.js';

export function createMenuBar({ menus, store }) {
  const triggers = new Map();

  const viewBadge = el('span', { class: 'menu-bar-view-label', text: 'CAPTURE' });
  const connBadge = el('span', { class: 'status-item', text: 'Disconnected' });

  const left = el('div', { class: 'menu-bar-left' }, [
    el('div', { class: 'app-brand' }, [
      el('span', { class: 'brand-mark', text: 'RW' }),
      el('span', { text: 'Readwire' }),
    ]),
  ]);

  for (const m of menus) {
    const btn = el('button', {
      type: 'button',
      class: 'menu-trigger',
      text: m.label,
      onClick: () => {
        store.setState({ ribbonGroup: m.id });
      },
    });
    triggers.set(m.id, btn);
    left.appendChild(btn);
  }

  const right = el('div', { class: 'menu-bar-right' }, [connBadge, viewBadge]);
  const root = el('header', { class: 'menu-bar', role: 'menubar' }, [left, right]);

  store.subscribe((s) => {
    const activeRibbon = s.ribbonGroup || (
      s.activeView === 'terminal' ? 'terminal'
        : s.activeView === 'wiki' ? 'wiki'
          : 'capture'
    );
    triggers.forEach((btn, k) => btn.classList.toggle('active', k === activeRibbon));
    viewBadge.textContent = (s.activeView || 'capture').toUpperCase();
    connBadge.textContent = s.sseConnected ? 'Live stream' : 'Offline';
  });

  return { el: root };
}
