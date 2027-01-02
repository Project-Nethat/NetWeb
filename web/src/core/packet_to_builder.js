/**
 * Converts a captured packet (with its nested `bedins_tree` + raw `hex`)
 * into pre-filled key/value fields matching a .bedins `builder { ... }` schema.
 */

function stripEnumSuffix(val) {
  const s = String(val ?? '').trim();
  const m = s.match(/\((\s*(?:0x[0-9a-fA-F]+|\d+)\s*)\)\s*$/);
  return m ? m[1].trim() : s;
}

function parseFlagsBitmask(valStr, schemaField) {
  if (!valStr || !schemaField?.flags?.length) return '';
  const s = String(valStr).trim();
  if (/^0x[0-9a-fA-F]+$/i.test(s) || /^\d+$/.test(s)) return s;
  const parts = s.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);
  let mask = 0;
  for (const part of parts) {
    const fl = schemaField.flags.find((x) => {
      const lbl = String(x.label || '').toLowerCase();
      return lbl === part || part.startsWith(lbl) || lbl.startsWith(part);
    });
    if (fl) mask |= Number(fl.key);
  }
  return `0x${mask.toString(16).padStart(4, '0')}`;
}

/**
 * Recursively collects all fields and TLV entries from `bedins_tree.nodes`.
 */
function collectTreeFields(nodes, outMap, tlvMap) {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    let lastTag = null;
    for (const f of node.fields || []) {
      const key = f.key || '';
      const val = f.value ?? '';
      if (key === 'ie_tag') {
        const num = parseInt(stripEnumSuffix(val), 0);
        lastTag = Number.isNaN(num) ? null : num;
      } else if (key === 'ie_len') {
        /* skip length byte — builder emits it automatically */
      } else if (lastTag !== null && (key === 'ie_data' || key === 'ssid' || key === 'ds_channel' || key === 'country')) {
        tlvMap.set(lastTag, String(val));
        lastTag = null;
      } else if (key) {
        if (!outMap.has(key)) outMap.set(key, String(val));
      }
    }
    if (Array.isArray(node.children)) {
      collectTreeFields(node.children, outMap, tlvMap);
    }
  }
}

/* Common key aliases between decoder tree names and builder field names. */
const KEY_ALIASES = {
  present: 'rt_present',
  ethertype: 'etype',
  ds_channel: 'channel',
  ie_data: null,
};

const FIELD_WIDTHS = { u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, mac: 6, ipv4: 4, ipv6: 16 };

/**
 * Recalculates Radiotap header length (`rt_len`) and clears stale `rt_present`
 * flags when a builder schema emits a compact Radiotap header without the
 * original capture's optional radio metadata bytes (TSFT, rate, signal dBm...).
 */
export function recalcRadiotapFields(schema, fields) {
  if (!schema || !Array.isArray(schema.fields) || !Array.isArray(fields)) return fields;

  const rtFields = schema.fields.filter((f) => f.name.startsWith('rt_'));
  if (rtFields.length === 0) return fields;

  const hasLen = rtFields.some((f) => f.name === 'rt_len');
  const hasPresent = rtFields.some((f) => f.name === 'rt_present');
  if (!hasLen) return fields;

  /* Compute exact byte count of all Radiotap fields defined in this builder schema. */
  let rtBytes = 0;
  for (const rf of rtFields) {
    if (FIELD_WIDTHS[rf.type]) rtBytes += FIELD_WIDTHS[rf.type];
    else if (rf.fixed_len > 0) rtBytes += Number(rf.fixed_len);
  }
  if (rtBytes <= 0) rtBytes = 8;

  const setVal = (key, val) => {
    const hit = fields.find((x) => x.key === key);
    if (hit) hit.value = val;
    else fields.push({ key, value: val });
  };

  setVal('rt_version', '0');
  setVal('rt_pad', '0');
  setVal('rt_len', String(rtBytes));
  if (hasPresent) {
    setVal('rt_present', '0x00000000');
  }
  return fields;
}

/* Authoritative dispatch tables mapping raw header values -> specific bedcode-id. */
export const WIFI_FC_TO_BEDCODE_ID = {
  0x0000: 5033, // Association Request
  0x0010: 5034, // Association Response
  0x0040: 5020, // Probe Request
  0x0050: 5021, // Probe Response
  0x0080: 5010, // Beacon
  0x00a0: 5032, // Disassociation
  0x00b0: 5030, // Authentication
  0x00c0: 5031, // Deauthentication
  0x00d0: 5050, // Action
  0x0094: 5043, // BlockAck
  0x00b4: 5040, // RTS
  0x00c4: 5041, // CTS
  0x00d4: 5042, // ACK
  0x0048: 5060, // Null Data
  0x0088: 5070, // QoS Data
};

export const ETHERTYPE_TO_BEDCODE_ID = {
  0x0800: 2000, // IPv4
  0x0806: 1010, // ARP
  0x0842: 1060, // Wake-on-LAN
  0x8100: 1040, // 802.1Q VLAN
  0x86dd: 2010, // IPv6
  0x888e: 4000, // EAPOL
  0x88cc: 1050, // LLDP
};

export const IP_PROTO_TO_BEDCODE_ID = {
  1: 3020,   // ICMP
  2: 3030,   // IGMP
  6: 3000,   // TCP
  17: 3010,  // UDP
  47: 2020,  // GRE
  58: 3040,  // ICMPv6
  132: 3050, // SCTP
};

function hexToBytesLocal(hex) {
  const clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
  const out = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push(parseInt(clean.slice(i, i + 2), 16));
  }
  return out;
}

/**
 * Determines the most specific `bedcode_id` for a captured packet by inspecting:
 *   1. Existing decoded `bedins_tree` (ignoring generic wrapper IDs like 5000/1000/2000 when a deeper match exists)
 *   2. Raw Radiotap + 802.11 Frame Control table (`WIFI_FC_TO_BEDCODE_ID`)
 *   3. Raw Ethernet II EtherType table (`ETHERTYPE_TO_BEDCODE_ID`) & IPv4 protocol table (`IP_PROTO_TO_BEDCODE_ID`)
 */
export function identifyBedcodeIdFromPacket(pkt) {
  const btId = Number(pkt?.bedins_tree?.bedcode_id || pkt?.bedcode_id || 0);
  const raw = hexToBytesLocal(pkt?.hex || pkt?.raw_hex || '');

  // If bedins already resolved a specific leaf protocol (not just Radiotap/Ethernet wrapper), trust it.
  if (btId && btId !== 5000 && btId !== 1000) {
    return btId;
  }

  // Try Wi-Fi Radiotap + 802.11 Frame Control lookup
  if ((btId === 5000 || String(pkt?.protocol || '').includes('802.11')) && raw.length >= 10) {
    const rtLen = raw[2] | (raw[3] << 8);
    if (rtLen >= 4 && rtLen + 2 <= raw.length) {
      const fc = raw[rtLen] | (raw[rtLen + 1] << 8);
      const masked = fc & 0x00fc;
      if (WIFI_FC_TO_BEDCODE_ID[masked]) {
        return WIFI_FC_TO_BEDCODE_ID[masked];
      }
    }
  }

  // Try Ethernet II EtherType (+ optional IPv4 proto) lookup
  if (raw.length >= 14) {
    const etype = (raw[12] << 8) | raw[13];
    if (etype === 0x0800 && raw.length >= 24) {
      const ipProto = raw[23];
      if (IP_PROTO_TO_BEDCODE_ID[ipProto]) return IP_PROTO_TO_BEDCODE_ID[ipProto];
    }
    if (ETHERTYPE_TO_BEDCODE_ID[etype]) {
      return ETHERTYPE_TO_BEDCODE_ID[etype];
    }
  }

  return btId || 0;
}

export function extractBuilderFromPacket(pkt, schema) {
  const bedcodeId = identifyBedcodeIdFromPacket(pkt);
  const rawHex = String(pkt?.hex || pkt?.raw_hex || '');

  if (!bedcodeId || !schema || !Array.isArray(schema.fields)) {
    return { bedcodeId: bedcodeId || 0, useRawHex: true, rawHex, fields: [] };
  }

  const decodedMap = new Map();
  const tlvMap = new Map();
  collectTreeFields(pkt?.bedins_tree?.nodes || [], decodedMap, tlvMap);

  /* Also map a few C-decoder aliases if .bedins missed something. */
  const fields = [];
  for (const sf of schema.fields) {
    let rawVal = undefined;

    if (sf.is_tlv && tlvMap.has(Number(sf.tlv_tag))) {
      rawVal = tlvMap.get(Number(sf.tlv_tag));
    } else if (decodedMap.has(sf.name)) {
      rawVal = decodedMap.get(sf.name);
    } else {
      for (const [dk, bk] of Object.entries(KEY_ALIASES)) {
        if (bk === sf.name && decodedMap.has(dk)) {
          rawVal = decodedMap.get(dk);
          break;
        }
      }
    }

    if (rawVal === undefined || rawVal === '') {
      if (sf.default !== undefined && sf.default !== '') {
        fields.push({ key: sf.name, value: String(sf.default) });
      }
      continue;
    }

    let cleaned = String(rawVal).trim();
    if (sf.is_tlv && Number(sf.tlv_tag) === 7) {
      /* IEEE 802.11 Country IE requires >= 6 bytes; omit short 2-char decoded codes like "IN". */
      const hex = cleaned.replace(/[\s:\-_]/g, '').replace(/^0x/i, '');
      if (!/^[0-9a-fA-F]{12,}$/.test(hex) || hex.length % 2 !== 0) {
        continue;
      }
      cleaned = hex;
    }
    if (sf.flags?.length) {
      cleaned = parseFlagsBitmask(cleaned, sf);
    } else if (sf.enums?.length) {
      cleaned = stripEnumSuffix(cleaned);
    } else if (sf.type === 'u8' || sf.type === 'u16' || sf.type === 'u32' || sf.type === 'u64' ||
               sf.type === 'i8' || sf.type === 'i16' || sf.type === 'i32') {
      cleaned = stripEnumSuffix(cleaned);
    }

    fields.push({ key: sf.name, value: cleaned });
  }

  /* Recalculate Radiotap header length & present flags to match the emitted header bytes. */
  recalcRadiotapFields(schema, fields);

  return {
    bedcodeId,
    useRawHex: false,
    rawHex,
    fields,
  };
}

/**
 * Intelligently populates a target schema's builder fields from a captured packet
 * and a `.bedins` action descriptor (`{ target_id, swap_addrs, clear, set }`),
 * swapping peer addresses/ports/IPs and keeping required user-supplied fields empty.
 */
export function extractActionBuilderFromPacket(pkt, targetSchema, action) {
  const base = extractBuilderFromPacket(pkt, targetSchema);
  if (!targetSchema || !Array.isArray(targetSchema.fields)) return base;

  const srcId = identifyBedcodeIdFromPacket(pkt);
  const targetId = Number(action?.target_id || targetSchema.bedcode_id);

  const map = new Map();
  for (const f of base.fields) map.set(f.key, f.value);

  /* When transitioning to a different protocol/frame schema (e.g. Probe Req -> Probe Resp,
     Beacon -> Deauth, Auth -> Deauth), never inherit the source packet's Frame Control,
     Radiotap capture header, or protocol type/op/code/flags; use the target schema's defaults. */
  if (targetId !== srcId) {
    const targetOnlyKeys = new Set([
      'fc', 'ethertype', 'proto', 'type', 'code', 'op', 'flags',
      'rt_version', 'rt_pad', 'rt_len', 'rt_present', 'seq_ctrl',
    ]);
    for (const sf of targetSchema.fields) {
      if (targetOnlyKeys.has(sf.name)) {
        map.set(sf.name, sf.default !== undefined ? String(sf.default) : '');
      }
    }
  }

  const decodedMap = new Map();
  const tlvMap = new Map();
  collectTreeFields(pkt?.bedins_tree?.nodes || [], decodedMap, tlvMap);

  const getOrig = (k) => {
    if (decodedMap.has(k)) return String(decodedMap.get(k)).trim();
    if (map.has(k)) return String(map.get(k)).trim();
    return '';
  };

  if (action?.swap_addrs) {
    const swapPairs = [
      ['addr1', 'addr2'],
      ['dst_mac', 'src_mac'],
      ['dst_ip', 'src_ip'],
      ['dst_port', 'src_port'],
      ['tha', 'sha'],
      ['tpa', 'spa'],
      ['ra', 'ta'],
    ];
    for (const [a, b] of swapPairs) {
      const va = getOrig(a);
      const vb = getOrig(b);
      if (vb) map.set(a, vb);
      if (va) map.set(b, va);
    }
    /* Avoid setting broadcast ff:ff:ff:ff:ff:ff as a transmitter/BSSID. */
    for (const txKey of ['addr2', 'addr3', 'src_mac', 'sha']) {
      if (String(map.get(txKey) || '').toLowerCase() === 'ff:ff:ff:ff:ff:ff') {
        map.set(txKey, '');
      }
    }
  }

  if (action?.set) {
    for (const pair of String(action.set).split(',')) {
      const eq = pair.indexOf('=');
      if (eq > 0) {
        const k = pair.slice(0, eq).trim();
        const v = pair.slice(eq + 1).trim();
        if (k) map.set(k, v);
      }
    }
  }

  if (action?.clear) {
    for (const k of String(action.clear).split(',')) {
      const key = k.trim();
      if (key) map.set(key, '');
    }
  }

  const fields = [];
  for (const sf of targetSchema.fields) {
    if (map.has(sf.name)) {
      fields.push({ key: sf.name, value: map.get(sf.name) });
    }
  }
  recalcRadiotapFields(targetSchema, fields);

  return {
    bedcodeId: Number(action?.target_id || targetSchema.bedcode_id),
    useRawHex: false,
    rawHex: base.rawHex,
    fields,
  };
}
