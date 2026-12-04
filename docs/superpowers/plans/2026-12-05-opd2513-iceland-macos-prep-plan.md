# 一加平板 3 Pro（OPD2513 / iceland）macOS 27.3 前期调研与准备方案

- **日期**：2026-12-05
- **目标设备**：一加平板 3 Pro 国行（型号 `OPD2513` / 设备代号 `OP6547L1` / 平台代号 `iceland`）
- **目标系统**：macOS 27.3（profile `macos-27.3-26C5035r`，`arm64e`，`Mac17,11` / `K114c`）
- **当前状态**：Phase 0 只读复验完成（2026-12-05，平板仍零写入）。基线未变，自动 OTA 已关，深度测试 App 已安装。**卡点：系统账号里没有一加 / 欢太账号，`fastboot flashing unlock` 不能做。** Phase 1 分区备份与 Phase 3 上板都等官方审核通过之后。

---

## 1. 本机只读基线（2026-12-05 ADB 实测）

通过只读 `adb shell` 属性查询采集（未向平板推送或写入任何文件，敏感序列号已省略）：

| 项目 | 实测值 | 说明 |
| :--- | :--- | :--- |
| 型号 / 市场名 | `OPD2513` / 一加平板 3 Pro（`domestic_OnePlus`） | 与海外版 OnePlus Pad 4（`OPD2514`）硬件同源，共同代号 `iceland` |
| 设备代号 | `OP6547L1` | 与社区国行基线一致 |
| SoC / 平台 | `SM8850P`（`CANOEP`，`soc_id=661`，`rev 2.0`） | 骁龙 8 至尊版 Gen 5，Adreno 840，支持 `FEAT_PAuth` 与 4 KiB 页表 |
| 内存 | **16 GB RAM**（`MemTotal: 15,792,500 kB`） | 顶配，较 12 GB 机型内存窗口余量更充裕 |
| 存储 | **512 GB UFS 4.1**（`/data` 总计 `458 GB`，剩余 `445 GB`，已用 `3%`） | 近似空盘，适合规划单系统或双系统分区 |
| 屏幕 | `2400×3392`（`420 dpi`） | 13.2 英寸 7:5，144 Hz / 120 Hz 双 DSI 面板 |
| ColorOS 版本 | **`OPD2513_16.0.9.403(CN01)`**（OTA：`OPD2513_11.A.37_0370_202608181131`） | Android 16，安全补丁 `2026-07-01` |
| 内核版本 | **`6.12.58-android16-6-g7704a1ae279b-ab15213644-4k`** | 构建于 `2026-04-15` |
| 当前锁与引导状态 | 活动槽位 `_a`，`flash.locked=1`，`verifiedbootstate=green`，`vbmeta.device_state=locked` | AVB 1.3；开发者选项中 **OEM 解锁已开启** |
| 已确认关键分区 | `abl_a`（`sde8`）、`abl_b`（`sde52`）、`efisp`（`sde88`）、`boot_a/b`、`init_boot_a/b`、`vendor_boot_a/b`、`vbmeta*_a/b`、`dtbo_a/b`、`devinfo`、`persist`、`rawdump`、`userdata` | 具备完整 A/B 槽位结构 |

> **关键提醒**：在正式完成解锁与备份前，**务必关闭系统自动 OTA 更新**，停留在当前 `16.0.9.403`（`11.A.37`）基线，避免固件变动或防回滚（ARB）引入额外变量。

---

## 2. 上游与社区生态查重（截至 2026-12-05）

查重范围：`UniXNU/*`（含本地 `UniXNU/devices.toml`、`UniXNU/docs/`、`LLM-Docs/`）、GitHub `OPD2513` / `iceland` / `SM8850` 相关仓库。截至 2026-12-05，已有两条活跃的 `iceland` macOS 27.3 社区路线可直接参考，无需从零起步：

| 仓库 | 目标设备与架构 | 当前进展（2026-12） | 构建与引导路线 | 优缺点与适配注意 |
| :--- | :--- | :--- | :--- | :--- |
| [mzakamin-hub/UniXNU-iceland](https://github.com/mzakamin-hub/UniXNU-iceland)（配套 [iceland-u-boot](https://github.com/mzakamin-hub/iceland-u-boot)、[iceland-gpu-userland](https://github.com/mzakamin-hub/iceland-gpu-userland)） | 海外版 `OPD2514`（12 GB，与 `OPD2513` 硬件同源） | **高完成度（`install 7.3`，2026-12-02）**：内置 UFS 双启动（Linux + macOS 27.3）、8 核调频、Adreno 840 + Turnip/Metal、120 Hz Retina 2x、USB-C DP Alt Mode 外接显示器与 DP 音频、Wi-Fi（2.4G / 5G HT20）、蓝牙、扬声器/麦克风、双摄、触控与 USB 均已打通；未通项为系统休眠、APFS volume keybag | 原厂已解锁 ABL → U-Boot（`boot_b` 或 RAM 测试）→ HakiOS `xnuloader` → XNU 12377；**内核需 Linux 宿主交叉编译** | **最快见到完整可用桌面**；但需准备 Linux 交叉编译宿主，迁移到 `OPD2513` 需替换为本机 UFS `sda` Disk GUID / `userdata` PARTUUID，并核对 16 GB 内存布局与面板/固件批次 |
| [zhangxucheng018/UniXNU-iceland](https://github.com/zhangxucheng018/UniXNU-iceland) | 直接面向国行 `OPD2513`（16 GB） | **早期 bring-up（2026-12-04）**：已验证 UEFI UFS 4.1 日志读写、DarwinBoot 交接、XNU Stage 3（4K MMU + EL1 PAC）；UFS 根卷、显示/触控/GPU/Wi-Fi 尚在排期 | 标准 UniXNU Format 2 + Mu-Silicium UEFI + DarwinBoot（Android v4 `boot.img`），与 `sheng` 体系一致 | 架构最贴合现有 `sheng` 工作流，但上游进度早期且其 `UniXNU-sm8850-common` 与 `uefi-iceland` 尚未公开 |

其他可参考硬件事实来源：`UniXNU/UniXNU-sheng`（SM8550 macOS 基准）、`ShueiTsuki/data-a-live`（Xiaomi 17 Pro SM8850 / Adreno 840 参考）、`Sunshineix/UniXNU-sm8850-common`、`K1ym/UniXNU-wuji`（SM8850 平板）。

---

## 3. Bootloader 解锁路径评估记录

### 3.1 官方合规通道（采用方案）

- **现状**：ColorOS 16 国行零售机型需通过官方**深度测试**获取 BL 解锁资格。
- **平板侧已就绪项**：
  - 开发者选项已开启 **USB 调试** 与 **OEM 解锁**；
  - 平板 `/sdcard/Download/Browser/` 下已有官方深度测试安装包 `DeepTesting-bcf3709-all-all-domestic-all-release.apk`。
- **政策门槛核对**：
  - 一加/OPPO 账号注册满 60 天、完成实名与人脸认证；
  - 账号在本机连续登录满 7 天；
  - 按月释放名额（通常每月 1 日，遇节假日顺延），审核通过后 **14 天内**需完成 `fastboot flashing unlock`（解锁会清空用户数据）。

### 3.2 会话中评估过的酷安第三方帖结论（仅留痕、不采纳执行）

- 本次会话审阅了酷安帖 `coolapk.com/feed/74431922`（2026-10-18，面向 `OPD2513_16.0.10.500`）及其本地拉取文件（已隔离存放于被 `.gitignore` 忽略的 `local/opd2513/toolkit/`，未向平板推送或写入任何文件）。
- **核心技术评估结论**：
  1. **引导链兼容性**：该类基于 `gbl_root_canoe` 的 `efisp` 方案面向 Android 伪回锁场景，其 `superfastboot` 模式的 `fastboot boot` 仅接受单个 `.efi` 文件（不支持直接 `fastboot boot` 标准 Android `boot.img`）；而 macOS（`iceland-u-boot` / UniXNU UEFI）依赖**干净的官方已解锁原生 ABL Fastboot**。
  2. **救砖风险**：欧加新平台高通 9008（EDL）救砖强依赖官方授权账号，未经完整原厂备份即覆写双槽底层引导分区（`abl_a`/`abl_b`）存在不可逆变砖风险。
  3. **合规边界**：助手不代为执行任何利用未修补内核/引导漏洞绕过厂商锁定的操作；后续所有上板步骤统一建立在**官方已解锁 Bootloader** 的干净基线之上。

---

## 4. 分阶段实施路线图

### Phase 0：官方解锁与原生 Fastboot 验收

1. 保持关闭系统自动 OTA 更新，通过官方深度测试 App 提交并取得解锁资格。
2. 审核通过后进入官方 Fastboot，执行 `fastboot flashing unlock` 并在平板端确认（清空数据）。
3. 重启回官方原生 Fastboot，运行只读验收并记录结果（不入库序列号）：
   - `fastboot getvar unlocked` → 必须为 `yes`
   - `fastboot getvar current-slot` → 记录活动槽位
   - `fastboot getvar max-download-size` → 核对单次 RAM 启动镜像上限（社区实测 `OPD2513` 为 `768 MiB`）

### Phase 1：解锁后第一时间完成保命备份与本机硬件采集

在修改任何分区或写入第三方系统前，完成以下只读备份并落盘至 `local/opd2513/backup/` 及外置盘：

1. **原厂同版全量包**：下载并保存 `OPD2513_16.0.9.403(CN01)`（`11.A.37`）官方全量包。
2. **原厂底层分区镜像备份**：
   - `abl_a`、`abl_b`、`efisp`、`boot_a/b`、`init_boot_a/b`、`vendor_boot_a/b`、`vbmeta_a/b`、`vbmeta_system_a/b`、`vbmeta_vendor_a/b`、`dtbo_a/b`、`devinfo`、`persist`、`metadata`，以及主/备 GPT 表。
3. **macOS 移植必需硬件资产提取**（开源仓库均不含）：
   - `/vendor/firmware` 全部专有固件（重点：Adreno 840v2 `gen80000/80200/80900_*`、ADSP 音频 DSP、WCN7860 Wi-Fi/BT、触控 `novatek,nf_nt36536`、摄像头固件）；
   - `/sys/firmware/fdt` 反编译为 `live.dts`，核对 16 GB 物理内存范围、`reserved-memory`、`cont_splash_region`（参考值 `0xfc800000`）、屏幕面板 ID（参考值 `XN251_P_D_A0024_vid`）与触控 IC 是否存在批次差异；
   - UFS `sda`（LUN 0）Disk GUID 与 `userdata` 的 `PARTUUID` 及精确起止 LBA（`mzakamin-hub` 写入器强制校验本机 GUID）。

### Phase 2：宿主机环境、Apple 输入与存储布局准备

1. **复用本机已有资产**（对照 `UniXNU/docs/guide/requirements.md` 与 `UniXNU/docs/porting/macos.md`）：
   - 直接复用本机已下载的 `UniversalMac_27.3_26C5035r_Restore.ipsw`（`Mac17,11` / `K114c`）及 Mac 侧工具链（Xcode、LLVM 22、Python、Rust、`mtools`、`dtc`、`fastboot`）。
2. **独立空间与身份隔离**：
   - 在外置高速 SSD 预留 **120–150 GB** 给 `iceland` 独立工作区（不与 `sheng` 混放）；
   - 生成 `OPD2513` 专属的 `unique_chip_id` 与 macOS Data 种子 `data.dbr`（严禁与 `sheng` 共用，严禁入 Git）。
3. **编译宿主准备（按选定路线）**：
   - 若选 **`mzakamin-hub/UniXNU-iceland`（优先推荐用于尽快体验完整 macOS 桌面）**：准备一台 Linux 构建宿主（如远程 Linux / Linux VM），安装 HakiOS 交叉工具链及 `aarch64-linux-gnu-gcc`（编译 `iceland-u-boot`），同时保留 Mac 端处理 Data 种子。
   - 若选 **标准 UniXNU Format 2（跟进 `zhangxucheng018/UniXNU-iceland`）**：直接复用本机 macOS 构建环境。
4. **分区策略提前定型**：
   - 趁平板仅占用 3% 存储，提前确定「纯 macOS 单系统（清空 `userdata`）」或「保留 Android / 与主线 Linux 双启动」方案，避免满盘后再缩容加密 F2FS。

### Phase 3：纯内存 `fastboot boot` 首启与渐进部署

1. **外设就位**：USB 3.2 高速数据线、USB-C 扩展坞 + 有线键鼠（如需测外接屏，配 DP Alt Mode / HDMI 扩展坞）。
2. **防砖底线**：
   - 始终保留一个完好可启动的 A/B 槽位；
   - 任何新内核 / U-Boot / UEFI 镜像，**必须先通过 `fastboot boot` 纯内存启动验证**，绝不直接覆写启动分区；
   - 若后续走 `mzakamin-hub` 方案将 U-Boot 刷入 `boot_b`，必须按**本机 `boot_b`** 的 `rollback index`、`OS version`、`patch level` 使用 `avbtool add_hash_footer` 自行重签 footer，严禁直接刷入他机带 footer 镜像。

---

## 5. 本次会话产物与目录状态

- **方案文档**：`docs/superpowers/plans/2026-12-05-opd2513-iceland-macos-prep-plan.md`（本文件）
- **本地临时拉取目录**：`local/opd2513/toolkit/`（已由 `.gitignore` `/local/` 忽略，不入 Git）
- **平板修改状态**：**无任何修改**（仅执行了只读 ADB 属性查询与 `adb pull` 拉取下载文件）

## 6. Phase 0 只读复验（2026-12-05）

连着 USB 的是 `OPD2513` / `OP6547L1`，当时不在 Fastboot。全程只跑了 `adb shell` 属性、`settings`、`pm`、`dumpsys`。没有 `adb install`、没有 `adb reboot`、没有 `fastboot flashing unlock`、没有刷分区。序列号不入库。

| 检查项 | 结果 | 判定 |
| :--- | :--- | :--- |
| 版本 | `OPD2513_16.0.9.403(CN01)`，OTA `OPD2513_11.A.37_0370_202608181131`，补丁 `2026-07-01` | 与基线一致 |
| 自动 OTA | `settings global ota_disable_automatic_update=1` | 已关 |
| 槽位 / 锁 | 活动槽 `_a`，`flash.locked=1`，`verifiedbootstate=green`，`vbmeta.device_state=locked`，AVB `1.3` | 仍是官方锁定 |
| OEM 解锁属性 | `sys.oem_unlock_allowed` 空，`settings global oem_unlock_allowed=null`，`development_settings_enabled=0`，`adb_enabled=1` | 开发者选项总开关当前为关；OEM 解锁开关未从标准属性读到「开」 |
| 深度测试 | `/sdcard/Download/Browser/DeepTesting-bcf3709-all-all-domestic-all-release.apk`（9,158,089 字节，2026-12-04 22:29）；已装 `com.coloros.deeptesting` `17.0.4`（`versionCode=17000004`），入口 `com.coloros.deeptesting/.activity.MainActivity`，`notLaunched=false` | App 已装且打开过；申请是否已提交、是否审核通过，无 root 读不到私有数据 |
| 系统账号 | `dumpsys account` 的类型里没有 `com.oplus.account` / 欢太 / 一加。已装 `com.oplus.account`，但没有登录中的一加账号 | **Phase 0 卡点** |
| Fastboot 验收 | `fastboot devices` 为空 | `getvar unlocked` / `current-slot` / `max-download-size` 未跑。Not run on hardware |
| 宿主机工具 | `fastboot 37.0.0`，Xcode `27.2`（`27B52`），Homebrew LLVM/clang `23.1.5`，`dtc 1.8.1`，GNU mtools `4.0.50`，`rustc 1.99.1`，Python `3.14.3` | 工具在。LLVM 是 23，不是计划里写的 22 |
| IPSW | 在 `/`、`/Volumes/12873`、`/Volumes/UniXNUBuild`、`~/Library/Caches`、`~/.cache` 没有 `UniversalMac_27.3_26C5035r_Restore.ipsw` | 文件现在不在这些路径。`sheng` 构建树仍在 `/Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/` |
| 磁盘 | `/Volumes/UniXNUBuild` 剩余 `155 GiB`（已用 `45 GiB`）；`/Volumes/12873` 剩余 `201 GiB`；本机 `/` 剩余 `67 GiB` | `iceland` 工作区不能放本机盘。UniXNUBuild 的剩余空间与 `sheng` 共用 |

### 下一步（仍属 Phase 0，要在平板上做）

1. 设置 → 关于本机 → 版本号连续点，重新打开开发者选项。确认 **USB 调试** 与 **OEM 解锁** 都为开。
2. 打开「深度测试」（`com.coloros.deeptesting`），登录一加账号。账号需已实名，且之后保持在本机登录。
3. 在 App 里提交解锁申请。名额按月放，通过后 14 天内要完成解锁，解锁会清空用户数据。
4. App 显示审核通过后，再进 Fastboot 做验收。验收命令：

```bash
fastboot getvar unlocked
fastboot getvar current-slot
fastboot getvar max-download-size
```

`unlocked` 必须是 `yes`。`fastboot flashing unlock` 会清空数据，只在审核已通过、并且当次明确同意清空之后才执行。

Phase 1 的分区镜像、固件、DTS、GUID 备份放在解锁之后、任何第三方写入之前。`local/opd2513/toolkit/` 里的非官方包保持不动，不向平板推送。

### 后续接续入口

1. 深度测试审核通过并完成 `fastboot flashing unlock` 后，连机执行上面的 Fastboot 验收，然后做 **Phase 1** 全量原厂备份与固件 / DTS / GUID 采集。
2. 等审核期间，本机可先补 `UniversalMac_27.3_26C5035r_Restore.ipsw`，并在外置盘（不要放进只剩 `67 GiB` 的本机盘）准备 `mzakamin-hub/UniXNU-iceland` 与 `iceland-u-boot` 的源码树。这一步不依赖真机解锁。
