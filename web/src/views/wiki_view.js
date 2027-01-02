/**
 * wiki_view.js — ArchWiki-style hierarchical Markdown Wiki reader.
 *
 * Loads `/wiki/wiki_manifest.json` and individual `.md` articles on demand.
 * If the user opted out of the Wiki module in `readwire-installer`, it displays
 * a clean notice without breaking the workbench.
 */
import { clear, el } from '../core/dom.js';
import { renderMarkdown } from '../core/markdown.js';

export function createWikiView() {
  let manifest = null;
  let loadError = '';
  let activeId = '';
  const mdCache = new Map();
  const collapsedNodes = new Set();

  const searchInp = el('input', {
    class: 'input',
    placeholder: 'Filter Wiki articles (e.g. beacon, bluetooth, bedrock_open, rts, custom)...',
    style: 'flex:1 1 260px;',
  });

  const breadcrumbEl = el('span', { class: 'muted mono', style: 'font-size:11px;', text: '' });
  const sidebar = el('div', { class: 'pane-scroll', style: 'padding:8px;' });
  const reader = el('div', { class: 'pane-scroll selectable', style: 'padding:18px 24px;' });

  function findArticleById(nodes, id) {
    for (const n of nodes || []) {
      for (const a of n.articles || []) {
        if (a.id === id) return { article: a, path: [n.title] };
      }
      if (n.children) {
        const sub = findArticleById(n.children, id);
        if (sub) return { article: sub.article, path: [n.title, ...sub.path] };
      }
    }
    return null;
  }

  function findFirstArticle(nodes) {
    for (const n of nodes || []) {
      if (n.articles?.length) return n.articles[0].id;
      if (n.children?.length) {
        const id = findFirstArticle(n.children);
        if (id) return id;
      }
    }
    return '';
  }

  async function openArticle(id) {
    if (!manifest) return;
    const hit = findArticleById(manifest.categories, id);
    if (!hit) return;
    activeId = id;
    breadcrumbEl.textContent = hit.path.join(' › ');
    renderTree();

    const filePath = `/wiki/${hit.article.file}`;
    if (!mdCache.has(filePath)) {
      reader.innerHTML = '<div class="empty-state">Loading article…</div>';
      try {
        const resp = await fetch(filePath);
        if (!resp.ok) throw new Error(`Article file not installed (${hit.article.file})`);
        mdCache.set(filePath, await resp.text());
      } catch (err) {
        reader.innerHTML = `<div class="empty-state">${err.message}</div>`;
        return;
      }
    }
    reader.innerHTML = renderMarkdown(mdCache.get(filePath));
    reader.scrollTop = 0;
  }

  function nodeMatches(node, q) {
    if (!q) return true;
    if ((node.title || '').toLowerCase().includes(q)) return true;
    if ((node.articles || []).some((a) => `${a.title} ${a.id} ${a.summary || ''}`.toLowerCase().includes(q))) return true;
    return (node.children || []).some((c) => nodeMatches(c, q));
  }

  function renderNode(node, depth, q) {
    if (!nodeMatches(node, q)) return null;
    const key = `${depth}:${node.id}`;
    const isCollapsed = !q && collapsedNodes.has(key);

    const wrap = el('div', { style: `margin-left:${depth * 10}px;margin-bottom:4px;` });
    const hdr = el('button', {
      type: 'button',
      class: 'btn btn-ghost',
      style: 'width:100%;justify-content:flex-start;text-align:left;padding:4px 6px;font-size:11.5px;font-weight:700;',
      text: `${isCollapsed ? '▸' : '▾'} ${node.title}`,
      onClick: () => {
        if (collapsedNodes.has(key)) collapsedNodes.delete(key);
        else collapsedNodes.add(key);
        renderTree();
      },
    });
    wrap.appendChild(hdr);

    if (!isCollapsed) {
      const body = el('div', { style: 'margin-left:8px;border-left:1px solid var(--border);padding-left:6px;' });
      for (const a of node.articles || []) {
        if (q && !`${a.title} ${a.id} ${a.summary || ''} ${node.title}`.toLowerCase().includes(q)) continue;
        const isSel = a.id === activeId;
        body.appendChild(el('button', {
          type: 'button',
          class: `btn${isSel ? ' btn-primary' : ' btn-ghost'}`,
          style: 'width:100%;justify-content:flex-start;text-align:left;padding:4px 7px;margin:1px 0;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
          text: a.title,
          title: a.summary || a.title,
          onClick: () => openArticle(a.id),
        }));
      }
      for (const ch of node.children || []) {
        const kidEl = renderNode(ch, depth + 1, q);
        if (kidEl) body.appendChild(kidEl);
      }
      wrap.appendChild(body);
    }
    return wrap;
  }

  function renderTree() {
    clear(sidebar);
    if (!manifest) {
      sidebar.appendChild(el('div', { class: 'empty-state', text: loadError || 'Loading Wiki index…' }));
      return;
    }
    const q = searchInp.value.trim().toLowerCase();
    for (const cat of manifest.categories || []) {
      const nodeEl = renderNode(cat, 0, q);
      if (nodeEl) sidebar.appendChild(nodeEl);
    }
    if (sidebar.childElementCount === 0) {
      sidebar.appendChild(el('div', { class: 'empty-state', text: 'No matching articles.' }));
    }
  }

  searchInp.addEventListener('input', renderTree);

  async function ensureLoaded() {
    if (manifest || loadError) return;
    try {
      const resp = await fetch('/wiki/wiki_manifest.json');
      if (!resp.ok) throw new Error('Wiki module is not installed. Run readwire-installer to install Wiki categories.');
      manifest = await resp.json();
      if (!activeId) activeId = findFirstArticle(manifest.categories);
      renderTree();
      if (activeId) await openArticle(activeId);
    } catch (err) {
      loadError = err.message;
      renderTree();
      reader.innerHTML = `<div class="empty-state">${loadError}</div>`;
    }
  }

  const root = el('div', { class: 'split-v' }, [
    el('div', { class: 'pane-toolbar' }, [
      el('strong', { text: 'Readwire Wiki' }),
      searchInp,
      breadcrumbEl,
    ]),
    el('div', { class: 'split-h', style: 'grid-template-columns:310px 1fr;' }, [
      el('div', { class: 'pane border-right' }, [
        el('div', { class: 'pane-header', text: 'Wiki Categories' }),
        sidebar,
      ]),
      el('div', { class: 'pane' }, [
        el('div', { class: 'pane-header', text: 'Article' }),
        reader,
      ]),
    ]),
  ]);

  ensureLoaded();

  return {
    el: root,
    selectTopic: async (id) => {
      await ensureLoaded();
      if (manifest) await openArticle(id);
    },
  };
}
