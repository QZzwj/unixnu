# Plan: `cd78-perf-w21` — Window-Drag Smoothness (`Adreno740` `g.lock`/VM Fast-Path, Display Pacing, XNU `K3b` Cortex-X3, `NativeMetal` `nm02–nm04a` + ObjC Fixes)

Date: 2026-11-30  
Target hardware: Xiaomi Pad 6S Pro (`sheng`, SM8550, 12 GiB RAM, `3048x2032 @ 120 Hz`), macOS 27.3 (`26C5035r`).  
Baseline: `cd77-perf-w20` (`2574ee8a…`, unified kernel `a98bc18d…`, `NativeMetal` `5f85ee60`, On hardware).

## 1. Live Problem Statement & Root Causes (`cd77-perf-w20` Evidence)

Live read-only diagnostics (`UniXNU/out/boot-logs/cd77-perf-w20-20261130/07-window-drag-diag.log`, `05-gemini-cpu-profile.log`, `06-clash-ui-missing.log`) plus user live observation (**Reduce Transparency did NOT noticeably improve drag stutter**) pinpointed four compounding bottlenecks during 120 Hz window dragging (`56.9 FPS`, `[mfb lag] bin0 = 8.0%`, `lag >= +2 = 54.0%`, `held = 99.8% @ 4.66 ms/held`, GPU pinned at max `level=8 = 680 MHz` with only `32%` busy):

1. **`Adreno740` single global `g.lock` serialization & `BO_MAP`/`BO_FREE`/`BO_IMPORT` latency**:
   - `Method 3` (`BO_MAP`) averaged `557–1,385 us/call` (`11.37 s` whole session; `1.17 s` for `+844` calls in `05->06`) and `Method 4` (`BO_FREE`) averaged `269–448 us/call` (`3.72 s` whole session), all holding `g.lock` (`NativeAdrenoPublish.cpp:1036, 1192`), stalling `WindowServer`'s `Method 21` submits and `fencePass()` display IRQ wakeups.
   - `Method 16` (`BO_IMPORT`) runs `importTask()` (`IOMemoryDescriptor::withAddressRange` + `prepare()` page wiring + physical segment walk) **inside `g.lock`** and bypasses `Tally` (`method_stats[16]` reads `0`).
   - `Method 4` (`BO_FREE`) bails out of `releaseSystemInto()` on `imported_` (`NativeAdrenoMemory.cpp:512`), unwiring and releasing imported `IOSurface` descriptors **inside `g.lock`**.
   - `NativeAdrenoVm::exclusivePages()` (`NativeAdrenoVm.cpp:340-346`) always returns `false` whenever RO (`coherent=1`) and RW (`coherent=0`) imports coexist in the same VM, triggering an $O(S \log S)$ `NativeAdrenoPhysicalIndex` sort + full scan of every other-class import's spans inside `preflight()` (`:323-332`), plus a duplicate `NativeAdrenoMemory::ownsAnyPage()` scan (`:323` & `:940`).
   - `fencePass()` acquires `g.lock` (`NativeAdrenoPublish.cpp:311`) before `checkDisplayWatch(false)` (`NativeAdrenoSubmit.cpp:1430`), delaying display flip wakeups behind any in-flight `BO_MAP`/`BO_FREE`/`BO_IMPORT`.
2. **Display scanout pacing & VBL quantization**:
   - `ca-free-wakeup=1` (already implemented in `NativeAdrenoMetalV2.mm:315-393`) was dropped in `UniXNU-sheng` `c51842b7`, snapping any `8.5–12 ms` drag frame to the next fixed `8.33 ms` VBL (`16.67 ms` -> `60 Hz`, matching `56.9 FPS`).
   - `fenceTimer->setTimeoutUS(2000)` (`NativeLegacyDisplay.cpp:1004`) fires intermediate fallback polls whenever GPU wait exceeds `2 ms` (`tfb = 12,684` alongside `irq = 29,495 / held = 30,519`).
3. **XNU Scheduler `K3b` & `CpuFreqProbe` Cortex-X3 (`CPU7`) underutilization**:
   - During active drag (`#307`), `CPU7` (Cortex-X3 `3.19 GHz`) sat **`77.7%` idle** (`22.3%` active) while Gold cores saturated (`CPU3=53.3%`, `CPU4=44.4%`, `CPU5=44.4%`).
   - `sched_prim.c:5159-5162` (`case PROCESSOR_RUNNING/DISPATCHING:`) fast-tracks RT threads (`WindowServer` `PRI 79R`) back onto `last_processor` (`cpu3..5`) without checking whether `CPU7` is idle.
   - `sched_prim.c:5222, 5237` (`preferred_idle_map` / `non_avoided_idle_map`) round-robins non-RT FG/UI threads across `PSET_AMP_P` and returns before reaching `sheng_pick_p_cpu()` at `:5251`.
   - `CpuFreqProbe.cpp:228-238` `hidActivity()` ignores USB/BT mice and programmatic drags, leaving `d2` (Cortex-X3) at the `80%` (`~2.55 GHz`) framing floor instead of `100%` (`3.19 GHz`).
4. **`NativeMetal` GPU/PM4/Rust/ObjC overhead**:
   - Missing upstream `nm02–nm04a` (`0f46e9e`, `7d113aa`, `9cc52ae`): `OPT-NM1` in-GMEM `SB6_FS_TEX` FB-fetch (`~4–10 ms` translucent drag GPU win), `IB2` GMEM outlining (`~8.7×` smaller 3K IB1), `CP_SET_DRAW_STATE` PSO segments, `Pm4RingArena`, `DrawBundle` single-FFI, `NO_RELOC_TABLES`, `16K NMV2NoCopyImportRoot` dedup, `immutable-RO noCopy`, `64K..2M` UBWC4-capable BO pool, and default inline WS `-commit`.
   - ObjC drag churn: `NMV2IoSurfaceRoot` evicts `Volatile` / RW view-format-changed surfaces, `_presentQueue` runs at `PRI 47T` (inverting `PRI 79R` WS threads), and `noCopy` `BO_FREE` runs synchronously on completion/present.

## 2. Two-Track Architecture (`cd78-perf-w21`)

### Track A — Kernel / Display / SoC (`@kernel-base`, zero overlap with `NativeMetal/`)
1. **`UniXNU/drivers/Adreno740`** (`local/owned-map-on-18384cb`):
   - **A1 Outside-`g.lock` `Method 16` (`BO_IMPORT`)**: Prepare `IOMemoryDescriptor::withAddressRange` + `prepare()` page wiring + physical span extraction into a `NativeAdrenoPreparedImport` carrier before taking `g.lock` (exact mirror of `prepareSystem()`); adopt under `g.lock`, discard outside `g.lock` on failure; record `Method 16` in `native_adreno_method_stats[16]` safely without ABI breakage.
   - **A2 Outside-`g.lock` imported `Method 4` (`BO_FREE`)**: Extend `NativeAdrenoSystemPages` / `releaseSystemInto()` to detach `imported_` (`IOMemoryDescriptor *`) strictly **after** SMMU unmap + TLB invalidation + `device_references_ == 0` check inside `g.lock`, then call `imported_->complete()` + `imported_->release()` strictly after `IOLockUnlock(g.lock)`.
   - **A3 `NativeAdrenoVm` mixed RO/RW import fast-path**: Replace the $O(\text{all other-class spans} \times \log S)$ `preflight()` full-VM scan when RO & RW imports coexist with an $O(P)$ lookup against `phys_index_` (when not degraded, tracking per-slot alias class) + eliminate the duplicate `NativeAdrenoMemory::ownsAnyPage()` pass (`map()` computes once and passes down to `exclusivePages()`/`preflight()`/`trackImportedMap()`), preserving 100% cache-attribute alias safety across regions and classes.
   - **A4 Lock-free `displayWatch` GPU-done wake**: Sample the lock-free hardware ring fence progress before taking `g.lock` in `fencePass()` (and via `native_adreno_gpu_interrupt()` -> lock-free check when `gDisplayWatch.armed`) so concurrent `BO_MAP`/`BO_FREE`/`BO_IMPORT` never delays ready display flip wakeups.
   - **A5 Verification**: Full `Adreno740` host ASan/UBSan test suite + new unit tests covering outside-lock `importTask`, outside-lock imported `releaseSystemInto`, mixed RO/RW `exclusivePages`/alias conflict detection, and lock-free `displayWatch` wake.
2. **`UniXNU/drivers/GopFramebuffer` & `UniXNU-sheng/board.toml`**:
   - **A6 Re-enable `ca-free-wakeup=1`** in `UniXNU-sheng/board.toml` (`macos-27.3` `kernel_args`), verifying final payload `cmdline <= 994 B`.
   - **A7 `GopFramebuffer` `fenceTimer` & `retireSwap()` audit**: Tune `fenceTimer` fallback interval cleanly (given lock-free IRQ wake) to cut spurious 2 ms `tfb` wakes; audit early `retireSwap()` on 3-slot `directSlots` and only enable if mathematically tear-/corruption-free (otherwise leave post-`CTL_FLUSH` retirement intact and document proof).
3. **`UniXNU-sheng` XNU Scheduler `K3b` & `CpuFreqProbe`**:
   - **A8 `patches/xnu-12377/sheng-cpu-sched-ccidx.patch` (`osfmk/kern/sched_prim.c`)**:
     - In `choose_processor()` `case PROCESSOR_RUNNING:` / `case PROCESSOR_DISPATCHING:`: for RT threads on `PSET_AMP_P` with hint `cpu != 7`, reject fast-track when `bit_test(idle_map, 7)` is set so `WindowServer` `PRI 79R` threads immediately take idle `CPU7` (Cortex-X3).
     - In `choose_processor()` `preferred_idle_map` (`:5222`) & `non_avoided_idle_map` (`:5236`): route `PSET_AMP_P` through `sheng_pick_p_cpu(map, thread->sched_pri >= BASEPRI_FOREGROUND)` instead of raw `lsb_next()` round-robin.
   - **A9 `package/CpuFreqProbe.cpp`**: Lift `d2` (Cortex-X3) `framing` floor to `100%` (`3.19 GHz`) during active interactive framing (covering USB/BT mice, trackpad, touch, and programmatic drags without waiting for `CPU7` busy-ramp).
   - **A10 Kernel build & verification**: Run `UniXNU-sheng` + `UniXNU` host tests, rebuild unified `kernel.macho` (`./unixnu build kernel --os macos-27`), verify `0 ___chkstk_darwin`, `__DATA <= 0x284000`, `Data UUID`, and all prior features (`Method 21`, Wi-Fi, Swap `60%`, Audio `#162`, K1–K4 + K3b, new `Adreno740` symbols).

### Track B — `NativeMetal/` Sequential Port (`nm02–nm04a` + ObjC Drag Fixes)
1. **Stage 1 (`@air-compiler`)**: Port `OPT-NM1` `SB6_FS_TEX` FB-fetch lowering & `kRevision` bump into `cpp/air-to-nir/`, preserving SCCP cyclic FC pruning, reflection, `--fc-manifest`, exact-math default, visible-fn sibling resolution, and `TYPE_OPAQUE_POINTER` guard.
2. **Stage 2 (`@pm4-guardband`)**: Port `nm02` (`IB2` GMEM outlining), `nm03` (`OPT-NM1` GMEM FB-fetch + persistent GMEM CCU), and `nm04a` (unaligned preload/resolve guard, `CP_SET_DRAW_STATE` PSO segments, `NO_RELOC_TABLES`) into `cpp/pm4-a740/`, preserving `R8/RG8_sRGB`, `BC1–BC7`, Turnip `#306` scissor-union clipping, and `#332` `OPT-B1`.
3. **Stage 3 (`@rust-backend`)**: Port `nm02–nm04a` (`IB2`, coherent RO manifest filter, `OPT-NM1`, `256K` slabs, `Pm4RingArena`, `NO_RELOC_TABLES`, `DrawBundle`, SDS PSO cache, `64K..2M` BO pool, `immutable-RO noCopy`) into `rust/` + `NativeMetalV2FFI.h`, preserving **`Method 21` `SubmitManifestFlex` (160-BO)**, `BC1–BC7`, `R8/RG8_sRGB`, `Copy` `PlannedOp`/`plan_pool`, and `<=2×` BO bucket cache.
4. **Stage 4 (`@objc-driver`)**: Port `nm02–nm04a` into `NativeAdrenoMetalV2.mm` (default inline WS `-commit` w/ `NM_V2_DISABLE_INLINE_COMMIT=1`, `OPT-NM1`, `16K NMV2NoCopyImportRoot` dedup, `DrawBundle`, SDS PSO segments, `immutable-RO noCopy`, `64K..2M` UBWC4-capable BO pool) + 3 ObjC drag fixes (`AdrenoMetal@5b71562` `IOSurface` grace-window, `PRI 79R` `_presentQueue` in WS, bounded async `_deferredReleaseQueue` for `noCopy` `BO_FREE`), preserving O1–O5, reflection, and `BC1–BC7`.

## 3. Packaging, Verification & Acceptance Criteria
- **Stage 5 (`@pm4-guardband`)**: Build `cd78-perf-w21` payload & `boot-v4-payload.bigwin-cd78-perf-w21.img` with the new unified kernel + `NativeMetal`, verifying `cmdline <= 994 B`, `trustcache`, `ShengAudio.driver`, `unixnu-wpa_supplicant`, `libunixnu_music_bridge.dylib`.
- **Stage 6 (`@verifier`)**: Independent pre-boot deep audit (host test logs, disassembly/symbols, PAC `__text`, CDHash/`trustcache`, `Data UUID`, `0` AI attribution, `0` leaked secrets).
- **Stage 7 (`@kernel-base`)**: Update `HANDOFF.md` (`Not run on hardware`) and wait for explicit user approval before any `fastboot boot`.
- **On-hardware acceptance targets** (after user-approved boot):
  - Window drag (`07-window-drag-diag` protocol): `56.9 FPS -> >= 90–115 FPS`, `[mfb lag] bin0` `8% -> >= 70%`, `lag >= +2` `54% -> < 10%`, `Method 3`+`Method 4` drag stall slashed by `>= 5×`, `CPU7` (Cortex-X3) actively hosting `WindowServer` main `PRI 79R` thread at `3.19 GHz`, `10/10` correctness harnesses green, `0` crashes/visual corruption.
