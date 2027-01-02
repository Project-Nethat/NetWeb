/**
 * Determines whether an injected packet expects replies and matches incoming
 * captured packets against the active Inject job's addresses/ports/protocol.
 */

function getField(job, key) {
  const hit = (job?.fields || []).find((f) => f.key === key);
  return String(hit?.value ?? '').trim();
}

function sameMacOrIp(a, b) {
  if (!a || !b) return false;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

export function getExpectedReplyInfo(job) {
  if (!job) return null;
  const id = Number(job.bedcode_id || 0);

  if (id === 5020) {
    const sa = getField(job, 'addr2');
    return {
      title: 'Probe Responses',
      hint: sa ? `Matching Probe Responses addressed to ${sa}` : 'Matching Probe Responses (5021)',
      match: (p) => (Number(p.bedcode_id) === 5021 || String(p.summary || '').includes('Probe Response'))
        && (!sa || sameMacOrIp(p.dst, sa)),
    };
  }
  if (id === 5040) {
    const ta = getField(job, 'ta');
    const ra = getField(job, 'addr1');
    return {
      title: 'CTS Replies (Clear-to-Send)',
      hint: ta ? `Matching CTS frames addressed to ${ta}` : 'Matching CTS frames (5041)',
      match: (p) => (Number(p.bedcode_id) === 5041 || String(p.summary || '').includes('CTS'))
        && (!ta || sameMacOrIp(p.dst, ta) || (ra && sameMacOrIp(p.src, ra))),
    };
  }
  if (id === 5030) {
    const sa = getField(job, 'addr2');
    const da = getField(job, 'addr1');
    return {
      title: 'Authentication Replies',
      hint: sa ? `Matching Auth/Deauth frames to ${sa}` : 'Matching Auth replies (5030)',
      match: (p) => (Number(p.bedcode_id) === 5030 || Number(p.bedcode_id) === 5031)
        && (!sa || sameMacOrIp(p.dst, sa))
        && (!da || da === 'ff:ff:ff:ff:ff:ff' || sameMacOrIp(p.src, da)),
    };
  }
  if (id === 5033) {
    const sa = getField(job, 'addr2');
    return {
      title: 'Association Responses',
      hint: sa ? `Matching Assoc Responses addressed to ${sa}` : 'Matching Assoc Responses (5034)',
      match: (p) => (Number(p.bedcode_id) === 5034 || Number(p.bedcode_id) === 5031)
        && (!sa || sameMacOrIp(p.dst, sa)),
    };
  }
  if (id === 1010) {
    const op = getField(job, 'op');
    if (op === '2') return null; // ARP Reply doesn't expect a reply
    const sha = getField(job, 'sha');
    const tpa = getField(job, 'tpa');
    return {
      title: 'ARP Replies',
      hint: tpa ? `Matching ARP replies from ${tpa}` : 'Matching ARP replies (1010)',
      match: (p) => Number(p.bedcode_id) === 1010
        && ((tpa && sameMacOrIp(p.src, tpa)) || (sha && sameMacOrIp(p.dst, sha))),
    };
  }
  if (id === 3020) {
    const t = getField(job, 'type');
    if (t && t !== '8') return null; // Only Echo Request (8) expects Echo Reply
    const srcIp = getField(job, 'src_ip');
    const dstIp = getField(job, 'dst_ip');
    return {
      title: 'ICMP Echo Replies',
      hint: dstIp ? `Matching ICMP replies from ${dstIp}` : 'Matching ICMP replies (3020)',
      match: (p) => (Number(p.bedcode_id) === 3020 || String(p.protocol || '').toUpperCase() === 'ICMP')
        && (!dstIp || sameMacOrIp(p.src, dstIp))
        && (!srcIp || sameMacOrIp(p.dst, srcIp)),
    };
  }
  if (id === 3000 || id === 3010 || id === 3100 || id === 3200) {
    const srcIp = getField(job, 'src_ip');
    const dstIp = getField(job, 'dst_ip');
    const srcPort = Number(getField(job, 'src_port') || 0);
    const dstPort = Number(getField(job, 'dst_port') || 0);
    return {
      title: 'Peer Replies',
      hint: dstIp ? `Matching reverse traffic from ${dstIp}${dstPort ? `:${dstPort}` : ''}` : 'Matching reverse peer packets',
      match: (p) => (!dstIp || sameMacOrIp(p.src, dstIp))
        && (!srcIp || sameMacOrIp(p.dst, srcIp))
        && (!dstPort || Number(p.src_port || 0) === dstPort)
        && (!srcPort || Number(p.dst_port || 0) === srcPort),
    };
  }

  return null;
}
