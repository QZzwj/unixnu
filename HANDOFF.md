# Handoff：小米平板 6S Pro（sheng）上的 macOS 27.3

更新时间：2026-11-17 22:53

目标：用 UniXNU 给小米平板 6S Pro（代号 sheng，SM8550，**本机 12 GiB 内存**）构建 macOS 27.3（profile `macos-27.3-26C5035r`），用 `fastboot boot` 启动，逐项修到能日常用。

这是 2026-11-17 晚新开的工作区。之前（11-13 到 11-17）的全部现场记录在归档里，见"历史在哪"。

## 现在的状态

- 工作区已建好：四个仓库都在上游最新的默认分支上，子模块、主机工具、本机输入、构建源码都就位，`./unixnu status --os macos-27` 能解析出配置。细节见"环境"。
- **还没有在新的 `main` 上构建过，也没有上过机。** 平板上跑的还是归档时的镜像。
- 上游在归档的同一刻（21:12）把我们的睡眠和 Wi-Fi 修复收进了 `main`（sheng #134）。本机这一层里还没进上游的内容列在"本机这一层还剩什么"，**还没有重放到新的 `main` 上**，这是下一步。
- 重放的计划已写好并提交（`604e65d`），**一步都没执行**：四个检出都还和上游一模一样（设备仓库工作区里只多了 9 个本机的根卷策略文件）。22:00 前后把计划交给用户看，用户还没回复计划对不对、用哪种方式执行，见"等用户定的"。

## 接手时先做

1. 读本文件和 `CLAUDE.md`。
2. 构建盘没挂就挂上：`hdiutil attach /Volumes/12873/UniXNU-build.sparsebundle`（要关沙箱）。
3. `scripts/check-env.sh`，应当全部是 `ok`，末行 `Environment is complete.`
4. 固件的子模块：`git -C uefi-sheng submodule status --recursive | grep -c '^[-+]'` 应当是 0（22:53 下完后核对过是 0）。不是 0 就重跑 `git -C uefi-sheng submodule update --init --recursive`（要关沙箱）。
5. 问用户"等用户定的"里的第 1 项。得到答复之前不要动四个检出里的提交。

## 等用户定的

1. **重放的计划**（`docs/superpowers/plans/2026-11-17-replay-local-layer.md`）对不对；执行方式选哪种：在一个会话里逐个任务做（当时推荐的），还是每个任务派子代理再派审查。
2. **本机提交放在各检出的本地 `main` 上**（`CLAUDE.md` "分支"一节现在是这么写的）。这是照"在 main 分支上推进"理解的，和 11-17 的旧规则"本地 `main` 只跟随上游、不在上面提交"不一样。用户没说对，也没说不对。
3. **推送和开 PR 先问**（`CLAUDE.md` "提交"一节现在是这么写的）。旧规则里"验证过的主题分支直接推到 fork"的许可没有沿用，要不要恢复由用户说。
4. 要不要恢复 Claude 的项目本地权限设置（归档的 `local-settings/claude-settings.local.json`：放行 `./unixnu *`、`../UniXNU-sheng/scripts/package.sh *` 并让它们在沙箱外运行）。没恢复的话，这些命令每次都要过一遍权限确认。
5. 要不要装 `llvm@22` / `lld@22`（上游文档里编固件用的版本）。现在的打算是固件构建出问题再装。

## 历史在哪

| 内容 | 位置 |
| --- | --- |
| 现场记录（3140 行）、计划、设计、规则、本机工具 | `zus12873/UniXNU` 分支 `local/on-main-20261117`（`2130c59`）。本地已拉取：`git -C UniXNU show origin/local/on-main-20261117:HANDOFF.md` |
| 设备仓库的工作分支 | `zus12873/UniXNU-sheng` 分支 `local/on-main-20261117`（`783cc8f`） |
| 固件的 12 GiB 内存表 | `zus12873/uefi-sheng` 分支 `local/sheng-12g-memory-map`（`20331338`） |
| 组件里只在 fork 上的提交 | `zus12873/Adreno740` `fd7a0ca`、`zus12873/AdrenoMetal` `685f37c`、`zus12873/DarwinBoot` `bdb6ff7`、`zus12873/Ath12kWifi` `f677aa4`。前三个已取进 `UniXNU/drivers/<名字>` 的对象库（没有检出） |
| 进不了公开仓库的东西：镜像、Data 种子、根卷策略、日志、录屏、平板 SSH 密钥 | 外置盘 `/Volumes/12873/UniXNU-archive-20261117/`，里面的 `README.md` 有清单 |
| 下载的系统镜像（29 GB）、小米线刷包 | 外置盘上的 `UniXNU-build.sparsebundle`，挂载在 `/Volumes/UniXNUBuild` |

## 环境（2026-11-17 21:2x 到 21:4x 搭建，逐项核对过）

**检出**

| 目录 | 分支 | 提交 | 相对上游 |
| --- | --- | --- | --- |
| `UniXNU/` | `main` | `429d337` | 一致，20 个子模块已初始化 |
| `UniXNU-sheng/` | `main` | `6c42e10` | 一致，7 个子模块已初始化；工作区里有 9 个根卷策略文件是本机的（见下） |
| `UniXNU-sm8550-common/` | `main` | `2dc650c` | 一致，和设备仓库 `feeds.toml` 钉的是同一个提交 |
| `uefi-sheng/` | `sheng` | `b303410c` | 一致；53 个子模块（含嵌套的，5.7 GB）都已初始化并停在记录的提交上，工作区干净 |

**主机工具**：`scripts/check-env.sh` 全部通过。Xcode 27.2（iPhoneOS SDK 27.2）、Homebrew 的 llvm / lld 23.1.5、cmake、ninja、unifdef、dtc、mtools、glslang、shaderc、spirv-tools、bison 3.8.2、pkgconf、openssl@3、zstd、ipsw 3.1.745、fastboot，Rust 1.98.0 带 rust-src，Python 3.13。

- 没装 `llvm@22` / `lld@22`。上游文档（`UniXNU/docs/porting/uefi-firmware.md`，11-16 加的）说 sheng 的 CI 用 LLVM 22.1.8 编固件，本机之前用默认的 LLVM 23 编过。等固件构建出问题再装，装法在那篇文档里（`clang_bin`）。

**从归档拷回的本机输入（都不进 git）**

| 拷到哪 | 来自归档的 | 核对 |
| --- | --- | --- |
| `UniXNU/unixnu.local.toml` | `local-settings/unixnu.local.toml` | 被 `.gitignore` 忽略；`out` 指向 `/Volumes/UniXNUBuild/unixnu-out`，带芯片号 |
| `UniXNU-sheng/firmware/wcn7850/` 三个 `.bin` | `tablet-restore/build-inputs/firmware-wcn7850/` | 大小和 sha256 都与同目录 `manifest.json` 一致 |
| `UniXNU-sheng/.cache/firmware/` | `tablet-restore/build-inputs/sheng-cache-firmware/` | 2005 个文件，没逐个比 |
| `UniXNU-sheng/scripts/policies/macos-27.3-26C5035r/` 9 个文件 | `root-policies/working-tree-macos-27.3-26C5035r/` | 见下一条 |
| `uefi-sheng/Binaries/sheng/` | `tablet-restore/build-inputs/uefi-sheng-Binaries-sheng/` | 319 个文件，数目一致。`Binaries` 是子模块，这个目录在它里面是没跟踪的 |

- **根卷策略**：上游现在把 macOS 27.3 的策略文件（上游自己的所有者密钥）提交进了设备仓库。平板上的系统盘是按本机生成的策略做的，所以把本机那 9 个文件盖回了工作区，`git status` 会一直显示它们被改过，**不要提交**。这样新内核才和平板上现有的系统盘对得上，不用重刷 `userdata`。上游新加的预检（`scripts/unixnu/root_policies.py`）会核对策略、镜像哈希、卷 UUID 和密钥是否一致。21:5x 用它的 `validate()` 在主机上验过本机这份：OS、SystemOS、App 三个窗口都通过，是同一把密钥。构建时的完整预检要到第一次构建内核才跑。
- 还没拷回：
  - Data 种子 `build-inputs/data.dbr`：构建时用 `--data-ramdisk` 直接指向归档里的文件，或拷到 `<output>/runtime/data.dbr`。
  - 平板的 SSH 密钥（归档的 `ssh/`）：要连平板时再拷回 `<out>/ssh/`，拷完 `chmod 600`。
  - Claude 的项目本地设置（归档的 `local-settings/claude-settings.local.json`：放行 `./unixnu *` 并让它在沙箱外运行）。这是权限设置，由用户决定要不要恢复。

**构建盘**：`/Volumes/12873/UniXNU-build.sparsebundle` 已挂载在 `/Volumes/UniXNUBuild`（已用 36 GB，可用 163 GB）。重启或拔盘后要重新 `hdiutil attach`。

**构建驱动**（都在 `UniXNU/` 下，带 `--os macos-27`）

- `./unixnu defconfig sheng_macos_defconfig -D ../UniXNU-sheng`：写出 `.config`。
- `./unixnu fetch`：退出码 0，`out/feeds/` 里 10 个源码（xnu、libplatform、libdispatch、libpthread、AvailabilityVersions、corecrypto-2023、IOStorageFamily、IOHIDFamily、mu_basecore、UniXNU-sm8550-common），`unixnu.lock` 没有变化。
- `./unixnu status --json`：设备 sheng，profile `macos-27.3-26C5035r`，配置 `sheng_macos_defconfig`，155 个补丁，20 个组件，输出目录 `/Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos`。
- 输出放在仓库外时原来要补的符号链接 `/Volumes/UniXNUBuild/scripts` 不用再建：设备仓库脚本里写死的 `parents[4]` 路径上游已经去掉了。

**文档站**：`UniXNU/docs` 下 `npm install`、`npm run build` 通过（41 秒，没有断链）。沙箱里 npm 写不了 `~/.npm`，装的时候加 `--cache "$TMPDIR/npm-cache"`。

**主机测试（核心仓库 `main`，沙箱外）**：`tests/build` 43 个、`tests/macos` 41 个、`tests/terminal` 45 个（跳过 1 个）、`scripts/unixnu/test_boot_template.py`、`scripts/check-unixnu.py` 都通过。`tests/codesign` 9 个报错，是因为它要读构建过一次的内核源码树（`--source TREE/.cache/xnu-work/…`），现在还没有。沙箱里跑会多出几个失败（开不了伪终端、绑不了本地端口），不是代码的问题。

## 上游已经收了什么

- **睡眠和 Wi-Fi**：sheng #134（rponeawa，11-17 21:12 合并）收了 #128、#129、#131、#132、#133 的功能改动，并把这五个 PR 关掉，署了共同作者。Ath12kWifi #7、#8 同时关闭，设备仓库的 Wi-Fi 模块指针换成了上游的 `f087c7d`。
  - #134 明确没收：Wi-Fi 日志导出（#130）和新加的扫描诊断。
  - #134 的说明写着：8 GiB 机器上"唤醒后自动连上"的完整验证还没做。我们 cd17 的上机结果（开机自己连上、时间戳正确、连着时扫描不断链）没有交给上游。
  - 按内容比，上游收进去的版本和我们的还有几处小差别（`ShengSleep.h`、`WifiNet.cpp`、`WifiScanResult.h`、`sheng-platform-sleep.patch`、`check-wifi-association.py`）。用上游的。
- **核心的睡眠支持**：UniXNU #299（`9087339`）。
- 上游另外新加的、构建时会碰到的：固件工具链预检（#300）、归档提供者和根卷策略预检（#303）、未完成的重建不许打包（#302）、Shader Cache 应用（#304）。

## 本机这一层还剩什么（没进上游，也还没重放到新的 `main`）

**核心 `UniXNU`**（对照 `origin/local/on-main-20261117`）

| 内容 | 归档里的提交 | 去向 | 重放的难度 |
| --- | --- | --- | --- |
| 12 GiB：内核窗口最大 9 GiB 和下限、GPU 页表位图、`memory-outside-report` | `29e63b4`，子模块 `drivers/Adreno740` 指到 fork 的 `fd7a0ca`（上游钉的 `1c9029b` ＋ 1 个提交） | 本机，不提 PR | 文件改动在 `upstream/main` 上能干净打上（试过，没提交） |
| DarwinBoot：窗口下限、9 GiB 窗口 | 子模块 `drivers/DarwinBoot` 指到 fork 的 `bdb6ff7`（上游钉的 `5243c68` ＋ 4 个提交） | 本机，不提 PR | 上游的钉没变，指针直接可用 |
| Metal 修复 0064（拷贝时不碰没映射的页） | `471172b`，子模块 `drivers/AdrenoMetal` 指到 fork 的 `685f37c` | 要提 PR（给上游的版本是 fork 分支 `fix/copied-buffers-freed-pages`，`aecda9c`），PR 没开 | 文件改动能干净打上；**但上游把 Metal 组件的钉换成了 `8c7f950`，它不是 `685f37c` 的祖先**，子模块里的修复要在新的钉上重做。上游的新版本里有没有等价的修复，没按内容核对 |
| `--auto-login` 的文档行 | `c0f8627`，fork 分支 `docs/macos-auto-login-user` | 可提 PR | 能干净打上 |
| 本机工具 `local-tools/`（测试镜像、刷机、检查，带测试） | `f09e70f`、`c3e45d7`、`54fb0d7` | 本机 | 上游现在也有 `local-tools/`（10 个文件）。我们新增的文件和它没有重名，只有 `record-build-provenance.py` 是在上游的文件上改的（3 行） |
| 现场记录、计划、设计、规则 | 多个 | 留在归档分支里读；新的写在本仓库 | 不用重放 |

**设备 `UniXNU-sheng`**

| 内容 | 归档里的提交 | 去向 |
| --- | --- | --- |
| 12 GiB 的 `board.toml`：9 GiB 窗口和下限、只收低端内存、压缩池固定 6 GiB、`ci-mps=0`、去掉 `autoreset`、载荷 200 MiB、不带初始化 Data 的启动项 | `8ca560d` | 本机，不提 PR。上游的 `board.toml` 现在是 8 GiB 的配置（6 GiB 窗口），和这一份改的是同几行，要逐项重新对 |
| Wi-Fi 日志导出 `kern.unixnu_wifi_log` | `a28b056`，PR #130 开着 | 等上游；本机联调要用，先带着 |
| Wi-Fi 模块指针 | fork 的 `f677aa4`，上游现在是 `f087c7d` | 按内容比两边差什么（"新的扫描诊断"在不在），再定用哪个 |

**固件 `uefi-sheng`**

- 12 GiB 的内存表：`5dfcc572`、`20331338` 两个提交（bank 1 到 `0xB00000000`）。
- 上游在这之后改了同一处：按 ABL 的保留区推导 8 GiB 的内存表（`ac0466db`），加了 SEC 的启动保护和看门狗交接（`511add6c`、`fb2b2ae1`、`e483bbea`）。12 GiB 的表要在这上面重做，不能直接搬。

**还开着的旧 PR**：sheng #109、#110、#111（draft）、#112（draft）。它们开在上游改写历史之前，差异里带着几百个提交，按归档的规则不再更新：内容已在上游的关掉，不在的重开。逐个还没核对。

## 接下来

1. **把本机这一层重放到新的 `main` 上**（核心、设备、固件）。计划已写好，等用户看过再执行：[`docs/superpowers/plans/2026-11-17-replay-local-layer.md`](docs/superpowers/plans/2026-11-17-replay-local-layer.md)。写计划时查清的：
   - 要搬的提交在各自上游的最新分支上都能干净打上（核心 `29e63b4`、`c0f8627`、`471172b` 的文件部分；设备 `8ca560d`、`a28b056`；固件 `5dfcc572` 再 `20331338`）。只有 Metal 的子模块指针要重做。
   - Wi-Fi 模块用上游钉的 `f087c7d`。fork 的 `f677aa4` 比它只多几条扫描日志（30 行），功能相同；查 5 GHz 扫描被拒时要这些日志再加回来（fork 的 `0d8758a`）。
   - 固件：上游按 ABL 修正内存表的那段只在 `ddr_size` 是 8 时起作用，12 GiB 机器走静态表，我们的两个提交改的就是静态表，可以直接搬。
   - `local-tools/` 照旧放在核心仓库里（上游自己也有这个目录，文件不重名）；计划和设计文档放本仓库。
2. 重放后跑主机检查：核心的测试、设备仓库的 `porting-record.py check --base upstream/main` 和主机检查、改过的内核侧源文件单独编译。
3. 构建第一份新镜像（内核和载荷约 15 分钟，`sudo` 的部分由用户在自己的终端里跑），和 cd17 的构建记录对照。
4. 用户同意后只从内存启动，和 cd17 的上机结果对照：开机自己连 Wi-Fi、时间戳、连着时扫描、睡眠第 1 级、WindowServer 稳不稳。
5. 归档时没做完的事（细节在归档的 `HANDOFF.md` "cd17 构建成功"一条）：
   - 连着网时 5 GHz 那一批 9 个信道的扫描每次都被固件拒绝（`received scan start failure event`，`status 9`），连在 2.4 GHz 上时列表里的 5 GHz 网络一分钟后消失。原因没分清：是紧跟上一批的时序，还是这 9 个信道的组合。
   - 信道在扫描请求发出时就记成"扫过"，失败也照记，20 秒内不重试。先看上游收进去的版本里还有没有这个毛病。
   - Metal 0064 只观察了 14 分钟没崩（cd16 上第一次崩在 12 分钟），还不能下结论；PR 没开。
   - 睡眠第 3 级（合盖 15 分钟以上）和第 5 级（拔电 1 小时）没做。
   - `iconservicesagent` 的 Core Image / MPS 崩溃：cd17 的参数行里没有 `exec-env=iconservicesagent:CI_ENABLE_MPS=0`。
6. 给上游的：#130 跟进；Metal 0064 的 PR；把 cd17 的上机结果补给 #134 之后的验证记录；处理四个旧 PR。每一项开 PR 或留言前先问用户。

## 平板

归档时的状态（11-17 20:17 最后一次读，之后没有连过平板）：

- cd17 测试镜像在内存里跑（20:03 启动）。重启后回到 `boot_a` 上的日常镜像（11-14 的，内核 `33d294c8`）。
- 20:00 在 fastboot 里读到：当前槽位 a，重试次数 a 6、b 7。
- 规矩见 `CLAUDE.md` 的"平板"一节。
- 恢复用的镜像在归档的 `tablet-restore/`：日常镜像 `boot-v4-flash.prev.img`（`40234c20`）、cd17 测试镜像 `boot-v4-payload.bigwin-cd17-sleep.img`（`6aa21a9a`）、系统盘 `userdata-root.sparse.img`（`01e4bebb`）。

## 记录

### 2026-11-17 21:2x–21:45 新工作区

- 用户要求：照 UniXNU 的要求在当前目录新开 git 仓库、搭开发环境、在 `main` 上推进；历史从在线仓库取；提交用用户自己的身份，不署 AI 的名。
- 本仓库 `git init`，分支 `main`。四个仓库从上游克隆到本目录下，`upstream` 是上游、`origin` 是 fork，都拉取过。
- 查了上游相对归档的变化：核心 `main` 比归档工作分支的基点多 17 个提交，设备多 8 个，固件多 7 个。`gh` 查到 #128、#129、#131、#132、#133 和 Ath12kWifi #7、#8 在 21:16 被 #134 关闭，#130 和 #109 到 #112 还开着。
- 环境按上面"环境"一节搭好并核对。
- 试过（没提交）：`29e63b4`、`c0f8627`、`471172b` 三个核心提交的文件改动在 `upstream/main` 上都能干净打上。三个只在 fork 上的子模块提交都能取到。
- 没做：重放本机这一层、构建、上机。

### 2026-11-17 21:45–21:55 重放的计划

- 写了 `docs/superpowers/plans/2026-11-17-replay-local-layer.md`，6 个任务：核心的 12 GiB 窗口和本机工具、核心回归、Metal 0064 接到新的钉、设备的 `board.toml` 和 Wi-Fi 日志导出、固件的内存表、收尾检查。**还没执行**，等用户看过。
- 为计划查的（都是只读，或在临时索引里试）：设备的 `8ca560d`、`a28b056` 和固件的两个提交在上游最新分支上能干净打上；Wi-Fi 模块两边只差扫描日志；固件按 ABL 的修正只对 `ddr_size` 为 8 的机器起作用；本机的根卷策略通过上游的 `validate()`；Metal 组件新的钉上补丁序列仍到 0063。
- 没查：上游 Metal 组件的新版本里有没有等价于 0064 的修复（计划任务 3 第 1 步）；平板的 ABL 给的 `ddr_size` 实际是多少。

### 2026-11-17 21:55–22:25 交接

- 22:00 前后向用户汇报了工作区、核对结果、上游的变化和计划，问计划对不对、用哪种方式执行。用户没有回答这两个问题，22:2x 要求把交接落到文档里，就是这一条和上面"接手时先做"、"等用户定的"两节。
- 这段时间没有改任何检出，没有构建，没有连平板。22:25 核对：四个检出相对上游都是 0/0，核心、SoC、固件工作区干净，设备仓库只有那 9 个策略文件；构建盘挂着。
- 这个会话里做过、换个会话要知道的：
  - 没有 `commit` skill 和 `TaskCreate` 可用，提交是照全局规范的规则手工做的（先看 `git status` 和差异，逐个列文件）。
  - `gh` 在沙箱里连不上（证书校验失败，还会报钥匙串里的令牌无效），关沙箱就正常，登录的是 `zus12873`。
  - 沙箱里 `git clone` / `init` / `commit` 都写不了 `.git/config`；核心的主机测试在沙箱里会多几个失败（伪终端、本地端口）。
  - 固件的子模块 22:5x 下完（退出码 0）。22:53 核对：53 个都停在记录的提交上，`uefi-sheng` 工作区干净，5.7 GB；`scripts/check-env.sh` 全部 `ok`，末行 `Environment is complete.`。环境这一项到此没有欠的。
  - 读 `unixnu.local.toml` 时一条打码命令写错了，芯片号在那个会话的工具输出里出现过一次。22:2x 按这个值扫过本仓库跟踪的全部 7 个文件和所有提交（说明和差异），都没有。以后读这个文件用 `scripts/check-env.sh` 的办法（只报有没有设，不打印值）。
