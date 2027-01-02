/**
 * Modal for inspecting translated unencrypted byte/hex fields and payloads.
 */
import { el } from '../core/dom.js';
import { icon } from '../core/icons.js';

export function openTranslateModal({ title, items }) {
  const body = el('div', { class: 'pane-scroll', style: 'max-height:65vh;padding:12px;display:flex;flex-direction:column;gap:10px;' });

  if (!items || items.length === 0) {
    body.appendChild(el('div', { class: 'empty-state', text: 'No raw byte/hex fields found to translate in this selection.' }));
  } else {
    for (const item of items) {
      const badgeCls = item.encrypted ? 'warn' : (item.translatable ? 'ok' : '');
      const card = el('div', {
        style: 'border:1px solid var(--border);border-radius:6px;padding:10px;background:var(--surface-2, rgba(255,255,255,0.02));display:flex;flex-direction:column;gap:6px;',
      }, [
        el('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;' }, [
          el('strong', { class: 'mono', style: 'font-size:12px;', text: `${item.title} (${item.length} B @${item.offset})` }),
          el('span', { class: `chip ${badgeCls}`, text: item.status }),
        ]),
        item.special ? el('div', { class: 'mono', style: 'color:var(--accent);font-size:12px;', text: item.special }) : null,
        item.translatable && !item.encrypted
          ? el('div', {}, [
              el('div', { class: 'muted', style: 'font-size:11px;margin-bottom:2px;', text: 'Decoded ASCII / UTF-8:' }),
              el('pre', { class: 'console-out selectable', style: 'margin:0;padding:6px 8px;white-space:pre-wrap;word-break:break-all;', text: item.text }),
            ])
          : el('div', { class: 'muted', style: 'font-size:11px;', text: item.encrypted ? 'Skipped plaintext translation: payload appears encrypted or high-entropy.' : 'No printable ASCII/UTF-8 text detected in these bytes.' }),
        (item.strings && item.strings.length > 0 && !item.encrypted)
          ? el('div', { class: 'mono', style: 'font-size:11px;', text: `Extracted strings: ${item.strings.map((s) => JSON.stringify(s)).join(', ')}` })
          : null,
        el('details', {}, [
          el('summary', { class: 'muted', style: 'font-size:11px;cursor:pointer;', text: 'Raw Hex' }),
          el('pre', { class: 'console-out selectable', style: 'margin:4px 0 0;padding:6px 8px;white-space:pre-wrap;word-break:break-all;', text: item.hex }),
        ]),
      ]);
      body.appendChild(card);
    }
  }

  const close = () => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  };

  const dialog = el('div', {
    class: 'modal-dialog',
    style: 'width:min(760px,95vw);',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title || 'Translate Unencrypted Data',
    onClick: (e) => e.stopPropagation(),
  }, [
    el('div', { class: 'modal-header' }, [
      el('span', { class: 'mono', text: title || 'Translate Unencrypted Data' }),
      el('button', { type: 'button', class: 'btn btn-ghost btn-icon', html: icon('x'), onClick: close }),
    ]),
    body,
    el('div', { class: 'modal-footer' }, [
      el('button', { type: 'button', class: 'btn btn-primary', text: 'Close', onClick: close }),
    ]),
  ]);

  const backdrop = el('div', { class: 'modal-backdrop', onClick: close }, [dialog]);
  document.body.appendChild(backdrop);
  document.addEventListener('keydown', onKey);
}
