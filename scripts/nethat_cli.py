#!/usr/bin/env python3
"""
NetHat v1.0 Cross-Platform Interactive CLI Installer & Repository Manager.

Works on Linux and Windows (auto-detected) using Python 3 stdlib only.
Manages:
  - One-shot setup (Bedrock + Bedcode + NetWeb + drivers)
  - Remote synchronization across all 3 component repositories
  - $PATH registration & removal (Linux shell profiles + Windows Registry)
  - Recursive .bedins library import & remote download (unique entries only)
  - Complete uninstallation
"""

import argparse
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
import tarfile
from pathlib import Path

REPOS = {
    "bedrock": "https://github.com/psycatwrist/Bedrock.git",
    "bedcode": "https://github.com/psycatwrist/Bedcode.git",
    "netweb":  "https://github.com/Project-Nethat/NetWeb.git",
}

PATH_MARKER_BEGIN = "# >>> NetHat PATH >>>"
PATH_MARKER_END   = "# <<< NetHat PATH <<<"


def is_windows() -> bool:
    return platform.system().lower().startswith("win")


def detect_root() -> Path:
    here = Path(__file__).resolve()
    if (here.parent.parent / "Makefile").exists() or (here.parent.parent / "bedins_lib").exists():
        return here.parent.parent
    return Path.cwd()


def run(cmd, cwd=None, check=True):
    print(f"  $ {' '.join(str(c) for c in cmd)}")
    return subprocess.run(cmd, cwd=cwd, check=check)


def yes_no(prompt: str, default: bool = False) -> bool:
    suffix = " [Y/n]: " if default else " [y/N]: "
    try:
        ans = input(prompt + suffix).strip().lower()
    except EOFError:
        return default
    if not ans:
        return default
    return ans in ("y", "yes")


# ---------------- $PATH Management (Linux & Windows) ----------------

def add_to_path(bin_dir: Path) -> None:
    bin_str = str(bin_dir.resolve())
    if is_windows():
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Environment", 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:
            try:
                cur, _ = winreg.QueryValueEx(key, "Path")
            except FileNotFoundError:
                cur = ""
            parts = [p for p in cur.split(";") if p]
            if bin_str.lower() not in [p.lower() for p in parts]:
                parts.append(bin_str)
                winreg.SetValueEx(key, "Path", 0, winreg.REG_EXPAND_SZ, ";".join(parts))
                print(f"[OK] Added {bin_str} to Windows User PATH (reopen terminal to apply).")
            else:
                print(f"[OK] {bin_str} is already in Windows User PATH.")
        return

    block = f"\n{PATH_MARKER_BEGIN}\nexport PATH=\"{bin_str}:$PATH\"\n{PATH_MARKER_END}\n"
    profiles = [Path.home() / ".bashrc", Path.home() / ".zshrc", Path.home() / ".profile"]
    updated = 0
    for prof in profiles:
        if not prof.exists() and prof.name != ".bashrc":
            continue
        text = prof.read_text(encoding="utf-8") if prof.exists() else ""
        if PATH_MARKER_BEGIN in text:
            text = re.sub(rf"\n?{re.escape(PATH_MARKER_BEGIN)}.*?{re.escape(PATH_MARKER_END)}\n?", block, text, flags=re.S)
        else:
            text += block
        prof.write_text(text, encoding="utf-8")
        print(f"[OK] Updated {prof}")
        updated += 1
    if updated == 0:
        print(f"[INFO] Add manually: export PATH=\"{bin_str}:$PATH\"")

    # Optional /usr/local/bin convenience symlinks if writable
    usr_bin = Path("/usr/local/bin")
    if os.access(usr_bin, os.W_OK):
        for name, target in [("nethat", bin_dir / "nethat"), ("nethat-ctl", detect_root() / "scripts" / "nethat_cli.py")]:
            if target.exists():
                link = usr_bin / name
                if link.exists() or link.is_symlink():
                    link.unlink()
                link.symlink_to(target)
                print(f"[OK] Linked {link} -> {target}")


def remove_from_path() -> None:
    if is_windows():
        import winreg
        root_bin = str((detect_root() / "bin").resolve()).lower()
        root_scripts = str((detect_root() / "scripts").resolve()).lower()
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Environment", 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:
            try:
                cur, _ = winreg.QueryValueEx(key, "Path")
            except FileNotFoundError:
                return
            parts = [p for p in cur.split(";") if p and p.lower() not in (root_bin, root_scripts)]
            winreg.SetValueEx(key, "Path", 0, winreg.REG_EXPAND_SZ, ";".join(parts))
            print("[OK] Cleaned NetHat entries from Windows User PATH.")
        return

    for prof in [Path.home() / ".bashrc", Path.home() / ".zshrc", Path.home() / ".profile"]:
        if not prof.exists():
            continue
        text = prof.read_text(encoding="utf-8")
        if PATH_MARKER_BEGIN in text:
            cleaned = re.sub(rf"\n?{re.escape(PATH_MARKER_BEGIN)}.*?{re.escape(PATH_MARKER_END)}\n?", "\n", text, flags=re.S)
            prof.write_text(cleaned, encoding="utf-8")
            print(f"[OK] Removed NetHat PATH block from {prof}")

    for name in ("nethat", "nethat-ctl"):
        link = Path("/usr/local/bin") / name
        if link.is_symlink() and os.access(link.parent, os.W_OK):
            link.unlink()
            print(f"[OK] Removed symlink {link}")


# ---------------- .bedins Unique-Entry Library Manager ----------------

PROTO_RE = re.compile(r"^\s*protocol\s+([A-Za-z0-9_]+)\s*\{", re.M)
ID_RE    = re.compile(r"^\s*id\s+(\d+)\b", re.M)


def scan_bedins_index(lib_dir: Path):
    ids = set()
    protos = set()
    if not lib_dir.exists():
        return ids, protos
    for p in lib_dir.rglob("*.bedins"):
        try:
            txt = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for m in ID_RE.finditer(txt):
            ids.add(int(m.group(1)))
        for m in PROTO_RE.finditer(txt):
            protos.add(m.group(1))
    return ids, protos


def merge_bedins_folder(src_dir: Path, root: Path) -> None:
    if not src_dir.exists() or not src_dir.is_dir():
        print(f"[ERR] Folder not found: {src_dir}")
        return

    dst_main = root / "bedins_lib"
    dst_bedcode = root / "bedcode" / "bedins_lib"
    dst_main.mkdir(parents=True, exist_ok=True)

    existing_ids, existing_protos = scan_bedins_index(dst_main)
    added, skipped, invalid = 0, 0, 0

    for src_file in sorted(src_dir.rglob("*.bedins")):
        rel = src_file.relative_to(src_dir)
        try:
            txt = src_file.read_text(encoding="utf-8", errors="replace")
        except OSError:
            invalid += 1
            continue

        file_ids = [int(m.group(1)) for m in ID_RE.finditer(txt)]
        file_protos = [m.group(1) for m in PROTO_RE.finditer(txt)]
        if not file_protos:
            print(f"  [SKIP] {rel} (no protocol block)")
            invalid += 1
            continue

        dup_id = next((i for i in file_ids if i in existing_ids), None)
        dup_proto = next((p for p in file_protos if p in existing_protos), None)
        if dup_id is not None or dup_proto is not None:
            print(f"  [DUP ] {rel} (already exists: id={dup_id}, protocol={dup_proto})")
            skipped += 1
            continue

        target_main = dst_main / rel
        target_main.parent.mkdir(parents=True, exist_ok=True)
        if target_main.exists():
            print(f"  [DUP ] {rel} (target file already exists)")
            skipped += 1
            continue

        shutil.copy2(src_file, target_main)
        if dst_bedcode.parent.exists():
            target_bc = dst_bedcode / rel
            target_bc.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_file, target_bc)

        existing_ids.update(file_ids)
        existing_protos.update(file_protos)
        print(f"  [ADD ] {rel} (ids={file_ids}, protos={file_protos})")
        added += 1

    print(f"\n[DONE] .bedins import complete: {added} added, {skipped} duplicate(s) skipped, {invalid} invalid.")


def download_bedins_library(url: str, root: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="nethat_bedins_") as tmp:
        tmp_path = Path(tmp)
        if url.endswith(".git") or "github.com" in url and not url.endswith((".zip", ".tar.gz", ".tgz")):
            repo_dir = tmp_path / "repo"
            run(["git", "clone", "--depth", "1", url, str(repo_dir)])
            src = (repo_dir / "bedins_lib") if (repo_dir / "bedins_lib").is_dir() else repo_dir
            merge_bedins_folder(src, root)
        else:
            archive = tmp_path / "lib_archive"
            print(f"[INFO] Downloading {url}...")
            urllib.request.urlretrieve(url, archive)
            extract_dir = tmp_path / "extracted"
            extract_dir.mkdir()
            if zipfile.is_zipfile(archive):
                with zipfile.ZipFile(archive) as zf:
                    zf.extractall(extract_dir)
            else:
                with tarfile.open(archive) as tf:
                    tf.extractall(extract_dir)
            merge_bedins_folder(extract_dir, root)


# ---------------- Driver Sync, Setup, Remote Sync & Uninstall ----------------

def sync_drivers(root: Path) -> None:
    web_drv = root / "web" / "src" / "drivers"
    drv_web = root / "drivers" / "web"
    if web_drv.is_dir() and drv_web.is_dir():
        for f in web_drv.glob("*.js"):
            shutil.copy2(f, drv_web / f.name)
        print("[OK] Synchronized web/src/drivers <-> drivers/web")


def cmd_setup(root: Path, add_path: bool = None) -> None:
    os_name = platform.system()
    print(f"=== NetHat v1.0 Setup (OS: {os_name} {platform.machine()}) ===")
    print(f"Workspace: {root}")

    if not (root / "Makefile").exists():
        print("[INFO] Not inside a full NetHat checkout; cloning component repositories...")
        for name, url in REPOS.items():
            dest = root / name
            if dest.exists():
                run(["git", "-C", str(dest), "pull", "--ff-only"], check=False)
            else:
                run(["git", "clone", url, str(dest)])
    sync_drivers(root)

    if is_windows():
        make_bin = shutil.which("mingw32-make") or shutil.which("make")
        if make_bin:
            run([make_bin], cwd=root)
        else:
            print("[WARN] 'make'/'mingw32-make' not found on Windows. Install MSYS2 (gcc + libpcap/Npcap) to build native C binaries, or use the Python SDK / Web UI.")
    else:
        if shutil.which("make") and shutil.which("gcc"):
            run(["make"], cwd=root)
            run(["make", "test"], cwd=root)
        else:
            print("[ERR] gcc/make not found. Install build-essential / base-devel and libpcap-dev.")
            return

    do_path = add_path if add_path is not None else yes_no("Add NetHat binaries/CLI to your $PATH?", default=True)
    if do_path:
        add_to_path(root / "bin")
        add_to_path(root / "scripts")


def cmd_sync(root: Path) -> None:
    print("=== Synchronizing NetHat & Component Remotes ===")
    for remote, branch in [("bedrock-origin", "bedrock-standalone"), ("bedcode-origin", "bedcode-standalone"), ("netweb-origin", "netweb-standalone")]:
        res = subprocess.run(["git", "remote", "get-url", remote], cwd=root, capture_output=True, text=True)
        if res.returncode == 0:
            print(f"[SYNC] Fetching {remote} ({res.stdout.strip()})...")
            run(["git", "fetch", remote], cwd=root, check=False)
    sync_drivers(root)
    if not is_windows() and shutil.which("make"):
        run(["make"], cwd=root)
    print("[OK] Synchronization complete.")


def cmd_uninstall(root: Path) -> None:
    print("=== NetHat Uninstaller ===")
    remove_from_path()
    for d in ["build", "bin"]:
        p = root / d
        if p.exists():
            shutil.rmtree(p, ignore_errors=True)
            print(f"[OK] Removed {p}")
    for pcap in Path("/tmp").glob("nethat_session_*.pcap"):
        pcap.unlink(missing_ok=True)
    if yes_no("Remove Alpine Linux rootfs cache (~/.local/share/nethat)?", default=False):
        cache = Path.home() / ".local" / "share" / "nethat"
        if cache.exists():
            shutil.rmtree(cache, ignore_errors=True)
            print(f"[OK] Removed {cache}")
    print("[OK] NetHat uninstalled cleanly.")


def cmd_status(root: Path) -> None:
    ids, protos = scan_bedins_index(root / "bedins_lib")
    print(f"OS        : {platform.system()} {platform.release()} ({platform.machine()})")
    print(f"Workspace : {root}")
    print(f"Tools     : git={bool(shutil.which('git'))} gcc={bool(shutil.which('gcc'))} make={bool(shutil.which('make'))} bwrap={bool(shutil.which('bwrap'))}")
    print(f"BedinsLib : {len(ids)} unique IDs, {len(protos)} protocols")
    print(f"Binary    : {(root / 'bin' / ('nethat.exe' if is_windows() else 'nethat')).exists()}")


def interactive_menu(root: Path) -> None:
    while True:
        print("\n=== NetHat v1.0 Manager ===")
        print("  1) Setup / Build & Configure $PATH")
        print("  2) Synchronize with Remote Repos (Bedrock, Bedcode, NetWeb)")
        print("  3) Add .bedins Library from Local Folder (unique merge)")
        print("  4) Download .bedins Library from URL (unique merge)")
        print("  5) Add NetHat to $PATH")
        print("  6) Show Status")
        print("  7) Uninstall NetHat")
        print("  0) Exit")
        try:
            choice = input("Select [0-7]: ").strip()
        except EOFError:
            break
        if choice == "1":
            cmd_setup(root)
        elif choice == "2":
            cmd_sync(root)
        elif choice == "3":
            p = input("Enter path to .bedins folder: ").strip()
            if p:
                merge_bedins_folder(Path(p).expanduser(), root)
        elif choice == "4":
            u = input("Enter Git repo or archive URL: ").strip()
            if u:
                download_bedins_library(u, root)
        elif choice == "5":
            add_to_path(root / "bin")
            add_to_path(root / "scripts")
        elif choice == "6":
            cmd_status(root)
        elif choice == "7":
            cmd_uninstall(root)
        elif choice == "0":
            break


def main():
    parser = argparse.ArgumentParser(description="NetHat v1.0 Installer & Manager")
    sub = parser.add_subparsers(dest="cmd")
    s = sub.add_parser("setup", help="Build and configure NetHat")
    s.add_argument("--path", action="store_true", help="Add to $PATH without prompting")
    sub.add_parser("sync", help="Synchronize with remote repositories")
    sub.add_parser("status", help="Show environment and library status")
    sub.add_parser("path-add", help="Add NetHat to $PATH")
    sub.add_parser("path-remove", help="Remove NetHat from $PATH")
    sub.add_parser("uninstall", help="Uninstall NetHat")
    ba = sub.add_parser("bedins-add", help="Recursively merge unique .bedins files from folder")
    ba.add_argument("folder", help="Source folder containing .bedins files")
    bd = sub.add_parser("bedins-download", help="Download and merge unique .bedins library")
    bd.add_argument("url", help="Git repo or .zip/.tar.gz URL")

    args = parser.parse_args()
    root = detect_root()

    if args.cmd == "setup":
        cmd_setup(root, add_path=True if args.path else None)
    elif args.cmd == "sync":
        cmd_sync(root)
    elif args.cmd == "status":
        cmd_status(root)
    elif args.cmd == "path-add":
        add_to_path(root / "bin")
        add_to_path(root / "scripts")
    elif args.cmd == "path-remove":
        remove_from_path()
    elif args.cmd == "uninstall":
        cmd_uninstall(root)
    elif args.cmd == "bedins-add":
        merge_bedins_folder(Path(args.folder).expanduser(), root)
    elif args.cmd == "bedins-download":
        download_bedins_library(args.url, root)
    else:
        interactive_menu(root)


if __name__ == "__main__":
    main()
