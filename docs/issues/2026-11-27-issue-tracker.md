# 问题处理与问题记录（2026-11-27）

macOS 27.3（26C5035r）在小米平板 6S Pro（sheng）上，2026-11-26 至 2026-11-27 实测中发现的问题。每条写清现象、证据、根因（标明"已确认"或"推断"）、做过什么、现在的状态和下一步。详细过程在 [`HANDOFF.md`](../../HANDOFF.md)。平板日志和取证原文都在 `UniXNU/out/boot-logs/`，不入库。

状态说明：**已修复**＝上机验证过；**已处理待验**＝改了但没上机；**进行中**；**未定位**；**结论**＝已有解释，不需要改代码。

## 总表

| 编号 | 问题 | 状态 | 最近的镜像 |
|---|---|---|---|
| P1 | Apple Music 一直切歌、没声音 | FairPlay 属硬件 SEP 边界；方案 2 的整曲 Widevine 链路已在 `cd48-oc` 实机跑通，但用户点歌仍会整首无声（P13）、歌词横跳（P14） | `cd48-oc` 上运行中 |
| P2 | iCloud / 隐私与安全性密码框不认正确密码 | **已修复**（`cd42` 起） | `cd42-music` 上验证 |
| P3 | 照片一打开就闪退 | **已修复**（`cd43` 起） | `cd43`/`cd44` 上验证 |
| P4 | 照片滚动不刷新，切换页面才刷新 | **已上机待手测**（`cd46-oc` 起已加载新插件，`cd48-oc` 保留） | `cd48-oc` 上运行中 |
| P5 | `ReportMemoryException` 占用大量 CPU / 每进程多背 63–81 MB GPU 内存 | **已修复（On hardware）**：客户端 `IOKit` 降至 4.3–6.8 MB，GPU 进程零超限 | `cd46-oc` 上验证 |
| P6 | 进程超内存上限后没有用 swap | **已处理待验（Not run on hardware）**：单进程预算结论不变；已修复 `CONFIG_JETSAM` 阻塞整机压缩池换出路径并收紧在核压缩上限至 2.5 GiB | `cd51-perf-oc`（待上机） |
| P7 | 开机后整体很卡，`WindowServer` 长时间 85–100% | **持续优化待验（`cd54-m2v-oc` On hardware；`cd55` 双镜像 Not run on hardware）**：`cd54-m2v-oc` 实机静止桌面降至 **`11.7%`**、`0` `[adreno recovery]`，`cd54-oc` 暴露 `SecurityAgent` 缺选择器黑屏；`cd55` 已修 `NativeMetal` `591c2b8d`（`cd55-oc` `d8883264`）并合入 Switch `m2v` 优化栈 `aa461d29`（录制 CPU `-43.2%`，`cd55-m2v-oc` `82b2b014`） | `cd54-m2v-oc` 运行中；`cd55-oc` / `cd55-m2v-oc`（待上机） |
| P8 | Music 歌词页绿块、偶发杂音（含锁屏 4K 动态壁纸黑屏） | **已上机待手测**（`VtHost.cpp` 修复已入 `cd46-oc`～`cd48-oc`） | `cd48-oc` 上运行中 |
| P9 | 软件钥匙包 A1+ 的遗留项 | **已修复（On hardware）**：`kern.unixnu_aks_diag` `overflow_calls=0` 正常输出 | `cd46-oc` 上验证 |
| P10 | Music 播放页动态模糊封面背景 1 秒内变纯黑 | **已上机待手测**（实机 A/B 验证 `nan=0`，`cd47-oc`/`cd48-oc` 已加载新插件 `622cae3e`） | `cd48-oc` 上运行中 |
| P11 | 关掉 Music 后桌面残留一个空白 "Music" 窗口 | **部分验证（On hardware）**：边车父进程为 `launchd`（`runs = 1`）；桌面有无残留窗口未查 | `cd48-oc` 上运行中 |
| P12 | 歌曲只响前 30 秒 | **已修复（On hardware）**：`storefront=us`、`preview_only=false`，加密整曲取到 Widevine 许可证并放过 30 秒（最长 48 s） | `cd48-oc` 上验证 |
| P13 | `cd48-oc` 点歌后整首没声音（含 `cd50` 冷启/闪图标/重开幽灵自播、`cd53` 封面误停、`cd55` `64×64` 零视口 `DeferMediaLoad` 死锁） | **已修复并完成进程内 C++17 EME+MSE 重构待上机（`UniXNU` `6346e0a` + `5659aef0`，Not run on hardware）**：`6346e0a` 修复 `64×64` 零视口死锁（已入 `cd56`）；`5659aef0` 进一步彻底移除 Python 边车、回环 HTTP IPC 与 `beta.music.apple.com` SPA/`MusicKit.js`，改为 `libunixnu_music_bridge.dylib` 进程内 C++17 `MusicEmeController` + CDP `Fetch.fulfillRequest` ~165 行原生 EME+MSE 微页面 + 退出 `<0.25s` 同步收割 Chrome（本机 ASan/UBSan + 真 Chrome 158 全过） | `cd55-m2v-oc` 运行中；`cd56` 含 `6346e0a`，重打 payload 即含 `5659aef0` |
| P14 | 歌词滚动上下横跳 / `cd50-oc` 歌词比人声快半拍 | **已处理待验（`cd53` 起待手测确认）**：`cd50-oc` 消除横跳但 `1.0 s` 阈值遗漏约 `0.85 s` 起播滞后；`8e43501` 增加起播后单次 `0.18 s` 对齐 + 稳态 `0.45 s`/`6 s` 冷却 | `cd54-m2v-oc` 运行中（`cd55` 保留） |
| P15 | `cd52-oc` 进桌面后约 9 秒硬复位退回 fastboot | **已修复（On hardware）**：`cd53-*` 与 `cd54-m2v-oc`（`16m+`）均稳定运行无硬复位；`cd55` 内核（`d267fca5`）5 个目标文件含 `AppleARMBacklight.o` 继续全 0 `___chkstk_darwin` | `cd53-oc` / `cd54-m2v-oc` 上验证（`cd55` 保留） |

---

## P1 Apple Music 一直切歌、没声音

- **现象**：能加载歌词、封面，点歌后几秒就跳下一首，没声音。偶尔有歌能完整放（`cd38` 上的《Redo》），之后没再复现。
- **证据**：每首歌的钥匙请求都失败。`FigPKDCPECryptorCreateKeyRequest` 报 `-42966`，也就是 `ICError -7101 "Failed to generate server playback context data"`：本机生成 SPC（发给苹果钥匙服务器的请求）就失败了。之后播放器报 `MPCEnginePlayerError 16`，静默跳过这首。
- **已排除**：
  - Music 看到虚拟机标志（`cd38` 加 `vmm-hide=…,Music` 后照旧）；
  - 加密驱动拒绝请求（`cd39` 的计数：`isKeySupported` 没被问过，也没有畸形请求）；
  - 系统代理（`cd38` 起没有连接被拒）。
- **已做**：
  1. `SoftwareAES` 开放 FairPlay Streaming 钥匙 `0x89c`（`cd37`）。
  2. 定位内核 `-42651`：在 `FairPlayIOKit` 的 `_getDeviceProperty` 里，表示"设备树节点在，属性不在"（`FairPlayUtilities.cpp:44`）。属性名是加密的，静态看不出来。
  3. 加内核诊断 `kern.unixnu_dt_miss`，记下设备树里"查了但不存在"的属性（`cd42`）。查出 FairPlay 要的是三个：`/product` 的 `product-id`、根节点的 `serial-number`、`/chosen` 的 `unique-device-id`。
  4. 用户选"只给 FairPlay"：这三个属性只在 FairPlayIOKit 来查时才回答，序列号和设备编号按芯片号派生，不进仓库；用户态看不到（`system_profiler` 显示 `Unavailable`），设备树里也没有（`cd43`、`cd44`）。
  5. **`cd44` 上内核 `-42651` 降到 0 次，但 SPC 仍报 `-42966`。** 时序：Music 进程里的 FairPlay 先用应用证书建会话，430 ms 后成功；接着生成 SPC 的调用 16 ms 就失败了。这段时间内核和各 FairPlay 守护进程都没有日志。
  6. **`cd45-music` 实机定性（2026-11-27 13:10–13:23，On hardware）**：
     - 登录桌面、打开 Music、完成订阅钥匙同步（`FairPlayImportSubscriptionResponse() - Success`、`hasOnlinePlaybackKeys: YES, leaseState: active`）并点播曲目触发切歌的全过程里，`kern.unixnu_fp_calls` 共记录到 **14 次内核调用**（`adid` `sel=26`×4、`fairplayd` `sel=22,23,21`、`pid=1217` `sel=1,6,18,18`、`fairplaydeviceidentityd` `sel=26`×3），**14 次返回值全部为 `rc=0x0`（零失败）**；内核 `-42651` 仍为 `0`、`SoftwareAES` 被拒为 `0`。
     - 在播放加密曲目（如 `Rice Field`）报 `ICError -7101`（`-42966`）→ `MPCEnginePlayerError 16` 静默切歌的窗口内，`kern.unixnu_fp_calls` 的 `seq` 保持 `14` 不变——`Music` 进程一次内核接口都未调用，就在用户态内部直接拒绝生成 SPC；而少数无加密/含明文前导段的曲目可播到 `28.07 s`。
- **根因（已确认结论：无 Apple SEP 硬件下的 FairPlay Streaming DRM 边界）**：内核 `FairPlayIOKit` 与本地包裹键链路已全部跑通（14/14 成功），但 Apple Music 原生客户端在为受保护流媒体请求内容密钥（SPC）时，在用户态校验硬件安全隔区（SEP）签发的设备身份凭据（BAA / UCRT，本机高通 SM8550 无 SEP，`SecKeyCreateRandomKey -26275`、`BAA failed`），不满足硬件 DRM 要求故直接本地返回 `-42966`。
- **收口与落地方案（已编入 `cd46-oc`，Not run on hardware）**：
  - 原生 FairPlay Streaming 属客观硬件 DRM 物理边界，不再向闭源 FairPlay 内核/证书伪造投入。
  - **主用（方案 2，原生 `Music.app` + Chrome Widevine L3 边车）**：不重签 `/System/Applications/Music.app`（保留全部 50+ 项苹果私有 Entitlement、iCloud 曲库与 `ImmersiveLyricsViewController` 逐字滚动歌词），经内核 `macos-music-bridge-inject.patch` 仅对 `Music.app` 放行并注入 `arm64e` `libunixnu_music_bridge.dylib`（`UniXNU` `11bc021` + `7179e43`），拦截加密 HLS / `.movpkg` / `.m4p` 曲目，将本地播放器替换为静音时钟 `WAV` 驱动原生进度条与歌词滚动，同时通过本机令牌认证 IPC 驱动隐藏运行的官方 Google Chrome（Widevine L3 + MusicKit JS）边车 `unixnu-music-sidecar` 播放真实音频。可通过启动参数 `music-bridge=0` 或用户目录 `~/.config/unixnu-music-sidecar/disabled` 一键回退。设计见 [`docs/superpowers/specs/2026-11-27-music-app-chrome-sidecar-design.md`](../superpowers/specs/2026-11-27-music-app-chrome-sidecar-design.md)，审查报告见 [`docs/reviews/2026-11-27-cd46-full-review.md`](../reviews/2026-11-27-cd46-full-review.md)。
  - **`cd46-oc` 点播跟进与 `cd47-oc` 无声根治（2026-11-27 晚）**：
    - `cd46-oc` 实机点播《半壶纱》证实原生 `Music.app` 不再秒切、双语同步歌词滚动正常，但扬声器无声（边车 `/v1/state` 报 `"chrome_ready": false, "error": "[Errno 9] Bad file descriptor"`）。
    - **无声根因（已确认）**：macOS 27 `arm64e` `libsystem_kernel.dylib` 的 `__pipe2` 桩在 `svc #0x80`（`SYS_pipe2 = 148`）成功返回后执行 `stp w0, w1, [x9]`，用内核返回寄存器 `retval[0..1]` 覆盖用户态 `int fildes[2]`；而 `UniXNU/patches/xnu-12377/darwin26-syscalls.patch` 的 `pipe2` 只调了 `copyout` 未写 `retval[0..1]`，导致全系统 `os.pipe()` 返回 `(0, 0)`，`subprocess.Popen` 误关 `fd 0` 并报 `EBADF`，无头 Chrome 无法拉起。
    - **修复（已编入 `cd47-oc`，Not run on hardware）**：`UniXNU` `c45e878` + `a9452a9` 修复内核 `pipe2` 写回 `retval[0..1]`（编译产物反汇编已确认 `ldr d0, [sp]; str d0, [x19]`），并由 `UniXNU` `e71a879` 将 `unixnu_music_sidecar.py` 改为零管道 `os.posix_spawn` + `sysctl(KERN_PROCARGS2)` + CDP 异常自动拆毁重连。
  - **备选（方案 1，独立 Chrome PWA）**：[`scripts/tablet-setup-apple-music-pwa.sh`](../../scripts/tablet-setup-apple-music-pwa.sh)（根仓 `ee6b557` + `e9dcb8a`）开启 Chrome Metal 硬件加速并指向 `https://beta.music.apple.com/`，保留 `~/Applications/Apple Music.app` 独立备选（恢复原生 Dock 图标用 [`scripts/tablet-restore-stock-music-dock.sh`](../../scripts/tablet-restore-stock-music-dock.sh)）。

## P2 iCloud / 隐私与安全性密码框不认正确密码 —— 已修复

- **现象**：Resume Data Sync、隐私与安全性的密码框输入正确的登录密码也被拒绝；`sudo` 和 `dscl . -authonly` 都正常。
- **根因（已确认）**：软件钥匙包对"用户钥匙包状态"的查询（句柄 `-501`）回答"无密码"，LocalAuthentication 于是判定"空密码"直接拒绝。
- **处理**：A1+（`AppleKeyStoreState` `31fd30e`、`UniXNU-sheng` `b203323`）：macOS 上对用户句柄回 `kIOReturnNotFound`，LocalAuthentication 改走 PAM 的 `authorization` 链校验密码。代码审查见 [`docs/superpowers/specs/2026-11-27-keybag-a1plus-code-review.md`](../superpowers/specs/2026-11-27-keybag-a1plus-code-review.md)。
- **验证（`cd42-music`，On hardware）**：日志 `using PAM service: authorization`。空密码：`OpenDirectory - The authtok is incorrect`，被拒；正确密码：通过。"密码" App 正常。
- **遗留**：见 P9。

## P3 照片一打开就闪退 —— 已修复

- **现象**：`cd42` 上打开照片就崩，09:37–09:40（平板时钟）3 分钟内 6 份崩溃报告。
- **证据**：`-[CAMetalLayer setPixelFormat:]` 抛 `CAMetalLayerInvalid: unsupported extended range format`，崩溃前照片记了 `IPXDefaultViewFullHDR` 为 1。
- **根因（已确认）**：`cd41` 起往设备树补了 `/product` `product-id`，系统因此认出这是带 XDR 屏的 MacBook Pro，照片打开了 HDR 全屏，申请了扩展范围的像素格式，而我们的 Metal 不支持。去掉后照片不再闪退（`cd43`）。
- **处理**：`product-id` 不放进设备树（`UniXNU` `e963000`），只给 FairPlay（`UniXNU-sheng` `33b0924`）。

## P4 照片滚动不刷新，切换页面才刷新

- **现象**：照片网格上下滚动，画面不动；切换到别的页面再回来，照片才更新。`cd38` 上是"滚动延迟、部分照片没渲染完"，现在更严重。
- **已知**：照片网格是 `PXGView`（`Tungsten.framework`），用 MetalKit 的 `MTKView` 画。`cd43` 上滚动没反应时，系统负载很高（`WindowServer` 100%、iCloud 同步相关进程合计占用大量 CPU），照片 32 次在主线程现取数据。
- **根因（已确认，两层叠加）**：
  1. **`presentsWithTransaction = YES` 缺少 GPU 完成同步（核心图形缺陷）**：反汇编宿主 `Tungsten.framework` 证实，`-[PXGMetalViewRenderDestination initWithDisplayConfiguration:]` 将 `MTKView` 设为 `setPresentsWithTransaction:YES` 且 `setPaused:YES`；`-[PXGMetalRenderer _renderToMainDestination:withCompletionCompletion:]` **不调用 `-[MTLCommandBuffer presentDrawable:]`**，而是执行 `[commandBuffer commit]` → `[commandBuffer waitUntilScheduled]` → `[[renderDestination metalView].currentDrawable present]`。真机 Apple GPU 靠内核 `IOGPU` / `IOSurface` 硬件栅栏保证 `WindowServer` 等客户端画完再读；本机无内核 `IOSurface` 栅栏，`AdrenoMetal` 此前仅把 `presentDrawable:` 挂到 `addCompletedHandler:`（`NativeBridgeMetalFrontend.mm:3718`），而 `presentsWithTransaction` 路径绕过了 `presentDrawable:`。在 `metal2vulkan-runtime`（`command.rs:319`、`submit.rs:2755`）中，`waitUntilScheduled` 仅等到 CPU 侧 `vkQueueSubmit2` 返回即放行，此时 Adreno GPU 尚未把新帧写入 `IOSurface`，主线程已提前在当前 `CATransaction` 调用 `[drawable present]`，等 GPU 真正画完后已无新事务通知 `WindowServer`；切换页面触发视图层级重排并提交新事务，才把之前写完的内容显示出来。
  2. **高负载下主线程与滚动回调饥饿（次要叠加）**：`-[PXGEngine px_scrollControllerDidScroll:]` 在滚动期间只标脏并依赖 `PXDisplayLink` 回调重绘，而 `photolibraryd` 主线程同步取数与后台满载拖慢了回调频率。
- **处理与验证状态（已处理待验，编入 `cd46-oc`，Not run on hardware）**：`AdrenoMetal` `37b78df` + 审查修复 `7e1f266`（`UniXNU` `7179e43`）在 `metal2vulkan-runtime` 新增 `nmb_command_buffer_wait_gpu`（含 0 GPU 命令的空事务命令缓冲立即返回、防 `m2v-complete` 回调自锁），并在 `NativeBridgeMetalFrontend.mm` 的 `-[NBCommandBuffer waitUntilScheduled]` 中对 `self.nativePresentation == YES && !_presentedDrawable` 等待 GPU 完成，使 `[drawable present]` 交给 `WindowServer` 的像素必定已落盘。主机 `scheduled_host.mm` 5 个变体及 `metal2vulkan-runtime` 194 项单测全部通过。

## P5 `ReportMemoryException` 占用大量 CPU / 每图形进程多背 63–81 MB GPU 内存

- **现象**：活动监视器里 `ReportMemoryException` 占用很高（`cd43` 上 62%），像是内存泄漏。
- **根因（已确认，逐字节对账）**：
  1. **每个打开 `MTLDevice` 的图形进程都常驻分配 63–81.5 MB `IOKit` 共享内存（及 16–32 MB 隐藏内核 `Private` 内存）**：对照 `cd44` 的 `vmmap`（`UserNotificationCenter` `IOKit` 63.0 MB、`DockHelper` `IOKit` 81.5 MB）与 `metal2vulkan-runtime` + `Turnip` + `Adreno740` 源码逐块完全闭合：
     - **`28.0 MB` 块（100% Dirty）**：`metal2vulkan-runtime/src/arrays.rs:1000-1058` 在创建 `MTLDevice` 时无条件建立全局 bindless `VkDescriptorPool`（`131,072×2` images + `24,000` samplers + `65,536×2` texel buffers），`tu_descriptor_set.cc:812` 分配单块约 28 MiB BO，`arrays.rs:1058` `fill()` 写满约 41.7 万个空描述符直接将整块写脏。
     - **`16.0 MB` 块 #1（Staging 环）**：`staging.rs:32` `REGION_LEN = 16 << 20`（`Internal::StagingRegion`），设备初始化即预分配并常驻进程全生命周期。
     - **`16.0 MB` 块 #2 与 #3（Shared 池首块 + 永不释放的备用整块）**：`memory.rs:41-60` `ALLOCATION_LEN = 16 << 20`。初始化先建第 1 个 16 MiB `Shared` 块（`UserNotificationCenter` 停在此处：`28 + 16 + 16 + 2 + 零头 ≈ 63 MB`）；一旦进程从第 1 块切出哪怕 64 KiB 使 `State::whole` 为假，后台 block-maker 线程立刻再预分配第 2 个 16 MiB 备用整块且永不因空闲释放（`DockHelper` 因此变成 `63 + 16 + 2 = 81 MB`）。
     - **`2 MB × 2` 块（参数环）**：`ring.rs:10-55` 每块 `32 × 64 KiB = 2 MiB`，初始化切出 `nil`/`zero`/`whole` 3 槽后空闲槽 `29 < SPARE(32)`，立即触发预分配第 2 个 2 MB 块。
     - **全量 wire 与隐藏开销**：`Adreno740` `NativeAdrenoMemory.cpp:247-284` 创建 BO 即调 `descriptor->prepare()` 全量清零并 wire 锁定物理页，经 `SM=SHM` 映射后全额计入进程 `phys_footprint`。另有不映射进用户态的 `MemoryClass::Private` 同样按 `16 MiB` 单元（16–32 MiB/进程）在内核 wire 物理页，不显示在进程 `footprint` 中但实打实占用整机内存。全系统 25+ 个加载了 Metal 的小守护进程/辅助进程合计白锁死约 **1.8–3.0 GiB** 物理页。（注：`linkd`、`BiomeAgent`、`amsengagementd` 无 GPU 映射，属常规峰值略超 15/20 MB 软水线）。
  2. **苹果给小进程定的内存软上限按真 Mac 用量设定**（`DockHelper`/`com.apple.dock.extra`/`LocalAuthenticationRemoteService` 15 MB，`UserNotificationCenter` 50 MB，`iconservicesagent` 150 MB），背上 63–81.5 MB GPU 固定税即超限；内核发非致命 `EXC_RESOURCE` 通知。
  3. **每超一次，`ReportCrashService` 拉起 `ReportMemoryException` 扫描数千个 VM 区域写完整报告**，每次满负荷 30–64 秒。
- **实机验证（`cd46-oc`，2026-11-27 17:33 启动，On hardware）**：
  - **治本完全生效**：`vmmap -summary` 实测普通桌面图形客户端 `IOKit` 显存从 `cd44` 的 **63.0–81.5 MB（100% Dirty）** 大幅降至 **`4.3–6.8 MB`（`dirty=0K`）**——`UserNotificationCenter` `IOKit=5084K`（总 `footprint` 84 MB → **23.1 MB**）、`Finder` `IOKit=4444K`、`ControlCenter` `IOKit=6988K`、`iconservicesagent` `IOKit=18.5M`（总 `footprint` **84.7 MB**，远低于 150 MB 上限）。
  - **GPU 引发的 `ReportMemoryException` 风暴彻底消失**：开机 8 分钟内**没有任何一个 Metal 客户端触发内存上限告警**（仅非图形守护进程 `linkd` 触发一次 0.46s 的 `lite_diag` 跳过，无 30–64s 重度扫描）。整机 `kern.memorystatus_level` 可用余量从 `17%` 升至 **`27%`**，开机 8 分钟系统平均负载降至 **`4.11`**、CPU 空闲达 **`66.15%`**。（附注：macOS `apfs-boot-shim=1` 启动路径不调 iPadOS 的 `sheng_boot_watchdog_policy` 重写持久化 Data 上的 `disabled.plist`，但 `PE_builtin_boot_args` 照常生效，且紧凑池治本已直接消除了 GPU 越界源头）。

## P6 进程超内存上限后没有用 swap —— 结论

- **问题**：为什么超了内存上限，系统没有把内存换出到 swap？
- **结论**：
  1. **超的是"每个进程的内存预算"，不是整机内存不够。** 这个预算按进程的内存占用（phys_footprint）计算，压缩或换出到 swap 的页仍然算在里面，所以 swap 本来就解决不了单个进程超预算。
  2. **超出的那部分是 GPU 驱动映射、驻留着的内存（IOKit 共享映射）**，不能被压缩，也不能换出。
  3. **整机层面还没到需要 swap 的程度。**
     - 压缩器模式是 4（压缩加 swap，开着），最多 5 个 swap 文件，开机时 swap 文件创建线程也启动了。
     - `cd44` 上：压缩器用了 13,633 段（上限 169,622），可用页约 1.7 GB（`memorystatus_level` 17%），`swapouts=0`，`vm.swapusage` 为 0。
     - 7 天日志里一次都没有创建过 swap 文件。
  4. **真需要时 swap 文件能不能建出来**：路径 `/System/Volumes/VM/swapfile*` 落在 Data 卷上（与 `/System/Volumes/Data` 同一设备，可写，剩 192 GiB），`dynamic_pager` 开机跑过一次、正常退出。**理论上可以，但从没真正触发过，未验证。**
- **附带事实**：内核看到的内存 `hw.memsize` 是 9.44 GiB（12 GiB 机器里内核管理的窗口），页大小 4 KiB。
- **整机 Swap 路径阻塞修复（已编入 `cd51-perf-oc`，Not run on hardware）**：
  - 进一步查实 XNU `vm_compressor.c` 在本机 `CONFIG_JETSAM` 构建配置下会在压缩器压力达到阈值时优先走 jetsam 杀进程而非触发 `c_seg_swapout_enqueue()`，且 `vm_compression_limit=1572864`（6 GiB）高于 9.44 GiB 窗口下的合理在核水线。
  - **处理**：`UniXNU` `495da76f` 新增 `macos-jetsam-swap-policy.patch`，在 `CONFIG_JETSAM && XNU_TARGET_OS_OSX` 下按在核压缩池水线（`vm_compressor_incore_pool_high()`）允许入队换出，同时保留 swap 耗尽时的 OOM jetsam 保护；`UniXNU-sheng` `17d5af2f` 将 macOS `vm_compression_limit` 收紧至 `655360`（2.5 GiB）。已在 `cd51-perf-oc`（`07a68510`）完成内核编译、预链接与 `local-tools/tests` 110/110 回归，待上机验证高内存压力下的 `vm.swapusage`。

## P7 开机后整体很卡

- **现象**：开机、登录后一段时间界面迟钝。
- **证据（`cd43`/`cd44`）**：`WindowServer` 85–100%；开机后的 iCloud 同步（`cloudd` 78%、`nsurlsessiond` 74%）；`PasswordBreachAgent` 54%；`photolibraryd` 一度卡住；还有 P5 的 `ReportMemoryException`。
- **根因（已确认，三层叠加）**：
  1. **开机后台风暴（阶段性）**：`ReportMemoryException`（62% CPU，`cd45` 已禁）及钥匙包恢复后 `cloudd`/`nsurlsessiond`/`mds_stores` 同步。
  2. **120 Hz 固定节拍合成 + `fb-gpu=1` 同步等待搬运（持续性）**：`UniXNU-sheng/board.toml:267` 设 `vsync=120 vsync-fixed=1`（8.33 ms 周期唤醒合成器），在多层图形翻译栈下单帧 CPU 编码耗时使 120 Hz 常驻吃掉近一个大核；当帧未走 DPU 直扫而退回 `NativeMetalBridgePhase.h:94-140` 的 `fb-gpu=1` 线程时，每帧同步调用 `NBWaitInFlight` 等待全部在途命令缓冲完成再做一次全屏拷贝。
  3. **物理内存吃紧与旧版运行时唤醒**：P5 锁死大量物理页加剧内核压缩器负担；当前 `metal2vulkan` pin（`87a869f`）尚未包含上游 `e42fc0cc`/`3668435c` 的提交/等待线程按需唤醒优化。
- **处理与验证状态**：
  - `cd46-oc`（On hardware）：合入 P5 客户端紧凑池释放物理页并彻底消除 GPU 引发的 `ReportMemoryException` 风暴，8 分钟平均负载降至 `4.11`、CPU 空闲 `66.15%`。
  - **`cd51-perf-oc` 全栈降载优化（已编入 `boot-v4-payload.bigwin-cd51-perf-oc.img` `07a68510`，Not run on hardware）**：
    - GPU 缓存维护与合成链路：`Adreno740` `3f3a1a4e`/`b31df529`/`09eaa877` + `GopFramebuffer` `34c7f030`/`2424a169` + `AdrenoMetal` `34eab554` + `UniXNU` `82b0a806`/`018058bb` 实现按需 `IOSurface` 导入模式（`1` 只读、`2` DPU 扫出写免 CPU 缓存维护、`3` 读写，保留 `gpu-maint-all=1` / `NATIVE_METAL_RW_IMPORTS=1` 回退）、无锁 fence 驱动直扫翻转、Turnip 图块/剪裁优化与时间线缓存、事件驱动管线缓存发布，以及回移 `steelbrain/metal2vulkan`（`e42fc0cc53`、`3668435cfb`、`a473ab8c92`）线程唤醒优化（参考 `UniXNU/Adreno740#31`、`UniXNU/UniXNU#306`、`UniXNU/AdrenoMetal#66` 及 `brunostjohn/ios-on-switch-lmao` 架构思路）。
    - 触控与板级轮询节流：`ShengHidInput` `45423f49` + `UniXNU-sheng` `52401e9c`/`17d5af2f`/`b7b7090a` 抑制 120 Hz 空闲零触点发包并息屏停 SPI 读帧（`_native_legacy_panel_off`）、空闲 GPU DCVS 降至 100 ms、稳态 BootLog 降至 30 s、`board.toml` 去 `vsync-fixed=1`/`log-gpu=1`，并将 `GpuPowerProbe` `gSubmit`/`gClient` 改为堆分配守住预链接 `__DATA` `0x284000` 上限。
    - 全量主机单测、hostsim、预链接与镜像校验均通过（详见 `HANDOFF.md` `cd51-perf-oc` 条目），待用户当次同意后 `fastboot boot` 上机实测。
  - **`cd53-oc` vs `cd53-nofw` vs `cd53-nofw-60hz` 3 路硬件 A/B 实测与热点采样（2026-11-28 11:42–12:35，On hardware）**：
    - 相同桌面 + Music 播放负载下实测：

    | 指标 | `cd53-oc`（`120 Hz` + `free-wakeup`） | `cd53-nofw`（`120 Hz` 无 `free-wakeup`） | `cd53-nofw-60hz`（`60 Hz` 无 `free-wakeup`） |
    |---|---:|---:|---:|
    | 开机均耗 `WindowServer` CPU | `121%`（12.5 m） | **`87%`**（10.0 m） | **`85%`**（10.5 m） |
    | 主线程 `thr[0]` / `native-metal-encode` | `89–100%` / `21–25%` | **`65.0%`** / **`11.6%`** | `67.5%` / `12.5%` |
    | 系统空闲 / 1m 负载 | `65–71%` / `3.9–4.3` | `70–78%` / `3.04` | `73.8–75.4%` / `2.99–3.44` |
    | `IOMFBDisplayRefresh` / 换帧 | VRR `24–120 Hz` | VRR `24–120 Hz` | 固定 `60 Hz` / `57.0–57.5 swaps/s` |
    | 稳态 fence/sync 超时 / `[adreno recovery]` | 持续 / `2` 次 | **`0`** / `1` 次 | **`0`** / **`0`** 次 |

    - 符号化 `/tmp/ws.sample.txt` 定位 `m2v` 前端 3 处热点：`familyForCaller` `31/148`（`20.9%`，`dladdr` 线性扫描）、`surfaceBuffer` `13+`（`~9%`，`CFGetRetainCount<=1` 反复重导入 SMMU）、`-[NBCommandBuffer own:]` `5+` + 无条件 Mach 陷入。上游查重（`AdrenoMetal` 全分支及 `UniXNU/*`/`CrossDarwin/*`/`steelbrain/metal2vulkan`）查 `familyForCaller`/`pruneHeldImports`/`surfaceBuffer`/`_recentOwned`/`diagOn()` 均为 0 条（查过，没有）。
    - `UniXNU-sheng` `c51842b7` 移除 `ca-free-wakeup=1` 保留 `vsync=120`；`AdrenoMetal` `5b715628` 完成上述 3 处前端热点优化（256 槽无锁 PAC PC 缓存、渲染服务 2 s / 64 MiB 导入宽限期、`NBCommandBuffer` 4 槽 MRU + `diagOn()` 门控）。
  - **上游原生 `UniXNU/NativeMetal` 默认后端 + `m2v` 热点优化回退双镜像已构建完成（2026-11-28 18:09–18:19，Not run on hardware）**：
    - 克隆 `UniXNU/NativeMetal`（分支 `feat/a740-bringup` `ed1ac63e`，零 `metal2vulkan`、零 `Turnip`，AIR→NIR→ir3 直编 + 原生 A740 PM4）至工作区第 5 仓 `NativeMetal/`，彻底绕开 `WindowServer` 内的 `metal2vulkan → Vulkan(Turnip)` 双层翻译开销。
    - `Adreno740` `5b96edd3` 实现 `NativeAdrenoMethodSubmit` `3104` B（128 缓冲，`NativeMetal`）与 `3872` B（160 缓冲，`m2v`）双尺寸兼容（`cd54` 实编 `NativeAdrenoSubmit.o`/`NativeAdrenoUserClient.o`/`GpuPowerProbe.o`/`BootLog.o` 均 0 `___chkstk_darwin`）；`UniXNU` `5385306f`、`9d2934ee`、`a8e56708` 与 `UniXNU-sheng` `6a02696f` 补齐持久 Data 卷 `m2v <-> NativeMetal` 切换清理并接入 `--gpu-backend {native,m2v}` 开关。
    - **`cd54-oc` / `cd54-m2v-oc` 实机结果（2026-11-28 18:30–18:59，On hardware）**：
      1. **`cd54-oc`（`NativeMetal` `ed1ac63e`，`a518f5b9…`）**：插件与合成器正常激活（`sdr: 131.36` nits），但登录界面 `SecurityAgent` 因 `NMV2MetalDevice` 缺 `isDepth24Stencil8PixelFormatSupported` 连续 `SIGABRT`（16+ `.ips`）触发 `loginwindow` 关闭 `WindowServer` 的黑屏重启循环，并报 4 次 `nil client storage texture from buffer:`（`_MTLDeviceFeatureQueries` 误报 `supportsBufferlessClientStorageTexture=YES` + `bpi < h*bpr` 末行无填充线性纹理被拒）。
      2. **`cd54-m2v-oc`（`m2v` `5b715628`，`ddb52e88…`，当前运行中）**：正常进桌面稳定运行 **`16 min+`**，**`0` `[adreno recovery]`**（稳态 14 m 零超时），`120 Hz` VRR 下**静止桌面 `WindowServer` 降至 `11.7%`**（`thr[0]` `8.0%`、`thr[14]` encode `0.6%`；16 m 累计 encode 占比由 `13.2%` 降至 `8.6%`），但交互活跃期主线程仍占 `70.1%`（总 `90–100%`）。
  - **`cd55-oc`（`NativeMetal` 修复版）与 `cd55-m2v-oc`（Switch 优化版 `m2v`）双镜像已构建完成（2026-11-28 20:33–20:45，共享内核 `d267fca5…` 5 文件 0 `chkstk`，均 Not run on hardware）**：
    - **`NativeMetal` `591c2b8d`（编入 `cd55-oc` `boot-v4-payload.bigwin-cd55-oc.img` SHA-256 `d8883264ab33f77fafb9602700f42fdc47080ba2a5fec92dd0075969bd826c16`，CDHash `97017afea45b84305253266bac5fd9ca506c4837`）**：补齐 `isDepth24Stencil8PixelFormatSupported -> NO`、100% `@protocol(MTLDevice)`/SPI 必选选择器与 21 个 `NMV2*` 类协议选择器，覆写 `supportsBufferlessClientStorageTexture -> NO` 并支持 `newTiledTextureWithBytesNoCopy:` 与紧致末行线性纹理（上游查过 0 条已有修复；Rust 59/59 + `nmv2_objc_runtime_test` 全过）。
    - **Switch `m2v` 优化栈（`AdrenoMetal` `aa461d29` + `UniXNU` `837be218`，编入 `cd55-m2v-oc` `boot-v4-payload.bigwin-cd55-m2v-oc.img` SHA-256 `82b2b014d08313f2e2f444a444e89482391a5b32e0c780423b5efb13b071c73d`，CDHash `117ed81db0aeb9726efecf38e7367f2d56ee018a`）**：移植自 `brunostjohn/ios-on-switch-lmao`（`4b209041`/`52860597`/`33168dc2`/`2f29f78f`/`59017bfa`/`c0033245`/`fcf8fb9f`/`0ec74620`/`b95bd0c1`；`6047a2d8` 已在 `PIN 87a869f7`）——3 个编译器去重/MPS phi 补丁、非 Dekker 原子序放松、零 ARC `ENCODE_POD`、全量 `os_unfair_lock`（`0` `_objc_sync_*`）、内联无堆提交与 `-O3 -fno-exceptions -fno-rtti -fno-stack-protector -fno-objc-msgsend-selector-stubs`（`0` `personality`/`___stack_chk_fail`），10,000 轮 `record_cost_host` 实测 **`ws_main_thread` 录制 CPU `-43.2%`**（`objc_retain/release` `-62.3%`、`objc_msgSend` `-52.0%`、堆分配 `-55.3%`）。

## P8 Music 歌词页绿块、偶发杂音（旧问题）

- **绿块根因（已确认算术与两条同源链路）**：`NativeMetalYCbCr.rs:529-538` 将双平面 NV12 转为 RGB 时，全零输入 `(Y=0, Cb=0, Cr=0)` 减偏置 `(0, -0.5, -0.5)` 后乘 BT.601/709 矩阵恒得纯绿 `RGB(0, 0.58~0.75, 0)`。两条触发源：① 动态歌词背景是 HLS 视频流（`mvod.itunes.apple.com`），经 `QcomIris` 硬解（`VtHost.cpp`）输出 NV12 `IOSurface`——当发生已知的 `s->known[48]` 槽位耗尽泄漏或首帧未就绪返回全零 `IOSurface`（且前端按 `IOSurfaceGetSeed` 缓存转换结果）时，全零缓冲被模糊成整块纯绿（与 `HANDOFF.md` 第 4 条锁屏 4K 动态壁纸黑屏同源）；② 静态缩略图路径因 `AdrenoMetal` 对非 `RenderBox` 进程暴露 `MTLGPUFamilyApple3` 引发 `CMPhoto` 请求私有压缩格式 `'&8f0'`（`CVPixelBufferCreate -6680`）。
- **杂音根因（推断，日志吻合）**：CPU 被 `ReportMemoryException`、`Music` 钥匙重试（87%）与 `WindowServer` 满载抢占，导致 `coreaudiod` 出现约 56 ms 调度延迟（`Audio IO Overload`）。
- **处理与验证状态（已编入 `cd46-oc`，Not run on hardware）**：`UniXNU-sheng` `c59cf1e` + 审查修复 `6b0d949` 修复了 `drivers/QcomIris/kernel/VtHost.cpp` 的 48 槽非在途淘汰、空闲 `closeDevice` 时关闭 `s->surfaces` 客户端释放全部遗留表面、`s->holder` 隔离及失败/迟到 `Dbuf` 补发 `Dfub`（`check-vt-surface-cache-host.py` 与 `QcomIris/tools/check.sh` 全过），同时覆盖锁屏 4K 动态壁纸黑屏与歌词视频解码表面泄漏；此外方案 2 接管加密曲目后不再触发 87% CPU 的 FairPlay 钥匙重试风暴，杂音同步待实机复核。

## P9 软件钥匙包 A1+ 的遗留项

- **处理与验证状态（代码项已修并编入 `cd46-oc`，Not run on hardware）**：`UniXNU-sheng` `59f4002` + `6b0d949` 已修复 `AksDiagExport.h` 按 `span` 条数循环防 `UINT32_MAX` 回绕、`KeyStoreProbe.cpp` 跳过 selector `10/11` 上的 256 项 `aks_publish()` 重排、以及环形槽 `__atomic_thread_fence(__ATOMIC_ACQ_REL)` + 字段级原子读写（`check-aks-diag-export-host.py` ASan+UBSan 通过）。
- 还没上机测过：非空的错误密码（空密码已确认会被真正校验后拒绝）、锁屏解锁、改密码后新旧密码的正反测试。
- 各进程按用户句柄查询钥匙包状态都拿到 `NotFound`（主要是 `coreauthd`，另有 `ctkd`、`duetexpertd`、`assistantd`、`corespotlightd`），目前没看到副作用。

## P10 Music 播放页动态模糊封面背景 1 秒内变纯黑

- **现象**：`cd46-oc` 上打开 `Music.app` 的 `MediaCoreUI.NowPlayingViewController`（`980×600`）播放歌曲时，`MediaCoreUI.BackdropHostView` 动态封面背景在不到 1 秒内褪成纯黑/深炭灰（`RGB ≈ (35, 34, 38)`），而前景白色双语歌词和控件渲染正常。
- **证据（`cd46-oc` 实机 GPU 逐阶段读回，On hardware）**：
  - `BackdropHostView` 内部 `CompositeRenderer` 分三步：`TextureBlender`（`128×128 RGBA16Float`）→ `RotatingArtworkRenderer`（先画旋转封面到 `120×75 RGBA16Float`，再执行 `MPSImageGaussianBlur(sigma=20.0)`）→ `PinchRenderer`（上屏 `BGRA8Unorm`）。
  - 模糊前两张 `RGBA16Float` 源纹理均为 `nan=0`；经过 `MPSImageGaussianBlur(sigma=20.0)` 后，第 0 帧即产生 `152` 个 `NaN` 像素，第 39 帧起 `570/570` 采样点全部变成 `NaN`，被 `PinchRenderer` 钳位成 `(0, 0, 0, 1)` 黑底。
- **根因（已确认）**：`MPSImageGaussianBlur(sigma=20.0)` 在同一 `MTLCommandBuffer` 编码期内用自动 `MTLHeap` 分配 8 遍 `MPSTemporaryImage` 金字塔，pass 0 写 `temp0`（`offset=0`）、pass 1 读 `temp0` 写 `temp1`（`offset=65536`）时尚无重叠纹理（`!temp0.linked()`），随后 `[temp0 makeAliasable]` 释放 `[0, 65536)` 供 pass 2/4/6 新建重叠纹理复用 `offset=0`。`metal2vulkan-runtime`（`alias.rs`）此前只在 `place.linked()` 为真时才向 `Marks` 记录命令缓冲内的读写，导致 pass 2/4/6 误判新纹理为 `State::Untouched`、把 `VK_IMAGE_LAYOUT_UNDEFINED -> GENERAL` 屏障插到了 pass 0 之前而非 pass 2/4/6 之前；Adreno 740 / Turnip（`tu_cmd_buffer.cc:10207`）缺少原地 `UNDEFINED` 触发的 `TU_ACCESS_CCU_COLOR_INCOHERENT_WRITE` 缓存冲刷后，旧纹理延迟逐出的 CCU 颜色缓存行破坏了新 `RGBA16Float` 半精度浮点位，产生大量 `NaN`。
- **处理与验证状态（实机单测 A/B 已验证，整包已编入 `cd47-oc`，Not run on hardware）**：`AdrenoMetal` `622cae3` + `UniXNU` `828c784` 新增 `runtime-lazy-heap-alias-marks.patch`（`metal2vulkan-runtime` 196 项单测通过）。在 `cd46-oc` 实机上用 `/tmp/test_alias_ab` 对比验证：打补丁后 `MPSImageGaussianBlur` `sigma=20..80` 全部恢复 `nan=0`，真实 `BackdropHostView` 连续渲染 60 帧稳定输出明亮模糊封面 `avgRGB=(105.6, 145.7, 112.7)`。

## P11 关掉 Music 后桌面残留一个空白 "Music" 窗口

- **现象**（`cd47-oc`，用户截图）：桌面上一个 `980×600` 的白色窗口，Music 已退出仍在。
- **证据**：`CGWindowList` 里它是 `wid=22`，所有者 `talagentd`（`pid=808`），标题 "Music"。`talagentd` 日志：`Launching com.apple.Music` → `com.apple.Music: Died before registering as ready` → `Refusing connection from pid 806 (app was (null))`。`loginwindow` 记录 `0x0-0xf00f "Google Chrome" pid=942`，`launchservicesd` 记录 `QUITTING: pid=942 asn=0x-0xf00f`。
- **根因（已确认）**：登录恢复窗口时 `talagentd` 给 Music 预留了 ASN `0x0-0xf00f` 并画了占位窗口。桥接 dylib 在 `+load` 就让边车起来，边车与它的 Chrome 都在 Music 的 launchd 作业里；Music 初始化 23 秒才报到，Chrome 先报到拿走了这个 ASN 又退出，`talagentd` 认为 Music 已死，之后拒绝真正的 Music 接管，占位窗口留下。
- **处理与状态（`UniXNU` `8d734f4`，已随 `cd48-oc` 上机启动至 `loginwindow`，待登录桌面验收）**：边车改由 `launchctl kickstart` 交给 launchd 启动；直接起子进程只在没有 LaunchAgent 且 Music 已 `didFinishLaunching` 之后；子进程只拿白名单环境变量；`warmup` 推迟到启动完成后。2026-11-27 22:19:02 启动 `cd48-oc` 后已实机核对 `/usr/lib/libunixnu_music_bridge.dylib`（`b81e91ae…`）与 LaunchAgent（`0c22df15…`）就位，待登录确认 `CGWindowList` 无 `talagentd` 残留窗口且边车父进程为 `launchd`。

## P12 歌曲只响前 30 秒

- **现象**（`cd47-oc`）：能出声，但每首约 30 秒后没声音，进度条和歌词继续走。
- **证据**：边车 `/v1/state` `duration: 30.0`；Chrome 实际播放 `audio-ssl.itunes.apple.com/.../AudioPreview221/...plus.aac.p.m4a`（30.000181 s）；Widevine `requestMediaKeySystemAccess` 正常；`/v1/me/account` 为 `{"active": true, "storefront": "us"}`；页面在 `https://beta.music.apple.com/cn/home`；`mk.previewOnly === true`。
- **根因（已确认）**：网页播放器 `setPreviewOnlyBasedOnSF` 在路由地区（`cn`，大陆 IP 重定向）与账号订阅地区（`us`）不一致时设 `previewOnly = true`，所有曲目只给试听。Music.app 的静音时钟按整首走，所以只有声音停。
- **处理与状态（`UniXNU` `7fb154b`，已随 `cd48-oc` 上机启动至 `loginwindow`，待登录桌面验收）**：授权后跳到 `/<storefrontCountryCode>/search` 并缓存地区作下次启动地址；每次 `setQueue` 前设 `previewOnly = false`；`/v1/state` 报告 `storefront`、`preview_only`。顺带避开 `/cn/home` 的 14 个自动播放视频（渲染进程 85–110% CPU）。2026-11-27 22:19:02 启动 `cd48-oc` 后已实机核对 `/private/var/ngpu/bin/unixnu-music-sidecar`（`0d055893…`）就位，待登录确认 `/v1/state` `storefront=us`、`preview_only=false` 且整首播过 30 秒仍有声音。
- **上机结果（2026-11-27 晚，On hardware，经 CDP 受控点播，见 P13 取证）**：`storefront` 文件为 `us`，页面在 `/us/search`，`mk.previewOnly=false`。点《aLIEz》后依次是 `webPlayback` 200 → 加密整曲 `…rmhq.aac.wa.mp4`（不再是 `AudioPreview` 试听）→ `widevineCert` 200 → `acquireWebPlaybackLicense` 200；`<audio>` 挂上 `MediaKeys`，`playbackState=2`，时钟一直走到 48 s，Chrome 起了 `audio.mojom.AudioService`，`coreaudiod` 在同一时段 `StartIO`/`StopIO`。**之前 P12 证据里写的"Widevine 正常"只验过 `requestMediaKeySystemAccess`，这次才是第一次在平板上真正走通整曲解密。**扬声器有没有声音是间接证据（AudioService + `StartIO`），请用户耳听确认。

## P13 `cd48-oc` 点歌后整首没声音

- **现象**（用户，`cd48-oc`，登录后头几次点歌）：Music 的进度条、歌词照走，扬声器完全没声音。`cd47-oc` 至少能响 30 秒试听。
- **取证**（2026-11-27 晚，平板时钟 PST，先只读，再做了 3 次受控点播；探针脚本 [`scripts/tablet-music-sidecar-probe.py`](../../scripts/tablet-music-sidecar-probe.py)、[`scripts/tablet-music-clock-probe.py`](../../scripts/tablet-music-clock-probe.py)）：
  - 06:24 登录，边车由 launchd 拉起（父进程 1，`launchctl print` `runs = 1`、未退出）。
  - 用户点歌的时刻（桥接生成静音 WAV 的时刻）是 06:25:25 和 06:29:34。06:24–06:31 边车先后起了 **5 个 Chrome**：`959`（06:25:26–06:25:45）、`1018`（06:25:45–06:26:22）、`1206`（06:27:36–06:28:02，这段时间没点歌）、`1310`（06:28:23–06:29:41）、`1425`（06:30:10 起）。没有崩溃报告、没有 crashpad 转储、没有 Chrome 的沙箱拒绝、没有 jetsam 记录，都是边车自己关掉的。
  - 06:31 的现场：边车 `/v1/state` 是 `adam_id=1536128950`、`now_playing_id=""`、`playback_state=none`、`error=null`；`1425` 页面里 MusicKit 队列为空、`window.__unixnuHooked=false`，也就是 `load_play` 的脚本从没在这个 Chrome 里跑过。Music.app 这边桥接已加载、在放静音 WAV。
  - 06:31:56 的 5 分钟负载是 14.43（登录后 Spotlight、CacheDelete 同时段各有一份崩溃报告）；06:45 `kern.memorystatus_level` 为 25。
  - 注意：`launchservicesd` 的 `QUITTING` 对 `Browser.close` 和 SIGTERM 都会记（实测 SIGTERM 的 `1425` 也记了），不能用它区分是哪条拆毁路径。
- **排除**（On hardware）：Widevine 整曲、地区、音频输出都正常，见 P12 上机结果。经边车自己的 HTTP `load_play` 再试两次：热 Chrome 6.9 s 出声，冷启动（先 SIGTERM 掉 Chrome）23.4 s 出声，都放过 30 秒、没被拆毁（当时负载约 3）。
- **根因**（机制已确认；5 次拆毁各自的触发调用没留下记录）：
  1. 边车的任何 CDP 调用超时或 JS 异常都会 `_teardown_chrome()` 杀掉 Chrome：`_poll_once` 3 s、`_wait_musickit` 每次 4 s（只捕获 `RuntimeError`，`TimeoutError` 直接冒出去）、`_align_storefront` 4/6/20 s、`_exec_load_play` 15 s、`stop` 4 s。
  2. 杀掉后，正在执行的 `load_play` 就丢了：重建 Chrome 不重放 `_desired_adam_id`；桥接认为这首已激活，之后只发 `play`/`pause`/`seek`/`volume`，不会再发 `load_play`（`MusicBridge.mm` 的 `notifyPlayerRate`；`pollSidecarAndSyncClock` 只对齐时钟）。于是新 Chrome 队列为空，`play` 什么也放不出来，整首静音。
  3. `cd48` 把这段关键路径拉长了：
     - 整曲要多走 Widevine 证书、许可证和 CDM 进程启动。空闲时直接 `setQueue` 实测 11.8 s 才完成，离 15 s 上限只差 3 s。`cd47` 放的是不加密的试听，不需要这几步。
     - 冷启动要加载三次整页：启动地址 `/us/search`；`_ensure_chrome` 连上时 `location.href` 还不是 music.apple.com，就导航回 `self.app_url`（根地址，不是 `_launch_url()`）；`_align_storefront` 再导航到 `/us/search`。实测冷启动约 10 s 后才开始 `setQueue`。
  4. 用户点歌时正是登录后的高负载期，推断就是这些超时被触发了。具体是哪一个查不到：边车不写日志，`_poll_once` 每成功一次就把 `error` 覆盖成 `null`。
- **处理（`UniXNU` `11b213e`、`f05676b`、`6386185`、`d0c0d04`、`f88c76d`，编入 `cd49-oc`，Not run on hardware；`3dca595` 是第 2 轮审查的修复，下一版带上）**：
  - CDP 单次失败只断开 WebSocket 并重连，连续 5 次轮询失败才重启 Chrome，重启后由工作线程重放。
  - `setQueue` 异步发起，加载中报 `loading`。
  - `play`/`seek` 时页面没有这首就按估算位置重放；桥接 10 s 重发 `load_play`。
  - 冷启动只加载一次页面。
  - 日志写到 `sidecar.log`，`last_error` 保留。
  - 详见 `HANDOFF.md` 的 `cd49` 条目。
- **原先列的修法**：
  1. 重建 Chrome 后自动重放 `_desired_adam_id`；桥接在 `now_playing_id` 持续对不上时重发 `load_play`。
  2. 超时分级：轮询超时不立即杀 Chrome（连续失败几次再杀）；`setQueue` 改成异步发起、再轮询结果，不用一个 15 s 的 `await`。
  3. 冷启动只加载一次：回退导航用 `_launch_url()`，等首个文档提交后再判断地址。
  4. 边车写日志（每次拆毁记原因），`error` 不被轮询清空。

- **`cd49` 上机结果（2026-11-28，On hardware）**：
  - 边车不再反复杀 Chrome：整段只启动过 1 次，`last_error` 为空。
  - 但登录后 Music 恢复旧页面时，第一次点歌仍然没声音。
    - `sidecar.log`：冷 Chrome 上第 1 次加载 17 s 后还没完成，就被同一首的第 2 次加载接替（`play=False`，位置 38.7 s）。第 2 次加载完成后停在暂停，之后没有任何恢复。
    - 推断 `play` 是在加载收尾 `await seekToTime` 时到达而丢失的。这就是第 2 轮审查的第 1 条，修在 `3dca595`，没编进 `cd49`。
    - 另外，当时也没有机制核对"Music 在播、页面暂停"。
- **`cd50` 的处理**（`3dca595`、`5195b0f`、`dc90168`，Not run on hardware）：
  - 加载脚本每次 `await` 之后都重新读用户的意图；`stop` 能取消进行中的加载。
  - 桥接在播放、暂停状态不一致超过 3 s 时补发命令。
  - 边车把每条命令写进日志。

- **`cd55-m2v-oc` 上机实测与 `ff3e84e` 回归根治（2026-11-28 22:35–23:03，`cd55-m2v-oc` 取证 On hardware；修复 `UniXNU` `6346e0a` Not run on hardware）**：
  - **现象**：开机恢复 `Music.app` 窗口后播放歌曲全程无声（20 s 缓冲钳制后进度条继续走静音 WAV），退出重开 `Music.app` 依旧无声。
  - **根因（已确认，本机已 100% 复现）**：
    1. Chrome 158 `--headless=new` 顶部浏览器栏占 `500×87`，`ff3e84e` 传入 `--window-size=64,64` 后网页内容区被钳为 `innerWidth=0, innerHeight=0`，`startTime=0` 起即置 `document.visibilityState="hidden"`，触发 Blink `DeferMediaLoad` 挂起 `WebMediaPlayerImpl::DoLoad`（CDP `Media` 域仅见 `kWebMediaPlayerCreated` 与 `kSetCdm`，无 `kLoad`；`MediaSource.readyState="closed"`、零分片请求、`<audio>.readyState=0`），`await audio.play()` 永不返回使 `MusicKit` `Ge._deferredPlay.promise` 永久 `pending`。
    2. 退出 `Music.app` 不会退出保活 20 分钟的 `sidecar`/`Chrome`；而 `MusicKit` 的 `stop()`/`pause()`/`setQueue()` 入口均先 `await _waitForPendingPlay()`，导致 4 次 `STOP_JS` 全 4 s 超时，旧逻辑只 `_drop_ws` 重连同一死锁 `Chrome`（因同步 `MUSICKIT_POLL_JS` 无 `await` 仍返回成功），重开 `Music.app` 后的新 `load_play` 继续卡死在旧队列之后。
  - **处理（`UniXNU` `6346e0affdb355952c4fa625e6e71722c715cad4`）**：无头窗口改为 `--window-size=520,240`（本机真 Chrome 实测 `innerW=520, innerH=153, visibilityState="visible", MediaSource="open"`），加 `--disable-backgrounding-occluded-windows` 与禁用 `MacWebContentsOcclusionChecker`；`STOP_JS` 超时或 `pending` 队列加载超 `LOAD_PENDING_LIMIT` 时直接 `_teardown_chrome` 重建并自动重放；拆毁态收到客户端轮询立即唤醒工作线程（`test_music_sidecar.py` 37/37 + `test_music_bridge.py` 5/5 全过，已入 `cd56-oc`/`cd56-m2v-oc`）。
  - **进程内 C++17 EME+MSE 引擎一步到位重构（`UniXNU` `5659aef0b392e09721fb1b76e4283deb6ff3cd7a`，Not run on hardware）**：彻底删除 Python `unixnu_music_sidecar.py` 与回环 HTTP IPC，新增进程内 C++17 `MusicEmeController` 后台线程，以进程合并标志启动最小无头 Chrome CDM 宿主（`--headless=new --app=about:blank --window-size=320,160 --in-process-gpu --enable-features=NetworkServiceInProcess2` 等），通过 CDP `Fetch.fulfillRequest` 在 `https://beta.music.apple.com/__unixnu` 本地注入 ~165 行纯原生 W3C EME+MSE 微播放器（直连 `webPlayback` `28:ctrp256`、`.m3u8` 字节范围 fMP4、52 B Widevine PSSH + `acquireWebPlaybackLicense`、同步无锁 `stop()` 取消），`build.py` 写出禁用桩 `org.unixnu.music-sidecar.plist` 中和持久化 Data 旧守护进程，退出 `Music.app` 时 `< 0.25 s` 同步收割 Chrome 进程组（本机 ASan/UBSan + Node + 真 Chrome 158 E2E 10/10 全过）。

## P14 歌词滚动上下横跳，翻回已放完的歌词

- **现象**（用户，`cd48-oc`，手动在 Music 里播放）：逐字歌词上下来回跳，会翻回已经唱过的行。
- **证据**（On hardware，[`scripts/tablet-music-clock-probe.py`](../../scripts/tablet-music-clock-probe.py)）：MusicKit 的 `currentPlaybackTime` 只有整秒（四舍五入）。同一时刻 `<audio>.currentTime` 为 0.96、3.12、11.31、45.51、40.65，MusicKit 对应报 1、3、11、46、41。边车 `MUSICKIT_POLL_JS` 直接把它当 `current_time`，快照本身还有 0–0.27 s 的滞后。
- **根因（已确认）**：桥接 `pollSidecarAndSyncClock` 每 250 ms 比一次，本地静音播放器和 `current_time` 差 0.22 s 以上，就 `seekToTime` 到边车时间（`MusicBridge.mm:999`）。整秒时钟本身就有 ±0.5 s 的误差，比阈值大，所以一直来回校准。歌词跟着本地播放器走，一跨行就被拉回上一行。
- **主机模拟**（[`scripts/music-clock-sync-sim.py`](../../scripts/music-clock-sync-sim.py)，按桥接的规则加实测的整秒与快照滞后，60 s）：整秒时钟强制校准 218 次，其中向后 158 次；改用小数时钟只有 11 次。Music.app 里实际校准了多少次没在机上直接记录。
- **主机测试为什么没抓住**：`tests/macos/test_music_sidecar.py` 的假 MusicKit 用的是小数时间（12.5、88.2）。
- **`cd49` 上机结果（2026-11-28，On hardware）**：边车时钟已经平滑，`current_time` 和取样时刻同步前进；但有的歌仍然跳。
  - Music 日志里大约每 1.0–1.27 s 一轮：`SetCurrentTime`（SeekReason 1）→ 播放器 rate 0 → `SeekDidComplete` → 约 0.55 s 后 rate 1；每轮歌词 `jumping to TextLine` 一次。
  - 每分钟 seek 次数：循环那首歌 34–53，开头就同步的新歌 5–17。
  - **根因（已确认）**：每次校准 seek 本身让静音播放器停顿约 0.6–0.7 s，超过了 0.6 s 阈值，于是一次校准引出下一次，直到歌曲结束。开头就同步的歌永远不会触发第一次校准，所以"有的跳、有的不跳"。
- **`cd50` 的处理**（`UniXNU` `5195b0f`，Not run on hardware）：
  - 阈值 1.0 s，宽限 2 s。
  - seek 时往前多 seek 一段（初值 0.5 s），由校准后第一次测量来学习，最多再补一次。
  - 仿真回归：按每次 seek 后滞后 0.7 s 和 1.2 s 建模，新规则 1–2 次校准、误差小于 0.2 s；`cd49` 的参数 60 s 内校准 60 次（测试失败）。
- **处理（`UniXNU` `e45fab8`、`6386185`，编入 `cd49-oc`，Not run on hardware）**：
  - 按下面 1–3 实施。时钟仿真回归测试在整秒和小数时钟下都是 0 次校准；把阈值改回 0.22 s，测试就失败（46 次）。
- **原先列的修法**：
  1. `MUSICKIT_POLL_JS` 改取媒体元素的 `currentTime`，或用 `currentPlaybackProgress × duration`，并带上采样时刻；桥接按快照年龄外推。
  2. 阈值加滞回：例如差 0.6 s 以上才校准，校准后给 1 s 宽限。
  3. 假 MusicKit 改成整秒时钟，补回归测试。

- **`cd50` 上机结果（2026-11-28 00:51–01:05，On hardware）与 `cd52` 修复（`UniXNU` `8e43501`）**：
  - `cd50-oc` 登录后实测暴露 4 个关联问题：① 登录后 `warmup` 在 2 s 重试内丢失、首次点歌冷拉 Chrome 超 `15 s` 失败并连闪两次 Dock 图标；② 静音 WAV 立即走字但 Chrome 冷启动无声；③ 退出重开 Music 等待加载期间，旧进程卡在 `_ensure_chrome()` 14 s 后遗留的 `load_play(play=True)` 经 `setQueue({startPlaying: true})` 与 `superseded` 漏停分支自行出声；④ 歌词不再上下跳，但因 `mk.play()` 启动固定滞后约 `0.85 s` 小于 `1.0 s` 阈值，整首歌提前约 0.85 s 跳下一句，暂停再播累计跨过 `1.0 s` 触发一次 `realign`（`lead=0.500`）后才精准同步。
  - `UniXNU` `8e43501` 修复全部 4 项（桥接 8 s 冷连接、缓冲期 `seekToTime:` 钳制、退出 POSIX 同步停播与 `client_pid`、起播后单次 `0.18 s` 对齐 + 稳态 `0.45 s`/`6 s` 冷却；边车 8 s 自动预热、35 s attach 超时、`_ensure_chrome()` 后重排空队列、`setQueue(startPlaying: false)` + 播后补 seek、`client_pid` 退出 `<2 s` 停播）。在 `cd50-oc` 上实机热测边车并证实：自签 `LSBackgroundOnly` 影子包会破坏 Google `EQHXZ8M8AV` 签名导致钥匙串阻塞与 Widevine VMP 卡死，故保留原版签名 Chrome 靠启动预热 + 会话期常驻避开重复闪图标。新桥接 dylib 与合并镜像随 `cd52-oc` 打包，因 P15 硬复位未及登录后验收，待 `cd53-oc` 复验。

## P15 `cd52-oc` 进桌面后约 9 秒硬复位退回 fastboot —— 已修复（On hardware）

详细取证时间线、反汇编数据与 `cd53-oc` 修复及构建校验记录见 [`docs/superpowers/plans/2026-11-28-cd53-adreno-stack-fix.md`](../superpowers/plans/2026-11-28-cd53-adreno-stack-fix.md)。

- **现象（2026-11-28 10:40–10:45，On hardware）**：`cd52-oc`（`2a6b9880…`）开机前序全过（开机 51 s 负载 `9.82`、`WindowServer` CPU `3.8%`、`memorystatus_level = 87`，GPU 与 Music 载荷哈希全匹配），但用户于 `10:43:51` 登录桌面并发拉起多应用约 9 秒后，系统于 `10:44:00.73` 后无预警硬复位退回 fastboot（槽位 `a`、重试次数 `5`、`4400 mV` 均完好）。
- **证据（`cd50-oc` 下提取 `kern.unixnu_prev_log` + 统一日志）**：
  - `BootLog` 头部为 `state=2`（非 `state=5`），`boot_log_panic_flush()` 未执行，无 `DiagnosticReports` 崩溃报告；最后写入 `#slot 90`（`t = 181 s`，`18:44:00.45` PST），统一日志停在 `18:44:00.730`。因 `uefi-watchdog=1` 下 `BootLog.c` 启动即标 PMIC `bootloader`，硬复位自动落入 fastboot。
  - 反汇编 `cd52-oc` 实编的 `NativeAdrenoSubmit.o`：`cd51-perf-oc` 提交 `3f3a1a4e` 扩大 `struct Job` 至 ~4.1 KiB 后，`release()`（`job = {};`）与 `submit()`（`*job = Job{};`）分别在内核栈上构造临时 `Job`，栈帧由 `cd50-oc` 的 `3,392 + 3,200 = 6,592 B` 暴涨至 **`4,448 + 4,224 = 8,672 B`**（超 XNU arm64 `16,384 B` `KERNEL_STACK_SIZE` 一半，且两处均首次插入 `___chkstk_darwin` 护栏探测）。
- **根因（已确认高危缺陷；次级候选待修后复验排除）**：
  1. `submit() → retireCompleted() → release()` 嵌套栈占用 `8,672 B` 在登录多客户端并发提交时叠加 syscall/VM/IRQ 栈帧极易踩穿 16 KiB 内核栈保护页触发 EL1 双重异常硬复位；
  2. `BootLog.c`（`17d5af2f`）在 `t > 180 s` 切为 `30 s` 落盘，恰好覆盖 `18:44:01–18:44:30` 造成取证盲区。
- **处理与验证状态（已编入 `cd53-oc` `82f7181b…`，Not run on hardware）**：
  - `Adreno740` `9c067b56`（`UniXNU` 子模块指针 `59739a87`）：`NativeAdrenoSubmit.h/.cpp` 新增 `Job::clear()`（`__builtin_memset + priority=-1`，`static_assert(__is_trivially_copyable(Job))`）替换 3 处大结构体值清零。
  - `UniXNU-sheng` `9984bcfd`、`4ba79946`：`GpuPowerProbe.cpp` 新增 RAII `AbiSubmitScratch` 堆分配消除 4 处栈上 `NativeAdrenoAbiSubmit`；`BootLog.c` 恢复 `LogSteadyPeriodMs = LogPeriodMs`（`2000 ms`）。
  - 主机与 arm64e 硬门禁全过（详见计划文档第 4 节）：实编 `NativeAdrenoSubmit.o` / `GpuPowerProbe.o` / `BootLog.o` 均**零 `___chkstk_darwin`**，`submit()` `448 B`、`release()` `176 B`（嵌套 **`624 B`**，由 `8,672 B` 下降 92.8%）；`Adreno740` ASan+UBSan 10/10、`UniXNU-sheng` 5/5、`UniXNU` `tests/build` 46/46、`local-tools/tests` 110/110、`check-unixnu.py`、`tests/macos` 91/91、`test_text_fixup.py` 9/9 全通过。
- **硬件复验（2026-11-28 11:42–12:35，On hardware）**：`cd53-oc`（12.5 min）、`cd53-nofw`（10.0 min）、`cd53-nofw-60hz`（10.5 min）登录桌面并持续播放 Music 均未再触发硬复位，P15 确认关闭。后续 `cd54` 双 ABI 内核（`2fea90bd…`）实编 `NativeAdrenoSubmit.o` / `NativeAdrenoUserClient.o` / `GpuPowerProbe.o` / `BootLog.o` 继续保持零 `___chkstk_darwin`。

## 附：关联待办（来自 `HANDOFF.md`）

- **屏幕亮度滑块无效 / 中段偏暗（`HANDOFF.md` 第 8 条）—— 滑块已在 `cd54-m2v-oc` 实机生效（On hardware），KTZ8866 指数逆映射曲线已编入 `cd55`（Not run on hardware）**：方案 A（`UniXNU#319` + `UniXNU-sheng#146`）在 `cd54-m2v-oc` 实机接通滑块调节，但暴露 `corebrightnessd` 感知曲线（`50%` = `140` nits）与两颗 KTZ8866 硬件指数调光（`CFG1=0xB3`）双重叠加致中段过暗（线性码 `573/2047`）；`UniXNU-sheng` `e19de86f`/`38d05e71` 已将 `UniXNU-sheng#153` 的定点指数逆映射曲线（`[15, 140, 500]` nits -> `892..2047`，`0/25/50/75/100%` 滑块 -> **`892/1207/1627/1837/2047`**，息屏/合盖 `lid_backlight_dark -> 0`）干净移植至方案 A 并编入 `cd55-oc` / `cd55-m2v-oc` 待上机手测。

---

## 相关镜像（都在 `UniXNU/out/flash/`，从内存启动）

| 镜像 | 内容 | 上机 |
|---|---|---|
| `cd41a-music`（`4fbaafc7`） | `cd39` 内核加两个设备树属性 | 是 |
| `cd42-music`（`862c7da1`） | 设备树缺失记录、A1+、带 `product-id` | 是（照片闪退） |
| `cd43-music`（`e91bc781`） | 只给 FairPlay 的 `serial-number`/`unique-device-id`，去掉 `product-id` | 是 |
| `cd44-music`（`435862f6`） | 再加只给 FairPlay 的 `product-id` | 是（`-42651` 为 0） |
| `cd45-music`（`6009b731`） | FairPlay 调用记录 `kern.unixnu_fp_calls`、内建禁 `ReportMemoryException`（被命令行 `disable-jobs` 覆盖） | 是（14 次内核调用全 `0x0`，坐实 P1 为无 SEP DRM 边界） |
| `cd46-oc`（`a627f865`） | P4 照片事务呈现同步、P5 客户端紧凑池、P8/壁纸 `VtHost` 表面回收、P9 A1+ 原子加固、亮度 `corebrightnessd` `vmm-hide`、方案 2 原生 `Music.app` 边车桥接 + 独立审查全部修复 | 是（P5/P9/`corebrightnessd`/Music 不秒切与歌词同步已验，暴露 `pipe2` 无声与 P10 模糊黑底） |
| `cd46-oc-60hz`（`7a652937`） | 同 `cd46-oc`，仅将 `vsync=120` 替换为 `vsync=60` 作 P7 合成器负载对照 | 否（Not run on hardware） |
| `cd47-oc`（`6efdacce`） | 在 `cd46-oc` 基础上修复 XNU `pipe2`（`#148`）返回寄存器 + 边车零管道加固（解决无声）与 `metal2vulkan-runtime` 延迟堆别名屏障（解决 P10 播放页模糊背景黑屏），清理内建 `vmm-hide` 冗余 `Music` | 是（已验退：能出声；暴露 P11 残留窗口与 P12 只响 30 秒） |
| `cd48-oc`（`0b5d5cc3`） | 内核同 `cd47`；Music 桥接经 `launchctl kickstart` 启动边车、白名单环境变量（P11），边车对齐订阅地区、解除 `previewOnly`（P12） | **是（正在运行：P12 整曲 Widevine 已通；暴露 P13 点歌整首无声、P14 歌词横跳）** |
| `cd48-oc-60hz`（`e5a14180`） | 同 `cd48-oc`，`vsync=60` | 否（Not run on hardware） |
| `cd49-oc`（`39e92727`） | 内核同 `cd47`；边车 CDP 失败只重连、异步加载、丢失重放和重发（P13），媒体元素时钟加 0.6 s 滞回（P14） | 是（Chrome 不再被杀；暴露第一次点歌无声和校准循环） |
| `cd50-oc`（`c32a724c`） | 在 `cd49` 上加：加载期间的命令不丢、播放状态核对（P13），校准阈值 1 s、宽限 2 s、带学习的提前 seek（P14）；在干净工作树里构建，不含另一个会话的改动 | 是（10:47:28 回退启动用于提取 `cd52-oc` 崩溃日志；先前 00:51 实测暴露冷启/闪图标/幽灵播与歌词快半拍） |
| `cd51-perf-oc`（`07a68510`） | 基于 `cd50` 叠加 P6 Swap 解阻（`CONFIG_JETSAM` 换出 + 2.5 GiB 在核压缩上限）与 P7 全栈优化（按需 `IOSurface` 缓存维护、`mode=2` 扫出免刷、fence 驱动直扫翻转、Turnip 图块剪裁/时间线缓存、空闲/息屏触控与 DCVS/BootLog 节流、`m2v` 唤醒回移、`GpuPowerProbe` 堆分配保 `__DATA` 余量） | 否（Not run on hardware，已并入 `cd52-oc`） |
| `cd52-oc`（`2a6b9880`） | `cd51-perf-oc` 全套 GPU/Swap 优化栈 + `UniXNU` `8e43501` Music 桥接与边车 4 项修复 | **是（10:40:38 启动，开机基线全过且负载 9.82 / WS CPU 3.8%，但 10:43:51 进桌面约 9 s 后硬复位退回 fastboot，见 P15）** |
| `cd53-oc`（`82f7181b`） | 在 `cd52-oc` 全栈上合入 P15 修复：`Adreno740` `9c067b56` 原地 `Job::clear()`（`submit()+release()` `8,672 → 624 B`、零 `chkstk`）、`UniXNU-sheng` `9984bcfd` `GpuPowerProbe` 堆化暂存（零 `chkstk`）与 `4ba79946` 恢复 `BootLog` `2 s` 落盘 | **是（11:42 启动，P15 未复现，稳定跑满 12.5 m；`WindowServer` 均耗 `121%`，定位 `ca-free-wakeup=1` 与封面 `AVPlayer` 误停）** |
| `cd53-nofw`（`6e505c98`） | `cd53` 同内核（`40710b43`）仅移除 `ca-free-wakeup=1`（保留 `vsync=120` VRR） | **是（12:03 启动，`WindowServer` 均耗降至 `87%`、稳态超时归 0）** |
| `cd53-nofw-60hz`（`a625ab66`） | 同 `cd53-nofw` 且 `vsync=60` | **是（12:23 启动，均耗 `85%`、0 `[adreno recovery]`，但失去 `24–120 Hz` VRR）** |
| `cd54-oc`（`a518f5b9`） | 上游同步（`fdf81ea`/`993f6bd`）+ 双 ABI 内核 `2fea90bd`（P15 栈门禁 0 `chkstk`）+ 默认 **`NativeMetal`**（`ed1ac63e`，CDHash `0eb0a80e…`，零 Vulkan/m2v）+ Music `6f11859`/`ff3e84e` + 去 `ca-free-wakeup=1` + `oc-like` 菜单 | **是（18:30 启动，插件正常加载但暴露 `SecurityAgent` 缺 `isDepth24Stencil8PixelFormatSupported` 黑屏崩溃循环与 4 次线性纹理 `nil`）** |
| `cd54-m2v-oc`（`ddb52e88`） | 复用 `cd54-oc` 同一双 ABI 内核 `2fea90bd` 与参数，仅切换 `--gpu-backend m2v`（`AdrenoMetal` `5b715628` 热点优化 + Turnip + `Shader Cache.app`）作回退对照 | **是（当前在机上运行：18:41 启动，16m+ 稳定 0 `[adreno recovery]`、静止 WS `11.7%`、`120 Hz` VRR、Chrome `64×64` 空闲 `1.1%`、亮度滑块生效并定位中段偏暗）** |
| `cd55-oc`（`d8883264`） | 共享新内核 `d267fca5`（含 `UniXNU-sheng` `38d05e7` KTZ8866 亮度逆曲线 `892..2047`，5 文件 0 `chkstk`）+ 默认 **`NativeMetal` `591c2b8d`**（CDHash `97017afe…`，修登录黑屏选择器与客户端线性纹理） | **是（21:11 启动：登录黑屏与线性纹理两项修复通过并进桌面；`260s` 暴露 `resident=4090+` BO 耗尽与 `StaleGeneration`）** |
| `cd55-m2v-oc`（`82b2b014`） | 复用 `cd55-oc` 同一内核 `d267fca5` 与参数，切换 Switch 优化版 `--gpu-backend m2v`（`AdrenoMetal` `aa461d29` + `UniXNU` `837be21`，CDHash `117ed81d…`，录制 CPU `-43.2%`、0 `@synchronized`/EH） | **是（当前在机上运行：亮度曲线与 Switch `m2v` 流畅度已验；定位并已在本地 `6346e0a` 修复 `64×64` 无头视口致 Music 无声）** |
| `cd50-oc-60hz`（`841834fa`） | 同 `cd50-oc`，`vsync=60` | 否（Not run on hardware） |
| `cd49-oc-60hz`（`3e532391`） | 同 `cd49-oc`，`vsync=60` | 否（Not run on hardware） |
| `cd47-oc-60hz`（`e7a17c3f`） | 同 `cd47-oc`，仅将 `vsync=120` 替换为 `vsync=60` 作 P7 合成器负载对照 | 否（Not run on hardware） |
