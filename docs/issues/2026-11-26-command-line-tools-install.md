# 问题记录：平板上装不上 Command Line Tools（PackageKit 报"需要授权"）

更新时间：2026-11-26 13:10（本机时间；平板时钟是 PST，等于本机时间减 16 小时）

解决方案见 [`docs/superpowers/specs/2026-11-26-command-line-tools-install-design.md`](../superpowers/specs/2026-11-26-command-line-tools-install-design.md)。`HANDOFF.md` 的"待解决的新增实机问题记录"第 1 条按时间记了 11-18 的全部现场过程，本文是整理后的结论。

## 结果

**2026-11-26 上机结果（On hardware）**：维护开机 `cd35-sipfs` 里跑修复脚本，`/Library/Apple` 成为模板的完整副本（1273 项，`restricted` 保留在 1242 项上，没保留的是 30 个包内符号链接和顶层目录）；回到 `cd35-oc` 后 SIP 全开（`csr_check(2)=-1`），`kernelmanagerd`、`WindowServer` 正常。用户经 Homebrew 安装脚本触发 `softwareupdate -i`：23:34 建出 `InstallerSandboxes/.PKInstallSandboxManager-SystemSoftware`，23:46 `142-50405` 状态 `installed`；`xcode-select -p` 为 `/Library/Developer/CommandLineTools`，`pkgutil --pkgs` 有 9 个 CLTools 包，收据在 `/Library/Apple/System/Library/Receipts`，`clang` 21.0.0、`git` 2.54 可用，现场编译运行测试程序通过。安装后脚本里 `makewhatis` 写 `/usr/share/man` 报只读（真 Mac 同样只读），无影响。过程中发现两点：`csrutil status` 在这块板子上永远显示 enabled（读的是 libbootpolicy 本地策略），判断 SIP 要用 `csr_check()`，脚本已改（`80d1f7e`）；`diff -r` 遇到框架包里的循环链接会报 Directory loop，脚本只在 `ditto` 报错时才用它，这次没走到。

## 现象

| 时间（平板时钟） | 镜像 | 用户的操作 | 结果 |
| --- | --- | --- | --- |
| 11-18 上午（用户本机时间 08:2x 报告） | `cd18` | 终端里 `xcode-select --install` | 提示找不到可用软件。这是另一个问题（卷组），`cd20` 已修，见下文"已经过了的一关" |
| 11-18 00:06 | `cd20` | `xcode-select --install` 弹出的安装窗口里点安装 | 下载完，"Authorization is required to install the packages." |
| 11-18 02:03 | `cd20` | root 跑 `softwareupdate -i "Command Line Tools for Xcode 27.2-27.2"` | `Error installing updates.`，同一个错误 |
| 11-18 02:07 | `cd20` | 系统设置 → 软件更新 → `Update Now` | 同一个弹窗 |
| 11-18 02:33 | `cd20` | root 跑 `installer -pkg CLTools_Executables.pkg -target /` | 同一个错误 |
| 11-25 18:57 | `cd35-oc` | 系统设置 → 软件更新 → `Update Now`（用户 11-26 发来照片） | 同一个弹窗，没有让输密码 |
| 11-25 20:55 | `cd35-oc` | 用户以 root 跑了修复脚本 `scripts/tablet-fix-library-apple.sh`，然后再点 `Update Now` | 脚本中途被 SIP 拒绝（见下文），安装仍是同一个错误 |

`install.log` 里每次都是：

```
PackageKit: ----- Begin install -----
PackageKit: request=PKInstallRequest <N packages, destination=/>
PackageKit: packages=( … )
PackageKit: Install Failed: Error Domain=PKInstallErrorDomain Code=100 "Authorization is required to install the packages."
```

`packages=(…)` 和 `Install Failed` 之间一行都没有。正常的 Mac 在这里接着是 `Extracting …`。

## 影响范围

不只是 Command Line Tools。平板上**所有经 PackageKit 安装的苹果签名包**都失败：

- Command Line Tools（`142-50405`）；
- 打开软件更新时后台装的配置数据：XProtect、MRT、Gatekeeper 等（`012-04872`、`061-06985`、`142-45107`、`142-67625`，11-25 18:58:06 和 20:56:19 各失败一次）。

所以平板上的 XProtect 这类安全数据也一直没更新过。

## 根因

一句话：**macOS Data 种子把 `/Library/Apple` 做成了一个指向只读系统卷的链接，安装器在 `/Library/Apple/System/Library/InstallerSandboxes` 下建不出安装沙箱，PackageKit 在这条路径上不写日志，直接返回错误 100，错误文字恰好是"需要授权"。**

逐环：

1. **`/Library/Apple` 是链接**（On hardware，`ls -ldO`）：`/Library/Apple -> /System/Library/Templates/Data/Library/Apple`。目标在根卷上，`mount` 里根是 `apfs, sealed, local, read-only`。
   - 来源：`UniXNU/scripts/make-macos-data-seed.py` 的 `READONLY = ('Library/Apple', …)`，`link_template_directories()` 把这几个目录各换成一个指向模板的链接。
   - 上游这样做的原因（`eed4b37`，rponeawa，11-10）：之前种子把模板里的每个文件都换成链接，签名包内部出现指向包外的链接，`kernelmanagerd` 校验 `/Library/Apple` 里的内核扩展时拒绝，`launchd` 随之 panic。改成整目录一个链接，包保持完整。种子打包上限是 256 MiB，模板约 0.8 GiB，所以种子里的文件大多是链接。
   - 上游 `main`（2026-11-26 拉取）里这段没变。用这个种子的 macOS 设备按代码看都是这样，别的设备没验过。
2. **PackageKit 为苹果签名的包选的沙箱目录就在这下面**（这台 Mac 27.2 的 PackageKit 反汇编，`scripts/pk-disasm.sh`；平板是 27.3，没在平板的二进制上核对）：
   - `-[PKInstallSandboxManager _sandboxRepositoryForDestination:forSystemSoftware:create:error:]`：请求只含苹果签名的包，且进程是带安装器标志的 root（`system_installd`）时，沙箱仓库放在 `/Library/Apple/System/Library/InstallerSandboxes`，否则放在 `/Library/InstallerSandboxes`。
   - 先检查上一级目录可写；不可写就退到目标卷的根目录建 `/.PKInstallSandboxManager-SystemSoftware`。根卷是只读的，这一步也失败，于是返回空。
   - `-[PKInstallSandboxManager sandboxForRequest:created:error:]` 拿到空就返回 `errorWithCode:100`，**不写任何日志**。错误 100 的文字就是 "Authorization is required to install the packages."，整个框架里十来处共用这一句。
3. **平板上对得上**（On hardware）：`/Library/Apple/System/Library/InstallerSandboxes` 是空的（这台 Mac 上同一目录里有 `.PKInstallSandboxManager-SystemSoftware`）；根目录下也没有退路目录；`/Library/InstallerSandboxes` 里没有 `.PKInstallSandboxManager`（走另一条分支的话它会被建出来）。
4. **授权是给了的，所以不弹密码框是正常的**（On hardware，`authd` 日志）：11-25 18:56–18:58、20:55–20:56，`authd` 对 `softwareupdated`、`system_installd`、`installd` 的 `system.install.apple-software` / `system.install.apple-config-data` 全部 `Succeeded`。11-18 root 跑 `installer` 那一次连 `system.install.software` 都批了，照样失败。

## 已排除的解释

- **密码或授权没给**：见上面第 4 点。root 直接跑 `installer` 也失败。
- **授权在 `softwareupdated` → `system_installd` 之间没传过去**：11-18 18:20 前后的推论，被同日 18:34 root `installer` 的结果推翻（不经 `softwareupdated`，同样失败）。
- **签名或 Gatekeeper**：`syspolicyd` 对每个包都是 `Allowing package`。

## 已经过了的一关

11-18 第一次失败（"找不到可用软件"）是另一个原因：`DistributionKit` 校验 `/tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress` 时，要求路径落在根卷或同一卷组的 Data 卷上，UniXNU 的分盘挂载不在同一个 APFS 卷组。`UniXNU` `e77c6b9`、`bea0f51`（`macos-owner-volume-group.patch`）修了，`cd20` 上 `1 recommended products match: 142-50405`，候选能找到、能下载。

## 11-26 的新发现：修复脚本在平板上被 SIP 拒绝

11-18 写的修复脚本 `scripts/tablet-fix-library-apple.sh` 要把 `/Library/Apple` 从链接换成 Data 卷上的真目录。它只在这台 Mac 的假目录上演练过。用户 11-25 20:55（平板时钟）以 root 在平板上跑了它（On hardware）：

- 脚本完整建好了 `/Library/Apple.new`（三层真目录，`InstallerSandboxes`、`Receipts` 是真目录，其余是指向模板的链接）。
- 下一步 `mv /Library/Apple /Library/Apple.template-link` 被拒，内核日志：`20:55:27.849 System Policy: mv(3741) deny(1) file-write-unlink /Library/Apple`。`set -e` 让脚本就此退出。
- 原因：SIP 按路径保护 `/Library/Apple`（`/System/Library/Sandbox/rootless.conf` 第 2 行就是它），root 也不能删改，和这个链接本身有没有 `restricted` 标志无关（它没有）。11-26 上午我按"链接没有 `restricted` 标志"推断 root 能改名，这个推断是错的。
- 现状：`/Library/Apple` 还是原来的链接，没有被破坏；多出一个没用上的 `/Library/Apple.new`（root 建的，不在 SIP 保护路径上，可以删）。20:55:55 用户再点 `Update Now`，20:56:19 同样失败。
- SIP 的状态来自载荷设备树 `/chosen/asmb` 的 `lp-sip0`（`UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml`，现在是 `0`，全部保护打开），XNU `csr_bootstrap()`（`bsd/kern/kern_csr.c`）把它直接当作 SIP 的位掩码。`csrutil status`：`enabled`。

结论：**在 SIP 全开的正常开机里，任何 root 操作都改不了 `/Library/Apple`**。要改它，只能在 SIP 放开文件系统保护的那次开机里改，或者在种子里改（只对新刷的 Data 生效）。

## 相关事实（给解决方案用）

- 模板 `Library/Apple` 一共 53 MB：`CoreServices` 27M、`PrivateFrameworks` 21M、`Extensions` 1.4M、`Receipts` 800K，其余很小。前三层没有以点开头的条目。
- 现在的种子 `data.dbr` 打包后 21.5 MB（上限 256 MiB）。
- 苹果签名包的安装收据写在 `/Library/Apple/System/Library/Receipts`（这台 Mac 上就是这样），所以即使沙箱那一关过了，只要这个目录还是只读的，写收据也会失败。
- `/Library/Developer` 不在 SIP 保护名单上，没有 `restricted` 标志，root 能写。
- 平板 `~/clt` 里还有 11-18 下好的 5 个包（`CLTools_Executables`、`CLTools_macOS_SDK`、`CLTools_macOSLMOS_SDK`、`CLTools_macOSNMOS_SDK`、`CLTools_SwiftBackDeploy`）。只有 `CLTools_Executables.pkg` 带脚本：`postinstall` 依次跑 `domakewhatis`（重建 man 索引）和 `developer_mode_enable_terminal`（`spctl developer-mode enable-terminal`）。
- Data 卷剩 199 GiB。

## 查重

- 2026-11-18：`git log --all -S'InstallerSandboxes'` 四个检出都没有；`gh search issues`（含 PR）在 `UniXNU`、`CrossDarwin`、`rponeawa` 下查 `InstallerSandboxes`、`Authorization is required to install`、`system_installd` 都是 0 条。
- 2026-11-26 补：上游设备记录 `UniXNU/docs/devices/sheng-mataht.md` 写着 Metal 插件开机会把 `lp-sip0` 设成 2，和方案 A 的维护开机是同一个做法；`UniXNU/drivers/DarwinBoot` 里没有 `asmb`、`lp-sip` 的引用。
- 2026-11-26 复查：同样三个组织查 `InstallerSandboxes`、`Authorization is required to install`、`Command Line Tools`、`PKInstallErrorDomain` 都是 0 条；`Library/Apple` 命中 5 条，标题都无关（#317 是代码签名选项，正文不含这个路径）。上游 `make-macos-data-seed.py` 截至 `upstream/main`（11-26 拉取）仍是整目录链接。查过，没有。

## 证据（都在 `UniXNU/out/boot-logs/` 下，git 忽略，不进仓库）

- `cd20-20261118-1550/`：`clt-install-log-3.txt`、`clt-auth-log-6.txt`（root `installer` 那一次）、`clt-sandbox-dirs.txt`、`clt-library-apple.txt`、`clt-sip-state.txt`。
- `cd35-oc-20261126-0954/clt-20261126.txt`：18:57–18:58 的 `install.log`、开机以来 `authd` 的安装权限记录、目录布局、模板清单、挂载和 SIP 状态。
- `cd35-oc-20261126-0954/clt-20261126-2055.txt`：20:55 修复脚本那一次：`/Library/Apple.new` 的内容、`System Policy … deny(1) file-write-unlink /Library/Apple`、之后再装的 `install.log`。

## 还没把握的

- 沙箱建出来之后的步骤（解包、挪到目标位置、写收据、跑脚本）在这种分盘布局上都没走过。
- `system_installd` 在 Data 卷上调用 `rootless_mkdir_restricted` 能否成功没直接验证。旁证：Data 卷上有运行时建的带 `restricted` 标志的目录（`/Library/Updates`，11-25 20:56 还在被写）。
