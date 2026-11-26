# 软件钥匙包设计草案：4carbon 独立审查原文

- 2026-11-26，4carbon（agy，`gemini-4-carbon-high`）在隔离仓库里只读审查。输入：设计草案（当时版本）、`AppleKeyStoreState` 驱动源码与测试、`UniXNU-sheng` 的 `KeyStoreProbe.cpp`/`BootWatchdogPolicy.c`/`board.toml`/`porting.toml` 摘录、`profile.toml`、驱动文档、`components.toml` 摘录、种子脚本、三个上游 PR 的说明和 diff。报告中 `DESIGN.md:N` 指当时草案的行号，`src/…` 指那份副本。
- Claude 的核对结论和据此做的修订写在设计草案第 10 节。要点：报告说 `sheng-aks-sls=3` 是"笔误"**不对**（上游 `0523cb4`/本地 `6216a55` 当时加的就是 `sheng-aks-sls=3`，后来改名为 `aks-sls`）；其余抽查的事实（`components.toml` 钉 `8c70daf` 而检出是 `6ff4f11`、选择器 160 已有名字、主机测试没测 42、内建参数不出现在 `kern.bootargs`、#2 对用户句柄回 NotFound 与 `aks-sls` 无关）属实。

---

审查对象：`DESIGN.md`（2026-11-26 草案）  
对照材料：`src/AppleKeyStoreState/`、`src/sheng/`、`src/UniXNU/` 源码与配置摘录，以及 `prs/` 下三个上游 PR（`AppleKeyStoreState#2`、`UniXNU-sheng#144`、`UniXNU#318`）。  
标注约定：源码与 PR 补丁可直接核实的标 **【事实，文件:行号】**；由已知证据推导、尚未在 `26C5035r` 二进制或实机上直接验证的标 **【推断】**；缺乏公开或现有证据支撑的苹果私有接口细节明确标 **不确定**。

---

## 1. 现状描述与 `src/` 源码一致性核查

总体而言，草案第 2 节的主干事实与 `src/` 基本吻合，但存在 **4 处事实性差错** 和 **6 处影响后续方案判断的关键遗漏**。

### 1.1 选择器表核对（实现 / 无条件成功桩 / 拒绝）

对照驱动实现，当前 `AppleKeyStoreUserClient::externalMethod` 的真实分发表如下：

1. **有实际逻辑或输出的选择器（共 8 个）**：
   - `7`（`kSelLockState`）：要求 `scalarInputCount == 1 && scalarOutputCount == 1 && scalarOutput`，固定输出 `kUnlockedSinceBoot = 4`（bit 2），**不读取 `scalarInput[0]`（句柄），甚至未检查 `scalarInput != nullptr`**【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:34】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:250-254】。
   - `10` / `11`（`kSelWrapKey` / `kSelUnwrapKey`）：用 `SHA256("UniXNU AppleKeyStore v1" || unique-chip-id)` 派生的单一设备密钥做流加密与 8 字节标签校验【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:104-176】。**草案遗漏**：`wrapKey`/`unwrapKey` 虽然要求 `scalarInputCount == 2`（bag 句柄与 key class），但**完全忽略 `scalarInput[0]`（句柄）与 `scalarInput[1]`（class）对密钥派生和认证标签的影响**——任意负句柄（如 `-501`）和任意保护类（class）都共用同一把静态密钥，换一个 class 也能解开同一密文【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:151-176】、【事实，src/AppleKeyStoreState/test_closed_boundary.py:214-217】；此外输入只读 `structureInput`，不支持 `structureInputDescriptor`（而输出 `writeOutput` 支持 `structureOutputDescriptor`）【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:139-176】。
   - `14`（`kSelGetSystem`）：要求 `scalarOutputCount >= 1 && scalarOutput`（不检查 `scalarInputCount`），输出系统句柄 `0`【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:244-249】。
   - `17` / `35`（`kSelDeviceState` / `kSelExtendedDeviceState`）：允许 `scalarInputCount <= 1`（**0 个或 1 个标量输入均可**）且 `scalarOutputCount == 0`，输出含 `ss=4, sls=lockState, sb=0, sfa=0, sgs=0, sas=0, sgpe=0, srcd=0, sms=0, bh=0` 共 10 项的 DER 集合，当前完全不看 `scalarInput[0]`，也不检查 `structureInputSize`【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:211-227】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:255-263】。
   - `23`（`kSelBagUuid`）：**草案遗漏**——头注释写 `scalar in: bag`，但 `bagUuid()` **既不检查 `scalarInputCount`，也不读取 `scalarInput[0]`（句柄）**，对任何句柄都固定返回设备密钥派生的同一个 16 字节 UUID【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:18】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:177-185】。
   - `40`（`kSelGeneration`）：要求 `scalarInputCount == 2 && scalarOutput && scalarOutputCount == 1`，**不看句柄与操作码**，固定输出代数 `0`【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:267-271】。

2. **无条件成功的桩（共 12 个）**：
   - 源码在同一个 `switch` 分支列出 `0, 4, 5, 9, 12, 13, 26, 27, 55, 101, 102, kSelCacheFlow(160)`，只置 `args->scalarOutputCount = 0` 并返回 `kIOReturnSuccess`，**不检查任何输入标量个数、句柄值、输入结构体或输出缓冲区长度**【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:32】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:240-243】。
   - **草案写错之处 1**：草案 2.3 表末行把 `160` 归入“驱动注释说是握手和记账（`:11`、`:20`），本次没逐个对名字”【事实，DESIGN.md:89】；实际上驱动注释第 20 行与代码第 32 行已经明确给出了 `160` 的名字 `aks_enable_cache_flow`（`kSelCacheFlow`），握手/记账注释仅指第 11 行的前 11 个号码【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:11】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:20】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:32】。

3. **拒绝分支与主机测试覆盖偏差**：
   - `args == nullptr` 返回 `kAksError`（`0xe00002bc`），其余未列出的选择器走 `default` 返回 `kAksUnsupported`（`0xe00002c7`）【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:37-38】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:235-236】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:272】。
   - **草案描述不精确之处**：草案 2.1 称 `test_closed_boundary.py` 第 192–195 行“断言其余选择器回 `0xe00002c7`”【事实，DESIGN.md:47】；实际上该测试只抽测了 `{1, 2, 3, 6, 8, 15, 16, 18, 36, 43, 73, 1000}` 这 12 个号码，**并未覆盖本方案最依赖的选择器 `42`（`aks_verify_password`），也未覆盖 `87`、`93`、`105`**【事实，src/AppleKeyStoreState/test_closed_boundary.py:193-196】。
   - 草案 2.3 中选择器 `2/5/6/9/12/13/15/42/55/87/93/105` 对应的 `libaks` 函数名来自主机 macOS 27.2 缓存反汇编而非源码注释，在 `26C5035r` 上是否逐号一致目前仍**不确定**（草案已在 2.3 和 9.1 如实声明待核对）【事实，DESIGN.md:67】、【事实，DESIGN.md:301】。

### 1.2 `aks-sls` 的解析、缓存与诊断导出核对

1. **解析与用途**：
   - `native_aks_lock_state()` 调用 `PE_parse_boot_argn("aks-sls", &value, sizeof(value))`（`unsigned` 4 字节），未传或 `value > 7` 时回退为 `0`，首次调用后缓存到 `static int cached`【事实，src/sheng/KeyStoreProbe.cpp:36-44】。该返回值仅被选择器 `17` 和 `35` 填入 DER 的 `"sls"` 键【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:213】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:259】。
   - **草案写错之处 2**：草案 2.2 第 58 行称上游提交在 `board.toml` 顶层加的是 `sheng-aks-sls=3`【事实，DESIGN.md:58】，但现行源码、配置与移植记录里参数名全部是 **`aks-sls`**（无 `sheng-` 前缀）：`KeyStoreProbe.cpp` 只解析 `"aks-sls"`，`board.toml` 与 `porting.toml` 也均写 `"aks-sls=3"`【事实，src/sheng/KeyStoreProbe.cpp:40】、【事实，src/sheng/board.toml:61】、【事实，src/sheng/porting-excerpt-1-30.toml:17】、【事实，src/sheng/porting-excerpt-930-960.toml:15】。若历史上曾改名，草案未说明；若照写 `sheng-aks-sls=3` 则内核根本不认【事实，src/sheng/KeyStoreProbe.cpp:40】。
   - **草案写过头之处**：草案 2.3 要点称“`设置了密码吗`只有 17/35 的 `sls` 一个来源”【事实，DESIGN.md:92】。对驱动自身可配置状态而言确实只有 `sls` 读取了 `aks-sls`【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:259】，但苹果用户态所有框架是否只看 17/35 的 `sls`（完全不看选择器 7 的位标志或 DER 中 `ss=4` 等其他键）尚未在 `26C5035r` 全量验证，只能算【推断】。

2. **选择器计数器的隐藏截断（草案遗漏）**：
   - 草案 2.3 指出了 `aks_count[96]` 不记 `>= 96` 的选择器且无 `sysctl` 导出【事实，DESIGN.md:96】、【事实，src/sheng/KeyStoreProbe.cpp:25】、【事实，src/sheng/KeyStoreProbe.cpp:85-89】。
   - **草案遗漏**：`aks_publish()` 写入 `boot_progress_ext[1]` 的单行缓冲上限只有 **46 个可见字符**（`used + (unsigned)n > 46` 即 `break`），且按选择器号从 `0` 到 `95` 升序拼接【事实，src/sheng/KeyStoreProbe.cpp:23】、【事实，src/sheng/KeyStoreProbe.cpp:50-57】。只要低号选择器（如 `0, 4, 5, 7, 10, 11, 12, 14, 17, 23`）被调过，46 字节就会填满，排在后面的 `35`、`40`、`42` 即使 `< 96` 也会被直接截断丢弃【推断】。此外计数器更新是非原子 `volatile` 读改写【事实，src/sheng/KeyStoreProbe.cpp:85-89】，且 `KeyStoreProbe.cpp` 头注释第 3 行 `Neither supplies keys or unlock state` 已与第 68–80 行实际提供 `unique-chip-id` 的实现失步【事实，src/sheng/KeyStoreProbe.cpp:2-3】、【事实，src/sheng/KeyStoreProbe.cpp:68-80】。

### 1.3 `board.toml` 覆盖关系与本地分支差异核对

1. **macOS 覆盖行与顶层行确实互不影响**：
   - `porting.toml` 明确规定配置表按顺序合并，但**数组整行替换继承值**（`Arrays replace inherited selections`）【事实，src/sheng/porting-excerpt-1-30.toml:17】。
   - `board.toml` 默认 `os_profile = "ipados-27.0.1-24A446"`，顶层 `payload.kernel_args`（第 61 行）含 `"aks=1", "aks-sls=3"`，供未覆盖 `payload.kernel_args` 的 iPadOS 27 使用【事实，src/sheng/board.toml:9】、【事实，src/sheng/board.toml:61】、【事实，src/sheng/board.toml:213-216】。
   - `ipados-17.7.11-21H461`（第 185 行，仅 `"aks=1"`）、`ipados-26.5.2-23F84`（第 204 行，最小参数集，连 `"aks=1"` 都没有）和 `macos-27.3-26C5035r`（第 267 行，含 `"aks=1", "aks-sls=3"`，空格连接后恰为 905 字节）各自定义了完整替换数组【事实，src/sheng/board.toml:185】、【事实，src/sheng/board.toml:204】、【事实，src/sheng/board.toml:267】。因此只修改 `board.toml:267` 绝不会改变任何 iPadOS profile 的启动参数【事实，src/sheng/porting-excerpt-1-30.toml:17】。

2. **草案写错与遗漏的仓库状态细节（共 4 处）**：
   - **写错之处 3（`components.toml` 基线哈希）**：草案 2.1 与 2.7 称本地检出为 `6ff4f11`【事实，DESIGN.md:45】、【事实，DESIGN.md:130】，但 `components.toml` 当前锁定的 `AppleKeyStoreState` `revision` 实为 `8c70daf814aafdf4a3d35e40dde0322655fd0a83`【事实，src/UniXNU/components-excerpt-251-271.toml:8】；草案第 5 节改动清单只列了改第 261 行 `os_abi`，漏了同步更新第 258 行 `revision`【事实，DESIGN.md:203】、【事实，prs/UniXNU-318.md:15】。
   - **写错之处 4（文档改动归源）**：草案第 5 节将修改 `docs/xnu/boot-arguments.md` 的来源标为 `#318`【事实，DESIGN.md:204】，但 `UniXNU#318` 只改了中英文 `apple-key-store-state.md`、`components.toml` 和 `profile.toml`，并未触碰 `boot-arguments.md`【事实，prs/UniXNU-318.md:22-77】。
   - **遗漏之处（本地分支与 PR #144 / #318 的冲突面）**：本地 `board.toml:267` 是 12 GiB 机型定制行（905 字节，含 `vm_compression_limit=1572864`，去掉了 `autoreset=7200` 等），与 PR #144 的上游基线行（972 字节）不同【事实，src/sheng/board.toml:262-267】、【事实，prs/UniXNU-sheng-144.md:44-45】；本地 `BootWatchdogPolicy.c:68` 也已有 `exec-env=iconservicesagent:CI_ENABLE_MPS=0 vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd`，不能直接套用 PR #144 补丁【事实，src/sheng/BootWatchdogPolicy.c:68】、【事实，prs/UniXNU-sheng-144.md:60-63】；本地 `profile.toml:59` 排除了 `!com.apple.driver.AppleSEPManager`，但未像 PR #318 那样同时排除 `!com.apple.driver.IOSlaveProcessor`【事实，src/UniXNU/profile.toml:59】、【事实，prs/UniXNU-318.md:74】。

---

## 2. 方案 A 的正确性与副作用审查

### 2.1 PR #2 句柄判定的盲区与跨选择器分裂

`AppleKeyStoreState#2` 在选择器 `17` 和 `35` 中新增的判断为：
`if (args->scalarInputCount == 1 && args->scalarInput && (int32_t)args->scalarInput[0] < -3) { rc = kAksNotFound; break; }`【事实，prs/AppleKeyStoreState-2.md:40】。

1. **漏掉的调用形态与参数边界**：
   - **多标量或结构体传参**：若 `26C5035r` 的 `libaks`（尤其是选择器 `35` `aks_get_extended_device_state`）存在 `scalarInputCount > 1` 的调用形态，第 257 行会直接返回 `kIOReturnBadArgument`（不会静默回退设备状态，但会报错）【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:257】；反之，若存在 `scalarInputCount == 0` 而通过 `structureInput`（DER 选项字典）传句柄的调用形态，驱动未检查 `structureInputSize == 0`，会漏判并返回设备级 `sls=0`【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:257-262】、【推断】。在 `26C5035r` 二进制核对前，35 号选择器是否存在结构体入参仍**不确定**。
   - **`scalarInput == nullptr` 空指针边界小瑕疵**：当 `scalarInputCount == 1 && args->scalarInput == nullptr` 时，PR #2 跳过 `< -3` 判断并继续返回设备状态 `kIOReturnSuccess`，而选择器 `7` 对空指针或坏参数返回 `kIOReturnBadArgument`，此处应先拒掉空指针【事实，prs/AppleKeyStoreState-2.md:36-46】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:251-252】。
   - **特殊 `uid` 与非 `-3`/`0` 句柄**：按 `MobileKeyBag` 对 `DeviceHandle` 取 `-uid` 的规则【事实，DESIGN.md:100】：
     - `root`（`uid = 0`）的 `-uid` 为 `0`，与 `kSystemHandle = 0` 重合，会拿到 `sls=0` 而非 `NotFound`【推断】；
     - 系统低号用户 `uid = 1, 2, 3` 对应 `-1, -2, -3`，`nobody`（`uid = (uid_t)-2 = 0xfffffffe`）取负在 32 位有符号下变成 `+2`，以及任何 `> 0` 的显式钥匙包句柄，均不满足 `(int32_t)scalarInput[0] < -3`，会被当成“已解锁钥匙包”返回 `sls=0`（尽管驱动根本不支持 `aks_create_bag(2)`/`aks_load_bag(6)`）【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:235】、【事实，prs/AppleKeyStoreState-2.md:40】、【推断】。

2. **跨选择器状态分裂（草案未分析）**：
   - 合入 PR #2 后，对同一个用户句柄 `-501`：查选择器 `17/35` 返回 `kIOReturnNotFound`【事实，prs/AppleKeyStoreState-2.md:40-42】；但查选择器 `7`（`aks_get_lock_state`）仍回 `4`（已解锁）、查选择器 `23`（`aks_get_bag_uuid`）仍回设备 16 字节 UUID、查选择器 `40`（`aks_generation`）仍回 `0`、调选择器 `10/11`（包裹/解包）和 `12/13`（解锁/上锁桩）仍全部返回 `kIOReturnSuccess`【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:151-185】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:240-254】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:267-271】。
   - 若有任何守护进程先走选择器 `7` 或 `23` 探测 `-501`，会得到与 `17/35` 完全矛盾的“钥匙包存在且已解锁”结论【推断】。

### 2.2 设备句柄从 `sls=3` 变 `sls=0` 的行为变化与正交性拆解

1. **草案未拆清的两个正交改动**：
   - 在 PR #2 代码中，句柄 `< -3`（如 `-501`）在调用 `native_aks_lock_state()` **之前**就已经 `break` 返回 `kAksNotFound`【事实，prs/AppleKeyStoreState-2.md:40-45】。也就是说：**无论 `aks-sls` 是 `3` 还是 `0`，`-501` 都固定返回 `NotFound`；去掉 `board.toml:267` 的 `"aks-sls=3"` 只会改变设备/系统句柄（`0`、`-3` 或无标量输入）的返回值**【事实，prs/AppleKeyStoreState-2.md:40-45】。
   - 草案第 3 节把两件事捆绑为方案 A，第 7 节风险表又退一步说“必要时设备句柄保留 3、只改用户句柄（A 的变体）”【事实，DESIGN.md:141-143】、【事实，DESIGN.md:280】，却没有交代：究竟是 `coreauthd`、`secd` 还是 `cdpd` 要求设备句柄 `-3` 必须报 `sls=0`？这一点完全可以在实机上用启动参数拆开验证【推断】。

2. **设备句柄报 `sls=0`（“有密码、已解锁”）的实际副作用**：
   - **`WhenPasscodeSet` 钥匙串项的静默降级与回退矛盾**：设备报 `sls=0` 后，应用与系统守护进程被允许创建 `kSecAttrAccessibleWhenPasscodeSet*` 项，但底层 `wrapKey` 既无口令参与也忽略保护类参数【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:151-162】、【事实，DESIGN.md:186】。更重要的是，**草案第 287 行称“两个方案都不写 Data 卷……所以回退就是启动上一个镜像，已有钥匙串项照常可用”，与第 282 行“回退到 `sls=3` 后 securityd 可能清掉或拒绝此类钥匙串项”自相矛盾**【事实，DESIGN.md:282】、【事实，DESIGN.md:287】：驱动虽不写盘，但 `secd`/`securityd` 在 `sls=0` 期间写入持久化 Data 卷钥匙串库的 `WhenPasscodeSet` 条目已经落盘，回退旧镜像并非完全无状态【推断】。
   - **其他不传 `DeviceHandle` 的守护进程存在双向风险**：
     - 若某守护进程查默认句柄 `-3` 看到 `sls=0` 后对 `-3`/`0`（或对 `root` 句柄 `0`）调选择器 `42`（`aks_verify_password`），会因 `0xe00002c7` 失败【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:235】、【推断】；
     - 反之，**草案第 189 行断言“A 对用户句柄报 `NotFound`，不受选择器 5/9/12/13 无条件成功桩影响”不成立**【事实，DESIGN.md:189】：在方案 A 下，设备句柄 `0`/`-3` 恰恰改成了报“有密码（`sls=0`）”，而且选择器 `12`（`aks_unlock_bag`）和 `9`（`aks_unlock_device`）对设备句柄 `0`/`-3` 乃至用户句柄 `-501` 依然无条件返回成功——任何改走 `MKBKeyBagUnlock` 验密的组件都会出现**任意错误密码均通过**的假成功风险【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:240-243】、【推断】。
   - **锁屏解锁**：macOS 常规锁屏走 `loginwindow`/`coreauthd` → PAM/OpenDirectory，对 uid 501 预计与系统设置弹窗一致走 ShadowHash，但锁屏唤醒后 `secd`/登录钥匙串是否因设备 `sls=0` 触发额外 MKB 调用仍需实机日志确认【推断】。

### 2.3 iPadOS 受影响评估与“仅 macOS 生效”门的位置

1. **iPadOS 潜在影响**：`AppleKeyStoreState` 同时被 iPadOS 17、26、27 和 macOS 27.3 四个构建共享【事实，src/sheng/board.toml:20】、【事实，src/sheng/board.toml:176】、【事实，src/sheng/board.toml:196】、【事实，src/sheng/board.toml:224】。iPadOS 虽不使用 macOS 多用户 uid 机制，但存在 Shared iPad / 企业数据隔离 Persona keybag 及 `libaks` 内部负伪句柄的可能性；在未反汇编核查 iPadOS 17/26/27 的 `libaks` 是否存在 `< -3` 伪句柄前，是否受影响**不确定**【推断】。
2. **应加门控，且放在板级（`KeyStoreProbe.cpp`）明显优于放在驱动内编译宏**：
   - `components.toml` 显示 `AppleKeyStoreState` 由 `build-arm-driver.py` 独立编译为单一静态库 `build/apple-key-store-state/libAppleKeyStoreState.a`，驱动源码仅依赖 `IOKit` 头并通过 `extern "C" native_aks_*` 回调读取平台策略【事实，src/UniXNU/components-excerpt-251-271.toml:18-19】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:21-28】。驱动构建脚本是否传入 `XNU_TARGET_OS_OSX`、不同 OS 是否共享该静态库缓存均未确认【推断】。
   - 反观板级包代码已明确使用 `#if XNU_TARGET_OS_OSX` 且可直接调 `PE_parse_boot_argn`【事实，src/sheng/BootWatchdogPolicy.c:67】、【事实，src/sheng/KeyStoreProbe.cpp:9-10】。因此最佳分层是：**驱动只提供机制，通过板级回调（如 `native_aks_per_user_not_found()`，在 `KeyStoreProbe.cpp` 中仅在 `#if XNU_TARGET_OS_OSX` 下且未被启动参数关闭时返回 `true`）控制开关**，既零风险隔离 iPadOS，又方便实机用启动参数随时 A/B 对比【推断】。

### 2.4 `acm_fastsim=1` 与本地 `insecure_hpr=1` 的取舍

- 本地 `profile.toml` 已配置 `adt.defaults.u32.insecure_hpr = 1`，注释说明 `ACMKernelUtils::useSEPDevice()` 先查启动参数 `acm_fastsim`、再查 `/defaults/insecure_hpr`【事实，src/UniXNU/profile.toml:113-118】；而 PR #318/#144 提到 `acm_fastsim=1` 还会置位 `ACMKernelUtils::isFastSimTarget()`（对应开机日志 `inited KE[0]` 中的 `SIMT=` 标志，以及 `This is a fastsim product`）【事实，prs/UniXNU-318.md:10】、【事实，DESIGN.md:113】。
- **取舍判断**：
  1. **同意默认先只保留 `profile.toml` 的 `insecure_hpr=1`、不加 `acm_fastsim=1`**：一来 `cd37-oc` 日志已证明仅靠 `insecure_hpr=1` 即可建起 ACM 上下文并算出 `ACMRequirement`【事实，DESIGN.md:112】；二来 `insecure_hpr=1` 位于 OS 级 `profile.toml` 的 ADT 中，不占用板级 1000 字节命令行配额，职责归属比 PR #144 塞进板级 `BootWatchdogPolicy.c` 更合理，且避免开启预硅模拟器 `SIMT` 可能附带的其他检查放宽【事实，src/UniXNU/profile.toml:115-118】、【事实，prs/UniXNU-sheng-144.md:60-63】、【推断】。
  2. **但必须补一步静态核查**：因为 PR #144 作者实机跑通 Screen Sharing 密码框时带了 `acm_fastsim=1`【事实，prs/UniXNU-sheng-144.md:20-22】，上机前应在 `26C5035r` 的 `AppleCredentialManager` 中反汇编核清 `isFastSimTarget()` 与 `useSEPDevice()` 的全部分支差异，防止把“少开了 `SIMT` 分支导致的失败”误判成“方案 A 路线走不通”【推断】。

---

## 3. 方案 B 的安全设计与替代方案审查

草案中方案 B（内核持有每用户 PBKDF2 验证器 + `WatchPaths` root 任务推送）在安全边界、并发抗 DoS 与协议复杂度上**多处站不住脚**。

### 3.1 验证器来源与同步机制的脆弱性

1. **`ShadowHashData` 格式假设过窄**：种子脚本写入的是双层 binary plist，且仅含 `SALTED-SHA512-PBKDF2`（32 字节盐、50000 次、128 字节输出）【事实，src/UniXNU/make-macos-data-seed.py:192-201】。但系统运行中经 `opendirectoryd` 改密或绑定 Apple ID 后，`ShadowHashData` 可能包含 `SRP-RFC5054-4096-SHA512-PBKDF2` 等多种哈希字典或可变参数【推断】；若同步器写死单一键或固定长度，改密后可能静默丢失验证器并退回 `NotFound`【推断】。
2. **启动时序与非原子读取竞态**：`RunAtLoad` 辅助任务晚于内核与早期守护进程启动，开机早期对 `-501` 先回 `NotFound`、推送后突变为 `sls=0`，状态跳变可能污染 `coreauthd` 缓存；同时 `opendirectoryd` 重写 `<name>.plist` 期间 `WatchPaths` 触发读取可能读到半写文件而误删内核验证器【推断】。

### 3.2 特权推送选择器的保护存在实现陷阱

1. **`AppleKeyStore` 允许任意非特权进程打开客户端**：`AppleKeyStore::open` 在 `aks=1` 时对所有进程无条件创建 `AppleKeyStoreUserClient`，且当前类内**未保存 `open` 时的 `task_t` 或 `securityToken`**【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:229-231】、【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:282-294】。若把私有推送选择器直接加在通用 `AppleKeyStoreUserClient::externalMethod` 上，一旦误用 `current_task()` 而非在 `newUserClient`/`initWithTask` 阶段用 `clientHasPrivilege(securityToken, ...)` + `IOTaskHasEntitlement(owningTask, ...)` 绑定独立管理客户端（专用 `type`），就会产生 Mach 端口传递或权限校验绕过风险，导致普通用户篡改任意 `uid` 的钥匙包验证器【推断】。
2. **自定义 entitlement 的 AMFI 签名门槛被低估**：当前 `profile.toml` 启用了 `AppleMobileFileIntegrity` 且设 `amfi-only-platform-code = 1`、依赖 `StaticTrustCache` 与签名根策略【事实，src/UniXNU/profile.toml:30】、【事实，src/UniXNU/profile.toml:60-62】、【事实，src/UniXNU/profile.toml:100】。新增带私有 entitlement 的辅助二进制需要打入 TrustCache 并确认 AMFI 不会因非平台受限 entitlement 拒绝执行【推断】。此外，root 原本就可直接改写 `0600` 的 `dslocal` 用户 plist 让合法同步任务代推【事实，src/UniXNU/make-macos-data-seed.py:183-201】，entitlement 防的只是非 root 进程直调驱动，草案第 188 行对此定位应写清【事实，DESIGN.md:188】。

### 3.3 内核态纯软 PBKDF2 的拒绝服务（CPU 耗尽与跨用户锁死）

1. **单次验证算力开销被低估一倍**：SHA-512 单块输出为 64 字节，而 `ShadowHashData` 的 `entropy` 长 **128 字节**、迭代 `50000` 次【事实，src/UniXNU/make-macos-data-seed.py:192-193】。按 PBKDF2 标准（`dkLen = 128 > hLen = 64`），内核每次验密必须计算 **2 个完整分块，合计 100,000 次 HMAC-SHA512（约 200,000 次纯软件 SHA-512 压缩运算）**【推断】。
2. **两类直接 DoS 向量**：
   - **CPU 饱和**：任何沙箱内低权限进程都能并发打开多个 `AppleKeyStoreUserClient`【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:282-294】，8 线程并发调用选择器 `42`（甚至循环提交正确密码绕过失败退避，或在首次计算返回前并发洪泛），即可耗尽 SM8550 全核内核态 CPU【推断】；
   - **跨进程锁死管理员账号**：草案 3.2 提出对选择器 `42`“按 uid 计数退避”【事实，DESIGN.md:159】。由于 `externalMethod` 不校验调用方 `uid` 是否等于目标 `-uid`（系统守护进程 `coreauthd` 代表用户验密时调用方是 root/守护进程），本机任意低权限进程只要持续对 `-501` 发送错误口令，就能把管理员 `uid 501` 永久打进退避锁死状态【推断】！
   - 此外，当前驱动完全无互斥锁（连 `deviceKey` 的 `ready` 都是无锁 `volatile`）【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:105-117】，方案 B 引入动态 `uid` 表读写若缺少 `IOLock` 保护会在并发验密与推送更新时触发内核内存损坏【推断】。

### 3.4 选择器 `5/9/12/13` 桩与未核实的内核解析面

1. **草案第 3 节与第 4 节自相矛盾且未闭环**：
   - 第 4 节安全取舍称选择器 `5, 9, 12, 13` 在方案 B 下都必须改掉无条件成功桩【事实，DESIGN.md:189】，但第 3 节方案 B 的“驱动行为”清单**只写了改 `17/35`、`42` 和 `12`，漏掉了 `5`（`aks_set_system_with_passcode`）、`9`（`aks_unlock_device`）和 `13`（`aks_lock_bag`）**【事实，DESIGN.md:158-162】。
   - 更严重的是，方案 B 第 162 行规定“**设备句柄和 iPadOS 的行为一律不变**”【事实，DESIGN.md:162】，意味着设备句柄 `0`/`-3` 仍报 `sls=0`，而对设备句柄调选择器 `9` 或 `12` 依然无条件成功【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:240-243】；同时选择器 `13` 是上锁而非验密，若返回成功但 `17/35` 仍回 `sls=0`（未上锁），会造成锁态前后矛盾【推断】。
2. **选择器 `42` 与 `12` 的内核 DER 解析攻击面未评估**：草案第 84 行已写出 `42` 对应 `aks_verify_password_with_opts`（承载 `MKBVerifyACMPasswordWithContext`）【事实，DESIGN.md:84】。`libaks` 带 `_with_opts` 的接口通常通过 `structureInput` 传入复杂 DER 编码字典（含口令、ACM 上下文、标志位等）而非裸密码字节流（具体布局在 `26C5035r` 上**不确定**）【推断】。在向全体本地进程开放的 ring-0 `IOUserClient` 里手写复杂 DER 解析器，一旦边界校验有误就是直接的内核提权漏洞面【推断】。

### 3.5 改密窗口漏洞

- `launchd` 对非长驻 `WatchPaths` 任务默认有 10 秒节流间隔（`ThrottleInterval`），改密后窗口可达数秒至十余秒【推断】。在此窗口内不仅新密码在 MKB 路会被拒（还会误累加失败退避计数），**已被撤销的旧密码在 MKB 路仍然有效**【推断】。
- 草案第 284 行提出的“验证失败时让任务立即重读”**无法修复旧密码仍能通过的问题**（旧密码验证会直接判成功，不触发重读）；而“内核按 plist 修改时间作废验证器”需要 IOKit 驱动跨层访问 VFS 路径属性，锁序与沙箱复杂度高【事实，DESIGN.md:284】、【推断】。

### 3.6 更简单且更安全的替代方案

1. **首选：若需 ACM 凭据，方案 B 本身也无济于事（见第 5 节），直接停在方案 A，不写方案 B**【推断】。
2. **备选（若实机日志证明某流程只调选择器 `42`/`12` 验密、不要求 ACM 凭据）：采用“内核转发 + 用户态守护进程实时调 OpenDirectory”替代“内核存 PBKDF2 + 文件监视”**【推断】：
   - 做法：新增专用 `IOUserClient` `type`（在 `newUserClient` 处校验 root + entitlement），由常驻小守护进程保持连接；当普通客户端对 `-uid` 调用选择器 `42`/`12` 时，内核只做全局并发限流（如信号量上限 2）并把请求包上抛给该守护进程，在用户态解析参数并直接调用 `ODRecordVerifyPassword` / PAM 实时验密，将布尔结果回传内核。
   - 优势：**内核零密码哈希表、零 SHA-512/PBKDF2 CPU 消耗、零内核复杂 DER 解析面、零改密同步窗口（旧密码即刻失效）、天然兼容 SRP 等所有 OpenDirectory 密码格式及策略**【推断】。
   - 即便退一步仍要在内核算哈希，也应直接链接内核已构建并预链接的 `corecrypto`（`build-corecrypto-14.py` / `com.apple.kec.corecrypto`）而非手写慢速 C++ SHA-512【事实，src/sheng/board.toml:224】、【事实，src/UniXNU/profile.toml:59】。

---

## 4. 测试方案审查：能否区分“成功”与“假成功”及缺失测试

草案第 268 行要求手工项“正反各测一次：对的密码过，错的密码拒”意识正确【事实，DESIGN.md:268】，但现有设计仍无法可靠排除三类“假成功”，且完全漏掉了目标 G5 的验证。

### 4.1 现有测试无法排除的“假成功”场景

1. **桩选择器 `12` / `5` / `9` 放行 + 下游报错造成的假象**：选择器 `5, 9, 12` 对任意错密码乃至空密码都无条件返回 `kIOReturnSuccess`【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:240-243】。在测试 Resume Data Sync（G2）时，由于正测预计也会卡在下游 Octagon/IDMS 报错【事实，DESIGN.md:30】，如果某一步实际走的是选择器 `12`（假成功），正测和反测都会“关掉密码框、然后报同步失败”！若只看 UI 最终失败而不比对日志阶段，就会漏检错密码穿透【推断】。
2. **正反测试顺序颠倒导致命中凭据缓存**：草案未规定先测错还是先测对【事实，DESIGN.md:260-269】。若先测正确密码，`authd` 授权缓存（如 `system.preferences.*` 宽限期）、`coreauthd` 上下文或 `sudo` 5 分钟票据（尤其种子镜像还支持 `--auto-login` 写 `/private/etc/kcpassword`）【事实，src/UniXNU/make-macos-data-seed.py:252-258】会让后续操作免密或走缓存，掩盖真实校验路径；`sudo -v` 在票据有效期内甚至根本不问密码就直接返回 0【推断】。
3. **启动参数检查命令漏看内置参数**：草案第 243 行用 `sysctl -n kern.bootargs | tr ' ' '\n' | grep '^aks'` 检查【事实，DESIGN.md:243】，但 `BootWatchdogPolicy.c` 注释已说明 `PE_builtin_boot_args` 中的内置开关不会出现在 `kern.bootargs` 命令行字符串里【事实，src/sheng/BootWatchdogPolicy.c:65-70】。仅看 `kern.bootargs` 无法确认 `acm_fastsim` 等内置开关的实际生效状态【推断】。

### 4.2 必须补充的测试清单

1. **主机测试（`test_closed_boundary.py` 与配置检查）补充**：
   - 显式把选择器 `42, 87, 93, 105` 加入 `0xe00002c7` 拒绝断言（修补当前只测 `43` 没测 `42` 的缺口）【事实，src/AppleKeyStoreState/test_closed_boundary.py:193-196】；
   - 补齐 `17/35` 句柄边界矩阵：`-4`（最小 `< -3` 边界，回 `0xe00002f0`）、`-3`、`-2`、`-1`、`0`、`1`、`INT32_MIN`、64 位符号扩展 `(uint64_t)(int64_t)-501` 与 32 位零扩展 `(uint64_t)(uint32_t)-501`，以及 `scalarInputCount == 1 && scalarInput == nullptr`（应回 `kIOReturnBadArgument`）；
   - 显式断言对 `-501` 调用选择器 `7`、`23`、`40`、`12` 的预期返回值（无论决定保留现状还是一并回 `NotFound`，均须钉死预期）；
   - 若未来做方案 B，必须补：**空密码 `""`、超长密码、末尾差 1 比特密码、跨 `uid` 串号验证（用 502 的密码验 `-501` 必拒）、选择器 `12/5/9` 传错密码必拒（不再无条件成功）、并发多线程压测与畸形输入 Fuzz**。

2. **上机测试补充**：
   - **强制“清缓存 → 空密码必拒 → 错密码必拒 → 正确密码通过”顺序**：测 `sudo` 前必跑 `sudo -k`；每一项先输空密码和错密码，确认 UI 在本地密码框当场拒绝、日志出现 `ODErrorCredentialsInvalid` / `LAErrorAuthenticationFailed`，且 `cdpd` **绝未进入**备份恢复/Octagon 阶段，最后再输正确密码；
   - **直接核对 `kern.unixnu_aks_diag` 前后差值**：记录每次弹窗前后各选择器的调用增量与最后返回值，重点确认选择器 `5, 9, 12` 未被当作验密接口放行错误口令，并观察 `15, 42, 105` 是否被调用；
   - **补充 G5（改密同步）实机测试（草案完全遗漏）**：草案把 G5 列为核心目标【事实，DESIGN.md:19】，第 6 节却无任何改密用例【事实，DESIGN.md:216-273】。必须实测通过系统设置及 `dscl . -passwd` 改密后：(a) 改密操作本身不因 AKS 拒绝 `15/105` 而报错中断；(b) 旧密码立即在 `coreauthd`/系统设置密码框被拒；(c) 新密码立即通过（若启用了自动登录还需留意 `/private/etc/kcpassword` 是否同步）；
   - **补充用户态 10 行 IOKit 直连探针（只读）**：在平板上直接对 `AppleKeyStore` 调 `17/35`（传 `-3`、`-501`）和 `42`（传错密码），直接读内核返回的 `IOReturn` 和 `sls` 值，替代单纯看 `kern.bootargs`。

---

## 5. “能做到 / 做不到”诚实度评估

草案第 1 节没有夸大方案收益，明确告知用户“最可能的结果是 Resume Data Sync 不再卡在密码错，而是往前走到 Octagon/托管那一步再失败”【事实，DESIGN.md:30】，整体态度诚实克制。但有两处关键技术边界需要更准确地向用户交底：

1. **Octagon 机器 ID（`on list: NO` / `excluded`）与 IDMS 401 的关系**：
   - 草案如实把“机器 ID 上名单依赖 BAA（安全芯片密钥生成失败 `-26275`）”标为【推断】，同时把 `IDMS 401` 列为“第三道独立的关”【事实，DESIGN.md:27】、【事实，DESIGN.md:307】。
   - 需要修正的认知是：本地已配置 `FairPlayIOKit` 预链接与 `vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd` 处理 Anisette/设备置备层【事实，src/UniXNU/profile.toml:55-59】、【事实，src/sheng/BootWatchdogPolicy.c:68】。在苹果账户架构下，Octagon 信任列表中的机器 ID（MID）本身就依赖 `akd` 向 IDMS/Cuttlefish 完成认证注册与设备列表同步——**当 `akd` 访问 IDMS 已经在报 401 时，机器 ID 进不了可信名单很可能是 IDMS 401 的直接下游结果，而未必单由 SEP BAA `-26275` 引起**【推断】（两者具体谁先卡死，在抓到完整 `akd`/`octagon` 交互前**不确定**）。但这不影响草案的核心结论：**修好本机钥匙包密码确实不可能打通 Octagon 入圈与 iCloud 钥匙串同步**【推断】。

2. **CDP（G2）与 policy `1027` / SEP-ACM 凭据：对方案 A 诚实，但对方案 B 的能力边界交代不够彻底**：
   - 三个上游 PR 均明确声明：凡是严格要求 SEP 凭据（如无 SecureToken 下调用 `ODRecordVerifyPasswordWithOptions` 附带 `AdditionalACMData`，典型如 `LACPolicyDeviceAdminAuthentication` / policy `1027`）的策略都会被拒绝【事实，prs/UniXNU-318.md:14】、【事实，prs/UniXNU-sheng-144.md:12】、【事实，DESIGN.md:134】。
   - 草案虽然在第 164 行提到方案 B 需先查清 `KE[0]` 凭据条件【事实，DESIGN.md:164】，但在整体叙事上仍把方案 B 作为“若 CDP 要钥匙包/ACM 凭据时的备选方案”【事实，DESIGN.md:181】、【事实，DESIGN.md:278】。这里应当直接向用户挑明两层硬约束：
     1. 若调用方走的是 `opendirectoryd` 的 `ODRecordVerifyPasswordWithOptions` + `AdditionalACMData`，本机用户记录只有 `;ShadowHash;` 而无 `;SecureToken;`【事实，src/UniXNU/make-macos-data-seed.py:199】，且本设计明确不开 SecureToken【事实，DESIGN.md:34】，`opendirectoryd` 会直接报 `ODErrorCredentialsMethodNotSupported`【事实，DESIGN.md:106】，改内核钥匙包驱动根本拦不到这一步【推断】；
     2. 若调用方要求闭源预链接的 `AppleCredentialManager`（`KE[0]`）持有 `kACMCredentialTypePasscodeValidated` 凭据【事实，src/UniXNU/profile.toml:59】、【事实，DESIGN.md:113】，而 UniXNU 自写的 `AppleKeyStoreState` 与 `AppleCredentialManager` 之间没有任何内核凭据签发接口【事实，src/AppleKeyStoreState/NativeKeyStoreEvents.cpp:21-28】，**仅在 `AppleKeyStoreState` 内加 PBKDF2 校验（方案 B）同样无法凭空让 `KE[0]` 产出该凭据**【推断】。
   - 因此诚实的表述应是：**如果 CDP 撞上的是 policy `1027` / ACM `PasscodeValidated` 硬门槛，现行框架下的方案 A 和方案 B 大概率都做不到**【推断】。

---

## 6. 审查结论与最重要的 5 条修改意见

### 6.1 审查结论

**修改后同意推荐路线**：赞同“**先实施修正后的方案 A 上机验证并采集诊断日志，当前不开发方案 B**”的核心决策；**不同意**按草案原样将方案 B 作为预设演进实现（其内核态软算 128B PBKDF2、无锁/退避 DoS 风险、改密旧密码残留窗口及无法签发 ACM 凭据的硬伤明显）。

### 6.2 最重要的 5 条修改意见

1. **在板级给方案 A 加上“仅 macOS 生效”门控，并修补句柄判定与跨选择器分裂**：
   通过 `KeyStoreProbe.cpp` 的 `#if XNU_TARGET_OS_OSX` 板级回调（而非在独立构建的 `AppleKeyStoreState` 静态库里依赖未核实的编译宏）启用用户负句柄 `kIOReturnNotFound` 逻辑，彻底零风险隔离 iPadOS 17/26/27【事实，src/UniXNU/components-excerpt-251-271.toml:18-19】、【事实，src/sheng/BootWatchdogPolicy.c:67】；同时修掉 PR #2 中 `scalarInputCount == 1 && !args->scalarInput` 未报 `kIOReturnBadArgument` 的漏洞【事实，prs/AppleKeyStoreState-2.md:40】，并在 `26C5035r` 上核实选择器 `7`、`23` 对 `< -3` 句柄是否也应同步返回 `kIOReturnNotFound`。

2. **拆解验证“用户句柄回 `NotFound`”与“设备句柄去掉 `aks-sls=3`”，上机前先静态核清 `isFastSimTarget()`**：
   由于 PR #2 对 `-501` 回 `NotFound` 不依赖 `aks-sls` 取值【事实，prs/AppleKeyStoreState-2.md:40-45】，应先验证保留 `aks-sls=3`（仅改用户句柄）能否跑通 G1/G3，只有实机证明 `coreauthd`/`cdpd` 确实要求设备句柄 `-3` 为 `0` 时才去掉 macOS 的 `aks-sls=3`，以规避不必要的 `WhenPasscodeSet` 降级与选择器 `9/12` 假成功暴露面【推断】；合并时注意保留本地 `board.toml:267`、`BootWatchdogPolicy.c:68` 的 12 GiB 分支改动并同步更新 `components.toml` 第 258 行 `revision`【事实，src/sheng/board.toml:267】、【事实，src/UniXNU/components-excerpt-251-271.toml:8】；同时先反汇编 `26C5035r` 的 `AppleCredentialManager` 确认仅靠 `insecure_hpr=1` 不会比 `acm_fastsim=1` 少开必要的软件命令分支【推断】。

3. **将 `kern.unixnu_aks_diag` 从“可选建议”升级为方案 A 首轮上机的前置必做项**：
   鉴于现有 `aks_count[96]` 不导出 `sysctl` 且被 `boot_progress_ext` 的 46 字节行宽严重截断【事实，src/sheng/KeyStoreProbe.cpp:50-57】，首轮上机必须带上全范围（`0..255`）选择器调用次数与最近返回码导出，用实测数据直接回答系统设置、锁屏、改密、CDP 究竟调了 `12/15/42/105` 中的哪几个。

4. **补齐防“假成功”规程与目标 G5（改密）测试**：
   主机单测补齐选择器 `42` 拒绝断言与 `-4/-3/-2/-1/0/1` 边界值【事实，src/AppleKeyStoreState/test_closed_boundary.py:193-196】；实机测试强制执行“清缓存（`sudo -k`）→ 空密码必拒 → 错密码必拒（核对 `ODErrorCredentialsInvalid` 日志且确认选择器 `5/9/12` 未放行、CDP 未越过密码框）→ 正确密码通过”的顺序，并补上草案完全遗漏的 `dscl . -passwd` / 系统设置改密回归测试【事实，DESIGN.md:19】、【事实，DESIGN.md:216-273】。

5. **冻结现行方案 B 设计；更正草案中前后矛盾的文字与勘误**：
   在文档中明确：若 CDP 要求 ACM `PasscodeValidated` / policy `1027`，不改闭源 ACM 且不开 SecureToken 的方案 B 同样不可达【推断】；若未来仅需实现选择器 `42`/`12` 验密，应改为专用管理 `IOUserClient` 将请求转发用户态守护进程实时调用 `ODRecordVerifyPassword`，彻底放弃内核态手写 PBKDF2 与 `WatchPaths` 抄写 `ShadowHashData` 的设计【推断】。同时修正草案中的 `sheng-aks-sls=3` 参数名笔误（`:58`）、选择器 `160` 未命名误述（`:89`）、`boot-arguments.md` 来源标错（`:204`）以及第 282 行与第 287 行关于回退钥匙串影响的矛盾表述【事实，DESIGN.md:58】、【事实，DESIGN.md:89】、【事实，DESIGN.md:204】、【事实，DESIGN.md:282】、【事实，DESIGN.md:287】。
