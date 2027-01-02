/**
 * Helpers for translating unencrypted hex/byte payloads into readable ASCII/UTF-8
 * or protocol-level human strings (e.g. 802.11 Supported Rates), while flagging
 * encrypted or high-entropy binary data.
 */
import { hexToBytes } from './format.js';

function shannonEntropy(bytes) {
  if (!bytes || bytes.length === 0) return 0;
  const counts = new Array(256).fill(0);
  for (let i = 0; i < bytes.length; i++) counts[bytes[i]]++;
  let ent = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / bytes.length;
    ent -= p * Math.log2(p);
  }
  return ent;
}

export function isLikelyHexString(str) {
  const clean = String(str || '').replace(/\s+/g, '');
  return clean.length >= 2 && clean.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(clean);
}

export function decode80211Rates(bytes) {
  if (!bytes || bytes.length === 0 || bytes.length > 16) return '';
  const rates = [];
  for (const b of bytes) {
    const basic = (b & 0x80) !== 0;
    const val = (b & 0x7f) * 0.5;
    if (val <= 0 || val > 60) return '';
    rates.push(`${Number.isInteger(val) ? val : val.toFixed(1)}${basic ? '*' : ''}`);
  }
  return `${rates.join(', ')} Mbps`;
}

export function translateBytes(bytes, labelHint = '') {
  if (!bytes || bytes.length === 0) {
    return {
      translatable: false,
      encrypted: false,
      status: 'Empty',
      text: '',
      strings: [],
      special: '',
    };
  }

  let printable = 0;
  let asciiPreview = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if ((b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13) {
      printable++;
      asciiPreview += (b === 10 || b === 13 || b === 9) ? ' ' : String.fromCharCode(b);
    } else {
      asciiPreview += '·';
    }
  }

  let utf8Text = '';
  try {
    utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    utf8Text = asciiPreview;
  }

  // Extract contiguous readable ASCII runs (>= 3 chars)
  const strings = [];
  let cur = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 32 && b <= 126) {
      cur += String.fromCharCode(b);
    } else {
      if (cur.length >= 3) strings.push(cur);
      cur = '';
    }
  }
  if (cur.length >= 3) strings.push(cur);

  const ratio = printable / bytes.length;
  const entropy = shannonEntropy(bytes);
  const lowHint = String(labelHint || '').toLowerCase();

  let special = '';
  if (lowHint.includes('rate')) {
    const r = decode80211Rates(bytes);
    if (r) special = `802.11 Rates: ${r}`;
  }

  const looksEncrypted = (bytes.length >= 16 && entropy > 7.1 && ratio < 0.35);
  const translatable = !looksEncrypted && (ratio >= 0.5 || strings.length > 0 || special !== '');

  let status = 'Binary / Non-text';
  if (looksEncrypted) status = `Encrypted / High-Entropy (${entropy.toFixed(2)} bits/B)`;
  else if (ratio >= 0.85) status = 'Unencrypted Printable Text';
  else if (translatable) status = 'Partially Translatable (Mixed ASCII/Binary)';

  return {
    translatable,
    encrypted: looksEncrypted,
    status,
    entropy,
    ratio,
    text: asciiPreview,
    utf8Text,
    strings,
    special,
  };
}

export function collectTranslatablePacketItems(pkt) {
  const items = [];
  if (!pkt) return items;
  const pktBytes = hexToBytes(pkt.hex || pkt.raw_hex || '');
  const proto = String(pkt.protocol || '').toUpperCase();
  const isTlsOrSsh = proto === 'TLS' || proto === 'SSH';

  function walk(node, path) {
    const here = path ? `${path} › ${node.name || node.layer || ''}` : (node.name || node.layer || '');
    const fields = node.fields || [];
    let lastIeTag = '';
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      const valStr = String(f.value ?? '');
      if (f.key === 'ie_tag') lastIeTag = valStr;
      const fLen = Number(f.length || 0);
      const fOff = Number(f.offset || 0);
      const keyLow = String(f.key || '').toLowerCase();
      const isDataField = keyLow.includes('data') || keyLow.includes('payload') || keyLow.includes('options') || keyLow === 'raw';
      let bytes = null;
      if (isLikelyHexString(valStr) && (isDataField || /[a-fA-F]/.test(valStr) || valStr.replace(/\s+/g, '').length >= 6)) {
        bytes = hexToBytes(valStr);
      } else if (fLen > 0 && fOff >= 0 && fOff + fLen <= pktBytes.length && isDataField) {
        bytes = pktBytes.slice(fOff, fOff + fLen);
      }
      if (bytes && bytes.length > 0) {
        const hint = `${f.label || f.key || ''} ${lastIeTag}`;
        const tr = translateBytes(bytes, hint);
        if (isTlsOrSsh && f.key === 'payload') {
          tr.encrypted = true;
          tr.translatable = false;
          tr.status = `Encrypted (${proto})`;
        }
        items.push({
          title: `${here} › ${lastIeTag && f.key === 'ie_data' ? `${lastIeTag} Data` : (f.label || f.key)}`,
          offset: fOff,
          length: bytes.length,
          hex: Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' '),
          ...tr,
        });
      }
    }
    for (const ch of node.children || []) walk(ch, here);
  }

  for (const n of pkt.bedins_tree?.nodes || pkt.bedins?.nodes || []) walk(n, '');

  // Also include packet payload slice if not already covered
  const pOff = Number(pkt.payload_offset || 0);
  const pLen = Number(pkt.payload_len || 0);
  if (pLen > 0 && pOff + pLen <= pktBytes.length) {
    const bytes = pktBytes.slice(pOff, pOff + pLen);
    const tr = translateBytes(bytes, 'Payload');
    if (isTlsOrSsh) {
      tr.encrypted = true;
      tr.translatable = false;
      tr.status = `Encrypted (${proto})`;
    }
    items.push({
      title: `${proto || 'Packet'} Payload`,
      offset: pOff,
      length: bytes.length,
      hex: Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' '),
      ...tr,
    });
  }

  return items;
}
