# 触控屏手写笔帧过滤与基线重建 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 触控屏不再被手写笔扫描帧（`data_type == 0x1d`）毒化基线；合盖期间不喂帧、开盖重建基线；基线一旦失锁能在约 0.5 s 内自己重建。

**Architecture:** 协议层（`ShengNovatekTouch/NvtProtocol`）把帧头窥视窗口从 32 字节扩到 64 字节并给出 `data_type` 读取函数；触控核心（`NvtTouchCore`）加"保留计数器的重建"和"连续 60 帧异常就重建"的自愈；设备仓库的 `TouchProbe.cpp` 在窥视后丢掉手写笔帧、合盖时不读不喂、开盖时重建，`TouchLid.h` 给出合盖喂帧的纯函数状态机，`TouchDiagExport.h` 在 `kern.unixnu_touch_diag` 里多一行计数。

**Tech Stack:** C11（`ShengNovatekTouch`、`TouchLid.h`、`TouchDiagExport.h`，主机和内核共用）、C++17（`TouchProbe.cpp`）、Python 3 标准库检查脚本；主机测试带 ASan/UBSan。

**Spec:** `docs/issues/2026-11-19-unlocated-root-causes.md` 第 2 条"统一修复方案"（4carbon 的定位与方案）。参考实现：`ianchb/xiaomi-sheng-thp`（Apache-2.0）`src/xiaomi_sheng_thp.cpp:1442`（`frame[kTransportLength + 0x38] == 0x1d` 时只调 `feedNoTouch()`，不进手指基线）、`src/nvt_stylus.cpp:14-27`（手写笔帧布局）。

## Global Constraints

- 代码在 `UniXNU-sheng/drivers/ShengNovatekTouch/`（子模块，本地 `main`，已对齐上游 `origin/main` `4d6133c`；旧的本地 `0b392ed` 留在分支 `local/pre-upstream-0b392ed`）和 `UniXNU-sheng/package/`（本地 `main`）。计划和交接文档在工作区仓库。
- 提交：用 git 配置里用户自己的身份；**说明里不写任何 AI 署名**；英文 `type(scope): subject`；逐个列出文件 `git add <file>…`；不 `--amend`；不推送。`UniXNU-sheng` 的 `scripts/policies/macos-27.3-26C5035r/` 下 9 个改过的文件和未跟踪的 `drivers/Ath12kWifi` 绝不 stage。`git commit` 要关沙箱跑。
- 定值：手写笔帧 `frame[NVT_THP_HEADER_LEN + 0x38] == 0x1d`；窥视窗口 `NVT_THP_PEEK_LEN 64`；自愈阈值 `|delta| >= 1000`，负向节点 `>= 300` 个或任意方向节点 `>= 960` 个（面板 40%），或 12 个槽位全被占，连续 `60` 帧（0.5 s @ 120 Hz）才重建；重建后按原样采 `NVT_STARTUP_FRAMES`（72）帧中位数。
- 不发 4carbon 方案里的 `nvt_set_custom_cmd(c, 0x04, 0)`（"关手写笔扫描"）：查过 `xiaomi-sheng-thp` 与可得的 NT36532E Linux 驱动，没有任何来源说明 `0x04` 命令的含义；往触控固件发未经证实的命令风险大于收益，过滤已足以挡住手写笔帧。记进 `HANDOFF.md`。
- 合盖停喂和开盖重建只在 macOS（`XNU_TARGET_OS_OSX`，与现有合盖闸门同一范围）且 `native_keyboard_lid_closed` 存在时生效；手写笔帧过滤和自愈两个系统都生效。
- `IOLog` 的格式串必须是字面量（`scripts/check-log-formats.py`）。
- 说"通过"之前当回合跑过命令；主机测试、单独编译、完整构建、上机分开写，没上机写 "Not run on hardware"。

## Review Focus

1. 自愈误判：手掌整个压在屏上、十指同时按住 3 秒，都不能触发重建。→ Task 2 测试 `palm and ten fingers never rebuild`。
2. 自愈触发的那一帧必须返回 0（不是 -1），否则 `TouchProbe` 不会发抬起，12 个假触点留在系统里。→ Task 2 测试 `poisoned reference rebuilds and lifts`。
3. 异常必须连续：59 帧异常、1 帧正常、再 59 帧异常不重建。→ Task 2 测试 `abnormal frames must be consecutive`。
4. 合盖再开盖要先抬起一次（盖着时第一帧），开盖后第一帧重建，再合盖还会再抬起。→ Task 3 测试 `lid feed: close lifts once, open rebuilds once`。
5. 重建不清零计数器（`frames_by_type`、`ends`、`reference_frames` 等是长期诊断）。→ Task 2 测试 `rebuild keeps the counters`。

---

### Task 1: 协议层读出 `data_type`

**Files:**
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch/NvtProtocol.h`（`NVT_THP_PEEK_LEN` 一节）
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch/NvtProtocol.c`（`nvt_peek_type` 旁边）
- Test: `UniXNU-sheng/drivers/ShengNovatekTouch/Test/nvt-protocol.c`（第 3 节 "peek" 块）

**Interfaces:**
- Produces（`NvtProtocol.h`）：
  ```c
  #define NVT_THP_PEEK_LEN 64            // was 32: the window now reaches the payload's data type at +0x38
  #define NVT_THP_DATA_TYPE 0x38         // payload byte: what the frame carries
  #define NVT_DATA_TYPE_STYLUS 0x1d      // a stylus scan: no mutual-capacitance matrix at NVT_THP_MATRIX_OFFSET
  unsigned nvt_peek_data_type(const uint8_t *hdr);     // hdr[NVT_THP_DATA_TYPE]
  unsigned nvt_frame_data_type(const uint8_t *frame);  // frame[NVT_THP_HEADER_LEN + NVT_THP_DATA_TYPE]
  ```

- [ ] **Step 1: 写失败的测试**：在 `nvt-protocol.c` 第 3 节，构造帧时加 `frame[NVT_THP_HEADER_LEN+0x38]=0x1d;`（放在 `memcpy(mem+…)` 之前），然后断言：
  ```c
  assert(NVT_THP_PEEK_LEN>=NVT_THP_DATA_TYPE+1);
  assert(nvt_frame_data_type(got)==NVT_DATA_TYPE_STYLUS);
  // peek 块内
  assert(nvt_peek_data_type(pk)==0x1d);
  ```
  并在 peek 块后再测一帧普通帧：`frame[NVT_THP_HEADER_LEN+0x38]=0x00` 写回模型，重新 peek，`nvt_peek_data_type(pk)==0`。
- [ ] **Step 2: 跑测试确认失败**：`cd UniXNU-sheng && python3 scripts/check-touch-host.py`，预期编译失败（`nvt_peek_data_type` 未声明）。
- [ ] **Step 3: 实现**：改 `NVT_THP_PEEK_LEN` 和头文件注释（窗口为什么是 64：要读到 `+0x38`），在 `NvtProtocol.c` 加两个一行函数。`nvt_peek_frame_header` 不用改（按 `NVT_THP_PEEK_LEN` 读）。
- [ ] **Step 4: 跑测试确认通过**：`python3 scripts/check-touch-host.py`，预期 `nvt-protocol: PASS …`、`touch-core: …`、末行 `PASS: touch host tests (register/chip models only)`。
- [ ] **Step 5: 提交（子模块）**：
  ```bash
  git -C drivers/ShengNovatekTouch add NvtProtocol.h NvtProtocol.c Test/nvt-protocol.c
  git -C drivers/ShengNovatekTouch commit -m "feat(touch): read the frame's data type in a 64-byte header peek"
  ```

### Task 2: 触控核心的重建与自愈

**Files:**
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch/NvtTouchCore.h`
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch/NvtTouchCore.c`（`nvt_touch_reset` 旁边、`nvt_touch_process` 里算完 `delta` 之后）
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch/README.md`（一段话说明手写笔帧由调用方丢弃、重建与自愈）
- Test: `UniXNU-sheng/drivers/ShengNovatekTouch/Test/touch-core.c`

**Interfaces:**
- Consumes: 无。
- Produces（`NvtTouchCore.h`）：
  ```c
  #define NVT_HEAL_DELTA 1000           // |delta| a node needs to count as off the reference
  #define NVT_HEAL_NEGATIVE_NODES 300   // nodes below -NVT_HEAL_DELTA: touches only raise nodes
  #define NVT_HEAL_NODES 960            // nodes beyond NVT_HEAL_DELTA either way: 40% of the panel, more than any hand
  #define NVT_HEAL_FRAMES 60            // consecutive abnormal frames (0.5 s at 120 Hz) before the reference is rebuilt
  enum {NVT_REBUILD_LID, NVT_REBUILD_HEAL, NVT_REBUILD_KINDS};
  // struct nvt_touch_core 新字段（放在 reference_frames 之后）：
  //   unsigned long rebuilds[NVT_REBUILD_KINDS];  // reference rebuilds: after the lid opened, after an abnormal reference
  //   unsigned abnormal_frames;                   // consecutive abnormal frames so far
  // Forget the reference and every finger, keep the counters; the next NVT_STARTUP_FRAMES frames form a new reference.
  void nvt_touch_rebuild(struct nvt_touch_core *core, unsigned reason);
  ```
- 异常帧的判定（在 `nvt_touch_process` 里，`delta` 算完、打标签之前）：`neg = delta <= -NVT_HEAL_DELTA 的节点数`，`far = |delta| >= NVT_HEAL_DELTA 的节点数`，`full = 进这一帧时 NVT_SLOTS 个槽位都 active`；`neg >= NVT_HEAL_NEGATIVE_NODES || far >= NVT_HEAL_NODES || full` 时 `++abnormal_frames`，否则清零。`abnormal_frames >= NVT_HEAL_FRAMES` 时调 `nvt_touch_rebuild(core, NVT_REBUILD_HEAL)` 并 **返回 0**（这一帧所有触点抬起）。
- `nvt_touch_rebuild`：`have_reference = 0`、`startup_count = 0`、`quiet_frames = 0`、`abnormal_frames = 0`、`memset(slots)`、`++rebuilds[reason]`（`reason >= NVT_REBUILD_KINDS` 时不计数）；其余计数器不动。

- [ ] **Step 1: 写失败的测试**（`touch-core.c` 里新增函数，`main` 末尾调用）：
  - `poisoned_reference_rebuilds_and_lifts()`：`settle()`；把 `core.reference[0..1947]` 设为 `0`（现象 A 的毒化基线：前 1,948 个节点被拉到 0）；之后每帧喂 `base_frame(f,2)`：第 1..59 帧 `feed` 返回 `>= 0` 且 `core.rebuilds[NVT_REBUILD_HEAL]==0`；第 60 帧返回 `0` 且 `rebuilds[NVT_REBUILD_HEAL]==1`、`!core.have_reference`、所有槽位 `!active`；接着 72 帧返回 `-1`；再一帧返回 `0`，且 `abs(core.reference[i]-(5000+(i%7)*3))<=2` 对所有节点成立。
  - `reference_above_panel_rebuilds()`：`settle()`；`core.reference[0..399] = 15000`；喂 60 帧 `base_frame` 后 `rebuilds[NVT_REBUILD_HEAL]==1`。（注意：这 400 个节点的负差值不会产生触点，`touching==0` 时基线会按 1/32 跟随，-10000 的差值 60 帧内仍远低于 -1000，断言照样成立；实现者算一下确认。）
  - `abnormal_frames_must_be_consecutive()`：`settle()`；毒化同上，喂 59 帧；把 `core.reference` 恢复成 `settle()` 后的拷贝喂 1 帧正常帧（`abnormal_frames==0`）；再毒化喂 59 帧；`rebuilds[NVT_REBUILD_HEAL]==0`。
  - `palm_and_ten_fingers_never_rebuild()`：`settle()`；360 帧（3 s）每帧 `base_frame` 加 `blob(f,20,30,3000,4.0)`（手掌：面积 ≥ 60 节点）；再 `settle()`，360 帧每帧 10 个 `blob(…,900,1.3)`，行 8/30、列 6/18/30/42/54 各一；两段结束后 `rebuilds[NVT_REBUILD_HEAL]==0`。
  - `rebuild_keeps_the_counters()`：`settle()`，喂若干帧使 `frames_by_type[1]>0`；记下 `frames_by_type[1]`、`reference_frames`；`nvt_touch_rebuild(&core,NVT_REBUILD_LID)`；断言 `!core.have_reference`、`rebuilds[NVT_REBUILD_LID]==1`、两个计数器不变；喂 72 帧 `base_frame` 都返回 `-1`，第 73 帧返回 `0`；再用 `base_frame` 加 1000（整体抬高）重建一次，72 帧后 `reference` 约为 6000+`(i%7)*3`（±2）。
- [ ] **Step 2: 跑测试确认失败**：`python3 scripts/check-touch-host.py`，预期编译失败（`NVT_REBUILD_HEAL` 未定义）。
- [ ] **Step 3: 实现** `NvtTouchCore.h` 的常量、字段、注释和 `nvt_touch_rebuild`，以及 `nvt_touch_process` 里的判定。判定只在 `have_reference` 之后的帧上做（启动采集阶段不判）。`README.md` 加一段：调用方丢弃手写笔帧（`data_type 0x1d`），合盖后重建基线，连续 60 帧异常（大面积偏离或 12 个槽位全满）时自动重建。
- [ ] **Step 4: 跑测试确认通过**：`python3 scripts/check-touch-host.py`，预期末行 `PASS: touch host tests (register/chip models only)`，`touch-core` 一行没有 assert 失败。
- [ ] **Step 5: 提交（子模块）**：
  ```bash
  git -C drivers/ShengNovatekTouch add NvtTouchCore.h NvtTouchCore.c Test/touch-core.c README.md
  git -C drivers/ShengNovatekTouch commit -m "fix(touch): rebuild the reference after the lid opens or once it stays far off the panel"
  ```

### Task 3: 合盖喂帧状态机与诊断文本

**Files:**
- Modify: `UniXNU-sheng/package/TouchLid.h`
- Modify: `UniXNU-sheng/package/TouchDiagExport.h`
- Test: `UniXNU-sheng/package/tests/touch_lid_host.c`、`UniXNU-sheng/package/tests/touch_diag_export_host.c`

**Interfaces:**
- Produces（`TouchLid.h`，现有 `touch_lid_gate` 不动，它照旧守着 `publish()`）：
  ```c
  enum touch_lid_feed_action {TouchLidFeed, TouchLidLift, TouchLidSkip, TouchLidRebuild};
  struct touch_lid_feed {bool lifted;};
  #define TOUCH_LID_FEED_INIT {false}
  // One new touch frame, before it is read in full. Closed: the first frame lifts every contact (TouchLidLift: publish no contacts,
  // do not read or process it), later ones are skipped. The first frame after opening rebuilds the reference (TouchLidRebuild:
  // nvt_touch_rebuild, then process it); later ones are fed.
  static inline enum touch_lid_feed_action touch_lid_feed_step(struct touch_lid_feed *feed, bool closed);
  ```
- Produces（`TouchDiagExport.h`）：`struct sheng_touch_snapshot` 在 `peak_overflows` 之后加 `uint32_t rebuilds_lid, rebuilds_heal, abnormal_frames, stylus_frames, lid_skipped;`；`sheng_touch_diag_text` 在 "touch ends" 行之后输出一行：
  `touch rebuilds lid=<rebuilds_lid> heal=<rebuilds_heal> abnormal=<abnormal_frames> stylus=<stylus_frames> lid-skipped=<lid_skipped>`

- [ ] **Step 1: 写失败的测试**：
  - `touch_lid_host.c` 新增 `lid_feed_close_lifts_once_open_rebuilds_once()`：开着 3 帧 `TouchLidFeed`；合上：`TouchLidLift`，再 50 帧 `TouchLidSkip`；打开：`TouchLidRebuild`，再 3 帧 `TouchLidFeed`；再合上：`TouchLidLift`。另加 `lid_feed_closed_at_first_frame()`：第一帧就合着返回 `TouchLidLift`，打开后第一帧 `TouchLidRebuild`。
  - `touch_diag_export_host.c`：给 snapshot 填 `rebuilds_lid=2 rebuilds_heal=1 abnormal_frames=17 stylus_frames=345 lid_skipped=6789`，断言 `!strcmp(line("touch rebuilds "), "touch rebuilds lid=2 heal=1 abnormal=17 stylus=345 lid-skipped=6789")`；"Every node at its widest still fits" 那一段照样通过。
- [ ] **Step 2: 跑测试确认失败**：`python3 scripts/check-touch-lid-host.py`、`python3 scripts/check-touch-diag-export-host.py`，预期编译失败。
- [ ] **Step 3: 实现** `touch_lid_feed_step`（打开且 `lifted` 时 `lifted=false` 返回 `TouchLidRebuild`）和诊断行；更新两个头文件顶部的说明注释。
- [ ] **Step 4: 跑测试确认通过**：两个脚本分别以 `PASS: touch lid gate host tests (model only)`、`PASS: touch diag export host tests` 结尾。
- [ ] **Step 5: 提交（设备仓库）**：
  ```bash
  git add package/TouchLid.h package/TouchDiagExport.h package/tests/touch_lid_host.c package/tests/touch_diag_export_host.c
  git commit -m "feat(touch): add the lid feed steps and the rebuild counters to the touch diagnostics"
  ```

### Task 4: 接进 `TouchProbe.cpp`、更新子模块指针和移植记录

**Files:**
- Modify: `UniXNU-sheng/package/TouchProbe.cpp`（计数器声明在 `native_touch_cost` 附近；帧循环 `nvt_peek_type` 之后、`nvt_touch_process` 前后；`takeDiagSnapshot`）
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch`（子模块指针）
- Modify: `UniXNU-sheng/porting.toml`（`input` 区：`findings` 里更新 Novatek 源码钉的那一条，加一条 `host` 证据）

**Interfaces:**
- Consumes: Task 1 的 `nvt_peek_data_type`、`nvt_frame_data_type`、`NVT_DATA_TYPE_STYLUS`；Task 2 的 `nvt_touch_rebuild`、`NVT_REBUILD_LID`、`NVT_REBUILD_HEAL`、`core->rebuilds[]`、`core->abnormal_frames`；Task 3 的 `touch_lid_feed_step`、`TOUCH_LID_FEED_INIT` 和 snapshot 新字段。
- Produces: `extern "C" {volatile uint32_t native_touch_filter[4];}`——`[0]` 丢掉的手写笔帧、`[1]` 开盖重建次数、`[2]` 自愈重建次数、`[3]` 合盖时跳过的帧。

- [ ] **Step 1: 手写笔帧**：窥视合法、计数器是新的、`peekType` 是 2 或 4 之后，`nvt_peek_data_type(pk) == NVT_DATA_TYPE_STYLUS` 时 `lastCounter = nvt_peek_counter(pk)`、`++native_touch_filter[0]`、`break`（不读整帧）；整帧读完、`type` 检查之后再查一次 `nvt_frame_data_type(s->frame)`，同样处理。
- [ ] **Step 2: 合盖喂帧**（`#if defined(XNU_TARGET_OS_OSX) && XNU_TARGET_OS_OSX` 且 `&native_keyboard_lid_closed`）：在读整帧之前调 `touch_lid_feed_step(&lidFeed, closed)`：`TouchLidLift` → `lastCounter = counter`，`publish(0, out)`（经现有闸门变成一次抬起），`native_touch_contacts = 0`，`++native_touch_filter[3]`，`break`；`TouchLidSkip` → `lastCounter = counter`，`++native_touch_filter[3]`，`break`；`TouchLidRebuild` → `nvt_touch_rebuild(s->core, NVT_REBUILD_LID)`、`++native_touch_filter[1]`、打一行日志，然后照常读帧处理；`TouchLidFeed` → 照常。`lidFeed` 是线程循环前的局部变量 `touch_lid_feed lidFeed = TOUCH_LID_FEED_INIT;`。合盖时不更新 `lastContact`，3 秒后现有逻辑自动发 doze 命令。
- [ ] **Step 3: 自愈**：`nvt_touch_process` 前记 `heal = s->core->rebuilds[NVT_REBUILD_HEAL]`，之后若变大：`native_touch_filter[2] = …`、打一行日志。`n == 0` 本来就会走 `publish(0, out)`，不用另加抬起。
- [ ] **Step 4: 日志**（两处都是字面量格式串）：
  `IOLog("sheng touch: reference rebuilt after the lid opened (lid %u, heal %u, stylus frames %u)\n", …)`、
  `IOLog("sheng touch: reference rebuilt, %u frames far off the panel (lid %u, heal %u, stylus frames %u)\n", NVT_HEAL_FRAMES, …)`。
- [ ] **Step 5: 诊断快照**：`takeDiagSnapshot` 填 snapshot 新字段（`rebuilds_*` 和 `abnormal_frames` 取自 core，`stylus_frames`、`lid_skipped` 取自 `native_touch_filter[0]`、`[3]`）。
- [ ] **Step 6: 子模块指针和移植记录**：`git add drivers/ShengNovatekTouch`；`porting.toml` `input` 区把 "The Novatek source pin is 0b392ed…" 那句改成新的子模块提交，并写明：帧头窥视 64 字节，`data_type 0x1d` 的手写笔帧不进触控核心；合盖时不读不喂，开盖第一帧重建基线；连续 60 帧异常自动重建；`kern.unixnu_touch_diag` 多 `touch rebuilds` 一行。加一条 `kind = "host"`、`command = "python3 scripts/check-touch-host.py && python3 scripts/check-touch-lid-host.py && python3 scripts/check-touch-diag-export-host.py"` 的证据，`revision` 填 Task 4 提交前的设备仓库 HEAD（提交后若要精确可在 HANDOFF 里补）。
- [ ] **Step 7: 验证**：
  - `python3 scripts/check-touch-host.py`、`check-touch-lid-host.py`、`check-touch-diag-export-host.py`、`check-log-formats.py` 全部 PASS；
  - `cd ../UniXNU && python3 scripts/porting-record.py check ../UniXNU-sheng`（或该脚本的实际用法）通过；
  - 构建盘挂着时：`python3 local-tools/kernel-compile-check.py ../UniXNU-sheng/package/TouchProbe.cpp --tree <输出目录>/tree`（`--tree` 用 `./unixnu status --json` 给的输出目录下的树，`-I` 补 `../UniXNU-sheng/drivers/ShengNovatekTouch` 等它要的头文件目录）`rc 0`。编不了就如实写，以完整构建为准。
- [ ] **Step 8: 提交（设备仓库）**：
  ```bash
  git add package/TouchProbe.cpp drivers/ShengNovatekTouch porting.toml
  git commit -m "fix(touch): drop stylus frames, rest the touch core while the lid is closed and rebuild its reference"
  ```

### Task 5: 构建镜像并更新交接文档

- [ ] 挂构建盘（`hdiutil attach /Volumes/12873/UniXNU-build.sparsebundle`，关沙箱），`scripts/check-env.sh`。
- [ ] 在 `UniXNU/` 下 `./unixnu build kernel payload --os macos-27 --data-ramdisk <output>/runtime/data.dbr`，日志存 `UniXNU/out/build-logs/cd25-build.log`，退出码 0、warning/error 0 处；按 `cd24` 的做法记溯源、打 `s2` 镜像、`bootimg-contents.py --payload` 核对、`macho-string-section.py` 核对两条 `sheng touch: reference rebuilt` 在 `__TEXT,__cstring`。
- [ ] 更新 `HANDOFF.md`（"现在的状态"、问题记录第 2 条的状态、"等用户定的"第 11 项）和问题记录第 2 条：写明做了什么、没发 `0x04` 命令的原因、上机要看什么（`kern.unixnu_touch_diag` 的 `touch rebuilds` 行、`stylus` 计数涨不涨、开盖后 0.6 s 内触控恢复）。**Not run on hardware。** 提交工作区仓库。
