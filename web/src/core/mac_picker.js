/**
 * mac_picker.js — Reusable MAC input with a live helper dropdown of captured MACs.
 *
 * Users can still type any MAC address or `{var}` manually, OR click the `▾`
 * button to pick from discovered APs and Clients (showing Beacon SSIDs, roles,
 * channels, and packet counts). Right-clicking any row in the dropdown opens
 * "Follow Conversation" and "Show Basic Information".
 */
import { clear, el } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { buildMacDirectory } from './mac_directory.js';
import { openMacInfoModal } from '../views/mac_info_modal.js';

export function createMacInput({
  value = '',
  placeholder = 'ff:ff:ff:ff:ff:ff or {var}',
  store,
  contextMenu = null,
  commands = null,
  onChange,
}) {
  const inp = el('input', {
    class: 'input mono',
    value,
    placeholder,
    style: 'flex:1 1 auto;min-width:140px;',
  });

  inp.addEventListener('input', () => onChange?.(inp.value));

  const toggleBtn = el('button', {
    type: 'button',
    class: 'btn',
    title: 'Pick from captured MAC addresses (right-click items for info/conversation)',
    style: 'padding:0 8px;flex:0 0 auto;',
    html: `${icon('chevD')}`,
  });

  let popup = null;

  function closePopup() {
    if (popup) {
      popup.remove();
      popup = null;
    }
    document.removeEventListener('mousedown', onDocMouseDown);
    document.removeEventListener('keydown', onDocKey);
  }

  function onDocMouseDown(e) {
    if (popup && !popup.contains(e.target) && e.target !== toggleBtn && !toggleBtn.contains(e.target)) {
      // Keep popup open if user is clicking inside a floating context menu
      if (e.target.closest?.('.popup-menu')) return;
      closePopup();
    }
  }

  function onDocKey(e) {
    if (e.key === 'Escape') closePopup();
  }

  function openPopup() {
    closePopup();
    const entries = buildMacDirectory(store?.getState()?.packets || []);
    const searchInp = el('input', {
      class: 'input',
      placeholder: 'Filter MAC, AP SSID, or role (AP / Client)…',
      style: 'width:100%;margin-bottom:6px;',
    });
    const listBox = el('div', {
      style: 'max-height:240px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;',
    });

    function renderList() {
      const q = searchInp.value.trim().toLowerCase();
      clear(listBox);
      const filtered = entries.filter((e) => {
        if (!q) return true;
        return e.mac.includes(q)
          || e.role.toLowerCase().includes(q)
          || e.primaryName.toLowerCase().includes(q);
      });

      if (filtered.length === 0) {
        listBox.appendChild(el('div', {
          class: 'muted',
          style: 'padding:10px;text-align:center;font-size:11px;',
          text: entries.length === 0 ? 'No MACs captured yet. Type a MAC manually or start Capture.' : 'No matching MACs.',
        }));
        return;
      }

      for (const entry of filtered) {
        const badgeCls = entry.isAp ? 'ok' : (entry.isClient ? 'info' : '');
        const row = el('div', {
          class: 'tree-row',
          style: 'padding:5px 7px;border-radius:4px;cursor:pointer;display:flex;align-items:center;gap:6px;',
          title: 'Left-click to select · Right-click for Follow Conversation / Show Basic Information',
          onClick: () => {
            inp.value = entry.mac;
            onChange?.(entry.mac);
            closePopup();
          },
        }, [
          el('span', { class: `chip ${badgeCls}`, style: 'font-size:10px;', text: entry.role }),
          el('span', { class: 'mono', style: 'font-size:11.5px;', text: entry.mac }),
          entry.primaryName
            ? el('span', { style: 'font-size:11px;color:var(--accent);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:160px;', text: entry.primaryName })
            : null,
          entry.channel
            ? el('span', { class: 'muted', style: 'font-size:10.5px;', text: `ch ${entry.channel}` })
            : null,
          el('span', { class: 'muted mono', style: 'margin-left:auto;font-size:10.5px;', text: `${entry.packets}` }),
        ]);

        if (contextMenu) {
          contextMenu.bindContextMenu(row, () => [
            {
              label: `Select ${entry.mac}`,
              icon: 'check',
              action: () => {
                inp.value = entry.mac;
                onChange?.(entry.mac);
                closePopup();
              },
            },
            {
              label: 'Show Basic Information',
              icon: 'info',
              action: () => {
                closePopup();
                openMacInfoModal({ entry, commands });
              },
            },
            {
              label: 'Follow Conversation',
              icon: 'activity',
              disabled: !commands,
              action: () => {
                closePopup();
                commands?.run('packet.followConversation', { src: entry.mac, dst: '' });
              },
            },
            entry.topPeer ? {
              label: `Follow Conversation with ${entry.topPeer}`,
              icon: 'activity',
              disabled: !commands,
              action: () => {
                closePopup();
                commands?.run('packet.followConversation', { src: entry.mac, dst: entry.topPeer });
              },
            } : null,
            { type: 'separator' },
            {
              label: 'Copy MAC Address',
              icon: 'copy',
              action: () => navigator.clipboard?.writeText(entry.mac),
            },
          ].filter(Boolean));
        }

        listBox.appendChild(row);
      }
    }

    searchInp.addEventListener('input', renderList);
    renderList();

    const rect = inp.getBoundingClientRect();
    const width = Math.max(360, rect.width + 32);
    const left = Math.min(window.innerWidth - width - 12, Math.max(8, rect.left));
    const top = Math.min(window.innerHeight - 310, rect.bottom + 4);

    popup = el('div', {
      class: 'popup-menu',
      style: `left:${left}px;top:${top}px;width:${width}px;padding:8px;z-index:450;`,
    }, [
      el('div', { class: 'muted', style: 'font-size:10.5px;margin-bottom:4px;', text: `Captured MACs (${entries.length}) · Left-click to fill · Right-click for info & conversation` }),
      searchInp,
      listBox,
    ]);

    document.body.appendChild(popup);
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onDocKey);
    searchInp.focus();
  }

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (popup) closePopup();
    else openPopup();
  });

  const wrap = el('div', { style: 'display:flex;align-items:center;gap:4px;width:100%;' }, [inp, toggleBtn]);
  return { el: wrap, input: inp };
}
