# 原生 `Music.app` + 隐藏 Chrome Widevine L3 播放边车实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不修改、不重签 `/System/Applications/Music.app` 原始苹果二进制的前提下，通过 XNU 定向注入 `arm64e` 桥接库与后台隐藏 Chrome Widevine L3 边车，使原生 `Music.app`（含完整曲库同步、封面、逐字滚动歌词与系统媒体控制）正常播放加密流媒体曲目，随后完成全量代码独立审查并重编 `cd46` 启动镜像。

**Architecture:** 三层解耦架构：① XNU 内核补丁 `macos-music-bridge-inject.patch` 仅对平台签名 `com.apple.Music` 注入 `/usr/lib/libunixnu_music_bridge.dylib` 并在 `__mac_syscall("AMFI", 90)` 放行插入位掩码 `0x1ff`（支持 `music-bridge=0` 一键回退）；② `libunixnu_music_bridge.dylib` 通过 Objective-C Runtime Swizzling 将流媒体 `ITMPAVItem` 的资产替换为同曲目时长本地无 DRM 静音 WAV，旁路 FairPlay HLS 钥匙会话以消除 `-7101` 切歌，并将曲目切换、播放/暂停、跳转（含歌词跳句）、音量及播放时钟与后台边车双向同步；③ 纯 Python 标准库守护进程 `unixnu-music-sidecar` 在用户 Aqua 会话下以 `127.0.0.1` + `0600` 随机令牌提供 IPC，通过 CDP WebSocket 操控 `--headless=new` Chrome 的 `MusicKit.getInstance()` 走官方 Widevine L3 CDM 输出 48 kHz CoreAudio 音频，自动继承 `AppleMusicWebApp` 登录态并在未登录时弹出一次性登录窗口。

**Tech Stack:** C (XNU BSD/MAC kernel patch), Objective-C++ (`arm64e-apple-macos27.0`, `AVFoundation`, `CoreMedia`, `objc/runtime`), Python 3 stdlib (`http.server`, `socket`, CDP WebSocket, `unittest`).

---

### Task 1: XNU 定向注入补丁 `macos-music-bridge-inject.patch`

**Files:**
- Create: `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-music-bridge-inject.patch`
- Modify: `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu/series`

- [ ] **Step 1: 在临时 git 目录基于 `$TREE/.cache/xnu-work` 的 `bsd/kern/kern_exec.c` 与 `security/mac_base.c` 制作最小补丁**
  - 在 `kern_exec.c`（`#if XNU_TARGET_OS_OSX`）：检查 `music-bridge` 启动参数（默认 `1`），当 `strcmp(path, "/System/Applications/Music.app/Contents/MacOS/Music") == 0` 且 `/usr/lib/libunixnu_music_bridge.dylib` 为存在的普通文件且环境变量未自带 `DYLD_INSERT_LIBRARIES=` 时，追加 `DYLD_INSERT_LIBRARIES=/usr/lib/libunixnu_music_bridge.dylib`。
  - 在 `security/mac_base.c`（`#if XNU_TARGET_OS_OSX`）：当 `uap->call == 90`、`strcmp(target, "AMFI") == 0`、`error == 0`、`music-bridge != 0`、`csproc_get_platform_binary(p)` 为真且 `csblob_get_identity(csproc_get_blob(p))` 精确等于 `"com.apple.Music"` 时，`copyin` 16 字节请求结构 `{ uint64_t in_flags; user_addr_t out_ptr; }`，读取 `out_ptr` 指向的 `uint64_t flags` 并写回 `flags | 0xbfULL`。
- [ ] **Step 2: 注册到 `patches/xnu/series` 并验证补丁可干净应用且单文件 `arm64e` 内核编译 0 警告通过**

### Task 2: 隐藏 Chrome Widevine L3 边车 `unixnu-music-sidecar` 与单元测试

**Files:**
- Create: `UniXNU/scripts/music-bridge/unixnu_music_sidecar.py`
- Create: `UniXNU/tests/macos/test_music_sidecar.py`

- [ ] **Step 1: 先编写 `test_music_sidecar.py` 覆盖鉴权安全、Mock CDP WebSocket 下的状态机与命令下发、登录态降级/恢复与空闲保活**
- [ ] **Step 2: 实现 `unixnu_music_sidecar.py`（`0600` 令牌校验、拒绝 `Origin` 头、`AppleMusicWebApp` 登录态种子迁移、`--headless=new` CDP WebSocket 客户端、`MusicKit` 控制脚本与一次性可见登录回退）**
- [ ] **Step 3: 运行 `python3 -m unittest UniXNU/tests/macos/test_music_sidecar.py` 确认全部通过**

### Task 3: `arm64e` 注入桥接库 `libunixnu_music_bridge.dylib`、打包集成与主机回归测试

**Files:**
- Create: `UniXNU/scripts/music-bridge/MusicBridge.mm`
- Create: `UniXNU/scripts/music-bridge/build.py`
- Modify: `UniXNU/scripts/build-boot-runtime.py`
- Create: `UniXNU/tests/macos/test_music_bridge.py`
- Create: `scripts/tablet-restore-stock-music-dock.sh`

- [ ] **Step 1: 先编写 `test_music_bridge.py`（编译主机测试可执行程序与 `arm64e` 产物，构造 Mock `ITMPAVItem` / `ITAVAsset` + 真实 `AVQueuePlayer` + Mock Sidecar HTTP 服务，覆盖加密曲目静音替换、本地文件旁路、播放/暂停/Seek/音量同步与缓冲时钟对齐）**
- [ ] **Step 2: 实现 `MusicBridge.mm` 与 `scripts/music-bridge/build.py`（产出 4K 页签名的 `lib/libunixnu_music_bridge.dylib`、`bin/unixnu-music-sidecar` 与 `Library/LaunchAgents/org.unixnu.music-sidecar.plist`）并接入 `build-boot-runtime.py`**
- [ ] **Step 3: 编写 `scripts/tablet-restore-stock-music-dock.sh`（将 Dock 图标切回 `/System/Applications/Music.app`，保留 `~/Applications/Apple Music.app` 备选）**
- [ ] **Step 4: 运行 `test_music_bridge.py`、`test_music_sidecar.py`、`tests/build`、`tests/macos`、`check-unixnu.py` 全部通过并分仓提交**

### Task 4: 全量改动独立代码审查与问题修复

**Files:**
- Create: `docs/reviews/2026-11-27-cd46-full-review.md`

- [ ] **Step 1: 使用只读子代理（`research`）独立审查本轮全部提交（`AdrenoMetal` P4/P5、`UniXNU-sheng` 4 处修复、`UniXNU` 方案 2 三个模块与根仓脚本）**
- [ ] **Step 2: 逐条核实审查发现的问题，修复全部真实缺陷，重跑受影响测试并落盘审查报告与修复提交**

### Task 5: 重新编译 `cd46` 内核、载荷与 v4 启动镜像并完成闭环核验

**Files:**
- Modify: `docs/issues/2026-11-27-issue-tracker.md`
- Modify: `HANDOFF.md`

- [ ] **Step 1: 将 OS 镜像只读挂载至系统盘临时目录，运行 `./unixnu build kernel payload --os macos-27 --data-ramdisk ...`，完成后立即卸载 OS 镜像**
- [ ] **Step 2: 检查构建日志零错误、核对 XNU `__TEXT` 余量、备份 `kernel.macho.cd46-<hash>` 与 `payload.cd46-base.img`、制作 `boot-v4-payload.bigwin-cd46-oc.img` 及溯源 `cd46.json` / `cd46-images.json`**
- [ ] **Step 3: 运行 `bootimg-contents.py --payload`、`test_text_fixup.py`、`local-tools/tests`、`tests/build`、`tests/macos`、`check-unixnu.py`、`porting-record.py` 全量校验，更新 `issue-tracker.md` 与 `HANDOFF.md` 并提交**
