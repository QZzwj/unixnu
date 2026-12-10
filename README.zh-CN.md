<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img alt="unixnu-huanmeng" src="assets/logo-light.svg" width="340">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/UniXNU/UniXNU"><img alt="上游 UniXNU" src="https://img.shields.io/badge/upstream-UniXNU-111111?logo=github&logoColor=white"></a>
  <a href="https://unixnu.com/zh/"><img alt="文档" src="https://img.shields.io/badge/docs-unixnu.com-2A5BD7?logo=readthedocs&logoColor=white"></a>
  <a href="#适配状态"><img alt="目标设备" src="https://img.shields.io/badge/device-小米平板%206S%20Pro%20(sheng)-FF6900"></a>
  <a href="HANDOFF.md"><img alt="系统" src="https://img.shields.io/badge/OS-macOS%2027.3%20(26C5035r)-0A84FF"></a>
  <a href="#赞赏支持"><img alt="赞赏支持" src="https://img.shields.io/badge/赞赏-微信-07C160?logo=wechat&logoColor=white"></a>
</p>

**本项目始终免费、开源，且严格不分发 Apple 系统文件、任何厂商私有固件/密钥或预编译启动镜像。**

<p align="center">
  <a href="README.md">English</a> | 简体中文
</p>

# unixnu-huanmeng

> **工作区说明：** 本仓库为工作区总控层（实机交接记录 [`HANDOFF.md`](HANDOFF.md)、协作与 PR 规范 [`CLAUDE.md`](CLAUDE.md)、架构设计 `docs/`、脚本 `scripts/` 与多仓锁版本清单 [`manifest/repos-sync.json`](manifest/repos-sync.json)）。所有内核、固件、驱动与 GPU 仓库均保持独立 Git 历史，通用改进均以干净的主题分支回馈上游 [UniXNU](https://github.com/UniXNU)。

在**小米平板 6S Pro**（代号 `sheng`，Qualcomm Snapdragon 8 Gen 2 / **SM8550**，**12 GiB DRAM**）上，基于 [UniXNU](https://github.com/UniXNU/UniXNU) 与 [NativeMetal](https://github.com/UniXNU/NativeMetal) 构建、启动并持续推进 **macOS 27.3（`26C5035r`）日常可用化** 的个人开发工作区。

工作区将本机 12 GiB 整合与上游贡献严格分层：通用驱动与系统修复拆分为自包含 PR 提交至上游，完整实机验证数据持续落盘在 [`HANDOFF.md`](HANDOFF.md)，各 fork 同步快照锁定在 [`manifest/repos-sync.json`](manifest/repos-sync.json)。

**🎉 最新进展：** **NativeMetal** Adreno 740 图形加速结合 SM8550 GPU LLCC、SYSMEM+LRZ 路由、无锁提交拆分、B2T A2D 硬件拷图与 FastSync L2 UCHE 优化，在真机《赛博朋克 2077》（`1024×768` FSR2 性能模式）基准已跑至 **`19.06 Avg FPS`**（`Min/Max 12.90/28.92`）；同 Apple ID **双向隔空投送（AirDrop）**（`awdl0` + `en0` 共存）、WCN7850 Wi-Fi 实测 **528 Mbps** 冒烟 / **443 Mbps** 单流（`39.7 GB` 零错误长稳）、**原生内置 Apple `MTCompactV7` 多指触控板**与壁纸优先有序会话恢复也均已在真机跑通。

上游文档：[unixnu.com/zh/](https://unixnu.com/zh/)。最新实机里程碑与待办清单：[`HANDOFF.md`](HANDOFF.md)。

## 适配状态

严格区分**实机已验证**与**仅完成主机测试（尚未上机）**：

| 子系统 | 状态 | 核心进展与实测数据 |
| --- | --- | --- |
| **引导与大内存** | 实机已验证 | `uefi-sheng` 12 GiB 动态 ABL 内存图 + `DarwinBoot` 9 GiB 窗口回收，系统可用物理内存 **10.32 GiB** |
| **GPU（`NativeMetal` / A740）** | 实机已验证 | macOS 27.3 默认 `gpu_backend = "native"` + SM8550 GPU LLCC；桌面与《赛博朋克 2077》稳定运行（`1024×768` FSR2 性能模式 **`19.06 Avg FPS`**，`Min/Max 12.90/28.92`） |
| **CPU 调度与热控** | 实机已验证 | SM8550 ACV BCM + LMh CPUFreq + `VDD_APC1` 防 LMh 软限频 + 自动热控充电旁路、P 核 SPI 亲和路由、显示等待唤醒 GPU DCVS、多源 `ThermalLevel` 融合（[#171](https://github.com/UniXNU/UniXNU-sheng/pull/171) 已合入） |
| **Wi-Fi / AirDrop / AirPlay** | 实机已验证 | WCN7850 单跳冒烟 `528.3 Mbps` / 单流 `443.0 Mbps`（`39.7 GB` 零错零泄漏），`awdl0` + `en0` 共存双向 AirDrop，AirPlay 4:2:0 / 软解默认配置 |
| **输入与音频外设** | 实机已验证 | 原生内置 Apple `MTCompactV7` 多指触控板、Novatek 触控、小米焦点笔 / 2 代笔（磁吸充电 + BLE 压感）、ADSP/CS35L43 扬声器与麦克风、蓝牙 |
| **休眠与电源管理** | 实机已验证 | `platform-sleep=1` WFI 平台休眠与电源键唤醒（Wi-Fi/蓝牙/SSH 唤醒存活）；AC 同步与 SM8550 `smart_chg` 旁路（[#174](https://github.com/UniXNU/UniXNU-sheng/pull/174)） |
| **macOS 生态与体验** | 实机已验证（FairPlay Phase B 仅主机验证） | Apple ID 登录（[#324](https://github.com/UniXNU/UniXNU/pull/324) 已合入）、App Store、壁纸优先/轻量优先有序会话恢复（[#352](https://github.com/UniXNU/UniXNU/pull/352)）、Apple Music Widevine 桥接（[#334](https://github.com/UniXNU/UniXNU/pull/334)）；Phase B 原生 FairPlay 流媒体已过主机真 KSM 验证 |
| **指纹与锁屏** | 部分完成（硬件 / 主机验证） | FPC1020 + QSEE TA + 共享 UFS RPMB listener 已在硬件就绪；`AppleKeyStoreState` macOS 软锁屏锁存已完成主机测试 |

## 仓库

本工作区协同维护的 6 个顶层仓库（全部 19 个仓库均已同步至 `huanmeng/sync-20261210` 分支并锁定在 [`manifest/repos-sync.json`](manifest/repos-sync.json)）：

| 仓库 | 上游 | 个人 Fork（`zus12873`） | 内容 |
| --- | --- | --- | --- |
| `UniXNU` | [UniXNU/UniXNU](https://github.com/UniXNU/UniXNU) | [zus12873/UniXNU](https://github.com/zus12873/UniXNU) | 核心构建系统、macOS 27.3 profile、prelink 闭包、有序会话恢复、AirDrop/Music 兼容库 |
| `UniXNU-sheng` | [UniXNU/UniXNU-sheng](https://github.com/UniXNU/UniXNU-sheng) | [zus12873/UniXNU-sheng](https://github.com/zus12873/UniXNU-sheng) | 小米平板 6S Pro 板级驱动：Wi-Fi/`awdl0`、`MTCompactV7` 触控板、触控笔、指纹、音频、热控与休眠 |
| `UniXNU-sm8550-common` | [UniXNU/UniXNU-sm8550-common](https://github.com/UniXNU/UniXNU-sm8550-common) | [zus12873/UniXNU-sm8550-common](https://github.com/zus12873/UniXNU-sm8550-common) | SM8550 通用 SoC 定义（紧跟 `upstream/main`） |
| `uefi-sheng` | [UniXNU/uefi-sheng](https://github.com/UniXNU/uefi-sheng) | [zus12873/uefi-sheng](https://github.com/zus12873/uefi-sheng) | Mu-Silicium UEFI 固件（12 GiB 动态 ABL 内存图与 9 GiB 窗口回收） |
| `NativeMetal` | [UniXNU/NativeMetal](https://github.com/UniXNU/NativeMetal) | [zus12873/NativeMetal](https://github.com/zus12873/NativeMetal) | Adreno 740 原生 Metal 图形驱动栈（基于 `upstream/2077`） |
| `LLM-Docs` | [UniXNU/LLM-Docs](https://github.com/UniXNU/LLM-Docs) | [zus12873/LLM-Docs](https://github.com/zus12873/LLM-Docs) | UniXNU 跨会话技术文档镜像 |

<details>
<summary>驱动与工具子模块清单（<code>manifest/repos-sync.json</code> 锁定 13 仓，分支 <code>huanmeng/sync-20261210</code>）</summary>

| 子模块路径 | 个人 Fork（`zus12873`） | 说明 |
| --- | --- | --- |
| `UniXNU/drivers/Adreno740` | [zus12873/Adreno740](https://github.com/zus12873/Adreno740) | 限幅 `snapshot()` IB 扫描、Method 21 `SubmitManifestFlex`、无锁 fence 唤醒 |
| `UniXNU/drivers/AdrenoMetal` | [zus12873/AdrenoMetal](https://github.com/zus12873/AdrenoMetal) | `m2v` 回退后端优化与 HDR argument encoder |
| `UniXNU/drivers/AppleKeyStoreState` | [zus12873/AppleKeyStoreState](https://github.com/zus12873/AppleKeyStoreState) | macOS 软锁屏锁存（`sel 8/32` → `sel 9`） |
| `UniXNU/drivers/ArmCpu` | [zus12873/ArmCpu](https://github.com/zus12873/ArmCpu) | SMP 启动后将外设 SPI 中断轮询路由至在线 P 核 |
| `UniXNU/drivers/DarwinBoot` | [zus12873/DarwinBoot](https://github.com/zus12873/DarwinBoot) | 9 GiB 内存窗口、`/chosen/darwinboot-memory-floor` 与 HOB 恢复 |
| `UniXNU/drivers/GopFramebuffer` | [zus12873/GopFramebuffer](https://github.com/zus12873/GopFramebuffer) | 显示等待唤醒 GPU DCVS 与无锁 ring fence 回退 |
| `UniXNU/drivers/SoftwareAES` | [zus12873/SoftwareAES](https://github.com/zus12873/SoftwareAES) | 按设备派生 FairPlay 密钥与拒绝遥测 |
| `UniXNU/kits/XnuPrelink` | [zus12873/XnuPrelink](https://github.com/zus12873/XnuPrelink) | 裁剪 prelink 闭包外 bundle 的悬空 `IOKitPersonalities` |
| `UniXNU-sheng/drivers/Ath12kWifi` | [zus12873/Ath12kWifi](https://github.com/zus12873/Ath12kWifi) | WCN7850 AWDL/AirDrop 引擎、非阻塞 ROC、HE MCS 12/13 限幅与高吞吐数据面 |
| `UniXNU-sheng/drivers/QcaBluetooth` | [zus12873/QcaBluetooth](https://github.com/zus12873/QcaBluetooth) | 2.4 GHz Wi-Fi/AWDL 共存期 LE 扫描限流 |
| `UniXNU-sheng/drivers/ShengHidInput` | [zus12873/ShengHidInput](https://github.com/zus12873/ShengHidInput) | 小米焦点笔与触控笔 2 代 BLE / 压感接入 |
| `UniXNU-sheng/drivers/ShengNovatekTouch` | [zus12873/ShengNovatekTouch](https://github.com/zus12873/ShengNovatekTouch) | 共模干扰隔离与开盖/远离基线重建 |
| `UniXNU-sheng/drivers/ShengUfs` | [zus12873/ShengUfs](https://github.com/zus12873/ShengUfs) | WCN7850 DMA 窗口 cached coherent 映射；共享 QSEE RPMB 透传 |

</details>

## 上游 PR 进展

### 待合入（Open）

- **AirDrop / AirPlay 与 WCN7850 Wi-Fi 性能栈（5 仓联动）**：
  [UniXNU#354](https://github.com/UniXNU/UniXNU/pull/354) ·
  [ShengUfs#15](https://github.com/UniXNU/ShengUfs/pull/15) ·
  [Ath12kWifi#18](https://github.com/UniXNU/Ath12kWifi/pull/18) ·
  [QcaBluetooth#7](https://github.com/UniXNU/QcaBluetooth/pull/7) ·
  [UniXNU-sheng#178](https://github.com/UniXNU/UniXNU-sheng/pull/178)
- **原生内置 Apple 多指触控板（3 仓联动）**：
  [XnuPrelink#10](https://github.com/UniXNU/XnuPrelink/pull/10) ·
  [UniXNU#355](https://github.com/UniXNU/UniXNU/pull/355) ·
  [UniXNU-sheng#179](https://github.com/UniXNU/UniXNU-sheng/pull/179)
- **桌面体验、电源与 GPU**：
  [UniXNU#352](https://github.com/UniXNU/UniXNU/pull/352)（有序会话恢复） ·
  [UniXNU-sheng#174](https://github.com/UniXNU/UniXNU-sheng/pull/174)（电池同步与 `smart_chg` 旁路） ·
  [UniXNU#334](https://github.com/UniXNU/UniXNU/pull/334)（Music.app Widevine 播放桥接） ·
  [Adreno740#33](https://github.com/UniXNU/Adreno740/pull/33) / [#34](https://github.com/UniXNU/Adreno740/pull/34)

<details>
<summary>部分已合入上游 PR</summary>

- **NativeMetal 与 GPU 文档**：[NativeMetal#61](https://github.com/UniXNU/NativeMetal/pull/61)–[#64](https://github.com/UniXNU/NativeMetal/pull/64)、[#1](https://github.com/UniXNU/NativeMetal/pull/1)–[#9](https://github.com/UniXNU/NativeMetal/pull/9)、[#12](https://github.com/UniXNU/NativeMetal/pull/12)–[#18](https://github.com/UniXNU/NativeMetal/pull/18)、[LLM-Docs#2](https://github.com/UniXNU/LLM-Docs/pull/2)、[#8](https://github.com/UniXNU/LLM-Docs/pull/8)
- **Apple ID 与 FairPlay**：[XnuPrelink#8](https://github.com/UniXNU/XnuPrelink/pull/8)、[SoftwareAES#3](https://github.com/UniXNU/SoftwareAES/pull/3)、[UniXNU#324](https://github.com/UniXNU/UniXNU/pull/324)、[UniXNU-sheng#150](https://github.com/UniXNU/UniXNU-sheng/pull/150)
- **板级、热控、Wi-Fi 与显示**：[UniXNU-sheng#171](https://github.com/UniXNU/UniXNU-sheng/pull/171)、[#149](https://github.com/UniXNU/UniXNU-sheng/pull/149)、[Ath12kWifi#13](https://github.com/UniXNU/Ath12kWifi/pull/13)、[GopFramebuffer#11](https://github.com/UniXNU/GopFramebuffer/pull/11)、[UniXNU#307](https://github.com/UniXNU/UniXNU/pull/307)

</details>

## 快速开始

```sh
git clone https://github.com/zus12873/unixnu-huanmeng.git
cd unixnu-huanmeng

# 按 manifest/repos-sync.json 还原锁定的多仓快照（不编 UEFI 可加 --skip-edk2-submodules）
python3 scripts/sync-workspace.py --restore
python3 scripts/sync-workspace.py --verify --check-remote

# 检查工具链并构建 macOS 27.3 内核与载荷（所有命令均须带 --os macos-27）
./scripts/check-env.sh
cd UniXNU
NATIVE_METAL_DIR="$PWD/../NativeMetal" ./unixnu build kernel payload \
  --os macos-27 \
  --data-ramdisk <output>/runtime/data.dbr
```

拉取干净的上游 6 仓可使用 [`scripts/bootstrap.sh`](scripts/bootstrap.sh)，完整构建说明见 [unixnu.com/zh/building](https://unixnu.com/zh/building)。

## 文档导航与合规边界

| 路径 | 内容 |
| --- | --- |
| [`HANDOFF.md`](HANDOFF.md) | 最新实机进度、测试数据、保留镜像与下一步待办 |
| [`CLAUDE.md`](CLAUDE.md) | 仓库布局、分支与上游 PR 检查规范（含 `porting-record` 与 `LLM-Docs`）、隐私红线 |
| [`manifest/repos-sync.json`](manifest/repos-sync.json) | 工作区与子模块 Commit 锁版本清单 |
| [`docs/`](docs/) | 专项架构设计、实施计划（`docs/superpowers/`）、故障分析、基准报告与历史归档 |

**合规与隐私排除：** 本仓库与所有同步分支均严格排除 Apple 系统文件（IPSW/DMG）、高通/小米闭源固件（`WCN7850`、`devauth.mbn`、`fpcsheng.mbn`、UEFI 闭源二进制等）、编译生成的启动镜像（`*.img` / `*.dbr`）、本机根卷策略、`unique_chip_id`、SSH 私钥以及局域网/设备标识信息。

## 致谢

本项目深度基于并受益于以下开源项目与社区探索：

- [UniXNU](https://github.com/UniXNU/UniXNU) 及 [UniXNU/NativeMetal](https://github.com/UniXNU/NativeMetal) 核心团队
- [macOS-DroidVM](https://github.com/Droid-VM/macOS-DroidVM) 提供的 macOS 27 内核补丁与 Data 种子基础方案
- [CrossDarwin](https://github.com/CrossDarwin) 与社区贡献者在 SM8550 / Adreno 740 图形与调度上的探索

## 赞赏支持

如果本项目或回馈上游的 PR 对你有所帮助，欢迎扫码请我喝杯咖啡。

<img src="assets/sponsor-wechat.jpg" alt="微信赞赏码 — huanmeng" width="260">
