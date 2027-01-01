/**
 * Modular 4-zone Workbench AppShell:
 *   1. Top Menu Bar (30px)
 *   2. Contextual Ribbon / Command Bar (58px)
 *   3. Main SPA Workspace (flex-grow, min-h-0, state preserved per view)
 *   4. Bottom Status Bar (26px)
 */
import { el } from '../core/dom.js';
import { createMenuBar } from './menu_bar.js';
import { createRibbon } from './ribbon.js';
import { createStatusBar } from './status_bar.js';
import { createAlertBar } from './alert_bar.js';

export function createAppShell({
  mountEl,
  store,
  commands,
  contextMenu,
  menus,
  ribbonTabs,
  getRibbonGroups,
  views,
}) {
  const viewEls = new Map();
  const workspace = el('main', { class: 'workspace' });

  for (const [id, view] of Object.entries(views)) {
    const wrap = el('section', {
      class: 'workspace-view',
      dataset: { view: id },
    }, [view.el]);
    viewEls.set(id, wrap);
    workspace.appendChild(wrap);
  }

  const selectView = (id) => {
    if (!viewEls.has(id)) id = 'capture';
    if (window.location.hash !== `#/${id}`) {
      window.location.hash = `#/${id}`;
    }
    store.setState({ activeView: id });
  };

  const menuBar = createMenuBar({ menus, contextMenu, store });
  const ribbon = createRibbon({
    tabs: ribbonTabs,
    getGroups: getRibbonGroups,
    commands,
    contextMenu,
    store,
    onSelectView: selectView,
  });
  const alertBar = createAlertBar({ store });
  const statusBar = createStatusBar({ store });

  mountEl.appendChild(menuBar.el);
  mountEl.appendChild(ribbon.el);
  mountEl.appendChild(alertBar.el);
  mountEl.appendChild(workspace);
  mountEl.appendChild(statusBar.el);

  let currentView = null;
  const syncActiveView = (state) => {
    const next = viewEls.has(state.activeView) ? state.activeView : 'capture';
    if (next === currentView) return;
    if (currentView && views[currentView]?.onHide) views[currentView].onHide();
    viewEls.forEach((node, id) => node.classList.toggle('active', id === next));
    currentView = next;
    views[next]?.onShow?.();
  };

  store.subscribe(syncActiveView);

  window.addEventListener('hashchange', () => {
    const route = window.location.hash.replace(/^#\/?/, '').trim();
    if (route && viewEls.has(route) && route !== store.getState().activeView) {
      store.setState({ activeView: route });
    }
  });

  const initialRoute = window.location.hash.replace(/^#\/?/, '').trim();
  const startView = viewEls.has(initialRoute) ? initialRoute : 'capture';
  store.setState({ activeView: startView });
  syncActiveView(store.getState());

  return { selectView, refreshRibbon: ribbon.refresh };
}
