# Handoff：小米平板 6S Pro（sheng）上的 macOS 27.3

更新时间：2026-11-18 01:46

目标：用 UniXNU 给小米平板 6S Pro（代号 sheng，SM8550，**本机 12 GiB 内存**）构建 macOS 27.3（profile `macos-27.3-26C5035r`），用 `fastboot boot` 启动，逐项修到能日常用。

这是 2026-11-17 晚新开的工作区。之前（11-13 到 11-17）的全部现场记录在归档里，见"历史在哪"。

## 现在的状态

- **本机 12 GiB 层与未进上游的修复已全部重放到新的 `main` / `sheng` 上**（核心 `UniXNU` `6c5e1d8` +4、设备 `UniXNU-sheng` `214ab94` +4、固件 `uefi-sheng` `e8a70f33` +2，子模块 `AdrenoMetal` `0c9cc79` 带 `0064`），所有提交均无 AI 署名。
- **新增了 `iconservicesagent` 的 CoreImage / MPS 崩溃确定性修复**（`UniXNU-sheng` `203deb2`）：在 `package/BootWatchdogPolicy.c` 的 `PE_builtin_boot_args[]`（`#if XNU_TARGET_OS_OSX`）加入 `exec-env=iconservicesagent:CI_ENABLE_MPS=0`，0 字节引导命令行开销。同时查清了系统图标"部分正常、部分为 `null`/空白"的三层根因，见下节。
- **第一轮完整新构建（`cd18`：内核、GPU 运行时、载荷、固件模板与 3 份 v4 测试镜像）已全部构建并通过校验，全程无需 `sudo`**：
  - 上游 `#304` 更新后的 `list-metal-libraries.py` 已跳过受保护目录，配合将 `141-22233-021.dmg` 只读预挂到系统盘临时目录（构建完已卸载），`build kernel` 与 `build payload` 均以普通用户退出码 `0` 完成。
  - 产物已按规范只读归档并记录溯源（`cd18-build.json`、`cd18-images.json`）：内核 `kernel.macho`（`49dbf5ba`）、基础载荷 `payload.cd18-base.img`（`4a9905e2`）、12 GiB 固件模板 `boot-bigwin.img`（`a0a9f8aa`），以及 `UniXNU/out/flash/` 下三份就绪的 v4 内存启动镜像：`boot-v4-payload.bigwin-cd18-s2.img`（`681eaca8`）、`boot-v4-payload.bigwin-cd18-sleep.img`（`8ad5e9fc`）、`boot-v4-payload.bigwin-cd18-rbcpu.img`（`03faead8`）。
- **还没有上过机（`Not run on hardware`）。** 平板上跑的还是归档时的镜像。下一步等用户当次同意后 `fastboot boot` 从内存启动验证。

## 接手时先做

1. 读本文件和 `CLAUDE.md`。
2. 构建盘没挂就挂上：`hdiutil attach /Volumes/12873/UniXNU-build.sparsebundle`（要关沙箱）。
3. `scripts/check-env.sh`，应当全部是 `ok`，末行 `Environment is complete.`
4. 固件的子模块：`git -C uefi-sheng submodule status --recursive | grep -c '^[-+]'` 应当是 0。不是 0 就重跑 `git -C uefi-sheng submodule update --init --recursive`（要关沙箱）。
5. 往平板发任何东西（含 `fastboot boot`）前先得到用户当次明确同意；上机连 SSH 前将归档的 `ssh/` 拷回 `UniXNU/out/ssh/` 并 `chmod 600`。

## 等用户定的

1. **上机测试许可（`fastboot boot`）**：三份 `cd18` v4 内存启动镜像已在 `UniXNU/out/flash/` 就绪，等用户将平板切到 fastboot 并给当次许可后启动验证（先核对 `slot-retry-count:a`，`<= 4` 时补 `fastboot set_active a`）。
2. **推送和开 PR 先问**（`CLAUDE.md` "提交"一节现在是这么写的）。旧规则里"验证过的主题分支直接推到 fork"的许可没有沿用，要不要恢复由用户说。
3. *(已解决)* 重放计划、本地 `main` 推进、LLVM 23.1.5 固件构建与无 `sudo` 完整构建 `cd18` 均已完成。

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

**检出（2026-11-18 01:05 重放后核对）**

| 目录 | 分支 | 提交 | 相对上游 |
| --- | --- | --- | --- |
| `UniXNU/` | `main` | `6c5e1d8` | 比 `upstream/main`（`429d337`）超前 4 个提交；子模块 `Adreno740` 在 `fd7a0ca4`、`DarwinBoot` 在 `bdb6ff71`、`AdrenoMetal` 在 `local/copy-in-fix`（`0c9cc79`，基于 `8c7f9502`） |
| `UniXNU-sheng/` | `main` | `214ab94` | 比 `upstream/main`（`6c42e10`）超前 4 个提交；工作区里保留 9 个未暂存的本机根卷策略文件（不提交） |
| `UniXNU-sm8550-common/` | `main` | `2dc650c` | 一致（0/0），和设备仓库 `feeds.toml` 钉的是同一个提交 |
| `uefi-sheng/` | `sheng` | `e8a70f33` | 比 `upstream/sheng`（`b303410c`）超前 2 个提交；53 个子模块对齐（0 个 `+/-`），工作区干净，`SILICIUM_UEFI.fd` 已编出（3,145,728 字节） |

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
- 已拷回 `<output>/runtime/data.dbr`（`39f9ad3f`，同时另存只读备份 `data.daily-39f9ad3f.dbr`）。
- 还没拷回：
  - 平板的 SSH 密钥（归档的 `ssh/`）：要连平板时再拷回 `UniXNU/out/ssh/`，拷完 `chmod 600`。
  - Claude 的项目本地设置（归档的 `local-settings/claude-settings.local.json`）。这是权限设置，由用户决定要不要恢复。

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

## 本机这一层（已重放到本地 `main` / `sheng`，未进上游）

**核心 `UniXNU`**（基点 `upstream/main` `429d337`）

| 内容 | 当前提交 | 来源 | 去向 |
| --- | --- | --- | --- |
| 12 GiB：内核窗口最大 9 GiB 和下限、GPU 页表位图、`memory-outside-report`，子模块 `Adreno740` `fd7a0ca4`、`DarwinBoot` `bdb6ff71` | `9d461f6` | 归档 `29e63b4` | 本机，不提 PR |
| `--auto-login` 的文档行 | `baccf3c` | 归档 `c0f8627` | 可提 PR |
| 本机工具 `local-tools/`（测试镜像、刷机、检查，带单测） | `84b25de` | 归档 `29e63b4..2130c59` 中 `local-tools/` 变更合并 | 本机，不提 PR |
| Metal 修复 0064（拷贝时不碰没映射的页） | `6c5e1d8`（子模块 `AdrenoMetal` `local/copy-in-fix` `0c9cc79`，基于上游新钉 `8c7f9502`） | 归档 `471172b` / `685f37cf` | 要提 PR（查过 `UniXNU/*`、`CrossDarwin/*`、`rponeawa/*`、`steelbrain/metal2vulkan` 全部提交与 PR，没有等价修复） |

**设备 `UniXNU-sheng`**（基点 `upstream/main` `6c42e10`，Wi-Fi 模块保持上游 `f087c7d`）

| 内容 | 当前提交 | 来源 | 去向 |
| --- | --- | --- | --- |
| 12 GiB 的 `board.toml`：9 GiB 窗口和下限、只收低端内存、压缩池固定 6 GiB、`ci-mps=0`、去掉 `autoreset`、载荷 200 MiB、不带初始化 Data 的启动项 | `45ac734` | 归档 `8ca560d` | 本机，不提 PR |
| Wi-Fi 日志导出 `kern.unixnu_wifi_log` | `ad17448` | 归档 `a28b056` | 等上游 PR #130；本机联调先带着 |
| 在 `PE_builtin_boot_args` 内建 `exec-env=iconservicesagent:CI_ENABLE_MPS=0` | `203deb2` | 新增（查过 `UniXNU/*`、`CrossDarwin/*`、`rponeawa/*`，没有） | 上机验证通过后可提独立 PR |
| `porting.toml` 记录同步（`configuration`、`usb`、`network`、`packaging`、`diagnostics`） | `214ab94` | 新增 | 随本机层保留 |

**固件 `uefi-sheng`**（基点 `upstream/sheng` `b303410c`）

- 12 GiB 的静态内存表：`d10064f0`（搬自 `5dfcc572`）、`e8a70f33`（搬自 `20331338`，bank 1 到 `0xB00000000`）。
- 核对过 `MemoryMapLib.c` 第 205–240 行（上游 `ac0466db`）：`ShengPrepareMemoryMap` 先将 `mPreparedCount` 置 0，仅当 ABL `/memory` 的 `ddr_size == 8` 且 bank 1 高段落在 `0x8c0000000..0xa00000000` 时才写入动态表；12 GiB 机器直接提前返回，走这两个提交修改的静态 `gMemoryDescriptor` 表。

**还开着的旧 PR**：sheng #109、#110、#111（draft）、#112（draft）。它们开在上游改写历史之前，差异里带着几百个提交，按归档的规则不再更新：内容已在上游的关掉，不在的重开。逐个还没核对。

## 系统图标部分正常、部分空白（`null`）的三层根因

1. **机制一（返回 `null` + `iconservicesagent` 崩溃循环 + 连带卡死 App 启动）**：
   - 预渲染位图图标（Finder/Safari `.icns`、`Assets.car` 位图）不经 GPU 合成，始终正常；而合成类图标（文件夹徽标、文档缩略图、液态玻璃边缘模糊）在 `iconservicesagent` 内调 `-[CIImage imageByApplyingGaussianBlurWithSigma:]` → `CIBlurProcessor` → `MPSImageGaussianBlur` 时崩在 `MPSImageUnaryKernel.mm:335`，IPC 连接中断导致客户端拿到 `nil`（`null`）。
   - **为什么 `board.toml` 里的 `ci-mps=0` 救不了它**：在 `cd13`（带 `ci-mps=0`）上仍有 15 份同栈崩溃日志。原因是 `CoreImage` 在构造滤镜图（CPU 阶段）就通过 `dispatch_once` 读取 `getenv("CI_ENABLE_MPS")` 锁死全局开关，早于 `CIContext` 首次打开 `MTLDevice` 触发 `NativeAdrenoMetalPlugin` 构造器 `setenv("CI_ENABLE_MPS", "0", 0)` 的时机；而 `cd17` 为凑够 1001 字节引导参数又删掉了命令行上的 `exec-env=iconservicesagent:CI_ENABLE_MPS=0`。
   - **已落盘修复（主机验证通过，待上机）**：`UniXNU-sheng` `203deb2` 把 `exec-env=iconservicesagent:CI_ENABLE_MPS=0` 放进 `BootWatchdogPolicy.c` 的 `PE_builtin_boot_args[]`（`zzzz-sheng-ipados27-bringup.patch` 中 `PE_parse_boot_arg_str` 已回退读取 `PE_builtin_boot_args`，命令行同名键仍可覆盖），0 字节命令行开销即可从第 1 次 `execve` 起禁用 `iconservicesagent` 的 MPS。
2. **机制二（系统设置侧边栏 `48×48` 图标有彩色底板、无白色 SF Symbol 前景）**：
   - `GeneralSettings.appex`、`LockScreen.appex` 等扩展不含 `.icns` / `Assets.car`，全部由 `iconservicesagent` 按 `UTType` 动态合成。实测 `256×256`（`128pt@2x`）28/28 全部清晰有符号，而 `48×48`（`24pt@2x`）22/28 符号层全透明。
   - 查过 `steelbrain/metal2vulkan`（本机当前钉在 `R2507` `46e7cc96`，上游 `main` 已到 `R2538` `053e789a0e`）与归档 `replay-renderbox-alpha.mm`：`RenderBox` 在小尺寸路径下用 `scissorRect` 子区域（`render_area < texture`）配合 `MTLLoadActionClear` + 颜色附件自读（`RG16Float` 覆盖率 + `RGBA16Float`）绘制符号，命中 `metal2vulkan` 的 `Unturned::Area` 预拷贝顺序缺陷（`steelbrain/metal2vulkan#17`：Clear 前把未初始化旧内容拷进自读 shadow 纹理）及 `R2507` 之后的修复 `fa40e8416a`（`RUNTIME 2516` 管线缓存并发读锁修复）与 `4114585b2a`（`RUNTIME 2517` 附件跨队列布局迁移）。待 `cd18` 上机做 `exec-env`（`RB_DEVICE=1` 等）A/B 实验确认。
3. **机制三（磁盘图标缓存持久化）**：
   - 机制二生成的空白符号 `48×48` 图是合法 `CGImage`，已被写入 `/var/folders/.../com.apple.iconservices.store` 与 `/Library/Caches/com.apple.iconservices.store`。后续验证机制二时必须加 `[q setIgnoreCache:YES]` 或清理缓存目录后再重启 `iconservicesagent`。

## 接下来

1. *(已完成)* 把本机这一层重放到新的 `main` / `sheng` 上，加上 `BootWatchdogPolicy.c` 的 `iconservicesagent` 内建环境修复，跑通主机检查、策略预检并编出 `SILICIUM_UEFI.fd`。
2. *(已完成)* 构建第一份新镜像 `cd18`（全程无需 `sudo`）：内核 `49dbf5ba`、基础载荷 `4a9905e2`、固件模板 `a0a9f8aa`，以及 `UniXNU/out/flash/` 下的三份 v4 测试镜像（`s2` `681eaca8`、`sleep` `8ad5e9fc`、`rbcpu` `03faead8`），溯源已写入 `cd18-build.json` 与 `cd18-images.json`。
3. **用户当次同意后只从内存启动（`fastboot boot`）**，对照 cd17 的上机结果：
   - 先运行 `cd18-s2`（或直接 `cd18-sleep`）：验证 `iconservicesagent` 崩溃次数降为 `0`、Finder/Dock 图标无 `null`、Terminal 秒开；
   - 验证开机自动连 Wi-Fi、时间戳、连着时扫描、睡眠第 1 级、WindowServer 稳定性（Metal `0064`）；
   - 运行 `cd18-rbcpu`（带 `exec-env=iconservicesagent:CI_ENABLE_MPS=0,RB_DEVICE=1`，测试时加 `setIgnoreCache:YES`）做 `48×48` SF Symbol 渲染的 A/B 对照实验。
4. 归档时没做完的其余事项（细节在归档的 `HANDOFF.md` "cd17 构建成功"一条）：
   - 连着网时 5 GHz 那一批 9 个信道的扫描每次都被固件拒绝（`received scan start failure event`，`status 9`），连在 2.4 GHz 上时列表里的 5 GHz 网络一分钟后消失。
   - 信道在扫描请求发出时就记成"扫过"，失败也照记，20 秒内不重试。先看上游收进去的版本里还有没有这个毛病。
   - Metal 0064 只观察了 14 分钟没崩（cd16 上第一次崩在 12 分钟），还不能下结论；PR 没开。
   - 睡眠第 3 级（合盖 15 分钟以上）和第 5 级（拔电 1 小时）没做。
5. 给上游的：#130 跟进；Metal 0064 的 PR；`BootWatchdogPolicy.c` 内建 `CI_ENABLE_MPS=0` 上机验证后的 PR；把 cd17/cd18 的上机结果补给 #134 之后的验证记录；处理四个旧 PR。每一项开 PR 或留言前先问用户。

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

### 2026-11-18 00:15–01:10 接手工具栈、查明图标空白根因、重放本机层并构建固件

- **工具栈桥接**：将全局 Claude Code 规范（`~/.claude/CLAUDE.md`）、40 个全局 skills（`~/.claude/skills`）、MCP 服务（`playwright`、`chrome-devtools` 等）及本仓库 `CLAUDE.md` 桥接到 Antigravity 配置与工作区规则，全局强制禁止任何 AI 署名。按用户要求把 `steelbrain/metal2vulkan` 与 `rponeawa/metal2vulkan` 写入 `CLAUDE.md` 开发前查重范围（`8c659d2`）。
- **系统图标空白调研与主机复现验证**：
  - 主机测试：在宿主 macOS 27 上用最小 Objective-C 程序复现确认 `-[CIImage imageByApplyingGaussianBlurWithSigma:]` 在未创建 `MTLDevice` 前就已锁定 `CI_ENABLE_MPS` 的 `dispatch_once` 开关，解释了 `cd13` 带 `ci-mps=0` 仍发生 15 次 `MPSImageUnaryKernel.mm:335` 崩溃的原因。
  - 代码与上游查重：检查 `steelbrain/metal2vulkan`（`46e7cc96` `R2507` → `053e789a0e` `R2538`）及 `metal2vulkan#17`，定位 `48×48` 设置侧边栏 SF Symbol 空白对应 `RenderBox` 子区域 `scissorRect` + `MTLLoadActionClear` + 附件自读路径上的 `Unturned::Area` 预拷贝覆盖缺陷及 `R2516`/`R2517` 修复。
- **重放与新增修复（全部在本地默认分支提交，零 AI 署名）**：
  - `UniXNU`（`main` `6c5e1d8`，超前 4）：`9d461f6`（12 GiB 9 GiB 窗口 + `Adreno740` `fd7a0ca4` + `DarwinBoot` `bdb6ff71`）、`baccf3c`（`--auto-login` 文档）、`84b25de`（`local-tools/` 工具与测试）、`6c5e1d8`（`AdrenoMetal` `local/copy-in-fix` `0c9cc79` 重放 `0064` 补丁）。
  - `UniXNU-sheng`（`main` `214ab94`，超前 4，9 个本机根卷策略文件保持未暂存）：`45ac734`（12 GiB `board.toml`）、`ad17448`（`kern.unixnu_wifi_log`，#130）、`203deb2`（`BootWatchdogPolicy.c` 的 `PE_builtin_boot_args` 加入 `exec-env=iconservicesagent:CI_ENABLE_MPS=0`）、`214ab94`（`porting.toml` 更新）。
  - `uefi-sheng`（`sheng` `e8a70f33`，超前 2）：`d10064f0`、`e8a70f33`（12 GiB 静态内存表 bank 1 到 `0xB00000000`）。
- **验证结果（严格区分层级）**：
  - **主机测试通过**：`UniXNU` 的 `local-tools/tests`（103 个，含跨三仓 `test_window_layout.py` 9 项）、`test_make_bootimg_v0_template.py`（5 个，跳过 1）、`test_record_build_provenance.py`（6 个）、`tests/build`（43 个）、`tests/macos`（41 个）、`tests/terminal`（45 个，跳过 1）、`test_boot_template.py`（13 个）、`check-unixnu.py`（PASS）、`docs` `npm run build`（通过）；`UniXNU-sheng` 的 `porting-record.py check --base upstream/main`（18 个领域通过）、`check-sheng-sleep-host.py`（467）、`check-wifi-scan-host.py`（45）、`check-wifi-scan-result-host.py`（19）、`check-wifi-scan-policy-host.py`（99）、`check-wifi-association.py`（PASS）、`check-wifi-log-export-host.py`（11）、`check-boot-watchdog-policy.py`（PASS）；`./unixnu status --json --os macos-27` 解析出 `0x240000000` / `0x8C0000000` / `16`，`kernel_args` 905 字节（≤ 1001）；`root_policies.validate()` 校验 OS/SystemOS/App 三窗口通过且为同一把密钥。
  - **单独编译与固件构建通过**：`BootWatchdogPolicy.c` 的 `PE_builtin_boot_args[]` 在 `-DXNU_TARGET_OS_OSX=1`（377 字节）和 `0`（189 字节）下通过 `clang -Wall -Wextra -Werror` 编译与边界断言；`./unixnu build package firmware --os macos-27` 退出码 `0`，产出 `uefi-sheng/Build/shengPkg/DEBUG_CLANGPDB/FV/SILICIUM_UEFI.fd`（3,145,728 字节）。
  - **上机验证**：`Not run on hardware`（尚未执行 `build kernel payload`，未连接平板）。

### 2026-11-18 01:13–01:46 无 `sudo` 完成 `cd18` 内核、GPU 运行时、载荷构建与 v4 测试镜像打包

- **无需 `sudo` 的构建路径验证**：
  - 将 `data.dbr`（`39f9ad3f`）拷回 `<output>/runtime/data.dbr`（另存只读 `data.daily-39f9ad3f.dbr`），并用新编的 12 GiB `SILICIUM_UEFI.fd` 打包 `<output>/boot/boot-bigwin.img`（`a0a9f8aa`，1,191,936 字节）。
  - 将 `141-22233-021.dmg` 只读预挂到系统盘 `/tmp/unixnu-os-26C5035r` 后实测：上游 `#304` 已令 `list-metal-libraries.py` 跳过受保护目录，普通用户直接扫出 406 个 `.metallib`（退出码 `0`），`build kernel` 与 `build payload` 全程无需 `sudo`，构建完成后已卸载 `/tmp/unixnu-os-26C5035r`。
- **上游 `Ath12kWifi` 依赖拉取边界修复（仅在未跟踪 `deps/` 内切到锁提交，子模块保持 `f087c7d` 干净）**：
  - `drivers/Ath12kWifi/tools/fetch-sources.py` 用 `--depth 1 --branch releng/15.1` 克隆 `freebsd-src`，而上游 `releng/15.1` 已前进到 `bb03631f`（锁文件 `source-lock.json` 要求 `95719d8a`）。在 `deps/freebsd` 中 `git fetch --depth 1 origin 95719d8a895bf8170851e9844d9b4092b1d2b6fe` 并检出后，`fetch-sources.sh` 校验通过（该脚本用移动分支浅克隆的问题后续可向上游 `Ath12kWifi` 提小修复）。
- **`cd18` 构建产物与核对证据**：
  - **内核与测试**：`./unixnu build kernel --os macos-27 --data-ramdisk <output>/runtime/data.dbr` 退出码 `0`，产出 `kernel.macho`（`49dbf5ba`，另存只读 `kernel.macho.cd18-49dbf5ba`）。核对二进制含字符串 `exec-env=iconservicesagent:CI_ENABLE_MPS=0`、`memory-outside-report`、`sheng sleep: woke by`、`panel back to its level` 及符号 `_nw_wifi_scan_frequencies`、`_sysctl__kern_unixnu_wifi_log`、`_arm64_platform_sleep_hook`、`_sheng_sleep_probe`、`_sheng_sigp_recover`、`_sheng_buttons_sleep_check`、`_native_keyboard_lid_closed`；补跑核心 `tests/codesign/test_text_fixup.py` 9/9 `OK`。
  - **GPU 运行时与载荷**：`./unixnu build payload --os macos-27 --data-ramdisk <output>/runtime/data.dbr` 退出码 `0`，Mesa Turnip 与 `AdrenoMetal`（`0c9cc79`）编译通过，`libadreno_metal_bridge.a.json` 中运行库源码树为 `6ab46c88`（与 `cd17` 的 `46e7cc96 + 0063 + 0064` 完全一致）；产出 200 MiB `payload.img`（`4a9905e2`，另存只读 `payload.cd18-base.img`），`adt-chosen.py` 核对设备树窗口为 `0x240000000` / `0x8c0000000` / `16 empty pairs`；全部 31 份构建日志无异常 `Traceback` 或 `fatal error`。
  - **三份 v4 内存启动镜像（`UniXNU/out/flash/`，`bootimg-contents.py` 全部核对一致，溯源 `cd18-build.json`、`cd18-images.json`）**：
    1. `boot-v4-payload.bigwin-cd18-s2.img`（`681eaca8`，载荷 `bb3f10be`）：9 GiB 窗口标准镜像（`--arg enable-jobs=com.openssh.sshd`，保留 `log-gpu=1`）。
    2. `boot-v4-payload.bigwin-cd18-sleep.img`（`8ad5e9fc`，载荷 `417ab26e`）：与 `cd17-sleep` 逐项对齐的睡眠测试镜像（`enable-jobs=com.openssh.sshd platform-sleep=1 platform-sleep-wake-after=60 darkwake=1`，`debug=334`，去 `log-gpu`）。
    3. `boot-v4-payload.bigwin-cd18-rbcpu.img`（`03faead8`，载荷 `bf7ce530`）：用于系统设置侧边栏 `48×48` SF Symbol A/B 对照的镜像（`enable-jobs=com.openssh.sshd exec-env=iconservicesagent:CI_ENABLE_MPS=0,RB_DEVICE=1`，`debug=334`，去 `log-gpu`）。
  - **上机验证**：`Not run on hardware`（未连接平板，未执行任何 `fastboot` 命令）。
