# Plan: `cd80-perf-w23` — 异常渲染、闪黑块与台前调度缩略窗口修复方案

Date: 2026-12-01  
Target hardware: Xiaomi Pad 6S Pro (`sheng`, SM8550, 12 GiB RAM, `3048x2032 @ 120 Hz`), macOS 27.3 (`26C5035r`).  
Clean baseline: `cd77-perf-w20` (`2574ee8a…`, `NativeMetal` `5f85ee60`, `Adreno740` `be4a53a`, `GopFramebuffer` `753fbac`, On hardware).  
Regressed builds: `cd78-perf-w21` (`69d299fc…`, On hardware) & `cd79-perf-w22` (`c24a971b…`, `NativeMetal` `83b491d`, On hardware).  
Status: **Design persisted — Not implemented yet** (no code edits in `NativeMetal/`, `UniXNU/`, or `UniXNU-sheng/`).

---

## 1. Problem Statement & Upstream Check

在 `cd78-perf-w21` / `cd79-perf-w22` 合入上游 `NativeMetal` `nm02–nm04a` 及拖窗优化后，内核去全局锁（`Adreno740` `4eaecdc`）与调度优化把 180 步受控拖窗帧率从 `56.9 FPS` 提升至 **`84.7 FPS`（`+48.9%`）**、基线 `BO_MAP` 提速 **`10.7×`**（`742 -> 69 us`）、全局 `g.lock` 均值降 **`3.2×`**（`166.5 -> 52.3 us`）。但在实机上引入了三类在 **`cd77-perf-w20`（`5f85ee60`）上完全不存在** 的视觉回归：

1. **画面闪黑块（Flashing Black Blocks）**（`cd79-perf-w22` 用户实机确认）
2. **台前调度缩略窗口渲染异常（Stage Manager Thumbnail Corruption）**（`cd79-perf-w22` 用户实机确认）
3. **局部应用/图标异常渲染**（`cd78-perf-w21` 实测 `Activity Monitor` + `Music` 窗口边框异常与 `icon_render.js` 退化：`Music.app` 从 `7` 色桶跌至 `2 (BLANK)`、`Activity Monitor` `16 -> 8`、`Safari` `13 -> 4`；`cd79-perf-w22` 仍存在异常渲染）

### 上游查重记录（按项目规则“开始新的开发之前”）

- **`UniXNU/NativeMetal`**（查至 `87877ed` / `9cc52ae` `nm04a`）：**查过，上游没有修复**。上游 `9cc52ae` 同样包含 `reset_ubwc_flag_plane()`、`gmem_a740.cpp:2159` 非对齐 `BLIT_EVENT_LOAD`、14 处 `_isImmutableGpuRo`/`_gpuReadOnly` 强行中止及 `emitter.cpp` 融合回退 `rp` 原地覆盖；`87877ed` 仅在 `smoke_3d.rs` 有变动。
- **`UniXNU/LLM-Docs`**（查至 `upstream/main` `41d2ec4` / `468f41c`，含 `native-metal/reviews/NM04A_FINAL_AUDIT.md`）：确认上游对 `nm04a` 仅在无头 `bot-debug` 下单轮跑了 360 秒并抽查 3 张静态截图，**尚未在真实桌面多应用、台前调度（Stage Manager）、`Music`、`Activity Monitor` 场景做过人工交互回归**。
- **`UniXNU/UniXNU`**（查至 `4765758`）：无对应修复。
- **Mesa Turnip**（`85fda3b36405`，`tu_clear_blit.cc:6166-6214, 6436-6555`）：明确证实 Turnip 从不对非对齐子矩形 `Clear/DontCare` 发射前置 `BLIT_EVENT_LOAD`，而是直接走精确矩形 `store_cp_blit` / `store_3d_blit` 写出；串联同目标 `CCU_RESOLVE` 组时必须发射 `FD_CCU_CLEAN_BLIT_CACHE`（`CCU_RESOLVE_CLEAN`）。
- **Track A 内核/显示层只读复核结论**：`Adreno740` `4eaecdc`（含 `Method 21` `SubmitManifestFlex` 与 `nm02` coherent import-RO 过滤、`O(P)` `lookupPage()` `preflight()`、锁外 `prepareImport`/`releaseSystemInto`、硬中断 `checkDisplayWatchLockFree()`）与 `GopFramebuffer` `5ddf55a` 已独立逐行复核确认**无渲染/缓存一致性/翻页顺序缺陷**，可原样复用已验证的 `cd78` 内核 `kernel.macho`（`8c69e89f…`）与 `UniXNU-sheng` `e0fee8d`（已移除 `ca-free-wakeup=1`）。

---

## 2. Root-Cause Diagnosis（三大根因簇 / 5 处代码缺陷）

```mermaid
flowchart TD
    subgraph A["根因簇 A：画面闪黑块与离屏 RT 花屏 (nm04a 新引入)"]
        A1["A1a: _popPrivateRtBOForFmt 调 reset_ubwc_flag_plane\nCPU 仅将 flag 刷为 0xFF，未清零压缩像素区"]
        A2["A1b: SM8550 单向 IO-Coherency\nCPU 写 0xFF 不失效 GPU UCHE，残留 0x00 纯黑 Fast-Clear 标志"]
        A3["A2: gmem_a740.cpp:2159 非对齐子矩形 Clear/DontCare\n先发 BLIT_EVENT_LOAD 且漏 CCU_RESOLVE_CLEAN，与 CLEAR 竞态并读脏 UBWC"]
        A1 --> A3
        A2 --> A3
        A3 --> S1["现象：画面随机闪黑块 + 台前调度离屏 RT 花屏/黑块"]
    end

    subgraph B["根因簇 B：台前调度缩略图与 Music 图标异常 (cd78 新引入)"]
        B1["B1: nm04a 自动将 PROT_READ noCopy (Assets.car) 标为 _isImmutableGpuRo\n并新增 14 处 NM_V2_ERR_INVALID_ARG 整包中止"]
        B2["台前调度对 ShaderRead IOSurface 调 generateMipmaps (:21297)\n或保守 useResource:Read|Write / 无反射内核 -> 整条 CB 被丢弃"]
        B3["B2: cd78 自定义 2.0s Volatile IOSurface 宽限缓存\n命中未重验 _vmObjectId，Volatile->Empty->重分配后读旧物理页"]
        B1 --> B2
        B2 --> S2["现象：台前调度缩略窗口异常/空白 + Music 图标 BLANK"]
        B3 --> S2
    end

    subgraph C["根因簇 C：Pass 融合回退状态污染 (emitter.cpp)"]
        C1["C1: emitter.cpp:2389 GMEM 融合原地覆盖 P1 的 rp/resolve_mask\n后续触发 fallback_sysmem (:2777/:2940) 未回滚 P1 的 store_action"]
        C1 --> S3["现象：复杂多 Pass 缩略图/毛玻璃偶发丢帧或空白"]
    end
```

### 根因明细与源码定位

1. **根因 A1 —— `reset_ubwc_flag_plane()` 破坏 UBWC4 一致性并命中 GPU UCHE 陈旧 `0x00` 纯黑块**
   - **定位**：[`NativeMetal/objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm`](../../../NativeMetal/objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm)（`L4009-L4017`）、[`NativeMetal/rust/backend-xnu-adreno/src/lib.rs`](../../../NativeMetal/rust/backend-xnu-adreno/src/lib.rs)（`L4288-L4344`）、[`NativeMetal/rust/native-metal-v2-ffi/src/lib.rs`](../../../NativeMetal/rust/native-metal-v2-ffi/src/lib.rs)（`L2557-L2596`）。
   - **机理**：`cd77` 中 `_popPrivateRtBOForFmt:` 复用同规格 `1x` UBWC4 Private RT 时**不从 CPU 改写 flag 平面**（GPU 写的 flag 与压缩像素天然自洽）。`cd78`/`cd79`（移植自 `nm04a` `9cc52ae`）在每次复用时从 CPU 将 `ptr[0..flag_len]` 刷为 `0xFF`（`ADRENO740_UBWC_UNCOMPRESSED_BYTE`），存在双重致命缺陷：
     - **单向 IO 一致性**：SM8550 的 `wb=1, sh=3` 仅在 **GPU UCHE Miss** 时嗅探 CPU L1/L2，CPU `write_bytes` **不会失效 GPU UCHE**；且帧末 `NativeAdrenoRing::emitFramedFence` 只做 `CCU_INVALIDATE_{DEPTH,COLOR}` + `CACHE_CLEAN (0x31)`，不做 `CACHE_INVALIDATE7`。GPU UCHE 中残留上一轮 Fast-Clear 的 **`0x00`（Adreno UBWC 定义 `0x00` = 纯黑透明块 `{0,0,0,0}`）**，下次读取时随机命中 UCHE `0x00` 直接**闪现纯黑块**。
     - **压缩像素区未清零**：与 `OwnedBoCacheState`（`lib.rs:3542-3555`，同时填 `0xFF` 并清零 `flag_len..aligned_sz`）不同，`reset_ubwc_flag_plane()` 保留上一轮压缩态 UBWC4 码流在 `ptr[flag_len..]`；一旦 UCHE Miss 读到 `0xFF`，硬件把压缩码流当未压缩裸像素解码，产生块状花屏/黑块。

2. **根因 A2 —— 子矩形非对齐 `BLIT_EVENT_LOAD` 漏 `CCU_RESOLVE_CLEAN` 并强行读取脏 RT**
   - **定位**：[`NativeMetal/cpp/pm4-a740/src/gmem_a740.cpp`](../../../NativeMetal/cpp/pm4-a740/src/gmem_a740.cpp)（`L2070-L2209`，核心为 `L2159-L2162`）。
   - **机理**：当 `WindowServer` 或台前调度在大纹理/图集中渲染非 16 对齐子矩形（`att.width > rp.render_width && plan.resolve_w_aligned > rp.render_width` 或 Y 方向同理，`load_action != LOAD && stores_att && !color_store_needs_cp_blit`）时，`nm04a` 在同一 `buffer_id` 上于 `CONCURRENT_UNRESOLVE_MODE_FULL` 下连续发 `BLIT_EVENT_LOAD` -> 仅 `CCU_END_RESOLVE_GROUP`（**漏了 `CCU_RESOLVE_CLEAN` + `WFI`**）-> `BLIT_EVENT_CLEAR`。两者竞态互相覆盖，并把本不该读回旧内存的 `LoadAction::Clear` 复用 UBWC4 RT 强行拉入根因 A1 的脏读路径。

3. **根因 B1 —— 14 处新增 `_isImmutableGpuRo` / `_gpuReadOnly` 强行中止整条 CommandBuffer**
   - **定位**：[`NativeMetal/objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm`](../../../NativeMetal/objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm)（`L4759-L4760`、`L10617-L10618`、`L11656-L11657`、`L19025..L24381` 含 `generateMipmapsForTexture:` `L21297`、`L25575`）。
   - **机理**：
     - 台前调度生成侧边栏缩略窗口时，会对窗口 `IOSurface`（常以 `ShaderRead` 导入为 `_gpuReadOnly`）调用 `generateMipmapsForTexture:`、Blit 写入或保守 `useResource:Read|Write`；`cd78`/`cd79` 新增的 14 处 `NM_V2_ERR_INVALID_ARG` 直接中止 Encoder/CB 丢弃画面（`cd77` 无此拦截）。
     - `IconRendering` / `Music.app` 通过 `mmap(PROT_READ)` 映射 `Assets.car` 调 `newBufferWithBytesNoCopy:`，被 `cd78` 自动升为 `_isImmutableGpuRo = YES`；一旦绑定到无访问反射（`!hasRefl`）或保守声明 `useResource:Read|Write` 的管线即被直接拒绘，导致 `Music.app` 图标退化为 `BLANK`（`7 -> 2` 色桶）。

4. **根因 B2 —— `cd78` 自定义 2.0s `Volatile` `IOSurface` 宽限缓存未校验 `_vmObjectId` 物理重分配**
   - **定位**：[`NativeMetal/objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm`](../../../NativeMetal/objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm)（`L2025-L2031`、`L5872-L5933`、`L6033-L6098`、`L6243-L6417`）。
   - **机理**：`cd77` 与上游 `87877ed` 均在释放时立即淘汰 `kIOSurfacePurgeableVolatile` 表面；`cd78` 新增 2.0s 保留期但 `basicMatch` 未复核 `mach_vm_region` 的 `_vmObjectId`/`_vmObjectOffset`。台前调度高频回收表面时，表面经历 `Volatile -> Empty -> NonVolatile` 物理页重分配并复用 `iosurfaceId`/`VA`，导致 SMMU 仍指向陈旧物理页。

5. **根因 C1 —— GMEM Pass 融合回退 SYSMEM 时未还原 P1 的 `rp` / `store_action`**
   - **定位**：[`NativeMetal/cpp/pm4-a740/src/emitter.cpp`](../../../NativeMetal/cpp/pm4-a740/src/emitter.cpp)（`L2389-L2412` -> `L2714-L2777` -> `L2940-L2967`）。
   - **机理**：GMEM 2-pass 融合检查原地改写 `rp = cand_rp`、`resolve_colors = resolve2`、`resolve_mask = resolve_mask2`、`cur_end_ci = end2`；一旦后续 `ensure_budget` `OUT_OF_CAPACITY`（`:2777`）或 Pre-VSC / barrier-less FB-fetch 门限（`:2715`/`:2719`）触发 `fallback_sysmem = true`，`:2940` 回退 SYSMEM 时未恢复 P1 原始 `rp`，导致 P1 以 P2 的 `store_action`/`resolve_mask` 执行并丢失 P1 写出。

---

## 3. Strategy Decisions & Open Questions

1. **剔除 `Volatile` `IOSurface` 2.0s 保留缓存，回归 `cd77` 严格淘汰策略**：`cd78` 内核 `Adreno740` 去锁优化已将基线 `BO_MAP` 从 `742 us` 压至 **`69 us`（快 `10.7×`）**，不再需要冒险滞留 `Volatile` 表面省映射开销；退回立即淘汰 + `_vmObjectId`/`_vmObjectOffset` 命中核验可零成本根除旧页重影。
2. **内置一键运行时排障开关**：保留 `nm02–nm04a` 性能路径（`OPT-NM1`、`IB2`、`CP_SET_DRAW_STATE`、`Pm4RingArena`）的同时，补齐 `kern.bootargs` / 环境变量开关（`nm-no-gmem-fbfetch=1`、`nm-no-sds=1`、`nm-no-ib2=1`）以便秒级二分排障。
3. **待用户补充观察（不阻断实现）**：
   - `cd79` 启动后本机未扫到平板 22 端口 SSH，确认是否为平板未连上同一局域网 Wi-Fi，以便 `cd80` 上机时直接通过 SSH 自动复跑 `icon_render.js` 与拖拽基准；
   - 台前调度缩略窗口异常的具体观感（局部黑块/花屏、空白缺层还是缩放错位），用于进一步加严对应回归单测断言。

---

## 4. Proposed Changes（全部位于 `NativeMetal/`，零内核重编）

直接复用已验证的 `cd78` 内核 `kernel.macho`（`8c69e89f…`）与 `UniXNU-sheng` `e0fee8d`（零 `ca-free-wakeup=1`）及 `308/308` `NMAC v4`（`air-to-nir-v14`）预编种子。

### Stage 1 — Rust Backend (`NativeMetal/rust/backend-xnu-adreno/src/lib.rs`)

- 修改 `reset_ubwc_flag_plane()`（`L4288-L4344`），对齐 `OwnedBoCacheState` 的完整清零初始化语义：
  - 将 `0..flag_len` 置为 `ADRENO740_UBWC_UNCOMPRESSED_BYTE`（`0xFF`），**同时将 `flag_len..total_init` 压缩像素区清零（`0x00`）**；
  - 无论 coherent 与否均执行 `arm64_clean_dcache_range(ptr, total_init)` 将 CPU 脏行刷入 SLC/DRAM，并标记设备在下一次 IB preamble 强制执行 `CACHE_INVALIDATE7`，彻底消除 GPU UCHE 命中陈旧 `0x00` 纯黑块与解码旧压缩码流。

```rust
// NativeMetal/rust/backend-xnu-adreno/src/lib.rs (reset_ubwc_flag_plane)
let total_init = bo.size_bytes.min(bo.backing_size_bytes);
let flag_len = u.flag_total_bytes.min(total_init);
unsafe {
    std::ptr::write_bytes(ptr, ADRENO740_UBWC_UNCOMPRESSED_BYTE, flag_len);
    if total_init > flag_len {
        std::ptr::write_bytes(ptr.add(flag_len), 0x00, total_init - flag_len);
    }
}
arm64_clean_dcache_range(ptr as *const u8, total_init);
```

- 新增 Rust 单测验证 `reset_ubwc_flag_plane()` 同时把 `0..flag_len` 填 `0xFF` 且把 `flag_len..size_bytes` 清零 `0x00`。

### Stage 2 — C++ `pm4-a740` (`NativeMetal/cpp/pm4-a740/src/{gmem_a740,emitter}.cpp`)

1. **`gmem_a740.cpp`（`L2070-L2209`）—— 对齐 Mesa Turnip 非对齐子矩形写出**：
   - 移除 `L2070-L2162` 对非对齐 `Clear/DontCare` 附件发射的前置 `BLIT_EVENT_LOAD`；
   - 当 `att.width > rp.render_width && plan.resolve_w_aligned > rp.render_width`（或 Y 方向同理）且 `load_action != LOAD && stores_att` 时，标记该附件走精确矩形 `emit_gmem_store_cp_blit_resolve`（对齐 Mesa Turnip `tu_attachment_store_unaligned`，仅写出 `rp.render_width × rp.render_height`，不触碰区域外像素、也不在 Clear 前读旧内存）；
   - 防御性补齐：任何仍串联同目标 `CCU_RESOLVE` 组的路径在 `CCU_END_RESOLVE_GROUP` 后补发 `CCU_RESOLVE_CLEAN + WFI`。
2. **`emitter.cpp`（`L2389-L2967`）—— 修复 GMEM 融合回退 SYSMEM 的 `rp` 污染**：
   - 在 `L2389` GMEM 2-pass 融合尝试前保存 `p1_orig_rp`、`p1_orig_resolve_colors`、`p1_orig_resolve_mask`、`p1_orig_end_ci`；
   - 一旦 `L2715` / `L2719` / `L2777` 触发 `fallback_sysmem = true`，立即恢复 P1 原始 `rp`、`resolve_colors`、`resolve_mask`、`cur_end_ci`，保证 P1 与 P2 按各自原 `store_action` 独立完整执行。
3. **`pm4_a740_test.cpp` 回归单测**：
   - 单测 1：模拟台前调度非 16 对齐子矩形（`246×164` 渲染到 `512×512` UBWC4 RT，`LoadAction::Clear`），断言不发前置 `BLIT_EVENT_LOAD` 且走精确矩形 `CP_BLIT` resolve；
   - 单测 2：构造 GMEM 2-pass 融合后触发 `fallback_sysmem`，断言 P1 的 `STORE` 与 `resolve_mask` 100% 保留。

### Stage 3 — ObjC++ Driver (`NativeMetal/objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm`)

1. **移除同规格 `_popPrivateRtBOForFmt:` 上多余的 CPU `reset_ubwc_flag_plane`（`L4009-L4017`）**：
   - 恢复 `cd77` 零黑块行为：同宽高格式的 GPU 私有 UBWC4 RT 由下一轮 GPU Clear/Load 直接接管，不在 CPU 跨缓存域改写 flag；仅在跨规格/跨桶复用时走 Stage 1 完整清零 + UCHE 失效。
2. **退回 `cd77` `Volatile` `IOSurface` 立即淘汰策略 + `_vmObjectId` 命中核验（`L2025-L2031`, `L5872-L5933`, `L6243-L6417`）**：
   - 移除 2.0s `Volatile` 宽限保留，释放时遇到 `Volatile`/`Empty` 立即走异步 `BO_FREE` 淘汰；
   - `_idleIoSurfaceLru` 命中时额外校验 `mach_vm_region` 返回的 `_vmObjectId` 与 `_vmObjectOffset`，杜绝虚拟地址/ID 复用下的旧物理页映射。
3. **将 14 处 `_gpuReadOnly` / `PROT_READ` 硬中止改为安全升级或按需分流（`L4759`, `L19025..L24381`, `L25575`）**：
   - **`IOSurface` 派生纹理**：当 `_gpuReadOnly` 表面遇到 `generateMipmapsForTexture:`（`:21297`）、Blit 写入、Compute 写入或作为 Render Attachment 时，自动触发该 `NMV2IoSurfaceRoot` 的 RO -> RW 重映射升级，不再以 `NM_V2_ERR_INVALID_ARG` 中止整条 CB；
   - **`PROT_READ` `newBufferWithBytesNoCopy:`（如 `Assets.car`）**：仅作 SRV/UBO 绑定、或遇到保守 `useResource:Read|Write` / 无访问反射内核（`!hasRefl`）时不中止；若确实作为渲染附件、Blit 目标或明确反射为 `write`/`read_write` UAV，则自动回退到独立分配的 Owned Shadow Buffer 拷贝一份供 GPU 安全读写（既防 SMMU Fault，又避免丢弃 `Music.app` 图标与台前调度绘制）。
4. **运行时排障开关**：支持通过 `kern.bootargs` / 环境变量启用 `nm-no-gmem-fbfetch=1`、`nm-no-sds=1`、`nm-no-ib2=1`。
5. **`nmv2_objc_runtime_test.mm` 回归单测**：
   - 单测 1：`ShaderRead` 导入的 `IOSurface` 纹理调用 `generateMipmapsForTexture:` 与 `useResource:Read|Write` 自动升级 RW 并成功提交（`0` CB 中止）；
   - 单测 2：`mmap(..., PROT_READ)` `newBufferWithBytesNoCopy:` 绑定无反射内核与 `useResource:Read|Write` 不丢弃 draw，作为 Blit 目标自动安全走 shadow 拷贝；
   - 单测 3：`Volatile` `IOSurface` 释放即淘汰，不滞留 `_idleIoSurfaceLru`，且 `_vmObjectId` 变更不命中旧 root。

---

## 5. Packaging, Verification & Acceptance Plan

### Host Gates（Not run on hardware，全部必过）

1. **C++ PM4（ASan/UBSan + `-Werror`）**：`python3 NativeMetal/tools/run_cpp_tests.py` + `arm64e-apple-macos27.0 -O3 -DNDEBUG -Werror`。
2. **Rust 全工作区（`-D warnings` 0 警告）**：`RUSTFLAGS="-D warnings" cargo test --manifest-path NativeMetal/Cargo.toml --workspace --exclude runner-tablet --exclude backend-linux-msm` + `python3 NativeMetal/tools/verify_schemas.py`。
3. **ObjC++ 运行时与内存压测（2000 轮 `0` 泄漏、`dPorts=0`）**：`python3 NativeMetal/tools/run_objc_tests.py` + `arm64e-apple-macos27.0 -O3 -DNDEBUG -Werror`（`0` 禁用导入）。
4. **打包与独立预审（`boot-v4-payload.bigwin-cd80-perf-w23.img`）**：
   - 复用 `kernel.macho`（`8c69e89f…`）、`UniXNU-sheng`（`e0fee8d`）、`308/308` `NMAC v4` 种子；
   - 验证 `bare_blr = 0`、`rust_bra* = 0`、`0` 处 `ca-free-wakeup`、`unixnu.toml <= 994 B`、`9/9` `trustcache` CDHash、`Data UUID = 9862D68A-DD4D-4E4D-B046-8CDF1A344830` 不变、OS DMG 干净卸载、隐私扫描 `0` 泄漏。

### On-Hardware Acceptance（需用户当次同意 `fastboot boot`）

1. **视觉专项验收（用户实机确认）**：
   - 开启 **台前调度（Stage Manager）**，切换 `Activity Monitor`、`Music`、`Clash Verge`、`Safari`、`System Settings`，确认左侧缩略窗口完整清晰、无黑块、无边框抖动/花屏；
   - 静止观察与快速拖移窗口 30 秒，确认 **0 闪黑块、0 渲染抖动**。
2. **SSH 量化回归（同一局域网可达时）**：
   - `10/10` Metal/CA 套件全绿，确认 `icon_render.js` 中 **`Music.app` 恢复 `colour buckets = 7`**、`Activity Monitor` 恢复 `16`、`Safari` 恢复 `13`；
   - 复测 180 步受控 HUD 拖拽基准，确认保持 `~85 FPS` 拖拽帧率与 `~69 us` 基线 `BO_MAP` 收益，且无 `ca-free-wakeup=1` 112 FPS 空闲空转。
