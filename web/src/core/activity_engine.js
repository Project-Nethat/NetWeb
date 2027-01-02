/**
 * Semantic Network Activity Engine:
 * Translates raw protocol frames into human-meaningful connection & state logs
 * (e.g. QoS Data -> "In Active Connection", Auth -> "Authenticating", Assoc -> "Associating").
 */

export function classifyPacketActivity(pkt) {
  if (!pkt) return null;
  const id = Number(pkt.bedcode_id || 0);
  const proto = String(pkt.protocol || '').toUpperCase();
  const sum = String(pkt.summary || '');
  const src = pkt.src || '—';
  const dst = pkt.dst || '—';

  if (id === 5070 || proto.includes('QOS')) {
    return { kind: 'Connected', badge: 'ok', actor: `${src} ↔ ${dst}`, detail: 'Exchanging QoS Data (active Wi-Fi connection)' };
  }
  if (id === 5060 || proto.includes('NULL')) {
    return { kind: 'Power State', badge: 'info', actor: `${src} → ${dst}`, detail: 'Wi-Fi sleep/wake Null Data signal' };
  }
  if (id === 5030 || proto === 'WIFI_AUTH') {
    return { kind: 'Authenticating', badge: 'warn', actor: `${src} → ${dst}`, detail: sum || '802.11 Authentication exchange' };
  }
  if (id === 5033 || id === 5034 || proto.includes('ASSOC')) {
    return { kind: 'Associating', badge: 'warn', actor: `${src} ↔ ${dst}`, detail: sum || '802.11 Association handshake' };
  }
  if (id === 5031 || id === 5032 || proto.includes('DEAUTH') || proto.includes('DISASSOC')) {
    return { kind: 'Disconnected', badge: 'err', actor: `${src} → ${dst}`, detail: sum || '802.11 Deauth / Disassociation' };
  }
  if (id === 5020 || id === 5021 || proto.includes('PROBE')) {
    return { kind: 'SSID Probing', badge: 'info', actor: `${src} → ${dst}`, detail: sum || 'Wi-Fi Probe Request / Response' };
  }
  if (id === 5010 || proto === 'BEACON') {
    return { kind: 'AP Advertising', badge: 'info', actor: src, detail: sum || 'Broadcasting Wi-Fi Beacon' };
  }
  if (id === 4000 || id === 4010 || proto.includes('EAPOL')) {
    return { kind: 'WPA Handshake', badge: 'warn', actor: `${src} ↔ ${dst}`, detail: sum || 'EAPOL 4-Way Key Exchange' };
  }
  if (id === 1010 || proto === 'ARP') {
    return { kind: 'MAC Resolution', badge: 'info', actor: `${src} → ${dst}`, detail: sum || 'ARP address lookup/reply' };
  }
  if (id === 7020 || proto === 'DHCP') {
    return { kind: 'IP Lease (DHCP)', badge: 'info', actor: `${src} ↔ ${dst}`, detail: sum || 'DHCP address assignment' };
  }
  if (id === 7000 || id === 7030 || proto === 'DNS' || proto === 'MDNS') {
    return { kind: 'Name Lookup', badge: 'info', actor: `${src} → ${dst}`, detail: sum || 'DNS / mDNS query' };
  }
  if (id === 3000 || proto === 'TCP') {
    return { kind: 'TCP Session', badge: sum.includes('RST') ? 'err' : 'ok', actor: `${src} ↔ ${dst}`, detail: sum };
  }
  if (id === 7050 || proto === 'TLS') {
    return { kind: 'Encrypted TLS', badge: 'ok', actor: `${src} ↔ ${dst}`, detail: sum || 'TLS encrypted session' };
  }
  if (id === 7040 || proto === 'HTTP') {
    return { kind: 'Web Traffic', badge: 'info', actor: `${src} → ${dst}`, detail: sum };
  }
  if (id === 3020 || id === 3040 || proto.includes('ICMP')) {
    return { kind: 'Diagnostics', badge: 'info', actor: `${src} → ${dst}`, detail: sum || 'ICMP ping/control' };
  }
  return null;
}
