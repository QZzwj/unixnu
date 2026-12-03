# Xiaomi Pad 6S Pro (`sheng`, macOS 27.3) Feature Roadmap & Implementation Plan

> **Scope**: Four new hardware/system features requested for `macos_on_mipad6spro` (SM8550, 12 GiB -> `10.32 GiB` usable, current verified baseline **`cd85-sched-perf`**):
> 1. **Power button single-press sleep/wake + sleep-triggered lock screen -> login screen**
> 2. **Fingerprint unlock & password authentication**
> 3. **Stylus (Xiaomi Focus Pen) support**
> 4. **Front & rear camera adaptation**

---

## 1. Upstream Reuse Audit & System Architecture

Per project rules, all upstream `UniXNU/*`, `CrossDarwin/*`, and `breezeczz/UniXNU-caihong` repositories and PRs were audited before designing any new code:

| Phase | Feature | Upstream Status | Local Baseline Readiness | Complexity |
|---|---|---|---|---|
| **Phase 1** | Power-button single-press sleep/wake + Lock Screen | **`UniXNU-sheng#154`** (420 ms tap hold), **`UniXNU-sheng#127` / `ArmCpu#7` / `UniXNU#299`** (platform sleep), **`UniXNU#328`** (wifip2pd) — **ALL ALREADY MERGED** | Code is **already in our local tree** (`ButtonProbe.cpp` `285ddf9`, `ShengSleep.cpp`, `sheng-platform-sleep.patch`), only gated off by missing `platform-sleep=1`; tablet already has `Sleep On Power Button 1` & `screenLock delay is immediate`! | **Low (T1)** |
| **Phase 2** | Fingerprint unlock & `sudo` auth | **`UniXNU#347`** + **`UniXNU-sheng#168`** (`@DinnerABC`, OPEN) — complete FPC1020 + QSEE TA bridge + `Xiaomi Fingerprint.app` + `sudo` PAM + **screensaver lock-screen Authorization Plug-in** | Needs clean cherry-pick/merge onto `UniXNU` `8a4986a` & `UniXNU-sheng` `cb60ed1`, plus owner-supplied `fpcsheng.mbn` + `keymint.mbn` in `.cache/firmware/qcom/sm8550/sheng/` | **Medium (T2)** |
| **Phase 3** | Stylus / Xiaomi Focus Pen | **`ShengHidInput#7`** + **`UniXNU#340`** + **`UniXNU-sheng#163`** (`@DinnerABC`, OPEN) — zero-TCC kernel BLE intake, 13-bit pressure, Hall magnetic dock, 3-key 13-action controls, `Xiaomi Pen.app` 0.6 + Dynamic Island capsule | Needs clean merge of `ShengHidInput#7` (`6f502450`) with our already-merged `ShengHidInput#8` (`5d6021c`), plus `UniXNU#340` & `UniXNU-sheng#163` integration | **Medium (T2)** |
| **Phase 4** | Front & Rear Camera adaptation | **None upstream** (checked `UniXNU/*`, `CrossDarwin/*`, `UniXNU-caihong` — zero SM8550 CAMSS/CCI/CMIO code exists) | Greenfield driver + macOS CoreMediaIO stack; hardware topology extracted directly from `DTBO[47]` (`cam-sensor0` Rear Wide `CCI0/CSIPHY3`, `cam-sensor1` Front `CCI1/CSIPHY4`, `cam-sensor2` Rear Depth `CCI1/CSIPHY1`) | **Very High (T3, multi-milestone)** |

### How Phases 1–4 Connect Together

```mermaid
flowchart LR
    subgraph P1["Phase 1: Power Button Sleep & Lock Screen"]
        PB["ButtonProbe.cpp (420 ms tap hold)"] --> LW["macOS loginwindow (Sleep + Lock Screen)"]
        LW --> SS["ShengSleep.cpp + ArmCpu PSCI CPU_OFF"]
        SS --> WK["Power Key SPI 481 / Lid GPIO 171 Wake"]
        WK --> LS["macOS Lock Screen (system.login.screensaver)"]
    end

    subgraph P2["Phase 2: Fingerprint Auth (#347 + #168)"]
        FPC["FPC1020 GPIO 40/41 + QSEE fpcsheng.mbn / keymint.mbn"] --> FPD["org.unixnu.sheng-fingerprint Root Service"]
        FPD --> AUTH["Screensaver Authorization Plug-in (k-of-n=1 OR password)"]
        FPD --> PAM["pam_sheng_fp.so (Optional sudo)"]
        FPD --> FAPP["Xiaomi Fingerprint.app"]
        AUTH --> LS
    end

    subgraph P3["Phase 3: Focus Pen (#340 + #163 + Hid#7)"]
        HALL["ShengBattery Hall Dock + Novatek TouchPen"] --> HID["ShengHidInput Kernel BLE Intake (0x22:0x4d80)"]
        HID --> PAPP["Xiaomi Pen.app 0.6 + unixnu-focus-pen + Capsule HUD"]
    end

    subgraph P4["Phase 4: Front & Rear Camera (Greenfield)"]
        CCI["CameraProbe (PMIC LDO + CAMCC + CCI0/1)"] --> CSI["SM8550 CSIPHY3/4 + CSID + IFE RDI DMA"]
        CSI --> ISP["Metal/NEON RAW10 Debayer + Rotation + AE/AWB"]
        ISP --> CMIO["macOS CMIOExtensionProvider (Front + Rear)"]
    end
```

---

## 2. Updated Decisions & Blocking Prerequisite Check

> [!IMPORTANT]
> **Aligned Delivery Plan (Per User Direction)**:
> - **Unified Test Package (`cd86-features`)**: Combine **Phase 1** (Power-button single-press sleep/wake + immediate lock screen + `enable-jobs=com.openssh.sshd` + `gpu-dcvs-max-c=95` `90–95 °C` GPU thermal band) + **Phase 2** (Fingerprint lock-screen unlock + optional `sudo` PAM + `Xiaomi Fingerprint.app`) + **Phase 3** (Stylus base + **Xiaomi Smart Pen Gen 2** probe/adaptation) into ONE combined v4 boot image (`10.32 GiB` UEFI + `NativeMetal 20258a0` + `cd85` scheduling intact).
> - **Phase 4 (Front & Rear Camera)**: Kept on the persistent TODO roadmap at current phased progression (`M4.1 → M4.5`) after `cd86-features` is verified on hardware.

> [!CAUTION]
> **Two Real Hardware Facts Verified During Research (Must Confirm Before Building `cd86-features`)**:
> 1. **Missing Fingerprint TAs (`fpcsheng.mbn` & `keymint.mbn`)**:
>    - Checked `.cache/firmware/qcom/sm8550/sheng/` (only `devauth.mbn` and `vpu30_4v.mbn` exist) and checked `ianchb/sheng-firmware/fpcsheng.elf` (`2,232,408` B, SHA-256 `269b403b…` — **does NOT match** PR `#168`'s pinned `ef54dbfa…` from `OS3.0.305.0`), and `keymint.mbn` (`409,688` B, SHA-256 `0944104c…`) is not present locally.
>    - Without both stock-signed `.mbn` files in `.cache/firmware/qcom/sm8550/sheng/`, PR `#168`'s `stage-fingerprint-firmware.py` intentionally stops the build.
>    - **Action options**:
>      - **(A, Recommended)** If you already have `fpcsheng.mbn` & `keymint.mbn` (or an Android `vendor` / `modem` dump), place them in `UniXNU-sheng/.cache/firmware/qcom/sm8550/sheng/` — OR let us download/extract them from the stock Xiaomi `OS3.0.305.0.WNXMIXM` fastboot ROM (`board.toml` URL, 7.6 GB) and verify exact SHA-256!
>      - **(B)** If you want to test Phase 1 + Phase 3 first while sourcing the TAs, we can build `cd86a` (Phase 1 + Phase 3 + `gpu-dcvs-max-c=95` + `sshd`) immediately and enable Phase 2 (`payload.runtime.fingerprint = true`) as soon as both `.mbn` files are staged.
> 2. **Xiaomi Smart Pen Gen 2 (`小米触控笔 2 代`) Hardware Compatibility Caveat on `sheng`**:
>    - Officially, Xiaomi Pad 6S Pro (`sheng`) only certifies **Xiaomi Focus Pen (`M80p`, 3 buttons, 8192-level, BLE HID `0x22:0x4d80`)**, whereas **Xiaomi Smart Pen Gen 2** (`23031MP26C`, 2 buttons, 4096-level, originally for Pad 5 / Pad 6 / Pad 6 Pro) is officially listed as cross-generation incompatible for magnetic charging / official HyperOS pairing — though both use Novatek `NT36532` touch ICs and BLE HID.
>    - **Plan in `cd86-features`**: Integrate the full upstream stylus pipeline (`ShengHidInput#7` merged cleanly with `#8`, `UniXNU#340`, `UniXNU-sheng#163`) **plus a non-invasive Gen 2 discovery & compatibility extension**:
>      - In `TouchProbe.cpp` (`TouchPen.h`), add optional diagnostic counters logging whether a Gen 2 pen tip on `sheng`'s `NT36532` panel emits THP `kind == 0x1d` packets (or a different THP packet kind) and whether docking triggers `ShengPenPower` Hall/MAC telemetry.
>      - In `ShengHidInput` `NativeHidInput.cpp` (`penBle`), extend the kernel BLE HID observer beyond hardcoded `0x22:0x4d80` to also detect & log any Xiaomi BLE stylus (`VendorID 0x22` / `0x2717` or HID Digitizer/Pen usage) with its live `VID:PID`, report IDs, and pressure/button byte layout into `kern.unixnu_pen_ble_state` / `IOLog`, plus support 4096-level scaling (`0..4095 -> 0..8191`) and 2-button mapping once the Gen 2 `PID` & report format are observed live on hardware!

---

## 3. Detailed Phased Implementation Plan

### Phase 1: Power Button Single-Press Sleep / Wake & Lock Screen

#### Current State Audit (Verified Live on `cd85-sched-perf`)
- `UniXNU-sheng/package/ButtonProbe.cpp` (`285ddf9`, PR `#154`) **already** holds any brief physical power-button tap (`kReportPower`) to `420 ms` on macOS (`XNU_TARGET_OS_OSX`), satisfying `loginwindow`'s `350 ms` debounce (`PBSleepsMachine:1`), and suppresses the wake press via `gSwallowPower` + `requestUserActive("sheng power key")`.
- `UniXNU-sheng/package/ShengSleep.cpp` + `patches/xnu-12377/sheng-platform-sleep.patch` + `ArmCpu` (`#7`) **already** implement full PSCI `CPU_OFF` secondary-core suspend, boot-core sleep with PMIC PON power-key (`SPI 481`) + lid (`GPIO 171`) wake sources, and a 10 s UEFI watchdog ping tick during sleep.
- **Why power-button sleep does not engage yet**: `platform-sleep=1` is NOT set in `board.toml` or `PE_builtin_boot_args`, leaving ADT `/defaults/sleep-disabled` active.
- **Lock Screen readiness on live tablet**: `sysadminctl -screenLock status` is **already `immediate`**, `pmset -g` shows `Sleep On Power Button 1`, and `authorizationdb read system.login.screensaver` is **`use-login-window-ui`** (the macOS Lock Screen / Login Window UI).

#### Proposed Changes (Phase 1)

##### [MODIFY] [BootWatchdogPolicy.c](file:///Users/huanmeng/Downloads/Projects/personal_projects/macos_on_mipad6spro/UniXNU-sheng/package/BootWatchdogPolicy.c)
- Append `platform-sleep=1` to the `#if XNU_TARGET_OS_OSX` section of `PE_builtin_boot_args` (keeps `unixnu.toml` `kernel_args` at `814 B / 1000 B`, preserving `186 B` headroom and allowing `platform-sleep=0` command-line kill-switch override).
- Verify `check-boot-watchdog-policy.py` and confirm `PE_builtin_boot_args` stays cleanly within XNU's built-in boot-args buffer.

##### [MODIFY] Sleep/Resume Safety Audit & Quiesce Hooks (`UniXNU-sheng/package/`)
Before booting `platform-sleep=1` with our new `cd85-sched-perf` stack (`CpuFreqProbe` RPMh `ACV` BCM + `GpuPowerProbe` `waitForGpuDemand()` + `NativeMetal` `20258a0` + `Ath12kWifi#16`):
- **[CpuFreqProbe.cpp](file:///Users/huanmeng/Downloads/Projects/personal_projects/macos_on_mipad6spro/UniXNU-sheng/package/CpuFreqProbe.cpp)**: Register a `kIOMessageSystemWillSleep` / `kIOMessageSystemHasPoweredOn` flag (or verify `reclaimMemBcmInFlight()` drains before suspend) so `governorThread` never holds `sm8550_apps_smmu_lock` across `ml_arm_sleep()` and cleanly refreshes `lastIdle[]` after resume (preventing a huge `dt` spike on wake).
- **[GpuPowerProbe.cpp](file:///Users/huanmeng/Downloads/Projects/personal_projects/macos_on_mipad6spro/UniXNU-sheng/package/GpuPowerProbe.cpp)**: Register a lightweight sleep-quiesce flag so `gpuDcvsThread` pauses HFI `gpuVote()` writes during `WillSleep -> HasPoweredOn` and resets `lastT`/`lastBusy`/`idleSince` on resume; optionally align default `gpu-dcvs-max-c` to `95` (`90–95 °C`) if approved.
- **[BootDiagExport.c](file:///Users/huanmeng/Downloads/Projects/personal_projects/macos_on_mipad6spro/UniXNU-sheng/package/BootDiagExport.c)**: Export `sheng_sleep_stats[8]` and `armcpu_sleep_stats` in `kern.unixnu_disp_diag` (`[sleep] stage=... sleeps=... lid_wakes=... pwr_wakes=...`) for zero-reboot verification over SSH after wake!
- **Lock-Screen Guarantee**: Verify on hardware whether `loginwindow` automatically locks into the Login/Lock Screen UI upon `kReportPower` sleep (`screenLock delay is immediate`). If macOS skips locking on `loginwindow` forced sleep in any edge case (e.g. `autologin` enabled or `askForPassword` plist key unset), configure `com.apple.screensaver askForPassword = 1` + `askForPasswordDelay = 0` or add a tiny `NSWorkspaceWillSleepNotification` LaunchAgent calling `SACLockScreenImmediate` so **every sleep deterministically enters the Lock Screen / Login UI**!

#### Phase 1 Verification
- **Host tests**: `sheng_sleep_host.c`, `lid_clamshell_host.c`, `check-cpufreq-snapshot-host.py`, `check-gpu-dcvs-policy-host.py`, `check-boot-watchdog-policy.py`.
- **On-hardware (with explicit per-boot consent)**:
  1. Single short tap (< 150 ms) on the physical power button -> confirm display turns off, system enters `platform-sleep` (`sheng_sleep_stats[1]` increments), stays asleep without rebooting or watchdog reset across 30+ s.
  2. Single short tap on the physical power button again -> confirm instant full wake (`sheng_sleep_stats[3]` increments, display backlight restores within `<= 1500 ms`), landing **directly on the macOS Lock Screen / Login screen** (requiring password / later fingerprint), and Wi-Fi / Touch / GPU (`WindowServer`, Metal) / Audio all resume cleanly with 0 `.ips` crashes.

---

### Phase 2: Fingerprint Unlock & Password Authentication (`UniXNU#347` + `UniXNU-sheng#168`)

#### Integration Strategy
Upstream `@DinnerABC` has already built and host-tested the complete SM8550 `sheng` FPC1020 + QSEE TrustZone + macOS system service stack across two companion PRs:
1. **`UniXNU` PR `#347`** (`feat(runtime): integrate optional fingerprint system service`):
   - `scripts/build-boot-runtime.py` (`+25/-1`), `scripts/unixnu/runtime.py` (`+1/-1`), `scripts/check-fingerprint-runtime-host.py`.
2. **`UniXNU-sheng` PR `#168`** (`feat(fingerprint): add sheng system App and screensaver authentication`):
   - Kernel: `package/ShengFingerprint.h`, `package/FingerprintProbe.cpp` (FPC1020 GPIO 40/41 + QSEE SMCInvoke/SHMBridge/CAppLoader -> `fpcsheng.mbn` & `keymint.mbn` + RPMB), `package/LegacyDisplayProbe.cpp` (`+2`), `package/BootDiagExport.c` (`+12`), `scripts/build-gop-legacy-display-27.py`.
   - Runtime & Userspace: `firmware/fingerprint/manifest.json`, `scripts/stage-fingerprint-firmware.py`, `scripts/build-fingerprint-app.py`, `scripts/sheng-fp-cli.c`, `scripts/fp/pam_sheng_fp.c` (`sudo` PAM), `scripts/fp/FingerprintAuthorization.c` (`system.login.screensaver` Authorization Plug-in ORed `k-of-n=1` with password fallback), `scripts/fp/XiaomiFingerprint.swift` + `FingerprintManager.swift` + `FingerprintIPC.swift` + `org.unixnu.sheng-fingerprint.plist`.

#### Proposed Changes (Phase 2)

##### [NEW / LOCAL ONLY — NEVER COMMITTED] Stock TA Staging
- Place verified stock `fpcsheng.mbn` (`2,232,408` B, SHA-256 `ef54dbfa…`) and `keymint.mbn` (`409,688` B, SHA-256 `0944104c…`) into `UniXNU-sheng/.cache/firmware/qcom/sm8550/sheng/` and verify via `stage-fingerprint-firmware.py`.

##### [MODIFY] `UniXNU` (`main` on `8a4986a`)
- Cherry-pick/apply `UniXNU#347` runtime integration (`scripts/build-boot-runtime.py`, `scripts/unixnu/runtime.py`, `scripts/check-fingerprint-runtime-host.py`).

##### [MODIFY] `UniXNU-sheng` (`main` on `cb60ed1`)
- Cherry-pick/apply `UniXNU-sheng#168`, resolving the 3 expected small merge touchpoints carefully:
  - `board.toml`: keep our local 12 GiB settings, `gpu_backend = "native"`, `text_fixups` (8-bit BGRA + `appstoreagent`), `vm_compression_limit=655360`, `ci-mps=0` (never re-add `vsync-fixed=1` or `ca-free-wakeup=1` from PR `#168`'s older base!); enable `payload.runtime.fingerprint = true` and add `fingerprint=1` (either in `board.toml` `kernel_args` — `814 + 14 = 828 B <= 1000 B` — or in `BootWatchdogPolicy.c`).
  - `package/BootDiagExport.c`: preserve our `cd85` `[edge]` / `[thermal]` / `[gpu dcvs]` extra telemetry alongside PR `#168`'s `[fingerprint]` lines.
  - `package/FingerprintProbe.cpp` + Phase 1 Sleep integration: verify FPC1020 / QSEE channel remains healthy after `platform-sleep=1` resume (no duplicate `BIO_INIT` exhausting the stock TA's 8-instance pool — PR `#168` already keys its initialization receipt by `kern.bootsessionuuid`!).

#### Phase 2 Verification
- **Host tests**: `check-fingerprint-runtime-host.py`, `check-fingerprint-host.py`, `check-fingerprint-db-host.py`, `check-fingerprint-app-host.py`, plus all existing `cpufreq`/`gpu_dcvs`/`thermal`/`watchdog` tests and `trustcache` CDHash check for all 6 new Mach-O binaries.
- **On-hardware (with explicit per-boot consent)**:
  1. Confirm `[fingerprint]` QSEE `fpcsheng` + `keymaster64` TA load cleanly, `/Applications/Xiaomi Fingerprint.app` launches, enroll a finger without hitting idle/pool errors.
  2. Test **Power Button Sleep -> Power Button Wake -> Lock Screen -> Touch Fingerprint Sensor** unlocks straight to desktop (and verify password fallback still works!).
  3. Enable optional `sudo` toggle in `Xiaomi Fingerprint.app` -> test `sudo -k && sudo true` authenticates by finger (with password fallback if untouched).

---

### Phase 3: Stylus / Xiaomi Focus Pen (`M80p`) Support (`ShengHidInput#7` + `UniXNU#340` + `UniXNU-sheng#163`)

#### Integration Strategy
Upstream `@DinnerABC` has implemented full macOS support for **Xiaomi Focus Pen (`M80p`, BLE HID `0x22:0x4d80`)**:
1. **`ShengHidInput` PR `#7`** (`6f502450`): Focus Pen digitizer + drag arbitration, zero-TCC kernel BLE intake (`kern.unixnu_pen_ble_state`, 13-bit pressure `0..8191`, 3-key 13-action shortcuts including off-screen air clicks).
   - **Merge care**: Our local `UniXNU-sheng/drivers/ShengHidInput` is at `5d6021c` (which includes `ShengHidInput#8` full-slot lift fix). We will cleanly merge/rebase `#7` onto `5d6021c`, keeping **both** `#8`'s full-slot touch lift fix AND `#7`'s Focus Pen digitizer/BLE/3-key code, then verify `test_touch_send.py` + pen host tests!
2. **`UniXNU` PR `#340`**: `scripts/build-boot-runtime.py` optional Focus Pen addon packaging (`payload.runtime.pen` -> `build-focus-pen.py`, embedding `Xiaomi Pen.app`, `unixnu-focus-pen`, launchd plist, and CDHashes in `owner-trust.bundle`).
3. **`UniXNU-sheng` PR `#163`**: `package/TouchPen.h`, `package/TouchProbe.cpp`, `package/HidInputProbe.cpp`, `package/ShengBattery.cpp` (`ShengPenState` Hall magnetic dock + dynamic per-pen BLE MAC), `package/ShengPenPower.h`, `package/BootDiagExport.c`, `scripts/build-focus-pen.py`, `scripts/focus-pen.c`, `scripts/pen/*` (`Xiaomi Pen.app` 0.6 + Dynamic Island magnetic dock capsule).
   - **Merge care**: Carefully merge `board.toml`, `package/BootDiagExport.c`, `package/TouchProbe.cpp`, and `scripts/build-gop-legacy-display-27.py` without disturbing Phase 1 (`platform-sleep`), Phase 2 (`fingerprint`), or `cd85` (`sched`/`DVFS`/`GPU DCVS`) changes.

#### Phase 3 Verification
- **Host tests**: `check-focus-pen-host.py`, `check-pen-addon-host.py`, `check-pen-port-host.py`, `pen_pressure_cache.cpp`, `ShengHidInput` `test_touch_send.py`, `scripts/pen/tests/*` (dock/keymap/motion/native/policy/power/pressure/queue), plus `owner-trust.bundle` CDHash audit.
- **On-hardware (with explicit per-boot consent)**:
  1. Magnetically dock Focus Pen -> verify `ShengPenState` Hall detection, Dynamic Island HUD capsule popup, battery % readout, and dock-only fast BLE pairing.
  2. Undock and write/draw in Notes / Freeform / Preview -> verify smooth low-latency cursor, 13-bit pressure sensitivity, zero WindowServer drag stutter, and A / B / Focus 3-key shortcuts.
  3. Verify touchscreen finger touch + palm/drag behavior remains unaffected (`ShengHidInput#8` regression check).

---

### Phase 4: Front & Rear Camera Adaptation (Greenfield SM8550 CAMSS + macOS CoreMediaIO)

> [!CAUTION]
> **Engineering Reality Check**: Unlike Phases 1–3, **no upstream UniXNU / CrossDarwin / SM8550 macOS camera stack exists yet**. This is a T3 multi-milestone kernel + ISP + macOS Camera Extension bringup project. We decompose it into 5 independently verifiable milestones so every step produces hard hardware proof before moving on.

#### Verified Hardware Topology (Extracted from This Tablet's `DTBO[47]`)
| Camera | DTBO Node | CCI Bus & Master | MIPI PHY | MCLK & Reset GPIO | Orientation | PMIC Power Rails |
|---|---|---|---|---|---|---|
| **Front (Primary M4 Target)** | `qcom,cam-sensor1` (`cell-index=1`, AON) | `cam_cci1`, master `1` | **`CSIPHY4`** | `MCLK4` **GPIO 104** (`19.2 MHz`), `RST4` **GPIO 120** | `yaw=0°`, `roll=270°` | `cam_cc_titan_top_gdsc`, `L5M` (1.8 V VIO), `L1M` (1.2 V VDIG), `L3M` (2.8 V VANA), `BOB2`, `S4G` |
| **Rear Wide (Secondary M4 Target)** | `qcom,cam-sensor0` (`cell-index=0`) + `actuator0` + `led_flash` | `cam_cci0`, master `1` | **`CSIPHY3`** | `MCLK2` **GPIO 102** (`19.2 MHz`), `RST2` **GPIO 118** | `yaw=180°`, `roll=90°` | `cam_cc_titan_top_gdsc`, `L7B` (1.8 V VIO), `L4B` (1.8 V), `L2M` (1.08 V VDIG), `L4M` (2.8 V VANA), `L7M` (2.856 V VAF), `BOB2`, `S4G` |
| **Rear Depth (Deferred)** | `qcom,cam-sensor2` (`cell-index=2`) | `cam_cci1`, master `0` | `CSIPHY1` | `MCLK1` GPIO 101, `RST1` GPIO 117 | `yaw=180°`, `roll=90°` | `L10B`, `L6M`, `BOB2` |

#### Sub-Milestones (M4.1 → M4.5)

- **M4.1 — Sensor Identification & Register Table Extraction (Host Research, Zero Tablet Risk)**
  - Inspect Xiaomi `sheng` stock `vendor` camera sensor libraries (`com.qti.sensor.*.so` / `camera_config.xml`) to lock down exact Front & Rear sensor chips (e.g., OV32C / S5KJN1 or exact SKU), 7-bit CCI I2C slave addresses, power-up sequencing delays, and proven `1280×720@30` / `1920×1080@30` RAW10 binned init register lists + MIPI lane count & link frequency.
  - Map SM8550 `camcc` (`0xade0000` region) clocks, GDSCs (`cam_cc_titan_top_gdsc`, `cam_cc_ife_*_gdsc`), `cam_cci0`/`cam_cci1` MMIO, `CSIPHY3`/`CSIPHY4` MMIO, and CAMSS SMMU (`apps_smmu` / `camss` SIDs & context bank) from `sm8550.dtsi` + Linux mainline `drivers/media/platform/qcom/camss/`.
- **M4.2 — Kernel Camera Power, Clock & CCI I2C Bringup (`package/CameraProbe.cpp`, opt-in `camera=1`)**
  - Bring up PMIC LDO rails via `QcomRpmh` (reusing `AudioProbe` / `VideoProbe` TCS2 pattern with `AppsSmmuLock`), enable `cam_cc_titan_top_gdsc` + `MCLK4`/`MCLK2`, toggle `GPIO 120`/`118` reset, and implement a minimal SM8550 CCI I2C master driver (`CameraCci.h` + host unit tests).
  - **Milestone Gate**: On hardware (`camera=1`), read and verify exact Front & Rear sensor Chip IDs (and EEPROM headers) with zero bus hangs or SErrors; power rails cleanly off when idle.
- **M4.3 — SM8550 CSIPHY + CSID + IFE RDI RAW10 Frame Capture (`package/CameraCapture.cpp`)**
  - Configure CAMSS native-4K SMMU context bank (reusing `ArmSmmu4K` pattern from `Adreno740` / `VideoProbe`), `CSIPHY4` (Front) & `CSIPHY3` (Rear), Titan CSID, and IFE Raw Dump Interface (RDI) ring DMA buffers (bypassing closed-source Qualcomm ICP firmware entirely!).
  - Expose an `IOUserClient` (`NativeShengCamera`) returning double/triple-buffered RAW10 frames + basic exposure/gain control.
  - **Milestone Gate**: CLI tool captures real non-zero Bayer RAW10 frames from Front (then Rear) camera on hardware, decodable to crisp PNGs on host/tablet at `>= 24–30 FPS`.
- **M4.4 — Userspace ISP Pipeline (Demosaic, Rotation, AE/AWB)**
  - Implement a lightweight Metal compute (on `NativeMetal`) or NEON CPU pipeline converting RAW10 -> `NV12`/`BGRA8`, applying `DTBO[47]` sensor rotation (`270°` Front, `90°` Rear), basic auto-exposure (adjusting sensor exposure/gain via CCI), and grey-world auto white balance (+ Rear VCM autofocus sweep via `actuator0` CCI once Rear streaming works).
- **M4.5 — macOS 27.3 CoreMediaIO Camera Extension (`CMIOExtensionProvider`)**
  - Audit why `BootWatchdogPolicy.c` currently disables `com.apple.cameracaptured` (no camera device existed -> denied trace spam every 5 s) and determine the cleanest macOS 27.3 virtual/driver camera path (signed CoreMediaIO `CMIOExtensionProvider` system extension vs `cmio` DAL plugin, packaged in `owner-trust.bundle` with verified CDHashes).
  - Expose **"Xiaomi Front Camera"** and **"Xiaomi Rear Camera"** to Photo Booth, QuickTime Player, Safari WebRTC, and video conferencing apps.
  - **Milestone Gate**: Live preview and recording in Photo Booth / QuickTime for both Front and Rear cameras with clean stream start/stop, proper power-down when closed (0 idle drain), and 0 `WindowServer`/kernel crashes.

---

## 4. Global Guardrails & Verification Checklist

- **Boot-Args 1000-Byte Budget**: Current `macos-27` `kernel_args` = `814 B` (`186 B` headroom). Put always-on board switches (`platform-sleep=1`) in `PE_builtin_boot_args` (`BootWatchdogPolicy.c`) and keep `unixnu.toml` `args` safely `< 960 B`.
- **No Regressions to Verified Baseline (`cd85-sched-perf`)**: Every phase retains `10.32 GiB` usable RAM (`cd83c` firmware), `NativeMetal` `20258a0` (`CDHash` in `owner-trust.bundle`, `0` `@synchronized`, `0` bare `blr`), `Adreno740` `95f6fa7`, and `cd85` CPU/GPU scheduling optimizations.
- **Per-Phase Verification Gates**:
  1. All host unit tests compile and pass under `-Wall -Wextra -Werror -fsanitize=address,undefined`.
  2. Combined v4 boot image passes `bootimg-contents.py --payload`, trustcache CDHash verification, OS DMG clean detach, and kernel symbol/disassembly check.
  3. **Explicit per-boot user consent** before every `fastboot boot`; never set slot `b` active; never flash `userdata`; never push or open PRs without explicit user approval.
  4. Update `HANDOFF.md` and `walkthrough.md` after each phase completes.
