/** Physical & Virtual Interfaces Workbench view with interactive click/context management. */
import { clear, el } from '../core/dom.js';
import { icon } from '../core/icons.js';

export function createInterfacesView({ store, drivers, commands, contextMenu }) {
  const body = el('tbody');
  const countLabel = el('span', { class: 'mono muted', text: '0 interfaces' });
  const actionBar = el('div', { class: 'pane-toolbar hidden', style: 'background:var(--surface-panel);border-bottom:1px solid var(--border);' });
  let selectedName = '';

  function isDeletable(it) {
    if (!it) return false;
    const vlist = store.getState().virtualInterfaces || [];
    if (vlist.some((v) => v.name === it.name)) return true;
    return /^(mon\d*|dummy\d*|veth\d*|\w+\.\d+)$/i.test(it.name);
  }

  function isWifiOrMonitor(it) {
    if (!it) return false;
    return /^(mon|wl|wlan)/i.test(it.name) || String(it.description || '').toLowerCase().includes('wireless') || String(it.description || '').toLowerCase().includes('monitor');
  }

  async function runIfaceAction(fn, okMsg) {
    try {
      await fn();
      store.setState({ alert: { kind: 'ok', text: okMsg } });
      await commands.run('app.refreshAll');
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  }

  function getMenuItems(it) {
    const items = [
      {
        label: it.up ? 'Bring Interface DOWN' : 'Bring Interface UP',
        icon: it.up ? 'stop' : 'play',
        action: () => runIfaceAction(
          () => drivers.capture.setInterfaceState(it.name, !it.up),
          `Set interface '${it.name}' ${!it.up ? 'UP' : 'DOWN'}.`,
        ),
      },
      {
        label: 'Rename Interface…',
        icon: 'code',
        action: () => {
          const next = window.prompt(`Rename interface '${it.name}' to:`, it.name);
          if (next && next.trim() && next.trim() !== it.name) {
            const nn = next.trim();
            runIfaceAction(() => drivers.capture.renameInterface(it.name, nn), `Renamed '${it.name}' to '${nn}'.`).then(() => {
              selectedName = nn;
            });
          }
        },
      },
    ];
    if (isWifiOrMonitor(it)) {
      items.push({
        label: 'Set Wi-Fi Channel…',
        icon: 'radar',
        action: () => {
          const ch = window.prompt(`Set Wi-Fi channel (1–196) for '${it.name}':`, '6');
          if (ch && /^\d+$/.test(ch.trim())) {
            runIfaceAction(() => drivers.capture.setInterfaceChannel(it.name, parseInt(ch.trim(), 10)), `Set '${it.name}' to channel ${ch.trim()}.`);
          }
        },
      });
    }
    if (isDeletable(it)) {
      items.push({ type: 'separator' });
      items.push({
        label: 'Delete Interface',
        icon: 'trash',
        action: () => {
          if (window.confirm(`Delete virtual/monitor interface '${it.name}'?`)) {
            runIfaceAction(() => drivers.capture.deleteVirtualInterface(it.name), `Deleted interface '${it.name}'.`).then(() => {
              if (selectedName === it.name) selectedName = '';
            });
          }
        },
      });
    }
    return items;
  }

  function renderActionBar(list) {
    clear(actionBar);
    const it = list.find((x) => x.name === selectedName);
    if (!it) {
      actionBar.classList.add('hidden');
      return;
    }
    actionBar.classList.remove('hidden');
    actionBar.appendChild(el('strong', { class: 'mono', text: it.name }));
    actionBar.appendChild(el('span', { class: `chip ${it.up ? 'ok' : ''}`, text: it.up ? 'UP' : 'DOWN' }));

    actionBar.appendChild(el('button', {
      type: 'button',
      class: 'btn',
      text: it.up ? 'Bring DOWN' : 'Bring UP',
      onClick: () => getMenuItems(it)[0].action(),
    }));
    actionBar.appendChild(el('button', {
      type: 'button',
      class: 'btn',
      text: 'Rename…',
      onClick: () => getMenuItems(it)[1].action(),
    }));
    if (isWifiOrMonitor(it)) {
      actionBar.appendChild(el('button', {
        type: 'button',
        class: 'btn',
        text: 'Set Channel…',
        onClick: () => {
          const ch = window.prompt(`Set Wi-Fi channel (1–196) for '${it.name}':`, '6');
          if (ch && /^\d+$/.test(ch.trim())) {
            runIfaceAction(() => drivers.capture.setInterfaceChannel(it.name, parseInt(ch.trim(), 10)), `Set '${it.name}' to channel ${ch.trim()}.`);
          }
        },
      }));
    }
    if (isDeletable(it)) {
      actionBar.appendChild(el('button', {
        type: 'button',
        class: 'btn btn-danger',
        text: 'Delete',
        onClick: () => {
          if (window.confirm(`Delete interface '${it.name}'?`)) {
            runIfaceAction(() => drivers.capture.deleteVirtualInterface(it.name), `Deleted interface '${it.name}'.`).then(() => {
              selectedName = '';
            });
          }
        },
      }));
    }
  }

  function openCreateDialog() {
    const ifaces = store.getState().interfaces || [];
    const nameInp = el('input', { class: 'input', placeholder: 'e.g. mon0, dummy0, eth0.10', required: true });
    const typeSel = el('select', { class: 'select' }, [
      el('option', { value: 'dummy', text: 'dummy (virtual L2)' }),
      el('option', { value: 'monitor', text: 'monitor (Wi-Fi)' }),
      el('option', { value: 'veth', text: 'veth (pair)' }),
      el('option', { value: 'vlan', text: 'vlan (802.1Q)' }),
    ]);
    const parentSel = el('select', { class: 'select' }, [
      el('option', { value: '', text: 'Select existing interface…' }),
      ...ifaces.map((it) => el('option', { value: it.name, text: `${it.name}${it.up ? ' (UP)' : ''}` })),
    ]);
    const peerInp = el('input', { class: 'input', placeholder: 'e.g. veth1' });
    const vlanInp = el('input', { class: 'input', type: 'number', min: '1', max: '4094', placeholder: '10' });
    const chanInp = el('input', { class: 'input', type: 'number', min: '1', max: '196', placeholder: '6 (optional)' });
    const ipInp = el('input', { class: 'input mono', placeholder: '10.10.0.1/24 (optional)' });
    const mtuInp = el('input', { class: 'input', type: 'number', min: '68', max: '9000', placeholder: '1500 (optional)' });
    const upChk = el('input', { type: 'checkbox', checked: true });
    const errEl = el('div', { class: 'modal-error hidden' });

    const parentRow = el('div', { class: 'field' }, [el('label', { text: 'Parent Interface' }), parentSel]);
    const peerRow = el('div', { class: 'field' }, [el('label', { text: 'Peer Interface' }), peerInp]);
    const vlanRow = el('div', { class: 'field' }, [el('label', { text: 'VLAN ID (1–4094)' }), vlanInp]);
    const chanRow = el('div', { class: 'field' }, [el('label', { text: 'Wi-Fi Channel' }), chanInp]);

    function syncTypeFields() {
      const t = typeSel.value;
      parentRow.classList.toggle('hidden', t !== 'monitor' && t !== 'vlan');
      peerRow.classList.toggle('hidden', t !== 'veth');
      vlanRow.classList.toggle('hidden', t !== 'vlan');
      chanRow.classList.toggle('hidden', t !== 'monitor');
    }
    typeSel.addEventListener('change', syncTypeFields);
    syncTypeFields();

    const close = () => { document.removeEventListener('keydown', onKey); backdrop.remove(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };

    const submitBtn = el('button', { type: 'submit', class: 'btn btn-primary', text: 'Create Interface' });
    const form = el('form', {
      class: 'modal-body',
      onSubmit: async (e) => {
        e.preventDefault();
        errEl.classList.add('hidden');
        const spec = {
          name: nameInp.value.trim(),
          type: typeSel.value,
          parent: parentSel.value,
          peer: peerInp.value.trim(),
          ip_cidr: ipInp.value.trim(),
          vlan_id: vlanInp.value ? parseInt(vlanInp.value, 10) : 0,
          channel: chanInp.value ? parseInt(chanInp.value, 10) : 0,
          mtu: mtuInp.value ? parseInt(mtuInp.value, 10) : 0,
          bring_up: upChk.checked ? 1 : 0,
        };
        if (!spec.name) {
          errEl.textContent = 'Interface name is required.';
          errEl.classList.remove('hidden');
          return;
        }
        submitBtn.disabled = true;
        try {
          await drivers.capture.createVirtualInterface(spec);
          store.setState({ alert: { kind: 'ok', text: `Created interface '${spec.name}' (${spec.type}).` } });
          close();
          commands.run('app.refreshAll');
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.remove('hidden');
          submitBtn.disabled = false;
        }
      },
    }, [
      el('div', { class: 'modal-grid' }, [
        el('div', { class: 'field' }, [el('label', { text: 'Interface Name' }), nameInp]),
        el('div', { class: 'field' }, [el('label', { text: 'Type' }), typeSel]),
        parentRow, peerRow, vlanRow, chanRow,
        el('div', { class: 'field' }, [el('label', { text: 'IP / CIDR' }), ipInp]),
        el('div', { class: 'field' }, [el('label', { text: 'MTU' }), mtuInp]),
      ]),
      el('label', { class: 'checkbox-row' }, [upChk, el('span', { text: 'Bring interface UP immediately' })]),
      errEl,
      el('div', { class: 'modal-footer' }, [
        el('button', { type: 'button', class: 'btn', text: 'Cancel', onClick: close }),
        submitBtn,
      ]),
    ]);

    const dialog = el('div', {
      class: 'modal-dialog',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Create Virtual Interface',
      onClick: (e) => e.stopPropagation(),
    }, [
      el('div', { class: 'modal-header' }, [
        el('span', { text: 'Create Virtual Interface' }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-icon', title: 'Close', html: icon('x'), onClick: close }),
      ]),
      form,
    ]);

    const backdrop = el('div', { class: 'modal-backdrop', onClick: close }, [dialog]);
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey);
    nameInp.focus();
  }

  const createBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
    html: `${icon('plus')}<span>Create Interface</span>`,
    onClick: openCreateDialog,
  });

  const root = el('div', { class: 'split-v' }, [
    el('div', { class: 'pane-toolbar' }, [
      createBtn,
      countLabel,
      el('span', { class: 'muted', style: 'margin-left:auto;font-size:11px;', text: 'Click or right-click any interface to manage it' }),
    ]),
    actionBar,
    el('div', { class: 'pane', style: 'flex:1 1 auto;' }, [
      el('div', { class: 'pane-header', text: 'System Network Interfaces' }),
      el('div', { class: 'pane-scroll' }, [
        el('table', { class: 'data-table' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', { text: 'Name' }),
            el('th', { text: 'State' }),
            el('th', { text: 'Addresses' }),
            el('th', { text: 'Description' }),
          ])]),
          body,
        ]),
      ]),
    ]),
  ]);

  function renderTable(list) {
    countLabel.textContent = `${list.length} interface${list.length === 1 ? '' : 's'}`;
    clear(body);
    for (const it of list) {
      const tr = el('tr', {
        class: it.name === selectedName ? 'selected' : '',
        style: 'cursor:pointer;',
        onClick: () => {
          selectedName = it.name;
          renderTable(list);
          renderActionBar(list);
        },
      }, [
        el('td', { class: 'mono', text: it.name }),
        el('td', {}, [el('span', { class: `chip ${it.up ? 'ok' : ''}`, text: it.up ? 'UP' : 'DOWN' })]),
        el('td', { class: 'mono muted', text: (it.addresses || []).join(', ') || '—' }),
        el('td', { class: 'muted', text: it.description || '—' }),
      ]);
      if (contextMenu) {
        contextMenu.bindContextMenu(tr, () => {
          selectedName = it.name;
          renderTable(list);
          renderActionBar(list);
          return getMenuItems(it);
        });
      }
      body.appendChild(tr);
    }
  }

  store.subscribe((s) => {
    const list = s.interfaces || [];
    renderTable(list);
    renderActionBar(list);
  });

  return { el: root };
}
