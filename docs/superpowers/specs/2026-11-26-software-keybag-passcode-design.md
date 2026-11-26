# 设计草案：软件钥匙包支持"本机密码 = 登录密码"

日期：2026-11-26。状态：**第 3 版（A1+ 定稿，含 26C5035r 二进制核实结论，见第 10、11 节；2026-11-26 用户已批准实施）。**

关联：`HANDOFF.md` "现在的状态"里 Apple ID 的"iCloud 根因"一段、"待解决的新增实机问题记录"第 3 条（Privacy & Security 密码框）和第 14 条（Resume Data Sync）。证据日志在 `UniXNU/out/boot-logs/cd37-oc-20261126-2130/localsecret.txt`（不入库，含账户标识）。

标注约定：没写"推断"的都有出处；"推断"是由出处推出来、还没直接验证的；"据 PR"是别人 PR 说明里的上机结论，本地没复现。

## 1. 背景与目标

现象：系统设置 "Some iCloud Data Isn't Syncing" → Resume Data Sync 弹出"The password you use to unlock this Mac…"，输对登录密码也被拒。同一时刻 `coreauthd` 打出 `Empty password detected for uid: 501` 和 `ACMRequirement of type:3, state:1, flags:0 -> … Code=-5 "Empty user password."`（`localsecret.txt` 第 181–187 行）。键盘输入和登录密码本身已排除（HANDOFF 第 14 条）。

目标：

1. G1：`coreauthd`/LocalAuthentication 对 uid 501 的密码要求（`ACMRequirement type:3`）能用登录密码通过，错密码照样拒。
2. G2：CDP 的"本机密码"那一步（`cdpd` `Prompting for local secret before recovering backup`）能拿到并接受登录密码。
3. G3：顺带解决第 3 条（Privacy & Security 改受保护权限时的密码框）以及其他走 LocalAuthentication 的密码框。
4. G4：iPadOS 的 Trust/配对行为不变。
5. G5：登录密码改了（系统设置、`passwd`、`dscl . -passwd`）以后不用手工再同步。

### 能做到 / 做不到

| | 结论 |
| --- | --- |
| 能做到 | G1、G3 很可能（同类改动已有人在 sheng 上验过 Screen Sharing 密码框，据 PR，见 2.7）；G4、G5 可以靠设计保证。 |
| 不确定 | G2：CDP 拿到本机密码后是否满意，取决于它要的是"LocalAuthentication 验过"还是"钥匙包/ACM 里有一个口令凭据"。方案 A 只给前者（LocalAuthentication 的字符串 `Will verify using PAM. No SEP credentials can be added`，见 2.4）。 |
| 做不到 | **进 iCloud 钥匙串圈（Octagon）**。就算本机密码这关过了，Octagon 还报本机机器 ID `on list: NO`、`trust status: (excluded)`（HANDOFF "现在的状态" Resume Data Sync 一段，第 205 行）。HANDOFF 的判断是上名单靠设备身份认证（BAA），而 BAA 因安全芯片密钥生成失败（`SecKeyCreateRandomKey` -26275，第 183 行）一直失败（这条依赖关系是**推断**）。所以"Some iCloud Data Isn't Syncing"、钥匙串同步、依赖 Octagon 的 CloudKit（Manatee，`CDPStateError -5403`）大概率仍然不通。另外 IDMS 401 是第三道独立的关（同段）。 |
| 做不到 | 硬件数据保护、Touch ID、安全芯片密钥、BAA。本设计不模仿任何安全芯片签发的东西。 |

预期效果要说清楚：方案 A 做完后，最可能的结果是 Resume Data Sync 不再卡在"密码错"，而是往前走到 Octagon/托管那一步再失败，失败原因换成机器 ID 或 IDMS。

### 不做的

- 不让口令参与钥匙串密钥的派生（不做"口令纠缠"）。现在的包裹密钥只由芯片标识派生，改这个会让已有钥匙串项打不开。
- 不开 SecureToken / FileVault 卷拥有者（要实现 `aks_fv_*` 一整套，面太大）。
- 不改苹果的用户态二进制（`coreauthd`、`LocalAuthenticationCore`）。
- 不碰 iPadOS 的 `aks-sls=3`。

## 2. 现状

### 2.1 组件和位置

| 部分 | 位置 | 说明 |
| --- | --- | --- |
| 软件钥匙包（IOKit 类 `AppleKeyStore`，用户客户端 `AppleKeyStoreUserClient`） | `UniXNU/drivers/AppleKeyStoreState/NativeKeyStoreEvents.cpp`（子模块 `UniXNU/AppleKeyStoreState`，检出 `6ff4f11`，等于上游 `main`，2026-11-26 `git fetch` 过） | 头注释第 2–7 行："no keybag, no passcode, nothing locked … Keybag, passcode and reference-key operations stay unsupported." |
| 板级回调 | `UniXNU-sheng/package/KeyStoreProbe.cpp` | `aks` 开关（第 27–34 行）、`aks-sls`（第 35–44 行）、设备标识（第 68–80 行）、选择器计数（第 85–89 行） |
| 主机测试 | `UniXNU/drivers/AppleKeyStoreState/test_closed_boundary.py` | 用测试替身编译真实源码；第 167 行测 `sls` 0/3；第 192–195 行断言其余选择器回 `0xe00002c7` |
| 组件目录 | `UniXNU/components.toml` 第 251–271 行 | `os_abi` 只列了两个 iPadOS 版本（第 261 行），没有 macOS |
| 文档 | `UniXNU/docs/drivers/apple-key-store-state.md` 第 13 行、`docs/zh/…` 第 13 行、`docs/xnu/boot-arguments.md` 第 69–70 行 | "Without a keybag the board sets `aks-sls=3`, which reports no passcode." |

仓库里没有口令类选择器的逆向笔记：驱动头注释第 9 行说选择器"见 `docs/touch-nt36532e.md`"，`UniXNU/docs/` 下没有这个文件。2.3 的号码是本次在主机缓存上反汇编得到的。

### 2.2 `aks-sls`

- 解析：`KeyStoreProbe.cpp:36-44`，`PE_parse_boot_argn("aks-sls")`，缺省或大于 7 时为 0，结果缓存。
- 用途：只进选择器 17/35 回的 DER 状态表里的 `sls` 一项（`NativeKeyStoreEvents.cpp:255-262`、`:213`）。选择器 7（`aks_get_lock_state`）不看它，固定回 4"开机后已解锁"（`:250-254`、`:34`）。
- 取值：驱动注释写 0 = 已解锁，3 = "no passcode"（`:15`）。LocalAuthenticationCore 里的状态名有 `Disabled`、`Locked`、`Locking`、`NotFound`、`Unknown`、`Unlocked`（主机缓存字符串）。3 ↔ `Disabled` 有 PR 说明为据（见 2.7）；1、2 的对应是**推断**。
- 上游 `0523cb4`（bluseliu50，2026-11-06，"fix(board): report no passcode on iPadOS 27"）：只改 `board.toml` 顶层 `kernel_args`，加 `sheng-aks-sls=3`（当时的名字，后来改名为 `aks-sls`，现行代码只认 `aks-sls`，`KeyStoreProbe.cpp:40`）。说明原文："The key store has no passcode support, yet it reported state 0, which means a passcode is set. lockdownd then asked for that passcode after Trust and pairing failed." 本地 `main` 里同一改动是 `6216a55`（`git patch-id` 相同，上游改写过历史）。
- 这个参数怎么到了 macOS：rponeawa 的 `81296d0`（2026-11-10，"feat(board): the macOS 27.3 prelink roots and payload"）给 macOS 写了一整行自己的 `kernel_args`，把 `aks=1`、`aks-sls=3` 一起带了过去。
- 现在的分布（`board.toml`，tomllib 解析）：顶层第 61 行（iPadOS 27 用）有 `aks=1`、`aks-sls=3`；`ipados-17` 覆盖第 185 行只有 `aks=1`；`ipados-26` 没有；macOS 覆盖第 267 行（`["os_overrides"."macos-27.3-26C5035r"."payload"]`，第 226 行起）有 `aks=1`、`aks-sls=3`，整行 905 字节。
- iPadOS 依赖它的原因：`porting.toml:946` "lockdownd completes Trust directly only in lock state 3. Any other state asks for a passcode."；`porting.toml:944` "aks-sls=3 reports no passcode."
- **macOS 那一行和 iPadOS 互不影响**：`porting.toml:17` "Arrays replace inherited selections"，macOS 覆盖是一整行自己的数组。HANDOFF 第 196 行说"改回 `aks-sls=0` 会重新引入 `0523cb4` 修掉的配对问题"，这只在改顶层那一行时成立；只改 macOS 覆盖那一行不影响 iPadOS。不采用 `aks-sls=0` 单改的真正理由见 2.4。
- macOS 上没有 `lockdownd`：主机（macOS 27.2）上没有 `/usr/libexec/lockdownd`，`/System/Library/LaunchDaemons` 里也没有对应的任务。26C5035r 上是否一样**待核实**。

### 2.3 选择器：实现了什么、桩了什么、拒了什么

号码来自主机 macOS 27.2 共享缓存里 `AppleKeyStore.framework`（macOS 上 libaks 在这里），看 `IOConnectCallMethod` 前的 `mov w1, #N`（`ipsw dyld disass`）。驱动已用的 7、10、11、14、17、23、35、40 都对上了，说明方法可靠；但这是 27.2，不是 26C5035r，**待核对**。

| 选择器 | libaks 函数 | 驱动现状（`NativeKeyStoreEvents.cpp`） |
| --- | --- | --- |
| 2 | `aks_create_bag`（`__create_bag`） | 拒（缺省分支，`0xe00002c7`） |
| 5 | `aks_set_system` / `aks_set_system_with_passcode` | **桩，直接成功**（`:240`） |
| 6 | `aks_load_bag` | 拒 |
| 7 | `aks_get_lock_state` | 固定回 4，不看句柄（`:250-254`） |
| 9 | `aks_unlock_device` | **桩，直接成功** |
| 10 / 11 | `aks_wrap_key` / `aks_unwrap_key` | 软件实现，密钥由芯片标识派生（`:103-120`、`:151-176`） |
| 12 | `aks_unlock_bag`（`MKBKeyBagUnlock` 调它） | **桩，直接成功，不验口令** |
| 13 | `aks_lock_bag` | 桩，直接成功 |
| 14 | `aks_get_system` | 回句柄 0（`:244-249`） |
| 15 | `aks_change_secret`（经 `aks_change_secret_with_kek`） | 拒 |
| 17 / 35 | `aks_get_device_state` / `aks_get_extended_device_state` | DER，`sls` = `aks-sls`，**不看句柄**（`:255-263`） |
| 23 | `aks_get_bag_uuid` | 由设备密钥派生（`:177-185`） |
| 40 | `aks_generation` | 回 0 |
| 42 | `aks_verify_password`（`MKBVerifyPasswordWithContext` / `MKBVerifyACMPasswordWithContext` → `aks_verify_password_with_opts` → 这里） | 拒 |
| 55 | `aks_unload_session_bags` | 桩，直接成功 |
| 87 | `aks_invalidate_bag` | 拒 |
| 93 | `aks_get_internal_info_for_key`（`aks_get_seconds_since_passcode_change` 用它） | 拒 |
| 105 | `aks_change_secret_epilogue` | 拒 |
| 0, 4, 26, 27, 101, 102 | 驱动注释说是握手和记账（`:11`），本次没逐个对名字 | 桩，直接成功 |
| 160 | `aks_enable_cache_flow`（驱动注释 `:20`、常量 `kSelCacheFlow`） | 桩，直接成功 |

要点：

- "设置了密码吗"只有 17/35 的 `sls` 一个来源，而且不分设备句柄和用户句柄。
- "验密码"（42）、"改密码"（15、105）、"建/载钥匙包"（2、6）都不支持。
- "用密码解锁"（12）和"设系统密码"（5）是**无条件成功的桩**，任何口令都"对"。今天没人依赖它们做校验，所以还不是漏洞；但只要以后让钥匙包报"有密码"，这几个桩必须先改成真校验（见第 4 节）。
- 选择器计数（`KeyStoreProbe.cpp:24-26`、`:85-89`）只写到开机进度页（`boot_progress_ext`，`:45-66`），没有 sysctl 导出，平板上读不到；而且只记小于 96 的选择器（`aks_count[96]`），101、102、105、160 不计。

### 2.4 macOS 怎么判断"有没有密码"、怎么验

- `MobileKeyBag` 的 `__get_device_lock_state`：选项里有 `DeviceHandle`（uid）时句柄取 `-uid`，没有时取 `-3`（`0xfffffffd`，`csneg`），然后调 `aks_get_extended_device_state` / `aks_get_device_state`（主机 27.2 反汇编）。所以 LocalAuthentication 问 uid 501 时，驱动收到句柄 -501，回的却是全机的 `sls=3`。
- LocalAuthenticationCore（主机 27.2 字符串）有三条路：`Keybag state for uid %u is '%s'`；`Empty password detected for uid: %u`；`Will verify using MKB`；`Will verify using PAM`；`Will verify using PAM. No SEP credentials can be added`；`MKB password verification for keybag %d returned %d`；`Verifying user %s(%u) using PAM service: %{public}@`。
- 三种状态对应三条路（字符串加 PR 说明，组合起来是**推断**；第一条有本机日志为证）：
  - `Disabled`（`sls=3`，现在）→ `Empty password detected` → `LAErrorPasscodeNotSet`（-5）。本机日志 `localsecret.txt:181-187`，密码根本没送去校验。
  - `Unlocked`（`sls=0`）→ 走 MKB → 选择器 42 → 驱动拒 → 失败。据 PR（AppleKeyStoreState#2）：`MKBVerifyACMPasswordWithContext` 回 -1。
  - `NotFound`（用户句柄回 `kIOReturnNotFound`，`0xe00002f0`）→ 走 PAM（`pam_opendirectory` → ShadowHash，和 `sudo` 一样），但不给 ACM 加口令凭据。据 PR，Screen Sharing 的系统设置密码框能通过。
- `opendirectoryd` 每次验密码都先试"SEP credential"再试 ShadowHash：`Verified password for <…>: SEP credential (ODErrorCredentialsMethodNotSupported), Shadowhash (ODErrorCredentialsInvalid) … Using ShadowHash result`（`localsecret.txt:178-179`）。这些是 `akd` 每 30 秒一次的探测，ShadowHash 不对的原因 HANDOFF 判断是 `akd` 没拿到用户输入的密码（**推断**）。
- 第 3 条里的 `MKBGetPolicyStatus(): err=-8`（HANDOFF 第 640 行）也是"钥匙包没有这个东西"。

### 2.5 AppleCredentialManager（ACM）内核引擎

- 本地 `main` 的 `UniXNU` `ff12ea7`（就是 HANDOFF 里的 `0d89526`，重放后的哈希）：`profiles/os/macos-27.3-26C5035r/profile.toml` 第 51–54、59 行预链接 `com.apple.driver.AppleCredentialManager`，排除 `!com.apple.driver.AppleSEPManager`；第 113–118 行设 `adt.defaults.u32.insecure_hpr = 1`。注释说 `ACMKernelUtils::useSEPDevice()` 先看启动参数 `acm_fastsim`、再看 `/defaults/insecure_hpr`，为 1 时用内核引擎 `KE[0]`。主机测试 `UniXNU/tests/macos/test_macos27_system_integration.py` 查这两项。
- 上机：`cd19` 起服务在（HANDOFF 第 975 行）。`cd37-oc` 的日志里 `coreauthd` 已经能算出 `ACMRequirement {type 3, state 1}`，不再报 `ACMContextCreate failed: -5`，说明 ACM 上下文建得起来了（**推断**）。现在卡的是钥匙包状态，不是 ACM。
- 26C5035r `kernelcache.decompressed` 里的字符串：`acm_fastsim`、`insecure_hpr`、`isFastSimTarget`、`useSEPDevice`、`This is a fastsim product`、`inited KE[%u] (ready=%s AVP=%s SIM=%s SIMT=%s USESEP=%s)`。内核引擎认一种 `kACMCredentialTypePasscodeValidated` 凭据，并且会因为这些原因忽略它：`kACMPasscodeValidatedFlagDeviceOrSessionKeybag not set`、`keybag UUID does not match`、`keybag UUID check must be enforced for secure interface`、`passcode must be set`、`violates secure time frame`。也就是说 ACM 要的"口令已验证"凭据要和某个钥匙包（UUID）挂钩，并且要求"设置了密码"（**推断**）。谁来签发这个凭据、软件钥匙包能不能满足这些条件，**没查清**。
- `coreauthd` 的 type 3 要求怎么被满足：PAM 路只验密码、不加凭据（2.4）；MKB 路需要选择器 42 能验，且（推断）钥匙包或 ACM 要产出上面那种凭据。

### 2.6 登录密码存在哪

- 种子脚本 `UniXNU/scripts/make-macos-data-seed.py:190-201`（`add_user`）：用户记录写到 `/private/var/db/dslocal/nodes/Default/users/<name>.plist`（`DSLOCAL`，第 59 行），`ShadowHashData` 只有 `SALTED-SHA512-PBKDF2`（32 字节随机盐、50000 次、128 字节输出），`authentication_authority` 只有 `;ShadowHash;HASHLIST:<SALTED-SHA512-PBKDF2>`，没有 `;SecureToken;`。自动登录写 `/private/etc/kcpassword`（第 245–257 行）。
- 平板上 `sysadminctl -secureTokenStatus` 是 `DISABLED`（HANDOFF 第 636 行起）。
- 系统设置、`passwd`、`dscl . -passwd` 改密码都由 `opendirectoryd` 重写这个 plist 的 `ShadowHashData`。有 SecureToken 的用户，`opendirectoryd` 还会去改钥匙包（MKB/AKS）；这里没有 SecureToken，所以不会（**推断**；可用 2.3 提到的计数验证 15/105 有没有被调）。
- 现成的挂钩：只有 `opendirectoryd` 自己的 SecureToken 流程，在这台机器上走不通。最简单可靠的同步是不挂钩，直接以 `ShadowHashData` 为唯一来源（方案 B）。
- 运行时载荷能加 launchd 任务：`UniXNU/scripts/build-boot-runtime.py:197`（`merge_launchd_cache`）、`:297-302`（`icon_cache_job` 的写法）。

### 2.7 查重：上游已经有人做了方案 A

查了 `UniXNU/*`、`CrossDarwin/*`、`rponeawa/*` 的 PR 和 issue（关键词 passcode、keybag、AppleKeyStore、aks-sls、AppleCredentialManager、LocalAuthentication），本地 `git log --all -S acm_fastsim / aks-sls`。`CrossDarwin`、`rponeawa` 没有。`UniXNU` 有 witheredAd 的一组三个 PR，都是 2026-11-21 开的，都还开着、没人审：

| PR | 提交 | 改了什么 | 作者声明的上机结果（据 PR，sheng，macOS 27.3） |
| --- | --- | --- | --- |
| `UniXNU/AppleKeyStoreState#2` | `a6f1434` | 17/35 对句柄 `< -3`（如 -501）回 `kIOReturnNotFound`；0、-3 照旧回 `sls`。README、测试各加几行 | `coreauthd`/`coreautha` 报 `Keybag state: NotFound`，不再走 MKB 验证。基于 `6ff4f11`，和本地检出一致，`mergeable_state: clean` |
| `UniXNU/UniXNU-sheng#144` | `83d5dbf` | macOS 覆盖里去掉 `aks-sls=3`；`BootWatchdogPolicy.c` 的 macOS 内建参数加 `acm_fastsim=1` | 用 `acm_fastsim=1 aks-sls=0` 启动，Screen Sharing 的系统设置密码框接受本机管理员密码 |
| `UniXNU/UniXNU#318` | `ac1e68e` | 预链接 AppleCredentialManager（排除 `AppleSEPManager`、`IOSlaveProcessor`），`components.toml` 给 AppleKeyStoreState 加 macOS 的 `os_abi`，改中英文文档 | `ACMContextCreate` 成功 |

三个 PR 的说明都写着同一个边界："policies that strictly require SEP-backed credentials (`ODRecordVerifyPasswordWithOptions` with `AdditionalACMData`, e.g. policy `1027` without SecureToken) remain honestly rejected." CDP 用的是不是这类 policy，**没查清**，这是方案 A 能否达成 G2 的关键。

HANDOFF 第 3 条的"查过，没有"是 2026-11-18 查的，比这组 PR 早三天，需要更新。

## 3. 方案

### 方案 A（推荐先做）：用户句柄报 NotFound，macOS 不再报"没有密码"

- 做法：取 AppleKeyStoreState#2（`a6f1434`）；macOS 覆盖第 267 行去掉 `"aks-sls=3"`（取 #144 的这一半）；ACM 保持本地 `insecure_hpr=1`。
- 效果：句柄 -501 → `NotFound` → LocalAuthentication 走 PAM（`opendirectoryd` ShadowHash）；设备句柄 -3 → `sls=0`"有密码、已解锁"。
- 验证器：不新增。还是 ShadowHash，`opendirectoryd` 管。
- 存放和保护：和今天的 `sudo`、锁屏一样，没有新增秘密。
- 改了密码：天然同步，因为验的就是 ShadowHash。
- iPadOS：顶层第 61 行不动，照旧 `aks-sls=3`。驱动改动只对 `< -3` 的句柄生效，MobileKeyBag 只有调用方显式传 `DeviceHandle` 才会用到（2.4）。iPadOS 上会不会有人传，**待核实**；稳妥起见可以只在 macOS 上打开（见第 8 节问题 3）。
- 工作量：很小，两处小改，加测试和文档。
- 不足：ACM 里不会有口令凭据（`No SEP credentials can be added`）。CDP 或任何"要钥匙包验过"的调用方，可能还过不去。

### 方案 B（A 不够时再做）：软件钥匙包为每个用户持有一份 ShadowHash 镜像，真正验密码

- 验证器怎么来：**直接用该用户 `ShadowHashData` 里的 `SALTED-SHA512-PBKDF2`**（盐、次数、128 字节结果），不另派生。内核验证时计算 `PBKDF2-HMAC-SHA512(输入, 盐, 次数, 128)`，用常数时间比较。好处是任何时候都不需要拿到明文密码，同步问题变成"把一个文件里的三项抄进内核"。
- 存在哪：只存在内核内存里，一张 `uid → {盐, 次数, 结果, 代数, 失败计数}` 的表。不落盘；真正的来源还是 `dslocal`。
- 谁来填：运行时载荷加一个 root launchd 任务（如 `org.unixnu.keybag-verifier`），`RunAtLoad` 加 `WatchPaths=/private/var/db/dslocal/nodes/Default/users`。它读 uid ≥ 501、有 `SALTED-SHA512-PBKDF2` 的用户，通过一个**新的私有选择器**推给驱动；用户删了就清掉。选择器号要避开 libaks 用到的号，具体待定。
- 怎么保护推送：只接受 root、且带专用 entitlement 的进程（`IOTaskHasEntitlement`）；次数设上限，防内核里算 PBKDF2 被用来做拒绝服务。
- 驱动行为（仅 macOS）：
  - 17/35，句柄 -uid：有验证器回 `sls=0`；没有回 `NotFound`。没有验证器时就退回方案 A，**不会锁死**。
  - 42（`aks_verify_password`），句柄 -uid：按验证器验；错了回错，并按 uid 计数退避。
  - 12（`aks_unlock_bag`），句柄 -uid：同样要真验，不能再无条件成功。
  - 15/105（改密码）：继续拒，改密码由 ShadowHash 监视来跟。
  - 设备句柄和 iPadOS 的行为一律不变。
- 改了密码：`opendirectoryd` 重写 plist → launchd 触发任务 → 重新推送。中间有几秒窗口，新旧密码会不一致（见第 7 节）。
- ACM：只有在软件钥匙包能让 `KE[0]` 接受 `kACMCredentialTypePasscodeValidated`（2.5 那几个条件）时，B 才比 A 多出"有口令凭据"这一点。做不到的话，B 只多了一个"MKB 能验"。先查清这一点再决定做不做 B。
- 工作量：中到大。驱动里要自带 SHA-512、HMAC、PBKDF2（驱动已经自带 SHA-256，理由见 `:40`），还要私有选择器、签名的辅助程序、launchd 任务，以及 ACM 那一层的逆向。

### 不采用的

| 做法 | 为什么不用 |
| --- | --- |
| 只把 macOS 的 `aks-sls` 改成 0（agy 当时的建议） | 不影响 iPadOS（2.2），但据 PR 会走 MKB 验证，选择器 42 不支持，照样失败（2.4）。 |
| 开 SecureToken，让 `opendirectoryd` 自己维护用户钥匙包 | 要实现 `aks_fv_*`、卷拥有者、`aks_create_bag` 等一大片接口，并且要持久化真正的钥匙包。 |
| 改 `coreauthd`/`LocalAuthenticationCore`，把 `Disabled` 当 `NotFound` | 要改苹果的平台二进制，破坏签名，绑死版本。 |
| 加一个 PAM 模块截获明文再派生验证器 | 系统设置改密码走 `ODRecordChangePassword`，不经 PAM 的 chauthtok，会漏掉改密。 |

### 推荐

分两步：

1. **先做 A**。别人已经在同一台机型上验过一部分，改动小，回退就是换回旧镜像。上机抓 Resume Data Sync 的完整链条，看 CDP 下一步卡在哪。
2. **只有日志证明 CDP 要的是钥匙包验证（MKB 路）或 ACM 口令凭据时才做 B**，并且先把 2.5 的 ACM 凭据条件查清。如果 A 之后卡在机器 ID / IDMS，就到此为止，不做 B。那是 BAA/硬件的边界，B 也解决不了。

## 4. 安全取舍

1. 两个方案都**没有数据保护**。钥匙串类密钥由芯片标识派生的密钥包裹（`NativeKeyStoreEvents.cpp:103-120`），口令不参与。拿到芯片标识和磁盘的人，不需要密码就能解开钥匙串。这一点今天就是这样，本设计不改变。
2. A 让设备句柄报"有密码、已解锁"。之后"仅在设置了密码时可用"这类钥匙串项会被允许创建，但它们实际上没有受口令保护。App 可能以为它们受了保护。
3. A 的口令校验强度等于 ShadowHash 加 `opendirectoryd` 的密码策略，和 `sudo`、锁屏相同，没有安全芯片那样的尝试次数硬限制。
4. B 在内核里放一份 PBKDF2 验证器副本。强度和 `ShadowHashData` 一样，root 本来就能读那个文件，所以不新增离线爆破面。新增的是：一个能设置验证器的特权选择器（root 加 entitlement 就能改钥匙包密码，不过 root 本来就能改 OD 密码）；内核里的 PBKDF2 运算（要限次数、限频率）；以及一个新的内核解析面。
5. 选择器 5、9、12、13 现在是无条件成功的桩。B 之后，凡是对用户句柄报"有密码"的，这几个必须改成真校验，否则任何口令都能"解锁"。A 对用户句柄报 `NotFound`，不受影响。
6. 不签发、不伪造安全芯片或 ACM 的签名凭据。B 如果要让 `KE[0]` 接受 `PasscodeValidated`，必须是苹果引擎本来就允许的非安全芯片路径，不能靠伪造钥匙包 UUID 或时间戳去绕检查。查不清就不做。
7. `acm_fastsim=1` 是给预硅模拟器用的开关（`This is a fastsim product`）。它可能还放宽了别的检查（**推断**）。本地已经用 `insecure_hpr=1` 达到无安全芯片模式，建议不加 `acm_fastsim`（第 8 节问题 2）。
8. 就算哪天进了圈，iCloud 钥匙串同步下来的密码也只受上面第 1 条那种软件包裹保护。平板丢了加上芯片标识泄露，就等于同步密码泄露。这是"让无安全芯片设备入圈"本身的风险，值得在动手前想清楚。

## 5. 改动清单

### 方案 A

| 仓库 | 文件 | 改动 | 来源 |
| --- | --- | --- | --- |
| `UniXNU/drivers/AppleKeyStoreState` | `NativeKeyStoreEvents.cpp`、`README.md`、`test_closed_boundary.py` | 取 `a6f1434`。可选：加一个只在 macOS 打开的门（编译期 `XNU_TARGET_OS_OSX` 或板级回调，看驱动能不能拿到这个宏，**待核实**） | AppleKeyStoreState#2 |
| `UniXNU-sheng` | `board.toml` 第 267 行 | macOS 覆盖去掉 `"aks-sls=3"`，并更新上方注释；顶层第 61 行不动 | #144 的一半 |
| `UniXNU-sheng` | `porting.toml` | macOS 那一区记"不再报没有密码；用户句柄 `NotFound`"，iPadOS 的第 944/946 行不动 | 新写 |
| `UniXNU` | 子模块指针、`components.toml:258`（`revision`）、`:261`（`os_abi`） | 指向含改动的提交；`revision` 现在钉的是 `8c70daf`，而子模块检出是 `6ff4f11`，两处要一起改；`os_abi` 加 macOS | #318 的一部分 |
| `UniXNU` | `docs/drivers/apple-key-store-state.md`、`docs/zh/…`（#318 改过）；`docs/xnu/boot-arguments.md`（#318 没改，新写） | 写清 iPadOS 报 3、macOS 用户句柄 `NotFound` | #318 / 新写 |
| `UniXNU-sheng`（本机诊断，建议加） | `package/BootDiagExport.c`、`package/KeyStoreProbe.cpp` | 新增 `kern.unixnu_aks_diag`，导出 opens、calls 和"选择器:次数:最后返回值"，计数范围扩到 256。用来上机看 macOS 登录、锁屏、改密、CDP 时到底调了哪些选择器 | 照 `unixnu_fairplay_diag` 的写法 |
| 工作区 | `HANDOFF.md` | 第 3、14 条和"iCloud 根因"补上查重结果，更正"改 `aks-sls` 会坏配对"的说法 | — |

按工作区 `CLAUDE.md`：这些都作为"等合并的修复"放进各检出的本地 `main`；上游合并后重放时丢掉。

### 方案 B（只列组件）

- AppleKeyStoreState：每用户验证器表；私有推送选择器；42/12/17/35 的用户句柄分支；自带 SHA-512/HMAC/PBKDF2；退避；仅 macOS。
- 运行时：签名的推送工具和 root launchd 任务（`build-boot-runtime.py` 的任务合并处）。
- ACM：先逆向 `KE[0]` 对 `PasscodeValidated` 的来源和条件（只读分析），再决定。

## 6. 测试方案

### 主机测试（不上机）

- `python3 UniXNU/drivers/AppleKeyStoreState/test_closed_boundary.py`：PR #2 自带的断言（-3 成功、-501 回 `0xe00002f0`）。另外补几条：
  - 无标量输入和句柄 0 仍回 `sls`；
  - 选择器 7 不受影响；
  - 如果加了 macOS 门，非 macOS 构建时 -501 照旧回 `sls`；
  - 包裹格式断言不变（已有）。
- `UniXNU-sheng` 加一个 tomllib 检查（照现有 `scripts/check-*.py` 的写法）：
  - macOS 覆盖的 `kernel_args` 不含 `aks-sls=3`；
  - 顶层仍含 `aks-sls=3`；
  - `ipados-17`、`ipados-26` 不变；
  - macOS 一行长度在上限内。
- `python3 -m unittest UniXNU/tests/macos/test_macos27_system_integration.py`：ACM 预链接和 `insecure_hpr` 仍在。
- 加了诊断导出的话，照 `check-fairplay-diag-export-host.py` 写一个主机检查。
- 方案 B：
  - 用 `hashlib.pbkdf2_hmac('sha512', …)` 生成向量，测对的密码过、错的拒；
  - 没有验证器时回 `NotFound`；有验证器时回 `sls=0`；
  - 没有 entitlement 的推送被拒；
  - 超过次数上限的推送被拒；
  - 退避生效；
  - 用 ASan/UBSan 跑。

### 上机（每次 `fastboot boot` 先得到用户当次同意；以下命令都只读，输出存 `UniXNU/out/boot-logs/`，不入库）

```sh
sysctl -n kern.bootargs | tr ' ' '\n' | grep '^aks'          # 期望只有 aks=1
ioreg -rc AppleKeyStore -d1 | head -20
ioreg -rc AppleCredentialManager -d1 | head -20
log show --last boot --info --debug --predicate 'eventMessage CONTAINS "KE["' | head -20   # 看 USESEP=
sysctl -n kern.unixnu_aks_diag                                # 如果加了
# 点 Resume Data Sync 之前开始抓：
log stream --info --debug --predicate 'process == "coreauthd" OR process == "coreautha" OR process == "cdpd" OR process == "akd" OR subsystem == "com.apple.LocalAuthentication"' > resume.txt
log show --last 10m --info --predicate 'subsystem BEGINSWITH "com.apple.security.octagon" OR process == "cdpd"' > octagon.txt
```

期望：

- `Keybag state for uid 501 is 'NotFound'`；
- `Will verify using PAM`；
- 不再出现 `Empty password detected`；
- `cdpd` 走过"本机密码"一步后的下一条错误（记下来，判断要不要做 B）。

手工项：

- Resume Data Sync；
- Privacy & Security 改一个受保护权限（第 3 条）；
- Screen Sharing 开关；
- 锁屏解锁；
- `sudo -v`。

每一项都要**正反各测一次**：对的密码过，错的密码拒。

iPadOS 回归（另一个镜像，用户决定做不做）：和 Mac 配对、点"信任"，不应要密码（`porting.toml:946`）。

报告时把主机测试、单独编译、上机现象分开写；没上机的写 "Not run on hardware"。

## 7. 风险与回退

| 风险 | 影响 | 处理 |
| --- | --- | --- |
| CDP 要的是 SEP/ACM 凭据（policy 1027 一类） | A 达不成 G2 | 上机日志判断；再看 B 的 ACM 前提是否可行，不行就停 |
| A 之后卡在机器 ID / IDMS | iCloud 钥匙串仍不通 | 预期之内（第 1 节），不再往钥匙包上加东西 |
| 设备句柄从 3 改成 0 后，某些守护进程改走 MKB 验证并失败 | 新的密码框失败 | 上机抓日志；必要时设备句柄保留 3、只改用户句柄（A 的变体） |
| iPadOS 也传了用户句柄 | iPadOS 行为变化 | 加 macOS 门；做 iPadOS 回归 |
| 回退到 `sls=3` 后，securityd 可能清掉"仅在设置了密码时"类的钥匙串项（iOS 去掉密码时会这样，macOS 上**推断**） | 少数钥匙串项丢失 | A 上机期间不建这类项；回退前先评估 |
| B：内核验证路径出错 | 认证时 panic | 主机 ASan/UBSan；没有验证器就退回 A 的行为 |
| B：改密后几秒内新旧密码不一致 | 短时间内旧密码可能还能过 MKB 路 | 验证失败时让任务立即重读；或者内核按 plist 修改时间作废验证器（待设计） |
| 上游 PR 合并前被改动 | 本地和上游不一致 | 按 `CLAUDE.md` 重放时用上游版本，丢掉本地那份 |

回退：驱动不写 Data 卷，钥匙包也不落盘，包裹格式不变（测试钉住了格式），回退就是启动上一个镜像（如 `cd38`）。但设备句柄报 `sls=0` 期间系统可能已经在 Data 卷的钥匙串库里写了"仅在设置了密码时"类条目，回退到 `sls=3` 后它们的去留不确定（上表倒数第四行），所以回退**不是完全无状态的**。第 10 节的修订版先不改设备句柄，避开这一点。

## 8. 要用户定的问题

1. 是否先做方案 A：取 witheredAd 的 AppleKeyStoreState#2，以及 UniXNU-sheng#144 里"macOS 去掉 `aks-sls=3`"那一半，作为本地"等合并的修复"？
2. ACM 开关：保留本地 `insecure_hpr=1`（推荐），还是照 #144 加 `acm_fastsim=1`，或者两个都要？
3. 驱动改动是原样取 #2，还是加"只在 macOS 生效"的门（更稳，但和上游 PR 有差异，需要在 PR 下说明）？
4. A 不够时做不做 B？B 要在内核里放验证器副本、加 root 同步任务，而且 Octagon 那一关很可能还是过不去。
5. 加不加 `kern.unixnu_aks_diag`（本机诊断，不提 PR）？
6. 测试开机：同意几次 `fastboot boot`？要不要另做一次 iPadOS 回归？
7. 要不要在上游这几个 PR 下反馈 CDP 的结果（留言要先问你）？

## 9. 待核实清单

1. 2.3 的选择器号来自主机 macOS 27.2，需要在 26C5035r 的共享缓存上核对。缓存在 `/Volumes/UniXNUBuild/unixnu-out/ipsw/26C5035r/` 的系统映像里，可以用 `ipsw` 只读取出，或只读挂载（要关沙箱）。
2. `acm_fastsim` 和 `insecure_hpr` 在 26C5035r 的 AppleCredentialManager 里是否等价；平板开机日志 `inited KE[0] (… USESEP=…)` 的实际值。
3. LocalAuthentication 走 PAM 后，CDP 的本机密码一步是否通过；CDP 用的是哪个 LocalAuthentication policy；`No SEP credentials can be added` 对 CDP 和托管有没有影响。
4. 登录、锁屏、改密、CDP 时 macOS 实际调了哪些 AKS 选择器（12、15、42、105……），需要诊断导出才能看到。
5. iPadOS 会不会传 `DeviceHandle`（句柄 `< -3`）；26C5035r 是否确实没有 `lockdownd`。
6. `KE[0]` 的 `kACMCredentialTypePasscodeValidated` 由谁签发，它的条件（钥匙包 UUID、设置了密码、安全时间）软件钥匙包能不能正当满足。这是方案 B 的前提。
7. Octagon 机器 ID 上名单是否真的依赖 BAA（HANDOFF 的推断）。
8. `sls` 的 1、2 对应哪个状态。
9. 驱动编译时拿不拿得到 `XNU_TARGET_OS_OSX`（决定 macOS 门放在驱动里还是板级）。
10. 回退到 `sls=3` 时 securityd 对"仅在设置了密码时"类钥匙串项的处理。

## 10. 4carbon 审查后的修订（2026-11-26，Claude 核对过）

审查原文：[`2026-11-26-software-keybag-passcode-agy-review.md`](2026-11-26-software-keybag-passcode-agy-review.md)。

### 10.1 核对结果

- **采纳（Claude 对源码或 PR 核对属实）**：
  - #2 的判断在读 `aks-sls` 之前就对 `< -3` 的句柄返回 NotFound，所以"用户句柄 NotFound"和"macOS 去掉 `aks-sls=3`"是两件可以分开验证的事（PR #2 diff）。原方案 A 把两者捆在一起，多带了设备句柄从 3 变 0 的副作用。
  - 方案 A 下，设备句柄报 `sls=0` 后，选择器 5/9/12/13 对任何句柄仍无条件成功（`NativeKeyStoreEvents.cpp` 的桩分支）。第 4 节第 5 条说"A 不受影响"不对：只要有组件对设备句柄走 `MKBKeyBagUnlock`，错误密码也会"通过"。
  - 跨选择器不一致：#2 只改 17/35，对 -501 调 7 仍回"已解锁"、23 仍回设备 UUID、40 回 0。
  - #2 在 `scalarInputCount == 1 && scalarInput == nullptr` 时不拒，照旧回设备状态。小问题，取用时补上。
  - 主机测试的拒绝列表没有 42、87、93、105（`test_closed_boundary.py:193`）。
  - `components.toml:258` 钉 `8c70daf`，子模块检出 `6ff4f11`。
  - 内建参数（`BootWatchdogPolicy.c` 的 `PE_builtin_boot_args`）不出现在 `kern.bootargs`，第 6 节"看 `kern.bootargs` 确认 `aks`/`acm_fastsim`"不够。
  - 选择器计数只写到开机进度页一行、46 个字符就截断（`KeyStoreProbe.cpp:50-57`），上机看不到需要的选择器；诊断导出应是首轮上机的前提。
  - 测试顺序：先测对的密码会命中授权缓存或 `sudo` 票据，掩盖校验路径。改为"清缓存（`sudo -k`）→ 空密码必拒 → 错密码必拒 → 对的密码通过"，并补上 G5（改密码）的上机用例。
  - 方案 B 的问题：
    - 内核里软件算 128 字节输出的 PBKDF2，每次约 10 万次 HMAC-SHA512，任何进程都能打开这个用户客户端，构成拒绝服务面；
    - 按 uid 退避会被低权限进程用来锁死管理员；
    - 驱动没有锁；
    - 改密码后旧密码在窗口期内仍能过；
    - 42 的入参很可能是 DER 字典，在内核里手写解析器是新的攻击面。
  - 方案 B 也解决不了 ACM `PasscodeValidated` 或 policy 1027（无 SecureToken）那一类硬门槛。
- **不采纳**：
  - 审查说 `sheng-aks-sls=3` 是笔误：不对。上游 `0523cb4`、本地 `6216a55` 当时加的就是这个名字，后来改名为 `aks-sls`。正文 2.2 已注明改名。
- **记下、待核实**：
  - 审查推断 Octagon 机器 ID 不在名单可能是 IDMS 401 的下游结果，不一定只因 BAA。两者谁先卡住，没有证据。
  - 结论不变：修好本机密码打不通 Octagon。

### 10.2 修订后的推荐

1. **A1（先做）：只改用户句柄，设备句柄保留 `aks-sls=3`。**
   - 取 #2 对 17/35 的用户句柄 NotFound，补上空指针检查。
   - 用板级回调做"只在 macOS 生效"的开关（`KeyStoreProbe.cpp` 里 `#if XNU_TARGET_OS_OSX`，加一个能关掉它的启动参数，便于对照）。不依赖驱动静态库能否拿到 `XNU_TARGET_OS_OSX`。
   - 这和上游 #2 有差异，作为本地修复，不提 PR。要不要在 PR 下反馈，另问用户。
   - ACM 保留 `insecure_hpr=1`，不加 `acm_fastsim`。上机前先只读核对 26C5035r 里两者的分支差异（第 9 节第 2 条）。
2. **同时加 `kern.unixnu_aks_diag`（首轮上机的前提）**：
   - 导出选择器 0–255 的调用次数和最后返回值（含句柄符号），写法照 `kern.unixnu_fairplay_diag`；
   - 用来看系统设置、锁屏、改密码、CDP 实际调了 7/12/15/23/42/105 中的哪些。
3. **A2（只在日志证明需要时）**：
   - 前提：日志证明有组件因为设备句柄报 3 而拒绝。这时再去掉 macOS 的 `aks-sls=3`。
   - 做 A2 之前，先把 5/9/12 对设备句柄的无条件成功改成拒绝或真校验，否则错误密码会被放行。
4. **方案 B 冻结。**如果以后证明确实只差 42/12 的校验（不要 ACM 凭据），改用"专用管理客户端 + 用户态守护进程实时调 OpenDirectory/PAM 校验、内核只转发和限流"。不在内核里存验证器、算 PBKDF2。
5. **测试**：
   - 主机：
     - 17/35 的句柄边界：-4、-3、-2、-1、0、1、`INT32_MIN`，以及 64 位符号扩展和 32 位零扩展的 -501；
     - 空指针；
     - -501 下 7/23/40/12 的期望值钉死；
     - 拒绝列表加 42/87/93/105；
     - macOS 开关关掉时行为和现在一样。
   - 上机：
     - 按 10.1 的顺序，每项先空密码、再错密码、最后对的密码；
     - 每项前后读 `kern.unixnu_aks_diag` 的差值；
     - 补改密码（系统设置、`dscl . -passwd`）后新旧密码的正反测试；
     - 平板上写一个只读的小探针，直接对 `AppleKeyStore` 调 17/35（-3、-501），读返回值。

## 11. 二次审查、26C5035r 二进制核实与 A1+ 定稿

本节在实施前直接反汇编本机 `26C5035r` 解压内核缓存（`/Volumes/UniXNUBuild/unixnu-out/ipsw/26C5035r/kernelcache.decompressed` 内的 `com.apple.driver.AppleCredentialManager`）与 macOS 27 `dyld_shared_cache_arm64e`（`LocalAuthenticationCore`、`CoreCDPInternal`、`MobileKeyBag`）以及 `/usr/lib/pam/pam_opendirectory.so.2`、`/usr/lib/pam/pam_aks.so.2`，把第 2–10 节里的待核实项逐一落到实证，并定下最终实施的 **A1+** 规格。

### 11.1 `26C5035r` 静态反汇编核实结果

1. **`insecure_hpr=1` 与 `acm_fastsim=1` 在 `26C5035r` 中完全等价（第 9 节第 2 条结案）**：
   - `ACMKernelUtils::useSEPDevice()`（`0xfffffe0009050cac`）只是对 `ACMKernelUtils::isFastSimTarget()` 取反。
   - `ACMKernelUtils::isFastSimTarget()`（`0xfffffe0009050b10`）先调 `PE_parse_boot_argn("acm_fastsim", &val, 4)`；未设置时回退到 `ACMKernelUtils::getUInt32PropertyFromDeviceTree("/defaults", "insecure_hpr", 0)`，缓存 `(val == 1)`。
   - 因此 `profile.toml` 现有的 `adt.defaults.u32.insecure_hpr = 1` 已经让 `AppleCredentialManager` 全程走 `SIMT=YES` / `USESEP=NO`，不需要也不应再往紧张的 `kernel_args` 里加 `acm_fastsim=1`。
2. **`A1` 保留整机 `aks-sls=3` 不会挡住 `coreauthd`、`cdpd` 或 `KE[0]`**：
   - `LocalAuthenticationCore` `-[LACPasscodeUserHelper isPasscodeSetForUser:error:]`（`0x1b23c5e9c`）调 `[keyBagProvider keybagForUserId:uid]`（只查 `handle = -uid`，如 `-501`，不查整机 `-3`），且只在 `state == 1`（`Disabled`，对应 `sls=3`）时报 `-5 "Empty password detected"`。当 `-501` 在选择器 17/35 上返回 `kIOReturnNotFound`（`0xe00002f0`）时，`MKBGetDeviceLockStateInfo` 返回 `-8`，映射为 `LACKeyBagStateNotFound (4)`，`4 != 1` 直接返回 `YES`。
   - `CoreCDPInternal` `-[CDPDLocalDeviceSecretProxyImpl hasLocalSecret]`（`0x238cee5e0`）查的是 `ADMUser`（`+[ADMUser currentUser]`），不调 `MobileKeyBag`，整机 `aks-sls=3` 不影响 CDP 弹出本机密码框。
   - `26C5035r` 内核 `ACMKeybagKernelService::_currentDeviceStateFromKeybag`（`0xfffffe0009061c6c`）通过 `IOService::resourceMatching("AKSKernelServices")` 拿内核态 C++ 服务，不走用户态选择器 17/35；`AppleKeyStoreState` 不发布 `AKSKernelServices`，所以 `KE[0]` 内部 `env var 0x22` 恒为默认值 `0`（`Unlocked`），`_verifyPolicyDeviceOwnerAuthenticationImpl`（`0xfffffe0008ffaaf8`）直接接受 `credType == 1`（`Passphrase`）凭据，不要求 `PasscodeValidated`。
3. **`NotFound` 下 `LocalAuthenticationCore` 的两条校验路径**：
   - `-[LACPasscodeVerifierStrategyMacOS verifyPasscode:request:completion:]`（`0x1b24ad96c`–`0x1b24addcc`）：
     - 普通策略（`policy != 1027`）：日志打印 `"Will verify using PAM. No SEP credentials can be added"`，走 `LACPasscodePAMHelper` → `pam_opendirectory.so` → `ODRecordVerifyPassword`（ShadowHash PBKDF2 校验）。
     - `LACPolicyDeviceAdminAuthentication`（`policy == 1027`）：当用户是管理员且 `keybag.state == 4 (NotFound)` 时，日志打印 `"Will verify using OD"`，走 `LACPasscodeODHelper`（`0x1b23d830c`）调 `ODRecordVerifyPasswordExtended` 并传入 `AdditionalACMData: acmContext`。若 OD 插件在无 SEP 机器上不认识 `AdditionalACMData` 字典，才需要后续视日志评估，但改内核 `AppleKeyStoreState` 对此无能为力。
4. **方案 B（含用户态守护进程变体）无需保留**：
   - `KE[0]` 只认内核私有 `AKSKernelServices` 虚表，不看用户态选择器 `42`。若把 `-501` 改成报 `sls=0`（`Unlocked`），反而会把 `LocalAuthenticationCore` 从能工作的 `NotFound → PAM/OD` 路径拉回 `Unlocked → MKB` 分支，而无 SEP 时根本造不出 `KE[0]` 认可的 SEP 凭据。因此方案 B 及其用户态变体彻底放弃，不再作为备选演进方向。

### 11.2 实施时的两个工程约束与 A1+ 微调

1. **驱动层与板级双门控（避免多板构建隐隐患）**：
   - `UniXNU` 构建 `AppleKeyStoreState` 时对每个 `(device, os_profile)` 独立编译（macOS 27 下带 `-DXNU_TARGET_OS_OSX`），但该子模块被多个板级仓库共享。若强依赖板级新增符号，未同步更新的板会链接失败。
   - 因此 **A1+** 采用双层门控：`NativeKeyStoreEvents.cpp` 用 `#if defined(XNU_TARGET_OS_OSX) && XNU_TARGET_OS_OSX` 控制默认行为，并声明可选 `weak_import` 钩子 `native_aks_per_user_not_found(void)`。在 `sheng` 板级 `KeyStoreProbe.cpp` 中实现该钩子，macOS 下默认开启，支持启动参数 `aks-user-notfound=0` 一键回退对照；iPadOS 下默认关闭（除非显式传 `aks-user-notfound=1`）。
   - 同时保留现有 `native_aks_call(selector, rc)` 签名不变，新增 `weak_import` 的 `native_aks_call_detail(selector, scalar_in_count, scalar_in0, rc)` 把句柄与入参个数透传给板级探针。
2. **保护 XNU `__TEXT` 段余量与内核栈安全**：
   - `cd39` 的 XNU `__TEXT` 结束于 `0xfffffff0071de370`（相对基址偏移 `0x1da370`），距 `0x1db000` 上限仅剩 **`0xc90 = 3,216` 字节**。
   - `AksDiagExport.h` 必须参照 `FairPlayDiagExport.h` 用手写小辅助函数拼装文本，避免长 `snprintf` 格式串占 `__TEXT,__cstring`；计数数组（选择器 `0..255` 的总调用数、总末次返回值、`< -3` 用户句柄调用数与末次返回值）和最近 32 次非加解密（跳过高频选择器 `10`/`11` 以防冲掉密码框事件）调用环形缓冲 `{seq, pid, selector, has_in0, in0_i32, rc}` 全部放 `.bss`。
   - `BootDiagExport.c` 的 `kern.unixnu_aks_diag` 输出缓冲使用 `IOMallocData` / `IOFreeData` 堆分配，不占 16 KiB 内核栈。
3. **同步对齐 `UniXNU/components.toml`**：
   - 更新 `drivers/AppleKeyStoreState` 子模块指针的同时，同步更新 `UniXNU/components.toml` 的 `revision` 并补齐 `os_abi = [..., "macos-27.3-26C5035r"]`。

