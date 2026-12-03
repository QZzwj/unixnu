# Handoff：小米平板 6S Pro（sheng）上的 macOS 27.3

更新时间：2026-12-03 16:52

目标：用 UniXNU 给小米平板 6S Pro（代号 `sheng`，SM8550，**本机 12 GiB 内存**）构建 macOS 27.3（profile `macos-27.3-26C5035r`），用 `fastboot boot` 启动，逐项修到能日常用。

> **2026-12-03 13:3x 本地工作环境精简完成**：原 941 KB（3,386 行）完整历史记录已原文无损归档至 [`docs/archive/HANDOFF-2026-11-17-to-12-02.md`](docs/archive/HANDOFF-2026-11-17-to-12-02.md)。`NativeMetal-integration/` 已整合回单一目录 `NativeMetal/`（`local/integration-20261202-2077 @ 41c99ed`），85 个历史 worktree 与 89 个已失效本地分支已清理（零提交丢失），内置 SSD 与外置卷 `/Volumes/UniXNUBuild` 遗留 `m2v` 产物与旧镜像已释放，同时完整保留 `NativeMetal`/XNU 增量构建能力、所有本机固件/策略/密钥与最近里程碑启动镜像。

---

## 当前状态与最近里程碑

### 1. 最新构建：`cd88-airplay-lockscreen`（2026-12-03 16:40 构建，**Not run on hardware**，离线全量审计通过）
- **镜像**：`UniXNU/out/flash/boot-v4-payload.bigwin-cd88-airplay-lockscreen.img`（`210,915,328` B，SHA-256 `57ee69c0b218f73f2fbc2132370896e43e52f8823bd23c44884eab664244a65c`；载荷 SHA-256 `5222242983c82609f18edc058cd40108ec6dcf14b09bfd78866e5d6c9382bc94`；溯源 `UniXNU/out/provenance/cd88-airplay-lockscreen.json`）
- **针对 `cd87b` 实机问题完成的修复（均查过上游 `UniXNU/NativeMetal` `main`/`feat/a740-bringup`/`2077` 与 `gh search prs --owner UniXNU`，无现成修复）**：
  - **原厂壁纸+大时钟锁屏恢复（`UniXNU-sheng @ 1a084d0`）**：`scripts/fp/bootstrap.sh` 与 `FingerprintLoginPolicy.swift` 默认在开机调用 `sheng-fp-login-policy --disable` 保持原厂 `system.login.screensaver`（`["use-login-window-ui"]`），仅当显式创建 `/var/db/sheng-fp/screensaver_enabled` 且不存在 `lockscreen_disabled` 时才切换 `SecurityAgent` 指纹规则（`sudo` PAM 与 `Xiaomi Fingerprint.app` 保持不变）。主机检查全绿（`check-fingerprint-{app,db,host}.py`、`swiftc -typecheck`）。
  - **AirPlay `VideoProcessing` 着色器编译修复（`NativeMetal @ ba4688d`）**：在 `air-to-nir` 降低 `air.abs_diff.{s,u}.*` 与 `quadgroup` 入口系统值（`air.thread_index_in_quadgroup` / `quadgroup_index_in_threadgroup` / `threads_per_quadgroup` / `quadgroups_per_threadgroup`）；主机 ASan/UBSan `-Werror` 编译 `nm_air_precompile` 对 `VideoProcessing.framework/Resources/default.metallib` 实测 **11/11 PASS**（此前 4/11，产出 `31,744 B` A740 IR3）。
  - **AirPlay 屏幕镜像 `WindowServer` `SIGABRT` 修复（`NativeMetal @ 41c99ed`）**：根因为 `WindowServer` 对同一 `2252×1440` 虚拟屏 `IOSurface` 并发持有 Active RO（`aliasClass=7`）并请求 RW 渲染目标（`aliasClass=4`），触发 `NativeAdrenoVm` `BO_MAP kIOReturnBadArgument (-536870206)` 使 `newTextureWithDescriptor:iosurface:plane:` 返回 `nil`，最终命中 `SLCADisplay::present_iosurface` 断言 `src_texture != nil && dst_texture != nil`。恢复 `_rwSeenIoSurfaceIds` 标记、跳过其 5 s RO 空闲 LRU，并在并发 Active RO↔RW 别名冲突时透明回退至 `#510` 独立 RW shadow 缓冲。主机 ObjC++ 运行时测试（含新增回归 `test_iosurface_active_ro_then_rw_shadow_fallback`）全绿。
- **离线审计（PASS）**：复用 `10.32 GiB` UEFI `boot-bigwin-m60-12g-v2.img`（`ede749b4…`）；`boot-args` 长度 `947 / 1000 B`；`NGPUADD2`（401 项）确认含新版 `fingerprint/bootstrap.sh`（`screensaver_enabled=True --disable=True`）及全部 **18/18** addon Mach-O CDHash（含 `NativeAdrenoMetal` `e41f92ad…`、`libunixnu_ids_compat.dylib` `2535cef4…`、`libunixnu_music_bridge.dylib` `32f02dc0…`）均在 `kernel.macho.trustcache` 内（`missing=0`）；OS DMG 已卸载。待用户同意后上板验证（并核实 `AVConference -12915` 是否随 `TransitionDetection*` 修复一并消失）。

### 2. 上一实机验证里程碑：`cd87b-ids-airplay`（2026-12-03 15:39 构建，**On hardware 实机验收完成**，`bootsessionuuid=D99B8920-1246-4518-B7CE-89FA5BB9C538`）
- **镜像**：`UniXNU/out/flash/boot-v4-payload.bigwin-cd87b-ids-airplay.img`（`210,915,328` B，SHA-256 `53ff7b8c5e6a84fbc820e99525e4eedca88567b06853878ec3b897b79a84b474`；溯源 `UniXNU/out/provenance/cd87b-ids-airplay.json`）
- **实机验证成果（`hw.memsize=10.32 GiB`，零 `identityservicesd` 崩溃）**：
  - **`IOPlatformSerialNumber` PASS**：`UniXNU-sheng @ 3c0457b` 将 `sheng_fp_public_serial` 移至 `preemption_enabled()` 前，实机 `ioreg` 成功发布 10 位 Apple 随机格式序列号，且 `product-id` 保持严格隔离。
  - **APNS 推送证书与 32 B Token PASS**：`apsd` 通过 `albert.apple.com` 签发新推送证书（`successfully provisioned new cert`）并拿到有效 32 B Push Token，彻底消除 `"unknown"` 拒签。
  - **`identityservicesd` 软 P-256 + PQ3 Kyber-1024 + AuthKit 认证 PASS**：`UniXNU @ e4f613e` 加载 `/usr/lib/libunixnu_ids_compat.dylib`（`2535cef4…`）零崩溃，完成 `ngm_public_identity` 生成与 `Successfully synced KVS with trusted devices`；`VCProfileService` `authenticateDS`（签发真实 `Auth Cert` + `Account Key`）与 `idsGetHandles`（HTTP 200 `status=0`）全过。
  - **AirPlay 发现与会话建立 PASS**：`vmm_hide_hits=171`，`AirPlayXPCHelper` 通过 BLE + Bonjour 发现局域网 Mac，`rapportd` 建立同账号 Companion Link，且发起屏幕镜像时已建立 `APSenderSessionAirPlay` + `APEndpointStreamScreenUDP` 并以 ~58 FPS 编码。
- **实机定位到的 3 项下一阶段精确卡点**：
  1. **iMessage 最后一关 `TDIdentityService.woa/wa/register` 返回 `status = 6001`（`ServerRegistrationUnsupported`，`SED:...:VEN-PROD:...:EM`）**：客户端认证/Push/NGM/Kyber 均已通过，服务端在 `register` 阶段拒签（需核实 `validation-data` / `NAC` / `Absinthe` 与 `MLB`/`ROM` 硬件标识，对应 Phase B `libCoreFP.so` 纯 `arm64` Helper）。
  2. **屏幕镜像投屏瞬间 `WindowServer` 崩溃**：
     - 崩溃栈：`SkyLight PresentationDisplay::SetDisplay` → `UtilityDisplayController::clear_to_black()` → `WS::Displays::SLCADisplay::present_iosurface(__IOSurface*, bool)` → `__assert_rtn`（`SIGABRT`）；
     - 伴随 `AirPlayXPCHelper` 报错：`VideoProcessing` 在 `NativeAdrenoMetalV2` 编译 `TransitionDetectionSIMD`/`TransitionDetectionUnorm` 返回 `Code=-5`、以及 `AVConference` `encoder callback error -12915`（`kVTVideoEncoderMalfunctionErr`）。
  3. **锁屏显示为黑底 `SecurityAgent` 弹窗而非壁纸锁屏**：已定位为 [FingerprintLoginPolicy.swift](UniXNU-sheng/scripts/fp/FingerprintLoginPolicy.swift) 将 `authorizationdb` `system.login.screensaver` 从原厂 `["use-login-window-ui"]` 改写为自定义 `k-of-n` 规则所致（运行 `sudo /Library/PrivilegedHelperTools/org.unixnu.sheng-fingerprint/runtime/sheng-fp-login-policy --disable` 可立即恢复原厂壁纸锁屏；建议后续仅在用户明确启用锁屏指纹时再改写，或保留 `use-login-window-ui`）。
  4. **其他观察**：AirDrop 双向搜不到设备符合 Phase C（无 `awdl0` 且 `wifip2pd` 禁用）预期；另记唤醒/解锁后 5 GHz Wi-Fi 曾出现回连失败需手动重连。
- **设计计划与主机/离线审计**：[`docs/superpowers/plans/2026-12-03-imessage-fairplay-continuity-plan.md`](docs/superpowers/plans/2026-12-03-imessage-fairplay-continuity-plan.md)；主机 ASan/UBSan 全部通过，离线审计 18/18 addon CDHash 均在 trustcache（`missing=0`）。

### 2. `cd86b-lockscreen`（2026-12-03 13:26 构建，13:33 已上板运行）
- **镜像**：`UniXNU/out/flash/boot-v4-payload.bigwin-cd86b-lockscreen.img`（`210,915,328` B，SHA-256 `6fca0740e8f61256761811bbf6dfe44f4f2f7498f5b0b13230bae5fc4fdec9d3`；溯源 `UniXNU/out/provenance/cd86b-lockscreen.json`）
- **修复内容（针对 `cd86-features` 实机“电源键单击黑屏唤醒后未进锁屏登录页”）**：
  - `UniXNU/drivers/AppleKeyStoreState` `9de5dbd`（`main`）：macOS 下为 `selector 8/32` 增加轻量软件锁屏锁存位 `gSoftDeviceLocked`（`aks-screen-lock=0|1` 可控，iPadOS 零变更），锁存期间空密码 `selector 9` 返回 `kIOReturnNotPermitted`（`0xe00002e2` → `MKB -2`），使 `loginwindow` 进入锁屏密码页，非空密码解锁清零。
  - `UniXNU-sheng` `142e9b3`（`KeyStoreProbe.cpp` 暴露 `aks-screen-lock` 覆盖）+ `f2846df`（`FingerprintAuthorization.c` / `sheng-fp-cli.c` 在 0 指纹录入时 `< 1 ms` 立即回退密码登录页，已录入时等待收紧至 `8000 ms` / 子进程上限 `12 s`）。
- **离线验证（PASS）**：全部主机 ASan/UBSan `-Werror` 测试全过；复用 `10.32 GiB` UEFI `boot-bigwin-m60-12g-v2.img`（`472370e2…`），新 `kernel.macho`（`87afa8f1…`）、`payload.img`（`ee5d0f50…`），`args=884 B / 1000 B`，17/17 addon Mach-O CDHash（含 `NativeAdrenoMetal` `169078a9…`、`ShengFingerprint.bundle`、`sheng-fp-cli`）全在 `kernel.macho.trustcache` 内。

### 3. `cd86-features`（2026-12-03，On hardware）
- **镜像**：`UniXNU/out/flash/boot-v4-payload.bigwin-cd86-features.img`（SHA-256 `294a36e124e065cea4135802aa4820d533b0aa8d2f53b921e1577cd950b0646d`）
- **实机验收结果（`bootsessionuuid=0208846D-834A-49C5-B68F-B879C5269016`，`hw.memsize=10.32 GiB`，0 新崩溃）**：
  - **睡眠/唤醒 PASS**：`[sleep] stage=2 sleeps=1 pwr=1 will=2 woke=2 btn_stage=3`，`Software Sleep` 6 s 后电源键干净唤醒，Wi-Fi/SSH/BT 存活；`gpu-dcvs-max-c` 默认抬至 `95 °C`（`90–95 °C` 平滑带）。
  - **指纹硬件 & QSEE TA PASS**：`kern.unixnu_fingerprint` `stage=4 powered=1 qsee=7 ta=0x4 fw=2232408 qerr=0 err=0`（已从官方 `OS3.0.305.0.WNXMIXM` 提取并校验 `fpcsheng.mbn` + `keymint.mbn` 至 `.cache/firmware/qcom/sm8550/sheng/`，共享 QTEE RPMB listener `0x2000`），`sheng-fp-manager --daemon` 在线，`/Applications/Xiaomi Fingerprint.app` 已发布，待实测录入与解锁。
  - **触控笔 PASS**：`ShengBattery` 磁吸检测并充电，`Xiaomi Focus Pen`（`0x22:0x4d80`）蓝牙直连，`[pen] 0x1d=3362 dec=509` + `kern.unixnu_pen_ble_state` 实收 765 帧压感。

### 4. `cd85-sched-perf`（2026-12-03，On hardware 验收全绿）
- **镜像**：`UniXNU/out/flash/boot-v4-payload.bigwin-cd85-sched-perf.img`（SHA-256 `5a6e833c76ba9f687b21431015932a6a8ddb9d2e672f76f29a652b75926b8d8c`）
- **实机收益**：参考 `breezeczz/UniXNU-caihong` 合入 SM8550 CPU/GPU 调度与 DVFS 优化（`ACV BIT(3)`、E 核跨簇分担、显示等待唤醒 GPU DCVS）；`8T` 多核扩展 **`+17.1%`**（`10,846 → 12,699 Mops`）；Cyberpunk 2077 `1524×1016 FSR2 Performance` 均帧 `8.56 FPS`（P99 `211.8 → 197.1 ms`，最大单帧卡顿缩短 `6.9×`）、`1280×854` 1% Low `+16.0%`、720p（`1024×768`）均帧 **`10.57 FPS`**。

### 5. `cd84-2077`（2026-12-03，On hardware 兜底稳定基线）
- **镜像**：`UniXNU/out/flash/boot-v4-payload.bigwin-cd84-2077.img`（SHA-256 `8ba05f97cf9e94a46993e12871f7b72049374f41eee91f6422989ce734eaf7f1`）
- **核心里程碑**：`hw.memsize=10.32 GiB`（继承 `cd83c-m60-12g` Tier 2 内存解锁：`DarwinBoot` `2f804f7` + `uefi-sheng` `1f116c58`）；`NativeMetal` `20258a0`（基于 `upstream/2077` + 5 项 A740/CP2077 修复，对应 `NativeMetal#64`）与 `Adreno740` `95f6fa7`（`snapshot()` 限幅 16K dwords / 50 ms，对应 `Adreno740#34`）彻底根治切分辨率 221 s 卡死（第 17 条关闭）与 2077 纯白过曝（第 18 条主问题关闭，`FSR2 Performance` 100% 干净且较原生提速 +66%）。

---

## 本地保留的启动镜像与构建产物

| 类别 | 路径 | 保留内容 |
|---|---|---|
| v4 启动镜像（内置 SSD） | `UniXNU/out/flash/` | `cd88-airplay-lockscreen`（未上板）、`cd87b-ids-airplay`、`cd87-ids-airplay`、`cd86b-lockscreen`、`cd86-features`、`cd85-sched-perf`、`cd84-2077` |
| 实机取证日志（内置 SSD） | `UniXNU/out/boot-logs/` | `cd83b-*`、`cd83c-*`、`cd84-*`（近期 2077 与内存取证） |
| 溯源与构建日志（内置 SSD） | `UniXNU/out/{provenance,build-logs,nm-perf,ssh}/` | 全量 JSON 溯源、构建日志、性能报告、平板 SSH 密钥（`0700`/`0600`） |
| 外置载荷（`/Volumes/UniXNUBuild`） | `.../sheng_macos/payload/` | `payload.img`、`payload.json`、`payload.cd85-sched-perf.{img,json}`、`payload.cd84-2077.img` |
| 外置内核（`/Volumes/UniXNUBuild`） | `.../sheng_macos/kernel/` | `kernel.{macho,json,map.json}`、`kernel.macho.cd83-ba8220ff` |
| 外置 UEFI 固件（`/Volumes/UniXNUBuild`） | `.../sheng_macos/boot/` | `10.32 GiB` 验证版 `SILICIUM_UEFI.m60-12g-v2.fd` + `boot-bigwin-m60-12g-v2.img` + `boot.json`；兜底基线 `SILICIUM_UEFI.f7dff3b5.fd` + `boot-bigwin.img` |
| 增量构建缓存 | 内置 `UniXNU/{build,.cache}` + 外置 `.../sheng_macos/tree/` | `NativeMetal` 必需的 `mesa-work` / `mesa-tu-macos27` / `mesa-compiler-host` / `native-metal-air-seed-macos27` / `native-metal-v2-work` 与 `tree/build/xnu`（所有 `m2v` 遗留产物已移除） |
| 大体积基础输入（外置） | `/Volumes/UniXNUBuild/unixnu-out/{ipsw,feeds}`、`/Volumes/UniXNUBuild/rom/` | macOS 27.3 IPSW（29 GB）、源码 feeds（727 MB）、官方 `OS3.0.305.0.WNXMIXM` 线刷包（7.1 GB） |

---

## 仓库、分支与 Open PR 现状

### 6 个独立仓库（工作区根 `.` 位于 `main`）

| 目录 | 活跃分支 | 当前提交 | 说明 |
|---|---|---|---|
| `UniXNU/` | `main` | `e4f613e` | 含 `Adreno740` `95f6fa7`、`GopFramebuffer` `d6ffddf`、`DarwinBoot` `2f804f7`、`AppleKeyStoreState` `9de5dbd`（已对齐）等子模块 |
| `UniXNU-sheng/` | `main` | `1a084d0` | 含 `Ath12kWifi` `85eeb06`、`ShengNovatekTouch` `c5987b8`、`ShengHidInput` `e877b61`；**工作区有 9 个未提交的本机根卷策略文件（绝不提交）** |
| `UniXNU-sm8550-common/` | `main` | `2dc650c` | 与上游一致（0/0） |
| `uefi-sheng/` | `sheng` | `1f116c58` | 含 12 GiB ABL 动态内存图与 9 GiB 窗口上限，53 个子模块对齐 |
| `NativeMetal/` | `local/integration-20261202-2077` | `41c99ed` | 基于 `upstream/2077` 叠 A740/CP2077 + AirPlay `air.abs_diff`/quadgroup/RO↔RW shadow fallback 修复；`./unixnu` 默认直接读取 `../NativeMetal` |
| `LLM-Docs/` | `main` | `7c08b71` | 保持零本地提交；提文档 PR 在临时工作树 `LLM-Docs-pr-<主题>` 做 |

### 仍处于 Open 状态的上游 PR（共 10 个，改/推/留言前先问用户）

| 仓库 | PR | 分支 | 主题 |
|---|---|---|---|
| `UniXNU/NativeMetal` | `#64` | `pr/2077-a740-cp2077-stability-perf` | A740 & CP2077 fixes on `2077`（`20258a0`） |
| `UniXNU/Adreno740` | `#34` | `fix/bounded-snapshot-scan` | 限幅 `snapshot()` IB 扫描 16K dwords / 50 ms + $O(S+N)$ `peekWords` |
| `UniXNU/Adreno740` | `#33` | `feat/submit-manifest-flex` | Method 21 变长提交清单 |
| `UniXNU/LLM-Docs` | `#8` | `docs/native-metal-desktop-fixes-2026-12-01` | NativeMetal `#61–#64`、`Adreno740#33–#34` 与 macOS 27.3 实机验证记录 |
| `UniXNU/UniXNU` | `#334` | `feat/macos-music-bridge` | Music.app 进程内 Widevine EME+MSE 播放桥接 |
| `UniXNU/UniXNU-sheng` | `#130` | `feat/wifi-log-export` | `kern.unixnu_wifi_log` 导出 Wi-Fi 最近 512 行日志 |
| `UniXNU/UniXNU-sheng` | `#109`–`#112` | 旧历史分支 | 早期历史改写前所开旧 PR（待核对：已入上游的关掉，未入的重开） |

---

## 接手时先做 & 日常运行速查

1. 读本文件与 [`CLAUDE.md`](CLAUDE.md)。
2. 如需构建，确认外置稀疏盘已挂在 `/Volumes/UniXNUBuild`（否则关沙箱执行 `hdiutil attach /Volumes/12873/UniXNU-build.sparsebundle`）；构建 `payload` 前需将 OS 镜像只读挂到**系统盘上的空目录**（不要挂在外置盘里，会 `Permission denied`）：
   ```bash
   hdiutil attach -readonly -nobrowse -mountpoint /tmp/unixnu-os-26C5035r /Volumes/UniXNUBuild/unixnu-out/ipsw/26C5035r/141-22233-021.dmg
   ```
   构建完毕后务必 `hdiutil detach`。
3. 环境自检：`./scripts/check-env.sh` 应全绿并输出 `Environment is complete.`；`NativeMetal` 自检：`python3 UniXNU/scripts/build-native-metal-plugin.py --check-env`。
4. **无 `sudo` 完整构建**（在 `UniXNU/` 下运行，指定 `NATIVE_METAL_DIR` 指向工作区根 `NativeMetal`，避免在 `tree/` 内查找父目录失败）：
   ```bash
   NATIVE_METAL_DIR="$PWD/../NativeMetal" ./unixnu build kernel payload --os macos-27 --data-ramdisk /Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/runtime/data.dbr
   ```
5. **平板安全红线**：往平板发任何东西（含 `fastboot boot`）前必须获用户当次同意；仅用槽位 `a`，`slot-retry-count:a <= 4` 时用 `fastboot set_active a` 补回；绝不擅自 `fastboot flash userdata`。

---

## 本机专属层（绝不提 PR、绝不入公开仓库）

- **12 GiB 配置与 9 GiB 窗口**：`UniXNU-sheng/board.toml` 12 GiB 设置、`uefi-sheng` 9 GiB 窗口上限、`UniXNU/local-tools/` 本机打包/审计工具。
- **本机未跟踪输入**：`UniXNU/unixnu.local.toml`（含芯片号）、`UniXNU/out/ssh/`、`UniXNU-sheng/scripts/policies/macos-27.3-26C5035r/` 下 9 个改过的本机根卷策略文件（与平板系统盘匹配，**绝不提交**）、`UniXNU-sheng/firmware/wcn7850/`、`UniXNU-sheng/.cache/firmware/`（2,010 个文件，含 `devauth.mbn`/`fpcsheng.mbn`/`keymint.mbn`）、`uefi-sheng/Binaries/sheng/`。

---

## 仍未关闭的事项与后续路线图

1. **`cd87-ids-airplay` 实机验收（获用户同意后 `fastboot boot`）**：
   - 核验 `ioreg -d2 -c IOPlatformExpertDevice` 暴露 10 位 `IOPlatformSerialNumber`（且 `Photos.app` 不因 XDR 崩溃）；`apsd` 拿到非空 APNS 推送 Token；`identityservicesd` 加载 `libunixnu_ids_compat.dylib` 并成功登录 iMessage，随后开启“iCloud 云盘中的信息”拉取历史会话。
   - 核验控制中心「屏幕镜像」能否通过局域网 `en0` 投屏至局域网 Mac。
   - 同步回归 `cd86b` 锁屏密码页、指纹与触控笔，以及 `Music.app` 播放桥接。
2. **Phase B（软 FairPlay `libCoreFP.so` 纯 `arm64` Helper）与 Phase C（AirDrop `awdl0` / iPhone 镜像）**：
   - 完整架构、触发条件与里程碑见 [`docs/superpowers/plans/2026-12-03-imessage-fairplay-continuity-plan.md`](docs/superpowers/plans/2026-12-03-imessage-fairplay-continuity-plan.md)。
   - 若 `cd87` 实机 `identityservicesd` 在拿到 push token 与 `ngmIdentity` 后仍卡在用户态 `Absinthe`/`NAC`，或需以原生 FPS 替换 `Music.app` 无头 Chrome 方案 / 解锁 AirPlay 2 SAP，即启动 Phase B（独立纯 `arm64` ELF loader 进程，用户本地提供 APK 提取 `.so`，不入库）。
   - AirDrop 的 BLE 扫描/广播与 `sharingd` QUIC 监听已就绪（约 80%），剩余核心工程为 `Ath12kWifi`（WCN7850）多 VDEV + 信道切换 + 软 `awdl0` 并解禁 `wifip2pd`；iPhone 镜像依赖 Phase A（IDS/Rapport）+ Phase C（`awdl0`）。
3. **Phase 4（前后置摄像头）**：已查上游 `UniXNU/*`、`CrossDarwin/*`、`rponeawa/*` 均无 SM8550 CSI/Spectra 驱动，路线图见 [`docs/superpowers/plans/2026-12-03-cd86-sleep-fingerprint-pen-camera-roadmap.md`](docs/superpowers/plans/2026-12-03-cd86-sleep-fingerprint-pen-camera-roadmap.md)（`M4.1 → M4.5`）。
4. **第 18 条低优先级遗留**：Cyberpunk 2077 开启 `MTLFXTemporalScaler` 时存在细密 `8×8` 砖纹（推荐使用 `FSR2 Performance`，已 100% 干净且更快）；详报见 [`docs/issues/2026-12-02-cp2077-overexposed-rendering-and-upstream-diff.md`](docs/issues/2026-12-02-cp2077-overexposed-rendering-and-upstream-diff.md)。
5. **第 16 条方向 B（长期架构备选）**：App Store 已装软件状态识别已通过方向 A（`appstoreagent` 8B fixup，`cd81r+` 实机关闭）解决；方向 B（VFS 虚拟卷组 60-bit inode 前缀根治）架构设计已落盘 [`docs/superpowers/specs/2026-12-02-vfs-volume-group-root-data-design.md`](docs/superpowers/specs/2026-12-02-vfs-volume-group-root-data-design.md)，暂不实施。
6. **早期未关问题与硬件边界**：
   - **终端安装 Command Line Tools**：`/Library/Apple` 只读链接问题，平板修复脚本 [`scripts/tablet-fix-library-apple.sh`](scripts/tablet-fix-library-apple.sh) 与计划 [`docs/superpowers/plans/2026-11-26-command-line-tools-install.md`](docs/superpowers/plans/2026-11-26-command-line-tools-install.md)（待实机在放开 SIP 维护镜像下执行）。
   - **iCloud 钥匙串 & 原生 FairPlay**：用户已验证主账户 iCloud 钥匙串密码本可正常同步（`imagent` `IMCloudKitAccountStatusKey=4`、`CloudKitEligibleToToggleMiCSwitch=1`）；原生 FairPlay Streaming 暂由 `Music.app` 进程内 Widevine EME+MSE 桥接（`UniXNU#334`）覆盖，后续由 Phase B `libCoreFP.so` 方案演进替换。
   - 其余早期问题与实测记录见 [`docs/issues/2026-11-27-issue-tracker.md`](docs/issues/2026-11-27-issue-tracker.md) 与历史归档。

---

## 历史归档在哪

| 内容 | 位置 |
|---|---|
| 本工作区 `2026-11-17` 至 `2026-12-03 13:3x`（`cd17`–`cd86b`）完整现场记录（3,386 行） | [`docs/archive/HANDOFF-2026-11-17-to-12-02.md`](docs/archive/HANDOFF-2026-11-17-to-12-02.md) |
| 各阶段设计文档与实施计划 | `docs/superpowers/specs/`、`docs/superpowers/plans/`、`docs/issues/` |
| 构建溯源 JSON（`cd17`–`cd86b`） | `UniXNU/out/provenance/` |
| 更早期的旧工作区现场记录（11-13 至 11-17，3,140 行） | `git -C UniXNU show origin/local/on-main-20261117:HANDOFF.md` |
| 不进仓库的离线归档与平板救砖镜像（`boot-v4-flash.prev.img`、`userdata-root.sparse.img` 等） | `/Volumes/12873/UniXNU-archive-20261117/`（内含 `README.md` 清单） |
