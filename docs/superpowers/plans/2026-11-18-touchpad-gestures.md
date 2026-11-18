# 四指切换手势 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 键盘壳触控板四指左右滑发 Control+→/←（切换空间和全屏应用），四指上滑发 Control+↑（调度中心），一次滑动只发一次。

**Architecture:** `Wn8030.c` 里加两个纯 C 函数：手势识别器（按触点数 ≥ 4 认出一次滑动，告诉调用方这份报告归不归手势、要不要发动作）和拼按键报告（在当时按着的键上加左 Control 和方向键）。`KeyboardCover.cpp` 在触控板报告进鼠标转换之前先过识别器：归手势的报告不让鼠标动（只把按钮放开），识别出动作就提交"按下""松开"两份键盘报告。只改 macOS 这一路（`NATIVE_COVER_POINTER`）。

**Tech Stack:** C11（`Wn8030.c`，主机和内核共用）、C++17（`KeyboardCover.cpp`，IOHIDFamily 接口）、Python 3 标准库的检查脚本；主机测试带 ASan/UBSan。

**Spec:** `docs/superpowers/specs/2026-11-18-touchpad-gestures-design.md`

## Global Constraints

- 代码在 `UniXNU-sheng/package/`（独立 git 仓库，本地 `main`），计划和交接文档在工作区仓库（本仓库）。
- 提交：用 git 配置里用户自己的身份；**说明里不写任何 AI 署名**（不加 `Co-Authored-By`、不加 "Generated with Claude Code"）；英文 `type(scope): subject`；逐个列出文件 `git add <file>…`，不用 `-A` / `.`；不 `--amend`；不推送。`UniXNU-sheng` 里的 `scripts/policies/macos-27.3-26C5035r/` 下 9 个改过的文件和未跟踪的 `drivers/Ath12kWifi` 绝不 stage。沙箱里写不了 `.git`，`git commit` 要关沙箱跑。
- 只改 `NATIVE_COVER_POINTER` 为 1（macOS）的路径；iPadOS 路径（触控板作为手指集合交给系统）行为不变，`check-keyboard-cover-host.py` 的 iPadOS 那一遍必须照样通过。
- 定值：手势触点数 `4`；横向阈值 `490` counts；往上阈值 `440` counts；"明显大于"是另一轴的 `2` 倍；两份报告间隔超过 `WN8030_POINTER_GAP_MS`（60 ms）算新的触摸；方向键用法 Right `0x4f`、Left `0x50`、Up `0x52`；左 Control 是修饰键字节的 bit 0（`0x01`）；键盘报告 9 字节 `[0]=5 [1]=修饰键 [2]=保留 [3..8]=6 个键位`；触控板报告 21 字节，`[1]` 按钮位（bit0 左键、bit1 右键），手指槽位 `2+6*f`（`[0]` bit0 按着、bit1 在范围内、bit2 置信；`[1]` 触点号；`[2..3]` X；`[4..5]` Y，经 `wn8030_touchpad_report` 处理后 Y 离用户越远越大），`[20]` 触点数。
- 方向：手指往左（X 变小）发 Control+→（`0x4f`），手指往右发 Control+←（`0x50`），手指往上（处理后的 Y 变大）发 Control+↑（`0x52`）；往下不发。
- `IOLog` 的格式串必须是字面量（`scripts/check-log-formats.py` 检查）。
- 说"通过"之前当回合跑过命令；主机测试、单独编译、完整构建、上机分开写，没上机写 "Not run on hardware"。

## Review Focus

1. 手势开始时鼠标左键还按着（单指按下后四指落下）：应当放开一次，不能留下一直按着的拖拽。→ Task 3 测试 `held click is released when a swipe starts`。
2. 连着两次滑动（中间手指全部离开）：每次各切一次。→ Task 1 测试 `two swipes switch twice`。
3. 三指（触点数 ≤ 3）还是照原样滚动，不被吞掉。→ Task 1 测试 `three fingers are not a swipe` 和 Task 3 测试 `three-finger scroll still scrolls`。
4. 动作发出后手指一根根离开（触点数 4→2→0）：中间不滚动、不移动光标。→ Task 1 测试 `lifting finger by finger stays in the swipe`。
5. 输入被关掉（合盖、折到背后）期间手势没结束，再开时：第一份报告隔了 60 ms 以上，按新的触摸处理，单指能正常移动光标。→ Task 1 测试 `a pause ends the swipe`。

---

### Task 1: 手势识别器

**Files:**
- Modify: `UniXNU-sheng/package/Wn8030.h`（在 `wn8030_pointer_report_at` 声明之后）
- Modify: `UniXNU-sheng/package/Wn8030.c`（文件末尾）
- Test: `UniXNU-sheng/package/tests/wn8030_host.c`

**Interfaces:**
- Produces（`Wn8030.h`）：
  ```c
  #define WN8030_GESTURE_CONTACTS 4u
  #define WN8030_GESTURE_X_COUNTS 490
  #define WN8030_GESTURE_UP_COUNTS 440
  enum wn8030_gesture_action {Wn8030GestureNone, Wn8030GestureNext, Wn8030GesturePrevious, Wn8030GestureMissionControl};
  struct wn8030_gesture {
      uint8_t active, fired, anchored, fingers;
      uint8_t ids[WN8030_TOUCHPAD_FINGERS];
      int32_t x0, y0;        /* 起点：本组触点的中心 */
      uint32_t at_ms;        /* 上一份报告的到达时间 */
      uint32_t wide;         /* 触点数大于 WN8030_TOUCHPAD_FINGERS 的报告数 */
      uint32_t swipes;       /* 发出的动作数 */
  };
  /* 返回 1：这份报告属于一次四指滑动，鼠标不能用它；0：交给鼠标。*action 得到这次要发的动作，一次滑动最多一次。 */
  int wn8030_gesture_report(struct wn8030_gesture *g, const uint8_t touchpad[WN8030_TOUCHPAD_REPORT], uint32_t now_ms,
                            enum wn8030_gesture_action *action);
  ```

规则（测试会钉住）：
- 每次调用先 `*action = Wn8030GestureNone`；触点数（`[20]`）大于 3 时 `++g->wide`。
- `active` 且 `now_ms - at_ms > WN8030_POINTER_GAP_MS`（无符号减法）：先结束（`active = 0`），再把这份报告当新报告处理。
- 不 `active` 时：触点数 ≥ 4 才开始（`active = 1, fired = 0`，用这份报告里按着的槽位定起点；没有按着的槽位就 `anchored = 0`，等下一份有手指的报告再定）；否则返回 0。
- `active` 时：触点数 ≥ 4 且按着的触点号（升序）和起点那组相同：位移 `dx = x - x0`、`dy = y - y0`；触点号不同就把当前位置当新起点。触点数为 0 但有手指按着（同一帧的后续报告）或者 1–3：不算位移。没有任何手指按着：结束（`active = 0`），这份也返回 1。
- 没 `fired` 时：`|dx| >= 490 && |dx| >= 2*|dy|` → `dx < 0` 发 `Next`、否则 `Previous`；`dy >= 440 && dy >= 2*|dx|` → `MissionControl`；发了就 `fired = 1, ++swipes`。
- `active` 期间（包括结束的那一份）每份都返回 1；每次更新 `at_ms`。

- [ ] **Step 1: 写会失败的测试**（`tests/wn8030_host.c`，在已有的指针测试之后，用一个本地辅助函数拼报告：`static void swipe_report(uint8_t r[21], uint8_t count, unsigned n, const uint16_t x[], const uint16_t y[], const uint8_t id[])`，槽位状态写 `7`，`r[0] = WN8030_TOUCHPAD_ID`）

  逐条断言（每条一个 `{}` 块，新的 `struct wn8030_gesture g = {0};`，时间从 1000 起每份加 13 ms）：
  - `three fingers are not a swipe`：触点数 3、三指往左移 1000 counts，每份 `wn8030_gesture_report(...) == 0` 且动作都是 `None`，`g.wide == 0`。
  - `left swipe sends Next once`：触点数 4（三个槽位按着，中心从 x=2000 每份 -50），位移到 -450 前动作都是 `None`、返回 1；到 -500 的那份动作是 `Next`；再往左 500 counts 都是 `None`；`g.swipes == 1`，`g.wide` 等于发过的份数。
  - `right swipe sends Previous`、`up swipe sends MissionControl`（Y 每份 +40，到 +440 时发）、`down swipe sends nothing`（Y -1000，全程 `None`）。
  - `diagonal needs one axis twice the other`：dx=-490、dy=+300 → `None`；继续到 dx=-700、dy=+300 → `Next`。
  - `continuation reports are ignored`：每两份触点数 4 的报告之间插一份触点数 0、槽位 0 按着、X=100 的报告：返回 1、`None`，并且 `Next` 恰好在和没有插入时同一个位移发出。
  - `lifting finger by finger stays in the swipe`：发出 `Next` 后，触点数 2（两指按着、继续移动 800）→ 返回 1、`None`；再一份没有手指按着、触点数 3 → 返回 1、`g.active == 0`；再一份触点数 1 单指 → 返回 0。
  - `two swipes switch twice`：一次完整的左滑加抬起，再一次左滑：两次各一个 `Next`，`g.swipes == 2`。
  - `a pause ends the swipe`：滑动进行中，下一份隔 61 ms、触点数 1 → 返回 0、`g.active == 0`。
  - `changed contact ids re-anchor`：滑动中触点号换了一组、中心跳了 1000 → `None`，之后从新位置再走 490 才发。

- [ ] **Step 2: 运行，确认失败**

  Run: `cd UniXNU-sheng && python3 -I scripts/check-wn8030-host.py`
  Expected: 编译失败，报 `wn8030_gesture_report` / `struct wn8030_gesture` 未声明。

- [ ] **Step 3: 在 `Wn8030.h` 加上 Interfaces 里的声明，在 `Wn8030.c` 实现 `wn8030_gesture_report`**

  中心按按着的槽位求平均（和 `wn8030_pointer_report_at` 一样把触点号升序排好再比较）。

- [ ] **Step 4: 运行，确认通过**

  Run: `cd UniXNU-sheng && python3 -I scripts/check-wn8030-host.py && python3 -I scripts/check-keyboard-cover-host.py`
  Expected: `PASS WN8030: <N> checks`（N 大于原来的 5222），两遍 `PASS keyboard HID`。

- [ ] **Step 5: 单独编译**

  Run: `cd UniXNU && python3 -I local-tools/kernel-compile-check.py ../UniXNU-sheng/package/Wn8030.c --tree /Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/tree --out "$TMPDIR/kcc"`
  Expected: `Wn8030.c: rc 0`（外置盘没挂上就先 `hdiutil attach /Volumes/12873/UniXNU-build.sparsebundle`）。

- [ ] **Step 6: 提交**

  ```bash
  cd UniXNU-sheng
  git add package/Wn8030.h package/Wn8030.c package/tests/wn8030_host.c
  git commit -m "feat(keyboard): recognize four-finger swipes on the cover's touchpad"
  ```

### Task 2: 拼快捷键报告

**Files:**
- Modify: `UniXNU-sheng/package/Wn8030.h`、`UniXNU-sheng/package/Wn8030.c`
- Test: `UniXNU-sheng/package/tests/wn8030_host.c`

**Interfaces:**
- Consumes: Task 1 的 `enum wn8030_gesture_action`。
- Produces:
  ```c
  /* 动作对应的键盘用法：Next 0x4f，Previous 0x50，MissionControl 0x52，None 0。 */
  uint8_t wn8030_gesture_usage(enum wn8030_gesture_action action);
  /* press：held 加上左 Control（修饰键 bit 0）、usage 放进第一个空键位；release：held 原样。
   * 返回 1 写好了两份；held[0] 不是 WN8030_KEYBOARD_ID、usage 为 0、或者六个键位都占了，返回 0、什么也不写。 */
  int wn8030_shortcut_reports(const uint8_t held[WN8030_KEYBOARD_REPORT], uint8_t usage,
                              uint8_t press[WN8030_KEYBOARD_REPORT], uint8_t release[WN8030_KEYBOARD_REPORT]);
  ```

- [ ] **Step 1: 写会失败的测试**
  - `gesture usages`：`wn8030_gesture_usage(Wn8030GestureNext) == 0x4f`、`Previous == 0x50`、`MissionControl == 0x52`、`None == 0`。
  - `shortcut on no held keys`：`held = {5,0,0,0,0,0,0,0,0}`，`0x4f` → 返回 1，`press == {5,0x01,0,0x4f,0,0,0,0,0}`，`release == held`。
  - `shortcut keeps held keys`：`held = {5,0x02,0,0x04,0,0,0,0,0}`，`0x50` → `press == {5,0x03,0,0x04,0x50,0,0,0,0}`，`release == held`。
  - `shortcut refused`：六个键位都非 0 → 0；`held[0] = 6` → 0；`usage = 0` → 0；三种情况下 `press`/`release` 的内容都没被改（先填 `0xee` 再比较）。

- [ ] **Step 2: 运行确认失败**：`python3 -I scripts/check-wn8030-host.py`，Expected：未声明 `wn8030_shortcut_reports`。
- [ ] **Step 3: 实现两个函数**（`Wn8030.c`）。
- [ ] **Step 4: 运行确认通过**：同上，`PASS WN8030`；再跑 Task 1 Step 5 的单独编译，`rc 0`。
- [ ] **Step 5: 提交**

  ```bash
  cd UniXNU-sheng
  git add package/Wn8030.h package/Wn8030.c package/tests/wn8030_host.c
  git commit -m "feat(keyboard): build the shortcut reports a swipe sends"
  ```

### Task 3: 键盘壳设备接上手势

**Files:**
- Modify: `UniXNU-sheng/package/KeyboardCover.cpp`（`submit()` 和成员变量，都在 `#if NATIVE_COVER_POINTER` 里；文件开头的说明加一句手势）
- Test: `UniXNU-sheng/package/tests/keyboard_cover_host.cpp`（`#if NATIVE_COVER_POINTER` 那一段）

**Interfaces:**
- Consumes: Task 1 的 `wn8030_gesture_report`、`struct wn8030_gesture`；Task 2 的 `wn8030_gesture_usage`、`wn8030_shortcut_reports`。
- Produces: 设备行为（无新接口）：
  - 成员 `struct wn8030_gesture gesture = {};`、`uint8_t heldKeys[WN8030_KEYBOARD_REPORT] = {WN8030_KEYBOARD_ID};`、`unsigned wideLogged = 0; bool logNext = false;`。
  - `submit()` 收到真实键盘报告（`bytes[0] == kKeyboardId` 且长度 9）时先存进 `heldKeys`，再照常提交。
  - 触控板报告：先 `wn8030_gesture_report`。返回 1 时：用一份"无手指、无按钮"的触控板报告（只有 ID）调 `wn8030_pointer_report_at`，有输出就提交（放开可能按着的按钮）；`publishTiming(now)`；有动作就用 `wn8030_shortcut_reports(heldKeys, usage, press, release)` 依次提交 `press`、`release`，并 `IOLog("sheng keyboard: four-finger swipe, %s\n", …)`（`"next space"` / `"previous space"` / `"Mission Control"`）；然后返回。返回 0 时走原来的鼠标转换。
  - 合成的键盘报告不经过 `submit()`（不能写进 `heldKeys`），抽出一个私有的 `deliver(const uint8_t *, uint32_t)`（现在 `submit()` 末尾"拷贝再 `gate->runAction`"那两行），`submit()` 和合成报告都用它。
  - 诊断：本次设备生命周期里头 4 份触点数大于 3 的触控板报告和各自的下一份，用 `IOLog("sheng keyboard: touchpad report with %u contacts%s: %s\n", count, next ? " (the one after)" : "", hex)` 打出 21 字节的十六进制（`hex` 用 `snprintf` 拼进本地缓冲区）。

- [ ] **Step 1: 写会失败的测试**（`keyboard_cover_host.cpp`，接在现有 `CHECK(record()[1] == 5);` 那段之后、`tick` 之前；加一个 lambda `pad4(ms, count, x, y, buttons)` 拼三槽位按着、触点号 1/2/3、X 依次为 `x-100, x, x+100`、Y 都为 `y` 的报告并提交）
  - `held click is released when a swipe starts`：单指（触点数 1）带按钮位 1 提交一份 → 最后一份是指针报告且 `[1] == 1`；接着 `pad4` 触点数 4、按钮 0 → 新增的报告里有且只有一份指针报告，`[1] == 0`，没有位移。
  - `swipe sends the shortcut with held keys`：先 `submit` 键盘报告 `{5,2,0,4,0,0,0,0,0}`；四指从 x=2000 每 13 ms 往左 50，直到 -600；这期间新增的报告恰好两份键盘报告：`{5,3,0,4,0x4f,0,0,0,0}` 然后 `{5,2,0,4,0,0,0,0,0}`，没有任何指针报告带位移或滚动。
  - `three-finger scroll still scrolls`：触点数 3、三指往上 200 counts（Y 每份 +50）→ 至少一份指针报告的 `[6]`（竖直滚动）非 0。
  - 收尾时把键盘状态放回去：再 `submit` 一份 `{5,0,0,0,0,0,0,0,0}`，并更新后面已有断言里用到的报告计数（`stamped` 等）以免误报。

- [ ] **Step 2: 运行确认失败**：`cd UniXNU-sheng && python3 -I scripts/check-keyboard-cover-host.py`，Expected：macOS 那一遍断言失败（没有放开按钮 / 没有键盘报告）。
- [ ] **Step 3: 按 Interfaces 改 `KeyboardCover.cpp`**。
- [ ] **Step 4: 运行确认通过**

  Run: `cd UniXNU-sheng && python3 -I scripts/check-keyboard-cover-host.py && python3 -I scripts/check-wn8030-host.py && python3 -I scripts/check-log-formats.py && python3 -I scripts/check-keyboard-service-host.py`
  Expected: `PASS keyboard HID (iPadOS): 5200 checks`（iPadOS 不变）、`PASS keyboard HID (macOS): <更多> checks`、`PASS WN8030`、`PASS log formats`、`PASS keyboard service: 181 checks`。
- [ ] **Step 5: 提交**

  ```bash
  cd UniXNU-sheng
  git add package/KeyboardCover.cpp package/tests/keyboard_cover_host.cpp
  git commit -m "feat(keyboard): send the space and Mission Control shortcuts for four-finger swipes"
  ```

### Task 4: 移植记录、构建和镜像

**Files:**
- Modify: `UniXNU-sheng/porting.toml`（`keyboard` 条目：一条发现说明手势和兜底规则、一条主机证据；`diagnostics` 条目：一条发现说明新测试、一条主机证据；证据带 `command` 和 40 位 `revision`）
- Modify: `HANDOFF.md`（工作区）

- [ ] **Step 1: 更新 `porting.toml` 并校验**

  Run: `cd UniXNU && python3 -I scripts/porting-record.py check --device ../UniXNU-sheng --base <Task 1 之前的 HEAD>`
  Expected: `sheng: 18 structured areas checked`。限制（`limits`）里写"四指手势没上过机，四指在报告里怎么报没量过"。
- [ ] **Step 2: 提交** `git add porting.toml && git commit -m "docs(porting): record the four-finger swipe shortcuts"`
- [ ] **Step 3: 完整构建**（构建期间不改设备仓库）：按 `UniXNU/local-tools/README.md` 第 5 节，先只读挂系统映像（`hdiutil attach -readonly -nobrowse -mountpoint /tmp/unixnu-os-26C5035r /Volumes/UniXNUBuild/unixnu-out/ipsw/26C5035r/141-22233-021.dmg`），在 `UniXNU/` 下 `./unixnu build kernel payload --os macos-27 --data-ramdisk <output>/runtime/data.dbr > out/build-logs/cd24-build.log 2>&1`（关沙箱、后台跑）。Expected：退出码 0，日志里 warning/error 0 处；`local-tools/macho-string-section.py <kernel> 'sheng keyboard: four-finger swipe' 'sheng keyboard: touchpad report with'` 都在 `com.apple.kernel:__TEXT,__cstring`。
- [ ] **Step 4: 打镜像**：溯源 `cd24-build`，只读保存内核和基础载荷（`kernel.macho.cd24-<哈希8>`、`payload.cd24-base.img` 等），做 `cd24-s2`（`--arg enable-jobs=com.openssh.sshd`）和 `cd24-nap`（再加 `--arg keyboard-nap=300`），`make-bootimg-v4.py`、`bootimg-contents.py --payload` 核对、溯源 `cd24-images`，`hdiutil detach /tmp/unixnu-os-26C5035r`。
- [ ] **Step 5: 更新 `HANDOFF.md`**（"现在的状态"加 `cd24`，`cd23` 标为被取代；第 9 项手势写进度和上机怎么验：四指左右滑各 3 次、上滑 3 次，日志里 `four-finger swipe` 行和 `touchpad report with N contacts` 行，看四指是不是分两份报告；量出来触点数从不超过 3 就按设计改三指）并提交：`git add HANDOFF.md && git commit -m "docs(handoff): record the gesture work and the cd24 images"`。
- [ ] **Step 6: 上机**：只在用户当次同意后 `fastboot boot`；结果写回 `HANDOFF.md` 和 `porting.toml`。
