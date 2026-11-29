# `NativeMetal`（Adreno 740 / `sheng`）120 Hz GPU 性能优化总体设计方案

日期：2026-11-29  
状态：已批准（2026-11-29 用户拍板确认：① Wave 0 同步 `Adreno740` + `GopFramebuffer` 重编统一内核底座；② Wave 1 吸收 `#10` 高收益项 + `nm_v2_state` 无锁快路径；③ 优先落地 Wave 0 + Wave 1 + Wave 2 跑首轮 120 Hz A/B，再推进 Wave 3–5）  
适用平台：小米平板 6S Pro（`sheng`，SM8550-AB，12 GiB LPDDR5X，Adreno 740 `chip_id=0x43050a01`，`3048×2032 @ 120 Hz`，macOS 27.3 `26C5035r`）  
对标文档：[`LLM-Docs/native-metal/README.md`](../../../LLM-Docs/native-metal/README.md)、[`LLM-Docs/native-metal/M2V_REFERENCE_BASELINE.md`](../../../LLM-Docs/native-metal/M2V_REFERENCE_BASELINE.md)、[`LLM-Docs/native-metal/TODO_TRACKER.md`](../../../LLM-Docs-pr-native-metal-progress/native-metal/TODO_TRACKER.md)

---

## 1. 背景、目标与量化验收门槛

在 `cd65-oc`（`NativeMetal` `037bb3e` + `UniXNU` `5659aef`）上，macOS 27.3 桌面、Dock/图标、控制中心、音量 HUD、Music 与 Safari（含中文地址栏及复杂网页）已完成**功能与像素正确性闭环**（`WindowServer` `runs=1`、`ANGLE: ERR = 0`、`MTLFunctionStitching = 0`）。当前开发重心正式从 Phase 3/4（正确性收敛）转入 **Phase 5（120 Hz 计数器驱动性能优化）**。

### 1.1 核心性能与内存目标（对标并超越 `m2v` 终态基线）

所有实机性能验收均在无录制干扰、`gpu-dcvs-min=8`（锁定 `680 MHz`）、RAM `fastboot boot` 条件下，以 `GopFramebuffer` `CTL_FLUSH`（`P1DISP01` / `[direct obs]`）显示端确认的新内容帧率与分位延迟为准：

| 维度 | `m2v` 收敛参考基线 | `NativeMetal` Phase 5 目标门槛 |
| --- | --- | --- |
| **A 档：桌面 / 常规网页 / TestUFO** | Chrome 158 `118.01 fps`（`bin0 = 91.77%`） | `avg ≥ 118 FPS`，`P50/P95 ≤ 8.33 ms`，`P99 ≤ 12.5 ms`，`1% low ≥ 100 FPS`，deadline miss `≤ 0.5%` |
| **B 档：3K 全屏模糊 / Liquid Glass** | `obs5_blur_chain_3k_window` `114.96–119.66 fps`（`P99 8.56–9.06 ms`）；离屏 7-pass `P50 2.26 ms` | `avg ≥ 115–119 FPS`，`P95 ≤ 9.0 ms`，`P99 ≤ 12.5 ms`；离屏 7-pass 模糊链 `P50 ≤ 2.0 ms` |
| **`WindowServer` CPU 录制与提交税** | 重帧驱动侧（`c_mtl + m2v + Turnip`）`2.69–4.11 ms/sub` | 消除 Vulkan 翻译层后，重帧驱动侧 CPU 开销压至 **`≤ 0.8–1.2 ms/sub`**（较 `m2v` 降 `60%+`） |
| **内核 `publish` 与状态同步** | `publish` `0.013–0.019 ms/sub`；`GetStatus` `28–34` 次 / 47k submits | `publish ≤ 0.02 ms/sub`；已完成 fence 轮询与提交前状态检查 **`0` 次冗余 `GetStatus` / `WaitFence` 系统调用** |
| **着色器冷启动卡顿** | 预热缓存后平稳 | 桌面核心路径（WindowServer / RenderBox / ControlCenter / Safari 常用管线）**只读种子命中率 `≥ 98%`**，消除首次打开 ~1 s 单管线卡顿 |
| **`WindowServer` GMEM 命中率** | `1.76%`（受 Vulkan 通道切分限制） | 多 draw 合成与模糊通道 **GMEM + UBWC 命中率大幅超越 `m2v`**，释放 `18.68 GPix/s` 片上带宽 |
| **Wired 与常驻 GPU BO 内存** | 空闲进程 `30–31 MiB`/进程；系统 BO Live `737–830 MiB` | 空闲常驻 Metal 进程 GPU BO **`≤ 12–16 MiB`/进程**；空闲 10 min `wired ≤ +128 MiB`；`0` swap |

---

## 2. 上游查重与跨仓协同边界

动手设计前已完整拉取并核对 `UniXNU/NativeMetal`（`feat/a740-bringup` 及 PR `#1`–`#18`）、`UniXNU/Adreno740`、`UniXNU/GopFramebuffer`、`UniXNU/LLM-Docs`（`f9ea9f5`）以及 `brunostjohn/ios-on-switch-lmao`（仅参考架构思路，MIT 洁净室独立实现并注明出处）：

1. **直接复用/对齐的社区与上游已有成果（不重复造轮子）**：
   - **`UniXNU/NativeMetal#10`**（`breezeczz`，`76919112`）：已实现跳过 `verify_checksum==false` 软件 CRC32、4 KiB bindless 切片、栈上 `IbWriter::emit_context_reg_bunch` + 扁平 CSR `relocs_by_cmd`、可重入 `NMV2Lock`、`__unsafe_unretained` 476 个编码器槽位、64 B 纹理描述符缓存、VS/FS 脏位掩码与 `_retainedRecent[64]` 去重（已在 Adreno 750 验证，待在 `sheng` Adreno 740 合入并做 A/B 实测）。
   - **`UniXNU/NativeMetal#11`**（`breezeczz`，`768806b1`）：内含 160-BO `NativeAdrenoAbiSubmitScoped` 用户态对接、跨进程 `IOSurfaceSharedEvent`、16 槽顶点输入与轻量级 `emit_a740_fb_fetch_barrier`（因其与 Adreno 750 巨型补丁绑定，A740 侧需按模块干净提取或待其拆解合入）。
   - **`UniXNU/Adreno740` `origin/main`（`18384cb4`，`Adreno740#32`）**：已实现 **`R2-1` 只读共享状态页**（`4e2f2b4`、`67b1f32`）、消除 12 KiB 内核栈临时对象（`1876c27`）及 Qualcomm PCI `vendor-id`/`device-id` 发布（`a79222d`）。
   - **`UniXNU/GopFramebuffer` `origin/main`（`96c18349`，`GopFramebuffer#13`）**：已实现 M4.8 3 级直扫流水线 + `ScanReturn` + IRQ fence 唤醒（`558108c`）、自适应 2 级 PLL `latchTimer`（`14894a4`）、`NativeSnapshotPin`（`fd3079e`）及 `gSnapshotLock`（`2b9c953`）。
2. **查过上游尚无、由本方案全新设计的模块**：
   - `nm_v2_batch_commit` / `nm_v2_resource_alloc` **三段式细粒度锁拆解**（将规划、C++ PM4 发射、缓存维护与 IOKit 系统调用全部移出 `d.inner` 全局设备锁）；
   - `NativeMetal`（`backend-xnu-adreno` + `native-metal-v2-ffi`）对接内核 **`R2-1` 只读共享状态页** 实现已完成 fence 零系统调用快路径（查过 `NativeMetal` 全部分支与 PR #1–#18，均无状态页映射）；
   - `NMV2MetalDevice` **ivar 直读替代 `objc_getAssociatedObject`**（消除每次 API 入口的全局关联对象表锁）；
   - **`NMV2Library` 位码摘要缓存 + 4 路并发 `ir3_compiler` 编译池 + 实机 Miss 自动采集回灌离线 `.nmir3` 种子闭环**；
   - **2 MiB 只读可执行 IR3 着色器 Slab + 4 MiB 小缓冲子分配器（Suballocator）** + memorystatus 压力联动裁剪；
   - **GMEM 降级原因分级遥测 + Milestone 0B（Adreno 740 FP16 吞吐翻倍）+ 未对齐 `constant` 缓冲 NIR 余数绑定**。

---

## 3. 源码审计与 `cd65-oc` 实机取证关键事实

基于当前工作区代码与 `cd65-oc` 在线实机采样，定位到制约帧率、延迟与 CPU/内存占用的 **6 大核心根因**：

### 3.1 内核与显示子模块存在分支分叉，缺失 `m2v` 终态关键优化
- 当前 `UniXNU/drivers/Adreno740` 停在本地分支 `5b96edd`（含 9 GiB 窗口 `3f45838` 与 160-BO scoped submit `3f3a1a4`），但**未合入 `origin/main` `18384cb4` 的 `R2-1` 只读共享状态页**。
- 当前 `UniXNU/drivers/GopFramebuffer` 停在 `b2c144d`，**未合入 `origin/main` `96c18349` 的 3 级直扫 `ScanReturn`、2 级 PLL `latchTimer` 与 `P1DISP01` / `[direct obs]` 统计器**；且启动参数尚未启用 `vsync-fixed=1 ca-free-wakeup=1`。

### 3.2 `cd65-oc` 实机 `WindowServer` 占 `105.9%` CPU：前端编码与序列化热点突出
- 实机 `ps` 显示桌面静态/轻交互下 `WindowServer`（pid 176）占 `105.9%` CPU。
- 代码核查确认本地 `36ca77e` 虽已将 `@synchronized` 换为 `os_unfair_lock`，但：
  1. `NMV2RenderCommandEncoder` 仍持有 476 个强引用槽位，每次 `endEncoding`/`dealloc` 触发 476 次原子 `objc_storeStrong(..., nil)`（120 Hz × 70 pass/帧 ≈ **400 万次/秒** ARC 原子操作）；
  2. 任意绑定置单一脏位，每次 draw 遍历双阶段全部槽位、重打包 64 B 纹理描述符并分配 32 KiB bindless 块；
  3. `nm_v2_state()` 在热路径调用 `objc_getAssociatedObject`，命中 Objective-C 运行时全局关联表自旋锁；
  4. `serialize_command_batch_inprocess` 在进程内无需校验时仍对整批字节算软件 CRC32；`pm4-a740` 存在高频小 `std::vector` 堆分配。

### 3.3 FFI 全局设备互斥锁 `d.inner` 串行化整个提交流水线，且每次完成必进两次内核陷入
- 在 [`NativeMetal/rust/native-metal-v2-ffi/src/lib.rs`](../../../NativeMetal/rust/native-metal-v2-ffi/src/lib.rs) 第 `4732–5011` 行，`nm_v2_batch_commit` **全程持有 `d.inner.lock()`** 依次执行：
  `GetStatus` 系统调用 → `freeze_to_batch_inprocess` → `make_gpu_visible` 系统调用 → C++ `nm_pm4_a740_emit_batch_inprocess` → `IOKit SUBMIT` 系统调用。
- 持锁期间，同 `MTLDevice` 上所有后台纹理/缓冲分配、IOSurface 导入、管线创建以及完成线程的退休锁全部被阻塞。
- 在 `nm_v2_wait_fence`（第 `5016` 行），即使 GPU 早已完成该 `fence_value`（实机 `sample` 抓到 `Music` 阻塞在 `nm_v2_wait_fence -> IOConnectCallStructMethod`），仍无条件陷入内核执行 `WAIT_FENCE` + `GetStatus` 两次系统调用。

### 3.4 着色器缓存重算整库 SHA-256、单锁串行编译、种子覆盖不足
- `air_cache.cpp:183` 在部分查找路径对整份 `.metallib` 字节流重算 SHA-256；
- 全局单一编译锁串行化所有管线编译；
- 离线种子仅 296 条（5 个系统框架无常量变体），实机 `cd60`–`cd65` 已观测到 `RenderBox`（`path_exterior`/`filter_blur`/`primitive_image`/`filter_distance`）首次编译单条耗时约 **1 s**，沙盒进程（如 `WebKit.GPU`）无法跨进程共享临时目录中的运行时编译产物。

### 3.5 GPU 端屏障过重、GMEM 命中未充分挖掘、小对象独立分配 4 KiB BO
- SYSMEM 帧缓冲读取通道在第 2 次 draw 起发射全管线停顿（`CP_WAIT_FOR_IDLE`），重度拖慢 CoreAnimation 路径覆盖累加与混合场景；
- Adreno 740 实测 3K `BGRA8` Private（GMEM+UBWC）填充率为 **`18.68 GPix/s`**，而 Linear SYSMEM 仅 **`2.78–4.22 GPix/s`**（相差 **`4.2×–6.7×`**）；当前缺少按原因分类的 GMEM 降级计数器来指导 `WindowServer` / Liquid Glass 通道融合与 GMEM 成本模型调优；
- 每个小 `MTLBuffer` 和每个着色器 IR3 机器码均独立申请 4 KiB 内核 BO，推高 SMMU 映射开销、每次提交的 BO 引用数与全系统 Wired 内存（`cd65-oc` 当前实测 Wired 约 `2.01 GiB`）。

### 3.6 指令级算力与协议长尾：FP16 未翻倍、256 KiB UBO 暂存上限
- 硬件基线 `alu_fp16_fma`（`746 GFLOPS`）与 `alu_fp32_fma`（`743 GFLOPS`）持平，半精度算力红利尚未释放；
- 未对齐 `constant` 缓冲仍依赖 `-commit` 时内存拷贝暂存且在 256 KiB 处截断。

---

## 4. 分波次（Wave 0 – Wave 5）架构与详细设计

整体遵循 **「先建标尺与内核基线 → 先砍 CPU 提交/锁/系统调用税 → 消着色器冷启动卡顿 → 挖 GPU GMEM/UBWC/子分配吞吐 → 抠指令级 FP16 与长稳内存」** 的单向演进原则。每一波独立构建、独立 A/B 验证、独立提交存档。

```mermaid
flowchart TD
    W0["Wave 0: 度量门禁 + Adreno740(R2-1)/GopFramebuffer(M4.8/R3-1) 基线对齐"] --> W1["Wave 1: ObjC++ 前端与 PM4 零分配瘦身 (#10 合入 + ivar 直读)"]
    W1 --> W2["Wave 2: Commit/Alloc 三段细粒度锁 + R2-1 零系统调用状态页 + 160-BO Scoped Submit"]
    W2 --> W3["Wave 3: Library 哈希缓存 + 4 路并发编译池 + 实机 Miss 回灌离线种子包"]
    W3 --> W4["Wave 4: 轻量 FB-Fetch 屏障 + GMEM/PassFusion/UBWC 调优 + 2MiB/4MiB 子分配器"]
    W4 --> W5["Wave 5: Milestone 0B FP16 翻倍 + 余数 UBO 绑定 + 16 槽 VFD + 内存压力长稳"]
```

---

### Wave 0：度量门禁建立与内核/显示基线对齐（P0 前置地基）

1. **内核与显示驱动无损合流（`UniXNU` 子模块本地集成）**：
   - **`drivers/Adreno740`**：将本地 `local/owned-map-on-2962e28`（`3f45838` 9 GiB 物理窗口位图 + `3f3a1a4`/`5b96edd` 160-BO scoped submit + `b31df52` fence hook）重放对齐至 `origin/main` `18384cb4`，同时获得 **`R2-1` 只读共享状态页**、12 KiB 栈瘦身与 Qualcomm PCI ID。
   - **`drivers/GopFramebuffer`**：同步至 `origin/main` `96c18349`，启用 3 级直扫流水线、自适应 2 级 PLL `latchTimer`、`NativeSnapshotPin`、`gSnapshotLock` 与 `[direct obs]` / `P1DISP01` 帧间隔统计。
   - **启动参数校准**：在测试载荷变体中对齐 `vsync=120 vsync-fixed=1 ca-triple-buffer=1 ca-free-wakeup=1`，性能测量轮次统一传 `gpu-dcvs-min=8`（固定 `680 MHz`）。
2. **双层自动化性能基准线束（放于 `NativeMetal/benches/` 与 `scripts/nm-perf/`）**：
   - **主机端确定性微基准（`record_cost_bench`）**：模拟典型 `WindowServer` 单帧（50 render passes × 8 draws/pass，混合纹理/UBO/采样器切换），不看波动墙钟，直接统计并门禁 **每 draw 堆分配次数（目标 `0`）、ARC retain/release 次数、锁获取次数与序列化字节数**。
   - **实机 120 Hz 标准 A/B 线束（`scripts/nm-perf/run_120hz_ab.py`）**：自动复跑 `obs5_blur_chain_3k_window`、`obs5_blur_chain_offscreen`、`obs5_fetch_blend_heavy`、窗口拖拽与 Chrome/Safari `testufo.com`（解锁 Safari 60 Hz 沙盒开关），输出 9 维对比表（`CTL_FLUSH` FPS、P50/P95/P99、1% low、`bin0`、submits/s、GMEM/UBWC 命中率、`vm_stat` Wired）。

---

### Wave 1：前端录制与 PM4 发射零分配瘦身（CPU Hot-Path Slimming）

1. **合入并验证 `UniXNU/NativeMetal#10` 核心优化**：
   - `schema/rust/src/command_batch.rs`：`verify_checksum == false` 时跳过进程内软件 CRC32；
   - `rust/metal-plan/src/batch_builder.rs`：`MIN_BINDLESS_SLICE_BYTES` `16 KiB → 4 KiB`、`BTreeMap → 预分配 HashMap`、输出 `Vec` 预留容量；
   - `cpp/pm4-a740/`：指针直写 `IbWriter::emit_context_reg_bunch`、栈数组替代 `emit_render_pipeline_state`/`emit_viewport_scissor_state` 中的 `std::vector`、扁平 CSR `relocs_by_cmd`；
   - `NativeAdrenoMetalV2.mm`：`NMV2RenderCommandEncoder` 476 个槽位改 `__unsafe_unretained`（背靠 `_cmdBuf->_retainedObjects` 强持有期）、`NMV2Texture` 缓存 64 B TPL1 描述符、拆分 `_vsBindlessDirty`/`_fsBindlessDirty` + `__builtin_ctz` 位扫描、`_retainedRecent[64]` 直接映射去重与 `object_getClass` 快速类型转换。
2. **新增 `nm_v2_state()` 零锁快路径**：
   - 当前动态子类 `NMV2MetalDevice` 通过 `objc_getAssociatedObject` 取 `NMV2DeviceState*`；改为在设备单例/少实例表（通常全进程仅 1 个 `MTLDevice`）使用无锁原子槽 `{ void *self_ptr; NMV2DeviceState *state; }` 命中快路径（未命中再回退关联对象），彻底消除热路径上的 Objective-C 全局关联表锁。
3. **回退开关**：环境变量 `NATIVE_METAL_DISABLE_FAST_BINDLESS=1` 可退回全量槽位扫描做回归排查。

---

### Wave 2：三段式无锁提交流水线、`R2-1` 零系统调用状态页与 160-BO Scoped Submit

这是降低多线程锁争用与内核陷入次数的核心架构改造：

```mermaid
sequenceDiagram
    participant App as Render/Main Thread
    participant Lock as DeviceInner Short Lock
    participant Worker as Lock-Free Commit Path
    participant RO as R2-1 Shared Status Page
    participant Kext as Adreno740 Kernel

    App->>RO: 1. Atomic read(retired_fence, suspends, faults) [0 syscall]
    App->>Lock: 2. Stage A (<5 µs): take Plan, snapshot descriptors, reserve submit ticket & leases
    Lock-->>App: Unlock d.inner immediately
    App->>Worker: 3. Stage B (No device lock): freeze_to_batch + C++ PM4 emit + scoped cache clean
    Worker->>Kext: 4. Ordered Submit Ticket -> NativeAdrenoAbiSubmitScoped (up to 160 BOs)
    Kext-->>Worker: kernel fence_value
    Worker->>Lock: 5. Stage C (<2 µs): commit_prepared(fence_value) & update telemetry
```

1. **接入 `R2-1` 只读共享状态页（`backend-xnu-adreno` + `native-metal-v2-ffi`）**：
   - 设备初始化时通过 `IOConnectMapMemory64` 映射 `Adreno740` 导出的只读状态页（含单调递增 `retiredFence`、`suspends`、`faults`）；状态页不可用时透明回退原 `GetStatus` 方法。
   - **提交前快路径**：`sync_address_space_generation()` 直接原子读状态页的 `suspends`/`faults`，仅当计数变化时才进慢路径，日常提交 **`0` 次 `GetStatus` 系统调用**。
   - **等待与退休快路径**：`nm_v2_wait_fence` 与命令缓冲区完成检查先读状态页 `retiredFence >= target_fence`；若 GPU 已完成（桌面小批次常态），**跳过 `wait_fence_tunnel_raw` 与 `GetStatus` 两次内核调用**，直接在用户态触发 `retire_up_to(retiredFence)`！
2. **拆解 `nm_v2_batch_commit` 与 `nm_v2_resource_alloc` 的 `d.inner` 大锁**：
   - **提交三段化**：
     - **Stage A（持锁 `< 5 µs`）**：置换 `CommandPlan`，调用 `prepare_for_gpu` 生成需清理的 root BO 列表，预检并锁定资源 `ResourceLease` 引用计数（防止锁外发射期间 BO 被释放），分配递增 `submit_seq` 票据后**立即释放 `d.inner`**；
     - **Stage B（完全无 `d.inner` 锁）**：在调用线程独立运行 `freeze_to_batch_inprocess` 与 C++ `nm_pm4_a740_emit_batch_inprocess`；仅在实际向内核 `SUBMIT` 环推入时按轻量级 `submit_ring_lock` 保持票据顺序，确保内核 fence 单调性与资源可见性顺序一致；
     - **Stage C（持锁 `< 2 µs`）**：绑定返回的 `fence` 并累加遥测（若 `SUBMIT` 失败则安全回滚预占 lease）。
   - **分配锁外化**：`BO_ALLOC` / `BO_IMPORT` 的 IOKit 调用移出 `d.inner` 锁，内核返回 IOVA 后再持短锁写入 `ResourceRegistry`。
3. **对接 160-BO `NativeAdrenoAbiSubmitScoped` 与跨进程 `IOSurfaceSharedEvent`**：
   - 对接 `Adreno740` 3872 B 160-BO scoped submit（遇旧内核自动回退 3104 B 128-BO ABI），按每个 BO 的实际读写标志做精确 cache clean（避免整池无差别 `dc cvac`）；
   - 引入基于 `IOSurfaceSharedEvent` 的跨进程 `MTLSharedEvent`（支持 `newSharedEventHandle`、`encodeWaitForEvent:value:timeout:` 5 s/自定义超时语义），并严格保证失败/被拒 CB 仍按 `scheduledHandler → completedHandler` 顺序回调（防止 WebKit / Electron ANGLE 死锁）。
4. **回退开关**：`NATIVE_METAL_NO_STATUS_PAGE=1`、`NATIVE_METAL_NO_SCOPED_SUBMIT=1`、`NATIVE_METAL_SERIAL_COMMIT=1`。

---

### Wave 3：着色器缓存架构升级与冷启动零卡顿（Zero-Jank Shader Pipeline）

1. **消除 `.metallib` 重复全量 SHA-256 计算**：
   - 在 `NMV2Library` 加载及 `MtlbArchive` 解析阶段一次性算出库级摘要与每个函数位码切片的 32 B SHA-256 并存入 `NMV2Function->_bitCodeHash`，`NmAirCompileRequest` 直接传入预计算摘要，`air_cache.cpp` 命中路径 **`0` 次大内存哈希**。
2. **4 路并发 `ir3_compiler` 编译池（替代全局单互斥锁）**：
   - `air_to_nir_cabi.cpp` 将单一全局 `ir3_compiler` 锁替换为惰性初始化的 4 槽 `ir3_compiler` 实例池（第 0 槽仅在首次未命中缓存时创建，全命中种子缓存的进程 **`0` 字节 Mesa 编译器内存开销**！多线程并发未命中时按槽位并行编译）。
3. **实机 Miss 自动采集 → 离线全量 `.nmir3` 种子回灌闭环**：
   - 当 `NATIVE_METAL_LOG_CACHE_MISS=1` 开启时，未命中种子包的编译请求将 `(framework_rel_path_or_sha, entry_name, stage, flags, func_constants_hex)` 单行写入统一日志；
   - 提供宿主机脚本 `UniXNU/scripts/harvest-air-seed-corpus.py`：解析实机桌面 + 控制中心 + 系统设置 + Safari + Chrome + Music 运行日志，在构建载荷时由 `nm_air_precompile` 批量离线编译打包进 `/Library/GPUBundles/NativeAdrenoMetal.bundle/Contents/Resources/air-cache/`（包含 `RenderBox`、`QuartzCore` 特化变体、`CoreImage` 常用核与 `ANGLE` 1×/4× MSAA 变体）。

---

### Wave 4：GPU 端吞吐释放（轻量屏障、GMEM/UBWC 闭环、2 MiB/4 MiB 子分配器）

1. **轻量级 SYSMEM Framebuffer-Fetch 屏障**：
   - 将同 pass 内多次帧缓冲读取 draw 之间的全管线停顿（`CP_WAIT_FOR_IDLE`）替换为 Adreno 740 专用 `EVENT_WRITE7(CCU_CLEAN_COLOR) + EVENT_WRITE7(CCU_INVALIDATE_COLOR)`（同 draw 内自重叠继续由 `#12` 的 `FLUSH_PER_OVERLAP_AND_OVERWRITE` 保障），消除 `CAShapeLayer` / 混合图层多 draw 停顿。
2. **GMEM 降级原因分级遥测 + 模糊链 Pass Fusion 与收尾屏障调优**：
   - 在 `metal-plan` 中按枚举分类统计每次 GMEM→SYSMEM 降级原因（`SelfFeedback`、`TooLargeForGmem`、`UnalignedLinearStore`、`UnsupportedFormat` 等）并通过诊断接口导出；
   - 修正 `gmem_a740.cpp` 收尾阶段 `CP_WAIT_MEM_WRITES` 与 `CACHE_INVALIDATE7` 顺序，消除非必要 resolve；
   - 针对 `WindowServer` 3K 合成与 Liquid Glass 多层高斯模糊链调优 GMEM tile 尺寸与合法跨 pass 融合策略，最大化片上 `3 MiB` GMEM 驻留。
3. **≥16 bpp 私有渲染目标 UBWC 4.0 闭环核验**：
   - 在保持 8 bpp 单平面禁用 UBWC（`#1`）的前提下，核查 `WindowServer` / `Safari` 分配的 `BGRA8Unorm`、`BGR10A2Unorm`、`RGBA16Float` `MTLStorageModePrivate` 纹理是否 100% 落入 `NM_LAYOUT_UBWC_4`，并在离屏带宽微基准上验证 `4×+` 带宽加速。
4. **2 MiB 只读着色器 Slab + 4 MiB 小缓冲子分配池（Suballocator）**：
   - **Shader Slab**：管线编译产出的 IR3 机器码（通常 `256 B – 8 KiB`）不再每条单独调 `BO_ALLOC`，统一从 2 MiB 只读 GPU BO Slab 按 `256 B` 对齐 bump 分配（减少数百个细碎内核 BO 与提交引用项，同 Slab 内多个着色器在一帧中仅占 **1 个** submit BO 槽位！）；
   - **Small Buffer Pool**：`≤ 64 KiB` 的高频 `MTLResourceStorageModeShared` 缓冲从按大小分桶（`256 B` / `1 KiB` / `4 KiB` / `16 KiB` / `64 KiB`）的 4 MiB Slab 子分配，随 fence 退休回收复用并清零。

---

### Wave 5：指令级微调（Milestone 0B FP16 翻倍、余数 UBO）与 Phase 6 内存长稳

1. **Milestone 0B：解锁 Adreno 740 FP16 双倍算力（目标 `~1.3–1.4 TFLOPS`）**：
   - 编写独立计算微基准对比 `half4` FMA 在 `air-to-nir` 产出的 NIR 与 IR3 反汇编（检查是否在 `air_to_nir.cpp` 算术发射或 `nir_opt_algebraic` 中被隐式拓宽为 `f32` 再 `cov.f32f16`）；确保纯 `half` 表达式全程保持 16-bit NIR SSA 并触发 IR3 `(rpt)` 半精度发射。
2. **未对齐 `constant` 缓冲余数绑定 + 16 槽顶点输入 + `A6XX_TEX_CUBIC`**：
   - 对未满足 64 B 对齐的 `setVertexBuffer/setFragmentBuffer` `constant` 绑定，向下对齐到 64 B 绑定硬件基址，将 `offset & 63` 作为轻量级内联常量传入着色器做字节偏移补偿，彻底取消 `-commit` 阶段的内存拷贝暂存及 256 KiB 长度上限；
   - 提取合入 16 槽顶点输入（满足 ANGLE WebGL 2 全部顶点属性上限）及 `MTLSamplerMinMagFilterCubic`（`A6XX_TEX_CUBIC`，提升 RenderBox 图标采样质量）。
3. **内存压力联动回收与 Phase 6 长稳终验**：
   - 监听 `dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE)`（`WARN` / `CRITICAL`），在系统内存压力升高时立即释放空闲 Staging 块、空闲 Slab 页与过期的只读 IOSurface 导入缓存；
   - 执行 Phase 6 终验：空闲 10 min `wired ≤ +128 MiB`、100 次应用开关 `≤ +256 MiB`、2 小时混合负载长稳与 GPU reset 恢复验证，并将最终实测数据回填至 `UniXNU/LLM-Docs`。

---

## 5. 风险控制、验证纪律与 PR 拆分原则

1. **严格单变量交错 A/B**：每一波（甚至波内每个子项）都必须在同一 `680 MHz` 锁频下跑至少 3 轮交错 A/B；若某子项在 `sheng` 实机上出现负收益或帧间隔 `P99` 退化，立即按开关回退并作为**负结果**记入 `LLM-Docs/native-metal/TODO_TRACKER.md`。
2. **零像素正确性妥协**：每一波上机除跑帧率基准外，必须同时重跑现有正确性回归集（`p0_p1_test`、`CAShapeLayer` 512×512、`ci_filters.js`、`mask_formats.js`、`fbfetch_order.js`、`agy_cd62_checks.js`），严禁以画面破损换取跑分。
3. **上游友好拆分**：凡芯片无关的 `NativeMetal` 改动继续按单一职责从 `upstream/feat/a740-bringup` 拆独立原子 PR 并同步更新 `UniXNU/LLM-Docs`；与 `#10` 存在直接文件依赖的波次（Wave 1/2）在本地集成验证的同时，在 PR 中清晰标注基线依赖关系。

---

## 6. 待确认的 3 个关键决策点（请审阅拍板）

1. **Wave 0 内核/显示子模块同步范围**：是否同意在 Wave 0 先将工作区内的 `UniXNU/drivers/Adreno740`（保留本地 9 GiB 窗口修复 + 160-BO ABI）与 `UniXNU/drivers/GopFramebuffer` 对齐到上游 `origin/main` 最新合并态（接入 `R2-1` 状态页、3 级直扫与 `P1DISP01` 120 Hz 统计器），重新编一次内核作为整个 Phase 5 的统一测量底座？
2. **`UniXNU/NativeMetal#10` 的采用策略**：本地 `feat/a740-bringup` 已先一步做过 `@synchronized → os_unfair_lock`（`36ca77e`），是否同意在 Wave 1 直接把 `#10` 其余全部高收益项（跳 CRC32、`__unsafe_unretained` 476 槽位、64 B 纹理描述符缓存、4 KiB bindless + 脏位掩码、栈上 `IbWriter` + 扁平 CSR relocs）合入本地并加上我们的 `nm_v2_state()` 无锁快路径一起做实机 A/B？
3. **推进节奏**：批准设计后，是先产出完整实施计划并**优先执行「Wave 0（基线+标尺）+ Wave 1（前端瘦身）+ Wave 2（无锁提交 + R2-1 状态页）」这三波最高收益 CPU/延迟优化**上机看第一轮 120 Hz 实测飞跃，还是按 Wave 0 → Wave 5 逐波单独停顿汇报？
