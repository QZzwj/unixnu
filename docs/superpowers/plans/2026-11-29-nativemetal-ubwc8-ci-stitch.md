# NativeMetal: 8-bpp UBWC and CoreImage stitched-library fixes (cd58)

(Image renamed cd58: cd57-oc/cd57-m2v-oc already existed from the Music-engine session.)

Date: 2026-11-29. Repo: `NativeMetal/` (`feat/a740-bringup`, local on top of `36ca77e`).
Context: `HANDOFF.md` record "2026-11-29 01:4x–03:xx cd56-oc NativeMetal 实机渲染问题取证".

## Confirmed defects (on hardware, cd56-oc, via scripts/nm-ca-harness)

1. **8-bpp single-plane UBWC.** Private A8Unorm / R8Unorm textures (UBWC-compressed because
   `base_cpp_ubwc()` returns 1 for A8/R8 UNORM/UINT/SINT) sample back as all zeros; with
   `NATIVE_METAL_DISABLE_UBWC=1` they are correct. R8Snorm (never UBWC), RG8 and all 16-bit formats are
   correct. Pinned Mesa `85fda3b` marks the A740 (`chip_id 0x43050a01`, `__info22`) `has_8bpp_ubwc = false`;
   Turnip `tu_image.cc:354` and freedreno `fd6_resource.cc:110` never UBWC-compress 8-bpp single-plane
   formats on it. Evidence: `mask_formats.js` (FMTS=wide, ONLY=lin|priv, SIZE=16/64).
2. **CoreImage stitched kernels never compile.** Every CIContext render returns zeros; CoreImage logs
   `MTLFunctionStitchingFunctionNode argument has unsupported node type`. Its DAGs use the private node
   types (BUILTIN thread_position_in_grid, dereferenced BUFFER_ADDR, EARLY_RETURN, control deps). The
   in-process flattener (`nm_v2_flatten_stitch_graph`) only knows Input/Function nodes, and
   `newLibraryWithStitchedDescriptor:error:` only falls through to `MTLCompiler` request 14 when
   `allHaveWrappedBitcode` is true. The m2v frontend (`AdrenoMetal/NativeBridgeMetalFrontend.mm:5858`)
   always uses request 14. Evidence: `ci_filters.js`.

## Reviewed and not implemented now (see HANDOFF for the evidence)

- agy 1A (GMEM epilogue invalidate order): code as described, not reproduced.
- agy 1B (cross-CB cache loss): rejected, `agy_checks.js` E3 20/20 in GMEM and SYSMEM.
- agy 1C (makeAliasable reclaim): rejected on Metal semantics.
- agy 2 (deferred store actions are no-ops): only affects API misuse (DontCare->Store); legal
  Unknown->Store works (E1). Deferred Unknown->MultisampleResolve is a real gap, left for later.
- agy 2 (`isFramebufferReadSupported = NO` comment is stale): true, effect on CA untested; separate change.
- agy 3 (`clamp_to_zero` alpha 1): rejected, GMEM out-of-bounds sample is (0,0,0,0).

## Tasks

### Task 1 — disable 8-bpp UBWC on A740
- [x] Tests first: `cpp/pm4-a740/tests/pm4_a740_test.cpp` expects `nm_a740_compute_ubwc4_layout` to return
      `NM_EMIT_ERR_UNSUPPORTED_FEATURE` for A8/R8 UNORM/UINT/SINT; `rust/metal-plan` tests expect
      `compute_ubwc4_layout(..A8/R8..)` = None and `ubwc_eligible` = false. Run, see them fail.
- [x] `cpp/pm4-a740/src/ubwc_a740.cpp` `base_cpp_ubwc` and `rust/metal-plan/src/layout.rs` `base_cpp_ubwc`:
      drop the cpp=1 formats, with a comment citing Mesa `has_8bpp_ubwc = false` for A740.
- [x] Host: `python3 tools/run_cpp_tests.py`, `cargo +1.98.0 test`, `python3 tools/verify_schemas.py`.
- [x] Commit (6d9c619) `fix(pm4,plan): disable 8-bpp UBWC on Adreno 740`.

### Task 2 — CoreImage stitched libraries through request 14
- [x] Reproduce the gate condition on the tablet (JXA: build a stitched descriptor with a builtin node over
      CoreImage's stitchable functions) to learn which `allHaveWrappedBitcode` clause fails.
- [x] (as implemented: relax the constant-values gate; Request 14 already handles rejected graphs) Route graphs the flattener rejects (unsupported node kinds) to request 14 like the m2v frontend,
      using each function's wrapped bitcode; keep the in-process path for plain graphs.
- [x] Objective-C runtime test if the host harness can exercise it; otherwise document why not.
- [x] Commit (88001b9) `fix(objc): compile CoreImage stitched graphs through MTLCompiler request 14`.

### Task 3 — build and hand over
- [x] Rebuild the plugin + payload (`--os macos-27`, reuse kernel `e35dbf9c`), image `cd58-oc` (`651b60b1…`).
- [x] Re-run `mask_formats.js`, `ci_filters.js`, `ca_scenes.js` on hardware after the user consents to boot (done on cd59-oc, which adds the framebuffer-read fix 342feef; all pass except the CAShapeLayer harness scenes).
- [x] Update `HANDOFF.md`; commit.
