# 上游 GPU 优化整合 + Gemini `cd34` 实现审查 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把上游 UniXNU 截至 2026-11-25 的 GPU 工作（`UniXNU/metal2vulkan` fork 的 runtime v2、`AdrenoMetal` `b25e48e`、`Adreno740` `2962e28`、两个 Turnip 补丁、混合 ABI 拒绝）整合进本地 `main`，保住本机两项 GPU 改动；审查并修正 Gemini 在 `cd34` 里的实现；最后构建 `cd35`。

**Architecture:** 按 `CLAUDE.md`"分支"一节：本地 `main` ＝ `upstream/main` ＋ 未进上游的本地提交，用 rebase 重放，上游已收的丢掉。子模块里的本地提交先在各自仓库里重放到上游新指针上，父仓库的提交再指向重放后的子模块提交。

**Tech Stack:** git、Python 3.13 标准库（构建驱动与测试）、clang++ ASan/UBSan（`Adreno740` 主机测试）、Rust 1.98 + cargo（`AdrenoMetal` 桥）、Objective-C++（`AdrenoMetal` 前端）。

**Spec:** 没有单独的设计文档；依据是 `CLAUDE.md`"分支"一节、`HANDOFF.md`"本机这一层"表、"系统图标……三层根因"第 2 条（16 字节对齐的来由），以及上游提交本身（`git -C UniXNU log 429d337..upstream/main`）。

## Global Constraints

- 提交作者用 git 配置里的用户身份；提交说明英文 `type(scope): subject`；**不写任何 AI 署名**（重放旧提交时，删掉原说明里的 `Co-Authored-By: Claude …` 行）。
- 逐个列文件 `git add`；不 `--amend`；不 force push；不推送、不开 PR（要先问用户）。
- 动 `main` 之前先建备份分支 `backup/main-pre-gpu-20261125`（`UniXNU`）。
- `UniXNU-sheng/scripts/policies/` 下 9 个改动文件不提交、不还原。
- 往平板发任何东西（含 `fastboot boot`）先得到用户当次同意；本计划不上机，镜像状态写 `Not run on hardware`。
- `./unixnu` 在 `UniXNU/` 下运行，每条带 `--os macos-27`；构建前挂 `/Volumes/UniXNUBuild`（关沙箱）。

## 决定（执行者自己做不了的）

| 本地提交 | 处理 | 理由 |
| --- | --- | --- |
| `6c5e1d8`（`0064`，拷贝时不碰没映射的页） | 丢掉 | 上游 `ab1e74d`/`c9ebd2f` 先收了等价修复，`b25e48e` 又换成 runtime v2：v2 没有 `copied.rs`，桥的补丁表为空 |
| `e1fec27`（图标缓存开机任务） | 丢掉 | 上游 `e23dc5a` 就是它，`49310a8`、`471976d` 在其上改进 |
| `9d461f6` 里的 `Adreno740` 指针 `fd7a0ca` | 在 `2962e28` 上重放 `fd7a0ca` 得新提交，父仓库指向它 | 上游改写过历史（`1c9029b` ≡ `be70fb1`，树相同），`fd7a0ca` 是 12 GiB 才需要的页位图，上游没有 |
| `cd3e00f` 里的 `AdrenoMetal` 指针 `0b9ed7d` | 在 `b25e48e` 上重写 16 字节对齐（不 cherry-pick） | 上游 runtime v2 仍按线性对齐（64）回答两个 IOSurface 选择器；v2 的 `check_over` 对行距不合的纹理走拷贝，所以回答 16 安全 |
| 其余本地提交 | 照常重放 | — |

`components.toml` 里 `Adreno740`、`AdrenoMetal` 的 `revision` 跟着改成本地子模块提交（`9d461f6` 已有先例）。

## Review Focus

1. 两个 IOSurface 选择器的回答在 ObjC 方法、`installAnswers` 写进 `gAnswers` 的值、`fillBaseLimits` 填的基本限制三处必须一致，都是 16：只改一处，Core Image 或 Metal 的步长检查仍会拒绝 160/288 字节行距。
2. 其余线性对齐选择器（`deviceLinear*`、`linearTextureAlignmentBytes`、`minimumLinearTextureAlignmentForPixelFormat:`）保持 runtime 的回答，不被一起改成 16。
3. 新上游的 `require_adreno_abi`：`kernel` 和 `payload` 必须同一条命令构建，否则打包被拒。
4. 上游新加的 `check-metal-runtime-interface.py` 在桥构建前运行，翻译器源码须在 `.cache/gpu-reference/metal2vulkan` 且就是 `87a869f`。
5. Gemini 的 `1732a96` 把常量串挪出 `__TEXT`：任何被当作日志格式串用的字符串都不能在 `__DATA_CONST`（日志串必须在 `com.apple.kernel:__TEXT,__cstring`）。

---

### Task 1: Gemini `cd34` 实现审查

**Files:** 只读三套提交（见 `HANDOFF.md`"现在的状态"第一条）。

- [x] **Step 1:** 三个只读审查（Apple ID/FairPlay、原生触控板、Wi-Fi）并行跑，每条发现带文件行号、失败场景、把握程度。
- [x] **Step 2:** 逐条亲自核对：读代码或写最小复现，分"属实 / 不属实 / 待上机"。
- [x] **Step 3:** 结论写进 `docs/reviews/2026-11-25-gemini-cd34-review.md`（每条：结论、证据、处理）并提交。

### Task 2: 属实的问题逐条修

- [x] 每条一个提交，在所属仓库；先写会失败的主机测试，再改，再跑该仓库的主机检查脚本。实际修的：
  - `Ath12kWifi` `75a5108`：PMK 只走 PSK（用例 `wpa3-transition-pmk`）。
  - `ad3f7ff`：口令不转义（用例 `wpa2-marks`、`wpa3-sae-marks`）。
  - `72f8273`：Michael MIC 失败事件。
  - `UniXNU-sheng` `0a65ba3`：抬起的槽隔离一帧、中性角度。
  - `420adbb`：触控板起不来时键盘照常。
  - `eac0a16`：移植记录和 `Ath12kWifi` 指针。

### Task 3: `Adreno740` 在 `2962e28` 上重放 12 GiB 页位图

**Files:** `UniXNU/drivers/Adreno740/NativeAdrenoMemory.cpp`、`tests/test_owned_below_window.cpp`（cherry-pick 自 `fd7a0ca`）。

- [x] **Step 1:** `git -C UniXNU/drivers/Adreno740 checkout -b local/owned-map-on-2962e28 2962e28`，`cherry-pick fd7a0ca`，说明去掉 `Co-Authored-By` 行。
- [x] **Step 2:** 跑 `python3 -I -B -m unittest discover -s local-tools/tests -p test_adreno_owned_map.py`（在 `UniXNU/`），期望 2 项 OK，含 `PASS: owned-page map with the kernel's range above 4 GiB` 与 `PASS: system BOs`。

### Task 4: `AdrenoMetal` 在 `b25e48e` 上回答 16 字节 IOSurface 行对齐

**Files:**
- Modify: `UniXNU/drivers/AdrenoMetal/bridge/NativeMetalCapabilities.rs`（`answer()` 的线性对齐分支）
- Modify: `UniXNU/drivers/AdrenoMetal/NativeBridgeMetalFrontend.mm`（`NBDeviceMethods` 的 `iosurfaceReadOnlyTextureAlignmentBytes`）

**Interfaces:** Produces `pub const IOSURFACE_ROW_ALIGNMENT: u64 = 16;` 与 `pub fn fixed_answer(selector: &str) -> Option<u64>`（不需要设备的固定回答；`answer()` 先查它）。

- [x] **Step 1: 写失败测试**（`NativeMetalCapabilities.rs` 的 `mod tests`）：`fixed_answer("iosurfaceTextureAlignmentBytes") == Some(16)`、`fixed_answer("iosurfaceReadOnlyTextureAlignmentBytes") == Some(16)`、`fixed_answer("linearTextureAlignmentBytes") == None`、`fixed_answer("deviceLinearTextureAlignmentBytes") == None`；原有 `every_registered_selector_has_a_match_arm_in_answer` 继续通过（两个选择器名仍出现在 `answer` 体里）。
- [x] **Step 2:** 跑桥的 `cargo test`（主机目标，用上游脚本生成的 `Cargo.toml`），期望新测试编译失败（`fixed_answer` 未定义）。
- [x] **Step 3:** 实现 `fixed_answer`，`answer()` 开头 `if let Some(v) = fixed_answer(selector) { return Ok(v); }`，从线性对齐分支里拿掉两个 IOSurface 选择器；ObjC 的 `iosurfaceReadOnlyTextureAlignmentBytes` 改为 `return 16;` 并补 `iosurfaceTextureAlignmentBytes` 返回 16（注释写明 Core Image `CIMetalTextureCreateFromPaddedIOSurface` 的来由）。
- [x] **Step 4:** 再跑 `cargo test`，期望全部通过；再跑 `python3 scripts/build-adreno-metal-bridge.py --target macos27 --check-only`（在 `UniXNU/`），期望 `PASS: Metal bridge type check for macos27`。
- [x] **Step 5:** 在子模块里建分支 `local/iosurface-align-on-b25e48e` 提交：`fix(frontend): answer 16-byte IOSurface row alignment on runtime v2`。

### Task 5: `UniXNU` 本地 `main` 重放到 `upstream/main`（`b04f131`）

- [x] **Step 1:** `git -C UniXNU branch backup/main-pre-gpu-20261125 main`。
- [x] **Step 2:**（实际：一并丢掉 `cd3e00f`，Task 4 之后另起指针提交 `96cb809`；`5bfa8c2` 上游已收，跳过）`GIT_SEQUENCE_EDITOR` 脚本丢掉 `6c5e1d8`、`e1fec27` 后 `git rebase upstream/main`；`9d461f6` 冲突时 `Adreno740` 指向 Task 3 的提交、`components.toml` 同步；`cd3e00f` 冲突时 `AdrenoMetal` 指向 Task 4 的提交、`components.toml` 同步，说明改写为 runtime v2 版本。
- [x] **Step 3:** 验证 `git log --oneline upstream/main..main` 是 17 个本地提交（20 个里丢 3 个、跳过上游已收的 `5bfa8c2`，再加 Task 4 的指针提交）；`git submodule status` 无 `+`/`-`；`python3 scripts/check-unixnu.py`、`tests/build`、`tests/macos`、`local-tools/tests`、`scripts/unixnu/test_kernel.py`、`kits/XnuPrelink` 全部通过（沙箱外跑）。

### Task 6: 构建并打包 `cd35`

- [x] **Step 1:** 挂 `/Volumes/UniXNUBuild`；`./unixnu fetch --os macos-27`。
- [x] **Step 2:** `./unixnu build kernel payload --os macos-27 --data-ramdisk <output>/runtime/data.dbr`，退出码 0；`libadreno_metal_bridge.a.json` 的 `translator` 是 `87a869f…`；内核记录里有 `adreno_abi_sha256`。
- [x] **Step 3:** 用 `local-tools` 打包 `boot-v4-payload.bigwin-cd35-s2.img`（同 `cd34-s2` 的参数），`bootimg-contents.py --payload` 核对，写溯源 `cd35.json`、`cd35-images.json`。

### Task 7: 交接

- [x] 更新 `HANDOFF.md`（速览、现在的状态、检出表、本机这一层表、记录），提交工作区仓库。

## 执行结果（2026-11-25 22:50）

- 全部任务完成，`cd35-s2` 打包为 `b6a2df53`。
- **Not run on hardware**，上机清单在 `HANDOFF.md` 速览第 2 条。
- Task 4 的 Step 2 实际是在 Task 5 重放之后跑的：桥的 `cargo test` 需要新的构建脚本和翻译器源码。修复前确认过测试失败（`E0425`）。
