"""
NetHat Python Script: Unique Wi-Fi Beacon Scanner + Concurrent EAPOL Correlator
------------------------------------------------------------------------------
Upload this script in NetHat Terminal (`#/terminal` -> Upload .py) or paste
it into the editor and click Run Script.

What it does:
  1. Scans 802.11 Beacon frames (@nethat.on_id(5010) + @nethat.on_id(5000) fallback)
     and displays each UNIQUE access point (deduplicated by BSSID) once, along
     with SSID, channel, security (Open/WEP/WPA1/WPA2/WPA3), and country.
     If a hidden AP later reveals its SSID, it updates and prints the reveal.
  2. Concurrently scans EAPOL-Key frames (@nethat.on_id(4000) + LLC/SNAP fallback)
     on both Wi-Fi monitor captures (Radiotap + 802.11 / QoS Data) and Ethernet.
  3. Whenever an EAPOL frame belongs to a BSSID/AP already recorded from a Beacon,
     it prints the FULL EAPOL message details alongside the AP's SSID, channel,
     security, ANonce/SNonce, MIC, replay counter, IV, RSC, key info, and key data.
  4. Tracks 4-way handshake completeness per (AP, STA) pair and alerts on 4/4.
  5. Writes structured JSONL logs to /tmp/nethat_wifi_correlator.jsonl.

REPL helpers (type in the Terminal >>> prompt anytime):
  >>> aps()          # Show table of unique Beacon-discovered APs
  >>> handshakes()   # Show all EAPOL handshake sessions & SSIDs
"""

import json
import struct
from pathlib import Path

import nethat

LOG_PATH = Path("/tmp/nethat_wifi_correlator.jsonl")

# 802.11i Key Info bit flags
KI_PAIRWISE     = 0x0008
KI_INSTALL      = 0x0040
KI_ACK          = 0x0080
KI_MIC          = 0x0100
KI_SECURE       = 0x0200
KI_ERROR        = 0x0400
KI_REQUEST      = 0x0800
KI_ENC_KEY_DATA = 0x1000

ZERO_NONCE = "00" * 32
ZERO_MIC   = "00" * 16

# State dictionaries
known_aps = {}       # bssid -> {bssid, ssid, channel, security, country, count, first_ts, last_ts}
sessions = {}        # (ap_mac, sta_mac) -> {bssid, msgs, anonce, snonce, eapol_count}
unmatched_eapol = {} # bssid -> count of EAPOL frames seen before any beacon


def _fmt_mac(b):
    return ":".join(f"{x:02x}" for x in b)


def _log_jsonl(record):
    try:
        with LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record) + "\n")
    except Exception as exc:
        print(f"[LOG ERR] {LOG_PATH}: {exc}")


# ---------------- Beacon Parser (Raw Radiotap + 802.11) ----------------

def _parse_beacon_raw(raw):
    """Extract (bssid, ssid, channel, security, country, beacon_int, caps) from raw bytes."""
    if len(raw) < 4:
        return None
    rt_len = struct.unpack_from("<H", raw, 2)[0]
    if rt_len < 4 or rt_len + 24 > len(raw):
        return None

    fc = struct.unpack_from("<H", raw, rt_len)[0]
    # Management Beacon: type=0, subtype=8 -> (fc & 0x00fc) == 0x0080
    if (fc & 0x00FC) != 0x0080:
        return None

    bssid = _fmt_mac(raw[rt_len + 16 : rt_len + 22]).lower()
    fixed_off = rt_len + 24
    if fixed_off + 12 > len(raw):
        return None

    _, beacon_int, caps = struct.unpack_from("<QHH", raw, fixed_off)
    has_privacy = bool(caps & 0x0010)
    has_rsn = False
    has_wpa1 = False
    ssid = None
    channel = None
    country = ""

    pos = fixed_off + 12
    end = len(raw)
    while pos + 2 <= end:
        tag, ie_len = raw[pos], raw[pos + 1]
        pos += 2
        if pos + ie_len > end:
            break
        val = raw[pos : pos + ie_len]
        if tag == 0:
            if ie_len > 0 and any(b != 0 for b in val):
                ssid = val.decode("utf-8", errors="replace")
            else:
                ssid = "<hidden>"
        elif tag == 3 and ie_len >= 1:
            channel = val[0]
        elif tag == 7 and ie_len >= 2:
            country = val[:2].decode("ascii", errors="replace").strip()
        elif tag == 48:
            has_rsn = True
        elif tag == 221 and ie_len >= 4 and val[:4] == b"\x00\x50\xf2\x01":
            has_wpa1 = True
        pos += ie_len

    if has_rsn:
        security = "WPA2/WPA3 (RSN)"
    elif has_wpa1:
        security = "WPA1"
    elif has_privacy:
        security = "WEP/Privacy"
    else:
        security = "Open"

    return {
        "bssid": bssid,
        "ssid": ssid if ssid is not None else "<hidden>",
        "channel": channel,
        "security": security,
        "country": country,
        "beacon_int": beacon_int,
        "caps": f"0x{caps:04x}",
    }


def _record_beacon(pkt):
    info = _parse_beacon_raw(pkt.get("bytes", b""))
    if info is None:
        # Fallback to .bedins fields if raw bytes were incomplete
        f = pkt.get("fields", {})
        bssid = (f.get("addr3") or "").lower()
        if not bssid:
            return
        info = {
            "bssid": bssid,
            "ssid": f.get("ssid") or "<hidden>",
            "channel": f.get("ds_channel"),
            "security": "Unknown",
            "country": f.get("country") or "",
            "beacon_int": f.get("beacon_interval") or 0,
            "caps": f.get("capabilities") or "",
        }

    bssid = info["bssid"]
    ts_s = round(pkt.get("ts_us", 0) / 1_000_000.0, 6)
    existing = known_aps.get(bssid)

    if existing is None:
        entry = {
            **info,
            "count": 1,
            "first_ts": ts_s,
            "last_ts": ts_s,
        }
        known_aps[bssid] = entry
        ch_str = f"ch {entry['channel']}" if entry["channel"] is not None else "ch ?"
        cc_str = f" country={entry['country']}" if entry["country"] else ""
        print(
            f"[NEW AP #{len(known_aps)}] SSID=\"{entry['ssid']}\" "
            f"BSSID={bssid} {ch_str} sec={entry['security']}{cc_str}"
        )
        _log_jsonl({"event": "beacon_new", **entry})

        # Note if EAPOL traffic was already observed for this BSSID before its beacon
        if bssid in unmatched_eapol:
            prev_n = unmatched_eapol.pop(bssid)
            nethat.alert(
                f"[CORRELATED LATE] BSSID={bssid} resolved to SSID=\"{entry['ssid']}\" "
                f"({prev_n} earlier EAPOL frame(s) matched)"
            )
    else:
        existing["count"] += 1
        existing["last_ts"] = ts_s
        # Print update once if a hidden network reveals its SSID
        if existing["ssid"] == "<hidden>" and info["ssid"] != "<hidden>":
            existing["ssid"] = info["ssid"]
            nethat.alert(f"[SSID REVEALED] BSSID={bssid} -> SSID=\"{info['ssid']}\"")
            _log_jsonl({"event": "ssid_revealed", "bssid": bssid, "ssid": info["ssid"], "ts": ts_s})
        if existing["channel"] is None and info["channel"] is not None:
            existing["channel"] = info["channel"]
        if existing["security"] == "Unknown" and info["security"] != "Unknown":
            existing["security"] = info["security"]


# ---------------- EAPOL Parser (Wi-Fi LLC/SNAP + Ethernet/VLAN) ----------------

def _find_eapol_context(raw):
    """Return (eapol_offset, src_mac, dst_mac, bssid) or (None, ...)."""
    # 1. Wired Ethernet / 802.1Q VLAN
    if len(raw) >= 18:
        eth_type = struct.unpack_from("!H", raw, 12)[0]
        if eth_type == 0x888E:
            src, dst = _fmt_mac(raw[6:12]).lower(), _fmt_mac(raw[0:6]).lower()
            return 14, src, dst, ""
        if eth_type in (0x8100, 0x88A8) and len(raw) >= 22:
            if struct.unpack_from("!H", raw, 16)[0] == 0x888E:
                src, dst = _fmt_mac(raw[6:12]).lower(), _fmt_mac(raw[0:6]).lower()
                return 18, src, dst, ""

    # 2. Wi-Fi monitor mode: Radiotap + 802.11 Data/QoS Data + LLC/SNAP 88 8e
    llc_idx = raw.find(b"\xaa\xaa\x03\x00\x00\x00\x88\x8e")
    if llc_idx != -1 and llc_idx + 12 <= len(raw):
        src, dst, bssid = "unknown", "unknown", ""
        if len(raw) >= 4:
            rt_len = struct.unpack_from("<H", raw, 2)[0]
            if rt_len + 24 <= llc_idx:
                fc = struct.unpack_from("<H", raw, rt_len)[0]
                to_ds = bool(fc & 0x0100)
                from_ds = bool(fc & 0x0200)
                a1 = _fmt_mac(raw[rt_len + 4 : rt_len + 10]).lower()
                a2 = _fmt_mac(raw[rt_len + 10 : rt_len + 16]).lower()
                a3 = _fmt_mac(raw[rt_len + 16 : rt_len + 22]).lower()
                if from_ds and not to_ds:
                    dst, bssid, src = a1, a2, a3
                elif to_ds and not from_ds:
                    bssid, src, dst = a1, a2, a3
                else:
                    dst, src, bssid = a1, a2, a3
        return llc_idx + 8, src, dst, bssid

    return None, "unknown", "unknown", ""


def _classify_eapol_key(ki, nonce_hex):
    pw  = bool(ki & KI_PAIRWISE)
    ins = bool(ki & KI_INSTALL)
    ack = bool(ki & KI_ACK)
    mic = bool(ki & KI_MIC)
    sec = bool(ki & KI_SECURE)
    if not pw:
        if ack and mic:
            return "Group-M1/2", "AP->STA", "GNonce"
        if mic and not ack:
            return "Group-M2/2", "STA->AP", "None"
        return "Group-Key", "unknown", "None"
    if ack and not mic and not ins:
        return "M1/4", "AP->STA", "ANonce"
    if not ack and mic and not sec:
        return "M2/4", "STA->AP", "SNonce"
    if ack and mic and ins:
        return "M3/4", "AP->STA", "ANonce"
    if not ack and mic and sec:
        return "M4/4", "STA->AP", "None" if nonce_hex == ZERO_NONCE else "SNonce"
    return "EAPOL-Key", "unknown", "Nonce"


def _key_flags(ki):
    flags = []
    for mask, name in (
        (KI_PAIRWISE, "Pairwise"),
        (KI_INSTALL, "Install"),
        (KI_ACK, "ACK"),
        (KI_MIC, "MIC"),
        (KI_SECURE, "Secure"),
        (KI_ERROR, "Error"),
        (KI_REQUEST, "Request"),
        (KI_ENC_KEY_DATA, "Encrypted-Data"),
    ):
        if ki & mask:
            flags.append(name)
    return flags


def _lookup_ap(bssid, ap_mac, sta_mac):
    for candidate in (bssid, ap_mac, sta_mac):
        if candidate and candidate in known_aps:
            return known_aps[candidate]
    return None


def _record_eapol(pkt):
    raw = pkt.get("bytes", b"")
    off, src, dst, bssid = _find_eapol_context(raw)
    if off is None or off + 4 > len(raw):
        return

    version, ptype, body_len = struct.unpack_from("!BBH", raw, off)
    ver_label = {1: "802.1X-2001", 2: "802.1X-2004", 3: "802.1X-2010"}.get(version, f"v{version}")
    ts_s = round(pkt.get("ts_us", 0) / 1_000_000.0, 6)

    # Non-key EAPOL frames (Start / Logoff / EAP-Packet)
    if ptype != 3 or off + 4 + 95 > len(raw):
        ap_info = _lookup_ap(bssid, src, dst)
        if ap_info:
            ptype_name = {0: "EAP-Packet", 1: "EAPOL-Start", 2: "EAPOL-Logoff", 4: "ASF-Alert"}.get(ptype, f"type-{ptype}")
            nethat.alert(
                f"[EAPOL {ptype_name} | SSID=\"{ap_info['ssid']}\"] pkt#{pkt.get('id', 0)} "
                f"BSSID={ap_info['bssid']} src={src} dst={dst} ver={ver_label} len={body_len}"
            )
            _log_jsonl({
                "event": "eapol_other", "ts": ts_s, "pkt_id": pkt.get("id", 0),
                "ssid": ap_info["ssid"], "bssid": ap_info["bssid"],
                "type": ptype_name, "version": ver_label, "src": src, "dst": dst,
            })
        return

    koff = off + 4
    desc_type, ki, key_len, replay = struct.unpack_from("!BHHQ", raw, koff)
    nonce_hex    = raw[koff + 13 : koff + 45].hex()
    iv_hex       = raw[koff + 45 : koff + 61].hex()
    rsc_hex      = raw[koff + 61 : koff + 69].hex()
    key_id_hex   = raw[koff + 69 : koff + 77].hex()
    mic_hex      = raw[koff + 77 : koff + 93].hex()
    key_data_len = struct.unpack_from("!H", raw, koff + 93)[0]
    key_data_hex = raw[koff + 95 : koff + 95 + min(key_data_len, 48)].hex()

    msg, direction, nonce_role = _classify_eapol_key(ki, nonce_hex)
    if direction == "AP->STA":
        ap_mac, sta_mac = src, dst
    elif direction == "STA->AP":
        ap_mac, sta_mac = dst, src
    else:
        ap_mac, sta_mac = (bssid or src), dst

    desc_name = {2: "RSN / IEEE 802.11i", 254: "WPA"}.get(desc_type, f"type-{desc_type}")
    key_ver = {
        1: "HMAC-MD5/RC4 (WPA1)",
        2: "HMAC-SHA1/AES (WPA2)",
        3: "AES-128-CMAC (WPA2/WPA3)",
    }.get(ki & 0x0007, f"v{ki & 0x0007}")
    flags = _key_flags(ki)

    ap_info = _lookup_ap(bssid, ap_mac, sta_mac)
    pair = (ap_mac, sta_mac)
    sess = sessions.setdefault(
        pair,
        {"bssid": bssid or ap_mac, "msgs": set(), "anonce": "", "snonce": "", "eapol_count": 0},
    )
    sess["msgs"].add(msg)
    sess["eapol_count"] += 1
    if nonce_role == "ANonce" and nonce_hex != ZERO_NONCE:
        sess["anonce"] = nonce_hex
    if nonce_role == "SNonce" and nonce_hex != ZERO_NONCE:
        sess["snonce"] = nonce_hex

    record = {
        "event": "eapol_key",
        "ts": ts_s,
        "pkt_id": pkt.get("id", 0),
        "matched_beacon": ap_info is not None,
        "ssid": ap_info["ssid"] if ap_info else None,
        "channel": ap_info["channel"] if ap_info else None,
        "ap_security": ap_info["security"] if ap_info else None,
        "bssid": ap_info["bssid"] if ap_info else (bssid or ap_mac),
        "ap_mac": ap_mac,
        "sta_mac": sta_mac,
        "direction": direction,
        "message": msg,
        "eapol_version": ver_label,
        "descriptor": desc_name,
        "key_version": key_ver,
        "key_info": f"0x{ki:04x}",
        "key_flags": flags,
        "key_len": key_len,
        "replay_counter": replay,
        "nonce_role": nonce_role,
        "nonce": nonce_hex,
        "key_iv": iv_hex,
        "key_rsc": rsc_hex,
        "key_id": key_id_hex,
        "mic": mic_hex if mic_hex != ZERO_MIC else "",
        "key_data_len": key_data_len,
        "key_data_preview": key_data_hex,
    }
    _log_jsonl(record)

    if ap_info is not None:
        ch_str = f"ch {ap_info['channel']}" if ap_info["channel"] is not None else "ch ?"
        header = (
            f"[EAPOL {msg} | SSID=\"{ap_info['ssid']}\" ({ch_str}, {ap_info['security']})] "
            f"pkt#{record['pkt_id']} {direction} AP={ap_mac} STA={sta_mac}"
        )
        details = (
            f"  ver={ver_label} desc={desc_name} cipher={key_ver} "
            f"replay={replay} key_info=0x{ki:04x} [{','.join(flags)}] key_len={key_len}\n"
            f"  {nonce_role}={nonce_hex}\n"
            f"  MIC={record['mic'] or '(none)'} IV={iv_hex} RSC={rsc_hex} "
            f"key_data_len={key_data_len}"
            + (f" data={key_data_hex}" if key_data_hex else "")
        )
        nethat.alert(header + "\n" + details)
    else:
        key = bssid or ap_mac
        unmatched_eapol[key] = unmatched_eapol.get(key, 0) + 1
        print(
            f"[EAPOL {msg} | no beacon yet for {key}] pkt#{record['pkt_id']} "
            f"{direction} AP={ap_mac} STA={sta_mac} replay={replay} "
            f"{nonce_role}={nonce_hex[:24]}..."
        )

    if {"M1/4", "M2/4", "M3/4", "M4/4"}.issubset(sess["msgs"]):
        ssid_label = f"\"{ap_info['ssid']}\"" if ap_info else "<unknown SSID>"
        nethat.alert(
            f"[HANDSHAKE COMPLETE 4/4 | SSID={ssid_label}] "
            f"AP={ap_mac} STA={sta_mac} "
            f"ANonce={sess['anonce'][:24]}... SNonce={sess['snonce'][:24]}..."
        )


# ---------------- NetHat Hooks ----------------

@nethat.on_id(5010)
def on_beacon_id(pkt):
    _record_beacon(pkt)


@nethat.on_id(5000)
def on_radiotap_fallback(pkt):
    # Catches Beacons even if a custom .bedins rule set lacks 5010
    if not nethat.has_id(pkt, 5010) and pkt.get("protocol") == "BEACON":
        _record_beacon(pkt)


@nethat.on_id(4000)
def on_eapol_id(pkt):
    _record_eapol(pkt)


@nethat.on_packet
def on_eapol_fallback(pkt):
    if not nethat.has_id(pkt, 4000) and b"\xaa\xaa\x03\x00\x00\x00\x88\x8e" in pkt.get("bytes", b""):
        _record_eapol(pkt)


# ---------------- Interactive REPL Helpers ----------------

def aps():
    """Call in REPL: >>> aps()"""
    print(f"Unique APs recorded: {len(known_aps)}")
    for idx, ap in enumerate(known_aps.values(), 1):
        ch = f"ch {ap['channel']}" if ap["channel"] is not None else "ch ?"
        print(
            f"  {idx:2d}. {ap['bssid']}  SSID=\"{ap['ssid']}\"  {ch}  "
            f"{ap['security']}  beacons={ap['count']}"
        )


def handshakes():
    """Call in REPL: >>> handshakes()"""
    print(f"EAPOL sessions tracked: {len(sessions)} | Log: {LOG_PATH}")
    for (ap_mac, sta_mac), s in sessions.items():
        ap_info = _lookup_ap(s["bssid"], ap_mac, sta_mac)
        ssid = f"\"{ap_info['ssid']}\"" if ap_info else "<unknown>"
        complete = "COMPLETE" if {"M1/4", "M2/4", "M3/4", "M4/4"}.issubset(s["msgs"]) else "partial"
        print(
            f"  SSID={ssid} AP={ap_mac} STA={sta_mac} [{complete}] "
            f"msgs={sorted(s['msgs'])} ANonce={'yes' if s['anonce'] else 'no'} "
            f"SNonce={'yes' if s['snonce'] else 'no'}"
        )


print(
    "Wi-Fi Beacon + EAPOL correlator armed (IDs 5010 + 4000 + fallbacks). "
    f"JSONL log: {LOG_PATH}. Run aps() or handshakes() in the REPL."
)
