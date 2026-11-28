# `cd52-oc` 登录后硬复位退回 fastboot：问题记录与 `cd53-oc` 修复方案

日期：2026-11-28  
关联追踪：[`docs/issues/2026-11-27-issue-tracker.md`](../../issues/2026-11-27-issue-tracker.md)（P15）、[`HANDOFF.md`](../../../HANDOFF.md)  
涉及镜像：`cd52-oc`（`2a6b9880…`，首次把 `cd51-perf-oc` GPU/Display/Touch/Swap 内核栈送上真机）

---

## 一、 问题现象与完整时间线（On hardware）

2026-11-28 `10:40:38`（CST；平板时钟 PST = CST − 16h）从内存启动 `boot-v4-payload.bigwin-cd52-oc.img`（`2a6b9880…`），启动前槽位 `a`、重试次数 `5`、`slot-unbootable:a: no`、电压 `4438 mV`。

| 北京时间（CST） | 平板时间（PST） | 事件与证据来源 |
|---|---|---|
| `10:40:38` | `18:40:38` | `fastboot boot` 送入内存启动，45 s 引导观察期通过。 |
| `10:40:58` | `18:40:58` | `BootLog` 打开日志窗口（`t = 0 s`），标记 PMIC 重启原因单元为 `bootloader`（`uefi-watchdog=1`），接管 30 s Gunyah 看门狗。 |
| `10:41:49` – `10:42:13` | `18:41:49` – `18:42:13` | 两次 SSH 连通核对通过：`uptime 51s`、负载 `9.82`、`memorystatus_level = 87`、`WindowServer` `runs = 1`（CPU `3.8%`）、`cs_native4k` 全 0、GPU 与 Music 载荷哈希全部逐字节匹配。 |
| `10:43:00` | `18:43:00` | 键盘壳完成认证（`sheng keyboard: cover authenticated`）。 |
| `10:43:51` – `10:43:59` | `18:43:51` – `18:43:59` | 用户登录桌面，会话恢复并发拉起 `WindowManager`、`Safari`、`Music`、`Activity Monitor`、`Clash Verge`、`WallpaperAerialsExtension` 等图形进程。 |
| `10:44:00.45` | `18:44:00.45` | `BootLog` 写入最后一个槽位 **`#slot 90`（`uptime_s = 181`、`rounds = 91`、`write_errors = 0`、`state = 2`）**，随即因 `now > LogSteadyUptimeS (180)` 进入 **`30 s` 稳态休眠**。 |
| `10:44:00.73` | `18:44:00.73` | 持久化系统统一日志最后一条记录（距 `#slot 90` 仅 `0.28 s`），此后无任何日志、无 `DiagnosticReports` 崩溃文件。 |
| `10:44` – `10:45` | `18:44` – `18:45` | 系统发生未预期硬复位，因 `BootLog` 启动时已写 PMIC `bootloader` 标志而直接落回 fastboot（核查 fastboot 状态安全：槽位 `a`、重试次数 `5`、`slot-unbootable:a: no`、电压 `4400 mV`）。 |
| `10:47:28` – `10:48:40` | `18:47:28` – `18:48:40` | 经用户同意从内存启动稳态 `cd50-oc`（`c32a724c…`），通过 `sysctl -b kern.unixnu_prev_log` 提取 `cd52-oc` 持久化日志（`4.2 MiB`）并用 `UniXNU-sheng/scripts/read-sheng-log.py --prev` 解析取证。 |

---

## 二、 根因分析

### 1. 已确认高危内核缺陷：`Adreno740` `submit()` / `release()` 内核栈帧膨胀至 `8,672 B`（超 16 KiB 内核栈一半）

`cd52-oc` 首次在真机上运行 `cd51-perf-oc` 引入的 `UniXNU/drivers/Adreno740` 提交 `3f3a1a4e`（按需宿主导入缓存维护，将 `NativeAdrenoSubmitMaxBuffers` 由 `128` 提升至 `160` 并在 `struct Job` 中新增 `uint8_t handle_write_import[160]`）：

1. **`struct Job` 体积膨胀至 ~4.1 KiB**：
   - `uint64_t handles[160]`（`1,280 B`）+ `uint8_t handle_write_import[160]`（`160 B`）+ `uint32_t words[160 * 4]`（`2,560 B`）+ 其余字段 ≈ `4,100 B`。
2. **值清零写法在内核栈上构造完整 `Job` 临时对象**：
   - `UniXNU/drivers/Adreno740/NativeAdrenoSubmit.cpp` 中：
     - `NativeAdrenoSubmit::release()` 第 518 行与第 550 行写了 `job = {};`
     - `NativeAdrenoSubmit::submit()` 第 805 行写了 `*job = Job{};`
   - 编译器为这两处赋值分别在栈帧内分配了完整的临时 `Job` 缓冲区。
3. **对 `cd50-oc` 与 `cd52-oc` 实编目标文件 `NativeAdrenoSubmit.o` 反汇编对比（已验证）**：

| 函数 | `cd50-oc` 栈帧 | `cd52-oc` 栈帧 | 变化与影响 |
|---|---:|---:|---|
| `NativeAdrenoSubmit::submit()` | `3,392 B` | **`4,448 B`**（`0x1100` + 保存寄存器） | 跨过 `4,096 B` 阈值，clang 首次插入 `___chkstk_darwin` 护栏探测 |
| `NativeAdrenoSubmit::release()` | `3,200 B` | **`4,224 B`**（`0x1030` + 保存寄存器） | 跨过 `4,096 B` 阈值，clang 首次插入 `___chkstk_darwin` 护栏探测 |
| **`submit() → retireCompleted() → release()` 嵌套合计** | `6,592 B` | **`8,672 B`** | 仅这两层即占去 XNU arm64 **`16,384 B`（`KERNEL_STACK_SIZE`）** 的 `53%` |

4. **附带检查**：
   - 已核验 `cd52-oc` `kernel.macho` 中 `___chkstk_darwin`（`0xfffffff00c2285c0`）的 auth-ptr 重定位有效（`0x80110000052245c0`），其指令确为按 `4 KiB` 步进执行 `ldrb wzr, [sp - 0x1000]` 栈护栏页探测；
   - `_is_io_connect_method` 自身栈帧为 `368 B`、`__Xio_connect_method` 为 `288 B`、`_ipc_kobject_server` 为 `192 B`、`NativeAdrenoPublish`/`NativeAdrenoUserClient` 约 `1.2 KiB`，再叠加系统调用入口、IOLock/SMMU/VM 路径及嵌套中断，一旦多客户端并发提交触发 `submit() → retireCompleted() → release()` 嵌套，栈指针或 `___chkstk_darwin` 护栏探测极易触碰 16 KiB 内核栈底部的未映射保护页，在 EL1 触发双重异常直接硬复位（不经过普通 `panic()` 屏幕与 `boot_log_panic_flush()`，与 `BootLog` 头部保留 `state = 2` 完全吻合）。
   - 同时观察到 `GpuPowerProbe.o` 中的自测函数 `userClientTest()`（`4,608 B`）、`ucRound()`（`4,192 B`）、`wrapperRound()`（`4,320 B`）也因在栈上分配 `NativeAdrenoAbiSubmit`（`3,872 B`）超过 4 KiB 触发了 `___chkstk_darwin`（虽然常规 `gpu-power=9` 不跑自测，但也应一并排查/消除风险）。

### 2. 次要取证盲区：`BootLog.c` 稳态 30 s 落盘周期

- `UniXNU-sheng` 提交 `17d5af2f` 在 `package/BootLog.c` 中加入 `LogSteadyUptimeS = 180` / `LogSteadyPeriodMs = 30000`，当 `now > 180 s` 时将 UFS 落盘周期从 `2 s` 放宽到 `30 s`。
- 本次复现恰好在 `#slot 90`（`t = 181 s`，`18:44:00.45`）刚切入 `30 s` 休眠后发生复位，导致 `18:44:00.73` 之后若有任何未触发 `boot_log_panic_flush()` 的内核告警或 30 s 看门狗前兆均未能落盘。

### 3. 尚未完全排除的次级候选（需修完栈溢出后实机复验确认）

因 `cd52-oc` 属于无 `boot_log_panic_flush()` 的硬复位，且同时首次上机了全部 `cd51-perf-oc` 内核改动，在修完已确认的 `8,672 B` 内核栈缺陷后，仍需对以下首次上机模块保持复验观察：
- `GopFramebuffer`（`34c7f030`、`2424a169`）：`IOInterruptEventSource` 无 provider 唤醒 `fenceWake->interruptOccurred(nullptr, nullptr, 0)`；
- `Adreno740`（`b31df529`、`09eaa877`）：`notifyFenceListener` 与 `wait()` 提前 `retireCompleted()`；
- `UniXNU`（`495da76f`）：`macos-jetsam-swap-policy.patch`（本次开机时 `memorystatus_level = 87`，尚未进入内存压力区，相关性较低）；
- `UniXNU-sheng`（`52401e9c`、`b7b7090a`）：`TouchProbe` 与 `GpuPowerProbe` 堆分配。

---

## 三、 修复方案与实施计划（`cd53-oc`）

### 步骤 1：消除 `NativeAdrenoSubmit` 的 `8.6 KiB` 栈临时对象（`UniXNU/drivers/Adreno740`）

1. 在 `NativeAdrenoSubmit.h` 的 `struct Job` 中新增原地清零辅助方法（或静态内联函数）：
   ```cpp
   void clear() { memset(this, 0, sizeof(*this)); }
   ```
   （确认 `Job` 为 POD/trivially copyable，可用 `static_assert` 保护，所有默认初始值均为 `0`/`false`/`nullptr`）。
2. 将 `NativeAdrenoSubmit.cpp` 中所有 `job = {};`（`release()` 第 518、550 行）和 `*job = Job{};`（`submit()` 第 805 行，以及全文排查是否还有其它大结构体值清零）替换为 `job.clear()` / `job->clear()`。
3. **编译校验硬门禁**：
   - 检查 arm64e 内核编译产物 `NativeAdrenoSubmit.o`：
     - `nm -u NativeAdrenoSubmit.o | grep chkstk` 必须为空（**零 `___chkstk_darwin`**）；
     - `NativeAdrenoSubmit::submit()` 与 `NativeAdrenoSubmit::release()` 的栈帧均必须降至 **`< 512 B`**（两层合计从 `8,672 B` 降到 `< 700 B`）。
   - 同时检查 `GpuPowerProbe.cpp` 中 `userClientTest()` / `ucRound()` / `wrapperRound()` 的 `NativeAdrenoAbiSubmit` 栈局部对象（若改动安全且简单，一并改为堆分配或复用缓冲区，消除 `GpuPowerProbe.o` 的 `___chkstk_darwin`）。
4. 跑通 `Adreno740` ASan+UBSan 全套单测（8/8）。

### 步骤 2：恢复 `BootLog` 稳态 `2 s` 落盘以消除取证盲区（`UniXNU-sheng`）

1. 临时将 `UniXNU-sheng/package/BootLog.c` 中 `LogSteadyPeriodMs` 回退（或保持 `2000 ms`），确保 `t > 180 s` 后任何内核异常前兆都能在 2 s 内同步到 UFS 日志窗口；待 `cd53-oc` 桌面长期运行稳定后再评估是否重新启用低频落盘（例如先用 `5–10 s`）。
2. 跑通 `UniXNU-sheng` 主机检查（含 `check-boot-log-host.py`、`check-log-formats.py`）。

### 步骤 3：推进子模块指针、全量主机测试与构建 `cd53-oc`（`UniXNU`）

1. 在 `UniXNU` 中推进 `drivers/Adreno740` 子模块指针（`UniXNU-sheng` 保持 9 个本机根卷策略文件不动）。
2. 跑通主机全套测试：`tests/macos`、`tests/build`、`local-tools/tests`、`scripts/check-unixnu.py`、`tests/codesign/test_text_fixup.py`。
3. 按与 `cd52-oc` 相同的流程构建 **`cd53-oc`**（`./unixnu build kernel payload --os macos-27`），确保内核、GPU 载荷（`gpu-build.json`）、Music 桥接/边车与 `trustcache` 逐字节校验一致，且 OS 镜像干净卸载；记录溯源 `cd53.json` / `cd53-images.json` 并更新 `HANDOFF.md`。
4. **上机前必须等待用户当次明确同意再 `fastboot boot`**。

### 步骤 4：上机验证与二分兜底策略

1. 上机启动 `cd53-oc`，完成登录后连续观察 `> 10 分钟`（重点覆盖登录恢复、`Safari` + `Music` + 动态壁纸并发渲染、120 Hz 滚动、Music 4 项修复及 CPU/Swap 对比）。
2. **如果 `cd53-oc` 仍复现硬复位**：
   - 因 `BootLog` 已恢复 `2 s` 落盘，复现后重进 `cd50-oc` 提取 `kern.unixnu_prev_log` 可立即拿到崩溃前 `≤ 2 s` 的最后内核状态；
   - 同时可立即启动二分隔离：先仅用 `gpu-maint-all=1` 或拆分「`cd50` 稳态内核 + `cd52` Music 载荷」对照镜像，快速把 Music 验证与 `cd51-perf` 剩余内核改动（`GopFramebuffer` `fenceWake` / `TouchProbe` / `Swap`）完全解耦。

---

## 四、 实施进度与 `cd53-oc` 构建校验记录（2026-11-28 11:20–11:29）

状态：**步骤 1–3 已全部完成并构建出 `cd53-oc`（Not run on hardware）**；步骤 4 上机验证待用户当次明确同意后执行 `fastboot boot`。

### 1. 代码提交（全部为用户身份 `huanmeng`、零 AI 署名、未推送、9 个本机根卷策略文件未动）

| 仓库 | 分支 | 提交 | 内容 |
|---|---|---|---|
| `UniXNU/drivers/Adreno740` | `local/owned-map-on-2962e28` | `9c067b5647d0947bb85018c2d4dcc82ee7e42adc` | `fix(submit): clear Job in place to keep submit/release off the kernel stack`（`NativeAdrenoSubmit.h/.cpp` 新增 `Job::clear()` `__builtin_memset + priority = -1` 与 `static_assert(__is_trivially_copyable(Job))`，替换 `release()` L518/L550 与 `submit()` L805 值清零） |
| `UniXNU-sheng` | `main` | `9984bcfde30840d34ec43585fa1d26064c0f63bb` | `fix(gpu): allocate NativeAdrenoAbiSubmit scratch on heap in GpuPowerProbe`（新增 RAII `AbiSubmitScratch` 替换 `ucRound`/`ucStress`/`wrapperRound` 共 4 处栈局部对象） |
| `UniXNU-sheng` | `main` | `4ba799463df5708d52a0182dd393073409619847` | `fix(log): restore 2s steady-state BootLog sync cadence`（`LogSteadyPeriodMs = LogPeriodMs` `2000 ms`） |
| `UniXNU` | `main` | `59739a8791f76a3af52963d68d6c857a28a091f9` | `chore(drivers): bump Adreno740 for in-place Job clear` |

### 2. 主机测试与 arm64e 内核栈硬门禁（全通过）

- **单元与主机回归**：
  - `Adreno740` ASan+UBSan：**10/10 PASS**（含独立 `test_job_clear` 验证 `0xa5` 填充内存 `clear()` 后全部 22 字段与 `new Job{}` 逐项一致，`sizeof(Job) = 4112`）。
  - `UniXNU-sheng` 主机检查：**5/5 PASS**（`check-boot-log-host.py` 151 轮、`check-boot-log-prev-host.py`、`check-log-formats.py` 68 处、`check-boot-watchdog-policy.py`、`check-gpu-power-host.py`）。
  - `UniXNU` 全套主机测试：`tests/build` **46/46**、`local-tools/tests` **110/110**、`scripts/check-unixnu.py` **PASS**、`tests/macos` **91/91**、`tests/codesign/test_text_fixup.py` **9/9**。
- **实编 `cd53` 构建树 arm64e 内核栈硬门禁（`tree/build/...`，`Nov 28 11:27`）**：

| 目标文件 / 函数 | `cd52-oc` 栈帧 | `cd53-oc` 栈帧 | `nm -u \| grep chkstk` |
|---|---:|---:|---|
| `NativeAdrenoSubmit.o` 整文件 | 含 `___chkstk_darwin` | max `640 B`（`snapshot`） | **EMPTY**（PASS） |
| `NativeAdrenoSubmit::submit(..., Import*, unsigned long)` | `4,448 B` | **`448 B`**（`< 512 B`） | 无 |
| `NativeAdrenoSubmit::release(Job&, bool)` | `4,224 B` | **`176 B`**（`< 512 B`） | 无 |
| **`submit() + release()` 嵌套合计** | **`8,672 B`** | **`624 B`**（`retireCompleted()` `112 B`） | 无 |
| `GpuPowerProbe.o` 整文件 | 含 `___chkstk_darwin` | max `1,216 B`（`gpuDcvsThread`） | **EMPTY**（PASS） |
| `GpuPowerProbe` `userClientTest` / `wrapperRound` / `ucRound` | `4,704` / `4,416` / `4,288 B` | **`832` / `544` / `416 B`** | 无 |
| `BootLog.o` 整文件 | 无 | — | **EMPTY**（PASS） |

### 3. `cd53-oc` 构建产物与核验指纹（Not run on hardware）

- 构建日志与溯源：`UniXNU/out/build-logs/cd53-build.log`（`./unixnu build kernel payload --os macos-27 --data-ramdisk .../runtime/data.dbr`，`rc=0`，OS DMG `141-22233-021.dmg` 已干净卸载）、`UniXNU/out/provenance/cd53.json`、`UniXNU/out/provenance/cd53-images.json`。
- 启动镜像：**`UniXNU/out/flash/boot-v4-payload.bigwin-cd53-oc.img`**（`210,907,136 B`），SHA-256 `82f7181b2cf79f7ad194823f8b16e1f29d50b3055e2c18f999042e76ae90fe5d`（`bootimg-contents.py --payload` 核对一致；固件段仍 `e8c690a1…`）。
- 载荷与内核：
  - 变体载荷 `payload.cd53-oc.img`：`816632761706aa81fc27e9f839562d4a0263b09d14bc0a23b16a920f91a69bfa`（只读基础备份 `payload.cd53-base.img` `314abfc2eecff8419a7844bee3877ddad1652f985e362f3eaf17b499052acde2`）；`unixnu.toml` 参数与 `cd52-oc` / `cd51-perf-oc` 逐字节一致。
  - 内核 `kernel.macho`（只读备份 `kernel.macho.cd53-40710b43`）：`40710b43e602ab4e309fb8fd96d35ab189c3d4e515a7e7cfd82e2ba8a44d6483`（`mapping_complete=true`、`missing={}`、`stubbed={}`、`adreno_abi_sha256=e7ab9596…` 匹配 `NativeAdrenoABI.h`；`data.dbr` 仍 `39f9ad3f…`）。
  - 从镜像内 `kernel.macho.gpuaddon` 与 `kernel.macho.trustcache` 实抽核验一致：`gpu-build.json`（`component=34eab554…`、`runtime=4bde6c72…`、`turnip_uuid=3ad3e231…`）、`libunixnu_music_bridge.dylib`（`986be271…`，CDHash `d986c3504cae927f2f39da0e3918b0de67f8362b` 在 trustcache 内）、`unixnu-music-sidecar`（`4f56b01a…`）、`org.unixnu.music-sidecar.plist`（`0c22df15…`）。
