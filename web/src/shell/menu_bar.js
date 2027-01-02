/** Top desktop Menu Bar (~30px): click-to-open, hover-to-switch, right-side context label. */
import { el } from '../core/dom.js';

export function createMenuBar({ menus, contextMenu, store }) {
  let openKey = null;
  const triggers = new Map();

  const viewBadge = el('span', { class: 'menu-bar-view-label', text: 'CAPTURE' });
  const connBadge = el('span', { class: 'status-item', text: 'Disconnected' });

  function setOpen(key, menuDef) {
    if (openKey === key && contextMenu.isOpen()) {
      contextMenu.close();
      return;
    }
    triggers.forEach((btn, k) => btn.classList.toggle('open', k === key));
    openKey = key;
    if (['file', 'edit', 'view', 'terminal', 'tools', 'help'].includes(key)) {
      store.setState({ ribbonGroup: key === 'terminal' ? 'terminal' : (key === 'help' ? 'help' : key) });
    }
    contextMenu.openBelow(triggers.get(key), menuDef.items(), {
      onClose: () => {
        triggers.forEach((btn) => btn.classList.remove('open'));
        openKey = null;
      },
    });
  }

  const left = el('div', { class: 'menu-bar-left' }, [
    el('div', { class: 'app-brand' }, [
      el('span', { class: 'brand-mark', text: 'NH' }),
      el('span', { text: 'NetHat' }),
    ]),
  ]);

  for (const m of menus) {
    const btn = el('button', {
      type: 'button',
      class: 'menu-trigger',
      text: m.label,
      onClick: () => setOpen(m.id, m),
      onMouseEnter: () => {
        if (openKey && openKey !== m.id && contextMenu.isOpen()) {
          setOpen(m.id, m);
        }
      },
    });
    triggers.set(m.id, btn);
    left.appendChild(btn);
  }

  const right = el('div', { class: 'menu-bar-right' }, [connBadge, viewBadge]);
  const root = el('header', { class: 'menu-bar', role: 'menubar' }, [left, right]);

  store.subscribe((s) => {
    viewBadge.textContent = (s.activeView || 'capture').toUpperCase();
    connBadge.textContent = s.sseConnected ? 'Live stream' : 'Offline';
  });

  return { el: root };
}
