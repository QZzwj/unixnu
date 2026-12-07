# 小米平板 6S Pro（`sheng`）macOS 27.3 / Windows 11 ARM64 统一启动菜单方案

- **日期**：2026-12-07
- **目标设备**：小米平板 6S Pro 12.4（`sheng`，SM8550，本机 12 GiB 内存）
- **状态**：只读源码审计与架构设计完成，**Not run on hardware**（本回合零 `fastboot`、零平板写入、零上游代码修改）
- **前置参考**：[`2026-12-05-sharkywoa-sheng-coexist.md`](2026-12-05-sharkywoa-sheng-coexist.md)（分区冲突审计与备份步骤）

---

## 1. 上游查重结论

- **查过，没有**。已检索范围：
  - `gh search prs --owner UniXNU 'windows'` / `'bootmgfw'` / `'dual'` / `'efi'`
  - `gh search repos --owner CrossDarwin` / `rponeawa`
  - 本地 `UniXNU` / `uefi-sheng` 全分支提交历史（`git log --all -S 'bootmgfw'` / `'ShengUfsHcDxe'` / `'AcpiTableDxe'`）
  - `SharkyWoA/SharkyWoA-sheng`（`main`）与 `SharkyWoA/UEFI-sheng`（`main`，`pushed_at: 2026-12-07T05:50:31Z`）
- **关键发现**：
  - `SharkyWoA/UEFI-sheng` 并非另起炉灶，其 CI（`.github/workflows/ci.yml`）直接基于 **`UniXNU/uefi-sheng`（`sheng` 分支、`SHENG_VENDOR_HW = 0`）** 打补丁，剥离 `UniXNUPkg`/`DarwinBootPkg` 后加入开源 UFS/PCIe0 驱动与 Windows ACPI 表。
  - `SharkyWoA` 自带的 `Sharky Boot Menu` 仅支持切换 Windows / HyperOS（通过修改 UFS `bBootLunEn` 与 A/B 槽位重启），不支持引导 macOS / XNU。
  - `UniXNU/uefi-sheng` 自带的 `UniXNUPkg`（含 OpenCore 风格图形菜单与 `ShengKeyInputDxe` 音量/电源键导航）支持 `type = "xnu"` 与 `type = "efi"`，但因 `SHENG_VENDOR_HW = 0` 且无开源 UFS DXE，当前只能读取打包进 `boot.img` ramdisk 的载荷，看不到 UFS 上的 `winesp`。
- **许可证边界（严格遵守）**：
  - `SharkyWoA/UEFI-sheng` 为 **`AGPL-3.0-or-later`**，`UniXNU/uefi-sheng` 为 **`BSD-2-Clause-Patent`**。
  - 合并二者产出的统一 UEFI **仅限本机个人双系统使用，绝不向任何上游 `UniXNU/*` 仓库提 PR**。

---

## 2. 总体架构：单个 ~3 MiB 统一 UEFI + 共享 `winesp` ESP

### 2.1 为什么“一个启动菜单两边选”同时解决两个痛点

1. **摆脱 201 MiB `boot.img` 体积限制，真正脱离电脑冷启动**：
   - 目前 macOS 测试镜像约 201 MiB，是因为 `uefi-sheng` 没有 UFS 驱动，必须把 `kernel.macho` + `.adt` + `.trustcache` + `.gpuaddon` + `.vroot` + `data.dbr`（~180 MiB）塞进 `boot.img` 的 initrd ramdisk。
   - 一旦统一 UEFI 集成 `ShengUfsHcDxe` + EDK2 `UfsPassThruDxe` + `ScsiBusDxe` + `ScsiDiskDxe` + `Fat.inf`（仍保持 `SHENG_VENDOR_HW = 0`，不加载会黑屏的原厂 `ClockDxe`），UEFI 就能直接读取 UFS LUN0 上的 FAT32 分区。
   - 刷入 `boot_a` 的统一 UEFI 镜像仅约 **3 MiB**（`ramdisk_size = 0`）；macOS 约 180 MiB 启动载荷与 Windows `bootmgfw.efi` 一同放在 UFS 的 FAT32 ESP（`winesp`）里。
   - 已核对 `DarwinBoot.c`（L744–780、L889–980）与 `UniXNUPkg/Library/UniXNULib/Boot.c`（L146）：`DarwinBoot` 与 `UniXNUPkg` 均只依赖 `EFI_SIMPLE_FILE_SYSTEM_PROTOCOL` 读文件，当 `ramdisk_size = 0` 时 `LocateInputs()` 正常跳过 initrd 释放，还可额外省出 ~200 MiB 启动期 DRAM 占用。
2. **保留 `fastboot boot` 开发工作流零干扰**：
   - `UniXNUConfigLoad` 优先检查 `UniXNURamDiskDxe` 发布的 ramdisk 卷，找不到再扫 UFS 上的 `winesp`。
   - 日常开机（无电脑）：ABL → `boot_a`（~3 MiB 统一 UEFI）→ 读 `winesp:\EFI\UniXNU\unixnu.toml` → 图形启动菜单（音量上/下选择，电源键确认）：
     - `macOS 27.3`（`type = "xnu"`，直接从 `winesp` 加载 `kernel.macho` 与 sidecar / `data.dbr`）
     - `Windows 11 ARM64`（`type = "efi"`，触发 Windows 预置钩子后链式启动 `winesp:\EFI\Microsoft\Boot\bootmgfw.efi`）
     - `Restart` / `Power off` / `Fastboot`（通过 `misc` BCB `"bootonce-bootloader"`）
   - 开发调试（接电脑）：随时可继续 `fastboot boot boot-v4-payload.*.img` 临时运行新构建的 macOS 镜像，ramdisk 优先命中，不改 `boot_a` 与 `winesp`。

### 2.2 为什么复用 `winesp`（扩大到 1 GiB）而不新增第 33 个分区

- 官方 `sheng` LUN0 GPT 槽位数为 `npe = 32`：
  - 分区 1–28：官方系统/基带/固件分区（`switch` .. `super`，原样保留）
  - 分区 29：`userdata`（macOS 只读根卷 + `SHNGDATA` + 1 GiB 日志区）
  - 分区 30：`winesp`（FAT32 ESP，从 300 MiB 扩大至 **1 GiB**，同时容纳 Windows `\EFI\Microsoft\*` ~50 MiB 与 macOS `\EFI\UniXNU\*` ~180–200 MiB，留足余量）
  - 分区 31：`winstage`（9 GiB，WinPE 安装中转区；装完 Windows 后可保留作驱动更新或合并回 `win11`）
  - 分区 32：`win11`（Windows 11 ARM64 NTFS）
- **两大好处**：① 严格保持 `npe = 32` 与小米 ABL 兼容；② `UniXNUPkg` 的 `Config->Volume` 直接就是 `winesp`，macOS 与 Windows 两个 `[[entry]]` 位于同一卷，无需在 `Config.c` 引入跨卷查找逻辑。

### 2.3 存储容量分配（须 Phase 0 实机只读核实 SKU）

`UniXNU-sheng/board.toml` 当前记录 `userdata` 为 232.36 GiB（对应 256 GB UFS SKU），但用户询问“各占 256 GB 左右”。动手前须经用户同意运行一次只读 `fastboot getvar partition-size:userdata` 确认实际容量：

| 方案（按实机 UFS 容量） | `userdata` 总量 | macOS 根卷 + `data_gib` + 日志 | `winesp`（共享 ESP） | `winstage` | `win11` |
|---|---|---|---|---|---|
| **256 GB 机型**（`board.toml` 现值） | ~232.36 GiB | 16.4 + **~100** + 1 GiB（留 ~4 GiB 余量） | 1 GiB | 9 GiB | **~100 GiB**（装完回收 `winstage` 可达 ~109 GiB） |
| **512 GB 机型**（若实机为 512 GB） | ~470 GiB | 16.4 + **~215–220** + 1 GiB（约 240 GiB） | 1 GiB | 9 GiB | **~220 GiB**（回收 `winstage` 可达 ~229 GiB） |

> 注：若实机为 512 GB 且现有 `userdata` 已被官方固件占满 ~470 GiB，**仍需核对 `SHNGDATA` 当前实际 LBA 起点**——因为 `NativeUfs` 始终从 `userdata` 末尾倒推窗口起点，一旦缩短 `userdata`，旧 `SHNGDATA` 仍需先备份再重做种子。

---

## 3. 源码审计识别的 7 项核心冲突与精确解法

以下全部基于本地 `UniXNU`、`UniXNU-sheng`、`uefi-sheng` 与 `SharkyWoA/UEFI-sheng` 逐行代码核对：

| # | 冲突点 | 源码证据 | 精确解法 |
|---|---|---|---|
| **1** | **`ShengPcie0Dxe` 与 macOS Wi-Fi（SMMU SID `0x1401`）直接冲突** | `SharkyWoA` `ShengPcie0Dxe.c` 在 DXE 阶段无条件拉起 PCIe0/WCN7850、关闭 GIC ITS，并将 SID `0x1400`/`0x1401` 绑到 Stage-1 identity CB（`SCTLR.M=1`）；macOS `NativeUfs.cpp:1283` 对 `0x1401` 调 `smmuBypassStream()`（`SmmuTakeover.h:61`）会直接 panic `conflicting UFS stream mapping` | **延迟初始化**：将 `ShengPcie0Dxe` 改为注册自定义协议 `gShengWindowsPrepProtocolGuid`，**仅在菜单选中 Windows 11 后**才执行 PCIe0/WCN7850 上电与 SMMU 绑定；选 macOS 时完全不碰 PCIe0 与 `0x1401` |
| **2** | **UFS SMMU SID `0x0060` 交接给 macOS `NativeUfs` 会触发冲突** | `SharkyWoA` `ShengPlatformSecLib.c` 在 `ArmSmmuDetach(SkipStreams)` 中保留 `0x0060` 供 UEFI 读 UFS，同时将 USB/QUP（`0x0040` 等）写入 CB 127；`NativeUfs` `SmmuTakeover.h` 只尝试顶层 8 个 bypass CB，若 `0x0060` 仍留在 ABL 原非顶层 CB 上会直接 panic | ① USB/QUP `BypassStreams` 也移入 `ShengWindowsPrep`（仅 Windows 路径写 CB 127）；② 在 `DarwinBoot` 读完所有文件准备 `ExitBootServices` 前，静默停掉 UFSHCI 队列（`IE=0`、`UTRLRSR=0`、`UTMRLRSR=0`，保持 `HCE=1` 与 `<4 GiB` `UTRLBA` 有效）并调用 `ArmSmmuDetach` 摘除 `0x0060`，还原给 `NativeUfs` 的干净交接态 |
| **3** | **`KernelErrataPatcherLib`（KEP）与 `ReadyToBoot` 事件** | `UniXNUPkg/Boot.c` 对 `type = "efi"` 未发 `EfiSignalEventReadyToBoot()`；Windows 11 26H2（Germanium）必须触发 `ReadyToBoot` 激活 KEP 并打上 `MemoryAttribute.c`（`mWinloadBase - 0x1000` 清 `RO\|XP`、`MAX_LOADER_RANGES = 256`）补丁，否则启动失败 | 仅在 `UniXNUPkg` 引导 Windows 项前调用 `EfiSignalEventReadyToBoot()`；macOS 路径不触发 `ReadyToBoot`，KEP 零介入 |
| **4** | **`ENABLE_SECUREBOOT = 1` 拦截从 UFS 加载 `bootmgfw.efi`** | `UniXNU-sheng/board.toml` 设 `ENABLE_SECUREBOOT = 1`，`SecurityStubDxe` 链接 `DxeImageVerificationLib`，`Boot.c:184` 会对外部卷 EFI 返回 `EFI_SECURITY_VIOLATION`；`SharkyWoA/UEFI-sheng` 不启用该宏 | 统一 UEFI 置 `ENABLE_SECUREBOOT = 0`（macOS 不依赖 UEFI Secure Boot，其内核与插件校验由 `DarwinBoot` / `trustcache` / `vroot` 自行完成） |
| **5** | **`MemoryMapLib.c` 12 GiB 动态映射与无 ramdisk 兼容** | 本地 `uefi-sheng @ 1f116c58` 的 `ShengPrepareMemoryMapFromFdt()` 在 `!ShengInitrd()` 时直接 `return` 回退静态表，且缺少 UFS/GCC/PCIe0 四个 MMIO 映射；`SharkyWoA` 版本补齐了 4 项 MMIO 与可选 `HasInitrd`，并保留 `HyperOS3 VM Reserved 0xF3800000` | 基于本地 12 GiB `MemoryMapLib.c`（保留 `0x8C0000000..0xB00000000` 9 GiB 窗口与 M6.0 R1 回收），合入 4 项 MMIO、可选 `ShengInitrd`、`HyperOS3 VM Reserved` 核对；确认 `ShengBootMemoryDxe` 不向 Windows 暴露非法内存洞 |
| **6** | **看门狗（`ShengBootGuardDxe`）、GPT `pelba` 保护与 `slot-retry-count:a`** | 本地 `ShengBootGuardDxe` 在 `ExitBootServices` 只喂狗不关狗（供 macOS `uefi-watchdog=1` 接管），Windows 不喂该看门狗会被硬复位；Windows 11 26H2 `partmgr.sys` 存在改坏 4K LUN 主 GPT `PartitionEntryLBA` 的 bug；直刷 `boot_a` 冷启动会递减 `slot-retry-count:a` | 在 `ShengWindowsPrep` 内：① 调 `BR_WDT_DISABLE` 关闭看门狗（避免 Windows 30 s 复位）；② 执行 `ShengRepairAllUfsGptHeaders()`（防 GPT `pelba` 损坏）；③ 每次开机刷新 `boot_a` GPT 属性 `tries_remaining=7, successful=1`（严守不切槽位 b、重试计数不掉线的规则）；不向 HyperOS 3 写 PMIC SDAM `0x04`，测试回退用 `misc` BCB `"bootonce-bootloader"` |
| **7** | **启动画面清屏与控制台输出隔离** | `FrameBufferSerialPortLib` 的 Mu-Silicium/KEP 调试输出会覆盖 Windows 启动转圈画面 | 选 Windows 路径前执行 GOP 全屏清黑并屏蔽 `FrameBufferSerialPortLib` 屏幕绘制（仍可写内存环形日志 `0xA7605000` 便于排错）；菜单阶段由 `UniXNUPkg` 图形 UI + `ShengKeyInputDxe`（音量键/电源键）接管 |

---

## 4. 分阶段安全实施路线（逐步验证，零盲刷）

每一步进入实机写入前均须获用户当次明确同意：

### Phase 0 — 只读实机核查（平板零写入）
- 经用户同意后，在 fastboot 下执行只读探测：
  - `fastboot getvar partition-size:userdata`（确认 256 GB 还是 512 GB）
  - `fastboot getvar partition-size:boot_a`
  - `fastboot getvar current-slot`、`fastboot getvar slot-retry-count:a`
- 在当前 macOS（或只读工具）下核对 LUN0 现行 GPT（并与 `/Volumes/UniXNUBuild/rom/` 内官方 `OS3.0.305.0` `gpt_both0.bin` 逐项比对分区 1–28 的 Unique GUID）。

### Phase 1 — macOS 用户数据完整备份
- 按 [`2026-12-05-sharkywoa-sheng-coexist.md`](2026-12-05-sharkywoa-sheng-coexist.md) 第 4 节，通过 SSH `rsync -aH --numeric-ids` 备份 `/Users` 与 `/Applications` 至电脑并抽检核对。

### Phase 2 — 构建统一 UEFI 并先用 `fastboot boot` 零风险验收 macOS 路径
- 在独立本地分支/工作树（例如 `uefi-sheng-dualboot` + 本地 `UniXNU` 补丁，**不污染上游 PR 分支**）集成：
  1. `ShengUfsHcDxe` + `UfsPassThruDxe`（`SkipLinkStartup` SSU 唤醒 + SIMPLE 任务属性）+ `ScsiBusDxe` + `ScsiDiskDxe`（2 MiB 传输上限）
  2. `AcpiTableDxe` + `AcpiPlatformDxe` + 7 份 `sheng` ACPI 表 + KEP Germanium 补丁
  3. 延迟协议 `ShengWindowsPrepDxe`（封装 `ShengPcie0Dxe`、Windows SMMU bypass、`BR_WDT_DISABLE`、GPT 保护、`slot_a` 刷新、GOP 清黑、`ReadyToBoot`）
  4. `DarwinBoot` macOS pre-EBS UFSHCI 静默 + `0x0060` SMMU detach 钩子；`UniXNUPkg` 选 Windows 项时先调用 `ShengWindowsPrep`；`UniXNUConfigLoad` 保持 ramdisk 优先于 UFS
  5. `ENABLE_SECUREBOOT = 0`、12 GiB `MemoryMapLib` 合并与 `PcdPlatformType` 验证
- **仅用 `fastboot boot`（不刷 `boot_a`、不改 `partition:0`）上板验证**：
  - 菜单正常点亮、音量/电源键可选、能枚举 UFS LUN0；
  - 选 macOS 能正常进桌面，`hw.memsize = 10.32 GiB`，`NativeUfs` 与 Wi-Fi `en0` / GPU / 音频全部零回归。

### Phase 3 — 重划 LUN0 分区、重建较小 macOS Data、安装 Windows 11 ARM64
- **绝不直接运行 `SharkyWoA/installer/install.sh`**。
- 基于 Phase 0 实机核对过的 LUN0 GPT（`OS3.0.305.0`，`npe=32`），生成精确的 `gpt_both0.bin`（`userdata` + **1 GiB `winesp`** + 9 GiB `winstage` + `win11`），先留存原表备份，经用户同意后再 `fastboot flash partition:0`。
- 用新 `data_gib` 生成 macOS Data 种子，启动 macOS 初始化 Data 并拷回 Phase 1 备份、核验通过。
- 用 `SharkyWoA` 的 WinPE payload 仅格式化并安装 Windows 11 26H2 ARM64 到 `win11` + `winesp`（验证不触碰 `userdata`）。

### Phase 4 — 部署 `winesp:\EFI\UniXNU\`、双系统菜单 `fastboot boot` 联调、最后刷入 `boot_a`
- 将当前稳定版 macOS 载荷（`unixnu.toml`、`Payloads/kernel.macho`、`.adt`、`.trustcache`、`.gpuaddon`、`.vroot`、`data.dbr`）拷入 `winesp:\EFI\UniXNU\`，在 `unixnu.toml` 同时配置 `macOS 27.3` 与 `Windows 11 ARM64` 两项。
- 先用 `fastboot boot unified-uefi-3mb.img`（无 ramdisk）实机验证：
  - 选 **macOS 27.3** → 冷启动直达桌面（UFS/Wi-Fi/GPU/音频/10.32 GiB 内存全绿）；
  - 重启再选 **Windows 11 ARM64** → 冷启动直达桌面（UFS/WCN7850 Wi-Fi/Adreno 740/音频/触控/键盘/12 GiB 内存全绿，运行 >5 min 无看门狗复位）；
  - 确认 `slot-retry-count:a = 7` 且 LUN0 GPT `pelba = 2` 未被破坏。
- 双系统 `fastboot boot` 全绿后，经用户当次明确同意再 `fastboot flash boot_a unified-uefi-3mb.img` 完成彻底脱离电脑的双系统启动菜单。
