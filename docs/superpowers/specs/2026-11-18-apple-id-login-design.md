# 设计文档：小米平板 6S Pro（sheng）macOS 27.3 Apple ID 登录与子服务打通方案

- 日期：2026-11-18
- 状态：Approved（2026-11-18 用户审阅通过）
- 目标环境：小米平板 6S Pro（`sheng`，SM8550，12 GiB 本机配置），UniXNU `macos-27.3-26C5035r`
- 前置排查依据：[`docs/superpowers/specs/2026-11-18-apple-id-login-investigation.md`](2026-11-18-apple-id-login-investigation.md)

---

## 1. 背景与目标（Intent & Why）

当前平板上的 macOS 27.3 在输入 Apple ID 账号密码之前的本机设备令牌（Anisette）签发收尾阶段即报错 `ADIProvisioningEnd failed. Error: -43004`（`AKAnisetteError -8004`），同时 `com.apple.fairplayd` 陷入退出码 `0` 的高频拉起循环（单次开机累计 782 次），导致任何 Apple ID 都无法登录。

静态与实机只读排查已确认三项关键事实：
1. **苹果服务端在配置阶段已正常返回 HTTP 200**，失败完全发生在本地驱动分流与内核扩展缺失：`board.toml` 设置的全局 `vmm-present = 1` 使 `kern.hv_vmm_present` 返回 `1`，导致 **`adid`、`fairplayd`、`fairplaydeviceidentityd` 三个守护进程全部只向 IOKit 查找不存在的虚拟机半虚拟化驱动 `AvpFairPlayDriver` 而不回退 `com_apple_driver_FairPlayIOKit`**；同时 `profile.toml` 未预链接 `com.apple.driver.FairPlayIOKit`（在已编译内核 `mach.development.bcm2837.unstripped.noctf` 上静态核验该 kext 的 418 个外部未定义符号缺失数为 **0**）。
2. **`akd` 在 `kern.hv_vmm_present = 1` 下会进入虚拟机宿主身份检查**：宿主 `AppleVirtualPlatform.framework` 核查表明，当用户态读到 `kern.hv_vmm_present = 1` 时，`akd` 会调用 `AppleVirtualPlatformGuestCopyStrongIdentityData` 索要由真 Mac 宿主机 SEP 签发的 `HostCertificate`（`AVPIdentity`）；而本机并非运行在真 Mac 上的虚拟机，不存在宿主机 SEP 证书。反查 XNU `bsd/kern/hvg_sysctl.c` 证实，内核 `AMFI` 直接读设备树 `/defaults/vmm-present`，而用户态统一经独立的 `sysctl_vmm_present()` 读取 `kern.hv_vmm_present`，二者可在内核内干净解耦。
3. **`FairPlayIOKit` 请求的 `0x899`（`2201`）属于每机本地包裹密钥而非苹果全局秘密**：反查 `26C5035r` 内核 `AppleS8000AES` 的 `gSpecialKeySeeds` 与 `IOAESAccelerator::createSpecialKeys` 证实，选择器 `2201`（`0x899`）的父密钥为 `2000`（每机独立熔断 UID1，苹果服务端不可知），与 `UniXNU/drivers/SoftwareAES/NativeAES.cpp` 已基于 `/chosen/unique-chip-id` 软件派生的引导 nonce 密钥 `2212`（`0x8a4`）完全同源，仅用于包裹落盘在 `/private/var/db/fpsd` 与 `/private/var/db/adi` 的本地状态；而固件/媒体 DRM 解密用的 `2209`（`0x8a1`）父密钥为 `1001`（全芯片共享秘密 GID1）。

本方案的目标是：**对标苹果官方 Apple Silicon macOS 虚拟机支持的 Apple ID 能力范围**，在不破坏现有内核安全/显示前提、不冒用真机身份的前提下，打通系统 Apple ID 登录、iCloud 核心数据同步与 Xcode 开发者账号登录；并在此基础上分阶段把 Mac App Store 与 iMessage/FaceTime 的本地链路推进到苹果服务端硬件证明边界为止。

---

## 2. 范围界定（Goals, Non-Goals & Anti-Goals）

### 2.1 目标（Goals）
1. **消除本地 Anisette 与 FairPlay 守护进程阻塞**：预链接原装 `com.apple.driver.FairPlayIOKit`，消除 `fairplayd` 反复拉起循环与 `adid` 的 `ADIProvisioningEnd -43004`，完成 `/private/var/db/adi` 与 `/private/var/db/fpsd` 本地状态跨重启持久化及 OTP 生成。
2. **跑通核心 Apple ID 能力（第一阶段保底目标）**：
   - `System Settings` 成功登录 Apple ID（`akd`、`secd` 钥匙串同步基础项正常）；
   - **iCloud 基础同步可用**：iCloud 云盘（`bird` / `cloudd`）、备忘录、提醒事项、日历、通讯录、Safari 书签等不强依赖硬件 BAA 的同步服务正常工作；
   - **Xcode 开发者账号可用**：在 Xcode `Settings -> Accounts` 登录 Apple ID，正常拉取团队信息、开发证书与 Provisioning Profile。
3. **尽力打通 App Store 与 iMessage/FaceTime 本地链路（第二阶段探索目标）**：
   - 排查并消除 `appstored` / `storeaccountd`（Mac App Store）与 `apsd` / `identityservicesd`（Apple 推送与 iMessage/FaceTime）在平板本机侧一切可修复的阻塞（进程虚拟化分支错配、本地包裹密钥缺口、NVRAM 非易失持久化等），直至请求真正送达苹果服务端并拿到成功结果或明确的服务端硬件证明拒绝码。

### 2.2 非目标（Non-Goals）
1. **硬件 SEP 独占能力**：Apple Pay / 钱包（`passd`）、硬件级查找与激活锁（`findmydeviced`）、Apple Watch 解锁、硬件绑定通行密钥（Passkeys）及第三方 App `AppAttest`。
2. **依赖芯片共享秘密 GID（`parent = 1001`，如 `0x8a1`）的 FairPlay 内容 DRM**：Apple TV+、Apple Music DRM 曲目、Apple Arcade、加密电子书，以及直接运行 FairPlay 加密的 iOS/iPadOS 应用。
3. **依赖 App Store 下载安装 Xcode 本体**：若 App Store 因服务端设备证明限制无法下载，Xcode 本体仍走 Safari 从 `developer.apple.com` 下载 `.xip` 安装（配合独立的 `/Library/Apple` 可写目录修复）。

### 2.3 禁区与反目标（Anti-Goals）
即使技术上能让某些服务多走一步，以下做法一律禁止（触碰即视为方案失败）：
1. **不冒用真机身份、不伪造硬件证明**：不抓取或填写真实 Mac 的序列号（`IOPlatformSerialNumber`）、主板码（`MLB`）或激活记录；不伪造 SEP/UCRT/BAA 证书链或宿主机 SEP `AVPIdentity`（`HostCertificate`）；不在 `NativeAES` 中填入提取自苹果硬件的 GID 密钥字节。
2. **不泄露任何本机与账号隐私**：`unique_chip_id`、Hardware UUID、Provisioning UDID、局域网 IP、SSH 凭据、测试或个人 Apple ID、未脱敏原始日志绝不进入任何仓库、提交说明、PR 或文档。
3. **不拿主账号冒险首测、不破坏现有系统稳定性**：首次实机登录验证必须使用**独立的测试小号 Apple ID**，防止不完整握手触发苹果风控波及主账号；不得改动全局 `/defaults/vmm-present = 1` 导致 `AMFI` panic、`watchdogd` 崩溃或 `WindowServer` 退回半精度扫描。

---

## 3. 系统与工程约束（Constraints）

1. **虚拟化标志双重依赖约束**：
   - 内核 `AMFI` 在启动早期读取设备树 `/defaults/vmm-present`（若缺失会等待不存在的 `ApplePMGRNub` 并以 `"AMFI: No PMGR"` panic）；`watchdogd` 与部分框架读取 `sysctl` `kern.hv_vmm_present` 跳过物理外设断言。因此设备树 `[adt.defaults.u32] "vmm-present" = 1` 与默认全局 `kern.hv_vmm_present = 1` 必须保留。
2. **XNU 进程名长度陷阱（关键实现约束）**：
   - XNU 的 `proc->p_comm`（`MAXCOMLEN`）上限仅为 **16 字节**，会将 `fairplaydeviceidentityd`（23 字符）截断为 `fairplaydeviceid`、将 `identityservicesd`（17 字符）截断为 `identityservices`。内核按进程名过滤时**必须使用 `proc_best_name(p)`（读取 `p->p_name`，上限 `2 * MAXCOMLEN = 32` 字节）**。
3. **引导参数字节预算与覆盖优先级**：
   - 引导加载器命令行上限为 1000 字节（当前 `sheng` 9 GiB 窗口标准参数已超 900 字节）。常驻开关必须放入 `UniXNU-sheng/package/BootWatchdogPolicy.c` 的 `PE_builtin_boot_args[]`（`#if XNU_TARGET_OS_OSX` 段，占 0 字节命令行预算）；XNU 的 `PE_parse_boot_arg_str` / `PE_parse_boot_argn` 优先读取命令行再回退 `PE_builtin_boot_args`，因此仍可用 `make-payload-variant.py --arg` 在不重编内核的前提下覆盖测试。
4. **平板操作与仓库边界规范（`CLAUDE.md`）**：
   - 所有上机测试仅使用内存态 `fastboot boot`，每次执行前必须取得用户当次明确同意，并先核查 `slot-retry-count:a`（`<= 4` 时执行 `fastboot set_active a`），严禁触碰槽位 `b` 或刷写 `userdata`。
   - 通用内核/驱动改动落在 `UniXNU` 与 `UniXNU-sheng` 本地 `main`，提交使用用户身份、英文 Conventional Commits、零 AI 署名，未获用户许可不推送、不开 PR。

---

## 4. 备选路线对比与选型结论（Approaches）

底层共有前置项为：**预链接原装 `com.apple.driver.FairPlayIOKit`** ＋ **`NativeAES.cpp` 支持基于 `unique-chip-id` 的 `0x899` 本地包裹密钥**。围绕如何解决 `vmm-present = 1` 引发的用户态分流与上层服务链路，评估了三条路线：

| 路线 | 核心做法 | 优势 | 劣势与风险 | 结论 |
| --- | --- | --- | --- | --- |
| **路线一（已选定）**：内核按进程名屏蔽 `kern.hv_vmm_present` ＋ 两阶段推进子服务 | 保留设备树 `/defaults/vmm-present = 1`；在 XNU `bsd/kern/hvg_sysctl.c` 的 `sysctl_vmm_present()` 按启动参数 `vmm-hide=...` 对指定守护进程返回 `0`，使其直连原装 `FairPlayIOKit` 并跳过 `AVPIdentity` 宿主机证书请求；分两阶段验证核心登录与 App Store / iMessage | 100% 复用苹果原装 `FairPlayIOKitUserClient` 全部 27 个方法，零 ABI 猜测；不改系统签名二进制偏移；可通过 `--arg vmm-hide=...` 零重编在实机做实体机/VM 通道 A/B 对照 | 需在 `UniXNU` 维护一个约 40 行的 XNU `hvg_sysctl.c` 补丁，并注意用 `proc_best_name` 处理 >16 字符进程名 | **采用** |
| **路线二**：内核自研 `AvpFairPlayDriver` 转发驱动 | 不改 `hvg_sysctl.c`，全员保持 `hv_vmm_present = 1`；编写 `AvpFairPlayDriver` / `AvpFairPlayUserClient` 将 `selector 0x1a` 等调用转发给 `FairPlayIOKit` | 不碰 XNU `sysctl`，系统所有进程看到统一的虚拟机标志 | ① `akd` 仍处于 VM 分支，会继续索要不存在的真 Mac 宿主机 SEP `HostCertificate`（`AVPIdentity`），极易卡死登录；② 实机 IPSW 无 `AvpFairPlayDriver` 二进制可供核对，`fairplayd` / `fairplaydeviceidentityd` 的其余 selector 存在 ABI 盲区 | 放弃 |
| **路线三**：内核 `text_fixups` 按偏移改写守护进程分支 | 仿照 `WindowServer` 8-bit 修复，在签名页验证时按文件偏移把 `adid`、`fairplayd`、`fairplaydeviceidentityd`、`AppleVirtualPlatform` 的分支指令改为固定走实体机路径 | 零运行时 `sysctl` 判断开销 | `adid` 与 `fairplayd` 启用重度 OLLVM 控制流平坦化与常量混淆，硬编码二进制偏移极脆弱，OS 小版本升级即全部失效 | 放弃 |

---

## 5. 详细技术方案（Architecture & Staged Design）

方案按**两阶段门控**实施：第一阶段以最小、最稳的内核与驱动改动跑通 Anisette、系统登录、iCloud 与 Xcode 账号；第二阶段基于第一阶段实机日志，定点打通 App Store 与 iMessage/FaceTime 的本地环节。

```
                     设备树 /defaults/vmm-present = 1
                                   │
             ┌─────────────────────┴─────────────────────┐
             ▼                                           ▼
     内核 AMFI (IODTGetDefault)               XNU sysctl_vmm_present()
     直接读到 1，不等待 ApplePMGRNub          检查 proc_best_name(req->p) 是否命中 vmm-hide
                                                         │
                                     ┌───────────────────┴───────────────────┐
                                     │ 未命中（watchdogd / WindowServer 等） │ 命中（adid / fairplayd /
                                     ▼                                       │ fairplaydeviceidentityd / akd ...）
                          kern.hv_vmm_present = 1                            ▼
                          保持现有平台稳定性零回归                 kern.hv_vmm_present = 0
                                                                 ├─ adid / fairplayd / fairplaydeviceidentityd
                                                                 │    └─ 原装实体机路径打开 FairPlayIOKit
                                                                 │         └─ NativeAES (0x899 <- unique-chip-id)
                                                                 └─ akd 跳过 AVPIdentity 宿主机 SEP 证书检查
                                                                      └─ 走标准 Anisette + SRP/GSA 登录
```

### 5.1 第一阶段：核心链路打通（Anisette + 系统登录 + iCloud + Xcode 账号）

#### 组件 1：`FairPlayIOKit` 纳入 macOS 27.3 内核预链接（`UniXNU`）
- **改动位置**：`UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml`
- **具体改动**：在 `["kernel"."prelink"]` 的 `roots` 列表中加入 `"com.apple.driver.FairPlayIOKit"`，附上简明英文注释说明其为 `adid`、`fairplayd`、`fairplaydeviceidentityd` 提供 `com_apple_driver_FairPlayIOKit` / `FairPlayIOKitUserClient` 服务且仅依赖 KPI。
- **静态前提确认**：`26C5035r` `kernelcache.decompressed` 中该 kext 全部 795 处重定位与 418 个导入符号均指向 `com.apple.kernel`，与当前已编译 XNU 内核比对缺失符号为 0，无需额外排除元类依赖。

#### 组件 2：`NativeAES` 支持 UID1 同源本地包裹密钥与被拒选择器观测（`UniXNU`）
- **改动位置**：`UniXNU/drivers/SoftwareAES/NativeAES.cpp`（及板级诊断导出 `UniXNU-sheng/package/BootDiagExport.c` 或只读 `sysctl`）
- **密钥边界规则**：
  1. **保留现有不变**：明文软件键 `selector == 0`，以及引导 nonce 键 `selector == 0x8a4`（`2212`）继续使用原标签 `"UniXNU software AES key 0x8a4"` + `/chosen/unique-chip-id` 的 SHA-256 前 16 字节，确保已有行为逐字节兼容。
  2. **新增 `0x899`（`2201`）本地包裹键**：当 `key->selector == 0x899 && key->bits == 128` 时，使用域分离标签 `"UniXNU software AES key 0x899"` + `/chosen/unique-chip-id`（8 字节）计算 SHA-256 取前 16 字节作为 AES-128-CBC 密钥，`isKeySupported(unsigned selector)` 同步对 `0x899` 返回 `true`，并维护独立原子计数 `native_aes_fairplay_key_uses`。
  3. **严守 GID / 原始硬件键拒绝边界并增强可观测性**：对 `2209`（`0x8a1`，`parent = 1001` GID1 固件/媒体密钥）、`1000`/`1001`（原始 GID）、`2000`（原始 UID）以及其它未显式启用的 selector 一律继续返回 `kIOReturnUnsupported`（`0xe00002c7`）；同时新增 `native_aes_last_unsupported_selector`（记录最近一次被拒的非零 `key->selector` 值，不含任何密钥材料），方便实机一眼看出是否还触发了其它 `parent = 2000` 的本地包裹 selector，避免盲猜。

#### 组件 3：XNU `kern.hv_vmm_present` 按进程名过滤补丁（`UniXNU`）
- **改动位置**：新增补丁 `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-vmm-present-proc-filter.patch`，并追加到 `profiles/os/macos-27.3-26C5035r/patches/xnu/series` 末尾。
- **核心逻辑（`bsd/kern/hvg_sysctl.c` 的 `sysctl_vmm_present`）**：
  1. 先按原逻辑执行 `IODTGetDefault("vmm-present", &vmm_present, sizeof(vmm_present))`。
  2. 若 `vmm_present != 0` 且 `req != NULL && req->p != NULL`：
     - 首次调用时通过 `PE_parse_boot_arg_str("vmm-hide", vmm_hide_list, sizeof(vmm_hide_list))` 读取逗号分隔的进程名列表（缓冲区 256 字节；若未配置或值为 `"none"` / `"0"`，则不屏蔽任何进程）。
     - 取 `const char *pname = proc_best_name(req->p)`（支持最长 32 字符进程名，精确覆盖 23 字符的 `fairplaydeviceidentityd` 与 17 字符的 `identityservicesd`）。
     - 按逗号边界做**精确全名匹配**（禁止子串误匹配，例如 `"akd"` 绝不匹配 `"pakd"`）；命中时令本次返回的局部 `vmm_present = 0`，并原子递增诊断计数 `native_vmm_hide_hits`。
  3. 同步暴露只读 `sysctl`（如 `kern.unixnu_aes_fairplay_stats` 或单独只读项，具体命名留给实现者统一规划）以便上机通过 `tablet-ssh.py` 非特权直接读取 `native_vmm_hide_hits`、`native_aes_fairplay_key_uses`、`native_aes_unsupported_key`、`native_aes_last_unsupported_selector`。

#### 组件 4：板级内建默认参数与 A/B 切换能力（`UniXNU-sheng`）
- **改动位置**：`UniXNU-sheng/package/BootWatchdogPolicy.c`（`#if XNU_TARGET_OS_OSX` 下的 `PE_builtin_boot_args[]`）及 `UniXNU-sheng/porting.toml`。
- **默认配置**：在 `PE_builtin_boot_args[]` 末尾追加：
  `vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd`
  - 命令行开销为 **0 字节**；
  - 若实机测试需要对比 `akd` 保持 `hv_vmm_present = 1`（纯 VM 登录流）与 `0`（实体机登录流），只需执行 `make-payload-variant.py --arg vmm-hide=adid,fairplayd,fairplaydeviceidentityd` 生成变体镜像即可，**无需重新编译内核**。

#### 第一阶段验收判据（进入第二阶段的前提）
1. **主机验证全绿**：
   - `vmm-hide` 解析与匹配逻辑主机 C 单测（含空串、`none`、首尾项、相似前缀防误判、`fairplaydeviceidentityd` >16 字符完整匹配）在 ASan+UBSan 下通过；
   - `NativeAES` `0x899` 派生确定性、`0x8a4` 回归一致性、GID/未知 selector 拒绝与 `last_unsupported_selector` 记录单测通过；
   - `BootWatchdogPolicy.c` 双目标（OSX/iOS）编译与长度边界检查通过；`test_macos27_system_integration.py`、`check-unixnu.py`、`porting-record.py check` 全部通过；
   - `./unixnu build kernel payload --os macos-27` 零错误构建出新测试镜像，核对符号与段落无误。
2. **实机验证（获用户当次明确同意后 `fastboot boot`，使用测试小号 Apple ID）**：
   - 登录前：`ioreg` 存在 `com_apple_driver_FairPlayIOKit`；`launchctl print system/com.apple.fairplayd` 不再疯狂重启；触发一次配置请求后 `adid` 不再报 `-43004`，`ADIProvisioningEnd` 成功，`/private/var/db/adi` 生成，重启一次后令牌仍有效；
   - 测试小号登录：`System Settings` 完成 Apple ID 登录；iCloud Drive（`bird`）与备忘录完成双向同步测试；Xcode（或开发者账号接口）成功拉取账号团队信息。

---

### 5.2 第二阶段：Mac App Store 与 iMessage/FaceTime 本地打通（实证驱动）

在第一阶段通过后，针对 `appstored` / `storeaccountd` 与 `apsd` / `identityservicesd` 按“先零重编探明断点、再定点修本地缺口、遇服务端硬件证明即止步”推进：

1. **零重编双变体实机取证**：
   - 在现有镜像（变体 2A：`vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd`）与扩展变体（变体 2B：通过 `--arg` 令 `vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd,appstored,storeaccountd,apsd,identityservicesd`）下，分别用测试小号尝试：
     - 打开 `App Store.app` 登录并下载一个免费无 DRM 工具类应用；
     - 打开 `Messages.app` / `FaceTime.app` 尝试激活登录。
   - 只读采集脱敏日志：`appstored`、`storeaccountd`（`ASDErrorDomain` / Commerce 报错）、`apsd`（APNs 推送连接与客户端证书状态）、`identityservicesd`（`IDSBAASigner` / 注册错误码）、`fairplaydeviceidentityd` 及内核 `last_unsupported_selector`。

2. **按实测根因定点补齐本地缺口（仅在日志证实命中时实施）**：
   - **情形 A — 命中其它 `parent = 2000` 本地包裹 selector**：若 `last_unsupported_selector` 显示 `fairplaydeviceidentityd`（`ucSendFPDIMessage`）或 `appstored` 请求了 `AppleS8000AES` `gSpecialKeySeeds` 中其它 `parent = 2000`（UID1 派生）选择器（如 `2204`/`0x89c`、`2203`/`0x89b` 等），按相同 `unique-chip-id` 域分离方式加入 `NativeAES.cpp`（**绝不添加 `parent = 1001` 的 `2209`/`0x8a1` 或原始 `1000`/`1001`/`2000`**）。
   - **情形 B — `IODTNVRAM` 易失导致推送/FairPlay 同步状态跨重启丢失**：当前 `make-sheng-adt.py` 注入的 `empty_nvram_proxy` 是纯内存 CHRP 块，重启即清空，而 `FairPlayIOKit`（引用 `IONVRAM-FORCESYNCNOW-PROPERTY`）及 `apsd`/系统服务可能读写 NVRAM 变量。若实测日志出现 NVRAM 键值丢失引发二次启动重认证失败，则在 `UniXNU` 桌面运行时增加非特权风险可控的开机恢复/关机同步守护任务（仅同步白名单应用层 NVRAM 键至 `/private/var/db/unixnu/nvram.plist`，绝不触碰 `boot-args` 等引导控制键）。
   - **情形 C — 网卡与平台属性核验**：`ShengEthernet`（`en0`）已设置 `IOBuiltin = true` 与基于 `unique-chip-id` 的固定单播 MAC，`IOPlatformUUID` 亦由 `unique-chip-id` 稳定生成。若某个本地框架仅因 `IOPlatformExpertDevice` 缺少某项非身份型格式属性而空指针/早退，只做如实本机属性补齐，**绝不填入任何真机序列号或 GenSMBIOS 算号三码**。

3. **明确止损线（Stop Criteria）**：
   - 一旦本地 IOKit、AES 包裹、网络 `en0`、钥匙串与守护进程调用全部畅通，错误明确落在：
     - 苹果服务端拒绝无 SEP UCRT / BAA 硬件证书链（例如 `DeviceIdentityIssueClientCertificateWithCompletion` 因 `mobileactivationd` 为 `unixnu-absentd` 无法签发硬件证书，且服务端拒绝软件回退）；
     - 或苹果服务端校验出厂序列号账本 / GID FairPlay DRM（`0x8a1`）；
   - 即判定已抵达**无 SEP 非苹果硬件的客观物理边界**，保留已打通的全部本地能力，将精确错误域与错误码归档进 `HANDOFF.md` 后收口，不做任何越界伪造。

### 5.3 本方案拟定的工程默认决策（作者拟定，供用户审阅确认）

除用户在对话中明确拍板的范围与路线一外，以下四项具体工程取舍为作者拟定的默认方案，审阅时可随时调整：
1. **内核进程名匹配采用 `proc_best_name(req->p)`（32 字节）而非 `p_comm`（16 字节）**：避免 `fairplaydeviceidentityd`（23 字符）与 `identityservicesd`（17 字符）被 16 字节上限截断导致过滤静默失效。
2. **第一阶段内建默认屏蔽列表定为 `vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd`**：写入 `BootWatchdogPolicy.c` 的 `PE_builtin_boot_args[]` 省去命令行字节，同时保留 `--arg vmm-hide=...`（含 `vmm-hide=none`）零重编覆盖能力。
3. **第一阶段 `NativeAES` 仅先开放 `0x899`（`2201`），其余靠计数器实证按需开放**：保持现有 `0x8a4` 标签与行为逐字节不变，不为猜测的 selector 提前加派生逻辑，而是通过新增 `native_aes_last_unsupported_selector` 在实机直接观测是否还触发其它 `parent = 2000` 本地包裹键。
4. **首次实机登录强制使用独立测试小号 Apple ID**：先用小号跑通令牌签发与子服务探针，确认无异常风控后再由用户决定是否换用日常账号。

---

## 6. 留给实现阶段自主决定的细节（Left to the Builder）

1. **诊断指标暴露形式**：`native_vmm_hide_hits`、`native_aes_fairplay_key_uses`、`native_aes_unsupported_key`、`native_aes_last_unsupported_selector` 合并为一个结构化文本只读 `sysctl`（如 `kern.unixnu_fairplay_diag`，与现有 `kern.unixnu_touch_diag` / `kern.unixnu_wifi_log` 风格一致）还是拆成独立整数 `sysctl`，由实现者按代码最简原则决定。
2. **主机单测组织方式**：`vmm-hide` 字符串匹配逻辑可抽成独立纯 C 内联头或直接在 `UniXNU/tests/macos/` 下以主机编译测试驱动（像 `check-boot-watchdog-policy.py` 一样），保证 ASan+UBSan 可直接运行。
3. **测试镜像编号**：按构建时刻工作区最新镜像编号顺延（当前已有 `cd22`，顺延为 `cd23-...` 或经用户确认合入下一轮整包），不覆盖已有只读溯源备份。
