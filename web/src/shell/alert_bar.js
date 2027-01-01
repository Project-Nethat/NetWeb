/** Slim dismissible notification bar tucked between Ribbon and Workspace. */
import { el } from '../core/dom.js';
import { icon } from '../core/icons.js';

export function createAlertBar({ store }) {
  const msgEl = el('span');
  const closeBtn = el('button', {
    type: 'button',
    class: 'btn btn-ghost btn-icon',
    title: 'Dismiss',
    html: icon('x'),
    onClick: () => store.setState({ alert: null }),
  });
  const root = el('div', { class: 'alert-bar hidden', role: 'alert' }, [msgEl, closeBtn]);

  store.subscribe((s) => {
    if (!s.alert) {
      root.classList.add('hidden');
      return;
    }
    root.className = `alert-bar ${s.alert.kind || 'err'}`;
    msgEl.textContent = s.alert.text || '';
  });

  return { el: root };
}
