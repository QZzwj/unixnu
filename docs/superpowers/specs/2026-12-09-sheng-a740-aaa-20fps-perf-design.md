# `sheng`（SM8550 / Adreno 740）AAA 游戏与 20+ FPS 后续性能优化设计文档

日期：2026-12-09  
状态：设计草案（待分阶段实机取证与逐项 A/B 落地）  
适用平台：小米平板 6S Pro（`sheng`，SM8550-AB，本机 12 GiB LPDDR5X，Adreno 740 `chip_id=0x43050a01` 峰值 `680 MHz`，4 KiB 页，macOS 27.3 `26C5035r`）  
关联文档：[`HANDOFF.md`](../../../HANDOFF.md)、[`docs/superpowers/specs/2026-11-29-native-metal-perf-design.md`](2026-11-29-native-metal-perf-design.md)、[`LLM-Docs/native-metal/SHENG_120FPS_ROADMAP.md`](../../../LLM-Docs/native-metal/SHENG_120FPS_ROADMAP.md)

---

## 1. 背景、实测基线与差距归因

### 1.1 `sheng` 实机演进与对标基线（Cyberpunk 2077 `-benchmark -skipStartScreen`）

所有本地对比均在 `Custom/Low`、`FSR2 Performance`、`Fullscreen`、热 `v34` 着色器缓存下采集：

| 里程碑 / 平台 | 分辨率 | GPU / 关键配置 | Avg FPS | Min / Max | P50 / P95 / P99 (ms) | 1% Low | 关键观测 |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| `sheng` `cd85` | `1024×768` | A740 `680 MHz`, SYSMEM | `10.57` | — | — | — | PR #71 与 LLCC 前基线 |
| `sheng` `cd88bf` | `1024×768` | +PR #71 FastSync（无 LLCC / CPUSS 限频） | `13.05` | `8.52 / 20.50` | `72.04 / 117.35 / 151.64` | — | GPU 68% 时长被 CPUSS 压在 `L4 (414 MHz)` |
| `sheng` `cd88bg` | `1024×768` | +SM8550 GPU LLCC v4.1 + DCVS 解耦 + CCU 修复 | `16.68` | `9.95 / 27.53` | `57.30 / 100.45 / 125.44` | `7.97` | GPU `L8` 94.7%，但 `gpu_busy` 仅 66.2%（CPU/L3 饥饿） |
| `sheng` `cd88bh` | `1024×768` | +解除 AAA CPU/L3 饥饿 + `gpu-preempt=1` + `sched=YES` | **`17.55`** | `11.06 / 30.14` | `53.99 / 90.39 / 118.17` | `7.10` | `gpu_busy 82.6%` / `L8 100%`，但 `prio=2` 触发全屏抖动 |
| `sheng` `cd88bi` | `1024×768` | `priority=1` 进 Ring 0 + `sched=NO` / `sched=YES` | `16.63 / 16.69` | `10.67 / 26.02` | `56.69 / 93.74 / 126.12` | `6.99` | 全屏零抖动；热态 LMh 压频 + 后台常驻略降 ~0.9 FPS |
| `sheng` `cd88bj` (A) | `1024×768` | 90W MiPPS 快充中（`SoC 74%→77%`，旁路未介入） | `14.39` | `8.68 / 23.08` | `64.28 / 115.15 / 150.57` | `5.94` | 双电荷泵 ~35–40 W 发热压垮 LMh（`d1=844 / d2=1132 MHz`） |
| `sheng` `cd88bj` (B) | `1024×768` | `SoC=85%` PMIC 自动旁路生效（`fcc=0`, `pmp=0/0`） | **`16.40`** | `10.29 / 25.65` | `57.36 / 97.14 / 126.34` | `7.02` | 同机 A/B **`+14.0%`**，GPU `therm_cap` 降 `-71.6%` |
| `caihong` v208（对标） | `1024×724` | SM8650 / **A750 `903 MHz`**, 16 KiB, **HW-VSC+GMEM+LRZ** | **`29.61`** | `20.30 / 41.52` | — | — | 上游 [UniXNU/NativeMetal#71](https://github.com/UniXNU/NativeMetal/pull/71) 实测 |

### 1.2 为什么 `caihong` 能到 `29.61 FPS`：硬件上限 vs 剩余软件空间

按硬件规格折算：
- **GPU 主频差**：A740 `680 MHz` vs A750 `903 MHz`（`680 / 903 = 0.753`）；
- **像素量差**：`1024×768`（`786,432 px`）vs `1024×724`（`741,376 px`，我们多 `+6.1%`）；
- **GPU 微架构同频差**：A750（`a7xx_gen3`）相对 A740（`a7xx_gen2`）在 AAA 3D 负载下同频约 `+10–15%`；
- **CPU / 页大小差**：SM8650（1×X4 `3.30 GHz` + 5×A720 + L3 `2.04 GHz` + **原生 16 KiB 页**）vs SM8550（1×X3 `2.96 GHz` + 4×Gold + L3 `1.80 GHz` + **4 KiB 页**，SMMU/TLB/缓存维护 span 为 4×）。

仅硬件与分辨率折算：`29.61 × (680/903) × (741376/786432) / 1.12 ≈ 18.8 FPS`（对应 `1024×724` 约 `~20.0 FPS`）。  
当前 `sheng` 仅靠纯 **SYSMEM** 渲染已达 `16.40–17.55 FPS`，但在 **NativeMetal A740 渲染管线、IR3 编译器与 SM8550 热稳态调度** 上，仍保留 4 类高价值未解锁优化点——其中 **A740 HW-VSC + GMEM+VSC HW LRZ** 是唯一具备把 `sheng` 推进 **`19–21+ FPS`** 的软件级杠杆。

### 1.3 设计原则与红线

1. **先测量再改代码**：任何 GMEM/SYSMEM 路由或 IR3 变更前，必须先跑 `NATIVE_METAL_PROFILE_PASSES=1` 与 19 路硬件性能计数器拿到逐 pass 毫秒账本。
2. **零稳定性与桌面回归**：硬门禁为 `0` GPU 挂起、`0` SMMU 错、`0` `nmv2-err`、`[gpu llcc] fail=0`、WindowServer / Steam / 2077 全屏零闪烁与零抖动、内核非代码 `__TEXT` 余量保持安全。
3. **每个优化点自带一键回退开关**：用户态用环境变量，内核态用 boot-arg（字符串统一放 `__DATA_CONST,__const`，零 `__TEXT` 侵蚀），确保单次 RAM 启动内即可完成 A/B 对照。
4. **主机单测先行**：所有 PM4/AIR/ObjC/内核策略改动均须配套 ASan/UBSan 主机测试，未通过主机测试不编镜像。

---

## 2. Phase 0：观测基线与纯净对照（零代码改动）

在改动任何渲染路径前，先建立可复现的逐 pass 与硬件计数器基线：

### 2.1 P0-1：`NATIVE_METAL_PROFILE_PASSES=1` 逐 Pass GPU 耗时剖析

- **既有基础设施**：`NativeMetal/cpp/pm4-a740/src/emitter.cpp:131,1960,4187,4544,4813` 与 `NativeMetal/rust/native-metal-v2-ffi/src/lib.rs:7979` 已内建基于 `CP_ALWAYS_ON_COUNTER` 的逐 pass 时间戳采集，支持环境变量 `NATIVE_METAL_PROFILE_PASSES=1` 或运行时触发文件 `/tmp/nm_prof_trigger_<pid>`。
- **采集目标**：在 2077 基准稳态段抓取连续 3–5 帧完整 pass 列表，按**累计 GPU ms 降序**统计：
  1. SYSMEM pass vs GMEM pass 数量、占比与累计毫秒数；
  2. 每个高耗时 pass 的特征：分辨率、tile 数、draw 数、附件格式/布局（`UBWC4`/`TILED6_3`/`LINEAR`）、`Load`/`Store` 动作、是否含深度/模板与 `LRZ` 激活状态（`pe.flags & (1<<1)`）；
  3. 识别 TOP 10 耗时 pass（预期集中在 G-buffer、光照合成、阴影贴图、FSR2 Compute 与后处理）。
- **产出**：确定究竟有多少毫秒浪费在 SYSMEM 带宽（可被 GMEM+VSC 吃掉）、多少在 Compute/FSR2（需靠 IR3/带宽/LMh 解决）。

### 2.2 P0-2：Adreno 740 硬件性能计数器画像

- **既有基础设施**：`UniXNU/drivers/Adreno740/NativeGpuPerfCounters.h` 已实现 19 路 A7XX BR 计数器采集计划。
- **关注指标**：LPDDR5X 读写流量（GB/s）、LLCC SCID 9/11 命中率、UCHE 失效率、SP ALU 利用率与失速周期占比、LRZ 剔除像素率。
- **判定分支**：
  - 若 LPDDR5X 带宽或 UCHE stall 占主导 → **Phase 1（HW-VSC+GMEM+LRZ）与 P2-1/P2-3（GMEM clear + Shared-RT UBWC）为绝对最高优先**；
  - 若 SP ALU / 前端指令发射占主导 → **同步提前 P2-2（preamble consts）与 P2-4（IR3 spill / `ir3_safe` 审计）**。

### 2.3 P0-3：纯净环境基准标定 + `946d6db` 镜像基线

- 将已合入并过 7/7 主机测试的 `UniXNU-sheng @ 946d6db`（自动 PMIC 旁路门槛 `SoC >= 60%`、`80 °C` 触发 / `70 °C` 退出）编入新基线镜像。
- 固定标准测试 SOP：退出 Steam CEF / Maps / Music 等重后台进程，插电且确认 `smart_chg` 自动旁路激活（`fcc=0`, `pmp=0/0`），分别采集 **`1024×768`**（历史主口径）与 **`1024×724`**（对齐 `caihong` 口径）凉/热各 1 轮，消除先前后台进程与充电热带来的 ~1–2 FPS 噪声。

---

## 3. Phase 1：主攻项 — 解锁 A740 HW-VSC + GMEM+VSC HW LRZ（预计 `+15%..+25%`）

这是 `caihong`（A750）从 `18.69 FPS` 跃升至 `26.56 → 29.61 FPS` 的核心软件引擎，也是当前 A740 上**唯一明确关闭的高收益渲染路径**。

### 3.1 现状与历史冻结事实

- **当前门控位置**：
  - `NativeMetal/cpp/pm4-a740/src/emitter.cpp:76–87`：`hw_vsc_disabled(chip_id)` 当 `chip_id != NM_ADRENO750_CHIP_ID` 默认返回 `true`（环境变量 `NATIVE_METAL_DISABLE_HW_VSC=0` 可覆盖）。
  - `NativeMetal/rust/native-metal-v2-ffi/src/lib.rs:7919`：`vsc_bo`（8 MiB）在 A740 默认不分配。
  - `NativeMetal/cpp/pm4-a740/src/emitter.cpp:2590–2645`：GMEM+VSC HW LRZ 及跨 pass LRZ 因依赖 `!hw_vsc_disabled(chip_id)` 连带关闭。
- **历史失败现场（`cd88bf` 实机探针）**：以 `NATIVE_METAL_DISABLE_HW_VSC=0` 进入 2077 3D GMEM 渲染仅 ~11 s（`gmem=8,434`, `gpu=86.0 °C`, `bo=3,025 MiB`, `hangs=0`）即发生整机硬冻结/重启。

### 3.2 三大根因假说与零重编二分排查矩阵

`cd88bf` 当时有三个未隔离的变量，必须通过严格控制变量法逐一剥离，**不得盲改代码**：

| 假说 | 机理与代码定位 | 隔离验证实验（按顺序执行） | 判定依据 |
| --- | --- | --- | --- |
| **H1：双环抢占 × VSC 状态冲突** | `cd88bf` 运行于 **`gpu-preempt=2`**（2077 在 Ring 1，WindowServer 在 Ring 0 120 Hz 抢占）。`NativeAdrenoPreempt.cpp:9` 写 `LEVEL(1) \| USES_GMEM \| SKIP_SAVE_RESTORE \| STOP`，而 `gmem_a740.cpp:2212–2289` 切入 `RM6_BIN_VISIBILITY` + `CP_SET_MODE(1)` + `VSC_BINNING_START..END`，A740 SQE 在 `BINNING_PASS` 中被 Level-1 抢占极易卡死或丢 VSC 伪寄存器。 | **实验 1A**：在已改 `gpu-preempt=1` + `priority=1`（同 Ring 0 FIFO、0 抢占）的镜像下跑 `NATIVE_METAL_DISABLE_HW_VSC=0 NATIVE_METAL_DISABLE_GMEM_LRZ=1`。<br>**实验 1B**：若 1A 仍冻，用 boot-arg **`gpu-preempt=0`**（纯单环，与 `caihong` 对齐）复测。 | 若 `gpu-preempt=0` 或同 Ring 0 不再冻结 → 确诊为双环抢占与 VSC/Binning 冲突；解决方案为在 `RM6_BIN_VISIBILITY` 期间屏蔽抢占或修复 A740 抢占记录/VSC 恢复。 |
| **H2：A740 (`a7xx_gen2`) vs A750 (`a7xx_gen3`) VSC PM4 编码/寄存器差异** | `gmem_a740.cpp:2156–2295` 与 `2600–2652` 是按 A750 实机调通的，A740 分支仅做过编译/单测未在真机调稳。需逐行对照 Mesa `85fda3b36405` Turnip `tu_cmd_buffer.cc` A740 路径核对 5 处高疑点：<br>① `gmem_a740.cpp:2634` A740 4-dword `CP_SET_BIN_DATA5_OFFSET`（`NO_ABS_MASK`）的 `VSC_MASK(1u)` vs `slot_mask`、`VSC_N(slot)` 字段含义及 A740 `has_abs_bin_mask` 属性；<br>② `gmem_a740.cpp:2158–2167` `CP_SET_PSEUDO_REG` 在 `CONCURRENT_BIN_DISABLE` 下 A740 是否需同时写 `A6XX_VSC_PIPE_DATA_{DRAW,PRIM}_BASE` / `VSC_SIZE_BASE` 实寄存器或 `UNK_STRM_ADDRESS`（`adreno_pm4.xml:1909–1916`）；<br>③ `gmem_a740.cpp:2243` `REG_A7XX_VSC_UNKNOWN_0D08 (0x0d08)` 在 A740 是否合法/需特定值；<br>④ `VSC` 8 MiB BO 缓冲区溢出风险：`NM_A740_VSC_PRIM_STRM_PITCH` / `DRAW_STRM_PITCH` 在 2077 百万三角形场景是否写穿导致 SMMU/SoC 总线锁死；<br>⑤ **多命令队列共享单 `vsc_bo` 竞态**：`lib.rs:7924–7969` 设备级仅维护 1 份 `g.vsc_bo`，需确认不存在双环/跨队列并发覆写。 | **实验 2A**：先在最小 3D 场景（`nm_gpubench` / 简单多 tile 3D pass，`NATIVE_METAL_LOG_VSC=1`）验证 A740 HW-VSC 是否 100% 像素正确且不冻结。<br>**实验 2B**：若简单场景正常而 2077 11 s 冻结 → 重点查 **④ VSC 流缓冲区溢出**（抓 `kern.unixnu_prev_log` + 调大 `vsc_bo` 至 16–32 MiB 验证）与 **⑤ 并发竞态**。<br>**实验 2C**：若简单 3D 立即冻结 → 逐项比对 Mesa Turnip `a740` `.rd` 抓包定位 ①②③ 寄存器编码错误。 | 最小 3D 场景 64-bit FNV-1a 像素校验与非 VSC GMEM/SYSMEM 逐像素一致，且 2077 连续 3 轮零挂起、零 SMMU 错、零硬冻结。 |
| **H3：GMEM+VSC HW LRZ 触发冻结** | `emitter.cpp:2590–2645` 在开启 HW-VSC 时会同步激活 `gmem_lrz_eligible` 及 `LRZ_FLUSH_INVALIDATE`（`gmem_a740.cpp:2274`），A740 上 `lrz_scratch_bo` 跨 pass 复用或 `RB_LRZ_CNTL` 状态机可能与 VSC 冲突。 | **实验 3**：在实验 1A/2A 中始终先带 `NATIVE_METAL_DISABLE_GMEM_LRZ=1` 单独验证纯 HW-VSC；纯 VSC 稳定后，先开单 pass GMEM-LRZ（带 `NATIVE_METAL_DISABLE_CROSS_PASS_LRZ=1`），最后再开跨 pass LRZ。 | 分层定位问题归属：纯 VSC vs 单 pass GMEM-LRZ vs 跨 pass LRZ。 |

### 3.3 安全解锁策略（根因修复后）

1. **分级放开**：
   - Stage 1：仅对**多 tile 瞬态深度 3D pass**（`plan.total_tiles >= 2 && has_transient_depth && early_draw_count >= 4 && <= 512`）启用 A740 HW-VSC；
   - Stage 2：按 Phase 0 pass 成本数据，放开 A740 `keep_vsc_transient`（多 tile UBWC4/TILED6_3 G-buffer / 光照 / 阴影 pass）；
   - Stage 3：启用 A740 GMEM+VSC HW LRZ 与跨 pass LRZ。
2. **保留回退与单测**：保留 `NATIVE_METAL_DISABLE_HW_VSC=1`、`NATIVE_METAL_DISABLE_GMEM_LRZ=1`、`NATIVE_METAL_DISABLE_CROSS_PASS_LRZ=1`；在 `pm4_a740_test.cpp` 补齐 A740 VSC 包序列与边界测试（含双模式 ASan/UBSan）。

---

## 4. Phase 2：不依赖 HW-VSC 的高确定性 `NativeMetal` 优化（预计合计 `+4%..+10%`）

即使 Phase 1 尚在排查中，以下 4 项均可在现有 SYSMEM/GMEM 架构下独立推进与 A/B 验证：

### 4.1 P2-1：无 VSC 场景的 GMEM / SYSMEM 成本模型与 `gmem_clear_ubwc` 迁移

- **代码定位**：`NativeMetal/cpp/pm4-a740/src/emitter.cpp:2469–2530`、`NativeMetal/cpp/pm4-a740/src/gmem_a740.cpp`。
- **当前问题**：
  - `a750_gmem_clear_ubwc`（`emitter.cpp:2469`，`has_tiled_or_ubwc && any_clear && !any_load && !has_indirect_draw`）目前硬编码 `is_a750_chip`。在 A740 上，这类 `Clear + Store`（无 Load）的 UBWC4/TILED6_3 少 draw / 少 tile pass 被 `a740_hdr_or_heavy_depth` 或 `a740_high_tile_color_early` 踢入 SYSMEM，白白付出一次全屏 DDR 清屏写带宽 + 后续混合读改写带宽（`caihong` 实测单此一项省 `2.6 GB/s` 与 `0.2 ms/pass`）。
  - 同时，无 VSC 时不能把 `>4 tiles` 且高 draw 数的复杂 3D pass 盲目放回 GMEM（会放大 `N_draws × N_tiles` 顶点重放）。
- **设计方案**：
  - 对 **`plan.total_tiles <= 4`**（或小 draw 数 `<= 8` 的全屏清屏后处理 / MRT=2 光照 pass），为 A740 启用 `a740_gmem_clear_ubwc` 路径（通过环境变量 `NATIVE_METAL_DISABLE_A740_GMEM_CLEAR_UBWC=1` 可一键关闭）；
  - 结合 Phase 0 `NATIVE_METAL_PROFILE_PASSES=1` 的真实毫秒账本，校准 `a740_hdr_or_heavy_depth`（当前 `early_draw_count >= 16`）与 `a740_high_tile_color_early`（当前 `total_tiles > 4`）的临界点，做到“逐签名实测胜出才入表”。

### 4.2 P2-2：评估 A740 `load_shader_consts_via_preamble`（VS/FS 立即数入 Wave-0 Preamble）

- **代码定位**：`NativeMetal/cpp/air-to-nir/src/air_to_nir_cabi.cpp:251–258`、`NativeMetal/cpp/air-to-nir/src/ir3_pipeline.cpp:1380`。
- **现状**：目前仅 `chip_id == NM_AIR_CHIP_ADRENO_750` 启用专用图形编译器 `ir3_gfx`（`load_shader_consts_via_preamble = true`），把 100% VS/FS shader 立即数降为 wave-0 preamble 中的 `mov + stsc`，彻底省去每次管线/draw 的 `CP_LOAD_STATE6(ST6_CONSTANTS)` 包发射与 HLSQ 常量加载开销。
- **可行性与风险**：
  - 需核查 Mesa `85fda3b36405` `freedreno_devices.py` 中 `a740`（`a7xx_gen2`）硬件对 `stsc` / wave-0 preamble 立即数加载的支持情况，以及 `ir3_imm_const_to_preamble()` 在 `a740` 下是否与 `SP_GFX_BINDLESS_BASE` 跨 draw 更新冲突（`air_to_nir_cabi.cpp:249` 在 A750 通过保持 `has_early_preamble = false` 规避）。
  - **落地路径**：先增加 opt-in 开关 `NM_AIR_ENABLE_A740_PREAMBLE_CONSTS=1`（动态区分缓存修订串避免污染 `v34` 缓存），完成 `test_air_v6_unit`（ASan/UBSan）+ 实机 WindowServer / Chrome / 2077 / Geekbench 像素验证与性能 A/B；仅在零渲染伪影且确有净收益时再设为 A740 默认并同步重编 308 份预置 `.nmir3` 种子（`v35`）。

### 4.3 P2-3：A740 `Shared-RT UBWC 4.0` 条件安全放开

- **代码定位**：`NativeMetal/objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm:1041–1047`（`nm_v2_shared_rt_ubwc_allowed`）。
- **现状**：`cd88bg` 因担忧 `_internalUploadQueue` 独立提交路径与主队列产生无序 A2D blit 导致 UI 闪烁，在 A740 默认关掉了 Shared-RT UBWC 4.0（保留 Private/Memoryless RT 的 UBWC 4.0 与环境变量 `NATIVE_METAL_DISABLE_SHARED_RT_UBWC=0`）。
- **设计方案**：
  1. 先用 `NATIVE_METAL_DISABLE_SHARED_RT_UBWC=0` 在当前 `cd88bj` 上对 2077 做零重编 A/B，量化游戏对 `MTLStorageModeShared` RT 压缩带宽的真实收益（如果 2077 95%+ RT 已是 `Private`，收益小则直接放弃，不增复杂度）；
  2. 若实测收益 `>= 3%`，则修复 `_internalUploadQueue` 同步边界：在 `replaceRegion:` / `getBytes:` 走 GPU 暂存路径前，严格等待或串行化主队列对该纹理的最新写 fence，或把非 IOSurface 的单队列共享 RT 纳入 UBWC 4.0 白名单，并跑 Steam / WindowServer / 2077 零闪烁验证。

### 4.4 P2-4：A740 IR3 热点着色器 `ir3_safe` 命中率与 `PVT_MEM` Spill 审计

- **代码定位**：`NativeMetal/cpp/air-to-nir/src/air_to_nir_cabi.cpp:243–315`、`ir3_pipeline.cpp`、`NativeMetal/objc/NativeAdrenoMetalV2/NativeAdrenoMetalV2.mm`（`CS-TPG-SPEC` 日志）。
- **实机线索**：在 `cd88bi` 的 2077 stdout 中已观测到大量 `CS-TPG-SPEC` 把 `pvt=1024->0` / `2048->512` / `4096->512`，但仍有多个 `tpg=(8,8,1)` 大型 compute shader（如 `instr=689->440`, `regs=12->48`）残余 `pvt=512` B/fiber spill。
- **审计与优化**：
  1. 确认 A740 下 `ctx->dev_info.props.has_alias_rt`（Mesa 对 `a740` 的默认值）是否生效，以及 `ir3_safe`（`non_alu=6, cat3_src2_read=0`）在 2077 的 1,308 个着色器中触发比例；
  2. 对 Phase 0 暴露的 TOP 5 最慢 Compute / Fragment shader 导出 NIR/IR3 统计（寄存器数、`pvt_mem`、指令数、wave 数），定向优化可消除的 spill（如标量化、UBO/常量折叠、避免不必要的 full-reg 占用）。

---

## 5. Phase 3：SM8550 内核、温控与供电协同优化（拉高稳态频率、压低尾延迟）

### 5.1 P3-1：打包并实机验证 `UniXNU-sheng @ 946d6db`（自动 PMIC 旁路门槛优化）

- **已提交改动**：`UniXNU-sheng/package/ThermalPolicy.h` + `package/tests/thermal_policy_host.c`（7/7 主机套件 PASS，尚未编入镜像）：
  - 进入条件：`SoC >= 60%` 且 `max(cpu, gpu) >= 80 °C` → 置恒定 `60%` 旁路（覆盖 60%..100% 全部 90W MiPPS 高热快充区）；
  - 退出条件：`SoC < 58%` 或 `max(cpu, gpu) < 70 °C`（`10 °C` 滞回，根除 `cd88bj` 在 `75 °C` 门槛退游后出现的 6.5 s 桌面短弹）。
- **实机验收**：在 `SoC 65%–75%` 90W 快充状态下直接跑 2077，确认 5 s 内切入 `smart_chg nav 60%`（`fcc=0`, `pmp=0/0`），帧率对齐 `16.4+ FPS`；桌面日常 90W 快充（`58–75 °C`）零误触发；退游降温 `< 70 °C` 单次干净恢复快充无回弹。

### 5.2 P3-2：`VDD_APC1` 平滑防 LMh 软顶（消除 CPU 频率锯齿暴跌）

- **实机现象（`cd88bi` / `cd88bj` 旁路开启态）**：
  - 尽管 PMIC 旁路已消除充电热，3D 稳态中 `cpu7` 仍常驻 `93.5–95.1 °C`，`d1`/`d2` 在解除 `gameKneeActive`（`d1>=880 || d2>=900`）后立刻向 EPSS 投票 `2.80 / 2.96 GHz`，瞬间撞上 SM8550 `VDD_APC1` 硬件 LMh 功率/电流墙，被硬件一脚压到 **`d1=940–1286 MHz`、`d2=1363–1708 MHz`**，造成严重帧时间毛刺（P99 `126 ms`，人群切片 7 跌至 `11.0 FPS`）。
- **设计方案（对齐 `caihong` `PadCpuFreq.cpp` 思路，按 SM8550 标定）**：
  - 在 `UniXNU-sheng/package/ThermalPolicy.h` 与 `CpuFreqProbe.cpp` 中，将“防 LMh 软顶”与 `gameKneeActive` 解耦：当 `renderFraming != 0` 且 `gpu_busy_pm >= 500` 且 `p_hot_mc >= 86 °C` 时（**即使 CPU 忙度 100%**），按温度阶梯把 `d1` / `d2` 投票主动封在 SM8550 高能效 V/F 拐点下方，避免冲入 `>2.6 GHz` 高压悬崖触发硬件 LMh 重锤：
    - `d2 (X3)`：`86–89.9 °C → 2515.2 MHz`，`90–93.9 °C → 2323.2 MHz`，`>=94 °C → 2092.8 MHz`（仍远高于被 LMh 压死的 `1363–1708 MHz`）；
    - `d1 (4×Gold)`：`86–89.9 °C → 2188.8 MHz`，`90–93.9 °C → 2054.4 MHz`，`>=94 °C → 1920.0 MHz`（仍远高于被 LMh 压死的 `940–1286 MHz`）；
    - 非游戏纯 CPU 负载（`!renderFraming`）与 1T Minecraft（`gpu_busy_pm < 500`）保持原策略不受影响。
  - **回退与测试**：新增 boot-arg `cpufreq-anti-lmh=0`（字符串入 `CF_RO_CONST`），配 `thermal_policy_host.c` 与 `cpufreq_snapshot_host.cpp` 完整边界用例；实机验证目标是 `d1/d2` 实频中位数上升、LMh 压频样本显著减少、人群切片 6–7 与 P99 改善。

### 5.3 P3-3：`mem_bcm` 细粒度中间 DDR 档位标定

- **代码定位**：`UniXNU-sheng/package/CpuFreqProbe.cpp:575–585, 1312–1335`。
- **现状**：目前 `kTierKBps[3]` 仅设 `0 / 34.4 / 68.8 GB/s` 三档；`cd88bj` 在 CPU 饱和时全程停留在 tier 2（`68.8 GB/s + ACV=8`），与 GPU GMU HFI 自身带宽投票叠加拉高 DDR 功耗与温度。
- **设计方案**：参照 `SHENG_120FPS_ROADMAP.md §3.1`，在实机 `cmd-db` 合法表内为游戏态（`renderFraming && gpu_busy_pm >= 500`）引入中间档（如 `~48–52 GB/s` 无冗余 ACV），仅在纯 CPU 内存带宽负载（`!renderFraming`）保持 `68.8 GB/s + ACV=8`，以 7-Zip / Geekbench CPU 与 2077 双对照验证“纯 CPU 零回退、游戏更凉更稳”。

### 5.4 P3-4：内核补丁一致性审计与上游 PR 协同收口

- **已确认生效**：`native-ktrace-bg-policy.patch`（boot-arg 实际名为 `ktrace-bg`，默认关闭后台 `tailspind` ktrace）、`arm64-pmap-remove-batch.patch`、`arm64-ccidx-cache-info.patch`、`arm64e-workloop-active-eventsource.patch`、`Adreno740` PR `#36/#37`（`gpu-import-rw-coherent=1`、`gpu-impw-seed-skip=2`、`gpu-preempt-min-slice-us=1200`）均已在本地内核生效。
- **待核对差距**：
  1. 对照上游 `UniXNU` PR `#348`（`host-vm-stats-count-ratelimit.patch`、`switch-dyld-shared-region-lazy-cow.patch`、`xnuconfig-macos-idle-compressor.patch`、`xnuconfig-macos-pageout-balance.patch`），逐项确认本地 `UniXNU` 是否已有等价补丁或需补齐；
  2. 核对 `UniXNU/out/provenance/*.json` 中 `Adreno740` 记录值（`3f458383`）与实际编译树（`2e7fcc3`）差异，修正 provenance 记录脚本以防后续溯源失真；
  3. 向上游提交任何 GPU 相关 PR 时，按仓库规则同步更新 `UniXNU/LLM-Docs` 并先通过 `porting-record.py check`（设备仓 PR）。

---

## 6. 实施排期、预期收益与验收门禁

```mermaid
flowchart LR
  P0["Wave 0: 观测基线<br/>946d6db 镜像 + PROFILE_PASSES<br/>+ 19路计数器 + 纯净桌面标定"] --> W1["Wave 1: 零VSC快赢<br/>P3-2 防LMh软顶<br/>+ P2-1 GMEM clear UBWC<br/>+ P2-3 Shared-RT A/B"]
  P0 --> W2["Wave 2: 核心突破<br/>Phase 1 A740 HW-VSC 冻结二分<br/>(H1抢占 / H2编码 / H3 LRZ)<br/>解锁 GMEM+VSC+LRZ"]
  W1 --> W3["Wave 3: 编译与内存深挖<br/>P2-2 preamble consts 评估<br/>+ P2-4 IR3 spill 审计<br/>+ P3-3 mem_bcm 中间档"]
  W2 --> W3
```

| Wave | 包含项 | 风险等级 | 预期 2077 收益 | 验收硬门禁 |
| --- | --- | --- | --- | --- |
| **Wave 0** | `946d6db` 打包 + `PROFILE_PASSES` + 计数器 + 纯净基线 | 极低 | 建立真实净基线（预计 `17.5–18.0 FPS`） | `SoC 65%` 90W 快充 5 s 内进旁路、退游 `<70 °C` 无回弹；产出 TOP 10 pass 耗时表 |
| **Wave 1** | P3-2 防 LMh 软顶 + P2-1 `a740_gmem_clear_ubwc` + P2-3 A/B | 低–中 | **`+0.8..+1.8 FPS`**（压低 P99 / 拉高人群切片） | 7/7 内核主机测试 + `pm4_a740_test` PASS；LMh 压频显著下降；0 桌面/Steam 闪烁 |
| **Wave 2** | Phase 1 A740 HW-VSC + GMEM+VSC HW LRZ 根治与解锁 | 高（需真机二分） | **`+2.5..+4.5 FPS`**（冲 **`20+ FPS`** 核心路径） | 最小 3D 逐像素一致 + 2077 连续 3 轮 0 冻结 / 0 GPU 挂起 / 0 SMMU 错 |
| **Wave 3** | P2-2 `preamble_consts` + P2-4 IR3 spill + P3-3 `mem_bcm` 中间档 | 中 | **`+0.5..+1.5 FPS`** + 更低整机温度 | `test_air_v6_unit` + Geekbench Metal 8/8 + 7-Zip 零退化 + 桌面/2077 像素洁净 |

### 统一发布与回归门禁（每 Wave 结束必过）
1. **主机测试**：`UniXNU-sheng` 7 套 ASan/UBSan 套件 + `NativeMetal`（`verify_mesa_pin`、`verify_schemas`、`pm4_a740_test` FastSync ON/OFF、`cargo test`、`run_objc_tests.py`、`arm64e -fno-exceptions` 0 禁用 stub）100% PASS。
2. **离线镜像审计**：`bootimg-contents.py`、`kernel-text-budget.py`（余量 `> 10 KiB`）、`unixnu.toml == scripts/baselines/awdl-on.args`、`trustcache` `valid_like_the_loader`、`NGPUADD2` 全部 Mach-O `codesign --verify --strict` 且 100% 命中 `trustcache`、OS DMG 干净卸载。
3. **实机验收**：
   - `1024×768`（主口径）与 `1024×724`（对标 `caihong` 口径）各跑完整 `-benchmark`，贴齐 `Avg / Min / Max / P50 / P95 / P99 / 1% Low / 8 切片` 及 `gpu_busy / L8% / d1-d2 实频 / therm_cap / smart_chg`；
   - 全程 `0` GPU 挂起、`0` SMMU 错、`0` `nmv2-err`、`[gpu llcc] fail=0`、`WindowServer` 与 Steam / 2077 全屏零闪烁零抖动、Apple Music Phase B 播放无回归。
