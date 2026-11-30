# Plan: `cd77-perf-w20` (Audio + SM8550 CPU/IRQ/DVFS + `m2v` GPU/ObjC Scheduling) & `cd78-perf-w21` (Upstream `nm02–nm04a`)

Date: 2026-11-30
Target: Xiaomi Pad 6S Pro (`sheng`, SM8550, 12 GiB RAM), macOS 27.3 (`26C5035r`), `NativeMetal` default (`kRevision = "air-to-nir-v13"` on `cd77`; `v4` deferred to `cd78`).

## 1. Motivation & Live `cd76-perf-w19` Diagnosis
Live hardware profiling on `cd76-perf-w19` (`bootsessionuuid=5C70DD0C-8645-4008-A5AB-4262248E152B`) confirmed:
- `Clash Verge` UI restored (Mesa $O(N)$ `nir_opt_algebraic` `fp_class` invalidation) and 6.5 GiB encrypted UFS Swap Option A (`60%` trigger, `< 0.79 ms` P99 swap-in, `0/3,072` bit errors, `0` Jetsam kills) verified live.
- Remaining smoothness & audio gaps:
  1. **CPU/IRQ/DVFS scheduling**: `CPU0` (in-order Cortex-A510 LITTLE) ran at `61.0%` active (hottest core on the SoC) while `CPU7` (Cortex-X3 Prime) ran at only `24.2%` (coldest P-core), because: (a) `ArmCpu.cpp` hard-routes 100% of peripheral SPIs to `CPU0`; (b) `kern.sched_rt_avoid_cpu0 = 0`; (c) `PSET_AMP_P` (`cpu3..cpu7`) scans upward from `cpu3` instead of preferring `cpu7` (X3) for `FIXEDPRI`/`FG`; (d) `CpuFreqProbe.cpp` polls only `Method 5` (`native_adreno_method_stats[5][0] == 0` under `Method 21`), leaving the GPU frame floor 100% dead, polls at `16 ms` (`2×` 120 Hz frame), and skips single-core LUT rows (`((row >> 16) & 7) == 1`) even on single-core `domain 2` (X3); (e) `hw.perflevel{0,1}.l1{i,d}cachesize = 256` and `l2cachesize = 1024` (KiB reported as bytes).
  2. **Sandboxed shader cache & `MTLCompiler` `.reply` cache**: `nm_v2_canonicalize_cache_path()` fell back to `/var/folders/...` without `/private/` on `EPERM` + passed `NSFilePosixPermissions` (`chmod()`), leaving `0` `.nmir3` files in `WebKit.GPU` / `iconservicesagent` / `wallpaper.extension.aerials` while `m2v` wrote `11,718` files.
  3. **`WindowServer` & Live Resize/Drag**: Background shader compiles contend for P-cores; `WindowServer` lacks `m2v`'s Mach `THREAD_TIME_CONSTRAINT_POLICY` + `UL_UNFAIR_LOCK` turnstile donation + `RenderPassLayout` ivar fast-skip + `<= 2×` bucketed RT BO reuse; `pm4-a740` still replays 100% of 3K tiles without scissor-union clipping (`Turnip #306`) and emits FB-fetch barriers unconditionally (`Turnip #332` `OPT-B1`).
  4. **Audio & board hygiene**: Upstream `UniXNU-sheng#162` adds smooth 16-step `-51.0..0.0 dB` macOS volume curve + TPDF dither + 480-frame slew + per-connection direction ownership + fail-closed CS35L43 Halo / Dolby DAP runtime (Mode A works cleanly with zero extra stock blobs; Mode B activates when `SHENG_STOCK_AUDIO_MANIFEST` provides 10 SHA-256-pinned stock MIUI blobs), alongside `#164` (`TouchDoze.h` SPI retry) and `#165` (`WifiNet` TX drop errno propagation).

## 2. Wave `cd77-perf-w20` Scope (Approved: Audio Option A1 + Cadence B1)

### Track 1 — Kernel, Audio & SM8550 Scheduling (`@kernel-base`)
1. **Audio & Board PRs (`UniXNU-sheng`)**:
   - Integrate `UniXNU-sheng#162` (Mode A out-of-the-box: `-51.0..0.0 dB` curve, 480-frame slew, TPDF 16-bit dither, per-connection direction ownership, fail-closed `ShengCs35Halo` ready for Mode B; rebuilds `ShengAudio.driver` HAL with new CDHash in `trustcache`).
   - Integrate `UniXNU-sheng#164` (`TouchDoze.h` transient SPI failure retry) and `UniXNU-sheng#165` (`WifiNet.cpp` / `ShengEthernet.cpp` Linux->Darwin TX drop errno & output error stats, cleanly rebased on `f7931c90`).
   - Preserve the 9 local policy files under `UniXNU-sheng/scripts/policies/macos-27.3-26C5035r/` untouched.
2. **K1 — `CpuFreqProbe.cpp` / `BootLog.c` / `BootDiagExport.c`**:
   - Expand `native_adreno_method_stats[20][4]` -> `[22][4]` and sum `[5][0] + [19][0] + [21][0]` to restore the GPU frame floor on `Method 21`.
   - Tighten governor poll from `16 ms -> 8 ms` while `framing || boost` (`16 ms` when idle).
   - Raise P-domain (`d1`, `d2`) `framing` floor from `60% -> 80%`.
   - Allow `((row >> 16) & 7) == 1` on single-core domains (`kDomainCpus[d] == 1`, i.e., `d2` Cortex-X3 `3.19 GHz`), while preserving multi-core non-turbo cap on `d0`/`d1`.
3. **K2 — `ArmCpu.cpp` P-Core SPI IRQ Routing + `sched_rt_avoid_cpu0 = 1`**:
   - After SMP init (`ml_cpu_init_completed`), retarget peripheral SPIs off `CPU0` (A510) round-robin across online P-cores `cpu3..cpu6` (keeping `cpu7` X3 clean for `WindowServer`), with boot-arg `armcpu-spi-cpu=0` kill-switch.
   - Enable `sched_rt_avoid_cpu0 = 1` default (overridable via boot-arg).
4. **K3 — `zzyf-sheng-amp.patch` Cortex-X3 (`cpu7`) Preference**:
   - Bias `PSET_AMP_P` idle CPU selection for `FIXEDPRI` / `FG` (`WindowServer` `PRI 79` + foreground UI) to prefer `cpu7` (Cortex-X3) -> `cpu3..4` (A715) -> `cpu5..6` (A710).
5. **K4 — `ml_topology` L1/L2 Cache Byte Units**:
   - Fix `hw.perflevel{0,1}.l1{i,d}cachesize` / `l2cachesize` byte-unit reporting (`256`/`1024` -> real byte sizes).
6. **Rebuild unified `kernel.macho`** and verify P15 (`0 ___chkstk_darwin`), `Data UUID 9862D68A-DD4D-4E4D-B046-8CDF1A344830`, and all host test suites.

### Track 2 — `NativeMetal/cpp/pm4-a740/` (`@pm4-guardband`, Commit Baton #1)
- Turnip `#306` Scissor-Union GMEM Render-Area Clipping (strictly guarded on `Load` + valid scissors across all draws; never clips on `Clear`).
- Turnip `#332` `OPT-B1` Dynamic FB-Fetch Barrier Gating (`reads_fbfetch` only).

### Track 3 — `NativeMetal/rust/` (`@rust-backend`, Commit Baton #2)
- `<= 2×` size-bucketed RT/transient BO reuse in `OwnedBoCacheState` & `native-metal-v2-ffi` for live window resize, plus O(1) host-import hygiene.

### Track 4 — `NativeMetal/objc/` (`@objc-driver`, Commit Baton #3)
- **O1**: 1:1 `m2v` Seatbelt cache fix (`/var/ -> /private/var/` normalization, raw `mkdir(path, 0700)` + `access`, no `chmod`, sibling compound container probe, 1-line diag log).
- **O2**: SHA-256 atomic `MTLCompiler` `.reply` disk cache under `<cache_dir>/mtl-replies/` + Tier 2.5 RO fallback.
- **O3**: P-core isolation (`_deferredReleaseQueue` & `_ioSurfaceMaintQueue` at `QOS_CLASS_UTILITY`; bounded `<= 2` slot async compile queues).
- **O4**: `m2v` `PR #66`/`M4.7` Mach `THREAD_TIME_CONSTRAINT_POLICY` + `UL_UNFAIR_LOCK` turnstile donation + inline multi-segment WS submit when no waits/shadow exist.
- **O5**: `M4.7` Switch S5 `RenderPassLayout` ivar skip + `<= 2×` bucketed `_privateRtBoPool` + `PR #80`/`e14b5d0` CB lifecycle hygiene.

### Track 5 — Packaging & Independent Verification (`@pm4-guardband` -> `@verifier` -> `@kernel-base`)
- Package `UniXNU/out/flash/boot-v4-payload.bigwin-cd77-perf-w20.img` (`kRevision = "air-to-nir-v13"`, `308` `.nmir3` seeds, rebuilt `ShengAudio.driver` HAL + `unixnu-wpa_supplicant` + `libunixnu_music_bridge.dylib` + `NativeAdrenoMetal.bundle` all verified in `trustcache`).
- Independent `@verifier` host + binary/FAT/PAC/trustcache audit (`Not run on hardware`), followed by `HANDOFF.md` update and user approval before any `fastboot boot`.

## 3. Deferred to Wave `cd78-perf-w21` (Cadence B1)
- Upstream `NativeMetal` (`87877ed`) **`nm02–nm04a`** architectural port: GMEM `IB2` outlining, `OPT-NM1` in-GMEM `[[color(0)]]` FB-fetch (`NM_AIR_CACHE_FORMAT_VERSION` `3 -> 4`), `CP_SET_DRAW_STATE` pre-compiled PSO segments, `Pm4RingArena`, `DrawBundle` single-FFI/single-lock draw commit, `NO_RELOC_TABLES`, `16K` noCopy dedup & `256K` slabs, plus `OPT-NM2` VSC visibility binning and optional Mode B stock MIUI audio blob extraction.
