/**
 * mac_info_modal.js — "Show Basic Information" modal for a discovered MAC address.
 *
 * Displays whether the device is an Access Point (AP) or Client, MAC address
 * flags (universal vs randomized), traffic counts, and any extracted Beacon /
 * Probe Response details (SSID, channel, security, interval, signal, peers).
 */
import { el } from '../core/dom.js';
import { formatBytes, formatTimeUs } from '../core/format.js';
import { icon } from '../core/icons.js';
import { describeMacFlags } from '../core/mac_directory.js';

function infoRow(label, value) {
  return el('div', { style: 'display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.05);font-size:12px;' }, [
    el('span', { class: 'muted', text: label }),
    el('span', { class: 'mono selectable', style: 'text-align:right;', text: String(value || '—') }),
  ]);
}

export function openMacInfoModal({ entry, commands = null }) {
  if (!entry) return;

  const roleCls = entry.isAp ? 'ok' : (entry.isClient ? 'info' : '');
  const roleText = entry.isAp
    ? 'Access Point (AP)'
    : entry.isClient
      ? 'Client (Station)'
      : 'Network Peer (Unknown Role)';
  const flags = describeMacFlags(entry.mac);

  const body = el('div', { class: 'pane-scroll', style: 'max-height:68vh;padding:14px;display:flex;flex-direction:column;gap:12px;' }, [
    el('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;' }, [
      el('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
        el('strong', { class: 'mono selectable', style: 'font-size:14px;', text: entry.mac }),
        el('span', { class: `chip ${roleCls}`, text: roleText }),
        ...flags.map((fl) => el('span', { class: 'chip', text: fl })),
      ]),
    ]),

    el('div', { style: 'border:1px solid var(--border);border-radius:6px;padding:10px;' }, [
      el('div', { style: 'font-weight:600;font-size:12px;margin-bottom:6px;', text: 'Traffic & Activity Summary' }),
      infoRow('Packets Seen', entry.packets),
      infoRow('Total Bytes', formatBytes(entry.bytes)),
      infoRow('First Seen', entry.firstTs ? formatTimeUs(entry.firstTs) : '—'),
      infoRow('Last Seen', entry.lastTs ? formatTimeUs(entry.lastTs) : '—'),
      infoRow('Top Peer MAC', entry.topPeer || '—'),
    ]),
  ]);

  if (entry.isAp) {
    body.appendChild(el('div', { style: 'border:1px solid var(--border);border-radius:6px;padding:10px;' }, [
      el('div', { style: 'font-weight:600;font-size:12px;margin-bottom:6px;', text: 'Access Point Details (from Beacon / Probe Response)' }),
      infoRow('Advertised SSID(s)', entry.ssidList.length ? entry.ssidList.join(', ') : '<hidden or not yet decoded>'),
      infoRow('BSSID', entry.bssid || entry.mac),
      infoRow('Channel', entry.channel ? `Ch ${entry.channel}` : '—'),
      infoRow('Security / Cipher', entry.security || '—'),
      infoRow('Beacon Interval', entry.beaconInterval ? `${entry.beaconInterval} TU` : '—'),
      infoRow('Capabilities', entry.capabilities || '—'),
      infoRow('Last Signal', entry.signalDbm || '—'),
      infoRow('Beacons Observed', entry.beaconCount),
    ]));
  } else if (entry.isClient) {
    body.appendChild(el('div', { style: 'border:1px solid var(--border);border-radius:6px;padding:10px;' }, [
      el('div', { style: 'font-weight:600;font-size:12px;margin-bottom:6px;', text: 'Client Station Details (from Probe Requests)' }),
      infoRow('Probe Requests Sent', entry.probeReqCount),
      infoRow('Probed SSIDs', entry.probedList.length ? entry.probedList.join(', ') : '<broadcast / wildcard only>'),
    ]));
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
    style: 'width:min(560px,94vw);',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': `MAC Info: ${entry.mac}`,
    onClick: (e) => e.stopPropagation(),
  }, [
    el('div', { class: 'modal-header' }, [
      el('span', { class: 'mono', text: `Device Information — ${entry.mac}` }),
      el('button', { type: 'button', class: 'btn btn-ghost btn-icon', html: icon('x'), onClick: close }),
    ]),
    body,
    el('div', { class: 'modal-footer' }, [
      commands ? el('button', {
        type: 'button',
        class: 'btn',
        text: 'Follow Conversation',
        onClick: () => {
          close();
          commands.run('packet.followConversation', { src: entry.mac, dst: '' });
        },
      }) : null,
      el('button', { type: 'button', class: 'btn btn-primary', text: 'Close', onClick: close }),
    ]),
  ]);

  const backdrop = el('div', { class: 'modal-backdrop', onClick: close }, [dialog]);
  document.body.appendChild(backdrop);
  document.addEventListener('keydown', onKey);
}
