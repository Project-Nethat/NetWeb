#!/usr/bin/env python3
"""
NetHat v1.0 Cross-Platform TUI Installer & Repository Manager.

Single-file, zero-dependency Python 3 stdlib installer & manager.
Auto-detects Linux and Windows, clones/builds Bedrock + Bedcode + NetWeb,
synchronizes drivers, manages $PATH, merges unique .bedins libraries,
and cleanly uninstalls on request.
"""

import argparse
import os
import platform
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

REPOS = {
    "bedrock": "https://github.com/Project-Nethat/Bedrock.git",
    "bedcode": "https://github.com/Project-Nethat/Bedcode.git",
    "netweb":  "https://github.com/Project-Nethat/NetWeb.git",
}

PATH_MARKER_BEGIN = "# >>> NetHat PATH >>>"
PATH_MARKER_END   = "# <<< NetHat PATH <<<"

# ---------------- Live TUI Helpers ----------------

USE_COLOR = sys.stdout.isatty() and os.environ.get("NO_COLOR") is None


def c(code: str, text: str) -> str:
    return f"\033[{code}m{text}\033[0m" if USE_COLOR else text


def banner(title: str, subtitle: str = "") -> None:
    w = 66
    print(c("36;1", "╔" + "═" * w + "╗"))
    print(c("36;1", "║") + c("1;37", f"  {title:<{w - 2}}") + c("36;1", "║"))
    if subtitle:
        print(c("36;1", "║") + c("90", f"  {subtitle:<{w - 2}}") + c("36;1", "║"))
    print(c("36;1", "╚" + "═" * w + "╝"))


def step_header(idx: int, total: int, label: str) -> None:
    bar_w = 20
    filled = int((idx / max(total, 1)) * bar_w)
    bar = "█" * filled + "░" * (bar_w - filled)
    pct = int((idx / max(total, 1)) * 100)
    print(f"\n{c('34;1', f'[{idx}/{total}]')} {c('1', label)}  {c('36', f'[{bar}] {pct}%')}")


def status_ok(msg: str) -> None:
    print(f"  {c('32;1', '[OK  ]')} {msg}")


def status_info(msg: str) -> None:
    print(f"  {c('36;1', '[INFO]')} {msg}")


def status_warn(msg: str) -> None:
    print(f"  {c('33;1', '[WARN]')} {msg}")


def status_err(msg: str) -> None:
    print(f"  {c('31;1', '[ERR ]')} {msg}")


def is_windows() -> bool:
    return platform.system().lower().startswith("win")


def default_install_dir() -> Path:
    here = Path(__file__).resolve()
    if (here.parent.parent / "Makefile").exists() or (here.parent.parent / "bedins_lib").exists():
        return here.parent.parent
    return Path.home() / "NetHat"


def run_live(cmd, cwd=None, check=True):
    cmd_str = " ".join(str(x) for x in cmd)
    print(f"  {c('90', '$ ' + cmd_str)}")
    proc = subprocess.Popen(
        [str(x) for x in cmd],
        cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    tail = []
    if proc.stdout:
        for line in proc.stdout:
            s = line.rstrip("\r\n")
            if s:
                tail.append(s)
                if len(tail) > 12:
                    tail.pop(0)
                if sys.stdout.isatty():
                    short = (s[:74] + "…") if len(s) > 75 else s
                    print(f"\r    {c('90', short):<82}", end="", flush=True)
                else:
                    print(f"    {s}")
    rc = proc.wait()
    if sys.stdout.isatty():
        print("\r" + " " * 84 + "\r", end="", flush=True)
    if check and rc != 0:
        for t in tail:
            print(f"    {c('31', t)}")
        raise subprocess.CalledProcessError(rc, cmd)
    return rc


def yes_no(prompt: str, default: bool = False) -> bool:
    suffix = " [Y/n]: " if default else " [y/N]: "
    try:
        ans = input(c("1", prompt) + suffix).strip().lower()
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
                status_ok(f"Added {bin_str} to Windows User PATH.")
            else:
                status_ok(f"{bin_str} already in Windows User PATH.")
        return

    block = f"\n{PATH_MARKER_BEGIN}\nexport PATH=\"{bin_str}:$PATH\"\n{PATH_MARKER_END}\n"
    for prof in [Path.home() / ".bashrc", Path.home() / ".zshrc", Path.home() / ".profile"]:
        if not prof.exists() and prof.name != ".bashrc":
            continue
        text = prof.read_text(encoding="utf-8") if prof.exists() else ""
        if PATH_MARKER_BEGIN in text:
            text = re.sub(rf"\n?{re.escape(PATH_MARKER_BEGIN)}.*?{re.escape(PATH_MARKER_END)}\n?", block, text, flags=re.S)
        else:
            text += block
        prof.write_text(text, encoding="utf-8")
        status_ok(f"Updated {prof}")

    usr_bin = Path("/usr/local/bin")
    if os.access(usr_bin, os.W_OK):
        for name, target in [("nethat", bin_dir / "nethat"), ("nethat-ctl", Path(__file__).resolve())]:
            if target.exists():
                link = usr_bin / name
                if link.exists() or link.is_symlink():
                    link.unlink()
                link.symlink_to(target)
                status_ok(f"Linked {link} -> {target}")


def remove_from_path(root: Path) -> None:
    if is_windows():
        import winreg
        targets = {str((root / "bin").resolve()).lower(), str((root / "scripts").resolve()).lower()}
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Environment", 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:
            try:
                cur, _ = winreg.QueryValueEx(key, "Path")
            except FileNotFoundError:
                return
            parts = [p for p in cur.split(";") if p and p.lower() not in targets]
            winreg.SetValueEx(key, "Path", 0, winreg.REG_EXPAND_SZ, ";".join(parts))
            status_ok("Removed NetHat entries from Windows User PATH.")
        return

    for prof in [Path.home() / ".bashrc", Path.home() / ".zshrc", Path.home() / ".profile"]:
        if not prof.exists():
            continue
        text = prof.read_text(encoding="utf-8")
        if PATH_MARKER_BEGIN in text:
            cleaned = re.sub(rf"\n?{re.escape(PATH_MARKER_BEGIN)}.*?{re.escape(PATH_MARKER_END)}\n?", "\n", text, flags=re.S)
            prof.write_text(cleaned, encoding="utf-8")
            status_ok(f"Cleaned NetHat PATH block from {prof}")

    for name in ("nethat", "nethat-ctl"):
        link = Path("/usr/local/bin") / name
        if link.is_symlink() and os.access(link.parent, os.W_OK):
            link.unlink()
            status_ok(f"Removed symlink {link}")


# ---------------- .bedins Unique-Entry Library Manager ----------------

PROTO_RE = re.compile(r"^\s*protocol\s+([A-Za-z0-9_]+)\s*\{", re.M)
ID_RE    = re.compile(r"^\s*id\s+(\d+)\b", re.M)


def scan_bedins_index(lib_dir: Path):
    ids, protos = set(), set()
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
        status_err(f"Folder not found: {src_dir}")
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
            status_warn(f"SKIP {rel} (no protocol block)")
            invalid += 1
            continue

        dup_id = next((i for i in file_ids if i in existing_ids), None)
        dup_proto = next((p for p in file_protos if p in existing_protos), None)
        if dup_id is not None or dup_proto is not None:
            status_info(f"DUP  {rel} (existing id={dup_id}, protocol={dup_proto})")
            skipped += 1
            continue

        target_main = dst_main / rel
        target_main.parent.mkdir(parents=True, exist_ok=True)
        if target_main.exists():
            skipped += 1
            continue

        shutil.copy2(src_file, target_main)
        if dst_bedcode.parent.exists():
            target_bc = dst_bedcode / rel
            target_bc.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_file, target_bc)

        existing_ids.update(file_ids)
        existing_protos.update(file_protos)
        status_ok(f"ADD  {rel} (ids={file_ids}, protos={file_protos})")
        added += 1

    print(f"\n  Summary: {added} added, {skipped} duplicate(s) skipped, {invalid} invalid.")


def download_bedins_library(url: str, root: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="nethat_bedins_") as tmp:
        tmp_path = Path(tmp)
        if url.endswith(".git") or ("github.com" in url and not url.endswith((".zip", ".tar.gz", ".tgz"))):
            repo_dir = tmp_path / "repo"
            run_live(["git", "clone", "--depth", "1", url, str(repo_dir)])
            src = (repo_dir / "bedins_lib") if (repo_dir / "bedins_lib").is_dir() else repo_dir
            merge_bedins_folder(src, root)
        else:
            archive = tmp_path / "lib_archive"
            status_info(f"Downloading {url}...")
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


# ---------------- Standalone Builder (Bedrock + Bedcode + NetWeb) ----------------

def sync_drivers(root: Path) -> None:
    netweb_dir = (root / "netweb") if (root / "netweb").is_dir() else root
    web_drv = netweb_dir / "web" / "src" / "drivers"
    drv_web = netweb_dir / "drivers" / "web"
    if web_drv.is_dir() and drv_web.is_dir():
        for f in web_drv.glob("*.js"):
            shutil.copy2(f, drv_web / f.name)
        status_ok("Synchronized web/src/drivers <-> drivers/web")


def py_cfg(flag: str):
    exe = shutil.which("python3-config") or shutil.which("python-config")
    if not exe:
        return []
    out = subprocess.check_output([exe, flag] + (["--embed"] if flag == "--ldflags" else []), text=True).strip()
    return shlex.split(out)


def build_standalone(root: Path) -> None:
    if (root / "Makefile").exists() and (root / "server").is_dir():
        run_live(["make"], cwd=root)
        run_live(["make", "test"], cwd=root)
        return

    bedrock_dir = root / "bedrock"
    bedcode_dir = root / "bedcode"
    netweb_dir  = root / "netweb"
    build_dir   = root / "build"
    bin_dir     = root / "bin"
    build_dir.mkdir(parents=True, exist_ok=True)
    bin_dir.mkdir(parents=True, exist_ok=True)

    make_bin = shutil.which("mingw32-make") or shutil.which("make")
    gcc_bin  = shutil.which("gcc") or shutil.which("clang")
    ar_bin   = shutil.which("ar") or "ar"
    if not make_bin or not gcc_bin:
        raise RuntimeError("gcc and make are required to compile NetHat.")

    run_live([make_bin, "-C", str(bedrock_dir)])
    run_live([make_bin, "-C", str(bedcode_dir)])

    inc_flags = [
        f"-I{bedrock_dir / 'include'}",
        f"-I{bedcode_dir / 'include'}",
        f"-I{netweb_dir / 'bedpy' / 'include'}",
        f"-I{netweb_dir / 'server' / 'include'}",
    ]
    py_inc = py_cfg("--includes")
    py_ld  = py_cfg("--ldflags")

    bedpy_obj = build_dir / "bedpy.o"
    bedpy_lib = build_dir / "libbedpy.a"
    run_live([gcc_bin, "-std=c11", "-Wall", "-Wextra", "-O2", *inc_flags, *py_inc, "-pthread",
              "-c", str(netweb_dir / "bedpy" / "src" / "bedpy.c"), "-o", str(bedpy_obj)])
    run_live([ar_bin, "rcs", str(bedpy_lib), str(bedpy_obj)])

    srv_objs = []
    for src in sorted((netweb_dir / "server" / "src").glob("*.c")):
        if src.name == "main.c":
            continue
        obj = build_dir / f"srv_{src.stem}.o"
        run_live([gcc_bin, "-std=c11", "-Wall", "-Wextra", "-Wpedantic", "-O2",
                  *inc_flags, "-pthread", "-c", str(src), "-o", str(obj)])
        srv_objs.append(str(obj))

    srv_lib = build_dir / "libnethat_server.a"
    run_live([ar_bin, "rcs", str(srv_lib), *srv_objs])

    nethat_exe = bin_dir / ("nethat.exe" if is_windows() else "nethat")
    pcap_lib = "-lwpcap" if is_windows() else "-lpcap"
    run_live([
        gcc_bin, "-std=c11", "-Wall", "-Wextra", "-Wpedantic", "-O2", *inc_flags, "-pthread",
        str(netweb_dir / "server" / "src" / "main.c"),
        str(srv_lib),
        str(bedrock_dir / "build" / "libbedrock.a"),
        str(bedcode_dir / "build" / "libbedcode.a"),
        str(bedpy_lib),
        "-o", str(nethat_exe), pcap_lib, *py_ld, "-lm", "-pthread",
    ])

    for name, src in [("web", netweb_dir / "web"), ("bedins_lib", bedcode_dir / "bedins_lib"), ("scripts", netweb_dir / "scripts")]:
        dst = root / name
        if src.exists() and not dst.exists():
            try:
                dst.symlink_to(src)
            except OSError:
                shutil.copytree(src, dst)

    status_ok(f"Built {nethat_exe}")


def cmd_setup(root: Path, add_path: bool = None) -> None:
    banner("NetHat v1.0 Installer", f"OS: {platform.system()} {platform.machine()}  |  Target: {root}")
    total_steps = 5

    step_header(1, total_steps, "Checking Environment & Dependencies")
    for tool in ["git", "gcc", "make"]:
        if shutil.which(tool):
            status_ok(f"Found {tool}: {shutil.which(tool)}")
        else:
            status_warn(f"Missing {tool} (required for native build)")

    step_header(2, total_steps, "Fetching Component Repositories (Bedrock, Bedcode, NetWeb)")
    root.mkdir(parents=True, exist_ok=True)
    if (root / "Makefile").exists() and (root / "server").is_dir():
        status_info("Full NetHat monorepo detected.")
    else:
        for name, url in REPOS.items():
            dest = root / name
            if (dest / ".git").is_dir():
                status_info(f"Updating {name}...")
                run_live(["git", "-C", str(dest), "pull", "--ff-only"], check=False)
            else:
                status_info(f"Cloning {name} from {url}...")
                run_live(["git", "clone", url, str(dest)])

    step_header(3, total_steps, "Synchronizing Drivers")
    sync_drivers(root)

    step_header(4, total_steps, "Compiling Native Binaries & Libraries")
    try:
        build_standalone(root)
    except Exception as exc:
        status_err(f"Build failed: {exc}")
        return

    step_header(5, total_steps, "Configuring $PATH")
    do_path = add_path if add_path is not None else yes_no("Add NetHat binaries & CLI to your $PATH?", default=True)
    if do_path:
        add_to_path(root / "bin")
        add_to_path((root / "netweb" / "scripts") if (root / "netweb" / "scripts").is_dir() else (root / "scripts"))

    print()
    status_ok(f"NetHat v1.0 installed at {root}")
    status_info(f"Run: sudo {root / 'bin' / 'nethat'} -H 127.0.0.1 -p 8080")


def cmd_sync(root: Path) -> None:
    banner("NetHat v1.0 Remote Sync", f"Workspace: {root}")
    if (root / "Makefile").exists() and (root / "server").is_dir():
        for remote in ("bedrock-origin", "bedcode-origin", "netweb-origin"):
            res = subprocess.run(["git", "remote", "get-url", remote], cwd=root, capture_output=True, text=True)
            if res.returncode == 0:
                status_info(f"Fetching {remote}...")
                run_live(["git", "fetch", remote], cwd=root, check=False)
    else:
        for name in REPOS:
            dest = root / name
            if (dest / ".git").is_dir():
                status_info(f"Pulling {name}...")
                run_live(["git", "-C", str(dest), "pull", "--ff-only"], check=False)
    sync_drivers(root)
    build_standalone(root)
    status_ok("Synchronization complete.")


def cmd_uninstall(root: Path) -> None:
    banner("NetHat v1.0 Uninstaller", f"Target: {root}")
    remove_from_path(root)
    for d in ["build", "bin"]:
        p = root / d
        if p.exists():
            shutil.rmtree(p, ignore_errors=True)
            status_ok(f"Removed {p}")
    for pcap in Path("/tmp").glob("nethat_session_*.pcap"):
        try:
            pcap.unlink(missing_ok=True)
        except PermissionError:
            status_warn(f"Root-owned temp file skipped (run: sudo rm -f {pcap})")
    if yes_no("Remove Alpine Linux rootfs cache (~/.local/share/nethat)?", default=False):
        cache = Path.home() / ".local" / "share" / "nethat"
        if cache.exists():
            shutil.rmtree(cache, ignore_errors=True)
            status_ok(f"Removed {cache}")
    if root.exists() and yes_no(f"Delete entire install directory {root}?", default=False):
        shutil.rmtree(root, ignore_errors=True)
        status_ok(f"Deleted {root}")
    status_ok("Uninstall complete.")


def cmd_status(root: Path) -> None:
    banner("NetHat v1.0 Environment Status", f"Workspace: {root}")
    ids, protos = scan_bedins_index(root / "bedins_lib")
    print(f"  OS        : {platform.system()} {platform.release()} ({platform.machine()})")
    print(f"  Tools     : git={bool(shutil.which('git'))} gcc={bool(shutil.which('gcc'))} make={bool(shutil.which('make'))} bwrap={bool(shutil.which('bwrap'))}")
    print(f"  BedinsLib : {len(ids)} unique IDs, {len(protos)} protocols")
    print(f"  Binary    : {(root / 'bin' / ('nethat.exe' if is_windows() else 'nethat')).exists()}")


def interactive_menu(root: Path) -> None:
    while True:
        print()
        banner("NetHat v1.0 TUI Manager", f"OS: {platform.system()}  |  Dir: {root}")
        print("  1) Setup / Clone, Build & Configure $PATH")
        print("  2) Synchronize with Remote Repos (Bedrock, Bedcode, NetWeb)")
        print("  3) Add .bedins Library from Local Folder (unique merge)")
        print("  4) Download .bedins Library from URL (unique merge)")
        print("  5) Add NetHat to $PATH")
        print("  6) Environment Status / Doctor")
        print("  7) Uninstall NetHat")
        print("  0) Exit")
        try:
            choice = input(c("1;36", "\nSelect [0-7]: ")).strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if choice == "1":
            d = input(f"Install directory [{root}]: ").strip()
            target = Path(d).expanduser() if d else root
            cmd_setup(target)
            root = target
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
        elif choice == "6":
            cmd_status(root)
        elif choice == "7":
            cmd_uninstall(root)
        elif choice == "0":
            break


def main():
    parser = argparse.ArgumentParser(description="NetHat v1.0 TUI Installer & Manager")
    parser.add_argument("--dir", help="Target NetHat install/workspace directory")
    sub = parser.add_subparsers(dest="cmd")
    s = sub.add_parser("setup", help="Clone/build and configure NetHat")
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
    root = Path(args.dir).expanduser().resolve() if args.dir else default_install_dir()

    if args.cmd == "setup":
        cmd_setup(root, add_path=True if args.path else None)
    elif args.cmd == "sync":
        cmd_sync(root)
    elif args.cmd == "status":
        cmd_status(root)
    elif args.cmd == "path-add":
        add_to_path(root / "bin")
    elif args.cmd == "path-remove":
        remove_from_path(root)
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
