/**
 * wiki_view.js — Modular Readwire Encyclopedia & Reference Wiki.
 *
 * Dynamically loads `../wiki/index.js` so users who opt out of the Wiki
 * module during installation still get a clean, error-free workbench.
 */
import { clear, el } from '../core/dom.js';

export function createWikiView() {
  let articles = [];
  let loaded = false;
  let loadError = '';
  let activeId = 'quickstart';
  let activeLevel = 'All';

  const searchInp = el('input', {
    class: 'input',
    placeholder: 'Search Wiki articles (e.g. radiotap, beacon, .trs, bpf, wpa2)…',
    style: 'flex:1 1 240px;',
  });

  const levelSel = el('select', { class: 'select' }, [
    el('option', { value: 'All', text: 'All Levels' }),
    el('option', { value: 'Beginner', text: 'Beginner' }),
    el('option', { value: 'Intermediate', text: 'Intermediate' }),
    el('option', { value: 'Expert', text: 'Expert' }),
  ]);

  const countChip = el('span', { class: 'chip info', text: 'Loading…' });
  const sidebar = el('div', { class: 'pane-scroll', style: 'padding:8px;' });
  const reader = el('div', { class: 'pane-scroll', style: 'padding:18px 22px;' });

  function renderArticle(art) {
    clear(reader);
    if (!loaded) {
      reader.appendChild(el('div', { class: 'empty-state', text: loadError || 'Loading Wiki…' }));
      return;
    }
    if (!art) {
      reader.appendChild(el('div', { class: 'empty-state', text: 'Select an article from the Wiki index.' }));
      return;
    }

    const lvlCls = art.level === 'Expert' ? 'warn' : (art.level === 'Intermediate' ? 'info' : 'ok');
    reader.appendChild(el('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;' }, [
      el('span', { class: 'chip', text: art.category }),
      el('span', { class: `chip ${lvlCls}`, text: art.level }),
    ]));
    reader.appendChild(el('h2', { style: 'margin:4px 0 6px;font-size:18px;', text: art.title }));
    reader.appendChild(el('p', { class: 'muted', style: 'margin:0 0 16px;font-size:12.5px;', text: art.summary }));

    for (const sec of art.sections || []) {
      const box = el('section', {
        style: 'margin-bottom:16px;padding:12px 14px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2, rgba(255,255,255,0.015));',
      }, [
        el('h3', { style: 'margin:0 0 8px;font-size:13.5px;color:var(--accent);', text: sec.heading }),
      ]);

      const raw = String(sec.body || '');
      const parts = raw.split(/```[\w]*\n?/);
      parts.forEach((chunk, idx) => {
        const trimmed = chunk.replace(/\n$/, '');
        if (!trimmed) return;
        if (idx % 2 === 1) {
          box.appendChild(el('pre', {
            class: 'console-out selectable mono',
            style: 'margin:8px 0;padding:10px;overflow-x:auto;',
            text: trimmed,
          }));
        } else {
          for (const line of trimmed.split('\n')) {
            if (!line.trim()) continue;
            box.appendChild(el('p', {
              class: 'selectable',
              style: 'margin:0 0 6px;font-size:12.5px;line-height:1.55;',
              text: line,
            }));
          }
        }
      });

      reader.appendChild(box);
    }
  }

  function renderSidebar() {
    clear(sidebar);
    if (!loaded) {
      sidebar.appendChild(el('div', { class: 'muted', style: 'padding:10px;font-size:11.5px;', text: loadError || 'Loading…' }));
      return;
    }

    const q = searchInp.value.trim().toLowerCase();
    const filtered = articles.filter((a) => {
      if (activeLevel !== 'All' && a.level !== activeLevel) return false;
      if (!q) return true;
      const hay = `${a.category} ${a.level} ${a.title} ${a.summary} ${a.sections.map((s) => `${s.heading} ${s.body}`).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });

    countChip.textContent = `${filtered.length} / ${articles.length} articles`;
    const byCat = new Map();
    for (const a of filtered) {
      if (!byCat.has(a.category)) byCat.set(a.category, []);
      byCat.get(a.category).push(a);
    }

    if (byCat.size === 0) {
      sidebar.appendChild(el('div', { class: 'empty-state', text: 'No matching Wiki articles.' }));
      return;
    }

    for (const [cat, list] of byCat.entries()) {
      sidebar.appendChild(el('div', {
        class: 'muted',
        style: 'font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;padding:8px 6px 4px;',
        text: cat,
      }));
      for (const a of list) {
        const isSel = a.id === activeId;
        sidebar.appendChild(el('button', {
          type: 'button',
          class: `btn${isSel ? ' btn-primary' : ' btn-ghost'}`,
          style: 'width:100%;justify-content:space-between;text-align:left;margin-bottom:2px;padding:6px 8px;font-size:12px;',
          onClick: () => {
            activeId = a.id;
            renderSidebar();
            renderArticle(a);
          },
        }, [
          el('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', text: a.title }),
          el('span', { class: 'muted', style: 'font-size:10px;flex:0 0 auto;', text: a.level }),
        ]));
      }
    }
  }

  searchInp.addEventListener('input', renderSidebar);
  levelSel.addEventListener('change', () => {
    activeLevel = levelSel.value;
    renderSidebar();
  });

  async function ensureLoaded() {
    if (loaded) return;
    try {
      const mod = await import('../wiki/index.js');
      articles = Array.isArray(mod.WIKI_ARTICLES) ? mod.WIKI_ARTICLES : [];
      loaded = true;
      if (articles.length > 0 && !articles.some((a) => a.id === activeId)) {
        activeId = articles[0].id;
      }
    } catch {
      loaded = true;
      loadError = 'Wiki module is not installed in this Readwire build. Run readwire-installer to add the optional Wiki component.';
      countChip.textContent = 'Not installed';
    }
    renderSidebar();
    renderArticle(articles.find((a) => a.id === activeId) || articles[0] || null);
  }

  const root = el('div', { class: 'split-v' }, [
    el('div', { class: 'pane-toolbar' }, [
      el('strong', { text: 'Readwire Wiki' }),
      countChip,
      searchInp,
      el('label', { text: 'Level' }),
      levelSel,
    ]),
    el('div', { class: 'split-h', style: 'grid-template-columns:300px 1fr;' }, [
      el('div', { class: 'pane border-right' }, [
        el('div', { class: 'pane-header', text: 'Articles & Guides' }),
        sidebar,
      ]),
      el('div', { class: 'pane' }, [
        el('div', { class: 'pane-header', text: 'Article Reader' }),
        reader,
      ]),
    ]),
  ]);

  ensureLoaded();

  return {
    el: root,
    selectTopic: async (id) => {
      await ensureLoaded();
      const hit = articles.find((a) => a.id === id);
      if (hit) {
        activeId = hit.id;
        renderSidebar();
        renderArticle(hit);
      }
    },
  };
}
