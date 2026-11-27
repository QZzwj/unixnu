# `cd46` 独立代码审查与修复报告（2026-11-27）

审查范围覆盖 `cd46` 构建前所有新增与修改代码：
1. **GPU 与板级内核审查（子代理 `116b23c2`）**：`AdrenoMetal`（P4 `presentsWithTransaction` 跨进程同步、P5 `compact_pools` 客户端紧凑池）、`UniXNU-sheng`（`BootWatchdogPolicy.c`、`AksDiagExport.h`/`BootDiagExport.c`/`KeyStoreProbe.cpp`、`drivers/QcomIris/kernel/VtHost.cpp`）。
2. **Music 桥接、边车与备选脚本审查（子代理 `63fe8648`）**：`UniXNU`（`macos-music-bridge-inject.patch`、`MusicBridge.mm`、`unixnu_music_sidecar.py`、`music-bridge/build.py`、`build-boot-runtime.py`）与根仓脚本（`tablet-setup-apple-music-pwa.sh`、`tablet-restore-stock-music-dock.sh`），对照 macOS 27 `/System/Applications/Music.app/Contents/MacOS/Music`、`/usr/lib/dyld` 真机 `arm64e` 反汇编与 `xnu-12377` 源码逐行核验。

---

## 一、GPU 与板级内核审查发现及修复

### 必修项（Blocking）

| 编号 | 位置 | 根因 | 修复结果 |
|---|---|---|---|
| **GPU-B1** | `metal2vulkan-runtime/src/places.rs` | 池化纹理分配器（承载全部 `Private`/`Memoryless`/普通 `Shared` 纹理与 16B 对齐 `Copied` `IOSurface` 图标纹理）硬编码 `BLOCK_LEN = 16 MiB`，且永久缓存 1 个空标准块，导致每个客户端进程仍常驻锁死 `16 MiB` GPU 显存。 | 移除硬编码 `BLOCK_LEN`，在 `count_unit`、`Places::place` 与 `Places::release` 全面跟随 `core.pool.unit_len`（客户端紧凑池 `2 MiB`）。 |
| **GPU-B2** | `command.rs` + `submit.rs` | `nativePresentation == YES && !presentedDrawable` 但录入了 0 条 GPU 命令的空命令缓冲走 `Fifo::behind_held` 直接进 `ended`，未调 `cb.note_submitted(...)`；若 `m2v-complete` 正阻塞在前序 `completedHandler` 等待当前线程，`wait_until_gpu_completed` 永久死锁。 | `submitted_value` 改为 `Option<u64>`；`Fifo::behind_held` 无挂起组分支调 `cb.note_submitted(pending.value)`；`Some(0)` 立即返回 `Ok(())`，并在 `scheduled_host.mm` 新增 Variant 5 回归测试。 |
| **KRN-B3** | `UniXNU-sheng/package/BootWatchdogPolicy.c` | `strlcat(policy, policy_tail, ...)` 未检查返回值（满缓冲写出残缺 XML 导致 `launchd` 拒载、`watchdogd` 重启），且叠加 `macos_disabled_jobs` + `lite=2` + 合法 `jobs`/`enable_jobs` 最坏可达 `5,477 B > 2,048 B`。 | 将 `.bss` 中 `policy` 扩至 `6144`（占 `0 B` `__TEXT`），检查全部 `strlcat` 返回值，并在 `check-boot-watchdog-policy.py` 新增满载 XML 尾部完整性断言。 |
| **KRN-B4** | `UniXNU-sheng/drivers/QcomIris/kernel/VtHost.cpp` | `WallpaperAerialsExtension` 每 ~3s 新建解码会话且不发 `dinv`，1s 空闲超时走 `closeDevice(s)` 而非 `teardown(s)`，未关闭 `s->surfaces`（`IOSurfaceRootUserClient`），每个残留会话仍可锁死最多 48 个 25 MB 4K P010 表面。 | 在 `closeDevice(s)` 末尾对非编码器会话加 `s->surfaceLock` 调 `s->surfaces->clientClose()` 并清零 `s->knownCount`（恢复时 `vt_host_message` 自动按需重开）。 |

### 顺手加固项（Medium）

- **GPU-M1 / M4**：`ring.rs` 故障跨度追踪改为 `core.ring.block_len`；`arrays.rs` 与 `texture.rs` 的 `Limit::LodClampVariants` / `Limit::LevelElements` 上报实际紧凑容量。
- **KRN-M2**：`VtHost.cpp` 中 `lookupSurface` 在 `status == kIOReturnSuccess && !good` 时调 `releaseSurface` 防单平面表面句柄泄漏；`releaseSurface` 失败记 `failed(43, r)`；`unmapBuffer` 原子清零 `m.surfaceId`；迟到未匹配 `Dbuf` 回复补发 `forgetSurfaces`（`Dfub`）；新增 `static_assert(MaxCaptureBuffers < cap)`。
- **KRN-M5**：`KeyStoreProbe.cpp` 与 `BootDiagExport.c` 环形槽改用 `__atomic_thread_fence(__ATOMIC_ACQ_REL)` + 字段级 `__atomic_store_n`/`__atomic_load_n`（`__ATOMIC_RELAXED`），消除编译器指令上提与 C11/C++17 `memcpy` 数据竞争。

---

## 二、Music 桥接与边车审查发现及修复

### 必修项（Blocking）

| 编号 | 位置 | 根因 | 修复结果 |
|---|---|---|---|
| **MUS-B1** | `MusicBridge.mm` + `test_music_bridge.py` | 经真机 `Music.app` `otool -ov` 与反汇编核实，`-[ITAVAsset assetURL]` 属性类型为 `NSString *`（`T@"NSString"`）而非 `NSURL *`；直接对其调 `.isFileURL` 会在首曲加载时抛 `unrecognized selector` 崩溃。 | 新增 `coerceAssetURL(id raw)` 兼容 `NSString *` 与 `NSURL *`，同时将 `.m4p` 纳入受保护扩展名；同步将 `test_music_bridge.py` 模拟 `ITAVAsset.assetURL` 改为 `NSString *`。 |
| **MUS-B2** | `unixnu_music_sidecar.py` | `create_server()` 在 `ThreadingHTTPServer` `bind` 之前先写 `ipc.token`，重复拉起边车时新进程先覆盖令牌再因 `EADDRINUSE` 退出，导致在跑边车后续请求全部 `403 unauthorized`。 | 改为先 `bind` 端口成功后再启动 `SidecarController` 并原子写入 `ipc.token` / `ipc.port`，新增单测验证重复启动不破坏原令牌。 |
| **MUS-B3** | `MusicBridge.mm` + `unixnu_music_sidecar.py` | `Music.app` 冷启动恢复暂停队列时 `observedPlayer == nil`，原 `wantPlay = (obs == nil) ? true : ...` 导致暂停态自启动放歌。 | 改为 `wantPlay = (obs != nil) && (obs.rate > 0.01f)`，并在边车队列中将紧随其后的 `play`/`pause` 原地合并进待执行的 `load_play`。 |
| **MUS-B4** | `MusicBridge.mm` + `unixnu_music_sidecar.py` | 自动切歌时 `notifyPlayerRate` 与 `_didBecomeActivePlayerItem` 先后触发两次 `load_play`；播完最后一首 `currentItem == nil` 时未通知边车停止。 | 已激活同一 `AVPlayerItem` 时不重复发 `load_play`，边车侧增加 1.5s 同曲去重；`currentItem == nil` 或切非桥接曲目时发 `stop`。 |
| **MUS-B5** | `music-bridge/build.py` + `MusicBridge.mm` | `KeepAlive: True` 在 `EADDRINUSE` 退出 `0` 时仍每 5s 重启；`/usr/bin/python3` 为 `libxcselect` 桩，无 CLT 时弹窗报错循环。 | `KeepAlive` 改为 `{"SuccessfulExit": False}`；LaunchAgent 与 `maybeSpawnSidecar` 仅探测 CLT / Homebrew / `/usr/local` 真实 `python3`，并对子进程 `waitpid(..., WNOHANG)` 回收。 |
| **MUS-B6** | `unixnu_music_sidecar.py` | 未捕获 `SIGHUP`，且边车异常退出后下次启动无条件删 `SingletonLock` 拉起第二个 Chrome 会损坏同一 `chrome-profile` 的 Cookies/LevelDB。 | 注册 `SIGHUP`；退出时先发 `Browser.close` 并 `kill()+wait()`；启动前按 `chrome.pid` 与 `SingletonLock` 精确校验并回收残留同目录 Chrome 进程。 |

### 顺手加固项（Medium）

- **MUS-M1**：`resolveBridgedAdamID` 仅在 `itavAsset != nil` 时缓存关联对象，修复带 `storeItemInt64ID > 0` 的已购无 DRM 本地音频被提前误标问题（已在 `test_music_bridge.py` 实测覆盖）。
- **MUS-M2**：拆出独立 `g_pollQueue`（`250 ms` 超时、不重试）避免阻塞控制指令；静音 WAV 时长加 `1.0s` 余量抵消 `durationFromExternalMetadata` 毫秒整除截断；缓冲期锚定 `g_targetStartSec` 而非硬跳 `0:00`；边车记录 `__unixnuLoadedSongId` / `__unixnuEndedSongId` 兼容区域曲目 ID 映射与曲末切歌。
- **MUS-M3 / M4 / M5**：`CDPWebSocket` 增加跨分片总长上限、剩余超时递减与异常自动关连接，移除多余 `--remote-allow-origins`；两个平板脚本改用 `defaults export/import com.apple.dock` 避免 `cfprefsd` 回写覆盖；`build-boot-runtime.py` 显式纳入 `music_report` 信任判定。

---

## 三、修复提交与主机回归验证

- **提交记录**：
  - `UniXNU-sheng`：`6b0d949`（代码修复）、`35d9ec3`（`porting.toml`）
  - `UniXNU/drivers/AdrenoMetal`：`7e1f266`
  - `UniXNU`：`7179e43`
- **验证结果（全部 PASS）**：
  - `metal2vulkan-runtime --lib`：194 passed, 0 failed
  - `adreno-metal-bridge --lib`：31 passed, 0 failed；`build-adreno-metal-bridge.py --target macos27 --check-only` PASS；`scheduled_host.mm`（含 Variant 5）与 `NativeBridgeMetalFrontend.mm` 主机链接及 `arm64-apple-ios17.0` `-Werror` 编译通过
  - `UniXNU-sheng`：`check-boot-watchdog-policy.py`、`check-vt-surface-cache-host.py`、`drivers/QcomIris/tools/check.sh`、`check-aks-diag-export-host.py`、`check-log-formats.py`、`porting-record.py check`（18 区）全部通过
  - `UniXNU`：`test_music_bridge.py` + `test_music_sidecar.py`（4/4，ASan+UBSan）、`tests/macos`（55/55）、`tests/build`（46/46）、`scripts/check-unixnu.py` 全部通过；两个平板脚本 `sh -n` 通过
