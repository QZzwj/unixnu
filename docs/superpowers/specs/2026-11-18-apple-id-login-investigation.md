# 调研记录：小米平板 6S Pro（sheng）macOS 27.3 Apple ID 登录排查与可行性边界

- 日期：2026-11-18
- 目标环境：小米平板 6S Pro（`sheng`，SM8550，12 GiB），UniXNU `macos-27.3-26C5035r`（现场运行镜像 `cd20-s2`，内核 `25.5.0` / `26C5035r`，只读调查，未修改平板、未重打或刷写镜像）
- 相关约束：
  - **绝对红线**：不让平板冒用另一台真 Mac 的序列号或激活身份，不伪造硬件证明。
  - **保密红线**：本文件与后续提交均不记录芯片号（`unique_chip_id`）、序列号、Hardware UUID、Provisioning UDID、局域网 IP、SSH 凭据或未脱敏原日志。

---

## 1. 一句话结论

Apple ID 登录当前卡在输入账号密码**之前**的本机 Anisette（设备令牌）签发收尾阶段 `ADIProvisioningEnd failed. Error: -43004`。苹果服务端在 `StartProvisioning` 与 `EndProvisioning`（HTTP 200，`1849 bytes`）阶段均已正常应答；`-43004` 是在 `adid` 内本地发生的，原因有直接关联的两层：

1. **虚拟化标志分流（首要直因）**：`UniXNU-sheng/board.toml` 为满足 AMFI、`watchdogd`、MobileGestalt 与 QuartzCore 等系统前提条件，在设备树 `[adt.defaults.u32]` 中设置了 `"vmm-present" = 1`，使平板 `kern.hv_vmm_present` 实测为 `1`。主机 `27.2` `adid` 静态反汇编（`arm64e`）与平板现场 `-43004` 报错相互印证：`adid` 在 `0x1000208fc..0x100021974` 中按开关（`[x8] == 0x40` vs `!= 0x40`）将驱动查找分为 VM 透传驱动 `AvpFairPlayDriver`（`w25 == 0`）与物理机驱动 `com_apple_driver_FairPlayIOKit`（`w25 == 1`），并包含 `_sysctlbyname`（`0x100001460`）及 `"kern.hv_vmm_present"` 字符串引用；在平板 `kern.hv_vmm_present == 1` 环境下，实机返回 `-43004` 证明 `adid` 命中了 `0x100021934` 的 `eq`（`AvpFairPlayDriver`）分支，因此**只**向 IOKit 查询不存在的虚拟机透传驱动 `AvpFairPlayDriver`（Apple Virtualization VirtIO `0x1a08106b`），在 `IOIteratorNext` 返回 `0` 后**不会回退查询** `com_apple_driver_FairPlayIOKit`，直接返回 `0x00587c93`（经内部基数 `0x0059248f` 还原即 **`-43004`**）。注：从 `sysctlbyname("kern.hv_vmm_present")` 到 `0x100016cf0` 传入 `[x8]` 的中间混淆搬运链未逐行动态单步跟踪，该关联由 `AvpFairPlayDriver` 语义与实机 `-43004` 结果共同印证。
2. **原生内核扩展未预链接**：即使走物理机分支（`com_apple_driver_FairPlayIOKit`），`UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml` 的 `kernel.prelink.roots` 当前也没有包含 `com.apple.driver.FairPlayIOKit`。同时这也解释了为何平板上 `com.apple.fairplayd`（`HostSpecialPort 17 = com.apple.unfreed`）已经累计尝试拉起 **782 次** 并均以退出码 `0` 退出。

即便解决 `-43004`，后续仍然依赖：
- `com.apple.driver.FairPlayIOKit` 运行期向 `IOAESAccelerator` 请求硬件密钥选择器（如上游 `raphael` `21H461` 实测记录中 `fairplayd` 全量触发选择器 `2201` / `0x899`），而 SM8550 没有苹果出厂熔断硬件 AES 密钥（UID/GID），`UniXNU/drivers/SoftwareAES/NativeAES.cpp` 故意只支持明文软件密钥（`0`）与基于 `/chosen/unique-chip-id` 派生的引导 nonce 密钥 `0x8a4`，其余硬件选择器一律返回 `kIOReturnUnsupported`（`0xe00002c7`）；
- Apple 登录认证阶段（`akd` SRP/GSA、Anisette OTP、`AVPIdentity` 报错、`Keychain`）以及 App Store / BAA 阶段（缺出厂序列号、无 SEP、`com.apple.mobileactivationd` 被内核 `deny-exec` 替换为 `unixnu-absentd`）。

因此：**App Store 与硬件 DRM / 激活强绑定能力大概率不可达（且不做身份冒用/伪造）；“仅把 `ADIProvisioningEnd -43004` 与 Anisette 本地链路查清到边界”是下一步唯一值得按“普通移植 vs 硬件根基缺失”分界推进的事。**

---

## 2. 实机与主机直接观测事实清单

> 下文严格区分：**On hardware（`cd20-s2` 只读实测）**、**Host binary / 26C5035r KC（主机二进制与目标 IPSW 解压内核静态核查）**、**Not run on hardware（尚未实机验证的推论或待验项）**。

### 2.1 平板现场只读状态（On hardware, `cd20-s2`）

| 检查项 | 实测结果 | 来源 |
| --- | --- | --- |
| 内核与系统 | `Darwin Kernel Version 25.5.0: Wed Nov 18 01:20:25 +08 2026`，`kern.osversion: 26C5035r`，`hw.model: Mac17,11`，`hw.targettype: K114c` | `uname -a`、`sysctl` |
| 虚拟化标识 | `kern.hv_vmm_present: 1` | `sysctl kern.hv_vmm_present` |
| 设备标识与 SEP | 序列号为占位词；`Hardware UUID` 与 `Provisioning UDID` 有值；`Activation Lock Status: Disabled`；SEP 条目 0；已登录账号 0 | `system_profiler`、脱敏摘要 `appleid-recon.txt` |
| 激活守护进程 | `com.apple.mobileactivationd` 运行的是内核 `deny-exec` 替身 `unixnu-absentd` | `launchctl`、`UniXNU/scripts/absent-service/absentd.c` |
| FairPlay / ADI 服务状态 | `com.apple.adid`（pid 658，`_fpsd` uid 265）运行中；`com.apple.fairplaydeviceidentityd`（pid 989，`_fpsd`）运行中；`com.apple.akd`（pid 635）运行中；`com.apple.fairplayd` 处于 `spawn scheduled`，**`runs = 782`**，`last exit code = 0`，占用 `HostSpecialPort 17 (fairplay)` / `com.apple.unfreed` | `launchctl print system/...` |
| 文件系统与用户 | `_fpsd`（uid=265, gid=265）存在；`/private/var/db/fpsd` 存在（非 root 无权限列目录）；`/private/var/db/adi` 不存在（`No such file or directory`） | `id _fpsd`、`ls -la` |
| 驱动注册表 | `NativeAES = 1`（`"NativeAESSoftwareKeysOnly" = Yes`）、`IOAESAccelerator = 1`、`IOCryptoAccelerator = 1`、`AppleCredentialManager = 1`（`UserClient = 7`）、`AppleKeyStore = 1`、`AppleFDEKeyStore = 1`；**无** `FairPlayIOKit`、**无** `AvpFairPlayDriver` | `ioreg -l` (`IOKitDiagnostics`) |
| 系统扩展目录 | `/System/Library/Extensions/` 中存在 `AvpFairPlayDriver.kext`、`FairPlayIOKit.kext`、`ParavirtualizedCoreAIDriver.kext` | `ls -d /System/Library/Extensions/...` |

### 2.2 平板故障时序（On hardware, `cd20-s2` 系统日志）

1. `03:11:49–03:11:50`：`akd[635]` 向 `com.apple.adid` 查询路由失败：`ADIGetIDMSRouting failed! Error: -45061`（设备尚未完成 Anisette provisioning）。
2. `03:11:50.059`：`akd[635]` 记录 `[com.apple.AppleVirtualPlatform:Identity] AVPIdentity: <private>:215: <private>`，但流程未中止，继续向苹果服务器发起配置请求。
3. 服务端交互全部返回 HTTP 200：`StartProvisioning`（`Task <150>` / `<153>`）成功并打出 `ADIProvisioningStart succeeded!`；`EndProvisioning`（`Task <154>`，于 `03:11:51.809` 结束）返回 HTTP 200、`response_bytes=1849`。
4. `03:11:51.810–03:11:51.814`：`akd` 向 `adid` 发送第一次 XPC（`ADISetIDMSRouting`）返回；同一窗口（以及后来 `04:42:05–04:42:07`）`adid[658]` 连续打印：
   - `A6: <private>` / `A7: 2` / `A4: 4294922244`（signed int32 = **`-45052`**） / `A5: 4294922244`（**`-45052`**） / `A13` / `A5: 4294922240`（**`-45056`**）。
   - 未出现 `akd` 内部的 `"No PTM!"`、`"No TK!"`、`"No routing info!"` 或 `"ADISetIDMSRouting failed"`。
5. `03:11:51.814–03:11:51.816`（仅 **2 ms** 本地耗时）：`akd` 向 `adid` 发送第二次 XPC（`ADIProvisioningEnd`），立即失败并报 **`ADIProvisioningEnd failed. Error: -43004`** -> `Provisioning failed. No Anisette for you today!`（`AKAnisetteError Code=-8004`, `AKUnderlyingADIErrors Code=-43004`）。

### 2.3 主机 `akd` / `adid` / `fairplayd` 与 `AvpFairPlayDriver` 静态核查（Host binaries）

1. **`akd` 配置流水线**（主机 `/System/Library/PrivateFrameworks/AuthKit.framework/Versions/A/Support/akd` `0x100016b00..0x1000174f8`）：
   - 收到服务端 `EndProvisioning` 200 响应后，依次校验 `"ptm"`、`"tk"` 与路由字段，调用 `ADISetIDMSRouting`（`0x100017100`），随后立即调用 `ADIProvisioningEnd`（`0x100017310`）。这排除了服务端下发空载荷或畸形 JSON 的可能。
2. **Entitlements**（主机 `codesign -d --entitlements :-`）：
   - `adid` 与 `fairplayd` 均持有 `com.apple.private.FairPlayIOKitUserClient.access = true` 与 `AvpFairPlayUserClient.access = true`。
3. **`adid` 驱动查找、`vmm-present` 分流与 `-43004` 算术证明**（主机 `/System/Library/PrivateFrameworks/CoreADI.framework/Versions/A/adid` `arm64e` 切片）：
   - `0x10001f654..0x10001f930`：通过 `IOConnectCallStructMethod(conn, selector=0x1a, inStruct, 0x10, outStruct, &0x10)` 调用 UserClient，读写 16 字节结构体。
   - `0x100016cf0` 调用驱动查找/打开函数 `0x1000208fc..0x100021974`。结合 `dyld_info -fixups` 对照 OLLVM 跳转表基址 `x28 = 0x1002c40c0`（在 `IOServiceGetMatchingServices` 返回处 `0xcd5 ^ 0x1ffd == 0x1328` -> `0x1000212c8` 及 `IOIteratorNext` 返回处 `0x24b9 ^ 0x7f == 0x24c6` -> `0x100021364` 两处索引关系精确闭合）：
     - `0x100020b40`（与出口 `0x100021904`）均调用 `0x100001f9c` 解包输入标志；`adid` 内含 `"kern.hv_vmm_present"`（XOR `0xf7` 编码于 `0x100279480`，由 `__DATA 0x1002dd098` 引用）以及 `_sysctlbyname` 非零判定函数（`0x100001460` 调用 `_sysctlbyname` 并将结果规范化为 `0`/`1`，`_sysctlbyname` 与上述 `"kern.hv_vmm_present"` 字符串之间及与 `0x100016cf0` 入参 `[x8]` 之间的具体传参链因 OLLVM 混淆未完整反编译，结合 `AvpFairPlayDriver` 与平板 `kern.hv_vmm_present=1` 实测 `-43004` 推断该开关即 VM 标志）。
     - 在 `0x100020c54` 分支（`w25 == 0`，对应 `[x8] == 0x40`）：`0x100020dc0` 解密 18 字节字符串 **`"AvpFairPlayDriver"`**（`0x100290f90`），依次调用 `IOMainPort` -> `IOServiceMatching` -> `IOServiceGetMatchingServices` -> `IOIteratorNext`。当 `IOIteratorNext` 返回 `0`（`0x1000217b0`）时，直接经 `0x1000217cc -> 0x1000217f8 -> 0x10002185c -> 0x100021868` 清理退出，**中间没有任何分支跳转回 `"com_apple_driver_FairPlayIOKit"`**。
     - 在退出块 `0x10002191c..0x10002193c`，同样判定 `[x8] == 0x40`：
       - `w8 == 0x40`（`AvpFairPlayDriver` 分支）写回 `0x00587c93`；
       - `w8 != 0x40`（`FairPlayIOKit` 分支，`0x100020ca4 -> 0x100020f98` 解密 31 字节 `"com_apple_driver_FairPlayIOKit"`，`0x1002be820`）写回编码零基准 `0x0059248f`（`0x00591bbd + 0x8d2`）。
       - 两者差值 `0x00587c93 - 0x0059248f == -43004`（恰好与实机报错完全吻合）。
4. **`AvpFairPlayDriver.kext` 的本质**（主机 `/System/Library/Extensions/AvpFairPlayDriver.kext/Contents/Info.plist`）：
   - `IOClass = AvpFairPlayDriver`、`IOProviderClass = AppleVirtIOTransport`、`IOUserClientClass = AvpFairPlayUserClient`、`IOVirtIOPrimaryMatch = 0x1a08106b`、`OSBundleLibraries` 依赖 `com.apple.driver.AppleVirtIO`。
   - 即这是 Apple Virtualization.framework 虚拟机向 Mac 宿主机代理转发 FairPlay/SEP 请求的 VirtIO PCI 半虚拟化驱动；它在实机版 `26C5035r` IPSW `kernelcache.decompressed` 中**完全不存在**（`False`），平板也没有 `0x1a08106b` VirtIO 设备。

### 2.4 目标 `26C5035r` 内核中的 `com.apple.driver.FairPlayIOKit` 与 `SoftwareAES`（26C5035r KC + UniXNU 源码）

1. **Prelink 兼容性**（`/Volumes/UniXNUBuild/unixnu-out/ipsw/26C5035r/kernelcache.decompressed`）：
   - `com.apple.driver.FairPlayIOKit`（`72.19.0`）位于 `0xfffffe0007898bb0`（`fileoff 0x894bb0`）。
   - `OSBundleLibraries` 仅依赖 `com.apple.kpi.{bsd,iokit,libkern,mach,private,unsupported}`；全部 **795** 个外部重定位修复均指向 `com.apple.kernel`，**0 个外部 kext 依赖**。
   - `IOKitPersonalities` 匹配 `IOProviderClass = "IOResources"`、`IOResourceMatch = "IOKit"`、`IOProbeScore = 1000`，因此只要纳入 `profile.toml` `roots` 即可随内核预链接并尝试探测启动。
2. **UserClient 与入口链**：
   - `FairPlayIOKitUserClient::initWithTask`（`0xfffffe000a2da684`）仅核验三条私有 entitlement 之一：`com.apple.private.FairPlayIOKitUserClient.access`、`com.apple.private.ProvInfoIOKitUserClient.access`、`com.apple.private.FairPlayIOKitUserClient.Virtual.access`。
   - `selector 0x1a`（`26`，对应 `sMethods[19]`）为 `ucSendFPMessage`（`in=16, out=16`），调用 `FairPlayIOKit::uej58Beal`（`0xfffffe000a2db748`）-> `_PRnut72j9`（`0xfffffe000a40b7b8`，内部经混淆分发表按需路由）。
3. **启动条件与内部外部依赖**（静态提取自 `26C5035r` KC）：
   - `FairPlayIOKit::start`（`0xfffffe000a2e1108`）按顺序调用 `IOService::start` -> `LSKDKext_start()`（`0xfffffe000a2db9a4`）-> `_cmam7f()`（`0xfffffe000a379e7c`），二者均须返回 `0` 才会调用 `registerService(0)` 并返回 `true`。
   - 驱动外部导入与内部引用包括：
     - `IOService::serviceMatching("IOAESAccelerator")` 及多处 `IOAESAccelerator::performAES`（vtable `+0x890`）；
     - `IORegistryEntry::fromPath`（读取 `IODeviceTree:/product` 的 `product-id`；访问 `IODeviceTree:/op.fp-stattions` 与 NVRAM `com.apple.System` / `IONVRAM-FORCESYNCNOW-PROPERTY`）；
     - VFS 文件读取（`_vnode_open` / `_vn_rdwr`：`readFCDFileVersion`、`buildLookupTbl`、`getCBCMacForPageIndex`）；
     - Mach 内核 RPC（`_mach_msg_rpc_from_kernel_proper` 两处封装 `0xfffffe000a378614` / `0xfffffe000a378884`）、`_sysctlbyname`、`_read_random`。
4. **AES 硬件密钥限制与上游参考**（`UniXNU/drivers/SoftwareAES/NativeAES.cpp`、`UniXNU/docs/devices/raphael-guowenye.md`）：
   - `NativeAES::performAES`（`NativeAES.cpp` L33–55, L184–199）明确只处理软件明文键（`key->selector == 0`）以及 Image4 引导 nonce 用的 `kNonceEntangleSelector = 0x8a4`（由 `"UniXNU software AES key 0x8a4"` + `/chosen/unique-chip-id` 的 SHA-256 派生）；代码中显式注释：**所有其他硬件熔断密钥选择器（GID、原始 UID）有意返回 `kIOReturnUnsupported`（`0xe00002c7`）**，避免返回错误明文。
   - **上游查重与 `raphael` 参考**：
     - 查过 `UniXNU/*`、`CrossDarwin/*`、`rponeawa/*`、`UniXNU-sheng`，没有任何针对 Apple ID / `akd` / `adid` / `mobileactivationd` 登录的工作；仅内核 `deny-exec` 替身提交把 `mobileactivationd` 换成 `unixnu-absentd`。
     - 在设备文档 `UniXNU/docs/devices/raphael-guowenye.md`（L557–561，iPadOS `21H461` 上的 `fairplayd` 开机排查，**Not run on `sheng`/macOS hardware**）中记录：将原生 `FairPlayIOKit` 纳入 prelink 后，`fairplayd` 成功匹配并打开驱动，但随后全部 14 次 `fairplayd` 请求均向 `IOAESAccelerator` 发送硬件特殊密钥选择器 **`2201`（`0x899`）**，被 `SoftwareAES` 返回 `0xe00002c7`（`kIOReturnUnsupported`），`FairPlayIOKit` 将非零返回转换为 `-22`（`EINVAL`），`fairplayd` 正常退出（status 0）并被反复重启。
   - **未验证（Not run on hardware）**：`26C5035r` 下 prelink `FairPlayIOKit` 能否成功通过 `LSKDKext_start()` + `_cmam7f()` 完成 `start()`；以及如果绕过/处理 `adid` 的 `vmm-present` 分流进入 `ucSendFPMessage(0x1a)`，`ADIProvisioningEnd` 在 `macos-27.3` 上究竟向 `IOAESAccelerator` / NVRAM / `op.fp-stattions` / `_vnode_open` 要了什么（是只要软件/设备绑定密钥，还是强依赖硬件熔断 UID 密钥 `0x899` 等及苹果原厂根证明）。

---

## 3. 分阶段可行性与技术路径（若用户确认继续投入第 1 步）

### 第一步：先在只读验证与最小实验上彻底判定 `-43004` 之后缺什么

在不动任何产品/PR 分支、不改动 `board.toml` 的 `"vmm-present" = 1`（**绝对不能直接删掉它**，否则 AMFI / `watchdogd` / MobileGestalt / QuartzCore 会故障或 panic）的前提下，若用户明确授权上机做一次性只读探测：

1. **实验 A：仅验证 `FairPlayIOKit` 预链接能否在 `26C5035r` 上挂载启动 + `fairplayd`（782 次重启）实际走到了哪一行**
   - 在隔离实验分支/本地构建中，于 `UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml` 的 `kernel.prelink.roots` 增加 `"com.apple.driver.FairPlayIOKit"`；
   - 运行 `XnuPrelink` 主机校验，确认零未解析符号、无 kext 依赖冲突；
   - **用户同意后**临时 `fastboot boot` 启动一次（只从内存启动，不刷写分区），观察：
     - `com_apple_driver_FairPlayIOKit` 是否完成 `start()` 并出现在 `ioreg`（还是卡在 `LSKDKext_start` / `_cmam7f` / `product-id` / `op.fp-stattions` / AES）；
     - 如果 `fairplayd`（原本跑了 782 次）能打开 `FairPlayIOKitUserClient`，观察 `NativeAES` 统计与报错日志是否同样停在未支持硬件密钥选择器（如 `0x899` / UID / GID）。
2. **实验 B：定位 `adid` 走 `FairPlayIOKit` 路径后 `ADIProvisioningEnd` 真正要什么**
   - 因为 `kern.hv_vmm_present` 必须保持系统全局为 `1`，要让 `adid` 尝试打开本地 `FairPlayIOKit` 而不是空等不存在的 `AvpFairPlayDriver`，方案二选一：
     - *方案 B1（最干净、无需改系统库）*：评估在只读实证确认 `FairPlayIOKit::start()` 可行、或者自研极简诊断 shim kext（仅做只读探针/桥接，**绝不伪造硬件 UID/attestation**）注册 `AvpFairPlayDriver` / 检查 `adid` `selector 0x1a` 入参到底传了什么给 `AvpFairPlayUserClient`；或确认 `AvpFairPlayUserClient` 与 `FairPlayIOKitUserClient` `selector 0x1a` ABI 是否同构；
     - *方案 B2（仅诊断）*：针对 `adid` 进程的局部环境/sysctl 钩子（类似现有 `exec-env` 机制，只影响单一守护进程而不破坏 AMFI/QuartzCore 的 `vmm-present`）。
   - 核心判决标准（用户定下的二选一分界线）：
     - 若 `ADIProvisioningEnd` 仅依赖**本机可如实生成的本地密码状态与持久化目录**（类似密码弹窗用 `AppleCredentialManager` `insecure_hpr=1` 顶替 SEP），且能成功写出 `/private/var/db/fpsd/` 状态并通过 `ADIOTPRequest`，则**第一步过关**，进入第二步实测登录；
     - 若 `FairPlayIOKit` / `adid` 强依赖**苹果出厂熔断硬件 UID/GID AES 密钥**（如 `0x899` 且苹果服务器校验证书链/密钥派生结果）、或要求 `mobileactivationd` 激活记录 / SEP 硬件证明，则**在此止步**，向用户如实报告缺失点。

### 第二步（前提：第一步过关且获用户当次许可）：最小账号测试

- 使用与主账号无关的**小号 Apple ID** 仅测试一次系统登录（避免风控锁号），抓取 `akd`、`adid`、`authkit`、`trustd`、`securityd`、`AppleKeyStore` 日志：
  - 重点排查 `AVPIdentity` 报错（`03:11:50.059 akd` 已出现）是否影响 `akd` 令牌交换；
  - 核查苹果 Auth / GSA 服务端是否拒绝 `Mac17,11` + 占位序列号 + 无激活身份的客户端凭据。

### 第三步（已知硬边界评估）

- **Xcode**：无需登录 Apple ID；可从 Safari 登录 developer.apple.com 下载 `.xip` 安装（另见 `/Library/Apple` 只读链接问题的独立跟进）。
- **代码签名 / 个人开发**：可在真 Mac 导出证书与描述文件，或本机临时签名（ad-hoc）。
- **iCloud 基础数据**：网页版可用。
- **Mac App Store / FairPlay DRM 下载与收据校验**：高度依赖 `fairplayd`（`com.apple.unfreed`）、BAA（`fairplaydeviceidentityd`）与激活身份（`mobileactivationd` 当前为 `unixnu-absentd`），在无 SEP 与出厂硬件密钥的移植设备上预期仍不可行，且按规则**不做**身份冒用或硬件证明伪造。

---

## 4. 下一步接手清单（供后续 Agent 直接使用）

1. **先确认用户意图**：在“等用户定的”第 5 项尚未收到用户答复前，**不开始改代码、不改动 `profile.toml` 或 `board.toml`**。若用户确认“值得先看第一步究竟卡本地服务还是出厂硬件密钥”，再从第 2 步起按实验 A → B 执行。
2. **只读复核建议（无需重启平板即可做）**：
   - 检查 `26C5035r` IPSW 内 `AvpFairPlayDriver` 是否存在（确认仅主系统扩展目录存在而非基础 KC）、检查 `adid` `selector 0x1a` 输入结构体前 4 字节命令码含义；
   - 反查 `FairPlayIOKit` 内部 `_LSKDKext_start` / `_cmam7f` / `_performHWAES` 在无 `IODeviceTree:/op.fp-stattions` 与 `NativeAES`（返回 `-536870201` on `0x899`）下的返回路径（`NativeAES` 内仅统计 `native_aes_unsupported_key`）。
3. **验证命令边界**：
   - 平板只读命令一律通过 `python3 -I UniXNU/local-tools/tablet-ssh.py '...'`；
   - `./unixnu` 构建命令必须在 `UniXNU/` 下运行且带 `--os macos-27`；
   - 本仓库后续任何真机启动实验必须获得用户当次同意，严格不改动槽位 b，并遵守 `CLAUDE.md` 与全局规范（无 AI 署名、禁止敏感信息入库）。
