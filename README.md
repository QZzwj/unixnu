# unixnu-huanmeng

在**小米平板 6S Pro**（代号 `sheng`，Qualcomm Snapdragon 8 Gen 2 / **SM8550**，**12 GiB DRAM**）上，基于 [UniXNU](https://github.com/UniXNU/UniXNU) 与 [NativeMetal](https://github.com/UniXNU/NativeMetal) 构建、启动并持续推进 **macOS 27.3（`26C5035r`）日常可用化** 的个人开发工作区与多仓库进度总控库。

> 本仓库本身维护工作区层（项目总览、实机交接记录 [`HANDOFF.md`](HANDOFF.md)、开发协作规范 [`CLAUDE.md`](CLAUDE.md)、各阶段架构设计与问题追踪 `docs/`、构建与诊断脚本 `scripts/` 以及多仓精确锁版本清单 [`manifest/repos-sync.json`](manifest/repos-sync.json)）。所有底层内核、固件、驱动与 GPU 代码仓均保留各自的完整 Git 历史，并全量同步至 [`zus12873`](https://github.com/zus12873) 名下对应 fork 的独立同步分支 `huanmeng/sync-20261203`（不改写各 fork 默认分支，以保持上游 rebase 与 PR 工作流干净）。

---

## 这个项目在做什么

本项目围绕 **“让非苹果 ARM64 旗舰平板真正跑起并日常使用桌面版 macOS 27.3”** 展开，覆盖从 UEFI 引导、内存解锁、原生 GPU 图形栈、CPU/GPU 调度温控，到外设驱动与苹果生态服务适配的完整链路：

1. **突破内存与引导上限（10.32 GiB 可用内存）**：适配 12 GiB 机型的 ABL 动态内存图与 `DarwinBoot` 9 GiB 内存窗口重定位恢复，使系统稳定拥有 **10.32 GiB** 可用物理内存，能够承载大型桌面应用与 3A 游戏。
2. **Adreno 740 原生 Metal 图形栈（`NativeMetal`）与桌面/3A 实机调优**：以 `NativeMetal`（基于 `upstream/2077`）作为 macOS 27.3 默认 GPU 后端，修复 Tier-2 Argument Buffer、FP16 偏导数精度、SYSMEM/GMEM 自适应路由、单平面深度/模板 blit 与 GPU 挂死快照扫描上限，解决桌面渲染异常与《赛博朋克 2077》切分辨率卡死及过曝问题（720p 均帧 **10.57 FPS**，`1524×1016` FSR2 Performance **8.56 FPS**）。
3. **SM8550 CPU/GPU 调度、DVFS 与热控调优**：引入 ACV BCM 性能模式、LMh 感知的 CPUFreq 策略、外设中断 P 核亲和化、显示等待唤醒 GPU DCVS 及 `90–95 °C` GPU 温控平滑带，多核吞吐提升 **+17.1%**。
4. **平板完整外设与电源体验**：打通 WCN7850 Wi-Fi 7（WPA2/WPA3-SAE）、蓝牙、ADSP/CS35L43 音频与麦克风采集、Novatek 触控与触控板手势、**小米焦点触控笔 / 小米触控笔 2 代**（磁吸充电 + BLE 直连压感）、**FPC1020 指纹传感器 + QSEE TA + 共享 UFS RPMB**，以及 **平台休眠/电源键唤醒与锁屏登录页**。
5. **macOS 生态服务兼容**：修复 App Store 已装应用状态识别（`appstoreagent`）、实现 Apple Music 进程内 C++ Widevine EME+MSE 播放桥接（`UniXNU#334`），并正在推进 **iMessage / APNS / AirPlay**（`cd87-ids-airplay`）、软件 FairPlay、AirDrop（`awdl0`）及前后置摄像头路线图。

---

## 系统架构与多仓拓扑

```mermaid
flowchart TD
    W["zus12873/unixnu-huanmeng\n(工作区总控：README / HANDOFF / docs / scripts / manifest)"]
    W --> U["UniXNU\n核心构建 / macOS 27.3 profile / addon 打包"]
    W --> S["UniXNU-sheng\nsheng 板级外设 / 电源 / 音频 / 指纹 / 触控笔 / 温控"]
    W --> C["UniXNU-sm8550-common\nSM8550 通用 SoC 定义"]
    W --> F["uefi-sheng\nMu-Silicium UEFI (12 GiB ABL 动态内存图)"]
    W --> N["NativeMetal\nAdreno 740 原生 Metal 驱动栈 (2077 + A740 修复)"]
    W --> D["LLM-Docs\n跨会话技术文档镜像"]

    U --> U1["drivers/Adreno740 · AdrenoMetal · GopFramebuffer"]
    U --> U2["drivers/DarwinBoot · ArmCpu · AppleKeyStoreState · SoftwareAES"]
    U --> U3["kits/XnuPrelink"]
    S --> S1["drivers/Ath12kWifi · ShengHidInput · ShengNovatekTouch · ShengUfs"]
```

---

## 当前适配状态（截至 2026-12-03，`cd87-ids-airplay`）

严格区分 **实机已验证（On Hardware）**、**已完成主机测试与离线审计但尚未上机（Not Run on Hardware）** 与 **规划中（Roadmap）**：

| 子系统 | 当前状态 | 关键成果与实测数据 |
|---|---|---|
| **引导与大内存** | 实机已验证（`cd83c+`） | `uefi-sheng` 12 GiB 动态 ABL 内存图 + `DarwinBoot` 9 GiB 窗口与 HOB 恢复，`hw.memsize = 10.32 GiB`，`vm.cs_native4k_stats` 零错误 |
| **GPU（NativeMetal / A740）** | 实机已验证（`cd84` / `cd85`） | 默认 `gpu_backend = "native"`；修复 CP2077 切分辨率 221 s 卡死与过曝；`1524×1016` FSR2 Performance `8.56 FPS`，720p（`1024×768`）`10.57 FPS` |
| **CPU/GPU 调度与温控** | 实机已验证（`cd85` / `cd86`） | SM8550 ACV BCM + LMh CPUFreq + P 核 SPI 路由 + 显示等待唤醒 GPU DCVS；`8T` 多核 `+17.1%`，GPU 温控平滑带 `90–95 °C` |
| **平台休眠与电源键唤醒** | 实机已验证（`cd86`） | `platform-sleep=1` 平台 WFI 休眠与电源键唤醒（`sleeps=1 pwr=1`），休眠期间静默板级调频线程，Wi-Fi/BT/SSH 唤醒存活 |
| **休眠唤醒进锁屏登录页** | 已构建并主机测试（`cd87` 待上机） | `AppleKeyStoreState` `9de5dbd` 新增 macOS 软锁屏锁存（`sel 8/32` → `sel 9` 空口令返回 `0xe00002e2`），并在 `UniXNU` `37dd0af` 对齐子模块指针；0 指纹时 `< 1 ms` 快速回退密码登录页 |
| **指纹硬件与认证** | 硬件/守护进程已验证（`cd86`），录入解锁待实测 | FPC1020 上电、QSEE TA 加载与 UFS 共享 RPMB listener 就绪（`stage=4 qsee=7 ta=0x4 err=0`），`sheng-fp-manager` 与 `/Applications/Xiaomi Fingerprint.app` 已部署 |
| **触控与触控笔** | 实机已验证（`cd86`） | Novatek 触控抗共模干扰、键盘盖触控板模拟；**小米焦点触控笔 / 小米触控笔 2 代** 磁吸充电 + BLE 直连，实收 765+ 帧压感数据 |
| **Wi-Fi / 蓝牙 / 音频** | 实机已验证 | Qualcomm WCN7850 Wi-Fi 7（WPA2/WPA3-SAE、64 扫描频点、`kern.unixnu_wifi_log`）、蓝牙、ADSP/CS35L43 Mode A 扬声器与麦克风采集 |
| **App Store & Apple Music** | 实机已验证 | `appstoreagent` 8B fixup 解决已装软件状态识别；Apple Music 通过进程内 C++ Widevine EME+MSE 桥接（`UniXNU#334`）播放 |
| **iMessage / APNS / AirPlay** | 主机测试通过（`cd87-ids-airplay`，**Not run on hardware**） | `platform-serial=1` 暴露确定性 10 位序列号解决 `apsd` 拒签，扩展 `vmm-hide`，新增洁净实现 `libunixnu_ids_compat.dylib` 为 `identityservicesd` 提供软件 P-256 紧凑公钥兜底（`tests/macos` 21/21、`tests/build` 57/57 全过） |
| **软件 FairPlay / AirDrop / 摄像头** | 路线图规划中 | Phase B 纯 `arm64` `libCoreFP.so` Helper；Phase C WCN7850 多 VDEV + 软 `awdl0`（AirDrop / iPhone 镜像）；Phase 4 SM8550 CSI/Spectra 前后置摄像头（`M4.1 → M4.5`） |

更详细的每次里程碑记录与构建哈希见 [`HANDOFF.md`](HANDOFF.md) 及历史全量归档 [`docs/archive/HANDOFF-2026-11-17-to-12-02.md`](docs/archive/HANDOFF-2026-11-17-to-12-02.md)。

---

## 全量同步仓库清单（分支 `huanmeng/sync-20261203`）

所有本地开发进度已完整推送至对应 fork 的 `huanmeng/sync-20261203` 分支，并与 [`manifest/repos-sync.json`](manifest/repos-sync.json) 精确对齐：

### 顶层核心仓库（6 个）

| 本地目录 | 同步分支链接（`zus12873`） | 锁定提交 | 领先上游 | 主要本地进度 |
|---|---|---|---:|---|
| `UniXNU/` | [zus12873/UniXNU](https://github.com/zus12873/UniXNU/tree/huanmeng/sync-20261203) | `ab5322187c` | +83 | macOS 27.3 profile、NativeMetal 默认后端、进程内 Music EME 桥接、IDS 软件 P-256 兼容库、触控笔/指纹 addon 打包 |
| `UniXNU-sheng/` | [zus12873/UniXNU-sheng](https://github.com/zus12873/UniXNU-sheng/tree/huanmeng/sync-20261203) | `f7534ebc3d` | +147 | 12 GiB 板级配置、平台休眠、90–95 °C GPU DCVS、ACV/LMh 调频、FPC1020/QSEE 指纹、焦点/2 代触控笔、Mode A 音频、`platform-serial` 与 `vmm-hide` |
| `uefi-sheng/` | [zus12873/uefi-sheng](https://github.com/zus12873/uefi-sheng/tree/huanmeng/sync-20261203) | `1f116c586f` | +4 | 12 GiB 动态 ABL 内存图推导与 M6.0 R1 9 GiB 窗口回收（解锁 10.32 GiB RAM） |
| `NativeMetal/` | [zus12873/NativeMetal](https://github.com/zus12873/NativeMetal/tree/huanmeng/sync-20261203) | `20258a05af` | +5 | 基于 `upstream/2077` 叠加 5 项 A740 / CP2077 稳定性与性能修复（`NativeMetal#64`） |
| `UniXNU-sm8550-common/` | [zus12873/UniXNU-sm8550-common](https://github.com/zus12873/UniXNU-sm8550-common/tree/huanmeng/sync-20261203) | `2dc650ca76` | +0 | 与 `UniXNU/UniXNU-sm8550-common` `main` 一致 |
| `LLM-Docs/` | [zus12873/LLM-Docs](https://github.com/zus12873/LLM-Docs/tree/huanmeng/sync-20261203) | `7c08b7102a` | +0 | 与 `UniXNU/LLM-Docs` 同步基线一致 |

### 包含本地提交的驱动与工具子模块（12 个）

| 子模块路径 | 同步分支链接（`zus12873`） | 锁定提交 | 领先上游 | 主要本地进度 |
|---|---|---|---:|---|
| `UniXNU/drivers/Adreno740` | [zus12873/Adreno740](https://github.com/zus12873/Adreno740/tree/huanmeng/sync-20261203) | `95f6fa748d` | +7 | `snapshot()` IB 扫描限幅 16K dwords / 50 ms（`#34`）、Method 21 变长提交清单（`#33`）、无锁 fence 唤醒 |
| `UniXNU/drivers/AdrenoMetal` | [zus12873/AdrenoMetal](https://github.com/zus12873/AdrenoMetal/tree/huanmeng/sync-20261203) | `aa461d29ba` | +8 | `m2v` 回退后端录屏/热路径优化、HDR argument encoder、紧凑 GPU 池 |
| `UniXNU/drivers/AppleKeyStoreState` | [zus12873/AppleKeyStoreState](https://github.com/zus12873/AppleKeyStoreState/tree/huanmeng/sync-20261203) | `9de5dbd032` | +2 | macOS 软锁屏锁存（`sel 8/32` → `sel 9` 空口令拒绝）与 per-user NotFound |
| `UniXNU/drivers/ArmCpu` | [zus12873/ArmCpu](https://github.com/zus12873/ArmCpu/tree/huanmeng/sync-20261203) | `f29192f740` | +1 | SMP 启动后将外设 SPI 中断轮询路由至在线 P 核 |
| `UniXNU/drivers/DarwinBoot` | [zus12873/DarwinBoot](https://github.com/zus12873/DarwinBoot/tree/huanmeng/sync-20261203) | `2f804f726e` | +5 | 9 GiB 内存窗口、`/chosen/darwinboot-memory-floor` 与重定位后 HOB 大小恢复 |
| `UniXNU/drivers/GopFramebuffer` | [zus12873/GopFramebuffer](https://github.com/zus12873/GopFramebuffer/tree/huanmeng/sync-20261203) | `d6ffddfd3a` | +3 | 显示 fence 等待唤醒 GPU DCVS、无锁 ring fence 回退、8 ms IRQ 安全定时器 |
| `UniXNU/drivers/SoftwareAES` | [zus12873/SoftwareAES](https://github.com/zus12873/SoftwareAES/tree/huanmeng/sync-20261203) | `94767e2cc3` | +3 | 按设备派生 FairPlay Streaming `0x89c` 密钥与拒绝遥测 |
| `UniXNU/kits/XnuPrelink` | [zus12873/XnuPrelink](https://github.com/zus12873/XnuPrelink/tree/huanmeng/sync-20261203) | `cece654a0d` | +1 | 裁剪闭包外 bundle 的 `IOKitPersonalities` |
| `UniXNU-sheng/drivers/Ath12kWifi` | [zus12873/Ath12kWifi](https://github.com/zus12873/Ath12kWifi/tree/huanmeng/sync-20261203) | `85eeb06315` | +2 | WCN7850 频段法规保留、BDF 诊断、扫描代际中止与待机扫描风暴修复 |
| `UniXNU-sheng/drivers/ShengHidInput` | [zus12873/ShengHidInput](https://github.com/zus12873/ShengHidInput/tree/huanmeng/sync-20261203) | `e877b617a4` | +3 | Focus Pen 数字化仪/BLE/三键接入（PR `#7`）与小米触控笔 2 代 BLE 发现回退 |
| `UniXNU-sheng/drivers/ShengNovatekTouch` | [zus12873/ShengNovatekTouch](https://github.com/zus12873/ShengNovatekTouch/tree/huanmeng/sync-20261203) | `c5987b839c` | +3 | 共模干扰帧隔离、开盖/远离后基线重建、64 字节帧头探测 |
| `UniXNU-sheng/drivers/ShengUfs` | [zus12873/ShengUfs](https://github.com/zus12873/ShengUfs/tree/huanmeng/sync-20261203) | `be76e55489` | +3 | 支持 QSEE 指纹 TA 共享的免隔离 RPMB 透传与忙重试 |

### 已提交上游的 Open PR

- [UniXNU/NativeMetal#64](https://github.com/UniXNU/NativeMetal/pull/64) — A740 & CP2077 稳定性与性能优化
- [UniXNU/Adreno740#34](https://github.com/UniXNU/Adreno740/pull/34) — 限幅 `snapshot()` IB 扫描与 `O(S+N)` `peekWords`
- [UniXNU/Adreno740#33](https://github.com/UniXNU/Adreno740/pull/33) — Method 21 变长提交清单 `SubmitManifestFlex`
- [UniXNU/LLM-Docs#8](https://github.com/UniXNU/LLM-Docs/pull/8) — NativeMetal / Adreno740 macOS 27.3 实机进展文档
- [UniXNU/UniXNU#334](https://github.com/UniXNU/UniXNU/pull/334) — Apple Music 进程内 Widevine EME+MSE 播放桥接
- [UniXNU/UniXNU-sheng#130](https://github.com/UniXNU/UniXNU-sheng/pull/130) — `kern.unixnu_wifi_log` 导出 Wi-Fi 近期日志

---

## 快速还原与构建指南

### 1. 克隆工作区并还原完整多仓代码树

```sh
git clone https://github.com/zus12873/unixnu-huanmeng.git
cd unixnu-huanmeng

# 按 manifest/repos-sync.json 一键拉取并检出全部 18 个仓库/子模块的精确同步提交
# （若暂不需要编译 UEFI，可加 --skip-edk2-submodules 跳过体量较大的 EDK2 依赖）
python3 scripts/sync-workspace.py --restore

# 校验本地与远端提交是否 100% 一致
python3 scripts/sync-workspace.py --verify --check-remote
```

若仅需按上游默认分支拉取基础 6 仓并配置 `upstream`/`origin` 远端，也可使用 [`scripts/bootstrap.sh`](scripts/bootstrap.sh)。

### 2. 环境自检与日常构建

```sh
# 检查宿主机工具链（Xcode / LLVM / Rust 1.98.0 / Python 3.11+ 等）与本机非入库输入
./scripts/check-env.sh
python3 UniXNU/scripts/build-native-metal-plugin.py --check-env

# 在 UniXNU/ 目录下构建 macOS 27.3 内核与载荷（每条命令均需携带 --os macos-27）
cd UniXNU
NATIVE_METAL_DIR="$PWD/../NativeMetal" ./unixnu build kernel payload \
  --os macos-27 \
  --data-ramdisk <output>/runtime/data.dbr
```

完整构建文档请参考 `UniXNU/docs/zh/building.md` 与 `UniXNU/docs/zh/porting/macos.md`。

---

## 文档导航

| 路径 | 内容 |
|---|---|
| [`HANDOFF.md`](HANDOFF.md) | 当前最新进度、实机结果、保留镜像表与下一步事项 |
| [`CLAUDE.md`](CLAUDE.md) | 仓库布局、分支与提交规范、隐私与硬件操作安全红线 |
| [`manifest/repos-sync.json`](manifest/repos-sync.json) | 全部 18 个仓库与子模块的精确 Commit 锁版本清单 |
| [`docs/superpowers/plans/`](docs/superpowers/plans/) | 各阶段专项实施计划（调度/GPU/休眠/指纹/触控笔/摄像头/iMessage/Continuity 等） |
| [`docs/superpowers/specs/`](docs/superpowers/specs/) | 关键子系统架构设计文档（Apple ID、Wi-Fi WPA3、软 Keybag、NativeMetal 性能、VFS 卷组等） |
| [`docs/issues/`](docs/issues/) | 问题追踪总表与典型疑难故障根因分析报告 |
| [`docs/reports/`](docs/reports/) | 性能基准报告（NativeMetal vs m2v 等） |
| [`docs/archive/HANDOFF-2026-11-17-to-12-02.md`](docs/archive/HANDOFF-2026-11-17-to-12-02.md) | `cd17`–`cd86b` 完整历史研发记录归档 |

---

## 明确不纳入仓库的内容（隐私与合规边界）

为保障设备安全与版权合规，以下内容均被 `.gitignore` 严格排除，**绝不进入本仓库或任何 fork 同步分支**：

- **设备私有标识与凭据**：`UniXNU/unixnu.local.toml`（含 `unique_chip_id`）、平板 SSH 私钥与连接地址、局域网 IP、Wi-Fi SSID、fastboot 序列号。
- **本机系统盘绑定策略**：`UniXNU-sheng/scripts/policies/macos-27.3-26C5035r/` 下与本机平板系统卷绑定的 9 个本地根卷策略文件。
- **专有二进制与大型产物**：苹果 macOS IPSW / DMG 系统文件、Qualcomm / 小米原厂固件（WCN7850、`fpcsheng.mbn`、`keymint.mbn`、`devauth.mbn`、UEFI 闭源二进制等）、编译生成的启动镜像（`*.img` / `*.dbr`）与原始设备日志/录屏。

---

## 致谢

本项目深度基于并受益于以下开源项目与社区贡献者：
- [UniXNU](https://github.com/UniXNU/UniXNU) 及 [UniXNU/NativeMetal](https://github.com/UniXNU/NativeMetal) 核心团队
- [CrossDarwin](https://github.com/CrossDarwin) 与 `breezeczz/UniXNU-caihong` 在 SM8550 / Adreno 图形与内存调度上的先期探索
