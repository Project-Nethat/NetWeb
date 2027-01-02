/** Contextual Ribbon / Command Bar (~58px): tabs + divider-separated groups + split buttons. */
import { clear, el } from '../core/dom.js';
import { icon } from '../core/icons.js';

export function createRibbon({ tabs, getGroups, commands, contextMenu, store, onSelectView }) {
  const tabsEl = el('div', { class: 'ribbon-tabs', role: 'tablist' });
  const groupsEl = el('div', { class: 'ribbon-groups' });
  const root = el('nav', { class: 'ribbon', 'aria-label': 'Command ribbon' }, [tabsEl, groupsEl]);

  function renderTabs(activeView) {
    clear(tabsEl);
    for (const tab of tabs) {
      const btn = el('button', {
        type: 'button',
        class: `ribbon-tab${activeView === tab.id ? ' active' : ''}`,
        role: 'tab',
        'aria-selected': activeView === tab.id ? 'true' : 'false',
        title: `${tab.label} (${tab.shortcut || ''})`,
        html: `${icon(tab.icon)}<span>${tab.label}</span>`,
        onClick: () => {
        store.setState({ ribbonGroup: '' });
        onSelectView(tab.id);
      },
      });
      tabsEl.appendChild(btn);
    }
  }

  function renderAction(act, state) {
    if (act.type === 'split') {
      const mainBtn = el('button', {
        type: 'button',
        class: `btn btn-ribbon${act.primary ? ' btn-primary' : ''}`,
        disabled: act.disabled?.(state),
        html: `${act.icon ? icon(act.icon) : ''}<span>${act.label}</span>`,
        onClick: () => commands.run(act.cmd),
      });
      const dropBtn = el('button', {
        type: 'button',
        class: `btn btn-ribbon${act.primary ? ' btn-primary' : ''}`,
        title: 'More options',
        html: icon('chevD'),
        onClick: () => contextMenu.openBelow(dropBtn, act.menu(state)),
      });
      return el('div', { class: 'split-btn' }, [mainBtn, dropBtn]);
    }

    const isToggled = act.toggled?.(state);
    const btn = el('button', {
      type: 'button',
      class: [
        'btn',
        'btn-ribbon',
        act.primary ? 'btn-primary' : '',
        act.danger ? 'btn-danger' : '',
        act.ghost ? 'btn-ghost' : '',
        act.iconOnly ? 'btn-icon' : '',
        isToggled ? 'toggled' : '',
      ].filter(Boolean).join(' '),
      title: act.title || act.label,
      disabled: act.disabled?.(state),
      html: act.iconOnly
        ? icon(act.icon)
        : `${act.icon ? icon(act.icon) : ''}<span>${act.label}</span>`,
      onClick: () => (act.onClick ? act.onClick(state) : commands.run(act.cmd)),
    });
    return btn;
  }

  function renderGroups(state) {
    clear(groupsEl);
    const groups = getGroups(state.activeView, state) || [];
    for (const grp of groups) {
      const actionsEl = el('div', { class: 'ribbon-group-actions' });
      for (const act of grp.actions) {
        actionsEl.appendChild(renderAction(act, state));
      }
      groupsEl.appendChild(el('div', { class: 'ribbon-group' }, [
        actionsEl,
        el('div', { class: 'ribbon-group-label', text: grp.label }),
      ]));
    }
  }

  let lastKey = '';
  const update = (s) => {
    const key = [
      s.activeView,
      s.ribbonGroup || '',
      s.capture?.running ? 1 : 0,
      s.selectedPacket?.id || 0,
      s.terminal?.pty?.running ? 1 : 0,
      s.terminal?.alpine?.state || '',
      s.dumpFormat,
      s.inspectorTab,
    ].join('|');
    if (key === lastKey) return;
    lastKey = key;
    renderTabs(s.activeView);
    renderGroups(s);
  };

  store.subscribe(update);
  update(store.getState());

  return { el: root, refresh: () => { lastKey = ''; update(store.getState()); } };
}
