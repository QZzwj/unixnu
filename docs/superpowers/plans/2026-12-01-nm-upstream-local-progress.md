# 计划：把本地 NativeMetal 进度逐项提给上游

Date: 2026-12-01

用户要求（原话）：“将本地所有进度一项一项往上合”；同时同意在 `UniXNU/AdrenoMetal#84` 留言说明它与 #83 的补丁冲突。

## 前提

- **分叉情况**：本地 `NativeMetal` `feat/a740-bringup`（`d9c4841`）与上游 `upstream/feat/a740-bringup`（`87877ed`）分叉，合并基点 `ed1ac63`。按 patch-id，本地有 71 个提交不在上游。其中相当一部分已经以别的形式进了上游，不用再提：
  - PR #1–#18 的本地原版（如 `6d9c619`→#1、`26418921`→#9、`28c4589`→#18）；
  - 上游自己的 nm02–nm04a（`7d113aa`/`9cc52ae`，本地以 56–59 号提交移植过来）。
- **做法**：每项从 `upstream/feat/a740-bringup` 开 `fix/…`/`feat/…` 分支，在 `NativeMetal-pr-<主题>` 工作树里移植。
  - 先写或移植测试，确认在上游代码上失败、加上修改后通过。
  - 跑主机门禁：`pm4_a740_test` ASan/UBSan、`verify_schemas.py`、`cargo test --workspace`（排除 `runner-tablet`/`backend-linux-msm`），改到 ObjC 时加 `run_objc_tests.py`。
  - 推到 fork `zus12873/NativeMetal`，再向 `UniXNU/NativeMetal` `feat/a740-bringup` 开 PR。
- **PR 说明的规矩**：
  - 不写本地镜像名、分支名，不写 AI 署名。
  - 实机证据如实写“同一改动在下游分支上机验证；这次移植到 `feat/a740-bringup` 的版本未上机”。
  - `tools/run_cpp_tests.py` 里离线 `cffdump` 交叉检查在 macOS 上跑不了，如实写。
- **LLM-Docs**：按 `UniXNU/LLM-Docs` `CONTRIBUTING.md` §2，开一个文档 PR，中英文同步，列出全部关联代码 PR，状态写“待合并”；代码 PR 说明里互链。

## 进度

- [x] `UniXNU/AdrenoMetal#84` 留言：https://github.com/UniXNU/AdrenoMetal/pull/84#issuecomment-7306935740。核实过：#84 原版 0096 在 0001–0094 之上能打，加上 #83 的 0095 后失败（0095 在 `pub(crate) struct Core` 正上方插入两个类型别名）。
- [x] **PR 1** `fix/a740-single-layer-ubwc-array-pitch`（本地 `22076b8`）→ [UniXNU/NativeMetal#20](https://github.com/UniXNU/NativeMetal/pull/20)，head `549d95a`。
  - 源码改动原样打上，测试改成不依赖本地诊断提交，注释去掉本地镜像名。
  - 先红后绿：上游源码在描述符断言处失败，修改后 `pm4_a740_test` ASan/UBSan 全过。
  - `verify_schemas.py` 通过；`cargo test` 78/0。
  - Not run on hardware（移植版）。
- [ ] 其余提交的分类（三个只读子代理按 1–34、35–55、56–71 分段核对：是否已在上游、能否干净应用、依赖、是否含本机专属内容、建议怎么分 PR），结果回来后在下面列出 PR 顺序。
- [ ] LLM-Docs 文档 PR。

## 注意

- 外置盘 `12873` 和 `/Volumes/UniXNUBuild` 在用户换平板插口时断开了，构建镜像前要重新接上并 `hdiutil attach`。PR 的 `cargo` 构建目录放在会话 scratchpad。
