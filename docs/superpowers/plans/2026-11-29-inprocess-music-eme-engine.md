# In-Process C++17 Music EME+MSE Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate the external Python `unixnu-music-sidecar` daemon, HTTP loopback IPC, and the heavy `beta.music.apple.com` SPA + `MusicKit.js` stack by embedding a pure C++17/POSIX CDP controller and a ~160-line native W3C EME+MSE micro-player directly inside `libunixnu_music_bridge.dylib` (`Music.app` background thread).

**Architecture:**
- **In-Process Engine (`MusicEmeController` in `MusicEmeController.hpp/.mm`)**: Runs on a dedicated C++ `std::thread` inside `Music.app` (`libunixnu_music_bridge.dylib`), synchronized via `std::mutex` + `std::condition_variable` and lock-free/atomic state snapshots read by `MusicBridge.mm`'s 250 ms lyric-clock timer (zero loopback HTTP sockets, zero `ipc.token`/`ipc.port`, zero Python interpreter).
- **Minimal Consolidated CDM Host + CDP `Fetch.fulfillRequest` Micro-Page**: Because `libwidevinecdm.dylib` enforces Google's VMP host signature check (`_VerifyCdmHost_0` against signed `Google Chrome Framework.sig`) and `Music.app` is `arm64e` while Widevine is thin `arm64`, `MusicEmeController` spawns unmodified signed Chrome with `--headless=new --app=about:blank --window-size=320,160` plus in-process network/GPU/audio/storage consolidation flags (`3–5` processes vs `8–9`, `0` Omnibox WebUI, `0` extension workers). CDP `Fetch.enable` intercepts `https://beta.music.apple.com/__unixnu` and fulfills it locally with an embedded ~160-line HTML+JS EME+MSE player (`kUnixnuEmePlayerHtml`) — zero Apple web SPA, zero `MusicKit.js`, zero `_deferredPlay` queue deadlocks.
- **Direct Apple Web Playback + Widevine L3 Wire Protocol**: Inside `https://beta.music.apple.com/__unixnu` (preserving first-party `media-user-token` cookie & `localStorage` access), the micro-page caches/fetches the `AMPWebPlay` developer JWT, POSTs `webPlayback` (`28:ctrp256` 256 kbps AAC-LC), parses the byte-range fMP4 `.m3u8`, builds the 52-byte CENC Widevine PSSH box from the 16-byte key ID, acquires the license via `widevineCert` + `acquireWebPlaybackLicense`, and pumps fMP4 ranges into `MediaSource` `SourceBuffer` with `AbortController` instant cancellation on `stop` or track switch.
- **Lifecycle & Safety Invariants**:
  1. **P11 `talagentd` Window-Restore Gate**: `MusicEmeController` never spawns Chrome until `NSApplicationDidFinishLaunchingNotification` has fired (`appFinishedLaunching == true`), and scrubs `__CFBundleIdentifier`, `XPC_SERVICE_NAME`, `XPC_FLAGS`, and `DYLD_*` from the child environment with `POSIX_SPAWN_SETPGROUP`.
  2. **Deterministic Exit Teardown**: On `NSApplicationWillTerminateNotification` or `atexit()`, `shutdownSyncForTermination()` closes the CDP socket and sends `SIGTERM` to `-chromePid` / `chromePid` + unlinks `chrome.pid` in `< 50 ms` using pure C/POSIX calls, leaving zero background Chrome or sidecar processes after `Music.app` quits.
  3. **Persistent Data LaunchAgent Neutralization**: `scripts/music-bridge/build.py` stages a disabled stub `agents/org.unixnu.music-sidecar.plist` (`RunAtLoad = false`, `ProgramArguments = ["/usr/bin/true"]`) and omits `bin/unixnu-music-sidecar` so existing persistent Data volumes from `cd46`–`cd55` no longer launch the legacy Python daemon on login.

**Tech Stack:** C++17, Objective-C++ (`-fobjc-arc`), POSIX sockets / `poll` / `posix_spawn` / `sysctl(KERN_PROCARGS2)`, CommonCrypto (`CC_SHA1` for RFC 6455 handshake), Chrome DevTools Protocol (`Fetch`, `Page`, `Runtime`), W3C EME (`com.widevine.alpha`) + MSE (`audio/mp4;codecs="mp4a.40.2"`), Python `unittest` + ASan/UBSan host harnesses.

---

### Task 1: Upstream Prior-Art Check & Design Lock

**Files:**
- Create: `docs/superpowers/plans/2026-11-29-inprocess-music-eme-engine.md`

- [x] Verify upstream `UniXNU/*` branches and PRs (`git log --all --grep='music'`, `gh search prs --owner UniXNU 'music'`) — confirmed `music-bridge` is 100% local to this workspace (`0` upstream PRs/commits).
- [x] Verify exact Chrome 158 minimal consolidation flags on host without breaking Widevine registration (do **not** pass `--disable-component-update`, which blocks fresh-profile Widevine CDM registration; keep `--window-size=320,160` with `--app=about:blank` + occlusion-checker disables so `visibilityState === "visible"` and `MediaSource` opens on try 1).
- [ ] Commit this plan in the workspace root repo (`docs(plan): add in-process C++17 Music EME+MSE engine plan`).

---

### Task 2: Implement `MusicEmeController` (`MusicEmeController.hpp` & `MusicEmeController.mm`)

**Files:**
- Create: `UniXNU/scripts/music-bridge/MusicEmeController.hpp`
- Create: `UniXNU/scripts/music-bridge/MusicEmeController.mm`

- [ ] **Define clean C++17 interface in `MusicEmeController.hpp`**:
  - `EmeStateSnapshot`: `bool chromeReady`, `bool authorized`, `std::string nowPlayingId`, `std::string playbackState` (`"none"`, `"loading"`, `"playing"`, `"paused"`, `"stopped"`, `"ended"`), `double currentTime`, `double duration`, `double volume`, `double timeSampledAt`, `double updatedAt`, `std::string lastError`, `double lastErrorAt`, `int wsConnections`.
  - `EmeConfig`: `stateDir`, `webappProfileDir`, `chromeBin`, `externalCdpHttp` (for deterministic mock/custom CDP testing), `loginUrl` (`https://beta.music.apple.com/`), `playerUrl` (`https://beta.music.apple.com/__unixnu`), configurable timeouts (`attachTimeoutSec = 35.0`, `pollEvalTimeoutSec = 2.0`, `cmdEvalTimeoutSec = 6.0`, `loadPendingLimitSec = 22.0`, `autoWarmDelaySec = 1.5`, `idleReapSec = 900.0`, `maxPollFailures = 3`).
  - Public thread-safe methods: `setAppFinishedLaunching(bool)`, `loadPlay(adamId, startTimeSec, play, volume)`, `play()`, `pause()`, `seek(timeSec)`, `setVolume(volume)`, `stop()`, `warmup()`, `getState()`, `shutdown()`, and `shutdownSyncForTermination()` (async-signal / `atexit`-safe fast kill of spawned `chromePid`).
- [ ] **Implement profile seeding, stale-PID cleanup, and scrubbed `posix_spawn` in `MusicEmeController.mm`**:
  - `seedProfileFromWebApp(profileDir, webappDir)`: idempotent copy (`0700` dirs, `0600` files) of `Local State` and `Default/{Cookies, Cookies-journal, Preferences, Local Storage, IndexedDB, Session Storage}`, skipping `LOCK`, `*.lock`, and `Singleton*`.
  - Reap stale `chrome.pid` (verifying `KERN_PROCARGS2` contains `profileDir` and `Google Chrome` — zero pipes!) and unlink stale `SingletonLock` / `SingletonCookie` / `SingletonSocket` when no process owns `profileDir`.
  - Scrub child environment (`HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH`, `TMPDIR`, `LANG`, `LC_*`, `__CF_USER_TEXT_ENCODING`, `APPLE_MUSIC_WEB_URL`, `UNIXNU_MUSIC_*`), explicitly dropping `__CFBundleIdentifier`, `XPC_SERVICE_NAME`, `XPC_FLAGS`, and `DYLD_*`. Use `posix_spawn` with `POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETPGROUP` and `/dev/null` stdio.
  - Enforce P11 spawn gate: when `externalCdpHttp.empty()`, refuse to spawn Chrome while `!appFinishedLaunching` (recording desired state so once `setAppFinishedLaunching(true)` fires, the worker immediately brings up Chrome and replays desired state!).
- [ ] **Implement RFC 6455 WebSocket + CDP `Fetch.fulfillRequest` client**:
  - Loopback HTTP GET `/json` (fallback `/json/new?about:blank` via `PUT`) to locate the `page` target's `webSocketDebuggerUrl`.
  - Pure POSIX socket WebSocket client (`SO_NOSIGPIPE`, non-blocking `poll()` deadlines, masked client frames, automatic `0x9 Ping` -> `0xA Pong` reply, `64 KiB` / `16 MiB` frame decoding).
  - While waiting for any command response `(id == msgId)`, transparently handle incoming `Fetch.requestPaused` events:
    - If `request.url` starts with `https://beta.music.apple.com/__unixnu`, reply immediately with `Fetch.fulfillRequest` (`responseCode: 200`, `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`, base64-encoded `kUnixnuEmePlayerHtml`).
    - Otherwise reply with `Fetch.continueRequest` so Apple API/CDN requests (`webPlayback`, `widevineCert`, `acquireWebPlaybackLicense`, `.m3u8`, `.mp4`, or developer-token bootstrap on `/`) proceed unimpeded.
- [ ] **Embed ~160-line pure W3C EME+MSE micro-player (`kUnixnuEmePlayerHtml`)**:
  - Exposes `window.__unixnu` controller object with:
    - `checkAuth()`: reads `media-user-token` from `document.cookie` or `localStorage.getItem('music.ampwebplay.media-user-token')` (or `window.__UNIXNU_TEST_CFG`).
    - `ensureDevToken()`: caches JWT in `localStorage['__unixnu_dev_jwt']` checking `exp > now + 3600`, or fetches `/` -> `/assets/index*.js` once to extract `eyJ...`.
    - `load(adamId, startSec, wantPlay, vol, token)`: increments generation / aborts prior `AbortController`, resets `<audio>` + old `MediaKeySession` immediately (zero `_waitForPendingPlay` deadlock!), resolves `webPlayback` (`28:ctrp256` preferred), fetches `.m3u8`, parses `#EXT-X-KEY` + `#EXT-X-MAP` + `#EXTINF`/`#EXT-X-BYTERANGE` (and non-byterange segment URLs), sets up `com.widevine.alpha` `MediaKeys` + server cert + license challenge (`status === 0`) when encrypted (and supports unencrypted fMP4 in mock/free streams when `#EXT-X-KEY` is absent or `NONE`), opens `MediaSource` (`audio/mp4;codecs="mp4a.40.2"`), appends init segment + media segments starting from the segment covering `startSec`, sets `audio.currentTime = startSec`, applies latest `want` (`play` / `pause` / `stop` / `pos` / `vol`), and pumps remaining segments ahead of `audio.currentTime` (`<= 25 s` lookahead buffer) until `endOfStream()`.
    - `play()`, `pause()`, `seek(sec)`, `setVolume(v)`, `stop()`, `state()`: instantaneous non-blocking state updates; `seek(sec)` jumps directly if `sec` is already in `audio.buffered`, or restarts the segment pump from the target segment if unbuffered!
- [ ] **Implement login-window fallback & self-healing worker loop**:
  - If `authorized == false` when `load_play` / `play` is requested, relaunch Chrome in visible login mode (`--app=https://beta.music.apple.com/ --ignore-gpu-blocklist --use-angle=metal --window-size=1120,760` without `--headless=new`). Poll `document.cookie` / `localStorage` for `media-user-token`; as soon as the user signs in, tear down the visible window, relaunch minimal headless `--app=about:blank` + `/__unixnu`, and auto-replay the desired track!
  - Preserve battle-tested resilience: command coalescing, skipping stale pre-boot `load_play` when a newer `load_play`/`pause`/`stop` arrives during `_ensureChrome`, `POLL_EVAL_TIMEOUT` socket reattach vs `MAX_POLL_FAILURES` teardown, `LOAD_PENDING_LIMIT` teardown + auto-replay, exponential launch backoff reset on `load ok`, and `0600` rotating `eme.log` (`256 KiB`).

---

### Task 3: Integrate `MusicBridge.mm` & Update Packaging (`build.py`, `build-boot-runtime.py`)

**Files:**
- Modify: `UniXNU/scripts/music-bridge/MusicBridge.mm`
- Modify: `UniXNU/scripts/music-bridge/build.py`
- Modify: `UniXNU/scripts/build-boot-runtime.py`
- Delete: `UniXNU/scripts/music-bridge/unixnu_music_sidecar.py`

- [ ] **Refactor `MusicBridge.mm` to drive `MusicEmeController` directly in-process**:
  - Delete `sendHttpLoopback`, `LoopbackOptions`, `postSidecarCommandAsync`, `kickstartSidecarAgent`, `maybeSpawnSidecar`, and `g_ipcQueue`.
  - Instantiate singleton `MusicEmeController` configured from env overrides (`UNIXNU_MUSIC_SIDECAR_DIR`, `UNIXNU_MUSIC_CHROME_BIN`, `UNIXNU_MUSIC_EXTERNAL_CDP_HTTP`, `UNIXNU_MUSIC_LOGIN_URL`, `UNIXNU_MUSIC_TEST_BOOTSTRAP_JS`).
  - Wire `activateBridgedPlayerItem`, `swz_ITMP_didBecomeActive`, `notifyPlayerRate`, `maybeStopOnObservedPlayerItemChange`, `forwardVolume`, `swz_AVPlayerItem_seek`, and `NSApplicationDidFinishLaunchingNotification` (`setAppFinishedLaunching(true)` + delayed `warmup()`) directly to `emeController()`.
  - Update `pollSidecarAndSyncClock()` to read `emeController().getState()` in nanoseconds (`0` socket syscalls, `0` JSON parsing!).
  - Update `sendTerminationStopOnce()` (`NSApplicationWillTerminateNotification` + `atexit`) to call `emeController().shutdownSyncForTermination()` so spawned headless Chrome is synchronously `SIGTERM`'d (`< 50 ms`) when `Music.app` exits.
  - Export `extern "C"` test hooks for both `MusicBridge` and `MusicEmeController` so Python/C++ test suites can exercise every path with ASan+UBSan.
- [ ] **Update `scripts/music-bridge/build.py` and `scripts/build-boot-runtime.py`**:
  - Compile `MusicBridge.mm` + `MusicEmeController.mm` with `-framework Security` (or CommonCrypto via system libSystem — `<CommonCrypto/CommonDigest.h>` is in `libSystem`, zero extra framework needed!) into `arm64e-apple-macos27.0` `lib/libunixnu_music_bridge.dylib`, 4K ad-hoc signed + verified.
  - Write disabled stub `agents/org.unixnu.music-sidecar.plist` (`Label = "org.unixnu.music-sidecar"`, `RunAtLoad = False`, `ProgramArguments = ["/usr/bin/true"]`) to neutralize legacy persistent Data LaunchAgents.
  - Stop staging `bin/unixnu-music-sidecar` in `build.py` and remove `'bin', music / 'bin'` from `scripts/build-boot-runtime.py` line 486; delete `UniXNU/scripts/music-bridge/unixnu_music_sidecar.py`.

---

### Task 4: Comprehensive TDD & Real-Chrome Host Verification

**Files:**
- Modify: `UniXNU/tests/macos/test_music_bridge.py`
- Modify: `UniXNU/tests/macos/test_music_sidecar.py`

- [ ] **Update `UniXNU/tests/macos/test_music_bridge.py` (ASan + UBSan)**:
  1. `test_arm64e_packaging_and_4k_signature`: verifies `libunixnu_music_bridge.dylib` (`arm64e`, 4K CDHash), absence of `bin/unixnu-music-sidecar`, and disabled stub `agents/org.unixnu.music-sidecar.plist` (`RunAtLoad == False`, `ProgramArguments == ["/usr/bin/true"]`).
  2. `test_objc_runtime_bridge_with_avqueueplayer_and_inprocess_eme`: runs the full ObjC `ITMPAVItem` + `AVQueuePlayer` + foreign animated-artwork isolation harness directly against in-process `MusicEmeController` + `MockEmeCDPServer` (zero Python sidecar!).
  3. `test_clock_sync_and_load_resend_rules`: preserves 100% of v1/v2 lyric clock sync and buffer-hold simulations.
  4. `test_p11_launch_gate_scrubbed_env_and_synchronous_chrome_teardown_on_exit`: proves Chrome is **never** spawned before `NSApplicationDidFinishLaunchingNotification`, receives scrubbed env (no `__CFBundleIdentifier` / `XPC_SERVICE_NAME` / `DYLD_*`), and is killed synchronously (`< 0.25 s`) when `Music.app` posts `NSApplicationWillTerminateNotification` or exits!
- [ ] **Rewrite `UniXNU/tests/macos/test_music_sidecar.py` to test `MusicEmeController` + Embedded EME+MSE Micro-Page (ASan + UBSan + Node + Real Chrome 158)**:
  1. Profile seeding (`Local State`, `Cookies`, `Local Storage`, skipping `LOCK`/`Singleton*`, idempotency) & stale `chrome.pid` reaping (`KERN_PROCARGS2`).
  2. CDP `Fetch.fulfillRequest` interception of `https://beta.music.apple.com/__unixnu` + `Fetch.continueRequest` pass-through + RFC 6455 `Ping`->`Pong`.
  3. State machine resilience: stale pre-boot command skipping during slow Chrome launch, `POLL_EVAL_TIMEOUT` socket reattach vs `MAX_POLL_FAILURES` teardown + auto-recovery, `LOAD_PENDING_LIMIT` wedged-load teardown + auto-replay, backoff on unavailable Chrome, pause/seek/stop arriving mid-load, login-window fallback (`--window-size=1120,760` -> auto-return to headless on cookie appearance), and minimal headless Chrome launch flags check (verifying `--headless=new`, `--app=about:blank`, `--window-size=320,160`, `--in-process-gpu`, `NetworkServiceInProcess2`, occlusion-checker disables, and **no** `--disable-component-update`).
  4. Pure EME+MSE micro-page protocol unit tests in Node: 16-byte KID -> exact 52-byte Widevine PSSH box construction, `28:ctrp256` flavor selection, byte-range `.m3u8` parsing, `widevineCert` + `acquireWebPlaybackLicense` JSON unwrapping, `AbortController` instant cancellation on `stop()` and rapid track switches (proving zero `_deferredPlay` deadlock!).
  5. **Real Headless Chrome 158 End-to-End MSE+EME Test on Mac Host**: launches real `/Applications/Google Chrome.app` via `MusicEmeController`, serves `https://beta.music.apple.com/__unixnu` via `Fetch.fulfillRequest`, verifies `origin === "https://beta.music.apple.com"`, `visibilityState === "visible"`, `com.widevine.alpha` `MediaKeySystemAccess` + `MediaKeys` creation (`<= 5` Chrome processes, `0` Omnibox/extension targets), streams a generated fMP4 AAC audio track (`ffmpeg`/synthesized ISO-BMFF init+moof/mdat byte ranges) from a local mock `webPlayback` + `.m3u8` server through `MediaSource`, verifies `playback_state == "playing"` and advancing `current_time > 0.25 s`, tests mid-stream `seek`, `pause`, rapid track switch, `stop`, and verifies `chromePid` dies immediately on `shutdownSyncForTermination()`.
- [ ] **Run full verification suite**:
  - `python3 -m unittest UniXNU/tests/macos/test_music_bridge.py UniXNU/tests/macos/test_music_sidecar.py -v`
  - `python3 -m unittest discover -s UniXNU/tests/macos -v`
  - `python3 -m unittest discover -s UniXNU/tests/build -v`
  - `python3 UniXNU/scripts/check-unixnu.py`

---

### Task 5: Commit & Update `HANDOFF.md` / Issue Tracker

**Files:**
- Commit in `UniXNU/`: `scripts/music-bridge/MusicEmeController.hpp`, `scripts/music-bridge/MusicEmeController.mm`, `scripts/music-bridge/MusicBridge.mm`, `scripts/music-bridge/build.py`, `scripts/music-bridge/unixnu_music_sidecar.py` (deleted), `scripts/build-boot-runtime.py`, `tests/macos/test_music_bridge.py`, `tests/macos/test_music_sidecar.py`
- Modify & commit in root repo: `HANDOFF.md`, `docs/issues/2026-11-27-issue-tracker.md`

- [ ] Stage explicit Music files in `UniXNU` (leaving `? drivers/DarwinBoot` untouched), verify `git diff --cached --stat`, commit as `feat(music-bridge): replace Python sidecar and MusicKit SPA with in-process C++ EME engine` (zero AI attribution).
- [ ] Update `HANDOFF.md` and `docs/issues/2026-11-27-issue-tracker.md` with exact commit hashes, host verification evidence, process/RSS footprint reduction, and `Not run on hardware` status; commit in root repo (zero AI attribution).
