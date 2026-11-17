# macos_on_mipad6spro

在小米平板 6S Pro（代号 sheng，SM8550，本机是 12 GiB 的那一台）上，用 [UniXNU](https://github.com/UniXNU/UniXNU) 构建并启动 macOS 27.3 的工作区。

这个仓库只放工作区这一层：接手文档、路线、搭环境的脚本、项目规则。代码在四个独立的检出里，各有自己的历史和远端，本仓库用 `.gitignore` 忽略它们。

- 现在做到哪、接下来做什么：[`HANDOFF.md`](HANDOFF.md)
- 协作规则（提交署名、分支、不能提交的内容、平板的规矩）：[`CLAUDE.md`](CLAUDE.md)

## 布局

UniXNU 的文档约定核心、设备、固件三个仓库并排放（`./unixnu … -D ../UniXNU-<device>`、`--uefi ../uefi-<device>`），所以它们都在本仓库根目录下：

| 目录 | 上游（远端 `upstream`） | fork（远端 `origin`） | 分支 | 内容 |
| --- | --- | --- | --- | --- |
| `UniXNU/` | `UniXNU/UniXNU` | `zus12873/UniXNU` | `main` | 构建工具、组件目录、ARM64 支持、OS profile、文档站 |
| `UniXNU-sheng/` | `UniXNU/UniXNU-sheng` | `zus12873/UniXNU-sheng` | `main` | 板级 DTS、外设、组件选择、分区、打包 |
| `UniXNU-sm8550-common/` | `UniXNU/UniXNU-sm8550-common` | `zus12873/UniXNU-sm8550-common` | `main` | SM8550 共用支持。构建取的是设备仓库 `feeds.toml` 钉住的提交，这份检出用来读和改 |
| `uefi-sheng/` | `UniXNU/uefi-sheng` | `zus12873/uefi-sheng` | `sheng`（上游的默认分支） | UEFI 固件 |

不在仓库里的东西：

| 位置 | 内容 |
| --- | --- |
| `UniXNU/unixnu.local.toml` | 本机构建输入（设备、固件、输出目录的路径，芯片号）。被 git 忽略，不提交 |
| `/Volumes/UniXNUBuild/unixnu-out` | 构建输出和下载的系统镜像。外置盘上的磁盘映像，用之前先挂载 |
| `/Volumes/12873/UniXNU-archive-20261117/` | 2026-11-17 的本地归档：镜像、Data 种子、根卷策略、日志、平板的 SSH 密钥 |

## 从零搭起来

```sh
scripts/bootstrap.sh                                           # 克隆四个仓库、设远端、取子模块
hdiutil attach /Volumes/12873/UniXNU-build.sparsebundle        # 挂载构建盘
scripts/check-env.sh                                           # 检查主机工具、检出、本机输入
```

`bootstrap.sh` 可以重复运行：已有的检出只拉取，不重置。没进 git 的本机输入（`unixnu.local.toml`、Wi-Fi 和厂商固件、根卷策略）从归档拷回，位置见 `HANDOFF.md` 的"环境"一节。

## 日常命令

都在 `UniXNU/` 下运行，每条都带 `--os macos-27`（漏了会按 iPadOS 构建）：

```sh
cd UniXNU
./unixnu defconfig sheng_macos_defconfig -D ../UniXNU-sheng --os macos-27
./unixnu fetch --os macos-27
./unixnu status --json --os macos-27
./unixnu build kernel payload --os macos-27 --data-ramdisk <output>/runtime/data.dbr
./unixnu build package --os macos-27
./unixnu build firmware --os macos-27
./unixnu bootimg --os macos-27 --data-ramdisk <output>/runtime/data.dbr
```

完整流程见 `UniXNU/docs/zh/building.md` 和 `UniXNU/docs/zh/porting/macos.md`。

## 历史

2026-11-13 到 11-17 的开发记录、计划、设计和规则在 `zus12873/UniXNU` 的分支 `local/on-main-20261117` 上，入口是那里的 `HANDOFF.md`。本地已经拉取，不联网也能读：

```sh
git -C UniXNU show origin/local/on-main-20261117:HANDOFF.md | less
git -C UniXNU ls-tree -r --name-only origin/local/on-main-20261117 -- docs/superpowers local-tools .claude
```
