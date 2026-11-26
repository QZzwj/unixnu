# 设计：让平板能装上 Command Line Tools（以及其他苹果签名的安装包）

日期：2026-11-26。状态：**方案 A 已在平板上完成并验证，CLT 装上可用**（见问题记录"结果"）。用户选了 **A+B**。A 的工具、脚本、维护镜像已做好（计划 `docs/superpowers/plans/2026-11-26-command-line-tools-install.md` Task 1–3），**Not run on hardware**；B 在单独分支上，审查后发现两个缺口（见方案 B"审查后补的两个缺口"），暂不提 PR，也已从本地 `main` 撤回。

问题和证据见 [`docs/issues/2026-11-26-command-line-tools-install.md`](../../issues/2026-11-26-command-line-tools-install.md)。一句话：`/Library/Apple` 是指向只读系统卷的链接，PackageKit 建不出安装沙箱、也写不了收据；在 SIP 全开的正常开机里，root 也改不了这个路径（11-25 20:55 实测被 `System Policy … deny(1) file-write-unlink /Library/Apple` 拒绝）。

## 目标

1. 平板上能用 `clang`、`git`、`make`、`swift` 等命令行工具。
2. 最好经系统设置的"软件更新"正常安装和更新 CLT，有收据，以后能升级。
3. 顺带让 XProtect、MRT、Gatekeeper 这些后台配置数据也能装上（它们现在全部失败）。
4. 不丢平板上 macOS 的数据。

## 不做的

- 不长期关闭 SIP。
- 不重刷 `userdata`（会清掉平板上 macOS 的全部数据，只有用户明确要求才做）。
- 本文不处理种子里另外三个整目录链接（`Library/Application Support/Apple`、`Library/Documentation`、`Library/WebServer`）。没有证据说明它们挡了什么。

## 约束

| 约束 | 来源 |
| --- | --- |
| 正常开机里 SIP 按路径保护 `/Library/Apple`，root 不能删改 | 11-25 20:55 实测；`rootless.conf` 第 2 行 |
| SIP 的位掩码来自载荷设备树 `/chosen/asmb` 的 `lp-sip0`（现在是 `0`）；`CSR_ALLOW_UNRESTRICTED_FS`（`0x2`）放开文件系统保护 | `profile.toml`；XNU `kern_csr.c` `csr_bootstrap()` |
| 根卷只读、带封印，`/System/Library/Templates/Data/Library/Apple` 改不了 | `mount`：`sealed, read-only` |
| 签名包要保持完整：包内不能有指向包外的链接，否则 `kernelmanagerd` 校验 `/Library/Apple` 里的内核扩展失败，`launchd` panic | 上游 `eed4b37` |
| 种子打包上限 256 MiB；现在 21.5 MB；模板 `Library/Apple` 53 MB | `make-macos-data-seed.py`；实测 |
| 往平板发任何东西（包括 `fastboot boot`）先得到用户当次同意；`sudo` 由用户在自己的终端里跑 | 工作区 `CLAUDE.md` |

## 方案一览

| | 做什么 | 解决目标 | 动系统吗 | 要用户做的 | 工作量 |
| --- | --- | --- | --- | --- | --- |
| **A（推荐，根治这台）** | 用一次放开文件系统保护的维护开机，把 `/Library/Apple` 换成模板的完整副本 | 1、2、3、4 | 一次维护开机，`/Library/Apple` 变成真目录（和真 Mac 一样） | 同意两次 `fastboot boot`；维护开机里跑一条 `sudo` | 改本机变体工具（小）、改修复脚本（小）、打一个变体镜像 |
| **B（长期，提给上游）** | 种子脚本不再把 `Library/Apple` 做成链接，整份复制 | 新刷的设备上 1、2、3 | 改上游脚本 | 同意开 PR | 小；上机验证要靠 A 的结果 |
| **C（应急，今天就能用）** | 不经 PackageKit，手动解开 `~/clt` 里的 5 个包，复制到 `/Library/Developer/CommandLineTools` | 只有 1 | 不动 `/Library/Apple`、不重启 | 跑一条 `sudo` | 很小 |

建议的顺序：要马上用工具就先做 C；然后做 A 根治；A 在平板上验证过后，再用它的结果给上游提 B。C 和 A 不冲突：A 做完后从软件更新装一次 CLT，会覆盖 C 放的文件并补上收据。

---

## 方案 A：维护开机里把 `/Library/Apple` 换成真目录

### 原理

`lp-sip0 = 0x2` 的那次开机里，SIP 不再按路径挡文件写入，root 能把 `/Library/Apple` 这个链接改名，并用 `ditto` 把模板整份复制成真目录。`ditto` 保留属主、权限、扩展属性和 `restricted` 标志。复制出来的布局就是真 Mac 上的样子（真 Mac 的 `/Library/Apple` 就是安装时从同一个模板复制出来的，带 `restricted`）。之后回到 SIP 全开的正常镜像，`/Library/Apple` 照样受 SIP 保护，但它在可写的 Data 卷上，`system_installd`（带 SIP 安装权限）能在里面建沙箱、写收据、更新 `CoreServices` 里的 XProtect。

和 11-18 的脚本相比，这次不再"三层真目录 + 其余链接"，而是整份复制。原因：

- 只有 53 MB，Data 卷剩 199 GiB，不用省；
- 整份复制后签名包本来就完整，没有链接，`eed4b37` 担心的问题不存在；
- `CoreServices` 也是真目录，XProtect 这类更新才能装进去（11-18 的方案里它仍是链接，那些更新会在后面一步失败）。

### 要改的东西

1. **`UniXNU/local-tools/make-payload-variant.py`**（本机工具，上游没有）：新增 `--sip0 VALUE`，在载荷设备树 `/chosen/asmb` 里原地改写 8 字节的 `lp-sip0`。照现有 `--set`（只能改 `/chosen` 的 `darwinboot-*`）的写法：找到 `chosen` 下名为 `asmb` 的子节点，属性必须唯一、长度必须是 8，否则拒绝。`adt-chosen.py` 的 `read_node` 已经能读子节点。
   - 主机测试先写：用现有测试的设备树样本，断言改写后 `lp-sip0` 是新值、其余字节不变；属性缺失或长度不对时拒绝。
2. **`scripts/tablet-fix-library-apple.sh` 改写**（工作区仓库）：
   - 开头检查：`/Library/Apple` 是链接；`csrutil status` 不是 `enabled`（不是就提示"要在维护开机里跑"并退出，免得再像 20:55 那样中途失败）；`/Library/Apple.template-link` 不存在。
   - 删掉 20:55 留下的 `/Library/Apple.new`。
   - `ditto /System/Library/Templates/Data/Library/Apple /Library/Apple.copy`，比对条目数和 `restricted` 标志。
   - `mv /Library/Apple /Library/Apple.template-link`，`mv /Library/Apple.copy /Library/Apple`。
   - 打印 `ls -ldO` 结果。仍然不能含单引号（命令经 `sh -c '…'` 传过去）。
   - 主机演练：在这台 Mac 的假目录上跑（`FIX_LIBRARY_APPLE_ROOT`），检查重复运行时拒绝、撤销后复原。假目录上测不了 SIP，这一点只能上机看。
3. **维护镜像**：`make-payload-variant.py out/flash/boot-v4-payload.bigwin-cd35-oc.img out/flash/boot-v4-payload.bigwin-cd35-oc-sipfs.img --sip0 2`（文件名待定），用 `bootimg-contents.py --payload` 核对只改了这一处。

### 上机步骤（每一步都等用户当次同意）

1. 进 fastboot，按惯例读槽位和重试次数，`boot-sheng.py` 启动维护镜像（只从内存启动，不写闪存）。
2. SSH 只读确认：`csrutil status` 显示文件系统保护已关（`Filesystem Protections: disabled`）；其余照常。
3. 用户在自己的终端里跑（要 `sudo`）：`python3 -I local-tools/tablet-ssh.py -t "sudo sh -c '$(cat ../scripts/tablet-fix-library-apple.sh)'"`。
4. 维护开机里**不做别的事**：不登录 Apple ID，不装东西，跑完就回 fastboot。
5. 脚本打印 `flushed to disk` 之后，用户在平板终端 `sudo shutdown -r now` 重启，重启时按住音量下键进 fastboot；不要强制重启，平板接着电源时也不要关机。然后启动正常镜像（`cd35-oc`）。
6. 系统设置 → 软件更新 → `Update Now` 装 CLT。

### 验证

- 正常开机后：`ls -ldO /Library/Apple` 是带 `restricted` 的真目录；`csrutil status` 回到 `enabled`。
- `kernelmanagerd` 没有报错、`launchd` 没有 panic：开机正常，`log show --predicate 'process == "kernelmanagerd"'` 没有校验失败。这一条同时是方案 B 的上机依据。
- 装 CLT：`install.log` 里 `packages=(…)` 后面出现 `Extracting …`，最后 `Install Succeeded`；`/Library/Apple/System/Library/InstallerSandboxes` 里出现 `.PKInstallSandboxManager-SystemSoftware`；`pkgutil --pkgs | grep CLTools` 有 5 项。
- 工具：`xcode-select -p`、`clang --version`、`git --version`，编一个 hello world。
- 顺带：打开软件更新后，后台配置数据（XProtect 等）不再报错 100。

### 回退

`/Library/Apple.template-link` 保留着原来的链接。回退同样要在维护开机里做：`cd /Library && mv Apple Apple.copy && mv Apple.template-link Apple`。

### 风险和没把握的地方

- **DarwinBoot 会不会改写 `/chosen/asmb`**：`UniXNU/drivers/DarwinBoot` 里没有 `asmb`、`lp-sip` 的引用（grep 0 处）；上游设备记录 `UniXNU/docs/devices/sheng-mataht.md` 写着 Metal 插件开机会把 `lp-sip0` 设成 2，是同一个做法的先例。仍以上机第 2 步的 `csrutil status` 为准，没生效就停下，不跑脚本。
- **SIP 放开的那次开机会不会影响别的状态**：FairPlay、Apple ID 这类组件可能读 SIP 状态。所以维护开机里只做这一件事。
- **`ditto` 在平板上能不能写 `restricted` 标志**：按 XNU 的规则，放开文件系统保护时可以；脚本里要比对，写不上就报出来（没有 `restricted` 也能装，只是和真 Mac 不完全一样）。
- **PackageKit 在分盘布局上的后续步骤**（解包、移动、写收据、跑脚本）还没走过，可能有下一关。到时按日志再查。
- **`/Library/Apple/System/Library/LaunchDaemons` 等从链接变成真目录**：`launchd` 读到的内容不变，按道理没影响，要在验证时看一眼开机日志。

---

## 方案 B：种子脚本整份复制 `Library/Apple`（给上游）

### 改动

`UniXNU/scripts/make-macos-data-seed.py`：

- `READONLY` 去掉 `'Library/Apple'`；
- `KEEP` 加上 `'Library/Apple/'`，让 `link_template_files()` 不把里面的文件换成链接。

结果是种子里的 `/Library/Apple` 是模板的完整副本，和真 Mac 一样。种子变大约 53 MB（现在 21.5 MB，上限 256 MiB），以实际打包大小为准。`copy_template()` 在开着 SIP 的构建 Mac 上写不了 `restricted` 标志，会照现有逻辑报出来并继续；平板上 SIP 仍按路径保护 `/Library/Apple`。

### 验证

- 主机：`tests/macos` 加一项：种子里 `Library/Apple` 是目录、不是链接，`Extensions` 里的内核扩展包内没有链接；打包大小在上限以内。
- 上机：只能在新刷的 Data 上验，会清数据，所以不在这台上做。用方案 A 在这台上的结果作依据：A 证明了"真目录的 `/Library/Apple` 开机正常、`kernelmanagerd` 不报错、PackageKit 能装"。

### 审查后补的两个缺口（2026-11-26，B 因此暂不提 PR）

1. **A 的上机结果不能完全代替 B**：A 是在维护开机里用 `ditto` 复制，带着 `restricted` 和 `com.apple.rootless`；B 的种子在开着 SIP 的构建 Mac 上做，`copy_template()` 会去掉所有条目的这两样。`kernelmanagerd` 认不认 `/Library/Apple` 下没有这些标志的内核扩展，没测过（旧的整目录链接指向封印卷，标志都在）。要么在新刷的 Data 上验，要么在 PR 里写明没验。
2. **载荷大小**：种子是按零页打包，不压缩，所以每个 macOS 载荷大约多 50 MiB。本机 `UniXNU-sheng/board.toml` 的 macOS 载荷是 200 MiB，现在已用 176 MiB，用新种子打载荷会被 `scripts/unixnu/payload.py` 拒绝；上游是 256 MiB，余量也不多；`board.toml` 里"the Data seed (20 MiB)"的注释也会过时。要先量出实际大小，再定是放大载荷、还是只复制 `InstallerSandboxes`/`Receipts` 这类安装要写的部分。

所以 B 的提交（分支 `fix/macos-seed-library-apple` `6a35c82`）只留在分支上；本地 `main` 上 cherry-pick 的那份（`7f8cdbc`）已用 `c430ed3` 撤回。

### PR

从最新的 `upstream/main` 开 `fix/macos-seed-library-apple` 一类的分支，只带这一项，在 `UniXNU-pr-<主题>` 工作树里做。说明里写清楚 `eed4b37` 的原因仍然成立（包内不能有指向包外的链接），这次是整份复制而不是逐文件链接。**开 PR 前先问用户。**

---

## 方案 C：绕开 PackageKit，手动装 CLT（应急）

### 原理

5 个包装的东西全在 `Library/Developer/CommandLineTools/` 下（`pkgutil --payload-files` 核对过）。`/Library/Developer` 不在 SIP 保护名单上，root 能写。所以不经 PackageKit，直接把每个包的 Payload 解出来复制过去就行。只有 `CLTools_Executables.pkg` 带安装后脚本，做两件可选的事：重建 man 索引（`makewhatis`）和 `spctl developer-mode enable-terminal`。

### 命令（用户在自己的终端里、`UniXNU/` 下跑，要 `sudo`）

```sh
python3 -I local-tools/tablet-ssh.py -t 'sudo sh -c "
set -eu
work=\$(mktemp -d /private/tmp/clt.XXXXXX)
cd /Users/\$SUDO_USER/clt
for p in CLTools_Executables CLTools_macOSNMOS_SDK CLTools_macOSLMOS_SDK CLTools_macOS_SDK CLTools_SwiftBackDeploy; do
  pkgutil --expand-full \$p.pkg \$work/\$p
  ditto \$work/\$p/Payload/Library/Developer/CommandLineTools /Library/Developer/CommandLineTools
done
rm -rf \$work
/usr/libexec/makewhatis /Library/Developer/CommandLineTools/usr/share/man || true
spctl developer-mode enable-terminal || true
xcode-select -p; clang --version; git --version
"'
```

具体写法在实施时做成工作区 `scripts/` 下的一个脚本，并先在这台 Mac 上演练（用一个假的目标目录）。上面只是示意。

### 验证

`xcode-select -p` 输出 `/Library/Developer/CommandLineTools`；`clang --version`、`git --version`、`swift --version` 都能跑；编一个 C 的 hello world 并运行。

### 缺点

- 没有收据：`pkgutil --pkgs` 里没有 CLTools，软件更新会一直提示装 CLT，以后的 CLT 更新也装不上（要再手动来一遍，或做完 A 后走正常更新）。
- 不解决 XProtect 等后台更新。
- `xcode-select`/`xcrun` 的垫片程序认不认没有收据的 CLT：按经验只看目录在不在，要上机确认。

### 回退

`sudo rm -rf /Library/Developer/CommandLineTools`。

---

## 不采用的做法

- **在正常开机里用 root 改 `/Library/Apple`**（11-18 的原方案）：11-25 20:55 实测被 SIP 拒绝。
- **长期关 SIP**：安全性下降，还可能影响 FairPlay / Apple ID。方案 A 只在一次维护开机里放开文件系统保护。
- **`installer -target /System/Volumes/Data`**：沙箱也许能落到 Data 卷根目录，但苹果包的收据仍写 `/Library/Apple/System/Library/Receipts`，大概率在后面一步失败；没验证，不作为方案。
- **重刷 `userdata` 换新种子**：会清掉平板上 macOS 的全部数据。等用户以后自己决定重刷时，方案 B 自然生效。

## 要用户定的

1. 先做 C 拿到工具，还是直接做 A？
2. 同意按 A 改本机变体工具和修复脚本、打维护镜像吗？（上机还要再单独同意两次 `fastboot boot`。）
3. A 验证通过后，要不要给上游提 B 的 PR？
