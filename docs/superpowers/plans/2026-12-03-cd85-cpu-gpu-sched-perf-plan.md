# cd85-sched-perf: CPU/GPU Scheduling, DVFS, DDR/ACV & Display-Wait Optimization Plan

Date: 2026-12-03  
Target: Xiaomi Pad 6S Pro (`sheng`, SM8550, 12 GiB DRAM -> `10.32 GiB` usable, macOS 27.3 `26C5035r`)  
Reference Audited: `https://github.com/breezeczz/UniXNU-caihong` (`HEAD 4cf3230`, including `310b029`)  
Baseline Measured Live on Hardware: **`cd84-2077`** (`UniXNU/out/flash/boot-v4-payload.bigwin-cd84-2077.img`)

## 1. Evidence Summary (Audit + Live `cd84-2077` Profiling)

### 1.1 Upstream / Peer Audit (`breezeczz/UniXNU-caihong` & `UniXNU/*`)
- Checked upstream `UniXNU/UniXNU-sheng`, `UniXNU/UniXNU`, `UniXNU/Adreno740`, `UniXNU/NativeMetal`, and `breezeczz/UniXNU-caihong` (`4cf3230`).
- `NativeMetal-integration` (`20258a0`, PR #64) and `UniXNU/drivers/Adreno740` (`95f6fa7`, PR #34) are already ahead of `UniXNU-caihong` (we already have `SubmitManifestFlex` Method 21, batched `retireCompleted()`, RO shared status page fence polling, and all CP2077 fixes).
- `UniXNU-caihong` (`310b029` / `4cf3230`) has 4 major kernel/DVFS advantages over `UniXNU-sheng`:
  1. `P -> E` Edge scheduler matrix restored to stock Apple Silicon `weighted_spill` (instead of `sheng`'s `no_spill`).
  2. `pmap_remove_options` 128-page batching (`opd2404-pmap-remove-batch.patch`) preventing multi-millisecond preemption-disabled stalls during VM/BO teardown.
  3. CPU RPMh `ACV` perfmode voting alongside `SH0`/`MC0`, tighter `IODelay(10)` TCS polling, snappier DVFS ramp (`1.5x–1.75x` margin, `65–70%` hispeed), and activity-gated `framing` floor (`busy >= 15%`).
  4. GPU DCVS display-wait early wakeup (`padSignalDisplayWait` + `padWaitForDisplayDemand`), active floor preventing low-clock DDR-starvation sawtooth, `400 ms` idle hysteresis, aggressive `>=40–45%` top ramp, and smooth proportional thermal headroom scaling.

### 1.2 Live `cd84-2077` Hardware Bottleneck Measurements
- **Live 1T–8T C pthread scaling benchmark (`cd84-2077`)**:
  - `1T = 2,196.7 Mops` — landed on `cpu3` (A715 @ 2707 MHz) instead of `cpu7` (Cortex-X3 @ 2956–3187 MHz) because `sheng_pick_p_cpu()` restricts X3 preference to `sched_pri >= BASEPRI_FOREGROUND (47)` and routes `DEFAULT (31)` / `USER_INITIATED (37)` threads to `cpu5..6` (A710) first!
  - `4T = 8,795.6 Mops`
  - `5T = 10,875.5 Mops`
  - `6T = 10,825.1 Mops` (`-0.5%`, `cpu_busy_pm=1,17,1,1000,1000,1000,1000,1000`) — **0% spill onto E-cores!**
  - `8T = 10,846.4 Mops` (`-0.3%`) — **all 8 worker threads trapped on 5 P-cores while 3 × 2016 MHz A510 cores sit idle.**
- **Live Cyberpunk 2077 benchmark (`1524×1016`, `FSR2 Performance`, `cd84-2077`)**:
  - Result: **`8.28 avg FPS`** (`979 frames / 118.27 s`, `min=5.73`, `max=15.60`, `p50=113.02 ms / 8.85 FPS`, `p95=174.54 ms`, `p99=212.76 ms / 4.70 FPS`, `max=3455.69 ms`).
  - **Smoking Gun A (5-Core Saturation + LMh Collapse)**: Cyberpunk 2077 runs `redDispatcher1..7` + `main-thread` + audio/IO + `WindowServer`. All 5 P-cores peg at `950–1000`, triggering SM8550 LMh throttling that crushes `d1` (`2803 -> 1651 -> 1401 -> 940 MHz`) and `d2` (`2956 -> 2092 -> 1843 -> 1363 MHz`), starving GPU utilization from `93%` down to `78%` — while 3 × `2016 MHz` A510 E-cores sit at `0,0,0` (`0%` busy) and `672 MHz`!
  - **Smoking Gun B (`frame_floor` Power Waste on Idle X3)**: `cpufreq-frame-x3-pct=100` unconditionally pins `d2` vote to `2956 MHz` during framing even when `cpu7` is `6.5–26%` busy, wasting LMh thermal/current headroom.
  - **Smoking Gun C (GPU DCVS Sawtooth)**: `80 ms` idle drop-to-floor (`L3 = 348 MHz / 6.07 GB/s / no ACV`) caused `118` GPU clock changes during the benchmark (including `31` changes in 4 seconds during a single CPU stall) and `8,048` changes over normal use, with no display-wait early wakeup (`[direct scanout] waits>=8ms=19144`).
  - **Kernel GPU Method Overhead**: Total kernel time across all Adreno740 methods over `118.27 s` was only `5.24 s` (`4.4%` of 1 core), confirming `NativeMetal-integration` (`20258a0`) is already well-optimized and should remain untouched for a clean A/B comparison.

## 2. Implementation Plan

### Work Package 1: XNU Edge Scheduler, P-Core Placement & Pmap Batching (`UniXNU-sheng/patches/xnu-12377/`)
1. `zzzzzzzzzzz-sheng-edge-matrix.patch`:
   - Restore `edge_config_defaults[PSET_AMP_P][PSET_AMP_E] = weighted_spill;` (stock Apple Silicon XNU default & `UniXNU-caihong` `310b029`).
   - Keep `E -> P` weighted stealing and all `sheng_edge_*` diagnostic counters intact.
2. `sheng-cpu-sched-ccidx.patch`:
   - Update `sheng_pick_p_cpu()` call threshold from `thread->sched_pri >= BASEPRI_FOREGROUND` to `thread->sched_pri >= BASEPRI_DEFAULT`, so `DEFAULT (31)` / `USER_INITIATED (37)` / `FOREGROUND (47)` game & app threads prefer `cpu7 (X3) -> cpu3..4 (A715) -> cpu5..6 (A710)`, while `UTILITY (20)` / `BACKGROUND (4)` keep preferring `A710 -> A715 -> X3`.
3. `sheng-pmap-remove-batch.patch` (+ register in `patches/xnu-12377/series`):
   - Enable XNU's existing `BATCH_SIZE = 128 * pt_attr_leaf_size(pt_attr)` bounded loop in `osfmk/arm/pmap/pmap.c` (`pmap_remove_options`), limiting preemption-disabled lock holds to 512 KiB (128 × 4 KiB pages) instead of full 2 MiB L2 twigs.

### Work Package 2: CPUFreq + DDR/LLCC/`ACV` + LMh-Friendly Governor (`UniXNU-sheng/package/CpuFreqProbe.cpp`)
1. Add SM8550 `ACV` perfmode BCM support (`BIT(3) = 8`, verified from `ShengGmuVotesSource.h` `perfmode=8, perfmode_kbps=16500000`) alongside `SH0` and `MC0`:
   - Lookup `ACV` in `initMemBcm()` (optional so existing host test fixtures stay backward-compatible).
   - Send up to 3 commands (`SH0`, `MC0`, `ACV`) in `applyMemBcmTier(tier)` (`tier=2`: `ACV=0x60000008`, `tier=1`: `0x60000000`, `tier=0`: `0x40000000`).
   - Fast TCS poll: up to `50 × IODelay(10)` (`500 us`) before falling back to `10 × IOSleep(1)` so RPMh votes complete in `<100 us` without holding `sm8550_apps_smmu_lock` across millisecond sleeps.
   - Tie `memTier = 2` to `framing` as well as CPU load (`framing || busy[2] >= 700 || busy[1] >= 700 || sumBusy >= 2400`).
   - Report `acv_vote=%u` in `kern.unixnu_cpufreq` `mem_bcm` line.
2. Tune governor responsiveness & LMh efficiency:
   - Margin `1.25x -> 1.50x` (`* 150 / 100000`), hispeed threshold `900 -> 700` (`70%`), fast 8 ms poll when `framing || boost || busy[1] >= 350 || busy[2] >= 350`.
   - Gate `framing` floor on domain activity (`busy[d] >= 150`) so idle X3/E-cores save thermal/LMh headroom.
   - Tune defaults: `framePct = 70` (A510 ready for spilled workers), `framePctP = 80`, `framePctPrime = 85` (still jumps immediately to `2956 MHz` at `>=70%` busy and `3187 MHz` boost at `>=85%` busy when thermally admitted).
3. Extend `UniXNU-sheng/package/tests/cpufreq_snapshot_host.cpp` and pass `check-cpufreq-snapshot-host.py` under ASan+UBSan `-Werror`.

### Work Package 3: GPU DCVS Anti-Sawtooth, Display-Wait Early Wakeup & Thermal Envelope (`UniXNU-sheng/package/GpuPowerProbe.cpp` + `UniXNU/drivers/GopFramebuffer/NativeLegacyDisplay.cpp`)
1. Export lock-free `sheng_gpu_note_display_wait(void)` from `GpuPowerProbe.cpp` and invoke it via `weak_import` in `NativeLegacyDisplay.cpp` when a direct-scanout swap first waits on a GPU fence (`!fenceSince`).
2. Replace `IOSleep(sleepMs)` in `gpuDcvsThread` with `waitForGpuDemand()` (`assert_wait_deadline` + `thread_block` with `2 ms` minimum counter integration window; boot-arg `gpu-dcvs-display-wake=0` kill-switch).
3. Upgrade `gpuDcvsThread` scaling policy (using stock SM8550 A740 OPP table `1..8`, `220..680 MHz`, never touching `AdrenoHfiExchange` with unverified HFI IDs):
   - Immediate top (`L8`, `680 MHz / 16.5 GB/s / ACV`) when `busy >= 45%` OR `displayBound` (display fence wait within `250 ms` and `active`) OR `touchEnd`.
   - Active floor `L6` (`550 MHz / 10.69 GB/s`) while GPU is active (`busy >= 3%` or ring/submit active), eliminating drops into `348 MHz / 6.07 GB/s` DDR starvation.
   - Anti-sawtooth hysteresis: `400 ms` idle timeout before dropping to `floor` (`L3`, `348 MHz`, overrideable via `gpu-dcvs-idle-ms`), and `8` low windows before stepping down 1 level while active.
   - Track GPU submit progress (`native_adreno_method_stats[21][0]`) alongside `CP_RB_RPTR != CP_RB_WPTR` so normal-priority `gRing1` (`gpu-preempt=2`) activity is always seen.
   - Smooth proportional GPU thermal headroom protection using `ThermalProbe` (`native_thermal_now[THERMAL_GROUP_GPU]`): full `680 MHz` below `82 °C`, proportional ramp `82–90 °C`, cooldown floor at `>= 90 °C` until `<= 82 °C` (`gpu-dcvs-max-c` / `gpu-dcvs-hyst-c` overrideable).

### Work Package 4: Live Telemetry Export (`UniXNU-sheng/package/BootDiagExport.c`)
- Append `[thermal]`, `[thermal lmh]`, `[edge]` (`steals` & `idle_beside_excess`), and GPU DCVS `disp_wake`/`disp_boost`/`therm_cap` counters to `kern.unixnu_disp_diag` for zero-reboot A/B verification over SSH.

## 3. Verification Gates
1. Host test suites (all with ASan+UBSan `-Werror`):
   - `python3 UniXNU-sheng/scripts/check-cpufreq-snapshot-host.py`
   - `python3 UniXNU-sheng/scripts/check-gpu-power-host.py`
   - `python3 UniXNU-sheng/scripts/check-native-adreno-scheduling.py`
   - `GopFramebuffer` host tests (`test_direct_pipeline_fsm`, `test_snapshot_pin`)
   - `thermal_host` & `BootDiagExport` compile check
2. Build combined release boot image **`cd85-sched-perf`**:
   - Reuse verified `10.32 GiB` `cd83c` UEFI firmware (`boot-bigwin-m60-12g-v2.img`, `ede749b4...`).
   - Mount IPSW OS DMG read-only at `/tmp/test-os-mnt-diag`, build `./unixnu build kernel payload --os macos-27`, detach DMG cleanly.
   - Pack `UniXNU/out/flash/boot-v4-payload.bigwin-cd85-sched-perf.img`.
3. Offline audit:
   - `bootimg-contents.py --payload`, verify `CDHash` in `owner-trust.bundle`, `objc_sync_imports=0`, `bare_blr=0`, verify `sheng_gpu_note_display_wait` and `sheng_edge_cross_type_steals` in `kernel.macho`, write `UniXNU/out/provenance/cd85-sched-perf.json`.
4. Hardware verification (requires explicit user consent for `fastboot boot`!):
   - 1T / 4T / 5T / 6T / 8T C pthread scaling benchmark (`8T` Mops & E-core utilization).
   - Live Cyberpunk 2077 benchmark (`1524×1016` & `1280×854` `FSR2 Performance`) comparing avg FPS, `p50`/`p95`/`p99` frame times, GPU busy%, CPU `d0/d1/d2` clocks, LMh throttling, `[thermal]`, `[edge]`, and `[gpu dcvs]` changes against `cd84-2077`.
