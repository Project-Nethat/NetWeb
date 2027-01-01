/**
 * Reusable floating popup / right-click ContextMenu manager
 * with viewport edge collision detection, icons, dividers, disabled states,
 * right-aligned shortcuts, nested submenus, and keyboard navigation (Arrows, Enter, Esc).
 */
import { el } from '../core/dom.js';
import { icon } from '../core/icons.js';

export function createContextMenu() {
  let rootPopup = null;
  let subPopup = null;
  let activeItems = [];
  let focusIdx = -1;
  let onCloseCb = null;

  function removePopup(node) {
    if (node && node.parentNode) node.parentNode.removeChild(node);
  }

  function close() {
    removePopup(subPopup);
    removePopup(rootPopup);
    subPopup = null;
    rootPopup = null;
    activeItems = [];
    focusIdx = -1;
    if (onCloseCb) {
      const cb = onCloseCb;
      onCloseCb = null;
      cb();
    }
  }

  function positionPopup(popup, x, y, preferRightOfRect = null) {
    popup.style.left = '0px';
    popup.style.top = '0px';
    document.body.appendChild(popup);
    const r = popup.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = x;
    let top = y;

    if (preferRightOfRect) {
      left = preferRightOfRect.right + 2;
      top = preferRightOfRect.top - 4;
      if (left + r.width > vw - 6) {
        left = Math.max(6, preferRightOfRect.left - r.width - 2);
      }
    } else if (left + r.width > vw - 6) {
      left = Math.max(6, vw - r.width - 6);
    }

    if (top + r.height > vh - 6) {
      top = Math.max(6, vh - r.height - 6);
    }
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
  }

  function renderPopup(items, isSub = false) {
    const popup = el('div', { class: 'popup-menu', role: 'menu' });
    const rowBtns = [];

    items.forEach((item) => {
      if (item.type === 'separator') {
        popup.appendChild(el('div', { class: 'menu-separator', role: 'separator' }));
        return;
      }
      if (item.type === 'heading') {
        popup.appendChild(el('div', { class: 'menu-heading', text: item.label }));
        return;
      }

      const disabled = typeof item.disabled === 'function' ? item.disabled() : !!item.disabled;
      const hasSub = Array.isArray(item.submenu) && item.submenu.length > 0;
      const btn = el('button', {
        type: 'button',
        class: 'menu-item',
        role: 'menuitem',
        disabled,
        html: [
          `<span class="menu-item-icon">${item.icon ? icon(item.icon) : ''}</span>`,
          `<span class="menu-item-label"></span>`,
          item.shortcut ? `<span class="menu-item-shortcut">${item.shortcut}</span>` : '',
          hasSub ? `<span class="menu-item-arrow">${icon('chevR')}</span>` : '',
        ].join(''),
      });
      btn.querySelector('.menu-item-label').textContent = item.label || '';

      btn.addEventListener('mouseenter', () => {
        rowBtns.forEach((b) => b.classList.remove('focused'));
        btn.classList.add('focused');
        if (!isSub) {
          removePopup(subPopup);
          subPopup = null;
          if (hasSub && !disabled) {
            subPopup = renderPopup(item.submenu, true);
            positionPopup(subPopup, 0, 0, btn.getBoundingClientRect());
          }
          focusIdx = rowBtns.indexOf(btn);
        }
      });

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (disabled || hasSub) return;
        const action = item.action;
        close();
        action?.();
      });

      rowBtns.push(btn);
      popup.appendChild(btn);
    });

    if (!isSub) activeItems = rowBtns;
    return popup;
  }

  function openAt(x, y, items, { onClose } = {}) {
    close();
    if (!items || items.length === 0) return;
    onCloseCb = onClose || null;
    rootPopup = renderPopup(items, false);
    positionPopup(rootPopup, x, y);
  }

  function openBelow(anchorEl, items, { onClose } = {}) {
    const r = anchorEl.getBoundingClientRect();
    openAt(r.left, r.bottom + 2, items, { onClose });
  }

  function handleKey(e) {
    if (!rootPopup) return false;
    if (e.key === 'Escape') {
      close();
      return true;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const enabled = activeItems.filter((b) => !b.disabled);
      if (enabled.length === 0) return true;
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      focusIdx = (focusIdx + dir + activeItems.length) % activeItems.length;
      for (let i = 0; i < activeItems.length && activeItems[focusIdx].disabled; i++) {
        focusIdx = (focusIdx + dir + activeItems.length) % activeItems.length;
      }
      activeItems.forEach((b, i) => b.classList.toggle('focused', i === focusIdx));
      e.preventDefault();
      return true;
    }
    if (e.key === 'Enter' && focusIdx >= 0 && activeItems[focusIdx]) {
      activeItems[focusIdx].click();
      e.preventDefault();
      return true;
    }
    return false;
  }

  function bindContextMenu(targetEl, getItems) {
    targetEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const items = typeof getItems === 'function' ? getItems(e) : getItems;
      if (items && items.length > 0) openAt(e.clientX, e.clientY, items);
    });
  }

  document.addEventListener('mousedown', (e) => {
    if (!rootPopup) return;
    if (rootPopup.contains(e.target)) return;
    if (subPopup && subPopup.contains(e.target)) return;
    if (e.target?.closest?.('.menu-trigger')) return;
    close();
  });
  window.addEventListener('resize', close);

  return {
    openAt,
    openBelow,
    close,
    handleKey,
    bindContextMenu,
    isOpen: () => !!rootPopup,
  };
}
