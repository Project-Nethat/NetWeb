"""
NetHat Python Script: WPA/WPA2/WPA3 EAPOL 4-Way Handshake & Nonce Logger
------------------------------------------------------------------------
Upload this file in the NetHat Terminal page (`#/terminal`), or paste it
into the editor and click Run.

Hooks:
  - @nethat.on_id(4000)  -> Ethernet / VLAN / .bedins-parsed EAPOL frames
  - @nethat.on_packet    -> Fallback scanner for Radiotap + 802.11 monitor
                            frames carrying LLC/SNAP EtherType 0x888e

Logs every EAPOL-Key frame (M1/M2/M3/M4), prints ANonce / SNonce / MIC /
Replay Counter / Key Descriptor / MAC addresses, tracks handshake progress
per (AP, STA) pair, and appends structured JSON Lines to:
  /tmp/nethat_eapol_handshakes.jsonl

Optional: set REMOTE_WEBHOOK_URL (or call nethat.send_tcp / send_udp) to
forward each captured message to a remote collector over the network.
"""

import json
import struct
from pathlib import Path

import nethat

LOG_PATH = Path("/tmp/nethat_eapol_handshakes.jsonl")
REMOTE_WEBHOOK_URL = ""  # e.g. "http://127.0.0.1:9000/eapol"

# Key Info bit masks (IEEE 802.11i-2004, section 8.5.2)
KI_KEY_TYPE_PAIRWISE = 0x0008
KI_INSTALL           = 0x0040
KI_KEY_ACK           = 0x0080
KI_KEY_MIC           = 0x0100
KI_SECURE            = 0x0200
KI_ERROR             = 0x0400
KI_REQUEST           = 0x0800
KI_ENC_KEY_DATA      = 0x1000

ZERO_NONCE = "00" * 32
ZERO_MIC   = "00" * 16

# Track state per (ap_mac, sta_mac)
sessions = {}
total_eapol_key = 0


def _fmt_mac(b):
    return ":".join(f"{x:02x}" for x in b)


def _find_eapol_offset(raw):
    """Locate the start of the 4-byte EAPOL header plus (src_mac, dst_mac)."""
    if len(raw) >= 18:
        eth_type = struct.unpack_from("!H", raw, 12)[0]
        if eth_type == 0x888E:
            return 14, _fmt_mac(raw[6:12]), _fmt_mac(raw[0:6])
        # Single 802.1Q VLAN tag (0x8100 / 0x88a8)
        if eth_type in (0x8100, 0x88A8) and len(raw) >= 22:
            inner_type = struct.unpack_from("!H", raw, 16)[0]
            if inner_type == 0x888E:
                return 18, _fmt_mac(raw[6:12]), _fmt_mac(raw[0:6])

    # Fallback: Wi-Fi LLC/SNAP header (aa aa 03 00 00 00 88 8e)
    llc_idx = raw.find(b"\xaa\xaa\x03\x00\x00\x00\x88\x8e")
    if llc_idx != -1 and llc_idx + 12 <= len(raw):
        src_mac, dst_mac = "unknown", "unknown"
        # Best-effort 802.11 header address extraction if Radiotap precedes it
        if len(raw) >= 4:
            rt_len = struct.unpack_from("<H", raw, 2)[0]
            if rt_len + 24 <= llc_idx:
                fc = struct.unpack_from("<H", raw, rt_len)[0]
                to_ds = bool(fc & 0x0100)
                from_ds = bool(fc & 0x0200)
                addr1 = _fmt_mac(raw[rt_len + 4 : rt_len + 10])
                addr2 = _fmt_mac(raw[rt_len + 10 : rt_len + 16])
                addr3 = _fmt_mac(raw[rt_len + 16 : rt_len + 22])
                if from_ds and not to_ds:
                    dst_mac, src_mac = addr1, addr3
                elif to_ds and not from_ds:
                    dst_mac, src_mac = addr3, addr2
                else:
                    dst_mac, src_mac = addr1, addr2
        return llc_idx + 8, src_mac, dst_mac

    return None, "unknown", "unknown"


def _classify_key_message(key_info, nonce_hex):
    """Return (msg_label, direction, nonce_role)."""
    pairwise = bool(key_info & KI_KEY_TYPE_PAIRWISE)
    ack      = bool(key_info & KI_KEY_ACK)
    mic      = bool(key_info & KI_KEY_MIC)
    install  = bool(key_info & KI_INSTALL)
    secure   = bool(key_info & KI_SECURE)

    if not pairwise:
        if ack and mic:
            return "Group-M1", "AP->STA", "GNonce"
        if mic and not ack:
            return "Group-M2", "STA->AP", "None"
        return "Group-Key", "unknown", "None"

    if ack and not mic and not install:
        return "M1/4", "AP->STA", "ANonce"
    if not ack and mic and not secure:
        return "M2/4", "STA->AP", "SNonce"
    if ack and mic and install:
        return "M3/4", "AP->STA", "ANonce"
    if not ack and mic and secure:
        return "M4/4", "STA->AP", "None" if nonce_hex == ZERO_NONCE else "SNonce"
    return "EAPOL-Key", "unknown", "Nonce"


def _key_flags(key_info):
    names = []
    for mask, name in (
        (KI_KEY_TYPE_PAIRWISE, "Pairwise"),
        (KI_INSTALL, "Install"),
        (KI_KEY_ACK, "ACK"),
        (KI_KEY_MIC, "MIC"),
        (KI_SECURE, "Secure"),
        (KI_ERROR, "Error"),
        (KI_REQUEST, "Request"),
        (KI_ENC_KEY_DATA, "Encrypted-Data"),
    ):
        if key_info & mask:
            names.append(name)
    return names


def _parse_eapol_key(pkt):
    raw = pkt.get("bytes", b"")
    off, src_mac, dst_mac = _find_eapol_offset(raw)
    if off is None or off + 4 > len(raw):
        return None

    version, eapol_type, body_len = struct.unpack_from("!BBH", raw, off)
    if eapol_type != 3 or off + 4 + 95 > len(raw):
        return None

    key_off = off + 4
    desc_type, key_info, key_len, replay = struct.unpack_from("!BHHQ", raw, key_off)
    nonce_hex    = raw[key_off + 13 : key_off + 45].hex()
    iv_hex       = raw[key_off + 45 : key_off + 61].hex()
    rsc_hex      = raw[key_off + 61 : key_off + 69].hex()
    mic_hex      = raw[key_off + 77 : key_off + 93].hex()
    key_data_len = struct.unpack_from("!H", raw, key_off + 93)[0]

    msg, direction, nonce_role = _classify_key_message(key_info, nonce_hex)
    if direction == "AP->STA":
        ap_mac, sta_mac = src_mac, dst_mac
    elif direction == "STA->AP":
        ap_mac, sta_mac = dst_mac, src_mac
    else:
        ap_mac, sta_mac = src_mac, dst_mac

    # Cross-check with .bedins parsed fields when present.
    fields = pkt.get("fields", {})
    key_ver = key_info & 0x0007
    ver_name = {
        1: "HMAC-MD5/RC4 (WPA1)",
        2: "HMAC-SHA1/AES (WPA2)",
        3: "AES-128-CMAC (WPA2/WPA3)",
    }.get(key_ver, f"v{key_ver}")

    return {
        "ts": round(pkt.get("ts_us", 0) / 1_000_000.0, 6),
        "pkt_id": pkt.get("id", 0),
        "bedcode_id": pkt.get("bedcode_id", 0),
        "eapol_version": version,
        "descriptor": fields.get("descriptor", f"type-{desc_type}"),
        "key_version": ver_name,
        "message": msg,
        "direction": direction,
        "ap": ap_mac,
        "sta": sta_mac,
        "replay_counter": replay,
        "key_info": f"0x{key_info:04x}",
        "key_flags": _key_flags(key_info),
        "nonce_role": nonce_role,
        "nonce": nonce_hex,
        "mic": mic_hex if mic_hex != ZERO_MIC else "",
        "key_iv": iv_hex,
        "key_rsc": rsc_hex,
        "key_len": key_len,
        "key_data_len": key_data_len,
    }


def _record_entry(entry):
    global total_eapol_key
    total_eapol_key += 1

    pair = (entry["ap"], entry["sta"])
    sess = sessions.setdefault(
        pair,
        {"messages": set(), "anonce": "", "snonce": "", "last_replay": -1},
    )
    sess["messages"].add(entry["message"])
    sess["last_replay"] = entry["replay_counter"]
    if entry["nonce_role"] == "ANonce" and entry["nonce"] != ZERO_NONCE:
        sess["anonce"] = entry["nonce"]
    if entry["nonce_role"] == "SNonce" and entry["nonce"] != ZERO_NONCE:
        sess["snonce"] = entry["nonce"]

    nonce_tag = (
        f"{entry['nonce_role']}={entry['nonce']}"
        if entry["nonce_role"] in ("ANonce", "SNonce") and entry["nonce"] != ZERO_NONCE
        else f"nonce={entry['nonce'][:16]}..."
    )
    mic_tag = f" MIC={entry['mic']}" if entry["mic"] else ""
    line = (
        f"[EAPOL {entry['message']}] pkt#{entry['pkt_id']} "
        f"{entry['ap']} <-> {entry['sta']} "
        f"replay={entry['replay_counter']} {entry['key_info']} "
        f"[{','.join(entry['key_flags'])}] {nonce_tag}{mic_tag}"
    )
    nethat.alert(line)

    # Persist JSON Lines record
    try:
        with LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry) + "\n")
    except Exception as exc:
        print(f"Failed to write {LOG_PATH}: {exc}")

    # Announce handshake completion milestones
    have = sess["messages"]
    if {"M1/4", "M2/4", "M3/4", "M4/4"}.issubset(have):
        nethat.alert(
            f"[HANDSHAKE COMPLETE 4/4] AP={entry['ap']} STA={entry['sta']} "
            f"ANonce={sess['anonce'][:24]}... SNonce={sess['snonce'][:24]}..."
        )
    elif sess["anonce"] and sess["snonce"] and entry["message"] == "M2/4":
        print(
            f"[NONCE PAIR READY] AP={entry['ap']} STA={entry['sta']} "
            f"(ANonce + SNonce captured)"
        )

    # Optional remote HTTP JSON forwarding
    if REMOTE_WEBHOOK_URL:
        try:
            nethat.http_post(REMOTE_WEBHOOK_URL, entry, timeout=2.0)
        except Exception as exc:
            print(f"Remote forward failed: {exc}")


@nethat.on_id(4000)
def on_eapol_bedins(pkt):
    entry = _parse_eapol_key(pkt)
    if entry is not None:
        _record_entry(entry)


@nethat.on_packet
def on_wifi_eapol_fallback(pkt):
    if nethat.has_id(pkt, 4000):
        return
    raw = pkt.get("bytes", b"")
    if b"\xaa\xaa\x03\x00\x00\x00\x88\x8e" not in raw:
        return
    entry = _parse_eapol_key(pkt)
    if entry is not None:
        _record_entry(entry)


def handshake_summary():
    """Call from the Python REPL: >>> handshake_summary()"""
    print(f"EAPOL-Key frames logged: {total_eapol_key} | Log file: {LOG_PATH}")
    if not sessions:
        print("No 4-way handshake sessions observed yet.")
        return
    for (ap, sta), info in sessions.items():
        msgs = ", ".join(sorted(info["messages"]))
        complete = "COMPLETE" if {"M1/4", "M2/4", "M3/4", "M4/4"}.issubset(info["messages"]) else "partial"
        print(
            f"  {ap} <-> {sta} [{complete}] msgs=[{msgs}] "
            f"ANonce={'yes' if info['anonce'] else 'no'} "
            f"SNonce={'yes' if info['snonce'] else 'no'}"
        )


print(
    f"EAPOL 4-way handshake logger armed (bedcode-id 4000 + Wi-Fi LLC fallback). "
    f"Logging JSONL to {LOG_PATH}. Run handshake_summary() anytime."
)
