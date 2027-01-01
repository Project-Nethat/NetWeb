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

  viewport.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.key.toUpperCase() === 'V') return; // let paste fire
    if (e.ctrlKey && e.shiftKey && e.key.toUpperCase() === 'C') return; // let copy fire
    if (e.altKey) return; // let Alt+1..6 switch views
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
      onInput?.(txt);
    }
  });

  if (contextMenu) {
    contextMenu.bindContextMenu(viewport, () => [
      {
        label: 'Copy Selection',
        icon: 'copy',
        action: () => {
          const sel = window.getSelection()?.toString();
          if (sel) navigator.clipboard?.writeText(sel);
        },
      },
      {
        label: 'Paste',
        icon: 'download',
        action: async () => {
          const txt = await navigator.clipboard?.readText?.();
          if (txt) onInput?.(txt);
        },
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
