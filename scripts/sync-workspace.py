#!/usr/bin/env python3
"""Verify or recreate the multi-repository workspace pinned in manifest/repos-sync.json.

Uses Python 3 standard library only.

Examples:
  python3 scripts/sync-workspace.py --verify
  python3 scripts/sync-workspace.py --verify --check-remote
  python3 scripts/sync-workspace.py --restore
"""
from __future__ import annotations

import argparse
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "manifest" / "repos-sync.json"


def run(cmd: list[str], cwd: pathlib.Path | None = None, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, cwd=cwd, text=True, capture_output=True, check=check)


def load_manifest() -> dict:
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def verify(manifest: dict, check_remote: bool) -> int:
    entries = manifest["repositories"]
    failures = 0
    for entry in entries:
        rel = entry["path"]
        expected = entry["commit"]
        repo_dir = ROOT / rel
        if not repo_dir.exists():
            print(f"MISSING  {rel} (expected {expected[:10]})")
            failures += 1
            continue
        p = run(["git", "-C", str(repo_dir), "rev-parse", "HEAD"], check=False)
        actual = p.stdout.strip() if p.returncode == 0 else "ERROR"
        local_ok = actual == expected
        remote_status = ""
        if check_remote:
            if entry["sync_branch"]:
                url = entry["fork_url"]
                ref = f"refs/heads/{entry['sync_branch']}"
            else:
                url = entry["upstream_url"]
                ref = f"refs/heads/{entry['upstream_branch']}"
            rp = run(["git", "ls-remote", url, ref], check=False)
            remote_sha = rp.stdout.split()[0] if rp.returncode == 0 and rp.stdout.strip() else "MISSING"
            if remote_sha == expected:
                remote_status = f"  remote=OK ({entry['sync_branch'] or entry['upstream_branch']})"
            else:
                remote_status = f"  remote=MISMATCH ({remote_sha[:10]} != {expected[:10]})"
                failures += 1
        if not local_ok:
            print(f"MISMATCH {rel:38s} local={actual[:10]} expected={expected[:10]}{remote_status}")
            failures += 1
        else:
            print(f"OK       {rel:38s} {actual[:10]}{remote_status}")
    print(f"\nChecked {len(entries)} repositories ({failures} failures).")
    return 1 if failures else 0


def restore(manifest: dict, skip_edk2_submodules: bool) -> int:
    entries = manifest["repositories"]
    top_level = [e for e in entries if e["kind"] == "top_level"]
    submodules = [e for e in entries if e["kind"] == "submodule"]

    for entry in top_level:
        rel = entry["path"]
        repo_dir = ROOT / rel
        up_url = entry["upstream_url"]
        fork_url = entry["fork_url"]
        up_branch = entry["upstream_branch"]
        sync_branch = entry["sync_branch"]
        target_sha = entry["commit"]

        if not (repo_dir / ".git").exists():
            print(f"==> Cloning {rel} from {up_url} ({up_branch})")
            subprocess.run(["git", "clone", "--origin", "upstream", "--branch", up_branch, up_url, str(repo_dir)], check=True)
        if run(["git", "-C", str(repo_dir), "remote", "get-url", "origin"], check=False).returncode != 0:
            subprocess.run(["git", "-C", str(repo_dir), "remote", "add", "origin", fork_url], check=True)

        dirty = run(["git", "-C", str(repo_dir), "status", "--porcelain", "--ignore-submodules=dirty"], check=False).stdout.strip()
        if dirty:
            print(f"SKIP checkout for {rel}: working tree has local changes; fetching remotes only")
            subprocess.run(["git", "-C", str(repo_dir), "fetch", "--prune", "upstream"], check=True)
            subprocess.run(["git", "-C", str(repo_dir), "fetch", "--prune", "origin"], check=False)
            continue

        subprocess.run(["git", "-C", str(repo_dir), "fetch", "--prune", "upstream"], check=True)
        if sync_branch:
            print(f"==> Fetching {rel} sync branch {sync_branch} from {fork_url}")
            subprocess.run(["git", "-C", str(repo_dir), "fetch", fork_url, f"refs/heads/{sync_branch}"], check=True)
            subprocess.run(["git", "-C", str(repo_dir), "checkout", "-B", sync_branch, target_sha], check=True)
        else:
            subprocess.run(["git", "-C", str(repo_dir), "checkout", target_sha], check=True)

        if rel in ("UniXNU", "UniXNU-sheng") or (rel == "uefi-sheng" and not skip_edk2_submodules):
            print(f"==> Initializing submodules in {rel}")
            # Fetch base submodule trees without failing on commits that only exist on sync forks.
            subprocess.run(["git", "-C", str(repo_dir), "submodule", "update", "--init", "--recursive", "--jobs", "8"], check=False)

    for entry in submodules:
        rel = entry["path"]
        repo_dir = ROOT / rel
        fork_url = entry["fork_url"]
        sync_branch = entry["sync_branch"]
        target_sha = entry["commit"]
        if not repo_dir.exists():
            print(f"WARN: submodule directory {rel} not initialized; run git submodule init first", file=sys.stderr)
            continue
        dirty = run(["git", "-C", str(repo_dir), "status", "--porcelain"], check=False).stdout.strip()
        if dirty:
            print(f"SKIP checkout for {rel}: working tree has local changes")
            continue
        print(f"==> Syncing submodule {rel} -> {target_sha[:10]} ({sync_branch})")
        subprocess.run(["git", "-C", str(repo_dir), "fetch", fork_url, f"refs/heads/{sync_branch}"], check=True)
        subprocess.run(["git", "-C", str(repo_dir), "checkout", target_sha], check=True)

    return verify(manifest, check_remote=False)


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify or restore the unixnu-huanmeng multi-repo workspace.")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--verify", action="store_true", help="Verify local commits match manifest/repos-sync.json.")
    mode.add_argument("--restore", action="store_true", help="Clone/fetch and check out pinned commits on a clean tree.")
    parser.add_argument("--check-remote", action="store_true", help="With --verify, also verify remote refs via git ls-remote.")
    parser.add_argument("--skip-edk2-submodules", action="store_true", help="With --restore, skip recursive uefi-sheng submodules.")
    args = parser.parse_args()

    manifest = load_manifest()
    if args.verify:
        return verify(manifest, check_remote=args.check_remote)
    return restore(manifest, skip_edk2_submodules=args.skip_edk2_submodules)


if __name__ == "__main__":
    raise SystemExit(main())
