# 原生 `Music.app` + 隐藏 Chrome Widevine L3 播放边车设计文档（方案 2）

日期：2026-11-27
状态：已批准（按用户指令「1作为备选，将现有问题修复，然后直接上2」直接落地）
适用平台：小米平板 6S Pro（`sheng`，SM8550，macOS 27.3 `26C5035r`）

## 1. 背景与目标

在 `cd45-music` 实机取证中已最终坐实（见 [`docs/issues/2026-11-27-issue-tracker.md`](../../issues/2026-11-27-issue-tracker.md) P1）：
- 内核层 `FairPlayIOKit`、设备树专属派生属性与 `SoftwareAES` 本地包裹键链路已 100% 跑通（14/14 次调用全部返回 `0x0`，零 `-42651`、零被拒选择器）。
- 但 `/System/Applications/Music.app` 播放加密流媒体曲目时，用户态 FairPlay Streaming 在生成 SPC 请求阶段校验硬件安全隔区（Apple SEP）签发的设备身份凭据（BAA/UCRT）；SM8550 无 Apple SEP，故直接在进程内返回 `-42966`（`ICError -7101`）→ `MPCEnginePlayerError Code=16` 静默切歌。
- 与此同时，实机验证官方 ARM64 版 Google Chrome 内置 Google 官方签名的软件级 **Widevine L3 CDM**（`libwidevinecdm.dylib`），无需 SEP 硬件即可合法解密播放 Apple Music 全曲库音频，100% 无账号风控风险，但网页版 UI 在沉浸式逐字滚动歌词与系统原生曲库交互上不及原生 `Music.app`。

**方案 2 目标**：
1. **100% 保留系统原生 `/System/Applications/Music.app` 二进制与原始苹果签名**（不重签、不破坏其 50+ 项私有 Entitlement，保留完整 Apple ID、iCloud 资料库同步、专辑封面、`ImmersiveLyricsViewController` 逐字滚动歌词、播放列表连播、顶栏控制中心与磁吸键盘媒体键）。
2. 将流媒体受保护曲目的实际加密音频拉流与解密播放无缝桥接至后台隐藏运行的 **Google Chrome Widevine L3 + MusicKit JS** 边车守护进程。
3. 保留方案 1（`~/Applications/Apple Music.app` 独立 Chrome WebApp，见 [`tablet-setup-apple-music-pwa.sh`](../../../scripts/tablet-setup-apple-music-pwa.sh)）作为随时可用的零依赖备选。

## 2. 查重记录

在动手前按项目规范检索 `UniXNU/*`、`CrossDarwin/*`、`rponeawa/*` 全部分支、提交记录与 PR/issue（关键词：`DYLD_INSERT_LIBRARIES`、`amfi_check_dyld_policy`、`Music`、`ITMPAVItem`、`Widevine`、`MusicKit`）：均无同类实现（**查过，没有**）。

## 3. 逆向与实测关键事实

1. **`Music.app` 沙箱与符号结构（实测 `/System/Applications/Music.app/Contents/MacOS/Music` `arm64e` 切片）**：
   - `codesign -d --entitlements :-` 证实 **`Music.app` 不含 `com.apple.security.app-sandbox`**，运行在普通用户会话下，可直接读取 `/usr/lib/`（由 `macos-addon-sbin.patch` 将 `/private/var/ngpu/lib` union 覆盖至 `/usr/lib`）、读写用户临时目录及连接 `127.0.0.1` 回环端口。
   - `Music.app` 保留完整本地 Objective-C 类与方法实现：
     - `ITMPAVItem`（继承自 `MPAVItem`）：持有曲目目录 ID `-[ITMPAVItem storeSubscriptionAdamID]` / `-[ITMPAVItem storeItemInt64ID]` / `-[ITMPAVItem lyricsAdamID]`、曲目元数据时长 `-[ITMPAVItem durationFromExternalMetadata]`、HLS 标记 `-[ITMPAVItem isHLSAsset]`。
     - `-[ITMPAVItem createAVAsset]`（`0x1013d2774`）：创建 `ITAVAsset` 并调用 `-[ITAVAsset avAsset]`（内部走 `-[ITAVAsset loadAVAsset]` 以远端 `m3u8` 创建 `AVURLAsset`），随后调用 **`-[ITMPAVItem setupForHLSStreaming:contentKeyStore:isOfflineHLS:]`** 绑定 `skd://` FairPlay `AVContentKeySession`，最后 `[self setAsset:avAsset]`。
     - `-[ITMPAVItem createAVPlayerItem]`（`0x1013d2bc0`）：以 `_itavAsset` 创建 `ITAVPlayerItem` 及底层 `AVPlayerItem`（`[self setPlayerItem:avPlayerItem]`），非 HLS 受保护曲目走 `-[ITMPAVItem prepareProtectedContent]`。
     - 激活切换生命周期：`-[ITMPAVItem _didBecomeActivePlayerItem]` 与 `-[ITMPAVItem _didResignActivePlayerItem]`。
   - 主机 `AVFoundation` 实测确认：`AVQueuePlayer` 的全部跳转（拖动进度条、点击逐字歌词某一行跳转）最终均汇聚调用 `-[AVPlayerItem seekToTime:toleranceBefore:toleranceAfter:completionHandler:]`。

2. **`dyld` 插入库放行边界（实测 `/usr/lib/dyld` `arm64e` 反汇编与主机 `__mac_syscall` 校验）**：
   - `dyld4::ProcessConfig::Security::getAMFI` 调用 `amfi_check_dyld_policy_self` → `__mac_syscall("AMFI", 90, &req)`，其中 `req` 为 `{ uint64_t in_flags; uint64_t *out_flags_ptr; }`。
   - 平台受限进程返回 `0x140`，导致 `Security::Security` 调用 `pruneEnvVars` 剥离所有 `DYLD_*` 环境变量；普通无限制进程返回 `0x1df`（`bit 1 = 0x02` 开启 `allowEnvVarsPath` 解析 `DYLD_INSERT_LIBRARIES`；`bit 5 = 0x20` 开启 `allowInsertFailures` 保证即使插入库缺失也不中止宿主启动，`0x1df | 0x20 = 0x1ff`）。
   - 同时 `/private/var/ngpu/lib/libunixnu_music_bridge.dylib` 经 `build-boot-runtime.py` 的 `addon_hashes()` 自动验签并写入 `owner-trust.bundle`，被内核识别为受信任平台代码，满足平台二进制加载要求。

3. **macOS ARM64 Google Chrome 158 隐藏音频与 Widevine 实测**：
   - 主机实测 `--headless=new` 模式下：`navigator.requestMediaKeySystemAccess('com.widevine.alpha', ...)` 返回 `widevine: True`（`SW_SECURE_CRYPTO` L3 可用），且 `AudioService` 辅助进程直连真实 macOS CoreAudio（`48000 Hz`，`baseLatency = 5.33 ms`，`outputLatency = 24 ms`），**不产生 Dock 图标、不占用 `Cmd+Tab`、无桌面窗口且零 WindowServer 合成开销**。
   - 加入 `--disable-features=HardwareMediaKeyHandling,MediaSessionService` 后，Chrome 不会抢占磁吸键盘媒体键，也不会在顶栏控制中心注册第二个重复播放器，媒体面板完全归属原生 `Music.app`。

## 4. 系统架构与三模块划分

```mermaid
flowchart LR
    subgraph Kernel["XNU 内核 (macos-music-bridge-inject.patch)"]
        KExec["kern_exec.c: 精确匹配 /System/Applications/Music.app/Contents/MacOS/Music<br/>注入 DYLD_INSERT_LIBRARIES=/usr/lib/libunixnu_music_bridge.dylib"]
        KAmfi["mac_base.c: __mac_syscall('AMFI', 90)<br/>仅对平台签名 com.apple.Music 置位 0x1ff"]
    end

    subgraph MusicApp["原生 /System/Applications/Music.app (完整保留原始签名与 50+ 私有权限)"]
        UI["原生曲库 / 专辑封面 / ImmersiveLyricsViewController 逐字滚动歌词 / MPNowPlayingInfoCenter"]
        Bridge["libunixnu_music_bridge.dylib (arm64e ObjC Swizzling)<br/>1. 流媒体 ITMPAVItem 替换为同曲目时长本地静音 WAV<br/>2. 旁路 setupForHLSStreaming / prepareProtectedContent 彻底消除 -7101<br/>3. 同步激活曲目 / Rate / Seek / Volume 并按边车时钟微调校准"]
        UI <--> Bridge
    end

    subgraph Sidecar["Aqua 用户会话边车 (unixnu-music-sidecar, 127.0.0.1 + 0600 Token)"]
        Daemon["Python 标准库守护进程<br/>状态轮询 (200 ms) + 登录态自动检测/一次性弹窗引导"]
        Chrome["Google Chrome (--headless=new + Widevine L3 CDM)<br/>beta.music.apple.com MusicKit.getInstance()"]
        Daemon <-->|"CDP WebSocket"| Chrome
    end

    Kernel --> MusicApp
    Bridge <-->|"HTTP JSON (127.0.0.1:29741, X-UniXNU-Token)"| Daemon
    Chrome -->|"48 kHz CoreAudio"| Audio["平板扬声器 / 蓝牙音频"]
```

### 模块 A：XNU 内核最小定向注入补丁（`UniXNU`）
- 补丁路径：`UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-music-bridge-inject.patch`。
- 启动参数开关：`music-bridge`（macOS 默认 `1`，传 `music-bridge=0` 一键彻底关闭，无需重编）。
- 严格安全边界：
  1. `bsd/kern/kern_exec.c`：仅当完整执行路径精确等于 `"/System/Applications/Music.app/Contents/MacOS/Music"` 且 `/usr/lib/libunixnu_music_bridge.dylib` 存在为普通文件、当前环境变量未显式指定 `DYLD_INSERT_LIBRARIES=` 时，追加 `DYLD_INSERT_LIBRARIES=/usr/lib/libunixnu_music_bridge.dylib`。
  2. `security/mac_base.c`：在 `__mac_syscall` 处理 `uap->call == 90` 且 `strcmp(target, "AMFI") == 0` 成功后，仅当 `music-bridge != 0`、`csproc_get_platform_binary(p)` 为真、且进程代码签名标识 `csproc_get_blob(p)` → `csblob_get_identity` 精确等于 `"com.apple.Music"` 时，将用户态输出位掩码或上 `0xbfULL`（得 `0x1ff`），绝不影响任何其他系统进程或同名普通程序。
- 体积预算：编译后新增 `__TEXT` 严格控制在 `< 400 B`（远低于当前 `~3,112 B` 余量红线）。

### 模块 B：`arm64e` 注入桥接动态库 `libunixnu_music_bridge.dylib`（`UniXNU/scripts/music-bridge/`）
1. **构造器安全守卫**：
   - 加载即调用 `unsetenv("DYLD_INSERT_LIBRARIES")`，防止污染 `Music.app` 拉起的任何子进程。
   - 检查主 Bundle ID 为 `"com.apple.Music"`（或主机单测显式置 `UNIXNU_MUSIC_BRIDGE_FORCE=1`），且未设 `UNIXNU_MUSIC_BRIDGE_DISABLE=1`。
2. **曲目分流与静音替身资产**：
   - 判定规则 `shouldBridgeItem:`：读取 `storeSubscriptionAdamID`（回退 `storeItemInt64ID`）。若 `adamID <= 0` 且为本地无 DRM 文件（`file://` 非 `.movpkg` 且 `isHLSAsset == NO`），完全走原生播放；若 `adamID > 0` 且属于流媒体或受保护离线 HLS，标记为桥接曲目。
   - 在 `/tmp/unixnu-music-silence-<uid>/`（权限 `0700`）按曲目时长（`durationFromExternalMetadata`，四舍五入至 `0.1 s`，默认 `240 s`，上限 `14400 s`）生成 8 kHz 单声道 8-bit 无符号 PCM 静音 `.wav`（4 分钟仅约 `1.92 MB`，内存直接写出 `< 1 ms`，LRU 最多保留 16 个文件）。
   - 方法交换（全部采用 `method_setImplementation`，完全遵循 `arm64e` PAC 规范）：
     - `-[ITMPAVItem setupForHLSStreaming:contentKeyStore:isOfflineHLS:]`：桥接曲目直接返回，不建 `AVContentKeySession`。
     - `-[ITMPAVItem prepareProtectedContent]`：桥接曲目直接返回。
     - `-[ITMPAVItem createAVAsset]` + 线程局部标记配合 `-[ITAVAsset loadAVAsset]`：桥接曲目直接将 `ITAVAsset.avAsset` 与 `MPAVItem.asset` 设为本地静音 `AVURLAsset`，跳过远端加密 `.m3u8` 请求与 HLS 元数据加载。
3. **无闪烁双向状态与时钟同步**：
   - **激活 / 失活**：拦截 `-[ITMPAVItem _didBecomeActivePlayerItem]` 与 `-[ITMPAVItem _didResignActivePlayerItem]`，切换曲目时向边车发送 `load_play`（携带 `adam_id`、`duration`、起始秒数、当前音量）；切换到非桥接本地曲目时向边车发 `pause`。
   - **播放 / 暂停**：拦截 `-[AVPlayer setRate:]`（及 KVO 观察主 `AVQueuePlayer` 的 `rate`），当用户暂停/继续时通知边车 `pause` / `play`。
   - **进度跳转（含点击逐字歌词跳句）**：拦截 `-[AVPlayerItem seekToTime:toleranceBefore:toleranceAfter:completionHandler:]`，使用线程局部/重入计数区分「用户主动跳转」与「桥内部时钟校准」；用户跳转立即通知边车 `seek`。
   - **缓冲与时钟对齐（不改 `AVPlayer.rate` 防按钮闪烁）**：后台 `250 ms` 轻量轮询线程读取边车状态：
     - 当 Chrome 正在加载/缓冲首包（`playback_state` 为 `loading`/`seeking` 且 `current_time < 0.1`）而本地静音 `AVPlayer` 已走出 `> 0.35 s` 时，通过内部受保护 `seekToTime: 0` 将歌词时间轴稳在起点，同时保持 `AVPlayer.rate == 1.0` 使 `Music.app` 播放按钮不闪烁；
     - 当 Chrome 正常出声播放且 `|local_time - chrome_time| > 0.22 s` 时，执行一次内部 `seekToTime: chrome_time` 对齐；稳态同频运行期零干预；
     - 当 Chrome 报告曲目自然播完（`ended`）且本地剩余 `< 1.5 s` 时，自动推进到末尾触发原生连播切下一首。
   - **音量同步**：拦截 `-[ITMPCPlaybackEngine setRelativeVolume:]`、`-[MPCPlaybackEngine setRelativeVolume:]` 与 `-[AVPlayer setVolume:]`，实时同步 `0.0..1.0` 音量至边车 `MusicKit`。

### 模块 C：隐藏 Chrome Widevine L3 边车守护进程（`unixnu-music-sidecar`）
- 安装位置：`/private/var/ngpu/bin/unixnu-music-sidecar`（纯 Python 3 标准库实现，无第三方包依赖）+ `/Library/LaunchAgents/org.unixnu.music-sidecar.plist`（`LimitLoadToSessionType = Aqua`，`RunAtLoad = true`，`KeepAlive = true`）；若未启动，桥接库也会按需拉起。
- 本地 IPC 安全认证：
  - 仅绑定 `127.0.0.1:29741`。
  - 启动时在 `~/Library/Application Support/UniXNUMusicSidecar/ipc.token`（目录 `0700`、文件 `0600`）生成 256 位随机令牌；拒绝任何带 `Origin` 头（防浏览器跨站请求）或缺少匹配 `X-UniXNU-Token` 头的请求（返回 `403`）。
- 登录态继承与无感切换：
  - 独立配置目录 `~/Library/Application Support/UniXNUMusicSidecar/chrome-profile`（避免与备选 Chrome WebApp 发生 `SingletonLock` 冲突）。
  - 首次初始化若检测到用户已在 `~/Library/Application Support/AppleMusicWebApp` 登录过，自动拷贝 `Local State`、`Default/Cookies`、`Default/Local Storage`、`Default/IndexedDB` 继承登录态。
  - 默认以 `--headless=new --autoplay-policy=no-user-gesture-required --disable-features=HardwareMediaKeyHandling,MediaSessionService --no-first-run --no-default-browser-check` 启动 Chrome 打开 `https://beta.music.apple.com/`。
  - 若 `MusicKit.getInstance().isAuthorized` 为 `false`，自动在收到点播请求时切换启动一次可见登录窗口（`--app=https://beta.music.apple.com/ --window-size=1100,760`），每 `1 s` 检测 `isAuthorized` 变为 `true` 后自动切回完全隐藏的 `--headless=new` 模式并续播刚才点选的歌曲。

## 5. 验证矩阵

1. **主机单元测试（自动化回归）**：
   - `UniXNU/tests/macos/test_music_bridge.py`：
     - 编译 `MusicBridge.mm`（`arm64e` 与主机架构 `-Wall -Wextra -Werror` 零警告），用 Mock `ITMPAVItem` + `ITAVAsset` + 真实 `AVQueuePlayer` + 本地回环 Mock Sidecar 验证：流媒体曲目自动替换为精确时长静音 WAV、`setupForHLSStreaming:` 与 `prepareProtectedContent` 零触发、本地无 DRM 文件原样旁路、播放/暂停/拖动进度/音量变化准确上报边车、缓冲挂起与时钟漂移自动校准。
     - 启动 `unixnu-music-sidecar` 单元测试（含 `403` 令牌鉴权、`Origin` 拒绝、Mock CDP WebSocket 下 `load_play`/`pause`/`play`/`seek`/`volume`/登录态切换状态机，以及主机真实 Chrome `--headless=new` Widevine CDM 连通性探测）。
   - `UniXNU` 全套构建与签名校验：`addon_hashes()` 验证 `lib/libunixnu_music_bridge.dylib` 4K 页签名进入 `owner-trust.bundle`，`check-unixnu.py`、`tests/build`、`tests/macos` 全绿。
2. **`cd46` 完整镜像编译核验**：
   - 核对 XNU `__TEXT` 低于 `0x1db000` 上限，内核包含 `macos-music-bridge-inject.patch`，载荷包含 `lib/libunixnu_music_bridge.dylib`、`bin/unixnu-music-sidecar`、`Library/LaunchAgents/org.unixnu.music-sidecar.plist`。
   - 未上机前在文档中严格标注 `Not run on hardware`。
