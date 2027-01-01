/** Self-contained interactive terminal widget with resize tracking & context menu. */
import { clear, el, escapeHtml } from '../core/dom.js';
import { createScreenBuffer } from './screen_buffer.js';
import { createAnsiParser } from './ansi_parser.js';
import { encodeKeyEvent } from './key_encode.js';

export function createTerminalWidget({ onInput, onResize, contextMenu, onRestartAlpine }) {
  const buf = createScreenBuffer(100, 28);
  const parser = createAnsiParser(buf);
  const viewport = el('div', { class: 'term-viewport', tabindex: '0', 'aria-label': 'Interactive shell terminal' });

  let rafId = null;

  function renderRowHtml(row, isCursorRow, cursorCol) {
    let html = '';
    for (let i = 0; i < row.length; i++) {
      const cell = row[i];
      const ch = escapeHtml(cell.ch);
      const isCur = isCursorRow && i === cursorCol;
      if (isCur) {
        html += `<span class="term-cur">${ch}</span>`;
      } else if (cell.fg || cell.bg || cell.bold) {
        const style = [
          cell.fg ? `color:${cell.fg}` : '',
          cell.bg ? `background:${cell.bg}` : '',
          cell.bold ? 'font-weight:700' : '',
        ].filter(Boolean).join(';');
        html += `<span style="${style}">${ch}</span>`;
      } else {
        html += ch;
      }
    }
    return html;
  }

  function renderNow() {
    rafId = null;
    if (!buf.state.dirty) return;
    buf.state.dirty = false;
    const st = buf.state;
    const parts = [];
    for (const sbRow of st.scrollback.slice(-200)) {
      parts.push(`<div class="term-row">${renderRowHtml(sbRow, false, -1)}</div>`);
    }
    for (let r = 0; r < st.rows; r++) {
      parts.push(`<div class="term-row">${renderRowHtml(st.lines[r], r === st.cy, st.cx)}</div>`);
    }
    viewport.innerHTML = parts.join('');
    viewport.scrollTop = viewport.scrollHeight;
  }

  function scheduleRender() {
    if (rafId === null) rafId = requestAnimationFrame(renderNow);
  }

  function measureAndResize() {
    const rect = viewport.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 80) return;
    const probe = el('span', { text: 'MMMMMMMMMM', style: 'position:absolute;visibility:hidden;font-family:var(--font-mono);font-size:12.5px;' });
    viewport.appendChild(probe);
    const pr = probe.getBoundingClientRect();
    viewport.removeChild(probe);
    const cw = Math.max(6, pr.width / 10);
    const ch = Math.max(12, 12.5 * 1.35);
    const cols = Math.max(40, Math.min(220, Math.floor((rect.width - 24) / cw)));
    const rows = Math.max(10, Math.min(80, Math.floor((rect.height - 20) / ch)));
    if (cols !== buf.state.cols || rows !== buf.state.rows) {
      buf.resize(cols, rows);
      onResize?.(cols, rows);
      scheduleRender();
    }
  }

  function copySelection() {
    const sel = window.getSelection()?.toString() || '';
    if (!sel) return false;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(sel).catch(() => {});
    } else {
      try { document.execCommand('copy'); } catch { /* ignore */ }
    }
    return true;
  }

  async function pasteFromClipboard() {
    if (navigator.clipboard?.readText) {
      try {
        const txt = await navigator.clipboard.readText();
        if (txt) { onInput?.(txt); return; }
      } catch { /* fall through to prompt */ }
    }
    const manual = window.prompt('Paste text to send to terminal:');
    if (manual) onInput?.(manual);
  }

  viewport.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toUpperCase() === 'V') return; // let browser paste fire
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'v') return; // let browser paste fire
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toUpperCase() === 'C') {
      e.preventDefault();
      copySelection();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'c' && (window.getSelection()?.toString() || '')) {
      e.preventDefault();
      copySelection();
      return;
    }
    if (e.altKey) return; // let Alt+1..8 switch views
    const seq = encodeKeyEvent(e);
    if (seq !== null) {
      e.preventDefault();
      e.stopPropagation();
      onInput?.(seq);
    }
  });

  viewport.addEventListener('paste', (e) => {
    const txt = e.clipboardData?.getData('text');
    if (txt) {
      e.preventDefault();
      e.stopPropagation();
      onInput?.(txt);
    }
  });

  if (contextMenu) {
    contextMenu.bindContextMenu(viewport, () => [
      {
        label: 'Copy Selection',
        icon: 'copy',
        action: copySelection,
      },
      {
        label: 'Paste',
        icon: 'download',
        action: pasteFromClipboard,
      },
      { type: 'separator' },
      { label: 'Send Ctrl+C', icon: 'stop', action: () => onInput?.('\x03') },
      { label: 'Clear Screen', icon: 'trash', action: () => { buf.reset(); scheduleRender(); } },
      { type: 'separator' },
      { label: 'Restart Alpine Shell', icon: 'refresh', action: () => onRestartAlpine?.() },
    ]);
  }

  const ro = new ResizeObserver(measureAndResize);
  ro.observe(viewport);

  return {
    el: viewport,
    writeBytes(bytes) {
      parser.feedBytes(bytes);
      scheduleRender();
    },
    writeText(text) {
      parser.feedText(text);
      scheduleRender();
    },
    reset() {
      buf.reset();
      scheduleRender();
    },
    focus() {
      viewport.focus();
    },
    getSize: () => ({ cols: buf.state.cols, rows: buf.state.rows }),
    measureAndResize,
    destroy() {
      ro.disconnect();
      clear(viewport);
    },
  };
}
