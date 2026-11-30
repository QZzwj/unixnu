# Wave cd74-perf-w17 Implementation Plan: WindowServer CPU Slimming, Photos HDR Reflection/sRGB, BO Slabs & Adreno740 Method 21

> **For agentic workers:** Executed across non-overlapping parallel tracks (`@kernel-base`, `@air-compiler`, `@rust-backend`, `@pm4-guardband`, `@objc-driver`, `@verifier`) with strict git commit baton ordering (`1 -> 2 -> 3 -> 4`) on `NativeMetal` (`feat/a740-bringup`) and zero AI attribution.

**Goal:** Eliminate `Photos.app` HDR Gain Map crash (`CIKernelReflection::consolidate` NULL dereference) & browsing stutter (`MTLPixelFormatR8Unorm_sRGB` / `RG8Unorm_sRGB` `fmt=0` descriptor pack failures), eliminate 100% of `WindowServer` `>40`-BO `Method 5` legacy submit fallbacks (and `last_cleaned_cpu_tag` wipeouts) via `Adreno740` variable-packed `Method 21` (`NativeAdrenoAbiSubmitManifestFlex`), and slash `WindowServer` userspace CPU & BO syscall churn via Rust/PM4/ObjC hot-path slimming, coalesced completion waiting, and `2 MiB` shader + `4 MiB` small-buffer BO slabs.

**Architecture:** Three coordinated modules delivered in one unified boot image (`cd74-perf-w17`):
- **Module A (`Photos.app` HDR & Browsing Smoothness)**: On-demand `nm_air_metallib_inspect_reflection(...)` C-ABI (`kRevision = air-to-nir-v13` preserved) + ObjC `MTLRenderPipelineReflection` / `MTLComputePipelineReflection` / `MTLArgument` / `MTLStructType` hierarchy; end-to-end `NM_FMT_R8_UNORM_SRGB (11)` & `NM_FMT_RG8_UNORM_SRGB (31)` wiring across schema, FFI, `pm4-a740`, and ObjC texture creation validation + log throttling.
- **Module B (`Adreno740` `Method 21` + Pass-Boundary Auto-Split + BO Slabs)**: Inband `<= 4,080 B` variable-packed `NativeAdrenoAbiSubmitManifestFlex` (`48 B` header + `1..32` IBs + `0..160` `24 B` `HasCpuTags` accesses, `buffer_count + access_count <= 168`) raising manifest capacity `4x` (`40 -> 160` BOs) with zero OOL VM overhead, paired with userspace pass-boundary auto-split, `2 MiB` shader-binary bump slab, and `4 MiB` small-buffer (`<= 64 KiB`) suballocator.
- **Module C (`WindowServer` Userspace CPU & Syscall Slimming)**: Single-walk `FastU64BuildHasher` `ResourceRegistry` / unified Stage A+C lease tracking / pooled `FreezeScratch` in Rust `metal-plan` & FFI; O(1) inline hash-table BO-ref dedup & stack-allocated draw/const buffers in `pm4-a740`; lazy `_waitCond`, coalesced per-device completion waiter, off-main-thread `IOSurface` `BO_FREE`, rate-limited `IOSurfaceSetPurgeable`, and `384`-entry / `576 MiB` / `15s` `WindowServer` idle `IOSurface` cache in ObjC.

---

## Live Profiling Evidence (`cd73-perf-w16`, `9E9783A5-…`)

1. **`Photos.app` HDR Gain Map `SIGSEGV`**: `+[CIColorKernel kernelWithString:]` (`NUHDRApplyGainMapFilter`) hit NULL dereference at `CIKernelReflection::consolidate + 184` because all 4 ObjC pipeline/function reflection entry points returned `nil`.
2. **`Photos.app` Browsing Stutter (`341x`)**: `MTLPixelFormatR8Unorm_sRGB (11)` / `RG8Unorm_sRGB (31)` mapped to `NM_FMT_NONE (0)` without creation-time rejection, failing `_packA740Descriptor:` (`4080x240 stride=4096`) and spamming `os_log` on every draw.
3. **`WindowServer` `97.9%` CPU (`43.5 FPS`, GPU `23%` busy, `85%` userspace)**:
   - `+227` `Method 5` legacy submits in `5.22s` (`43.5/s == 1.0/flip`) because multi-window composite CBs touched `>40` (`~110`) imported `IOSurface`s, exceeding `Method 19`'s `40`-BO cap and wiping `last_cleaned_cpu_tag = 0` (`sskip = +0`).
   - `+700` `WAIT_FENCE` syscalls (`134/s`) from per-CB `dispatch_async` + `+62` `BO_MAP`/`BO_FREE` pairs (`11.9/s`) from `384 MiB`/`5s` `IOSurface` cache evictions, plus 6x `BTreeMap` lease walks, `SipHash`/heap churn in `freeze_to_batch_inprocess`, and O(C x B) linear BO-ref scans in `pm4-a740`.

---

## Task Breakdown & Ownership

### Task 1: `Adreno740` `Method 21` (`NativeAdrenoAbiSubmitManifestFlex`) & Unified Kernel Rebuild (`@kernel-base`)
- **Files**:
  - Modify: `UniXNU/drivers/Adreno740/NativeAdrenoABI.h`
  - Modify: `UniXNU/drivers/Adreno740/NativeAdrenoVm.h`
  - Modify: `UniXNU/drivers/Adreno740/NativeAdrenoVm.cpp`
  - Modify: `UniXNU/drivers/Adreno740/NativeAdrenoUserClient.h`
  - Modify: `UniXNU/drivers/Adreno740/NativeAdrenoUserClient.cpp`
  - Modify: `UniXNU/drivers/Adreno740/NativeAdrenoPublish.cpp`
  - Modify: `UniXNU/drivers/Adreno740/tests/test_obs3_manifest.cpp`
  - Modify: `UniXNU` (`drivers/Adreno740` submodule pointer for kernel build)
- **Steps**:
  - [ ] Define `NativeAdrenoMethodSubmitManifestFlex = 21`, `NativeAdrenoParamsSubmitManifestFlex = 64`, `NativeAdrenoAbiMaxManifestFlexBuffers = 32`, `NativeAdrenoAbiMaxManifestFlexAccesses = 160`, `NativeAdrenoAbiMaxManifestFlexEntries = 168`, `NativeAdrenoAbiMaxManifestFlexWireBytes = 4080`, and `48 B` `NativeAdrenoAbiSubmitManifestFlexHdr` with static assertions.
  - [ ] Raise `NativeAdrenoSubmitManifest::entries` capacity and `obs3MergeEntry`/`obs3AuditSubmit` bounds to `160` (`memset`/`memcpy` only — zero stack temporaries, `0 ___chkstk_darwin`).
  - [ ] Implement `NativeAdrenoUserClient::submitManifestFlex(const void *input, size_t input_size, ...)` validating exact `48 + 24 * (buffer_count + access_count) == input_size`, bounds (`1..32` IBs, `0..160` accesses, sum `<= 168`), `reserved == 0`, and `manifest_flags`; wire `dispatch()` and `AGXDeviceUserClient::externalMethod` (`kIOUCVariableStructureSize`).
  - [ ] Add ASan+UBSan `-Werror` host tests in `test_obs3_manifest.cpp` covering `120`-BO `HasCpuTags` `Method 21` submit + seed-skip (`sskip > 0`, `last_cleaned_cpu_tag` preserved across composite frames), boundary `32+136=168` / `8+160=168`, and malformed length/overflow rejections; run full `Adreno740` host test suite.
  - [ ] Commit on `UniXNU/drivers/Adreno740` (`local/owned-map-on-18384cb`), rebuild `kernel.macho` (`./unixnu build kernel --os macos-27`), audit `0 ___chkstk_darwin`, and broadcast `[kernel-ready]`.

### Task 2: On-Demand AIR Metadata Reflection (`@air-compiler`, Baton #1)
- **Files**: `NativeMetal/cpp/air-to-nir/`
- **Steps**:
  - [ ] Implement `nm_air_metallib_inspect_reflection` / `nm_air_free_inspected_reflection` parsing active + unused arguments, types, alignments, textures, and recursive struct/array/pointer members while keeping `kRevision = air-to-nir-v13`.
  - [ ] Verify with `test_air_v6_unit` (ASan+UBSan, `-Werror`) + release `-O3 -DNDEBUG -Werror` compile, then commit Baton #1.

### Task 3: Schema `sRGB`, Rust Hot-Path Slimming, `Method 21` Client & BO Slabs (`@rust-backend`, Baton #2)
- **Files**: `NativeMetal/schema/`, `NativeMetal/rust/`
- **Steps**:
  - [ ] Add `NM_FMT_R8_UNORM_SRGB = 11` & `NM_FMT_RG8_UNORM_SRGB = 31` and map in FFI.
  - [ ] Replace `BTreeMap`/`SipHash` hot structures with `FastU64BuildHasher` `HashMap`, O(1) `resident_bytes`, flat pooled lease `Vec`, inline 2-slot `last_use_fences`, unified Stage A+C lease walk, and pooled `FreezeScratch`.
  - [ ] Wire `Method 21` (`SubmitManifestFlex`, 160 accesses) + `nm_v2_device_max_manifest_accesses` FFI + `2 MiB` shader bump slab + `4 MiB` small-buffer (`<= 64 KiB`) suballocator.
  - [ ] Verify `verify_schemas.py` + `cargo check -D warnings` + `cargo test --workspace --exclude runner-tablet`, then commit Baton #2.

### Task 4: `pm4-a740` `sRGB`, O(1) BO-Ref Hash Dedup & Stack Buffers (`@pm4-guardband`, Baton #3)
- **Files**: `NativeMetal/cpp/pm4-a740/`
- **Steps**:
  - [ ] Wire `R8_UNORM_SRGB` & `RG8_UNORM_SRGB` in format tables; replace linear BO-ref scans with fixed inline open-addressed hash table; pre-reserve `IbWriter` vectors and use stack arrays for viewport/const/fill packets; skip redundant in-process batch checksum re-verify.
  - [ ] Verify `pm4_a740_test` & `compiler_shim_test` (ASan+UBSan, `-Werror`), then commit Baton #3.

### Task 5: ObjC Pipeline Reflection, Coalesced Completion Waiter & `IOSurface` Cache Tuning (`@objc-driver`, Baton #4)
- **Files**: `NativeMetal/objc/`
- **Steps**:
  - [ ] Implement `NMV2RenderPipelineReflection` / `NMV2ComputePipelineReflection` + `NMV2Argument` / `NMV2StructType` hierarchy across all 4 reflection entry points (cache hit & miss).
  - [ ] Reject `fmt == NM_FMT_NONE` at texture creation, log `mtlFmt=%lu` throttled once per texture, lazy-init `_waitCond`, add coalesced per-device completion waiter + batched deferred release, offload evicted `IOSurface` `BO_FREE`, raise `WindowServer` cache to `384` / `576 MiB` / `15s` TTL, and auto-split at pass boundaries against `nm_v2_device_max_manifest_accesses`.
  - [ ] Verify `run_objc_tests.py` + `arm64e` Mach-O hygiene, then commit Baton #4.

### Task 6: Package `cd74-perf-w17`, Independent Pre-Boot Audit & `HANDOFF.md` (`@pm4-guardband` -> `@verifier` -> `@kernel-base`)
- **Steps**:
  - [ ] Package `UniXNU/out/flash/boot-v4-payload.bigwin-cd74-perf-w17.img` + provenance with new `Method 21` `kernel.macho` and `NativeMetal` Baton #4 `HEAD`.
  - [ ] Run independent `@verifier` host + binary/FAT/`NGPUADD2`/`trustcache` (kernel + `NativeAdrenoMetal` + `MusicBridge`)/PAC jump-table audit (`Not run on hardware`).
  - [ ] Record complete diagnosis, commits, and `cd74-perf-w17` audit in `HANDOFF.md`.
