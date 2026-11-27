# 计划：缩减客户端进程 GPU 常驻内存池（P5 治本）与补齐 `presentsWithTransaction` GPU 完成同步（P4）

日期：2026-11-27

## 1. 背景与目标

1. **P5（每图形进程常驻 63–81.5 MB `IOKit` Dirty 内存 + 16–32 MB 隐藏内核 `Private` 锁页）**：
   - `metal2vulkan-runtime` 按独显工作站规格为每个打开 `MTLDevice` 的进程固定分配：
     - `arrays.rs` 全局 bindless `VkDescriptorPool`（`TEXTURES = 65,536`、`LEVEL_ELEMENTS = 65,536`、`SAMPLER_ELEMENTS = 8,000`），Turnip 分配单块约 **28.0 MB** BO 并在初始化 `fill()` 时全量写脏；
     - `staging.rs` 常驻上传环 `REGION_LEN = 16 MiB`（**16.0 MB**，后台立即预造）；
     - `memory.rs` `Shared` 与 `Private` 池单元 `ALLOCATION_LEN = 16 MiB`（初始化 `stock()` 各预造 1 块；一旦切出任意小缓冲打破 `State::whole`，后台线程立即再预造第 2 个 **16.0 MB** 备用整块且永不释放）；
     - `ring.rs` 参数环 `BLOCK = 2 MiB`（切出 `nil`/`zero`/`whole` 3 槽后 `29 < SPARE(32)`，立即预造第 2 个 **2.0 MB** 块）。
   - 叠加 `Adreno740` 在创建 BO 时调用 `descriptor->prepare()` 全量 wire 物理页，`DockHelper`（软水线 15 MB）背负 81.5 MB `IOKit` Dirty，`UserNotificationCenter`（软水线 50 MB）背负 63.0 MB，全系统 25+ 个小图形进程合计白锁死约 **1.8–3.0 GiB** 物理页。
2. **P4（照片网格上下滚动不刷新，切换页面才刷新）**：
   - `Tungsten.framework`（`PXGMetalViewRenderDestination` + `PXGMetalRenderer`）将 `MTKView` 设为 `presentsWithTransaction = YES`，不调用 `-[MTLCommandBuffer presentDrawable:]`，而是执行 `[cb commit]` → `[cb waitUntilScheduled]` → `[drawable present]`。
   - 本机无跨进程内核 `IOSurface` 硬件栅栏；`AdrenoMetal` 虽将 `presentDrawable:` 挂到了 `addCompletedHandler:`，但 `waitUntilScheduled` 在 `vkQueueSubmit2` 返回即放行，导致客户端主线程在 Adreno GPU 尚未写完 `IOSurface` 时就向 `WindowServer` 提交了 `CATransaction`，GPU 真正画完后已无新事务触发合成更新。

## 2. 上游查重记录

- 已拉取并检索 `UniXNU/UniXNU`、`UniXNU/AdrenoMetal`、`UniXNU/metal2vulkan`、`steelbrain/metal2vulkan`、`rponeawa/metal2vulkan` 全部分支提交及 GitHub PR/issue：
  - `git log --all -S "presentsWithTransaction"` / `-S "waitUntilScheduled"` / `-S "ALLOCATION_LEN"` / `-S "REGION_LEN"`：除既有调度跟踪与原始引入提交外，无任何针对跨进程 `presentsWithTransaction` 完成同步或客户端紧凑内存池的提交。
  - `gh search prs --owner UniXNU` 与 `--repo steelbrain/metal2vulkan` 查 `waitUntilScheduled`、`presentsWithTransaction`、`ALLOCATION_LEN`、`descriptor pool`：均 **0 条匹配**（查过，没有）。

## 3. 设计约束与关键不变量

1. **全系统着色器缓存（`SystemLayer` / `runtime_cache`）与运行时契约（`floor` / `one_path`）一致性**：
   - `metal2vulkan-runtime` 的单测 `the_readme_states_the_floor` / `the_floor_profile_states_exactly_the_floor` 强制要求 `floor.rs` 全局常量（`TEXTURES = 65,536`、`LEVEL_ELEMENTS = 65,536`、`SAMPLER_ELEMENTS = 8,000`）与 `README.md` 及 `profiles/vk12-bare.json` 一字不差；同时 `one_path` 静态守卫禁止运行时内部读环境变量。
   - 因此保持 `link.rs` 的 `IDENTITY_TEXTURES = 65,536` 与 `floor.rs` 全局常量完全不变（`WindowServer` 与客户端 100% 共享着色器缓存，默认 `compact_pools = false` 行为与上游逐字节一致）；在 `arrays.rs` 的 `Arrays::new_sized(..., compact)` 与 `Grants::with_sizes` 中按设备实例动态缩容：当 `options.compact_pools == true` 时，Set 1 描述符池采用 `COMPACT_TEXTURES = 4,096`、`COMPACT_LEVEL_ELEMENTS = 2,048`、`COMPACT_SAMPLER_ELEMENTS = 4,500`，使客户端单进程描述符池从 **28.0 MB** 直降至约 **1.65 MB**（初始化 `fill_sized()` 写脏量同步缩减约 94%），桥侧 `NativeMetalBridge.rs` 通过新增的 `Device::index_range(class)` 按实际容量（`1..4,096`）授权索引池。
2. **保留 `WindowServer` 高吞吐池，仅对非合成器客户端启用紧凑池（`DeviceOptions::compact_pools`）**：
   - 在 `metal2vulkan_runtime::DeviceOptions` 新增 `pub compact_pools: bool`（默认 `false`，保持合成器与现有单元测试默认行为不变）。
   - 前端在 `native_bridge_metal_open` 中对 `!nativeIsRenderServer() && !getenv("NATIVE_METAL_FULL_POOLS")` 置 `nmb_device_set_compact_pools(true)`：
     - **`Pool`（`memory.rs`）**：紧凑模式下单元长度 `unit_len = 2 MiB`（满足 `BASE_ALIGN = 2 MiB` 与 `GRANULE = 64 KiB`）；`stock()` 不预造首块（按需首取时分配 `2 MiB`），后台线程 `run()` 不因缺少整块空闲单元而预造第 2 块备用单元（大于 `2 MiB` 的请求照常走独立长块并在空闲 250 ms 后回收）。未用 `Private` 缓冲的小进程隐藏内核锁页降为 **0 MB**，小 `Shared` 用量降为 **2 MB**（原为 32 MB Shared + 16~32 MB Private）。
     - **`Staging`（`staging.rs` / `submit.rs`）**：紧凑模式下常驻上传环 `region_len = 2 MiB`，且初始化时不置 `asked[StagingRegion] = true`（懒分配：首次发生 `<= 2 MiB` 的 CPU↔纹理拷贝时按需创建；`> 2 MiB` 的大拷贝原本自动走临时 `Stage::Own` 并在完成后释放）。不传 CPU 纹理的进程降为 **0 MB**，传纹理的进程降为 **2 MB**（原为固定 16 MB）。
     - **`Ring`（`ring.rs`）**：紧凑模式下参数环单块为 `8 * 64 KiB = 512 KiB`，触发后台补块的空闲阈值 `spare = 2`（切出 `nil`/`zero`/`whole` 3 槽后仍余 5 槽 `>= 2`，不触发预造第 2 块），常驻从 **4.0 MB** 降至 **0.5 MB**。
   - **预期内存账目**：普通小图形进程的 `IOKit` 常驻映射从 **63–81.5 MB** 降至 **约 3.3–7.3 MB**（含隐藏 `Private` 锁页每进程净省 **75–105 MB**）。
3. **`waitUntilScheduled` 同步绝不能阻塞在 `completedHandlers` 上（防死锁）**：
   - 现有主机回归 `bridge/scheduled_host.mm` 明确要求：被阻塞的 `completedHandler` 绝不能卡住 `waitUntilScheduled`（应用常在 `completedHandler` 中等待主线程，而主线程正在调用 `waitUntilScheduled`）。
   - 因此不能把 `waitUntilScheduled` 简单改成 `waitUntilCompleted`（后者等待 `state.finished`，即全部 `completedHandlers` 返回）。
   - 正确做法：
     1. 在 `metal2vulkan-runtime` 的 `CbState` 记录最后一次提交的 timeline 进度值 `submitted_value: u64`（由 `submit.rs` 提交批次成功时写入），新增公开方法 `CommandBuffer::wait_until_gpu_completed(&self)`：调用 `not_in_scheduled_handler()?` → `self.send()` → 等待 `scheduled_ran` 或终态 → 若 `submitted_value > 0` 则释放状态锁并直接调用 `core.done.wait(&core, submitted_value)`（底层 `vkWaitSemaphores`，完全不依赖 `Complete` 线程回调）。
     2. 在 `AdrenoMetal` 桥导出 `nmb_command_buffer_wait_gpu_completed(NmbCommandBuffer *)`。
     3. 在 `NativeBridgeMetalFrontend.mm` 中，给 `NBCommandBuffer` 增加 `BOOL presentedDrawable`（在三个 `presentDrawable:...` 方法中置 `YES`），并对 `_surfaces` 的读取与清空加 `@synchronized(self)` 保护；在 `-[NBCommandBuffer waitUntilScheduled]` 完成原有的 `nmb_command_buffer_wait_scheduled` 与 `_schedulingHandlers` 等待后，当 `!self.failedLocally && !isRenderServer() && self.nativePresentation && !self.presentedDrawable && !getenv("NATIVE_METAL_NO_TX_SYNC")` 时，调用 `nmb_command_buffer_wait_gpu_completed(_handle)` 并刷表面缓存，确保紧随其后的 `[drawable present]` 提交给 `WindowServer` 的 `IOSurface` 必定已完成 GPU 写入。

## 4. 任务拆分与验证步骤

### Task 1：`metal2vulkan` 补丁（实例级紧凑描述符池 + `compact_pools` + `wait_until_gpu_completed`）
- **改动文件**（打包为 `UniXNU/drivers/AdrenoMetal/bridge/patches/runtime-compact-client-pools-and-gpu-wait.patch`，并在 `UniXNU/scripts/build-adreno-metal-bridge.py` 的 `PATCHES` 注册）：
  - `crates/metal2vulkan-runtime/src/arrays.rs` & `texture.rs`：`Arrays::new_sized(..., compact)` 与 `Grants::with_sizes` 在 `compact=true` 时采用 `(4_096, 2_048, 4_500)` 描述符数组规模，`write_second` / `second_resource_id` 按实例 `arrays.textures` 偏移。
  - `crates/metal2vulkan-runtime/src/device.rs`：`DeviceOptions` 增加 `pub compact_pools: bool`，新增 `Device::index_range(class)`，透传给 `Arrays::new_sized`、`Pool::new`、`Work::new`、`Ring::new` 与 `memory::stock`。
  - `crates/metal2vulkan-runtime/src/memory.rs`：`Pool` 持有 `unit_len` 与 `compact`；紧凑模式下 `unit_len = 2 MiB`，`stock()` 跳过预造，`run()` 不维持空闲 `whole` 备用块。
  - `crates/metal2vulkan-runtime/src/staging.rs` & `submit.rs`：`Work` 持有 `staging_len`（默认 `16 MiB`，紧凑模式 `2 MiB`），紧凑模式下 `Pool::new` 不预置 `asked[StagingRegion]`，首次 `stage()` 按需创建。
  - `crates/metal2vulkan-runtime/src/ring.rs`：`Ring` 按 `compact` 选择块长（`2 MiB` vs `512 KiB`）与 `spare`（`32` vs `2`）。
  - `crates/metal2vulkan-runtime/src/command.rs` & `submit.rs`：记录 `submitted_value` 并实现 `CommandBuffer::wait_until_gpu_completed(&self)`。
  - `crates/metal2vulkan-runtime/src/tests/arrays.rs`：新增 `compact_grants_bound_textures_by_compact_capacity` 单元测试。

### Task 2：`AdrenoMetal` 桥与前端同步及主机回归测试
- **改动文件**：
  - `UniXNU/drivers/AdrenoMetal/bridge/NativeMetalBridge.rs`、`NativeMetalObjects.h`、`NativeMetalObjects.rs`：增加 `nmb_device_set_compact_pools(bool)` 与 `nmb_command_buffer_wait_gpu_completed(NmbCommandBuffer *)`。
  - `UniXNU/drivers/AdrenoMetal/NativeBridgeMetalFrontend.mm`：
    - `native_bridge_metal_open` 对非 `WindowServer` 进程开启紧凑内存池（支持 `NATIVE_METAL_FULL_POOLS=1` 回退）；
    - `NBCommandBuffer` 记录 `presentedDrawable`，对 `_surfaces` 访问加同步保护，在 `waitUntilScheduled` 中为跨进程事务呈现（`!isRenderServer() && self.nativePresentation && !self.presentedDrawable`）补齐 `nmb_command_buffer_wait_gpu_completed`。
  - `UniXNU/drivers/AdrenoMetal/bridge/scheduled_host.mm`：新增回归用例——向导入了 `IOSurface` 的纹理编码渲染/填充，同时挂载一个阻塞中的 `completedHandler`，验证未调用 `presentDrawable:` 时 `waitUntilScheduled` 在 GPU 写完 `IOSurface` 像素后立即返回且**不被阻塞的 `completedHandler` 卡住**。

### Task 3：主机全套测试与 `macos27` 插件/载荷构建验证
1. 运行 `metal2vulkan` 补丁干净应用检查与 `check-metal-runtime-interface.py`。
2. 运行桥与运行时 `cargo test`。
3. 运行 `python3 scripts/check-native-metal-frontend-host.py`（覆盖 `frontend_host`、`scheduled_host`、`present_host`、`resource_lifetime_host` 等全套 MoltenVK 主机验证）。
4. 运行 `python3 scripts/build-adreno-metal-plugin.py --target macos27` 验证 arm64e 交叉编译、PAC 重写与 4K 签名全绿；需要出新镜像时打包 `cd46` 供上机实测。
