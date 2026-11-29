# NativeMetal 120 Hz GPU 性能优化实施计划（第一阶段：Wave 0 – Wave 2）

日期：2026-11-29  
关联设计文档：[`docs/superpowers/specs/2026-11-29-native-metal-perf-design.md`](../specs/2026-11-29-native-metal-perf-design.md)  
涉及仓库：`UniXNU/`（含子模块 `drivers/Adreno740`、`drivers/GopFramebuffer`）、`NativeMetal/`（`feat/a740-bringup`）、工作区 `scripts/nm-perf/`  
目标镜像：`cd66-perf-base`（Wave 0 纯底座与标尺基线） vs `cd67-perf-w12`（叠加 Wave 1 + Wave 2 后的交错 A/B 对照镜像）

---

## 执行铁律（贯穿全部 Task）

1. **TDD 先红后绿**：每个 Rust / C++ / ObjC++ 任务先写或扩充失败测试/计数断言，再写最小干净实现并跑全量主机单测。
2. **双镜像同内核严格 A/B**：Wave 0 重编一次统一内核后产出 `cd66-perf-base`（旧 `NativeMetal` `037bb3e` + 新内核底座），Wave 1+2 仅替换 `NativeMetal` 驱动包产出 `cd67-perf-w12`，消除内核/显示变量干扰。
3. **内置开关可回退**：每项新机制保留环境变量开关（`NATIVE_METAL_DISABLE_FAST_BINDLESS`、`NATIVE_METAL_NO_STATUS_PAGE`、`NATIVE_METAL_NO_SCOPED_SUBMIT`、`NATIVE_METAL_SERIAL_COMMIT`），一旦某单项在实机出现负收益可秒级隔离定位。
4. **存档与卫生**：每完成一个独立 Task 即做本地 commit（零 AI 署名、列举具体文件、不 `--amend`、不自动 push）；往平板 `fastboot boot` 前必须先征得用户当次同意。

---

## Wave 0：统一内核/显示底座与双层性能标尺

### Task 0.1 — 同步 `UniXNU/drivers/Adreno740` 与 `GopFramebuffer` 至最新上游合并态
- [x] 在 `UniXNU/drivers/Adreno740` 核对 `5b96edd`（本地 `local/owned-map-on-2962e28`）与 `origin/main`（`18384cb4`，`Adreno740#32`）的逐提交差异，重放本地专属提交（`3f45838` 9 GiB owned-page 位图、`3f3a1a4`/`5b96edd` 160-BO scoped submit 兼容等）至 `origin/main` 之上（`local/owned-map-on-18384cb` @ `e3226c3`），确保同时具备 **`R2-1` 只读共享状态页（`4e2f2b4`/`67b1f32`）**、Qualcomm PCI ID（`a79222d`）与 160-BO ABI。
- [x] 在 `UniXNU/drivers/GopFramebuffer` 对齐至 `origin/main`（`96c18349`，`GopFramebuffer#13`），重放 `native_legacy_panel_off` 与 `startDirect` 失败清理（`local/perf-on-96c1834` @ `753fbac`），并同步 `UniXNU-sheng#159`（`main` @ `d2981b4`，排除 `236cf4c` `gpu-bundle-system=1`）及新增只读实时遥测 `kern.unixnu_disp_diag` / `kern.unixnu_p1disp01`，确保具备 3 级直扫流水线、自适应 2 级 PLL `latchTimer`、`NativeSnapshotPin`、`gSnapshotLock` 与 `P1DISP01` / `[direct obs]` 统计日志。
- [x] 在 `UniXNU/` 运行 `./unixnu build kernel --os macos-27` 编译新内核（`kernel.macho` SHA-256 `f1f4139e366a86002c5b9bf825a0660504baf464b7b5850c65b269ea0ef073fc`），确认 0 错误且 P15 栈帧审计 `0 ___chkstk_darwin`。

### Task 0.2 — 构建主机端确定性录制成本基准与平板 120 Hz A/B 采集脚本
- [x] 在 `NativeMetal/objc/NativeAdrenoMetalV2/tests/` 新增主机确定性录制微基准（50 render passes × 8 draws/pass，`2274.9 us` → `810.9 us`）。
- [x] 在工作区 `scripts/nm-perf/` 新增实机无干扰 120 Hz A/B 采集套件（`run_nm_120hz_bench.sh` + `parse_nm_120hz.py`）：
  - 支持固定 GPU 频点（`gpu-dcvs-min=8`，`680 MHz`）及解锁 Safari 27.3 沙盒 60 Hz 偏好（`--unlock-safari-120hz`）；
  - 自动采集离屏微基准（3048×2032 7-pass 模糊链、1280×720×64 帧缓冲读取混合、3K Private vs Linear 填充率）与显示端 `GopFramebuffer` `CTL_FLUSH` FPS、P50/P95/P99、1% low、`[mfb lag] bin0`、内核 syscall/submit 与 `vm_stat` Wired；
  - 随本仓库 commit 存档（遵循规范 8：核心脚本入项目仓库，不放 `/tmp`）。

### Task 0.3 — 打包 Wave 0 基线镜像 `cd66-perf-base`
- [x] 基于新内核 + 当前已验 `NativeMetal` `037bb3e` 构建载荷与变体（加 `enable-jobs=com.openssh.sshd gpu-owned-coherent=1 vsync-fixed=1 ca-free-wakeup=1 gpu-dcvs-min=8 phase1-obs=1`），打包 `boot-v4-payload.bigwin-cd66-perf-base.img`（SHA-256 `b6c1f75f5edadbd1f34d8c5f639bedb815389441da224462a11c3ebe28448cb7`），完成 CDHash / `trustcache` / `bootimg-contents.py` / 溯源 JSON 审计（暂不自动启动，留待与 `cd67-perf-w12` 交错上机 A/B）。

---

## Wave 1：前端录制与 PM4 发射零分配瘦身（对齐 `#10` + `nm_v2_state` 快路径）

### Task 1.1 — Schema / Planner / C++ PM4 零分配与跳 CRC32（移植 `#10` Commit 1）
- [x] 先跑 Wave 0 主机微基准记录优化前基线数值。
- [x] 合入并适配 `2b56642`（`schema/rust/src/command_batch.rs` 跳过 `verify_checksum == false` 软件 CRC32；`rust/metal-plan/src/batch_builder.rs` 4 KiB bindless 最小切片 + `HashMap`/预留容量；`cpp/pm4-a740` 指针直写 `emit_context_reg_bunch` + 栈数组 + 扁平 CSR `relocs_by_cmd`），与本地 `d9d466b`、`54b4a11`、`73566f7`、`82df8ed` 无损合并。
- [x] 验证：`cargo test --workspace --exclude runner-tablet` 与 `python3 tools/run_cpp_tests.py`（ASan/UBSan）全绿；本地 commit（`NativeMetal` `80ef491`）。

### Task 1.2 — ObjC++ 编码器 ARC 瘦身、纹理描述符缓存、脏位掩码与 `nm_v2_state()` 无锁快路径
- [x] 合入并适配 `#10` Commit 2（`7691911`）前端瘦身项与可重入 `NMV2Lock`（`-fno-exceptions` 安全）：
  - `NMV2RenderCommandEncoder` 476 个绑定槽位改 `__unsafe_unretained`（由 `_cmdBuf->_retainedObjects` 持有生命周期）+ `_retainedRecent[64]` 去重；
  - `NMV2Texture` 缓存 64 B TPL1 描述符（按 `gpu_va` + swizzle 校验）；
  - 拆分 `_vsBindlessDirty` / `_fsBindlessDirty`、活跃槽位掩码 `__builtin_ctz` 扫描、4 KiB 对齐最小 bindless 上传（保留 `NATIVE_METAL_DISABLE_FAST_BINDLESS=1` 回退）；
  - `object_getClass` 快速类型转换辅助函数。
- [x] 新增 `nm_v2_state()` 单槽原子缓存快路径（配 `NMV2StateCacheSentinel` 消除析构 ABA/UAF），消除每次设备 API 调用的 `objc_getAssociatedObject` 全局锁开销，并编写对应 ObjC++ 运行时单测。
- [x] 验证：`run_objc_tests.py` + `record_cost` 对比验证 retain/release 与录制耗时显著下降（`2274.9 us` → `810.9 us`）；本地 commit（`NativeMetal` `6db244e`）。

---

## Wave 2：三段式细粒度锁、`R2-1` 零系统调用状态页与 160-BO Scoped Submit

### Task 2.1 — 对接内核 `R2-1` 只读共享状态页（`backend-xnu-adreno` + `native-metal-v2-ffi`）
- [x] 核对重放后的 `Adreno740` 状态页内存布局与 `IOConnectMapMemory64` 映射 `memoryType=0x53544154`（`'STAT'`），在 `rust/backend-xnu-adreno/src/transport.rs` 与 `lib.rs` 实现只读状态页映射及原子 seqlock 读取辅助函数（支持 `NATIVE_METAL_NO_STATUS_PAGE=1` 或旧内核透明回退）。
- [x] 在 `sync_address_space_generation()` 与 `nm_v2_wait_fence` 接入零系统调用快路径：当状态页 `retired_fence >= fence_value` 且 `suspends`/`faults` 未变时，0 次 IOKit 调用直接完成退休并返回。
- [x] 编写 Mock 状态页单测（覆盖未完成慢路径、已完成 0-syscall 快路径、suspend/fault 慢路径刷新）；`cargo test` 全绿后本地 commit（`NativeMetal` `d5b1834`）。

### Task 2.2 — 对接 160-BO `NativeAdrenoAbiSubmitScoped` 与精确读写缓存维护
- [x] 在 `rust/backend-xnu-adreno/src/abi.rs`、`transport.rs`、`lib.rs` 接入 3872 B 160-BO `NativeAdrenoAbiSubmitScoped`（遇 `kIOReturnBadArgument` 粘性回退 3104 B 128-BO ABI；支持 `NATIVE_METAL_NO_SCOPED_SUBMIT=1`），对大 lease 集合使用预分配 `HashMap` 去重并按位或合并读写访问标志。
- [x] 补齐 `backend-xnu-adreno` ABI 布局断言与回退单测；`cargo test` 全绿后本地 commit（`NativeMetal` `d5b1834`）。

### Task 2.3 — 拆解 `nm_v2_batch_commit` 与 `nm_v2_resource_alloc` 的 `d.inner` 全局锁
- [x] 重构 `rust/native-metal-v2-ffi/src/lib.rs`：
  - 将 `BO_ALLOC` / `BO_IMPORT` / `BO_CPU_MAP` / `BO_MAP` 内核调用移出 `d.inner` 互斥锁，仅在分配成功后持短锁写入 `ResourceRegistry`；
  - 将 `nm_v2_batch_commit` 拆为 Stage A（短锁摘取 `CommandPlan`、预检并 `staging_leases` 固定 `ResourceLease`、分配单调提交序号）→ Stage B（无 `d.inner` 锁执行并行 `dc cvac` + C++ PM4 发射 + `SubmitTicketGuard` 按序 `submit_ring` 内核提交）→ Stage C（短锁回填 `fence` 与追赶退休；异常时安全回滚预占 lease 并推进票号防死锁）；支持 `NATIVE_METAL_SERIAL_COMMIT=1` 一键回退原串行路径。
- [x] 新增 8 线程并发分配 + 并发 `nm_v2_batch_commit` + 发射失败恢复压力单测（验证 fence 单调性、lease 零泄漏与零死锁）；全量 Rust + C++ + ObjC 单测全绿后本地 commit（`NativeMetal` `d5b1834`）。

### Task 2.4 — 跨进程 `IOSurfaceSharedEvent` 与失败 CB 回调顺序保障
- [x] 在 `NativeAdrenoMetalV2.mm` 为 `NMV2SharedEvent` 接入 `IOSurfaceSharedEvent` 底层支撑（支持 `newSharedEventHandle`、`newSharedEventWithHandle:` 与 `encodeWaitForEvent:value:timeout:` 超时语义），并核验失败命令缓冲区的 `scheduledHandler → completedHandler` 严格回调顺序。
- [x] 新增主机 ObjC++ 单测验证跨句柄事件通知、超时推进与失败 CB 回调顺序；测试全绿后本地 commit（`NativeMetal` `6db244e`）。

---

## 收口打包与首轮 120 Hz 实机交错 A/B 验证

### Task 2.5 — 构建 `cd67-perf-w12` 并执行实机交错 A/B（需用户当次授权 `fastboot boot`）
- [x] 构建 `cd67-perf-w12`（与 `cd66-perf-base` 完全相同的新内核 `f1f4139e…` 与启动参数，仅升级 `NativeMetal` 至 Wave 2 HEAD `d5b1834`，镜像 `boot-v4-payload.bigwin-cd67-perf-w12.img` SHA-256 `5e0125caffb534c3b4f3434d9cc0b9735fe8b60ad2fcf6e1f136fd5f3fbeee8c`、`NativeAdrenoMetal` CDHash `1be01982e0f2ceae3a05138b2d1d2fdc06e5b1fa`），完成打包前 CDHash / `trustcache` / 载荷逐文件对照 / 溯源 JSON 审计（**Not run on hardware**）。
- [ ] 征得用户同意后，在 `sheng` 上按 `A (cd66) → B (cd67) → A (cd66) → B (cd67)` 交错启动，采集：
  1. 正确性回归全套（`p0_p1_test`、`CAShapeLayer` 512×512、`ci_filters.js`、`mask_formats.js`、`fbfetch_order.js`、Safari/Music/桌面视觉核对）；
  2. 120 Hz 性能与资源 9 维对比表（`WindowServer` CPU%、`CTL_FLUSH` FPS、P50/P95/P99、`[mfb lag] bin0`、内核 syscall 次数、`vm_stat` Wired）。
- [ ] 将实测数据更新至 `HANDOFF.md` 与 `LLM-Docs`（准备后续 PR 互链），随后进入第二阶段（Wave 3 着色器零卡顿 + Wave 4 GMEM/UBWC/子分配器 + Wave 5 FP16）。
