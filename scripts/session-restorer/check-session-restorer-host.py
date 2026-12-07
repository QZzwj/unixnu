#!/usr/bin/env python3
# SPDX-License-Identifier: BSD-2-Clause-Patent
"""Host test & build verifier for Phase 1 sheng-session-restorer."""
from __future__ import annotations

import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent


def run(cmd: list[str], *, check: bool = True, capture: bool = False) -> subprocess.CompletedProcess[str]:
    print("+", " ".join(cmd))
    return subprocess.run(cmd, check=check, text=True, capture_output=capture)


def main() -> None:
    sdk = subprocess.check_output(["xcrun", "--sdk", "macosx", "--show-sdk-path"], text=True).strip()

    with tempfile.TemporaryDirectory(prefix="sheng-session-restorer-host-") as td:
        work = Path(td)

        # 1. Compile & run C11 core unit tests under ASan + UBSan
        core_bin = work / "session_restore_core_host"
        run([
            "xcrun", "--sdk", "macosx", "clang",
            "-std=c11",
            "-O1", "-g",
            "-Wall", "-Wextra", "-Werror",
            "-fsanitize=address,undefined",
            "-fno-sanitize-recover=all",
            str(HERE / "tests/session_restore_core_host.c"),
            "-o", str(core_bin),
        ])
        res = run([str(core_bin)], capture=True)
        print(res.stdout.strip())

        # 2. Validate LaunchAgent plist template and deploy script syntax
        plist_path = HERE / "org.unixnu.sheng-session-restorer.plist"
        run(["plutil", "-lint", str(plist_path)])
        with plist_path.open("rb") as fp:
            pl = plistlib.load(fp)
        assert pl["Label"] == "org.unixnu.sheng-session-restorer", pl
        assert pl["LimitLoadToSessionType"] == "Aqua", pl
        assert pl["RunAtLoad"] is True, pl
        run(["sh", "-n", str(HERE / "deploy-to-tablet.sh")])

        # 3. Compile tablet target binary (arm64e-apple-macos27.0, -Wl,-no_inits, 4 KiB pagesize codesign)
        tablet_bin = work / "sheng-session-restorer-arm64e"
        run([
            "xcrun", "--sdk", "macosx", "clang",
            "-target", "arm64e-apple-macos27.0",
            "-isysroot", sdk,
            "-O2",
            "-fobjc-arc",
            "-fstack-protector-strong",
            "-Wall", "-Wextra", "-Werror",
            "-Wl,-fatal_warnings",
            "-Wl,-no_inits",
            "-framework", "Foundation",
            "-framework", "AppKit",
            "-framework", "CoreGraphics",
            str(HERE / "sheng-session-restorer.m"),
            "-o", str(tablet_bin),
        ])

        archs = subprocess.check_output(["lipo", "-archs", str(tablet_bin)], text=True).strip()
        if archs != "arm64e":
            raise SystemExit(f"expected arm64e binary, got: {archs}")

        otool_out = subprocess.check_output(["otool", "-l", str(tablet_bin)], text=True)
        if "__mod_init_func" in otool_out:
            raise SystemExit("arm64e binary unexpectedly contains __mod_init_func")

        run([
            "codesign", "--force", "--sign", "-",
            "--pagesize", "4096",
            "--identifier", "org.unixnu.sheng-session-restorer",
            str(tablet_bin),
        ])
        run(["codesign", "--verify", "--strict", str(tablet_bin)])
        print("arm64e tablet build: PASS (0 __mod_init_func, 4 KiB codesign verified)")

        # 4. Compile host binary (arm64) and run non-destructive smoke tests in temp files
        host_bin = work / "sheng-session-restorer-host"
        run([
            "xcrun", "--sdk", "macosx", "clang",
            "-isysroot", sdk,
            "-O2",
            "-fobjc-arc",
            "-fstack-protector-strong",
            "-Wall", "-Wextra", "-Werror",
            "-Wl,-fatal_warnings",
            "-Wl,-no_inits",
            "-framework", "Foundation",
            "-framework", "AppKit",
            "-framework", "CoreGraphics",
            str(HERE / "sheng-session-restorer.m"),
            "-o", str(host_bin),
        ])
        run([
            "codesign", "--force", "--sign", "-",
            "--pagesize", "4096",
            "--identifier", "org.unixnu.sheng-session-restorer",
            str(host_bin),
        ])

        tmp_mru = work / "mru.plist"
        tmp_state = work / "state.plist"
        tmp_log = work / "dryrun.log"
        tmp_cfg = work / "config.plist"

        # --capture-now smoke test
        cap = run([
            str(host_bin),
            "--capture-now",
            "--config", str(tmp_cfg),
            "--mru", str(tmp_mru),
            "--state", str(tmp_state),
            "--log", str(tmp_log),
        ], capture=True)
        print(cap.stdout.strip())
        run(["plutil", "-lint", str(tmp_mru)])

        # --status smoke test
        st = run([
            str(host_bin),
            "--status",
            "--config", str(tmp_cfg),
            "--mru", str(tmp_mru),
            "--state", str(tmp_state),
            "--log", str(tmp_log),
        ], capture=True)
        print(st.stdout.strip())
        if "memory_pressure   : NORMAL" not in st.stdout:
            print("NOTE: host memory_pressure is not NORMAL (expected on memory-loaded host)")

        # Seed a synthetic MRU plist mixing HEAVY, MEDIUM, and LIGHT apps to verify dynamic lightweight-first routing
        synthetic_mru = {
            "Version": 2,
            "UpdatedAt": 1700000000,
            "Apps": [
                {"BundleID": "com.example.FakeHeavy", "Path": "/Applications/FakeHeavy.app", "LastActiveEpoch": 8, "AvgSettleMs": 26000, "LastRssMb": 480, "LastTreePids": 4, "StaticHint": 3},
                {"BundleID": "com.apple.Maps", "Path": "/System/Applications/Maps.app", "LastActiveEpoch": 7, "AvgSettleMs": 13000, "LastRssMb": 180, "LastTreePids": 1, "StaticHint": 2},
                {"BundleID": "com.apple.Calculator", "Path": "/System/Applications/Calculator.app", "LastActiveEpoch": 6, "AvgSettleMs": 5500, "LastRssMb": 45, "LastTreePids": 1, "StaticHint": 1},
                {"BundleID": "com.apple.Stickies", "Path": "/System/Applications/Stickies.app", "LastActiveEpoch": 5, "AvgSettleMs": 4200, "LastRssMb": 38, "LastTreePids": 1, "StaticHint": 1},
                {"BundleID": "com.apple.Dictionary", "Path": "/System/Applications/Dictionary.app", "LastActiveEpoch": 4, "AvgSettleMs": 7200, "LastRssMb": 75, "LastTreePids": 1, "StaticHint": 1},
                {"BundleID": "com.apple.Preview", "Path": "/System/Applications/Preview.app", "LastActiveEpoch": 3, "AvgSettleMs": 6000, "LastRssMb": 60, "LastTreePids": 1, "StaticHint": 1},
                {"BundleID": "com.apple.Clock", "Path": "/System/Applications/Clock.app", "LastActiveEpoch": 2, "AvgSettleMs": 5000, "LastRssMb": 40, "LastTreePids": 1, "StaticHint": 1},
            ],
        }
        syn_mru_path = work / "synthetic-mru.plist"
        with syn_mru_path.open("wb") as fp:
            plistlib.dump(synthetic_mru, fp)

        # Verify --status projected_next_login_route puts LIGHT apps ahead of MEDIUM and HEAVY
        syn_st = run([
            str(host_bin),
            "--status",
            "--config", str(tmp_cfg),
            "--mru", str(syn_mru_path),
            "--state", str(tmp_state),
            "--log", str(tmp_log),
        ], capture=True)
        proj_lines = []
        in_proj = False
        for line in syn_st.stdout.splitlines():
            if "projected_next_login_route" in line:
                in_proj = True
                continue
            if in_proj:
                if line.startswith("  next_restore_queue"):
                    break
                proj_lines.append(line.strip())
        print("--- projected lightweight-first route ---")
        print("\n".join(proj_lines))
        if len(proj_lines) != 6:
            raise SystemExit(f"expected 6 projected routed entries, got {len(proj_lines)}")
        if "[LIGHT ]" not in proj_lines[0] or "com.apple.Calculator" not in proj_lines[0]:
            raise SystemExit(f"expected LIGHT Calculator first, got: {proj_lines[0]}")
        if "[MEDIUM]" not in proj_lines[4] or "com.apple.Maps" not in proj_lines[4]:
            raise SystemExit(f"expected MEDIUM Maps at #5, got: {proj_lines[4]}")
        if "[HEAVY ]" not in proj_lines[5] or "com.example.FakeHeavy" not in proj_lines[5]:
            raise SystemExit(f"expected HEAVY FakeHeavy last at #6, got: {proj_lines[5]}")

        dr = run([
            str(host_bin),
            "--dry-run",
            "--config", str(tmp_cfg),
            "--mru", str(syn_mru_path),
            "--state", str(tmp_state),
            "--log", str(tmp_log),
        ], capture=True)
        print(dr.stdout.strip())
        if "GATE0_READY" not in dr.stdout and "GATE0_TIMEOUT" not in dr.stdout:
            raise SystemExit("dry-run did not produce Gate 0 result")
        if "DRY_RUN_COMPLETE" not in dr.stdout:
            raise SystemExit("dry-run did not complete cleanly")
        if not tmp_log.exists() or tmp_log.stat().st_size == 0:
            raise SystemExit("dry-run did not write timeline log")

        # 5. Daemon observer + SIGTERM graceful shutdown smoke test (same-session key so zero apps launch)
        import signal
        import time

        session_key = ""
        for line in st.stdout.splitlines():
            if "login_session_key :" in line:
                session_key = line.split("login_session_key :", 1)[1].strip()
                break
        if not session_key:
            raise SystemExit("could not parse login_session_key from --status")
        daemon_state = work / "daemon-state.plist"
        daemon_log = work / "daemon.log"
        with daemon_state.open("wb") as fp:
            plistlib.dump({"LastRestoredSessionKey": session_key, "LastRunSummary": "host-test"}, fp)

        proc = subprocess.Popen([
            str(host_bin),
            "--config", str(tmp_cfg),
            "--mru", str(tmp_mru),
            "--state", str(daemon_state),
            "--log", str(daemon_log),
        ])
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            if daemon_log.exists() and "OBSERVER_ACTIVE" in daemon_log.read_text(encoding="utf-8"):
                break
            time.sleep(0.05)
        proc.send_signal(signal.SIGTERM)
        rc = proc.wait(timeout=5.0)
        dlog = daemon_log.read_text(encoding="utf-8") if daemon_log.exists() else ""
        print("--- daemon SIGTERM smoke log ---")
        print(dlog.strip())
        if rc != 0:
            raise SystemExit(f"daemon exited with non-zero rc={rc}")
        if "SKIP_RESTORE reason=already_restored_this_session" not in dlog:
            raise SystemExit("daemon did not honor same-session guard")
        if "OBSERVER_ACTIVE" not in dlog or "SHUTDOWN_FLUSH reason=SIGTERM" not in dlog:
            raise SystemExit("daemon did not complete observer + SIGTERM flush cleanly")

    print("ALL HOST CHECKS PASSED (Note: Not run on tablet hardware)")


if __name__ == "__main__":
    os.environ.setdefault("ASAN_OPTIONS", "detect_leaks=0")
    main()
