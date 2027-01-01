/**
 * Generalized Packet Guardrails & Validator across all .bedins packet formats.
 *
 * Returns an array of structured diagnostics:
 *   { severity: 'err' | 'warn' | 'info', code: string, message: string, fix?: { label: string, patch: object } }
 *
 * Notes:
 *   - Values containing `{var}` templates skip static syntax checks and instead
 *     verify that `var` exists in `job.vars`.
 *   - Diagnostics are advisory warnings/guardrails so intentional fuzzing remains possible,
 *     while catching protocol-breaking mistakes (e.g. truncated Country IEs, BSSID collisions,
 *     slow beacon intervals, wrong interface link-type, multicast source MACs, invalid TCP flags).
 */

const INT_LIMITS = {
  u8:  [0, 0xFF],
  u16: [0, 0xFFFF],
  u32: [0, 0xFFFFFFFF],
  u64: [0, Number.MAX_SAFE_INTEGER],
  i8:  [-128, 127],
  i16: [-32768, 32767],
  i32: [-2147483648, 2147483647],
};

const SOURCE_MAC_KEYS = new Set(['src_mac', 'addr2', 'addr3', 'sha']);

function hasTemplate(v) {
  return typeof v === 'string' && /\{[a-zA-Z0-9_]+\}/.test(v);
}

function parseIntVal(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (!/^-?(?:0x[0-9a-fA-F]+|\d+)$/i.test(s)) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function cleanHex(v) {
  return String(v ?? '').replace(/[\s:\-_]/g, '').replace(/^0x/i, '');
}

function isValidMac(v) {
  const c = cleanHex(v);
  return /^[0-9a-fA-F]{12}$/.test(c);
}

function isZeroMac(v) {
  return cleanHex(v) === '000000000000';
}

function isMulticastMac(v) {
  const c = cleanHex(v);
  if (c.length < 2) return false;
  return (parseInt(c.slice(0, 2), 16) & 0x01) !== 0;
}

function isValidIPv4(v) {
  const parts = String(v ?? '').trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

function isWifiProtocol(bedcodeId, schema) {
  const id = Number(bedcodeId || 0);
  if (id >= 5000 && id < 6000) return true;
  return String(schema?.category || '').toLowerCase().startsWith('wifi');
}

function validateGenericFields({ schema, fieldMap, job, out }) {
  const definedVars = new Set(
    (job?.vars || []).filter((v) => v.name && Array.isArray(v.values) && v.values.length > 0).map((v) => v.name),
  );

  for (const sf of schema.fields || []) {
    const raw = fieldMap.has(sf.name) ? fieldMap.get(sf.name) : (sf.default ?? '');
    const val = String(raw ?? '').trim();

    if (hasTemplate(val)) {
      const matches = val.matchAll(/\{([a-zA-Z0-9_]+)\}/g);
      for (const m of matches) {
        if (!definedVars.has(m[1])) {
          out.push({
            severity: 'err',
            code: 'undef_var',
            message: `Field "${sf.label || sf.name}" uses {${m[1]}}, which has no values in Dynamic {var} Arrays.`,
          });
        }
      }
      continue;
    }

    if (!val) continue;

    if (INT_LIMITS[sf.type]) {
      const isEnumLabel = (sf.enums || []).some((e) => String(e.label).toLowerCase() === val.toLowerCase());
      if (!isEnumLabel) {
        const n = parseIntVal(val);
        const [minV, maxV] = INT_LIMITS[sf.type];
        if (Number.isNaN(n)) {
          out.push({ severity: 'err', code: 'bad_int', message: `"${sf.label || sf.name}" expects a valid integer or hex value.` });
        } else if (n < minV || n > maxV) {
          out.push({
            severity: 'err',
            code: 'int_range',
            message: `"${sf.label || sf.name}" (${val}) is out of range for ${sf.type} (${minV}..${maxV}).`,
          });
        }
      }
    } else if (sf.type === 'mac') {
      if (!isValidMac(val)) {
        out.push({ severity: 'err', code: 'bad_mac', message: `"${sf.label || sf.name}" must be 6 hex bytes (aa:bb:cc:dd:ee:ff).` });
      } else if (SOURCE_MAC_KEYS.has(sf.name)) {
        if (isZeroMac(val)) {
          out.push({ severity: 'warn', code: 'zero_src_mac', message: `Source/BSSID "${sf.label || sf.name}" is all zeros (00:00:00:00:00:00); receivers may drop it.` });
        } else if (isMulticastMac(val)) {
          out.push({ severity: 'warn', code: 'mcast_src_mac', message: `Source/BSSID "${sf.label || sf.name}" (${val}) has the multicast bit set (odd first byte); Wi-Fi/Ethernet stacks reject multicast transmitter MACs.` });
        }
      }
    } else if (sf.type === 'ipv4') {
      if (!isValidIPv4(val)) {
        out.push({ severity: 'err', code: 'bad_ipv4', message: `"${sf.label || sf.name}" must be a valid IPv4 address (e.g. 192.168.1.1).` });
      }
    } else if (sf.type === 'bytes' || sf.type === 'rest') {
      const hex = cleanHex(val);
      if (hex.length % 2 !== 0 || (hex.length > 0 && !/^[0-9a-fA-F]+$/.test(hex))) {
        out.push({ severity: 'err', code: 'bad_hex', message: `"${sf.label || sf.name}" must be an even-length hex string.` });
      } else if (sf.is_tlv && hex.length / 2 > 255) {
        out.push({ severity: 'err', code: 'tlv_len', message: `TLV "${sf.label || sf.name}" exceeds 255 bytes (${hex.length / 2} bytes).` });
      }
    }
  }
}

function validateInterfaceLink({ bedcodeId, schema, job, interfaces, out }) {
  const ifaceName = String(job?.iface || '').trim();
  if (!ifaceName) {
    out.push({ severity: 'warn', code: 'no_iface', message: 'No target interface selected for injection.' });
    return;
  }
  const it = (interfaces || []).find((x) => x.name === ifaceName);
  const wifi = isWifiProtocol(bedcodeId, schema);
  const looksMonitor = /^mon\d+/i.test(ifaceName) || String(it?.type || '').toLowerCase() === 'monitor' || String(it?.datalink || '').includes('802_11');

  if (it && it.up === false) {
    out.push({ severity: 'warn', code: 'iface_down', message: `Interface "${ifaceName}" appears DOWN; bring it UP in Interfaces before injecting.` });
  }
  if (wifi && !looksMonitor && it) {
    out.push({ severity: 'warn', code: 'wifi_non_mon', message: `Injecting 802.11 Wi-Fi frames on "${ifaceName}" (${it.type || 'managed'}) usually fails; select a monitor interface (e.g. mon0).` });
  }
  if (wifi && looksMonitor) {
    const hasManagedSibling = (interfaces || []).some((x) => x.name !== ifaceName && /^(wl|wlan)/i.test(x.name));
    if (hasManagedSibling) {
      out.push({
        severity: 'info',
        code: 'kernel_mon_tx_hazard',
        message: 'Kernel TX guardrail: on shared Wi-Fi chips (e.g. rtw89_8852bte), injecting on mon0 while a managed interface (wlp*) is associating/roaming can trigger a kernel panic (rtw89_ops_tx NULL vif). Keep wlp* idle or use a dedicated USB Wi-Fi adapter.',
      });
    }
  }
  if (!wifi && looksMonitor) {
    out.push({ severity: 'warn', code: 'eth_on_mon', message: `Injecting Ethernet/IP frames on monitor interface "${ifaceName}" will fail link-layer framing; use a non-monitor interface.` });
  }
}

function validateWifi({ bedcodeId, fieldMap, job, packets, out }) {
  const id = Number(bedcodeId);

  // Country IE (Tag 7) must be >= 6 bytes per IEEE 802.11-2020 §9.4.2.8
  const country = String(fieldMap.get('country') ?? '').trim();
  if (country && !hasTemplate(country)) {
    const hex = cleanHex(country);
    const byteLen = /^[0-9a-fA-F]+$/.test(hex) && hex.length % 2 === 0 ? hex.length / 2 : country.length;
    if (byteLen < 6) {
      out.push({
        severity: 'err',
        code: 'wifi_bad_country',
        message: `Country IE (${byteLen} bytes) is invalid: IEEE 802.11 requires >= 6 bytes (3-char country + triplet). Android/Linux Wi-Fi stacks drop beacons with truncated Country IEs.`,
        fix: { label: 'Clear Country IE', patch: { fields: { country: '' } } },
      });
    }
  }

  // SSID length <= 32 bytes
  const ssid = String(fieldMap.get('ssid') ?? '');
  if (ssid && !hasTemplate(ssid) && ssid.length > 32) {
    out.push({ severity: 'err', code: 'wifi_ssid_len', message: `SSID "${ssid}" is ${ssid.length} bytes; IEEE 802.11 max SSID length is 32 bytes.` });
  }

  // DS Channel sanity
  const chRaw = String(fieldMap.get('channel') ?? '').trim();
  if (chRaw && !hasTemplate(chRaw)) {
    const ch = parseIntVal(chRaw);
    if (!Number.isNaN(ch) && (ch < 1 || ch > 177)) {
      out.push({ severity: 'warn', code: 'wifi_channel', message: `Wi-Fi Channel ${ch} is outside standard 2.4/5/6 GHz channel numbers.` });
    }
  }

  // Beacon & Probe Response specific checks
  if (id === 5010 || id === 5021) {
    const cap = parseIntVal(fieldMap.get('capabilities'));
    const rsn = cleanHex(fieldMap.get('rsn'));
    const privacySet = cap !== null && !Number.isNaN(cap) && (cap & 0x0010) !== 0;

    if (privacySet && !rsn) {
      out.push({
        severity: 'warn',
        code: 'wifi_privacy_no_rsn',
        message: 'Capabilities Privacy bit (0x0010) is set without an RSN IE (advertises legacy WEP; modern phones often hide or refuse it).',
        fix: { label: 'Set Open (Clear Privacy)', patch: { fields: { capabilities: `0x${((cap & ~0x0010) >>> 0).toString(16).padStart(4, '0')}` } } },
      });
    } else if (!privacySet && rsn) {
      out.push({
        severity: 'warn',
        code: 'wifi_rsn_no_privacy',
        message: 'RSN security IE is set, but Capabilities Privacy bit (0x0010) is off.',
        fix: { label: 'Enable Privacy Bit', patch: { fields: { capabilities: `0x${(((cap || 0x0401) | 0x0010) >>> 0).toString(16).padStart(4, '0')}` } } },
      });
    }
    if (rsn && rsn.toLowerCase().includes('000fac01')) {
      out.push({
        severity: 'info',
        code: 'wifi_rsn_eap',
        message: 'RSN IE advertises 802.1X Enterprise (AKM 00:0f:ac:01). For a normal WPA2-PSK hotspot, use 0100000fac040100000fac040100000fac020c00.',
      });
    }
  }

  // Beacon discovery interval & live BSSID collision
  if (id === 5010) {
    const intervalMs = Number(job?.interval_ms || 0);
    if (intervalMs > 200) {
      out.push({
        severity: 'warn',
        code: 'beacon_slow_interval',
        message: `Beacon interval_ms (${intervalMs} ms) is too slow for phone Wi-Fi discovery scans (dwell window is ~40-120 ms). Recommended: 100 ms.`,
        fix: { label: 'Set 100 ms', patch: { interval_ms: 100 } },
      });
    }

    const bssid = String(fieldMap.get('addr3') ?? '').trim().toLowerCase();
    if (bssid && isValidMac(bssid) && Array.isArray(packets)) {
      const collision = packets.find((p) => {
        if (Number(p?.bedcode_id) !== 5010) return false;
        const pSrc = String(p?.src || '').toLowerCase();
        if (pSrc !== bssid) return false;
        const sField = (p?.fields || []).find((x) => x.key === 'SSID');
        return sField && String(sField.value || '') !== ssid;
      });
      if (collision) {
        const otherSsid = (collision.fields || []).find((x) => x.key === 'SSID')?.value || 'another AP';
        out.push({
          severity: 'warn',
          code: 'beacon_bssid_collision',
          message: `BSSID ${bssid} collides with live captured AP "${otherSsid}"! Phones deduplicate by BSSID and the real AP will overwrite yours.`,
          fix: { label: 'Use Lab BSSID', patch: { fields: { addr2: '02:de:ad:be:ef:01', addr3: '02:de:ad:be:ef:01' } } },
        });
      }
    }
  }

  // Deauth / Disassoc reason code 0
  if (id === 5031 || id === 5032) {
    const reason = parseIntVal(fieldMap.get('reason'));
    if (reason === 0) {
      out.push({ severity: 'warn', code: 'wifi_reason_zero', message: 'Reason code 0 is reserved in IEEE 802.11; use 7 (Class 3 frame) or 3 (Leaving).' });
    }
  }
}

function validateL2L3L4({ bedcodeId, fieldMap, out }) {
  const id = Number(bedcodeId);

  // ARP (1010)
  if (id === 1010) {
    const op = parseIntVal(fieldMap.get('op'));
    const tha = String(fieldMap.get('tha') ?? '');
    if (op === 2 && isValidMac(tha) && isZeroMac(tha)) {
      out.push({ severity: 'warn', code: 'arp_reply_zero_tha', message: 'ARP Reply has Target MAC 00:00:00:00:00:00; replies normally specify the target host MAC.' });
    }
    const hlen = parseIntVal(fieldMap.get('hlen'));
    const plen = parseIntVal(fieldMap.get('plen'));
    if ((hlen !== null && hlen !== 6) || (plen !== null && plen !== 4)) {
      out.push({ severity: 'warn', code: 'arp_hlen_plen', message: 'Standard Ethernet/IPv4 ARP expects hlen=6 and plen=4.' });
    }
  }

  // IPv4 TTL / Ports
  const ttl = parseIntVal(fieldMap.get('ttl'));
  if (ttl === 0) {
    out.push({ severity: 'warn', code: 'ipv4_ttl_zero', message: 'IPv4 TTL is 0; routers will drop this packet immediately.' });
  }
  const sport = parseIntVal(fieldMap.get('src_port'));
  const dport = parseIntVal(fieldMap.get('dst_port'));
  if (sport === 0 || dport === 0) {
    out.push({ severity: 'warn', code: 'port_zero', message: 'Port 0 is reserved; normal TCP/UDP services use ports 1..65535.' });
  }

  // TCP flags (3000)
  if (id === 3000) {
    const flags = parseIntVal(fieldMap.get('flags'));
    if (flags !== null && !Number.isNaN(flags)) {
      const syn = (flags & 0x02) !== 0;
      const fin = (flags & 0x01) !== 0;
      const rst = (flags & 0x04) !== 0;
      if (syn && fin) out.push({ severity: 'warn', code: 'tcp_syn_fin', message: 'TCP SYN+FIN set together is invalid and dropped by firewalls/stacks.' });
      if (syn && rst) out.push({ severity: 'warn', code: 'tcp_syn_rst', message: 'TCP SYN+RST set together is invalid.' });
    }
  }
}

export function validateInjectionConfig({ schema, fields, job, interfaces, packets }) {
  const out = [];
  const bedcodeId = Number(job?.bedcode_id || schema?.bedcode_id || 0);

  if (job?.use_raw_hex) {
    const hex = cleanHex(job.raw_hex);
    if (!hex) {
      out.push({ severity: 'warn', code: 'raw_empty', message: 'Raw Hex buffer is empty.' });
    } else if (!hasTemplate(job.raw_hex) && (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex))) {
      out.push({ severity: 'err', code: 'raw_bad_hex', message: 'Raw Hex contains non-hex characters or an odd number of nibbles.' });
    }
    validateInterfaceLink({ bedcodeId, schema, job, interfaces, out });
    return out;
  }

  if (!schema) return out;

  const fieldMap = new Map();
  for (const f of fields || []) {
    if (f?.key) fieldMap.set(f.key, f.value);
  }

  validateGenericFields({ schema, fieldMap, job, out });
  validateInterfaceLink({ bedcodeId, schema, job, interfaces, out });

  if (isWifiProtocol(bedcodeId, schema)) {
    validateWifi({ bedcodeId, fieldMap, job, packets, out });
  }
  validateL2L3L4({ bedcodeId, fieldMap, out });

  if (Number(job?.interval_ms || 0) > 0 && Number(job?.interval_ms) < 20 && Number(job?.count || 0) === 0) {
    out.push({ severity: 'warn', code: 'fast_flood', message: `Continuous injection at ${job.interval_ms} ms with count=0 (infinite) can saturate the interface.` });
  }

  return out;
}
