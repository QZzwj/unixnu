# Wave cd76-perf-w19 & cd77-perf-w20 Plan: Desktop Smoothness, WebKit/Settings Shader Caching, BC1–BC7 & Proactive UFS Swap

> **Approved Decisions (2026-11-30):**
> - **Swap Policy — Option A**: Keep `compressor_pool_multiplier = 1` (zero extra kernel VA) with proactive in-core swap watermark `vm_swap_high_pct = 60` (boot-arg clamped `30..90`, exposed via `sysctl vm.compressor.swap_high_pct`), urgent unthrottled Tier-0 swapout at `85%`, and `VM_swapout` throttle + `vm_swap_low_on_space()` + `CONFIG_FREEZE` `PROTECTION_CLASS_C` hardening.
> - **Release Cadence — Cadence 1 (Two-Step)**:
>   1. **`cd76-perf-w19` (Wave 1)**: Fast, low-risk stability + smoothness + swap release keeping `kRevision = "air-to-nir-v13"` (`308+` existing seeds valid).
>   2. **`cd77-perf-w20` (Wave 2)**: Upstream `nm04a` (`CP_SET_DRAW_STATE` PSO segments, `Pm4RingArena`, transactional `DrawBundle`, `OPT-NM1` GMEM FB-fetch `v4`, IB2-outlined GMEM tile body) + regenerated `v4` FC-harvested seeds (`System Settings` / `RenderBox` / `WebKit.GPU`).

---

## 1. Live Baseline & Root-Cause Evidence (`cd75-perf-w18`)

Captured read-only on `cd75-perf-w18` (`bootsessionuuid = 39A3E793-…`, 12 GiB `sheng`, 9.67 GiB XNU RAM, 197.8 GB free `Data` APFS):

1. **Active Desktop `WindowServer` CPU (`95.6%` total, `ws_main_thread = 80.7%` @ `94.7 FPS`)**:
   - `cd75` eliminated BO/submit overhead: **`1.00` WS submits/flip** (`100%` `Method 21`, `0` `Method 5`, `0 KiB` WS `dc cvac`, `262.7 us/sub` kernel = `2.5%` CPU), GPU **`26%` busy** at `level=8`.
   - Remaining ceiling is userspace `ws_main_thread` holding the CoreAnimation display lock while synchronously executing `[NMV2CommandBuffer commit]` + per-draw `objc_msgSend` descriptor packing (`emitStageBindless`) + per-draw FFI/PSO encoding.
2. **`Clash Verge` Blank UI Components (`104.4%` CPU in `com.apple.WebKit.GPU`)**:
   - Live probe (`0` crashes, `0` Metal errors, `0` unmapped formats) revealed `DispatchQueue_243: com.apple.coreanimation.pipelines` (serial) stalled **100% (`503/503` samples, >6–10 s)** compiling `MTLFunctionConstantValues`-specialized `CA::OGL` fragment shaders in `compile_air_entry_to_ir3`.
   - Seatbelt blocked `~/Library/Caches/org.unixnu.native-metal` (`0` writes); `com.apple.WebKit.GPU`'s writable Seatbelt cache path is `<_CS_DARWIN_USER_CACHE_DIR>/com.apple.WebKit.GPU/com.apple.metalfe`.
3. **`System Settings` Pane-Switch Icon Re-Render (`iconservicesagent` `1:28.47` cumulative CPU)**:
   - Seatbelt blocked both `~/Library/Caches/org.unixnu.native-metal` and `<_CS_DARWIN_USER_CACHE_DIR>/NativeAdrenoMetalV2-air-cache`; `iconservicesagent`'s writable path is `<_CS_DARWIN_USER_CACHE_DIR>/com.apple.iconservicesagent/com.apple.metal` (and `<_CS_DARWIN_USER_CACHE_DIR>/com.apple.metal`).
   - Existing `308` bundle seeds cover `fc=0` only; specialized `RenderBox`/`IconRendering`/`CoreUI` FC tuples miss and compile live on every ExtensionKit `.appex` pane switch.
4. **`Photos.app` `BC7` Rejections**:
   - `Photos` logged `newTextureWithDescriptor: -> nil (unmapped_fmt mtlFmt=152 [BC7_RGBAUnorm] 4080x240)` because desktop `BC1–BC7` formats (`130..135`, `140..143`, `150..153`) were not mapped.
5. **Why `vm.swapusage = 0.00M` (4-Layer XNU Audit)**:
   - **Layer A–C (Active & Writable)**: `vm_compressor_mode = 4` (`VM_PAGER_COMPRESSOR_WITH_SWAP`), `vm.swap_enabled = 1`, `vm.swapin_iotier_boost = 1` (`vm-swapin-io=1`), `com.apple.dynamic_pager` ran (`runs = 1, exit = 0`, clearing `compressor_store_stop_compaction = FALSE`), and `macos-vm-volume.patch` firmlinked `/System/Volumes/VM -> /private/var/vm` on writable `Data` APFS (`dev=16777219 ino=9396`, `197.8 GB` free; `O_NOFOLLOW_ANY` follows firmlinks). Modern XNU creates `swapfile0` lazily on first swapout, and live `cd75-perf-w18` sits at `325,145 / 616,800` logical compressed pages (`52.7%`, `362 MiB` physical @ `3.50:1`, `2.95 GiB` reclaimable file cache) — below the prior `85%` (`524,280`-page) threshold.
   - **3 Kernel Swap Defects Under Heavy Pressure**:
     1. `SWAPPER_NEEDS_TO_UNTHROTTLE()` (`AVAILABLE_NON_COMPRESSED_MEMORY < 0.2857 * AVAILABLE_MEMORY`) is mathematically unreachable with `vm_compression_limit=655360` on `9.67 GiB` RAM, pinning `VM_swapout` permanently in `VM_SWAPOUT_T2_PASSIVE` (`limit=4`, Tier-2 passive I/O) and blinding `vm_swap_low_on_space()` when `vm_num_swap_files == 0` after a creation failure.
     2. `c_current_seg_filled()` did not wake `c_compressor_swap_trigger` at the proactive watermark, waiting until `98%` (`nearing_limits`) during bursts.
     3. `vm_swapfile_preallocate()` issued `#if CONFIG_FREEZE` `VNOP_SETATTR(PROTECTION_CLASS_C)`, which plain macOS APFS rejects with `EINVAL (22)` unless `owner-dataprotect=1` emulates it.

---

## 2. Wave 1 (`cd76-perf-w19`): Implementation Tracks & Ownership

Strictly disjoint file ownership; `NativeMetal` (`feat/a740-bringup`) commit baton order **`1 -> 2 -> 3 -> 4`**; `kRevision = "air-to-nir-v13"` preserved; zero AI attribution; no remote pushes; no tablet reboot during build.

### Track 1 (`@kernel-base`): Proactive UFS Swap Hardening, Swap Stress Harness & Unified Kernel
- **Files**:
  - `docs/superpowers/plans/2026-11-30-cd76-cd77-smoothness-swap-plan.md`
  - `scripts/nm-perf/bench_swap_stress.py`
  - `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-jetsam-swap-policy.patch`
  - `UniXNU` unified `kernel.macho` (`--os macos-27`)
- **Changes**:
  - Keep `compressor_pool_multiplier = 1`; add `vm_swap_high_pct` boot-arg tunable (default `60`, clamped `30..90`, read-only `sysctl vm.compressor.swap_high_pct`) in `vm_compressor_incore_pool_high()`, plus `vm_compressor_incore_pool_urgent()` at `85%` (`92%` if `vm_swap_high_pct >= 85`).
  - Wake `c_compressor_swap_trigger` inside `c_current_seg_filled()` under `c_list_lock` whenever `VM_CONFIG_SWAP_IS_ACTIVE && !compressor_store_stop_compaction && !vm_swap_low_on_space() && vm_compressor_incore_pool_high()`.
  - Update `vm_swapout_thread_throttle_adjust()` (`XNU_TARGET_OS_OSX && __arm64__ && !ARM_LARGE_MEMORY`): promote to `VM_SWAPOUT_T0_PASSIVE` (`limit=6`, `TIER0`, passive) at `>= vm_swap_high_pct`, and unthrottled `VM_SWAPOUT_T0` (`limit=8`, `PASSIVE_IO=DISABLE`) at `>= urgent` or `vm_compressor_low_on_space()`.
  - Fix `vm_swap_low_on_space()` when `vm_num_swap_files == 0` to return `vm_swapfile_last_failed_to_create_ts > vm_swapfile_last_successful_create_ts`.
  - Guard `PROTECTION_CLASS_C` `VNOP_SETATTR` in `vm_swapfile_preallocate()` with `#if CONFIG_FREEZE && !XNU_TARGET_OS_OSX`.
  - Add bounded progressive swap stress harness `scripts/nm-perf/bench_swap_stress.py` (`256 MiB` steps up to `6.5 GiB`, ~`2.5:1` structured `xorshift64` non-SV pages, integrity verification + cold-touch P50/P95/P99 latency + `WindowServer` FPS + `memorystatus_level < 20` / `swapusage >= 2.5 GiB` safety breakers + `VM_swapfile_gc` post-`munmap` verification).
  - Verify `scripts/check-unixnu.py`, `tests/macos`, zero-fuzz patch apply, unified `kernel.macho` build (Method 21 + Wi-Fi + Swap policy + P15 `0 ___chkstk_darwin` + `Data UUID` preserved), and `bench_swap_stress.py --selftest`.

### Track 2 (`@air-compiler`, Baton #1): FC-Seed Precompile + Clean-Room Harvester + Runaway Compile Investigation
- **Files**: `NativeMetal/cpp/air-to-nir/`
- **Changes**:
  - Keep `kRevision = "air-to-nir-v13"`.
  - Add `--fc-manifest <json>` (and sibling `tools/fc_seed_manifest.json` auto-load) to `nm_air_precompile.cpp`, plus opt-in `NM_AIR_HARVEST_FC_LOG` miss logger in `air_to_nir_cabi.cpp` (numeric tuples only, zero PII).
  - Resolve the `com.apple.WebKit.GPU` `compile_air_entry_to_ir3` compile hotspot (`0x2656d8` / `0x3859d8` / `0x37dbfc` / `0x37f518` from `#249`) and cap/fix any runaway NIR/IR3 pass if safely bounded within `cd76`.
  - Verify `test_air_v6_unit` (ASan/UBSan), `test_air_cache`, and `-O3 -DNDEBUG -Werror`.

### Track 3 (`@rust-backend`, Baton #2): 14 Desktop `BC1–BC7` Formats in Schema, Layout & FFI
- **Files**: `NativeMetal/schema/`, `NativeMetal/rust/`
- **Changes**:
  - Add `NM_FMT_BC1_RGBA_UNORM (130)` through `NM_FMT_BC7_RGBA_UNORM_SRGB (153)` (4x4 non-UBWC block layouts: `8 B/blk` for BC1/BC4, `16 B/blk` for BC2/BC3/BC5/BC6H/BC7) across `resource_contract.h`, schema, `metal-plan/src/layout.rs`, and `native-metal-v2-ffi/src/lib.rs` (including `nm_v2_format_block_info`).
  - Verify `verify_schemas.py`, `RUSTFLAGS="-D warnings" cargo check`, and `cargo test --workspace --exclude runner-tablet`.

### Track 4 (`@pm4-guardband`, Baton #3): `BC1–BC7` Descriptors in `pm4-a740` + `cd76-perf-w19` Packaging
- **Files**: `NativeMetal/cpp/pm4-a740/`, `UniXNU/out/flash/boot-v4-payload.bigwin-cd76-perf-w19.img`
- **Changes**:
  - Wire all 14 `BC1–BC7` formats in `descriptors_a740.cpp`, `ubwc_a740.cpp`, and `emitter.cpp` with exact A740 `FMT6_*` codes, sRGB bit, swizzles, and 4x4 block pitch/height math; add `pm4_a740_test` coverage.
  - After `[cd76-kernel-ready]` and `[cd76-committed-4]`, package `boot-v4-payload.bigwin-cd76-perf-w19.img` and provenance JSON.

### Track 5 (`@objc-driver`, Baton #4): Seatbelt `com.apple.metalfe`/`com.apple.metal` Cache, Async WS `[cb commit]`, Inline Descriptor Pack, `BC1–BC7` Block Upload & `NMV2SharedTextureHandle`
- **Files**: `NativeMetal/objc/`
- **Changes**:
  - Update `nm_v2_air_cache_dir()` probe order: `<_CS_DARWIN_USER_CACHE_DIR>/<bundleID>/com.apple.metalfe/NativeAdrenoMetalV2` -> `<bundleID>/com.apple.metal/...` -> `com.apple.metal/...` -> `~/Library/Caches/org.unixnu.native-metal` + Tier 2.5 read-only fallback (`SANDBOX_CHECK_NO_REPORT`).
  - Decouple non-waiting `-[NMV2CommandBuffer commit]` from forced inline `ws_main_thread` execution (preserving FIFO ordering before inline `commitAndWaitUntilSubmitted` / scanout); inline C++ cached 64B descriptor fast path (`_cachedA740DescState == 2`) + pass-local bindless slice reuse.
  - Fix 4x4 block-row upload/readback/blit math for `BC1–BC7` and implement `IOSurfaceCreateMachPort`/`IOSurfaceLookupFromMachPort` `NMV2SharedTextureHandle`.
  - Verify `run_objc_tests.py`, `arm64e` `-O3 -Werror`, and `nm -u`.

### Track 6 (`@verifier` & `@kernel-base`): Full Pre-Boot Binary Audit & `HANDOFF.md` Checkpoint
- Verify FAT/kernel/`unixnu-wpa_supplicant`/`NGPUADD2`/`trustcache`/`codesign`/PAC jump tables (`Not run on hardware`), update `HANDOFF.md`, and await explicit user authorization before any `fastboot boot`.

---

## 3. Wave 2 (`cd77-perf-w20`): Upstream `nm04a` Adoption & `v4` FC-Harvested Seeds

Scheduled cleanly after `cd76-perf-w19` hardware validation & `NM_AIR_HARVEST_FC_LOG` capture:
1. Adopt upstream `UniXNU/NativeMetal` `nm04a` (`87877ed`) Pillar 2 + Pillar 3 (`CP_SET_DRAW_STATE` PSO segments, `Pm4RingArena`, transactional `DrawBundle`, `OPT-NM1` non-bindless GMEM FB-fetch `v4`, IB2-outlined GMEM tile body, unaligned GMEM/MSAA resolve guards) while keeping all local advantages (`Method 21` `160`-BO flex, slab-aware auto-split, SCCP cyclic FC-pruning, reflection C-ABI, `BC1–BC7`, Seatbelt cache).
2. Regenerate `v4` bundle seeds incorporating harvested `WebKit.GPU` + `System Settings` / `RenderBox` FC tuples via `--fc-manifest`.
3. Track orthogonal upstream `UniXNU-sheng` PRs (`#165` Wi-Fi TX drops, `#164` TouchDoze retry, `#162` Halo DAP audio, `#163` Focus Pen) independently from GPU/swap stability verification.

---

## 4. Hardware Acceptance Targets (`cd76-perf-w19` After User Fastboot Approval)

- **Proactive UFS Swap**: Under `bench_swap_stress.py`, `/System/Volumes/VM/swapfile0` creates cleanly at `>= 60%` in-core compressor (`~370k` pages), `vm.swapusage.used > 0`, `vm.swapin_iotier_grants > 0`, `0` bit errors across cold re-touch, `WindowServer` stays alive, `0` Jetsam kills, and `VM_swapfile_gc` reclaims post-`munmap`.
- **Desktop Smoothness**: Maintain or beat `cd75` microbenchmarks (`3K Blur <= 9.1 ms`, `720p Blend <= 15.7 ms`, `3K Fillrate >= 19.7 GPix/s`) and lower active desktop `ws_main_thread` CPU below `80.7%`.
- **App Compatibility & Caching**: `Clash Verge` UI renders promptly with persistent `com.apple.metalfe` `.nmir3` disk cache; `iconservicesagent` persists `.nmir3` under `com.apple.metal`; `Photos.app` logs `0` `BC7` `unmapped_fmt` rejections.
