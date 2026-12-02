# Cyberpunk 2077 实机 3D 异常渲染定位与本地/远端上游代码差异审计

- **日期**：2026-12-02
- **实机环境**：小米平板 6S Pro（`sheng`，SM8550 / Adreno 740 `0x43050a01`，12 GiB 机，macOS 27.3 `26C5035r`），RAM 启动 `cd83b-pr-sync-m60-12g`（SHA-256 `fdb93b88…`，`NativeMetal-integration` `local/integration-20261202-aaa` @ `9902421`，`CDHash=2c3bd40b…`，`bootsessionuuid=26128587-F5A9-4A5E-897E-0CE8C86C220D`，`hw.memsize=9.45 GiB`）
- **关联记录**：[`2026-12-02-cp2077-1524x1016-gpu-hang-freeze.md`](2026-12-02-cp2077-1524x1016-gpu-hang-freeze.md)（同次会话前序 221 s GPU hang/freeze 根因取证）
- **原始证据位置（本地忽略，不入库）**：`UniXNU/out/boot-logs/cd83b-cp2077-render-20261202/`（含两张实机全屏截图 `cp2077_live_1.png`、`cp2077_live_2.png`，左缘放大裁剪 `crop_left.png` 及现场状态 `01_live_capture.txt`）

---

## 1. 实机已确证现象（On hardware）

在 `1524×1016@2`（物理 `3048×2032`）全屏模式、狗镇白昼场景（`11:49 AM -> 11:50 AM`，任务 `YOU KNOW MY NAME / Enter the flooded tunnels.`）下连续抓取两张截图与驱动/内核遥测：

1. **3D 视口整体严重过曝纯白 + 四周酸黄绿周期性网格块**：
   - 3D 画面横向有效区域为 `x = 67..2979`（`2913 / 3048` px，左右各约 `67 px` 黑边）。
   - 3D 视口内通道饱和统计：
     - 纯白 `(R=255, G=255, B=255)`：**47.87%**（画面中心区达 **86.4%**，中位值 `255/255/255`）；
     - 纯黄 `(R=255, G=255, B<255)`：**25.80%**；
     - 亮绿 `(R<255, G=255, B<255)`：**10.39%**；
     - 其余未完全饱和像素呈现一致的 `G > R > B` 酸黄绿色偏（例 `(121,192,55)`、`(203,250,156)`、`(217,252,149)`）。
   - 画面并未冻结：间隔数秒的两帧截图之间，左缘有 **36.2%**、右缘有 **33.0%**、下缘有 **21.8%** 像素在实时变化；`Cyberpunk2077` CPU `185%–267%`，GPU 忙度 `84%–96%`，自前次 221 s hang 恢复后零新增 SMMU fault / GPU hang，`[bo memory] live_mib=3404–4151 peak_mib=4272 refused=0`，`vm.swapusage=1442.88M / 2048.00M`。
2. **所有 2D HUD / UI 叠加层 100% 正常**：
   - 右上小地图（含时间 `11:49 AM -> 11:50 AM` 走时）、任务目标文本、`750M`/`200M` 标记、左下快捷栏图标、右下按键提示及 `MANTIS BLADES` 图标全部清晰锐利、色彩正常。
   - **结论**：`GopFramebuffer` 扫描输出、`WindowServer` 合成、最终 swapchain 色彩空间以及 2D UI 绘制链路均正常；异常严格发生在 **2077 3D HDR 渲染 → 光照/雾效/曝光/后处理 → MetalFX/FSR3 管线内部（UI 合成之前）**。
3. **周期性网格精确对应内部 DRS 分辨率的 `8×8` / `16×16` 计算工作组**：
   - 对左缘非纯白区域做 `G-B` 空间自相关：`Y` 轴主峰 **`31 px`（`15.5 pt`，corr `0.57`）、`61 px`（`30.5 pt`，corr `0.60`）、`91 px`、`122 px`**，`X` 轴主峰 **`61 px`（`30.5 pt`，corr `0.36`）**。
   - 实机 `UserSettings.json`（`mtime = 04:54:05 PST`）关键配置：
     - `Resolution = 1524x1016`、`WindowMode = Fullscreen`、`VSync = Off`、`HDRModes = None`、`Gamma = 1.0`、`PaperWhiteLevel = -1.1175870895385742e-08`；
     - **`ResolutionScaling = MetalFX`**（`MetalFX = Dynamic`）、**`FrameGeneration = FSR3`**（`FSR3_FrameGeneration = True`）、**`DynamicResolutionScaling = True`**（`DRS_TargetFPS = 30`、`DRS_MinResolution = 51`、`DRS_MaxResolution = 65`）；
     - `VolumetricFogResolution = Low`、`ScreenSpaceReflectionsQuality = Low`、`AmbientOcclusion = Low`、`ColorPrecision = Medium`、`TextureQuality = Low`。
   - `1524×1016` 按 `~52%` DRS 内部渲染约为 `~800×533`（放大 `~3.82×` 至 `3048×2032`）：`30.5 / 3.82 ≈ 8.0` px、`61 / 3.82 ≈ 16.0` px —— 与内部 DRS 分辨率下的 **`8×8` / `16×16` 计算着色器分块**吻合。
4. **统一日志中的驱动报错（`org.unixnu.nativemetal`，PID `1723`）**：
   - `04:53:38.768`：`nmv2-err #0: driver error -5: copyFromBuffer:toTexture: MSAA or depth/stencil textures are unsupported`
   - `04:53:39.246`：`nmv2-err #1: CB complete error wrc=-5 fence=0 draws=0 dispatches=0 err=copyFromBuffer:toTexture: MSAA or depth/stencil textures are unsupported`
   - 命中点：`NativeAdrenoMetalV2.mm:18364`（与上游 PR `#30` 完全一致）。

---

## 2. 根因候选分析（区分已代码实证的机制与待实机验证假设）

> 当前会话为只读定位，尚未在平板上重启游戏做 A/B 二分；以下按排查优先级与证据强度排序，所有根因归属均待第 4 节 A/B 验证定锤。

### 候选 1（最高优先、最快验证）：游戏内 `MetalFX Dynamic` + `FSR3 FrameGeneration` + `DRS (51–65%)` 组合
- **事实依据**：
  - 实机截图中 `8×8`/`16×16` 网格周期精确锚定在内部 DRS（`~52%`）分辨率，且画面呈现全屏过曝 + 绿黄边缘偏移（典型曝光/亮度归约、光流/时间累积或 HDR 缓冲重投影异常特征）。
  - `NativeAdrenoMetalV2.mm:12462` 的 `newArgumentEncoderWithBufferIndex:` 仍返回 `nil`（与 PR `#30` 相同），且 `MetalFX.framework` / `FSR3` 在 `NativeMetal` 上未经任何实机或主机验证。
  - 另见 `UserSettings.json` 中异常微小负值 `PaperWhiteLevel = -1.1175870895385742e-08`（虽然 `HDRModes = None`，但重置时应一并排除）。
- **验证方式**：游戏设置内关闭 `FSR3 帧生成`、关闭 `MetalFX` 与 `动态分辨率缩放`，无需重启系统即可立即判定。

### 候选 2（本地 vs PR `#30` 最大行为分叉）：Adreno 740 默认将 `<16 draw` / 无深度 1x 通道留在 GMEM（PR `#30` 在 A750 上全走 SYSMEM）
- **代码实证**：
  - 上游 PR `#30`（`eac4625`，作者 `breezeczz` 在 SM8650 / Adreno 750 上验证 2077）在 `cpp/pm4-a740/src/emitter.cpp` 中将**全部** 1x 非 MSAA、非 FB-fetch 且含 `TILE6_3`/`UBWC_4` 或多 tile 的通道无条件短路为 `SYSMEM`。
  - 本地 `9902421` 在 `cpp/pm4-a740/src/emitter.cpp:1612-1673` 将该短路门控为 `is_a750_chip || NATIVE_METAL_PREFER_SYSMEM_1X=1`；在 Adreno 740 默认路径下，仅 `plan.total_tiles > 1 && rp.has_depth_stencil && early_draws >= 16` 才降级到 `SYSMEM`（外加 `604ffce` 仅将单 draw `Load+Store` 移到 `SYSMEM`）。
  - **直接影响**：2077 中所有全屏后处理、延迟光照、Bloom、自动曝光、体积雾合成、色调映射等 `<16 draw` 或无深度附件的 1x HDR（`RG11B10Float`/`RGBA16Float`/`R16Float`）通道，在我们的 A740 上全部落入 **GMEM 多 tile 重放 + GMEM Pass 融合 + `color_store_uses_cp_blit`（`gmem_a740.cpp:570-595` 在 DRS `render_w < att.width` 且未按 16×4 对齐时改走 `emit_gmem_store_cp_blit_resolve`）**，这是 PR `#30` 在 A750 跑 2077 时从未触达的执行路径。
- **验证方式（零重编，当前 `cd83b` 直接支持）**：给游戏进程注入 `NATIVE_METAL_PREFER_SYSMEM_1X=1`（完全对齐 PR `#30` 的渲染模式）或 `NATIVE_METAL_FORCE_SYSMEM=1`（强制全 SYSMEM）。

### 候选 3（上游共性缺陷，今日 `Allenwdk/NativeMetal` 已确认修复）：`air-to-nir` 未将 FP16 片元导数（`air.dfdx`/`air.dfdy`/`air.fwidth`）展宽为 FP32，且缺少 `air.fast_dfdx`/`air.fast_dfdy` 与细粒度 `ddx_fine`/`ddy_fine`
- **代码实证**：
  - 本地 `cpp/air-to-nir/src/air_to_nir.cpp:4542-4554`（与 `upstream/feat/a740-bringup` `87877ed` 及 PR `#30` `eac4625` 一致）对 `air.dfdx.*`/`air.dfdy.*` 直接发 `nir_ddx`/`nir_ddy`，未处理 `bit_size == 16` 展宽，也未匹配 `air.fast_dfdx.*`/`air.fast_dfdy.*`。
  - 实查本地 `UniXNU/.cache/mesa-work/src/freedreno/ir3/ir3_compiler_nir.c:3391-3412`，`ir3` 对 `OPC_DSX`/`OPC_DSY`/`OPC_DSXPP_MACRO` 固定写入 `cat5.type = TYPE_F32`；向其传入 16-bit SSA 会在 A7xx 上产生半精度/单精度寄存器类型错配，破坏片元导数输出（若参与法线、粗糙度、MIP 或高光/HDR 计算，极易注入极大值或 NaN 并经曝光/Bloom 放大）。
  - 查重发现 `Allenwdk/NativeMetal` 分支 `uke/clean-20261202`（2026-12-02 推送）刚合入 `cadfe4e`（`fix(air): lower fragment derivatives per Adreno lane`）与 `950c5ad`（`fix(air): widen half-precision derivatives before IR3 lowering`）专门修复该问题。

### 候选 4（本地相对 PR `#30` 新增的编译器/计算分发差异）
以下 4 项为本地 `9902421` 相对 PR `#30` 新增的代码路径（已通过主机单测与桌面实机验证，但尚未在 2077 负载下做单变量 A/B）：
1. **`052f9f1`（`promote_readonly_ssbo_can_reorder` + `address_space == 2` `ACCESS_CAN_REORDER`）**：将无写着色器的只读 device SSBO 与所有大 `constant` SSBO 提升为 `ACCESS_CAN_REORDER`（`ir3` 由 `ldib` 改为 preamble `stc` + TPL1 `isam.v`）。已核实 `descriptors_a740.cpp:634-668` 与 Turnip `tu_descriptor_set.cc:1141` 的 `FMT6_16_UINT` 布局一致，但 `isam.v` 走 TPL1 纹理缓存且 preamble hoist 行为不同于 PR `#30` 的 `ldib`。
2. **`5aae69c` + `f7736e2`（`SP_CS_NDRANGE_7` 非均匀 `dispatchThreads` 尾组裁剪）与 `11a1455`（`maxTotalThreadsPerThreadgroup` 按 `max_waves * 64` 限顶 + 本地间接数组强制展开/if-else 树）**：在 `1524×1016`（`1524 % 16 = 4`、`1016 % 16 = 8`）与 DRS `~800×533` 非 8/16 整数倍分辨率下会频繁走入非均匀 `dispatchThreads`；PR `#30` 始终按整组发射并恒返回 `maxTotalThreadsPerThreadgroup = 1024`。
3. **`9902421`（`NM_AIR_FLAG_TIER2_ARGBUF` 无条件开启）**：已在 `cd83b` 实机修复结构体 `air.indirect_buffer` 探针，但同时全局禁用了 4 处 Tier-1 `resolve_argbuf_ptr_field()`。
4. **`69bc240`（SCCP 函数常量死块剪枝）**，以及 PR `#30` 共有的 **`NM_AIR_PREAMBLE_GLOBAL_OPT`（可设 `=0` 关闭）**、**硬件 Sysmem LRZ（可设 `NATIVE_METAL_DISABLE_LRZ=1` 关闭）**、**UBWC（可设 `NATIVE_METAL_DISABLE_UBWC=1` 关闭）**、**计算 TPG 特化（可设 `NATIVE_METAL_DISABLE_CS_TPG_SPEC=1` 关闭）**。

### 候选 5（与 PR `#30` 共有的明确拒单）：`copyFromBuffer:toTexture:` 拒绝深度/模板或 MSAA（`-5`）
- 实机日志确证 PID `1723` 在 `04:53:38` 触发该报错并中止整条命令缓冲（`wrc=-5`）。虽然 PR `#30` 同样拒绝，但若 2077 依赖该拷贝初始化某张深度/模板资源，残留未初始化内容可能影响后续依赖深度的光照/雾效/SSR/升采样通道。

---

## 3. 本地代码与远端上游的完整差异清单（2026-12-02 核实）

### 3.1 核心图形仓：`NativeMetal-integration`（`local/integration-20261202-aaa` @ `9902421`）

| 对照基线 | 远端分支 / PR | 提交 | 与本地 `9902421` 关系 |
|---|---|---|---|
| **上游主活跃分支** | `UniXNU/NativeMetal` `feat/a740-bringup` | `87877ed` | 本地 **ahead 105 / behind 0**（上游尚未合并我们的 `#61–#63` 及 `breezeczz` 的 `#30`/`#19`） |
| **上游 AAA / 2077 开放 PR** | `UniXNU/NativeMetal` PR `#30`（`breezeczz`，A750 实测） | `eac4625` | PR `#30` 的 5 个提交已**完整人工移植**至本地（`1bd9f0e..7df13a5` + `64f44f4`；0 个缺漏文件/ObjC 方法/环境变量），另叠加本地桌面 PR `#61–#63` 与 `9902421`（共 55 文件 `+21,582 / -1,551`） |
| **上游其它开放分支** | `UniXNU/NativeMetal` PR `#19`（`breezeczz`） | `516d1c0` | `#30` 为 `#19` 超集 |
| **社区其它活跃分支** | `Allenwdk/NativeMetal` `uke/clean-20261202` | `a93b889` | 含今日新增的 `cadfe4e` / `950c5ad`（片元导数细粒度 + FP16 展宽）及 Uke(A732)/ASTC 改动；本地尚未引入 |

**本地 `9902421` 相对 `upstream/pr/30`（`eac4625`）的全部实质行为差异**：
1. **`pm4-a740` & `metal-plan`（渲染路径与硬件发射）**：
   - **A740 GMEM vs A750 SYSMEM 1x 短路（最大行为差异）**：`emitter.cpp:1612-1673` 在 A740 默认仅对 `total_tiles > 1 && has_depth_stencil && early_draws >= 16` 走 `SYSMEM`，其余 `<16 draw` / 无深度 1x 通道走 GMEM（而 PR `#30` 在 A750 上将所有 1x tiled/UBWC/多 tile 通道直接走 `SYSMEM`）；`NATIVE_METAL_PREFER_SYSMEM_1X=1` 可切回 PR `#30` 行为。
   - **GMEM 扩展路径**：精确矩形 1x `color_store_uses_cp_blit`（`gmem_a740.cpp:570-595`）、GMEM scissor-union 裁剪（`bb52847`）、单 draw `Load+Store` 走 SYSMEM（`604ffce`）、非对齐线性 1x 目标不加载时留 GMEM（`0d55eab`）、`FB-Fetch` `SB6_FS_TEX` 顺序重排（`8616728`）与 GMEM 融合接缝清理 SDS。
   - **渲染/计算/拷贝修复**：`NM_CMD_BIND_RENDER_PIPELINE` 清零 `pstate.last_pf_valid`（`5abe866`，修 Photos 网格花屏）；`SP_CS_NDRANGE_7` 非均匀 `dispatchThreads` 尾组裁剪（`5aae69c`/`f7736e2`）；IB1 段尾/批尾统一 `CCU_CLEAN` + `CACHE_FLUSH7`；非整块 `BC1–BC7` 原始块拷贝（`900c1a7`）；`GBGR422`/`BGRG422` 4:2:2 原始 16-bit blit（`345544f`）；`B5G6R5`/`A1BGR5`/`ABGR4`/`BGR5A1` 压缩 16-bit 格式；`RGB9E5` A2D 清屏走 `R32_UINT`；`R8`/`RG8` sRGB GMEM 清屏与 NaN 清屏归零；单层 UBWC/tiled 数组 pitch 兼容（`549d95a`）；发射失败位点诊断 + `nm-emit-replay`。
   - **A740 vs A750 芯片分叉（PR `#30` 与本地共用逻辑，但在两款芯片上执行不同分支）**：`ib_writer.cpp:625,665,745`（A750 发 `CACHE_CLEAN + CACHE_INVALIDATE7`，A740 发 `CACHE_FLUSH7`）、`ib_writer.cpp:832-1050`（A740/A750 硬件 chicken bits、`UCHE_CACHE_WAYS`、`emit_a750_vpc_attr_buf`）、`NativeAdrenoMetalV2.mm:21774`（A750 每次发 bindless 时额外重发 VS/FS 常量 UBO 与立即数）。
2. **`air-to-nir`（着色器编译器）**：
   - **`9902421` `NM_AIR_FLAG_TIER2_ARGBUF`**：全局启用 Tier-2 `air.indirect_buffer -> GlobalAddr` 路径（门控 4 处 Tier-1 `resolve_argbuf_ptr_field()` 并补齐 `LocalAlloca` 64-bit 指针读写），缓存版本 `v21-a750r3`。
   - **`052f9f1` 只读 SSBO 重排**：`promote_readonly_ssbo_can_reorder()` + `address_space == 2` 设 `ACCESS_CAN_REORDER`（`ldib -> preamble stc + isam.v`）。
   - **`11a1455` 间接局部数组消解与 CS 占用率反射**：开启 `force_indirect_unrolling |= nir_var_function_temp` + `nir_opt_loop_unroll`（8 轮）+ `nir_lower_indirect_derefs_to_if_else_trees(..., 128)`，并暴露 `max_waves` / `NM_AIR_REFL_CS_HAS_BARRIER`。
   - **`69bc240` SCCP 函数常量死块剪枝**、资源数组参数指针支持（`c593ebb`）、`max_bases 16 -> 32`、同包 sibling 可见函数解析、元数据反射 C-ABI 与 `--fc-manifest`。
3. **`rust` & `objc`（运行时、配额与测试）**：
   - **12 GiB 机型内存配额调整**：`NATIVE_METAL_MAX_PVTMEM_MIB` 默认 **`192 MiB`**（PR `#30` 为 `256 MiB`）；`<=10 GiB` 可见内存下动态常驻 VRAM 上限 **`48%`**（PR `#30` 为 `55%`）。
   - **提交与并发**：`Method 21` 160-BO 弹性提交清单、`PlanArenas` 池化、调用者 QoS 异步编译队列（限并发 3）、RT 完成执行器、`NMV2Object` / `MTLFunctionReflection` / `MTLLinkedFunctions.preloadedLibraries` / CoreImage 滤镜 SPI、`useResource:` 对 GPU-RO 资源的写声明降级为读（而非中止 CB）、`setCullMode:`/`setFrontFacingWinding:`/`setTriangleFillMode:` 同步置 `_vertexBuffersDirty`、以及主机 ObjC++ 测试套与 `nm-gpubench`。

### 3.2 其余 7 个仓库相对远端上游的差异汇总

| 仓库 | 本地分支 @ 提交 | 上游对照分支 @ 提交 | 相对上游 | 核心差异摘要 |
|---|---|---|---|---|
| `UniXNU/drivers/Adreno740` | `local/owned-map-on-18384cb` @ `4eaecdc` | `origin/main` @ `18384cb` | ahead 6 / behind 0 | PR `#33`：`Method 21` 160-BO 清单、无锁显示围栏唤醒、`BoImport`/`BoFree` 移出 `g.lock`、$O(P)$ 别名预检、owned-page map 覆盖内核区下界（注：已确证 221 s hang 卡死来自上游既有的 `snapshot()` `findIb2`/`findFault` 逐 dword 映射，非本地这 6 提交引入） |
| `UniXNU/drivers/GopFramebuffer` | `local/perf-on-96c1834` @ `5ddf55a` | `origin/main` @ `96c1834` | ahead 2 / behind 0 | `g.lock` 争用时无锁 ring fence 回退、8 ms IRQ 安全定时器、`native_legacy_panel_off` |
| `UniXNU` | `main` @ `4fdcf5a` | `upstream/main` @ `1377404` | ahead 77 / behind 41 | 本地 12 GiB 9 GiB 窗口/Swap/4K 代码签名/Music C++ EME/子模块指针（`DarwinBoot` `2f804f7`、`Adreno740` `4eaecdc`、`GopFramebuffer` `5ddf55a`、`ArmCpu`）+ 同步 `#342`/`#345` |
| `UniXNU-sheng` | `main` @ `36ba8c2` | `upstream/main` @ `9a69dc2` | ahead 134 / behind 22 | 本机 12 GiB `board.toml`、`appstoreagent` 文本修复、`__DATA` 堆分配、`Method 21` 帧底频 + 同步 `#162`/`#166`/`#167`/`#169` 与 3 个子模块 PR（`ShengNovatekTouch#6`、`ShengHidInput#8`、`Ath12kWifi#16`） |
| `UniXNU-sm8550-common` | `main` @ `2dc650c` | `upstream/main` @ `2dc650c` | ahead 0 / behind 0 | 与上游完全一致 |
| `uefi-sheng` | `sheng` @ `1f116c58` | `upstream/sheng` @ `4e782bdc` | ahead 4 / behind 0 | 12 GiB `0xB00000000` 9 GiB bank1 映射与 M6.0 R1 12 GiB ABL FDT 加固（已编入 `cd83c`，尚未上机；当前运行中的 `cd83b` 仍为前版 `a373c64a`） |
| `LLM-Docs` | `main` @ `7c08b71` | `upstream/main` @ `9a11374` | ahead 0 / behind 4 | 本地零提交；上游多 4 个 `m2v` 文档记录提交，本地开放 PR `#8` |

---

## 4. 建议实机最小 A/B 隔离步骤（无需重编，当前 `cd83b` 即可直接执行）

按耗时从低到高，每步只改一个变量并截图核对 3D 画面：

1. **A/B-1（游戏内设置，最快）**：关闭 **`FSR3 帧生成`**、关闭 **`MetalFX`** 与 **`动态分辨率缩放`**（切为原生分辨率渲染；可顺手重置显示页校准消除负 `PaperWhiteLevel`）。
   - 若恢复正常 → 锁定问题在 `MetalFX` / `FSR3` 升采样或帧生成链路（而非基础 3D 渲染）。
2. **A/B-2（隔离最大本地分叉：A740 GMEM vs PR `#30` SYSMEM）**：在终端或 Steam 启动项加 `NATIVE_METAL_PREFER_SYSMEM_1X=1`（再测 `NATIVE_METAL_FORCE_SYSMEM=1`）。
   - 若恢复正常 → 100% 锁定本地 A740 GMEM 路径（多 tile HDR / GMEM Pass 融合 / `color_store_uses_cp_blit`）。
3. **A/B-3（隔离 PR `#30` 与本地共有的运行时开关）**：依次单变量测试 `NM_AIR_PREAMBLE_GLOBAL_OPT=0`、`NATIVE_METAL_DISABLE_LRZ=1`、`NATIVE_METAL_DISABLE_UBWC=1`、`NATIVE_METAL_DISABLE_CS_TPG_SPEC=1`（均需配合临时缓存目录 `NATIVE_METAL_CACHE_DIR=/tmp/nm-ab-test` 或 `NATIVE_METAL_DISABLE_DISK_CACHE=1` 避免命中旧 `.nmir3`）。
4. **若 A/B-1..3 仍复现（需重编验证项）**：
   - 首选移植 `Allenwdk/NativeMetal` `cadfe4e` + `950c5ad`（FP16 `dfdx`/`dfdy` 展宽为 FP32 + `ddx_fine`/`ddy_fine` + `air.fast_dfdx`/`fast_dfdy`）；
   - 次选单变量回退/开关验证本地编译器与计算分发差异（`052f9f1` `ACCESS_CAN_REORDER`/`isam.v`、`5aae69c` `SP_CS_NDRANGE_7` 非均匀尾组、`11a1455` `max_waves` 限顶、`9902421` `NM_AIR_FLAG_TIER2_ARGBUF`）。
