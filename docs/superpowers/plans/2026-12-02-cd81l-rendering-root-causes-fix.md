# `cd81l-perf-w24` Root-Cause Forensics & Fix Plan (`NativeMetal-integration`)

Date: 2026-12-02  
Target branch: `NativeMetal-integration` (`local/integration-20261201`, currently at `39f82ad` = `cd81k`)  
Target boot image: `cd81l-perf-w24` (reusing verified `cd78` kernel `8c69e89f…` and Data seed `39f9ad3f…`)

---

## 1. Upstream Deduplication Check (2026-12-02)

Checked before authoring any code changes per `CLAUDE.md`:
- `UniXNU/NativeMetal`: fetched `upstream/feat/a740-bringup` (`87877ed`), `upstream/main` (`77b135c`), and searched all PRs (`#1`–`#60`, incl. `#19` and `#30`) with `git log --all -S` and `gh search prs --owner UniXNU` for `nir_lower_indirect_derefs`, `VTMTSComputeFunction`, `SP_CS_NDRANGE_7`, `maxTotalThreadsPerThreadgroup`, `close_current_segment`, `has_stencil_plane`, and `_smallSlab`.
- `UniXNU/LLM-Docs`: fetched and fast-forwarded `main` (`41d2ec4..7c08b71`), checked `native-metal/` and `m2v/` docs and PRs `#1`–`#8`.
- `steelbrain/metal2vulkan`: searched PRs for all above keywords — zero matches.
- **Findings**:
  1. **IB1 segment/batch-close CCU + Blit Cache + UCHE clean (`e7ad916`, local #63)** and **no-stencil-plane guard + `_noCopyRoot`/`_smallSlab` root-token tracking (`93a2c04`, local #64, crediting `UniXNU/NativeMetal#19`)**: already authored and hardware-verified in downstream `NativeMetal/` (`cd80c`/`cd80d`), but **omitted from `NativeMetal-integration`** because `docs/superpowers/plans/2026-12-01-nm-upstream-local-progress.md:111` skipped local items `#63` and `#64` assuming unmerged upstream PR `#19` covered them.
  2. **`air-to-nir` indirect `nir_var_function_temp` array loop unrolling + `nir_lower_indirect_derefs_to_if_else_trees` lowering** (eliminating Adreno 740 `mov.u32u32 r_full, r<a0.x + K>` -> `hr` merged-register latency hazard in `VTMTSComputeFunction`, `VTMTSComputeComposite`, and `RenderBox` `uber_fragment`): **查过，没有**（checked `UniXNU/*`, `LLM-Docs`, `steelbrain/metal2vulkan`, and Mesa `ir3_delay.c` / `ir3_nir.c`).
  3. **Hardware non-uniform `dispatchThreads:threadsPerThreadgroup:` via `SP_CS_NDRANGE_1/3/5` + `SP_CS_NDRANGE_7` (`tu_dispatch_unaligned`) and barrier-aware `maxTotalThreadsPerThreadgroup` (`max_waves * subgroup_size`)**: **查过，没有** in `UniXNU/*` / `metal2vulkan`; hardware register programming follows Mesa Turnip `tu_cmd_buffer.cc:9986-10004` and `ir3.c:286-299`.

---

## 2. Exact Root Causes & Quantitative Proofs

### Root Cause A — Missing IB1 Segment / Batch-Close Cache Clean (`e7ad916`) & Missing Root-Token / Stencil Guards (`93a2c04`) in `NativeMetal-integration`

1. **Exact hardware mechanism**:
   - In `NativeMetal-integration/cpp/pm4-a740/src/ib_writer.cpp:154-168, 1173`, `IbWriter::finish()` calls `close_current_segment(false)` — emitting **zero** cache flush or wait at command-buffer end — while mid-batch `close_current_segment(true)` emits only `CP_WAIT_MEM_WRITES` + `CP_WAIT_FOR_IDLE` (without `CCU_CLEAN_COLOR`, `CCU_CLEAN_DEPTH`, `CCU_RESOLVE_CLEAN`, or `CACHE_FLUSH7`).
   - Immediately after `IB1` returns to the ring, `UniXNU/drivers/Adreno740/NativeAdrenoRing.cpp` (`tests/test_ring.cpp:99`, `ring[19..22]`) emits `CACHE_CLEAN` (`0x31`) + **`CCU_INVALIDATE_DEPTH` (`0x18`) + `CCU_INVALIDATE_COLOR` (`0x19`)**, and the next segment's `ensure_a740_3d_static_init()` emits `CCU_INVALIDATE_COLOR`, `CCU_INVALIDATE_DEPTH`, and `CACHE_INVALIDATE7` (`0x33`, UCHE invalidate).
   - On Adreno 740 (`a7xx_gen2`), Mesa Turnip (`tu_cmd_buffer.cc:369-372, 10290-10305`) documents two hard rules:
     1. Invalidating CCU while it still holds dirty color/depth/blit-resolve lines permanently discards those lines before they reach DDR.
     2. Flushing dirty UCHE lines written by `stib` / UAV / SSBO stores on A740 requires `CACHE_FLUSH7` (`0x32`) + `CP_WAIT_MEM_WRITES` + `CP_WAIT_FOR_IDLE` prior to `CACHE_INVALIDATE7`.
2. **Simultaneously explains all three non-shader visual/pixel corruptions on `cd81i`–`cd81k` (all absent on downstream `cd80c`/`cd80d` which included `e7ad916` + `93a2c04`)**:
   - **`vt_transfer` (`420f -> BGRA`) "unwritten" `(0, 0, 0, 255)` cache lines (`28,856` px, non-deterministic across runs even after `200 ms` sleep)**:
     - CPU ground truth (`cd81k` `k.raw`) has `BGRA` `alpha = 255` everywhere (freshly allocated `32BGRA` `CVPixelBuffer`s initialize to `(0, 0, 0, 0)` or `(0, 0, 0, 255)` depending on pool reuse). In `cd81j` GPU output, `28,856` pixels at `x >= 256` (`y = 2`: `x = 480..495` = `16 px = 64 B` cache line, `x = 504..511` = `32 B` half-line) remained `(0, 0, 0, 255)` while every written pixel had `0` single-channel errors: dirty UCHE lines from the trailing waves' `stib.b.typed.2d.u32.4` were never flushed with `CACHE_FLUSH7` before `CACHE_INVALIDATE7` discarded them.
   - **`iconservicesagent` Liquid Glass specular highlight streaks on `Activity Monitor` + highlight streaks/white dots on newly-rendered `Music` sizes**:
     - Disassembled `IconRendering.framework` (`14` visible functions) + `RenderBox.framework` (`109` functions) from the IPSW shared cache: `IconRendering` links `custom_fn = glassHighlight_v1` + `custom_blend = clampedPlusL_v1` into `RenderBox`'s `primitive_custom_fragment` / `custom_effect_fragment`. `glassHighlight_v1` computes `air.fwidth.f16(sdf)` screen-space derivatives across `shape_tex`.
     - Pixel alignment across 10 captured icon sizes (`34×34` through `322×322`) proved that sizes `<= 66×66` (`CP_MEM_TO_MEM` unaligned fallback) had `0` streaks, whereas **every `(128, 256]` size (`130, 134, 192, 194, 224, 226`)** — sharing `iconservicesagent`'s `256×256` `CP_BLIT` SDF/mask texture — exhibited the exact same anomaly at normalized UV `(0.776, 0.465)` on **both** `Activity Monitor` and `Music`. Without `e7ad916` (`CCU_CLEAN_COLOR` + `CCU_RESOLVE_CLEAN` + `CACHE_FLUSH7` at segment/batch close) and `93a2c04` (`_noCopyRoot`/`_smallSlab` root-token tracking + unbound-stencil disable), A2D `CP_BLIT` / sysmem render writes left in CCU / Blit Cache at CB end are invalidated by `ring[22]`, and `glassHighlight_v1`'s `fwidth` amplifies the dropped cache-line boundary into bright specular streaks/dots.
   - **`Activity Monitor` `16×16 pt` (`32×32 px` @2x) process-table icon neon corruption**:
     - A `32×32` `BGRA8` icon (`4 KiB`) fits 100% inside on-chip CCU without capacity eviction; closing the CB without `CCU_CLEAN_COLOR` + `CCU_RESOLVE_CLEAN` causes `ring[22]` `CCU_INVALIDATE_COLOR` to discard the entire icon back to uninitialized backing bytes.

### Root Cause B — Adreno 740 Indirect Register Array (`mov.u32u32 r_full, r<a0.x + K>`) -> Half-Register Alias (`hr`) Latency Hazard in `VTMTSComputeFunction`

1. **Status of `cd81k` App Store / Photos captures**:
   - Pixel comparison of `cd81j` vs `cd81k` full-screen tablet captures confirmed that `cd81k`'s temporary CPU fallback (`39f82ad`) already reduced sharp single-channel `G`-spike pixels on the App Store window from **`186,561` to `91` (`99.95%` eliminated)**; `HANDOFF.md` kept the item open pending user visual confirmation and because previously cached Photos library thumbnails on disk retain bitmaps decoded under `cd81i`/`cd81j` until regenerated.
2. **Exact GPU & compiler proof of why `VTMTSComputeFunction` produced alternating magenta/green rows**:
   - Comparing `sips` HEIF decodes (`3126×780` BGRA) between `cd81j` GPU and `cd81k` reference showed that **100% of corrupted pixels had exact `B` and `R` channels while ONLY `G` was corrupted**:
     - `x % 4 == 0`: exact `(255, 155, 200)` (`0` errors).
     - `x % 4 == 1`: `(255, 131, 200)` (`G` shifted by `-24..-25`).
     - `x % 4 == 3`: `(255, 0, 200)` (`G = 0`, hot magenta!).
   - Inspecting the real-Mesa IR3 disassembly of `VTMTSComputeFunction` (`420f -> BGRA`):
     - AIR's local `uint[32] alloca_raw_424` is indexed inside a 3-trip inner loop (`b8`, `1..3` for `x % 4 in {1, 2, 3}`) nested inside a 2-trip outer loop (`b7`). Because Mesa's `ir3_compiler.c:166-168` does **not** set `force_indirect_unrolling = nir_var_function_temp`, `nir_opt_loop_unroll` leaves `b8` un-unrolled and `ir3_finalize_nir` lowers `alloca_raw_424` to a 32-dword `decl_reg` file (`r5.x..r12.w`) read via relative addressing `r<a0.x + 20>`.
     - At `x % 4 == 0` (before `b8`), `alloca_raw_424[0]` is read with a direct `mov`, so `x % 4 == 0` is 100% exact.
     - Inside `b8` (`x % 4 in {1, 2, 3}`):
       ```text
       mov.u32u32 r1.w, r<a0.x + 20>          ; writes full reg r1.w (low 16b = hr3.z = Y_fp16)
       (rpt2)nop                              ; +3 cycles
       shr.b r2.x, r1.w, 16                   ; +4 cycles
       mad.f16 hr5.w, hc16.w, hr8.w, hr3.z    ; +4 cycles: G_partial reads hr3.z (src2)!
       cov.u16f16 hr3.w, hr3.w                ; +5 cycles
       cov.u16f16 hr4.x, hr4.x                ; +6 cycles
       mad.f16 hr4.y, (neg)hr8.w, hc17.x, hr3.z ; +7 cycles: R reads settled hr3.z -> EXACT!
       mad.f16 hr4.z, hr3.w, hc17.z, hr3.z    ; +8 cycles: B reads settled hr3.z -> EXACT!
       ```
     - Mesa `ir3_delay.c:43, 109-113` models `mov r1.w, r<a0.x + 20>` -> `mad.f16 ..., hr3.z` (`cat3` `src2`) as `3 (alu) + 3 (mismatched_half) - 2 (cat3_src2_read) = 4` cycles. On Adreno 740 silicon with `MERGEDREGS`, a relative GPR read `r<a0.x + K>` writing a full register is **not yet visible through its 16-bit half-register alias `hr` at `+4` cycles** (it settles before `+7` cycles where `R` and `B` read `hr3.z`)!
     - Consequently, `mad.f16` for `G` reads the **stale value of `hr3.z`** from the prior iteration:
       - On iteration 0 (`x % 4 == 1`), `hr3.z` still holds `G_fp16 = 155.0` from `x % 4 == 0` (`cov.u16u32 r1.w, hr6.z`) instead of `Y = 180.0`, shifting `G` by `155 - 180 = -25` -> **`130/131` (exact match to `(255, 131, 200)` in `sips`)**!
       - On iteration 2 (`x % 4 == 3`), `hr3.z` still holds the packed BGRA low halfword `0x9bff` (`or.b r1.w`) of pixel `x % 4 == 2`, which in IEEE-754 FP16 is `-0.0039`, driving `G < 0` so `max.f (sat)` clamps `G` to **`0` (exact match to `(255, 0, 200)` hot magenta in `sips`)**!
3. **Solution inside `cpp/air-to-nir` (without modifying `UniXNU/.cache/mesa-work`, preserving `validate_recorded_patches`)**:
   - In `run_frontend_nir_passes(nir_shader *nir)` (`cpp/air-to-nir/src/ir3_pipeline.cpp`):
     1. Clone `nir->options` into a `ralloc(nir, nir_shader_compiler_options)` copy with `force_indirect_unrolling |= nir_var_function_temp`.
     2. Include `nir_opt_loop_unroll(nir)` inside the frontend optimization loop (re-running `nir_opt_deref`, `nir_opt_copy_prop_vars`, `nir_opt_dead_write_vars`, `nir_lower_vars_to_ssa`, `nir_remove_dead_variables` whenever `nir_opt_loop_unroll` unrolls a loop). In `VTMTSComputeFunction` and `VTMTSComputeComposite`, inner loop `b8` (3 trips) unrolls on iteration 0 and outer loop `b7` (2 trips) unrolls on iteration 1, folding all 32 `alloca_raw_424` indices to constants and promoting them directly to SSA with **zero `if-else` trees, zero `decl_reg`, and zero `r<a0.x + K>`**, while cutting register pressure by 8 full vec4 GPRs (`13 -> <= 6` full regs, unlocking `WAVE128` / `16 max_waves`).
     3. After the loop, for any dynamic/unbounded loop or `> 32`-trip loop that still retains indirect `nir_var_function_temp` derefs (up to 128 elements, covering `RenderBox` `uber_fragment` and general Metal kernels), invoke `nir_lower_indirect_derefs_to_if_else_trees(nir, nir_var_function_temp, 128)` followed by `nir_opt_deref`, `nir_opt_copy_prop_vars`, `nir_opt_dead_write_vars`, `nir_split_var_copies`, `nir_lower_var_copies`, `nir_opt_combine_stores(nir, nir_var_function_temp)`, `nir_lower_vars_to_ssa`, `nir_remove_dead_variables`, and scalar/peephole cleanup.
     4. Bump `kRevision` in `cpp/air-to-nir/src/air_to_nir_cabi.cpp` (`v18-a750r3` -> `v19-a750r3`) so any cached `.nmir3` binaries invalidate cleanly, and **revert `39f82ad`** in `NativeAdrenoMetalV2.mm` so `VTMTSComputeFunction` executes natively on the Adreno 740 GPU.

### Root Cause C — Non-Uniform `dispatchThreads:threadsPerThreadgroup:` Padding Execution (`SP_CS_NDRANGE_7`) & Barrier-Aware `maxTotalThreadsPerThreadgroup`

1. **Non-uniform `dispatchThreads:` (`HANDOFF.md` `cs_gridstride` finding)**:
   - `emitter.cpp:3015-3130` always programmed `SP_CS_NDRANGE_1/3/5 = gx * lx, gy * ly, gz * lz` and `SP_CS_NDRANGE_7 = lx - 1, ly - 1, lz - 1`, causing Adreno 740 to execute padding invocations beyond `threadsPerGrid` whenever `threadsPerGrid` was not a multiple of `threadsPerThreadgroup`.
   - Mesa Turnip (`tu_cmd_buffer.cc:9986-10004`, `tu_dispatch_unaligned`) uses A7XX's native hardware unaligned dispatch registers with zero shader overhead:
     - `SP_CS_NDRANGE_1/3/5 = exact_threads_{x,y,z}`
     - `SP_CS_NDRANGE_7.localsize{x,y,z} = ((exact_threads_{x,y,z} - 1) % local_size_{x,y,z})` (`last_local_size - 1`)
   - Because `exact_threads_i == (groups_i - 1) * local_size_i + last_local_size_i` (`1 <= last_local_size_i <= local_size_i <= 1024`), we pack `last_local_size = [llx, lly, llz]` (`0` = uniform `groups * local_size`) into the **existing unused upper bits** of `NM_CMD_DISPATCH_COMPUTE`:
     - `inline_args[1]` bits `32..47` = `llx` (`u16`), bits `48..63` = `lly` (`u16`)
     - `inline_args[3]` bits `32..47` = `llz` (`u16`)
     This preserves `NmCommandRecord` (`64` bytes, `[u64; 5]`) and `CommandBatch` ABI v1.2 with 100% backwards compatibility.
2. **Barrier-aware `maxTotalThreadsPerThreadgroup` (`ir3.c:286-299`)**:
   - `NativeAdrenoMetalV2.mm:12159` hardcoded `-[NMV2ComputePipelineState maxTotalThreadsPerThreadgroup]` to `1024`. On Adreno 740, if a compute shader contains a workgroup barrier (`v->has_barrier`) and high register/branchstack/shared-memory usage reduces `v->info.max_waves` such that `max_waves * subgroup_size < 1024`, launching 1024 threads deadlocks the SP.
   - Expose `uint32_t max_waves` and `NM_AIR_REFL_CS_HAS_BARRIER = 1u << 22` in `NmAirReflection` (`air_to_nir_cabi.h`, `ir3_pipeline.cpp`, `air_cache.cpp`) and return `min(1024, max_waves * threadExecutionWidth)` from `-[NMV2ComputePipelineState maxTotalThreadsPerThreadgroup]` whenever `_hasBarrier && _maxWaves > 0`.

---

## 3. File-by-File Implementation Plan (`NativeMetal-integration`)

### Task 1: `cpp/air-to-nir` — Indirect Local Array Unrolling/Lowering + CS Occupancy Reflection
- **`cpp/air-to-nir/include/air_to_nir/air_to_nir_cabi.h`**:
  - Add `NM_AIR_REFL_CS_HAS_BARRIER = 1u << 22` to `enum NmAirReflectionFlags`.
  - Add `uint32_t max_waves;` to `NmAirReflection` (after `subgroup_size` or at end of CS scalar block, serialized in lockstep in `air_cache.cpp`).
- **`cpp/air-to-nir/src/ir3_pipeline.cpp`**:
  - In `run_frontend_nir_passes(nir_shader *nir)`:
    - Attach a `ralloc(nir, nir_shader_compiler_options)` copy of `*nir->options` with `force_indirect_unrolling |= nir_var_function_temp`.
    - Run `nir_opt_loop_unroll(nir)` inside the frontend optimization loop (after `nir_opt_loop` + `nir_opt_if`); when `nir_opt_loop_unroll` makes progress, immediately run `nir_opt_constant_folding`, `nir_opt_deref`, `nir_opt_copy_prop_vars`, `nir_opt_dead_write_vars`, `nir_lower_vars_to_ssa`, and `nir_remove_dead_variables(nir, nir_var_function_temp, nullptr)` so nested bounded loops (such as `VTMTSComputeFunction`'s 2×3 tile loops) unroll cleanly across iterations.
    - After the loop, if `!exec_list_is_empty(&nir_shader_get_entrypoint(nir)->locals)`, run `nir_lower_indirect_derefs_to_if_else_trees(nir, nir_var_function_temp, 128)` and, if it makes progress, run `nir_opt_deref`, `nir_opt_copy_prop_vars`, `nir_opt_dead_write_vars`, `nir_split_var_copies`, `nir_lower_var_copies`, `nir_opt_combine_stores(nir, nir_var_function_temp)`, `nir_lower_vars_to_ssa`, `nir_remove_dead_variables(nir, nir_var_function_temp, nullptr)`, and up to 4 scalar/peephole cleanup iterations.
  - Populate `refl.max_waves = v->info.max_waves;` and `if (entry.stage == AirStage::Compute && v->has_barrier) refl.flags |= NM_AIR_REFL_CS_HAS_BARRIER;`.
- **`cpp/air-to-nir/src/air_cache.cpp`**:
  - Serialize and deserialize `r.max_waves` in `serialize_reflection_scalars` / `deserialize_reflection_scalars`.
- **`cpp/air-to-nir/src/air_to_nir_cabi.cpp`**:
  - Bump `kRevision` from `"air-to-nir-v18-a750r3+mesa-85fda3b36405bcaea8bffc64aa4f2651dc90770d"` to `"air-to-nir-v19-a750r3+mesa-85fda3b36405bcaea8bffc64aa4f2651dc90770d"`.
- **`cpp/air-to-nir/tests/test_air_v6_unit.cpp` & `cpp/air-to-nir/tests/test_air_cache.cpp`**:
  - Update the expected revision string in `test_air_v6_unit.cpp:1642`.
  - Add a dedicated real-Mesa unit test verifying: (a) a compute kernel with nested loops indexing a `uint[32]` local array + FP16 `mad.f16` compiles with **zero `r<a0.x` relative register instructions** and `max_waves > 0`, and (b) a compute kernel with a dynamic-bound loop indexing a `uint[16]` local array also compiles with **zero `r<a0.x`** via `nir_lower_indirect_derefs_to_if_else_trees`, and (c) `NM_AIR_REFL_CS_HAS_BARRIER` + `max_waves` round-trip through `air_cache`.

### Task 2: `cpp/pm4-a740` — IB1 Segment/Batch-Close Cache Clean (`e7ad916`), Stencil Guard (`93a2c04`), & Non-Uniform `SP_CS_NDRANGE_7`
- **`cpp/pm4-a740/include/pm4_a740/ib_writer.hpp` & `cpp/pm4-a740/src/ib_writer.cpp`**:
  - Increase `kPostBarrierReserveDwords` to `24` for IB1 writers (`limits_.emit_ib1_preamble == true`) while keeping `kScratchPostBarrierReserveDwords = 6` via `post_barrier_reserve()` for IB2 scratch writers; replace all 6 uses of `kPostBarrierReserveDwords` in `ensure_budget`, `would_exceed_current_segment`, and `prepare_segment_for_pass` (and update `fresh_overhead` `(preamble_ovh + 6u)` if needed).
  - In `IbWriter::close_current_segment(bool emit_post_barrier)`: when `limits_.emit_ib1_preamble && batch_.segments.back().word_count > 0`, set `NM_IB_SEG_HAS_POST_BARRIER` and call `emit_a740_barrier(true, false, true)` (emitting `CCU_CLEAN_COLOR`, `CCU_CLEAN_DEPTH`, `CCU_RESOLVE_CLEAN`, `CACHE_FLUSH7` [or `CACHE_CLEAN` on A750], `CP_WAIT_MEM_WRITES`, `CP_WAIT_FOR_IDLE`); keep IB2 scratch writers (`!limits_.emit_ib1_preamble`) barrier-free unless `emit_post_barrier` is requested.
- **`cpp/pm4-a740/src/emitter.cpp`**:
  - In `NM_CMD_WAIT_FENCE` / `NM_CMD_SIGNAL_FENCE` inside a render pass (`emitter.cpp:1189-1197`): pass `!record_only` as `clean_ccu` to `dst_writer.emit_a740_barrier(true, true, !record_only)` so in-pass fences in SYSMEM passes clean CCU while GMEM tile replay stays on-chip.
  - Add `bool has_stencil_plane = false;` to `RenderPassEmitState`, populate it in GMEM (`1400`), fused-GMEM P2 (`2045`), and SYSMEM (`2823`) when `rp.has_depth_stencil && (fmt == NM_FMT_STENCIL8 || fmt == NM_FMT_DEPTH32_FLOAT_STENCIL8)`, and in `NM_CMD_SET_DEPTH_STENCIL_STATE` (`929`) zero `ds.stencil_enable`, `ds.stencil_front_word`, `ds.stencil_back_word`, and `ds.stencil_read_write_mask` when `!pstate.has_stencil_plane`.
  - In `NM_CMD_DISPATCH_COMPUTE` (`emitter.cpp:2994-3135`): decode optional `raw_llx = (cmd.inline_args[1] >> 32) & 0xFFFFu`, `raw_lly = (cmd.inline_args[1] >> 48) & 0xFFFFu`, `raw_llz = (cmd.inline_args[3] >> 32) & 0xFFFFu`. Default `0` to `lx/ly/lz`; reject `llx > lx || lly > ly || llz > lz` with `NM_EMIT_ERR_INVALID_ARGUMENT`; compute `gsx = (gx - 1) * lx + llx`, `gsy = (gy - 1) * ly + lly`, `gsz = (gz - 1) * lz + llz` for `SP_CS_NDRANGE_1/3/5` and program `SP_CS_NDRANGE_7(.localsizex = llx - 1, .localsizey = lly - 1, .localsizez = llz - 1)`.
- **`cpp/pm4-a740/tests/pm4_a740_test.cpp`**:
  - Adjust any inter-pass barrier counter helpers that scan up to `res.word_count` if affected by the fixed 10-dword close barrier (`kCloseBarrierWords = 10u`), and add unit tests for:
    1. Single-segment and auto-split IB1 segment close barriers + barrier-free IB2 scratch writers + in-pass SYSMEM fence CCU clean.
    2. Color-only / depth-only stencil force-off vs `DEPTH32_FLOAT_STENCIL8` stencil keep.
    3. Non-uniform `NM_CMD_DISPATCH_COMPUTE` (`60×15×1` threads with `16×8×1` local_size -> `gx=4, gy=2, gz=1`, `llx=12, lly=7, llz=1` -> `SP_CS_NDRANGE_1=60`, `SP_CS_NDRANGE_3=15`, `SP_CS_NDRANGE_5=1`, `SP_CS_NDRANGE_7` `localsizex=11, localsizey=6, localsizez=0`) and rejection of `llx > lx`.

### Task 3: `rust` & `objc` — Non-Uniform Dispatch Plumbing, Root-Token Tracking, Barrier Occupancy, & Re-Enable GPU `VTMTSComputeFunction`
- **`rust/metal-plan/src/batch_builder.rs` & `rust/native-metal-v2-ffi/src/lib.rs` & `objc/NativeAdrenoMetalV2/NativeMetalV2FFI.h`**:
  - Add `last_local_size: [u32; 3]` (`[0, 0, 0]` for uniform `dispatch_compute` / `dispatch_compute_slice`) to `PlannedOp::DispatchCompute` and add `dispatch_compute_unaligned_slice` (keeping existing `dispatch_compute` / `dispatch_compute_slice` signatures unchanged so zero existing callers break), packing `last_local_size` into `inline_args[1]` (`llx | lly<<16` in high 32 bits) and `inline_args[3]` (`llz` in high 32 bits).
  - Export `nm_v2_batch_dispatch_compute_unaligned_ex` in `native-metal-v2-ffi` and `NativeMetalV2FFI.h` (keeping `nm_v2_batch_dispatch_compute_ex` intact as a thin wrapper passing `0, 0, 0`).
- **`objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm` & `objc/NativeAdrenoMetalV2/tests/nmv2_objc_runtime_test.mm`**:
  - Remove the temporary `nm_v2_refuse_vtmts` stopgap (`39f82ad`, lines `10680-10707`) so `VTMTSComputeFunction` compiles and runs on the Adreno 740 GPU.
  - In `nm_v2_buffer_root_token(NMV2Buffer *buf)` (`line 9745`): resolve `buf->_noCopyRoot` and `buf->_smallSlab` before `buf->_rootRes`, and expose `nm_v2_host_test_buffer_tracking_root_token` for unit tests.
  - Thread `r.max_waves` and `(r.flags & NM_AIR_REFL_CS_HAS_BARRIER)` from `NmAirReflection` -> `NMV2Function` (including copy/clone paths) -> `NMV2ComputePipelineState`, and update `-[NMV2ComputePipelineState maxTotalThreadsPerThreadgroup]` to return `min(1024, _maxWaves * [self threadExecutionWidth])` when `_hasBarrier && _maxWaves > 0` (else `1024`).
  - In `_dispatchInternalWithGrid:nonUniformThreads:...` (`line 18749`): when `nonUniformThreads.width > 0`, compute `llx = ((tx - 1) % lx) + 1`, `lly = ((ty - 1) % ly) + 1`, `llz = ((tz - 1) % lz) + 1` and call `nm_v2_batch_dispatch_compute_unaligned_ex`.
  - Update/add host ObjC runtime tests in `nmv2_objc_runtime_test.mm`:
    1. Replace/update any test asserting `VTMTSComputeFunction` refusal (if any) and verify `VTMTSComputeFunction` is no longer refused.
    2. Verify `nm_v2_host_test_buffer_tracking_root_token` for `bytesNoCopy` views and small-buffer slab slices.
    3. Verify non-uniform `dispatchThreads:MTLSizeMake(60, 15, 1) threadsPerThreadgroup:MTLSizeMake(16, 8, 1)` emits `SP_CS_NDRANGE_1=60, SP_CS_NDRANGE_3=15, SP_CS_NDRANGE_7` `localsize=(11, 6, 0)`.

---

## 4. Verification Gates

1. `python3 tools/verify_schemas.py`
2. `python3 tools/run_cpp_tests.py` (ASan + UBSan on `pm4_a740_test`, `compiler_shim_test`, C11 headers)
3. `python3 cpp/air-to-nir/tools/run_air_tests.py --mesa-src <UniXNU>/.cache/mesa-work --mesa-build <UniXNU>/build/mesa-compiler-host` (`test_air_v6_unit`, `test_air_cache`, `test_air_to_ir3`, `test_corpus_parse`)
4. Real-Mesa offline shader verification on `VTMTSComputeFunction` (`420f -> BGRA` & `BGRA -> BGRA`), `VTMTSComputeComposite`, `RenderBox` `uber_fragment`, and `IconRendering` `glassHighlight_v1`: confirm **zero `r<a0.x` instructions** in IR3 disassembly, reduced register footprint (`<= 6` full regs on `VTMTSComputeFunction`), and valid `max_waves`.
5. `CARGO_TARGET_DIR=/tmp/nm-cd81l-cargo cargo test --workspace --exclude runner-tablet --exclude backend-linux-msm`
6. `CARGO_TARGET_DIR=/tmp/nm-cd81l-cargo python3 tools/run_objc_tests.py --mesa-src <UniXNU>/.cache/mesa-work --mesa-build <UniXNU>/build/mesa-compiler-host`
7. Standalone `arm64e-apple-macos27.0` `-O3 -fno-exceptions -Werror` compilation check on `ib_writer.cpp`, `emitter.cpp`, and `NativeAdrenoMetalV2.mm`.
8. Package `cd81l-perf-w24` boot image (`Not run on hardware`) and verify bundle CDHash in `kernel.macho.trustcache` + Mach-O hygiene (`0` `_objc_sync_*` imports, `air-to-nir-v19-a750r3` seed cache).
