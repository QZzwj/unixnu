#!/usr/bin/env python3
# SPDX-License-Identifier: BSD-2-Clause-Patent
"""Stage user-provided Android Apple Music AArch64 FairPlay ELF libraries locally.

Proprietary binaries are NEVER committed to any repository. This script enforces
that the output directory is gitignored (default: UniXNU/.cache/corefp), verifies
ELF64 AArch64 headers, writes a local SHA-256 manifest, and optionally runs a
live offline smoke check against the pure-arm64 unixnu-corefp-helper daemon.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import time
import zipfile

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "UniXNU/.cache/corefp"
HELPER_BUILD = ROOT / "UniXNU/scripts/corefp-helper/build.py"

COREFP_LIBS = (
    "libCoreFP.so",
    "libCoreADI.so",
    "libFPDIFor3P.so",
    "libCoreLSKD.so",
    "libstoreapi.so",
)


def assert_gitignored(dest: Path) -> None:
    """Refuse to stage proprietary blobs into any git-tracked location."""
    dest = dest.resolve()
    for repo in (ROOT / "UniXNU", ROOT / "UniXNU-sheng", ROOT):
        try:
            rel = dest.relative_to(repo.resolve())
        except ValueError:
            continue
        res = subprocess.run(
            ["git", "-C", str(repo), "check-ignore", "-q", str(rel)],
            check=False,
        )
        if res.returncode != 0:
            raise SystemExit(
                f"refusing to write proprietary libraries to non-ignored path {dest} (inside {repo})"
            )
        return


def verify_elf64_aarch64(path: Path) -> dict[str, object]:
    data = path.read_bytes()
    if len(data) < 64 or data[:4] != b"\x7fELF":
        raise SystemExit(f"{path.name}: not an ELF file")
    ei_class, ei_data = data[4], data[5]
    e_type, e_machine = struct.unpack_from("<HH", data, 16)
    if (ei_class, ei_data, e_type, e_machine) != (2, 1, 3, 183):
        raise SystemExit(
            f"{path.name}: expected ELF64 LSB ET_DYN EM_AARCH64, got "
            f"(class={ei_class}, data={ei_data}, type={e_type}, machine={e_machine})"
        )
    return {
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


def stage_from_adb(out_dir: Path, package: str, serial: str | None) -> list[Path]:
    adb = ["adb"]
    if serial:
        adb.extend(["-s", serial])
    pm = subprocess.check_output(adb + ["shell", "pm", "path", package], text=True).strip()
    apk_lines = [line.removeprefix("package:").strip() for line in pm.splitlines() if line.startswith("package:")]
    if not apk_lines:
        raise SystemExit(f"package {package} not found on connected Android device")
    app_dir = str(Path(apk_lines[0]).parent)
    lib_dir = f"{app_dir}/lib/arm64"
    staged: list[Path] = []
    for name in COREFP_LIBS:
        remote = f"{lib_dir}/{name}"
        dst = out_dir / name
        res = subprocess.run(adb + ["pull", remote, str(dst)], capture_output=True, text=True)
        if res.returncode == 0 and dst.is_file():
            staged.append(dst)
        elif name == "libCoreFP.so":
            raise SystemExit(f"failed to pull required {remote}: {res.stderr.strip()}")
    return staged


def stage_from_apk(out_dir: Path, apk_path: Path) -> list[Path]:
    if not apk_path.is_file():
        raise SystemExit(f"APK not found: {apk_path}")
    staged: list[Path] = []
    with zipfile.ZipFile(apk_path, "r") as zf:
        names = set(zf.namelist())
        for lib in COREFP_LIBS:
            entry = f"lib/arm64-v8a/{lib}"
            if entry in names:
                dst = out_dir / lib
                dst.write_bytes(zf.read(entry))
                staged.append(dst)
            elif lib == "libCoreFP.so":
                raise SystemExit(f"required {entry} not found inside {apk_path}")
    return staged


def ipc_call(sock_path: Path, opcode: int, session_id: int = 0, payload: bytes = b"") -> tuple[int, int, bytes]:
    hdr = struct.pack("<IHHIIII", 0x43465031, 1, opcode, 0, session_id, len(payload), 0)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.connect(str(sock_path))
        s.sendall(hdr + payload)
        rh = b""
        while len(rh) < 24:
            chunk = s.recv(24 - len(rh))
            if not chunk:
                raise RuntimeError("truncated IPC response header")
            rh += chunk
        magic, ver, _op, status, rsid, rlen, _ = struct.unpack("<IHHIIII", rh)
        if magic != 0x43465031 or ver != 1:
            raise RuntimeError(f"bad IPC response header: magic={magic:#x} ver={ver}")
        body = b""
        while len(body) < rlen:
            chunk = s.recv(rlen - len(body))
            if not chunk:
                raise RuntimeError("truncated IPC response payload")
            body += chunk
        return status, rsid, body


def verify_with_helper(out_dir: Path) -> dict[str, object]:
    lib_path = (out_dir / "libCoreFP.so").resolve()
    if not lib_path.is_file():
        raise SystemExit(f"missing {lib_path}")
    with tempfile.TemporaryDirectory(prefix="corefp-verify-") as td_s:
        td = Path(td_s)
        subprocess.run([sys.executable, str(HELPER_BUILD), str(td / "staged"), "host"], check=True)
        helper = td / "staged/bin/unixnu-corefp-helper"
        sock_path = td / "corefp.sock"
        adi_root = td / "adi"
        adi_root.mkdir()
        proc = subprocess.Popen(
            [str(helper), "--socket", str(sock_path), "--lib", str(lib_path), "--adi-root", str(adi_root)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            for _ in range(80):
                if sock_path.exists() or proc.poll() is not None:
                    break
                time.sleep(0.05)
            if proc.poll() is not None:
                out, err = proc.communicate()
                raise SystemExit(f"helper exited early ({proc.returncode}): {err or out}")

            st, _, body = ipc_call(sock_path, 2)  # COREFP_OP_STATUS
            if st != 0:
                raise SystemExit(f"STATUS failed: {st}")
            status_json = json.loads(body.decode("utf-8"))
            if not status_json.get("lib_loaded"):
                raise SystemExit(f"libCoreFP.so failed to load: {status_json}")

            result: dict[str, object] = {"status": status_json}
            mods = status_json.get("apple_modules", {})
            if mods.get("sap"):
                st_i, sid, _ = ipc_call(sock_path, 9)  # COREFP_OP_SAP_INIT
                if st_i != 0 or sid == 0:
                    raise SystemExit(f"SAP_INIT failed: status={st_i}")
                st_t, _, _ = ipc_call(sock_path, 12, session_id=sid)  # COREFP_OP_SAP_TEARDOWN
                if st_t != 0:
                    raise SystemExit(f"SAP_TEARDOWN failed: status={st_t}")
                result["sap_init_teardown"] = "ok"
            if mods.get("adi"):
                st_a, _, body_a = ipc_call(sock_path, 14, payload=struct.pack("<Q", 0))  # COREFP_OP_ADI_STATUS
                if st_a != 0 or len(body_a) != 4:
                    raise SystemExit(f"ADI_STATUS failed: status={st_a}")
                result["adi_status_code"] = struct.unpack("<i", body_a)[0]
            return result
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    src = parser.add_mutually_exclusive_group()
    src.add_argument("--from-adb", action="store_true", help="Pull libraries from connected Android device")
    src.add_argument("--from-apk", type=Path, help="Extract libraries from a local Apple Music ARM64 APK")
    parser.add_argument("--package", default="com.apple.android.music", help="Android package name (with --from-adb)")
    parser.add_argument("--adb-serial", default=None, help="Optional ADB serial if multiple devices are attached")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="Gitignored staging directory")
    parser.add_argument("--verify", action="store_true", help="Run live offline smoke test with unixnu-corefp-helper")
    args = parser.parse_args()

    out_dir = args.out.resolve()
    assert_gitignored(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.from_adb:
        staged = stage_from_adb(out_dir, args.package, args.adb_serial)
    elif args.from_apk:
        staged = stage_from_apk(out_dir, args.from_apk)
    else:
        staged = [out_dir / name for name in COREFP_LIBS if (out_dir / name).is_file()]
        if not staged:
            raise SystemExit("no libraries staged yet; pass --from-adb or --from-apk <path>")

    manifest = {name: verify_elf64_aarch64(path) for path in staged for name in (path.name,)}
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Staged {len(manifest)} verified ELF64 AArch64 libraries in {out_dir}:")
    for name, info in manifest.items():
        print(f"  {name:18s} {info['size']:>10d} B  sha256={info['sha256'][:16]}...")

    if args.verify:
        res = verify_with_helper(out_dir)
        print("Live unixnu-corefp-helper offline smoke test PASS:")
        print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
