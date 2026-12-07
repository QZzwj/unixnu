# macOS 27.3 Ordered Session Restore (Wallpaper-First + Strict 1→2→3 Serial App Restore)

Date: 2026-12-07
Target: Xiaomi Pad 6S Pro (`sheng`, SM8550, 12 GiB / 10.32 GiB usable macOS 27.3)

## Problem Statement

Disassembly of macOS `loginwindow` (`PersistentAppsSupport` / `LoginTransition`) shows why restoring an open workspace on `sheng` differs drastically from a native Mac:

1. `loginwindow` defaults to `TALAppStartCount = 2` concurrent relaunches with `TALAppReadyTimeout = 10.0 s` and a hardcoded **60-second global check-in timer** (`registerForPersistenceAllAppsNotificationAndSetTimer`).
2. When cold-booting heavy apps alongside `WallpaperAgent` / `WallpaperAerialsExtension`, `Dock`, `Finder`, Metal shader compilation, and 10.32 GiB RAM, early apps exceed 10 s or hit the 60 s cap, triggering `checkAllPersistenceAppsCheckedIn:` → `unstopApps(-1)` — releasing **all remaining suspended apps simultaneously**.
3. Multi-process Electron/browser apps also report `NSApplicationDidFinishLaunching` within ~1 s while their Helper/Renderer sub-processes continue saturating CPU/GPU/UFS for 10–20 s, compounding launch stampedes into 3–4 minute login freezes.

## Approved Design Decisions

- **Wallpaper-First Hard Barrier (Gate 0)**: Wake `WallpaperAgent` immediately on Aqua login; do not launch any user app until `CGWindowListCopyWindowInfo` (no Screen Recording TCC needed) confirms an on-screen desktop wallpaper window (`layer <= kCGDesktopWindowLevel + 10`, `>= 200x200`), `Dock` is ready, and `loginwindow` fullscreen transition overlay is gone (with 8 s safety cap).
- **Strict 1→2→3 Foreground Serial Restore (Scheme B)**: Restore apps one at a time in MRU order with foreground activation (`activates = YES`, configurable via `ActivateEach`), waiting for each app to reach **all three readiness criteria** before starting the next:
  1. `NSRunningApplication.isFinishedLaunching == YES`
  2. Visible on-screen normal window (`layer == 0`, `>= 100x100 px`) in `CGWindowList`
  3. Process-tree CPU settle (`<= 35%` across PID + descendants + bundle helpers for `1.5 s` continuously, plus `>= 1.5 s` post-window hold), followed by `1.0 s` inter-app cooldown; single-app hard cap (`25 s`) skips **only** the stuck app and never mass-releases the queue.
- **Queue Cap & Memory Pressure Circuit Breaker**: Cap automatic restore at top **`6`** MRU apps; query `kern.memorystatus_vm_pressure_level` (`1=NORMAL, 2=WARN, 4=CRITICAL`) before every launch and halt remaining background restores immediately on `WARN` (`>= 2`) or `CRITICAL` (`>= 4`).
- **Zero `/System` Modification & Safe Handoff**: Disable concurrent native TAL launch via user preference (`com.apple.loginwindow` `TALBlockSavingAndLaunch = true` + `TALLogoutSavesState = false`), keep per-app window state restoration (`NSQuitAlwaysKeepsWindows`) intact, seed initial MRU from any existing `ByHost/com.apple.loginwindow.*.plist`, and guard restore with `kern.bootsessionuuid` so daemon restarts never re-open closed apps. One-command uninstall restores stock macOS TAL completely.
- **Two-Phase Rollout**:
  - **Phase 1 (this plan)**: Userspace LaunchAgent under `scripts/session-restorer/`, tested via host ASan/UBSan unit tests + host macOS `--dry-run`, then deployed to `~/Library/LaunchAgents` on the tablet (after explicit user consent) for rapid tuning without kernel rebuilds.
  - **Phase 2 (follow-up)**: Once tuned on hardware, package into `UniXNU/scripts/build-boot-runtime.py` (`NGPUADD2` `/Library/LaunchAgents` + trustcache, matching `sheng-power-bridge`).

## File Layout (Phase 1)

- `scripts/session-restorer/SessionRestoreCore.h` — Freestanding C11 pure state machine & policy helpers.
- `scripts/session-restorer/sheng-session-restorer.m` — `arm64e` Objective-C Aqua LaunchAgent (`-Wl,-no_inits` clean).
- `scripts/session-restorer/org.unixnu.sheng-session-restorer.plist` — User LaunchAgent plist template.
- `scripts/session-restorer/tests/session_restore_core_host.c` — Comprehensive ASan/UBSan C11 unit tests.
- `scripts/session-restorer/check-session-restorer-host.py` — Host test runner (C11 core tests + `arm64e` build + `--status` / `--dry-run` smoke tests).
- `scripts/session-restorer/deploy-to-tablet.sh` — Reversible SSH installer / uninstaller for Phase 1 live testing (run only with explicit user consent).

## Verification Plan

1. `python3 scripts/session-restorer/check-session-restorer-host.py` — ASan/UBSan C11 core suite, `arm64e` Objective-C compilation (`-Wall -Wextra -Werror`), plist validation, and host `--status` + `--dry-run` execution.
2. Live hardware test on Xiaomi Pad 6S Pro (Phase 1, after user consent): deploy via `deploy-to-tablet.sh`, verify MRU capture, reboot, inspect `/tmp/sheng-session-restore.log` timestamps confirming Gate 0 wallpaper first and strict 1→2→3 foreground serial progression without 3–4 minute freezes.
