# 把本机这一层重放到新的 main 上 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 核心、设备、固件三个检出在上游最新的默认分支上带回 12 GiB 机器需要的提交和还没进上游的修复，主机检查全过，为构建第一份新镜像做好准备。

**Architecture:** 归档分支上的提交按主题用 `git cherry-pick -n` 搬到各检出的本地 `main`（固件是 `sheng`）上，重写提交说明后提交。已经被上游 #134 收了的睡眠和 Wi-Fi 提交不搬，用上游的版本。只在 fork 上的子模块提交已取进对象库，改指针后检出。

**Tech Stack:** git（cherry-pick、子模块）、Python 3.13 标准库的 unittest、`./unixnu` 构建驱动、EDK II（固件构建）。

**Spec:** [`HANDOFF.md`](../../../HANDOFF.md) 的"本机这一层还剩什么"和"上游已经收了什么"两节。规则在 [`CLAUDE.md`](../../../CLAUDE.md)。

## Global Constraints

- 作者是 git 配置里用户自己的身份。提交说明里不带任何 AI 署名：归档的提交说明末尾有 `Co-Authored-By: Claude …`，搬的时候去掉。
- 搬提交一律 `git cherry-pick -n <提交>`，再 `git commit -F <说明文件>`。说明文件用 `git log -1 --format=%B <提交> | grep -v -i '^co-authored-by:'` 生成。
- 提交时逐个列文件，不用 `git add .` / `-A`；不 `--amend`；不推送。
- 设备仓库工作区里 `scripts/policies/macos-27.3-26C5035r/` 下的 9 个文件是本机的根卷策略，任何提交都不带它们。
- `./unixnu` 在 `UniXNU/` 下运行，带 `--os macos-27`，要关沙箱（输出在 `/Volumes/UniXNUBuild`）。写 `.git` 的命令也要关沙箱。
- 不往平板发任何东西。不构建内核和载荷（那一步要用户在场，见文末）。
- 归档分支：核心和设备是 `origin/local/on-main-20261117`，固件是 `origin/local/sheng-12g-memory-map`。下文的提交号都在这些分支上。

## Review Focus

没有哪个任务的测试会碰到、但最可能出问题的地方：

1. **根卷策略预检**：上游新加的 `scripts/unixnu/root_policies.py` 在编内核前核对策略、镜像哈希、卷 UUID 和所有者密钥。写计划时用它的 `validate()` 验过本机那 9 个文件：OS、SystemOS、App 三个窗口都通过，是同一把密钥。任务 6 第 3 步在搬完之后再验一遍；构建时的完整预检还是要到第一次 `build kernel` 才跑。
2. **固件按 ABL 推导内存表的那段修正在 12 GiB 机器上该不起作用**：写计划时读过 `MemoryMapLib.c` 第 215 到 239 行：先把 `mPreparedCount` 清零，ABL 给的 `/memory` 的 `ddr_size` 不是 8 就返回，之后还要求 bank 1 高段恰好是 `0x8C0000000..0xA00000000`。12 GiB 机器两条都不满足，用静态表，也就是我们那两个提交改的地方。平板的 ABL 实际给的 `ddr_size` 是多少没读过，真正的确认只能上机。
3. **内核参数行的长度**：12 GiB 的 `board.toml` 为了不超过 1001 字节的上限去掉了 `autoreset`。上游以后往这一行加参数就会超。任务 4 第 3 步量一次长度。
4. **Metal 0064 接在新的钉上**：上游把 Metal 组件换到了 `8c7f950`，补丁序列仍到 0063。0064 能不能在运行库源码上打上，要到构建载荷时才编。任务 3 第 4 步只能核对文件名和序列对得上。
5. **搬过来的提交说明里残留署名或本地才有的名字**：任务 6 第 1 步对三个检出各扫一遍。

---

### Task 1: 核心：12 GiB 内核窗口和本机工具

**Files:**
- Modify（`UniXNU/`）: `components.toml`、`scripts/unixnu/devicetree.py`、`patches/xnu-12377/native-4k-bootstrap-capacity.patch`、`profiles/os/macos-27.3-26C5035r/patches/xnu-12377/window-outside-memory-adoption.patch`、`docs/porting/device-tree.md`、`docs/reference/configuration.md` 和两篇的 `docs/zh/` 版本
- Modify: 子模块指针 `drivers/Adreno740` → `fd7a0ca4`、`drivers/DarwinBoot` → `bdb6ff71`
- Create: `local-tools/tests/test_*.py`（6 个随 `29e63b4` 来）、`local-tools/` 下其余本机工具和测试
- Test: `local-tools/tests/`

**Interfaces:**
- Produces: `board.toml` 的 `owned_memory_floor`、`owned_memory_outside_ranges`、`owned_memory_outside_reserved` 由 `scripts/unixnu/devicetree.py` 接受（任务 4 依赖）；`local-tools/` 的镜像工具（文末的构建和上机依赖）。

- [ ] **Step 1: 确认起点**

Run: `git -C UniXNU status --short --branch`
Expected: `## main...upstream/main`，没有改动。

- [ ] **Step 2: 搬 12 GiB 的提交**

Run: `git -C UniXNU cherry-pick -n 29e63b4`，再 `git -C UniXNU submodule update drivers/Adreno740 drivers/DarwinBoot`
Expected: 没有冲突（已在临时索引里试过文件部分）；`git -C UniXNU submodule status drivers/Adreno740 drivers/DarwinBoot` 两行开头是 `fd7a0ca4`、`bdb6ff71`，前面没有 `+` 或 `-`。

- [ ] **Step 3: 跑随提交来的测试**

Run: `cd UniXNU && python3 -I -B -m unittest discover -s local-tools/tests -v`
Expected: 6 个测试文件全部通过，末行 `OK`。

- [ ] **Step 4: 提交**

用 Global Constraints 里的办法生成说明并提交，文件就是 `git -C UniXNU diff --cached --name-only` 列出的那 16 项。

- [ ] **Step 5: 搬 `--auto-login` 的文档行**

Run: `git -C UniXNU cherry-pick -n c0f8627`，然后 `cd UniXNU/docs && npm run build`
Expected: 没有冲突；`build complete`，没有断链报错。按同样办法提交 `docs/porting/macos.md`、`docs/zh/porting/macos.md`。

- [ ] **Step 6: 搬其余本机工具**

`29e63b4` 之后到归档分支末尾，`local-tools/` 的改动分散在 6 个提交里（其中 3 个是记录提交顺带改的），合成一个提交搬：

Run: `git -C UniXNU diff 29e63b4 origin/local/on-main-20261117 -- local-tools | git -C UniXNU apply --index`
Expected: 没有输出。上游在归档基点之后没有改过 `local-tools/`，所以不会冲突。

- [ ] **Step 7: 跑全部本机工具测试**

Run: `cd UniXNU && python3 -I -B -m unittest discover -s local-tools/tests -v && python3 -I -B local-tools/test_make_bootimg_v0_template.py && python3 -I -B local-tools/test_record_build_provenance.py`
Expected: 都是 `OK`。

- [ ] **Step 8: 提交**

说明：`local-tools: test image, flashing and inspection tools of the 12 GiB unit`，正文一句话列出包含的工具。文件逐个列出（`git -C UniXNU diff --cached --name-only`）。

### Task 2: 核心：回归检查

**Files:**
- Test: `UniXNU/tests/build`、`tests/macos`、`tests/terminal`、`scripts/check-unixnu.py`、`scripts/unixnu/test_boot_template.py`

- [ ] **Step 1: 跑核心的主机测试**

Run（关沙箱）: `cd UniXNU && for d in build macos terminal; do python3 -B -m unittest discover -s tests/$d; done; python3 -B scripts/unixnu/test_boot_template.py; python3 -B scripts/check-unixnu.py`
Expected: 和搬之前一样：43、41、45 个测试通过（terminal 跳过 1 个），后两个 `OK` / `PASS`。

### Task 3: 核心：Metal 修复 0064 接到上游新的钉上

**Files:**
- Modify（子模块 `UniXNU/drivers/AdrenoMetal`）: 新增 `bridge/patches/0064-copies-leave-unreachable-pages-alone.patch`，改 `README.md`
- Modify（`UniXNU/`）: `scripts/build-adreno-metal-bridge.py`（补丁列表末尾加 0064）、子模块指针 `drivers/AdrenoMetal`

- [ ] **Step 1: 先查上游有没有同样的修复**

Run: `git -C UniXNU/drivers/AdrenoMetal fetch --all`，再 `git -C UniXNU/drivers/AdrenoMetal log --all --oneline -S'unreachable' -- bridge/patches` 和 `gh search prs --owner UniXNU 'copied buffer'`、`gh search prs --owner CrossDarwin 'copied buffer'`
Expected: 没有等价的修复。查到了就停下，改用上游的，把出处记进 `HANDOFF.md`，本任务其余步骤不做。

- [ ] **Step 2: 在子模块里把修复放到新的钉上**

Run: `git -C UniXNU/drivers/AdrenoMetal switch -c local/copy-in-fix 8c7f9502`，再 `git -C UniXNU/drivers/AdrenoMetal cherry-pick -n 685f37cf`
Expected: 补丁文件是新增的，不会冲突；`README.md` 冲突时保留上游的内容，把这次修复的那 6 行接在对应小节后面。按 Global Constraints 的办法提交。

- [ ] **Step 3: 核心里选上 0064**

Run: `git -C UniXNU cherry-pick -n 471172b`
Expected: `scripts/build-adreno-metal-bridge.py` 干净打上；子模块指针冲突（两边都改了），用 `git -C UniXNU add drivers/AdrenoMetal` 取第 2 步新提交的那个。

- [ ] **Step 4: 核对序列和文件对得上**

Run: `cd UniXNU && python3 - <<'PY'
import pathlib, re
names = re.findall(r"'(\d{4}-[^']+\.patch)'", pathlib.Path('scripts/build-adreno-metal-bridge.py').read_text())
missing = [n for n in names if not (pathlib.Path('drivers/AdrenoMetal/bridge/patches') / n).is_file()]
print(len(names), 'patches listed; missing:', missing)
assert names[-1] == '0064-copies-leave-unreachable-pages-alone.patch' and not missing
PY`
Expected: `missing: []`，不报断言错误。

- [ ] **Step 5: 提交**

核心里提交 `scripts/build-adreno-metal-bridge.py` 和 `drivers/AdrenoMetal`，说明取自 `471172b`。

### Task 4: 设备：12 GiB 的 board.toml 和 Wi-Fi 日志导出

**Files:**
- Modify（`UniXNU-sheng/`）: `board.toml`
- Create: `package/WifiLogExport.h`、`package/tests/wifi_log_export_host.c`、`scripts/check-wifi-log-export-host.py`
- Modify: `package/BootDiagExport.c`
- 不改：`.gitmodules` 和 `drivers/Ath12kWifi`。Wi-Fi 模块用上游钉的 `f087c7d`：fork 的 `f677aa4` 比它只多几条扫描日志（`src/nw_cfg80211_control.c`、`src/nw_mainline.c` 共 30 行），功能相同。

**Interfaces:**
- Consumes: 任务 1 的 `devicetree.py`（`owned_memory_floor` 等键）。

- [ ] **Step 1: 搬 12 GiB 的板级设置**

Run: `git -C UniXNU-sheng cherry-pick -n 8ca560d`
Expected: 没有冲突，只改 `board.toml`。

- [ ] **Step 2: 配置能解析，窗口是 9 GiB**

Run（关沙箱）: `cd UniXNU && ./unixnu status --json --os macos-27 > /Volumes/UniXNUBuild/unixnu-out/status-replay.json`，再用 Python 读出 `board` 里 `owned_memory_size`、`owned_memory_floor`、`owned_memory_outside_ranges` 三个值和 `patch_order` 的长度
Expected: 退出码 0；三个值是 `0x240000000`、`0x8C0000000`、`16`。记下补丁数（搬之前是 155）。这个文件里有芯片号，不要拷进仓库或贴进文档。

- [ ] **Step 3: 量内核参数行**

Run: 从同一个 JSON 里取 macOS 载荷的 `kernel_args`，用空格连起来量字节数
Expected: 不超过 1001。超了就停下，记进 `HANDOFF.md`。

- [ ] **Step 4: 提交 `board.toml`**

- [ ] **Step 5: 搬 Wi-Fi 日志导出，先看检查失败再看它通过**

Run: `python3 UniXNU-sheng/scripts/check-wifi-log-export-host.py`（搬之前）
Expected: 文件不存在。
Run: `git -C UniXNU-sheng cherry-pick -n a28b056`，再 `python3 UniXNU-sheng/scripts/check-wifi-log-export-host.py`
Expected: 没有冲突；检查通过。

- [ ] **Step 6: 提交**

提交这 4 个文件。说明取自 `a28b056`，末尾加一行 `Open upstream as UniXNU-sheng#130.`

### Task 5: 固件：12 GiB 的内存表

**Files:**
- Modify（`uefi-sheng/`，分支 `sheng`）: `Platforms/Xiaomi/shengPkg/Library/MemoryMapLib/MemoryMapLib.c`

- [ ] **Step 1: 确认子模块下载完了**

Run: `git -C uefi-sheng submodule status --recursive | grep -c '^[-+]'`
Expected: `0`。不是 0 就先 `git -C uefi-sheng submodule update --init --recursive`。

- [ ] **Step 2: 依次搬两个提交**

Run: `git -C uefi-sheng cherry-pick -n 5dfcc572`，提交；`git -C uefi-sheng cherry-pick -n 20331338`，提交
Expected: 都没有冲突（按这个顺序在临时索引里试过）。

- [ ] **Step 3: 读上游按 ABL 修正内存表的那段，确认 12 GiB 的布局会让它直接返回**

读 `MemoryMapLib.c` 里设置 `HasHighBank` 的函数（上游 `ac0466db` 加的）。要确认的是：搬完两个提交之后，`ddr_size` 不是 8 时函数仍然在写入任何修正之前返回（`mPreparedCount` 保持 0），而且两个提交改的静态表项没有被这个函数之外的新代码覆盖。
Expected: 是。不是的话停下：这要重新设计 12 GiB 的表怎么接到按 ABL 推导的做法上，先和用户定方案。

- [ ] **Step 4: 构建固件**

Run（关沙箱）: `cd UniXNU && ./unixnu build package firmware --os macos-27`
Expected: 退出码 0；`uefi-sheng/Build/shengPkg/DEBUG_CLANGPDB/FV/SILICIUM_UEFI.fd` 是 3145728 字节。上游新加的工具链预检（#300）不过时，照 `UniXNU/docs/porting/uefi-firmware.md` 装 `llvm@22`、`lld@22` 并设 `clang_bin`，装之前先问用户。

### Task 6: 收尾检查和记录

**Files:**
- Modify（本仓库）: `HANDOFF.md`

- [ ] **Step 1: 扫提交说明**

Run: 对 `UniXNU`、`UniXNU-sheng`（`upstream/main..main`）和 `uefi-sheng`（`upstream/sheng..sheng`）各跑 `git log --format='%an <%ae>%n%B' <范围> | grep -i -c -E 'co-authored|claude|anthropic'`
Expected: 三个都是 `0`；作者都是用户。

- [ ] **Step 2: 设备仓库的记录检查和主机检查**

Run: `cd UniXNU && python3 scripts/porting-record.py check --device ../UniXNU-sheng --base upstream/main`，再跑 `../UniXNU-sheng/scripts/` 下的 `check-sheng-sleep-host.py`、`check-wifi-scan-host.py`、`check-wifi-scan-result-host.py`、`check-wifi-scan-policy-host.py`、`check-wifi-association.py`
Expected: 记录检查通过。主机检查的结果和在干净的 `upstream/main` 上跑的一样（先 `git stash` 不行，工作区有策略文件；在 `git worktree add ../sheng-base upstream/main` 里跑对照，跑完删掉这个工作树）。

- [ ] **Step 3: 在主机上先验一遍根卷策略**

Run: `cd UniXNU && python3 - <<'PY'
import sys, tomllib, pathlib
sys.path.insert(0, 'scripts')
from unixnu import root_policies
profile = tomllib.loads(pathlib.Path('profiles/os/macos-27.3-26C5035r/profile.toml').read_text())
root = profile['root']
base = pathlib.Path('../UniXNU-sheng/scripts/policies/macos-27.3-26C5035r')
keys = set()
for name in ('OS', 'SystemOS', 'App'):
    files = root_policies.validate(base / name, root[name.lower() + '_image_sha256'], root[name.lower() + '_volume_uuid'])
    keys.add(files['trusted-key.bin'])
print('windows valid; one owner key:', len(keys) == 1)
PY`
Expected: `windows valid; one owner key: True`。profile 文件名或 `[root]` 的键名对不上时，以 `scripts/unixnu/root_policies.py` 的 `prepare()` 实际读的为准改这段脚本。报 `do not match` 就停下记进 `HANDOFF.md`：那说明平板上的系统盘和上游现在的镜像记录对不上，要和用户定是重做策略还是重刷系统盘。

- [ ] **Step 4: 更新 `HANDOFF.md` 并提交**

"现在的状态"改成已重放；"检出"表填三个检出的新提交和各自比上游多几个；"本机这一层还剩什么"里搬完的行删掉或改成"已在 main 上（提交号）"；"记录"加一条，写清每个任务跑了什么、结果是什么、哪些没上机。在本仓库提交 `HANDOFF.md` 和本计划（勾上做完的步骤）。

---

## 这份计划之后（要用户在场，不在本计划内）

1. 构建内核和载荷：`./unixnu build kernel payload --os macos-27 --data-ramdisk <归档的 data.dbr>`，约 15 分钟。第一次会挂载系统镜像，之前的做法是用户在自己的终端里跑。
2. 用 `local-tools/make-bootimg-v4.py` 和 `make-payload-variant.py` 打测试镜像，用户同意后 `fastboot boot` 只从内存启动，对照 cd17 的上机结果。
