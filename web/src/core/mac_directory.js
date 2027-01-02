/**
 * mac_directory.js — Builds a live directory of captured MAC addresses.
 *
 * Layman overview:
 *   As packets arrive, this helper remembers every MAC address it sees, figures
 *   out whether the device is an Access Point (AP) or a Client (phone/laptop),
 *   and—if a Beacon or Probe Response was captured for an AP—extracts its
 *   human-readable Wi-Fi name (SSID), channel, security mode, and signal.
 */

const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

export function isMacAddress(str) {
  return MAC_RE.test(String(str || '').trim());
}

/** Describe IEEE 802.3 / 802.11 MAC address bits (universal vs randomized, unicast vs multicast). */
export function describeMacFlags(mac) {
  const clean = String(mac || '').trim().toLowerCase();
  if (clean === 'ff:ff:ff:ff:ff:ff') return ['Broadcast'];
  if (!isMacAddress(clean)) return [];
  const firstByte = parseInt(clean.slice(0, 2), 16);
  const flags = [];
  flags.push((firstByte & 0x01) ? 'Multicast' : 'Unicast');
  flags.push((firstByte & 0x02) ? 'Locally Administered / Randomized' : 'Universal (OUI)');
  return flags;
}

/** Recursively pull named field values from a packet's `.bedins_tree` nodes. */
function collectFields(nodes, out) {
  for (const n of nodes || []) {
    for (const f of n.fields || []) {
      if (f.key && f.value !== undefined && f.value !== '') {
        if (!out.has(f.key)) out.set(f.key, String(f.value));
      }
    }
    collectFields(n.children, out);
  }
}

/** Scan captured packets and return sorted MAC entries enriched with AP/Client info. */
export function buildMacDirectory(packets = []) {
  const map = new Map();

  function ensure(mac) {
    const key = String(mac || '').trim().toLowerCase();
    if (!isMacAddress(key) || key === 'ff:ff:ff:ff:ff:ff') return null;
    if (!map.has(key)) {
      map.set(key, {
        mac: key,
        role: 'Peer',       // 'AP' | 'Client' | 'Peer'
        isAp: false,
        isClient: false,
        ssids: new Set(),
        probedSsids: new Set(),
        bssid: '',
        channel: '',
        security: '',
        beaconInterval: '',
        capabilities: '',
        signalDbm: '',
        packets: 0,
        bytes: 0,
        beaconCount: 0,
        probeReqCount: 0,
        peers: new Map(),   // peerMac -> count
        firstTs: 0,
        lastTs: 0,
      });
    }
    return map.get(key);
  }

  for (const p of packets) {
    const src = String(p.src || '').trim().toLowerCase();
    const dst = String(p.dst || '').trim().toLowerCase();
    const bid = Number(p.bedcode_id || 0);
    const ts = Number(p.ts_us || p.timestamp_us || 0);
    const len = Number(p.wire_len || p.cap_len || p.captured_len || 0);
    const summary = String(p.summary || '');

    const srcEntry = ensure(src);
    const dstEntry = ensure(dst);

    if (srcEntry) {
      srcEntry.packets++;
      srcEntry.bytes += len;
      if (!srcEntry.firstTs || (ts && ts < srcEntry.firstTs)) srcEntry.firstTs = ts;
      if (ts > srcEntry.lastTs) srcEntry.lastTs = ts;
      if (dstEntry) srcEntry.peers.set(dst, (srcEntry.peers.get(dst) || 0) + 1);
    }
    if (dstEntry) {
      dstEntry.packets++;
      dstEntry.bytes += len;
      if (!dstEntry.firstTs || (ts && ts < dstEntry.firstTs)) dstEntry.firstTs = ts;
      if (ts > dstEntry.lastTs) dstEntry.lastTs = ts;
      if (srcEntry) dstEntry.peers.set(src, (dstEntry.peers.get(src) || 0) + 1);
    }

    // Extract rich 802.11 metadata from `.bedins_tree` and summary hints
    const fields = new Map();
    collectFields(p.bedins_tree?.nodes || [], fields);

    if (srcEntry && (bid === 5010 || bid === 5021 || summary.includes('Beacon:') || summary.includes('Probe Response:'))) {
      srcEntry.isAp = true;
      srcEntry.role = 'AP';
      if (bid === 5010 || summary.includes('Beacon:')) srcEntry.beaconCount++;

      const ssid = fields.get('ssid') || '';
      if (ssid && ssid !== '<hidden>') srcEntry.ssids.add(ssid);
      if (fields.get('ds_channel')) srcEntry.channel = fields.get('ds_channel');
      if (fields.get('beacon_interval')) srcEntry.beaconInterval = fields.get('beacon_interval');
      if (fields.get('capabilities')) srcEntry.capabilities = fields.get('capabilities');
      if (fields.get('addr3')) srcEntry.bssid = fields.get('addr3');

      // Parse channel / signal / security hints from rich C summary if present
      const chM = summary.match(/ch\s+(\d+)/i);
      if (chM && !srcEntry.channel) srcEntry.channel = chM[1];
      const sigM = summary.match(/(-\d+\s*dBm)/i);
      if (sigM) srcEntry.signalDbm = sigM[1];
      const secM = summary.match(/\((?:ch\s+\d+,\s*)?(?:-\d+\s*dBm,\s*)?([^)]+)\)$/);
      if (secM && !secM[1].startsWith('ch ')) srcEntry.security = secM[1];
    }

    if (srcEntry && (bid === 5020 || bid === 5033 || summary.includes('Probe Request'))) {
      srcEntry.isClient = true;
      if (!srcEntry.isAp) srcEntry.role = 'Client';
      if (bid === 5020 || summary.includes('Probe Request')) srcEntry.probeReqCount++;
      const ssid = fields.get('ssid') || '';
      if (ssid && ssid !== '<broadcast>') srcEntry.probedSsids.add(ssid);
    }
  }

  return Array.from(map.values())
    .map((e) => {
      let topPeer = '';
      let topCount = 0;
      for (const [pm, cnt] of e.peers.entries()) {
        if (cnt > topCount) { topCount = cnt; topPeer = pm; }
      }
      const ssidList = Array.from(e.ssids);
      const probedList = Array.from(e.probedSsids);
      return {
        ...e,
        ssidList,
        probedList,
        primaryName: ssidList[0] || (probedList[0] ? `probes: ${probedList[0]}` : ''),
        topPeer,
      };
    })
    .sort((a, b) => (b.isAp - a.isAp) || (b.packets - a.packets));
}
