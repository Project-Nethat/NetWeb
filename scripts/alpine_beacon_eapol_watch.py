#!/usr/bin/env python3
"""
Standalone Alpine Terminal script: Beacon + EAPOL-Key Correlator.
Connects to NetHat's live SSE stream ($NETHAT_API/api/stream) using Python stdlib only.

Usage inside Alpine Terminal:
  apk add --no-cache python3
  python3 /workspace/alpine_beacon_eapol_watch.py
"""

import json
import os
import struct
import sys
import urllib.request

API = os.environ.get("NETHAT_API", "http://127.0.0.1:8080").rstrip("/")

KI_PAIRWISE = 0x0008
KI_INSTALL  = 0x0040
KI_ACK      = 0x0080
KI_MIC      = 0x0100
KI_SECURE   = 0x0200
ZERO_NONCE  = "00" * 32
ZERO_MIC    = "00" * 16

known_aps = {}   # bssid -> {ssid, channel, security, country, count}
sessions = {}    # (bssid, sta) -> {msgs: set, anonce, snonce}


def fmt_mac(b):
    return ":".join(f"{x:02x}" for x in b)


def parse_beacon_raw(raw):
    if len(raw) < 4:
        return None
    rt_len = struct.unpack_from("<H", raw, 2)[0]
    if rt_len < 4 or rt_len + 36 > len(raw):
        return None
    fc = struct.unpack_from("<H", raw, rt_len)[0]
    if (fc & 0x00FC) != 0x0080:  # Management Beacon
        return None
    bssid = fmt_mac(raw[rt_len + 16 : rt_len + 22]).lower()
    caps = struct.unpack_from("<H", raw, rt_len + 34)[0]
    ssid, channel, country = "<hidden>", "?", ""
    has_rsn, has_wpa1 = False, False
    pos = rt_len + 36
    while pos + 2 <= len(raw):
        tag, ln = raw[pos], raw[pos + 1]
        pos += 2
        if pos + ln > len(raw):
            break
        val = raw[pos : pos + ln]
        if tag == 0 and ln > 0 and any(val):
            ssid = val.decode("utf-8", errors="replace")
        elif tag == 3 and ln >= 1:
            channel = str(val[0])
        elif tag == 7 and ln >= 2:
            country = val[:2].decode("ascii", errors="replace").strip()
        elif tag == 48:
            has_rsn = True
        elif tag == 221 and ln >= 4 and val[:4] == b"\x00\x50\xf2\x01":
            has_wpa1 = True
        pos += ln
    sec = "WPA2/WPA3 (RSN)" if has_rsn else "WPA1" if has_wpa1 else ("WEP" if caps & 0x0010 else "Open")
    return {"bssid": bssid, "ssid": ssid, "channel": channel, "security": sec, "country": country}


def parse_eapol_from_raw(raw):
    """Find EAPOL-Key (0x888e) inside Radiotap+802.11+LLC/SNAP or Ethernet."""
    if len(raw) >= 14 and struct.unpack_from("!H", raw, 12)[0] == 0x888E:
        bssid = fmt_mac(raw[6:12]).lower()
        sta = fmt_mac(raw[0:6]).lower()
        return _decode_eapol_key(raw[14:], bssid, sta)

    if len(raw) < 4:
        return None
    rt_len = struct.unpack_from("<H", raw, 2)[0]
    if rt_len < 4 or rt_len + 24 > len(raw):
        return None
    fc = struct.unpack_from("<H", raw, rt_len)[0]
    ftype = (fc >> 2) & 0x3
    subtype = (fc >> 4) & 0xF
    if ftype != 2:  # Data frame only
        return None
    to_ds = bool(fc & 0x0100)
    from_ds = bool(fc & 0x0200)
    hdr_len = 24
    if to_ds and from_ds:
        hdr_len += 6
    if subtype & 0x08:  # QoS Data
        hdr_len += 2
    if rt_len + hdr_len + 8 > len(raw):
        return None
    addr1 = fmt_mac(raw[rt_len + 4 : rt_len + 10]).lower()
    addr2 = fmt_mac(raw[rt_len + 10 : rt_len + 16]).lower()
    addr3 = fmt_mac(raw[rt_len + 16 : rt_len + 22]).lower()
    if from_ds and not to_ds:
        bssid, sta = addr2, addr1
    elif to_ds and not from_ds:
        bssid, sta = addr1, addr2
    else:
        bssid, sta = addr3, addr2
    llc = raw[rt_len + hdr_len :]
    if len(llc) < 8 or llc[:6] != b"\xaa\xaa\x03\x00\x00\x00":
        return None
    if struct.unpack_from("!H", llc, 6)[0] != 0x888E:
        return None
    return _decode_eapol_key(llc[8:], bssid, sta)


def _decode_eapol_key(eapol, bssid, sta):
    if len(eapol) < 99 or eapol[1] != 3:  # EAPOL-Key
        return None
    desc = eapol[4]
    key_info, key_len = struct.unpack_from("!HH", eapol, 5)
    replay = struct.unpack_from("!Q", eapol, 9)[0]
    nonce = eapol[17:49].hex()
    mic = eapol[81:97].hex()
    kd_len = struct.unpack_from("!H", eapol, 97)[0]
    key_data = eapol[99 : 99 + kd_len].hex()

    has_pw = bool(key_info & KI_PAIRWISE)
    has_inst = bool(key_info & KI_INSTALL)
    has_ack = bool(key_info & KI_ACK)
    has_mic = bool(key_info & KI_MIC)
    has_sec = bool(key_info & KI_SECURE)

    if has_pw and has_ack and not has_mic:
        msg = "M1 (AP -> STA, ANonce)"
        role = "ANonce"
    elif has_pw and has_mic and not has_ack and not has_sec:
        msg = "M2 (STA -> AP, SNonce + MIC)"
        role = "SNonce"
    elif has_pw and has_ack and has_mic and has_inst:
        msg = "M3 (AP -> STA, ANonce + MIC + GTK)"
        role = "ANonce"
    elif has_pw and has_mic and has_sec and not has_ack:
        msg = "M4 (STA -> AP, ACK + MIC)"
        role = "Nonce"
    else:
        msg = f"EAPOL-Key (info=0x{key_info:04x})"
        role = "Nonce"

    return {
        "bssid": bssid,
        "sta": sta,
        "msg": msg,
        "role": role,
        "nonce": nonce,
        "mic": mic,
        "replay": replay,
        "key_info": f"0x{key_info:04x}",
        "key_len": key_len,
        "desc": desc,
        "key_data_len": kd_len,
        "key_data": key_data,
        "has_nonce": nonce != ZERO_NONCE,
        "has_mic": mic != ZERO_MIC,
    }


def handle_packet(pkt):
    raw_hex = pkt.get("hex", "")
    raw = bytes.fromhex(raw_hex) if raw_hex else b""

    # 1. Beacon detection (raw + decoded fallback)
    b = parse_beacon_raw(raw)
    if b:
        prev = known_aps.get(b["bssid"])
        if prev is None:
            known_aps[b["bssid"]] = {**b, "count": 1}
            print(
                f"[BEACON #{len(known_aps):02d}] SSID={b['ssid']!r}  BSSID={b['bssid']}  "
                f"CH={b['channel']}  SEC={b['security']}  CC={b['country'] or '-'}",
                flush=True,
            )
        else:
            prev["count"] += 1
            if prev["ssid"] == "<hidden>" and b["ssid"] != "<hidden>":
                prev["ssid"] = b["ssid"]
                print(f"[REVEAL] BSSID={b['bssid']} revealed SSID={b['ssid']!r}", flush=True)
        return

    # 2. EAPOL-Key detection
    ek = parse_eapol_from_raw(raw)
    if not ek:
        return

    bssid, sta = ek["bssid"], ek["sta"]
    ap = known_aps.get(bssid)
    key = (bssid, sta)
    sess = sessions.setdefault(key, {"msgs": set(), "anonce": None, "snonce": None})
    tag = ek["msg"].split(" ", 1)[0]
    sess["msgs"].add(tag)
    if ek["role"] == "ANonce" and ek["has_nonce"]:
        sess["anonce"] = ek["nonce"]
    elif ek["role"] == "SNonce" and ek["has_nonce"]:
        sess["snonce"] = ek["nonce"]

    ssid_str = ap["ssid"] if ap else "<no beacon seen yet>"
    ch_str = ap["channel"] if ap else "?"
    sec_str = ap["security"] if ap else "?"

    print("\n" + "=" * 72)
    print(f"[EAPOL {ek['msg']}]  pkt=#{pkt.get('id')}  handshake={sorted(sess['msgs'])}")
    print(f"  AP     : SSID={ssid_str!r}  BSSID={bssid}  CH={ch_str}  SEC={sec_str}")
    print(f"  STA    : {sta}")
    print(f"  KeyInfo: {ek['key_info']}  Desc={ek['desc']}  KeyLen={ek['key_len']}  Replay={ek['replay']}")
    if sess["anonce"]:
        print(f"  ANonce : {sess['anonce']}")
    if sess["snonce"]:
        print(f"  SNonce : {sess['snonce']}")
    if ek["has_mic"]:
        print(f"  MIC    : {ek['mic']}")
    if ek["key_data_len"] > 0:
        print(f"  KeyData: ({ek['key_data_len']} B) {ek['key_data'][:96]}")
    if {"M1", "M2", "M3", "M4"}.issubset(sess["msgs"]):
        print(f"  >>> COMPLETE 4/4 WPA2 HANDSHAKE CAPTURED FOR {ssid_str!r} ({bssid}) <<<")
    print("=" * 72, flush=True)


def main():
    # Start from since=0 so already-buffered Beacons are correlated with incoming EAPOL frames.
    print(f"[NetHat] Watching {API}/api/stream?since=0 (Ctrl+C to stop)...", flush=True)
    event = ""
    try:
        with urllib.request.urlopen(f"{API}/api/stream?since=0") as resp:
            for raw_line in resp:
                line = raw_line.decode("utf-8", "ignore").rstrip("\r\n")
                if line.startswith("event: "):
                    event = line[7:]
                elif line.startswith("data: ") and event == "packet":
                    handle_packet(json.loads(line[6:]))
                    event = ""
    except KeyboardInterrupt:
        print(f"\nStopped. Seen {len(known_aps)} unique APs, {len(sessions)} EAPOL pairs.")


if __name__ == "__main__":
    main()
