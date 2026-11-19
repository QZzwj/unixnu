# 键盘壳触控板原生苹果多点触控驱动接入（方案 A）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让小米平板 6S Pro（`sheng`）磁吸键盘壳的触控板在 macOS 27.3（`26C5035r`）中作为内置苹果多点触控板（`AppleMultitouchTrackpadHIDEventDriver` → `AppleMultitouchDevice` → `HSTouchHIDService`）运行，原生获得三/四指跟手切桌面与调度中心、双指像素级平滑惯性滚动、双指捏合缩放、轻点点按及 `System Settings -> Trackpad` 设置面板，并拿掉原有的鼠标与快捷键模拟中间层。

**Architecture:** 在 `UniXNU` 的 `XnuPrelink` 中自动剔除指向闭包外未预链接 kext 的悬空 `IOKitPersonalities`，并将无代码匹配包 `com.apple.driver.AppleTopCaseDriverV2` 纳入 `profile.toml`（零 `__PRELINK_TEXT` 开销）；在 `UniXNU-sheng` 的 `Wn8030.c` 中用纯 C 的多包拼帧器、`1..15` 槽位生命周期状态机与 `MTCompactV7`（Report ID `0x31`）编码器替换旧鼠标/快捷键模拟代码；在 `KeyboardCover.cpp`（macOS 分支）中保持 `ShengKeyboardCover` 专管键盘与多媒体键（`Transport = "I2C"`），拆出由其托管生命周期的 `ShengTrackpadCover`（`Transport = "FIFO"`，`VID = 0, PID = 0`）回答 6 个静态 Feature Report 并提交 `0x31` 触控帧，`KeyboardProbe.cpp` 与 iPadOS 分支保持零改动。

**Tech Stack:** C11（`Wn8030.c` 纯算法与协议打包，主机/内核共用）、C++17（`KeyboardCover.cpp`，`IOHIDFamily` `IOHIDDevice` 接口）、Python 3.11+ 标准库（`XnuPrelink`、`unittest`、ASan+UBSan 主机测试驱动）、TOML（`profile.toml`、`porting.toml`）。

**Spec:** [`docs/superpowers/specs/2026-11-19-apple-trackpad-emulation-design.md`](../specs/2026-11-19-apple-trackpad-emulation-design.md)

## Global Constraints

- **平台边界**：只修改 macOS（`XNU_TARGET_OS_OSX == 1`）路径；iPadOS（`XNU_TARGET_OS_OSX == 0`）单设备手指集合路径保持逐字节不变，`check-keyboard-cover-host.py` 的 iPadOS 5200 项检查必须原样通过。
- **预链接空间硬约束**：**严禁**将 `com.apple.driver.AppleActuatorDriver` 加入 `profile.toml` `roots`（其 `__TEXT` 会切碎 `__PRELINK_TEXT` 唯一能放进原生 XNU `__TEXT` 的连续空洞导致溢出）；只加无代码的 `com.apple.driver.AppleTopCaseDriverV2`，并由 `fileset_emit.py` 自动裁剪指向闭包外 kext 的悬空 personality。
- **双设备隔离约束**：`ShengKeyboardCover`（键盘 `0x05` + 多媒体 `0x06`）必须保持 `Transport = "I2C", VID = 0x15d9, PID = 0x00a3, HIDDefaultBehavior = true`；`ShengTrackpadCover` 必须不设 `HIDDefaultBehavior`，设 `Built-In = true`、`Transport = "FIFO"`、`VID = 0, PID = 0`，避免苹果内置键盘映射改乱小米键位。
- **Feature Report 长度契约**：`ShengTrackpadCover::getReport` 对 `0xD1`（1B 负载）、`0xD3`（14B）、`0xD9`（16B：宽高 `9350 × 5550`、范围 `[-4674..4674] × [0..5550]`）、`0xD0`（15B）、`0xA1`（6B）、`0x7F`（2B）返回 `[id, payload...]` 时，**必须先对 `IOBufferMemoryDescriptor` 调用 `setLength(1 + payload_len)` 再 `writeBytes`**；对 `0xDB` 及未知 ID 返回 `kIOReturnUnsupported`。
- **`MTCompactV7` (`0x31`) 编码定值**：单帧最大 `WN8030_MT_MAX_REPORT = 144` 字节（`4 + 15 * 9 = 139 <= 144`），单次调用最多输出 `WN8030_MT_MAX_OUT = 3` 帧；21-bit 时间戳严格以 **`1 ms`** 为单位且单调不倒退；坐标映射 `raw_x = (x * 4674 + 1523) / 3047 - 2337`、`raw_y = (y * 2775 + 1015) / 2031 - 2500`；`finger_type = 2`；状态码首帧 `3`、保持 `4`、抬起 `7`；接触时 `major = 100, minor = 100, size = 30`，未按微动 `pressure = 10`（`20g`），按下微动时主触点 `pressure = 100`（`200g`）、其余触点 `10`（`20g`），抬起帧 `major = minor = size = pressure = 0`；槽位号 `slot_id ∈ [1, 15]`。
- **日志与仓库规范**：所有 `IOLog` 格式串必须是字符串字面量（通过 `scripts/check-log-formats.py`）；绝不暂存 `UniXNU-sheng/scripts/policies/macos-27.3-26C5035r/` 下 9 个本机策略文件；提交用用户身份、英文 `type(scope): subject`、逐个列文件、不 `--amend`、**零 AI 署名**（不含 `Co-Authored-By` 或任何生成标记）；上机 `fastboot boot` 前必须取得用户当次明确同意。

## Review Focus

1. **包含未预链接目标 kext 的无代码匹配包（`AppleTopCaseDriverV2` 内的 `AppleActuatorDriver` / `AppleUSBTopCaseDriver`）**：`fileset_emit.py` 必须精准删掉目标 `CFBundleIdentifier` / `CFBundleIdentifierKernel` 不在 `closure` 内的 personality，同时完整保留 `Mac MTP MT - Mac17,11` 等合法条目且不挤占 `__PRELINK_TEXT` 空洞（在 Task 1 测试中钉死）。
2. **单包抬手或合盖 `releaseInputs()` 后控制器彻底静默（不再来下一包）**：`wn8030_mt_report` 必须在发出 `state = 7` 抬起帧的**同一次调用**里紧接追加一帧 4 字节空收敛帧 `{0x31, 0, ts+1...}`，否则 `MultitouchSupport` 的 `mt_CleanupOldPaths` 不会清零路径状态（在 Task 2 测试 `single lift packet emits liftoff and trailing empty frame` 中钉死）。
3. **四指分包混合模式下第 1 包有手掌被 `wn8030_touchpad_report` 抬起（导致有效触点数少于 `touchpad[20]` 宣告值）或固件根本不发 `count == 0` 续包**：拼帧器按包数 `(capped - 1) / 3` 收齐第 2 包即刻发帧（不因有效手指少于 `count` 死等），且不发续包时下一帧 `count > 0` 或超时 `> 8 ms` 自动冲刷残帧不丢包（在 Task 2 测试 `hybrid four-finger with lifted palm` 与 `wide report without continuation flushes on next frame` 中钉死）。
4. **超过 60 ms 间隔后的原地停顿 vs 丢抬手帧跨屏跳变（含 5 指以上同帧退休+新落超过 8 条记录）**：原地停顿（`|dx| + |dy| <= 300`）必须保持原 `slot_id` 且 `state = 4` 不断触；大跳变（`> 300`）必须在同一帧输出旧槽位 `state = 7` 与新槽位 `state = 3`（即使总记录达 10–15 条、`94..139` 字节也不截断不丢弃，在 Task 2 测试 `stationary hold over 60 ms keeps slot` 与 `five-finger jump retires and lands ten records in one report` 中钉死）。
5. **内核 `simpleGetReport` 传入预置 521 字节长度的 `IOBufferMemoryDescriptor` 读取 `0xD9`，以及 `ShengKeyboardCover::start` 半途失败**：`getReport` 必须将描述符 `length` 缩为精确的 `17` 字节（`[0xD9, 16B]`），否则 `_MTParseSensorSurfaceDescriptor` 因 `len != 16` 拒绝；且当 `ShengKeyboardCover` 自身 `IOHIDDevice::start` 失败时已启动的 `ShengTrackpadCover` 必须被 `terminate()` + `release()` 零泄漏回收（在 Task 3 测试中钉死）。

---

### Task 1: 在 `XnuPrelink` 自动裁剪闭包外悬空 Personality 并在 `profile.toml` 预链接 `AppleTopCaseDriverV2`

**Files:**
- Modify: `UniXNU/kits/XnuPrelink/fileset_emit.py:139-156`
- Modify: `UniXNU/kits/XnuPrelink/test_fileset_emit.py`
- Modify: `UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml:50-58`
- Modify: `UniXNU/tests/macos/test_macos27_system_integration.py`

**Interfaces:**
- Consumes: `fileset_emit.dependency_closure(cache, roots)`、`fileset_emit.rebase_collection(cache, base, closure=None, early_security_init=None, roots=None)`。
- Produces:
  - `rebase_collection` 在 `closure is not None` 时，对保留条目（含 `roots` 中的 codeless kext）的 `IOKitPersonalities` 字典过滤移除所有目标驱动 `target = p.get('CFBundleIdentifierKernel') or p.get('CFBundleIdentifier')` 满足 `isinstance(target, str) and target not in closure and target != 'com.apple.kernel' and not target.startswith('com.apple.kpi.')` 的条目；
  - `profile.toml` `kernel.prelink.roots` 包含 `"com.apple.driver.AppleTopCaseDriverV2"`（不含 `AppleActuatorDriver`）。

- [ ] **Step 1: 编写失败的 `XnuPrelink` 与系统集成单测**

1. 在 `UniXNU/kits/XnuPrelink/test_fileset_emit.py` 的 `FilesetEmitTests` 新增 `test_rebase_collection_prunes_dangling_personalities_outside_closure`：
   - 基于 `collection_fixture()` 注入一个 codeless 条目 `'codeless.topcase'`（`OSBundleLibraries: {'a': '1'}`），其 `IOKitPersonalities` 含三条：`'KeepKext': {'CFBundleIdentifier': 'a'}`、`'KeepKernel': {'CFBundleIdentifier': 'com.apple.kpi.iokit'}`、`'DropActuator': {'CFBundleIdentifier': 'b'}`（`'b'` 不在 `roots = ['a', 'codeless.topcase']` 的闭包内）；
   - 调用 `closure = dependency_closure(cache, roots)` 与 `rebased, _, _ = rebase_collection(cache, cache.base, closure=closure, roots=roots)`；
   - 断言重定位后的 `'codeless.topcase'` 条目中 `set(entry['IOKitPersonalities'].keys()) == {'KeepKext', 'KeepKernel'}`。
2. 在 `UniXNU/tests/macos/test_macos27_system_integration.py` 新增 `test_apple_topcase_v2_trackpad_personalities_prelinked`：
   - 断言 `profile.toml` 的 `kernel.prelink.roots` 包含 `"com.apple.driver.AppleTopCaseDriverV2"` 且**不包含** `"com.apple.driver.AppleActuatorDriver"`；
   - 当 `/Volumes/UniXNUBuild/unixnu-out/ipsw/26C5035r/kernelcache.decompressed` 存在时，调用 `dependency_closure` 与 `rebase_collection` 断言 `'com.apple.driver.AppleTopCaseDriverV2'` 被保留、`'Mac MTP MT - Mac17,11'` 与 `'Mac MTP MT - TopCase - MTP'` 均保留在 `IOKitPersonalities` 中，且该字典内不再存在任何 `CFBundleIdentifier` 为 `'com.apple.driver.AppleActuatorDriver'` 或 `'com.apple.driver.AppleUSBTopCaseDriver'` 的条目。

- [ ] **Step 2: 运行单测确认红灯失败**

Run:
`cd UniXNU && python3 -I -m unittest kits/XnuPrelink/test_fileset_emit.py tests/macos/test_macos27_system_integration.py -v`
Expected: FAIL（`'DropActuator'` 未被裁剪，且 `'com.apple.driver.AppleTopCaseDriverV2'` 不在 `roots` 中）。

- [ ] **Step 3: 实现 `fileset_emit.py` 悬空 Personality 裁剪与 `profile.toml` 更新**

1. 在 `UniXNU/kits/XnuPrelink/fileset_emit.py` 的 `rebase_collection`（`dropped_personalities.append(...)` 分支之后）：当 `closure is not None and isinstance(entry.get('IOKitPersonalities'), dict)` 时，按上述规则原地剔除指向闭包外的悬空 personality 键。
2. 在 `UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml` 的 `["kernel"."prelink"].roots` 中加入 `"com.apple.driver.AppleTopCaseDriverV2"`，并在上方注释说明其为内置触控板提供 `Mac MTP MT`（`HSTouchHIDService = true`）匹配表。

- [ ] **Step 4: 运行全套 `XnuPrelink` 与 `UniXNU` 主机测试确认绿灯**

Run:
`cd UniXNU && python3 -I -m unittest discover -s kits/XnuPrelink -p 'test_*.py' -v && python3 -I -m unittest discover -s tests/macos -v && python3 -I scripts/check-unixnu.py`
Expected: `XnuPrelink` 全部 66 项测试、`tests/macos` 及 `check-unixnu.py` 全部 PASS（若构建盘已挂载，同时通过 26C5035r KC 实测断言）。

- [ ] **Step 5: 提交 `UniXNU` 改动（零 AI 署名）**

在关沙箱环境下逐个暂存 `kits/XnuPrelink/fileset_emit.py`、`kits/XnuPrelink/test_fileset_emit.py`、`profiles/os/macos-27.3-26C5035r/profile.toml`、`tests/macos/test_macos27_system_integration.py`，以用户身份提交（提交说明：`feat(macos): prelink AppleTopCaseDriverV2 and prune unprelinked personalities`），执行 `git log -n 1` 核验无 AI 署名。

---

### Task 2: 在 `Wn8030` 实现多包拼帧、槽位状态机与 `MTCompactV7` (`0x31`) 编码器

**Files:**
- Modify: `UniXNU-sheng/package/Wn8030.h`
- Modify: `UniXNU-sheng/package/Wn8030.c`
- Modify: `UniXNU-sheng/package/tests/wn8030_host.c`

**Interfaces:**
- Consumes: `wn8030_touchpad_report` 处理后的 21 字节 `touchpad` 报告（`[0] = 0x19`，`[1]` 微动按键位，3 个 6 字节槽位 `[2 + 6*f]`，`[20]` 触点数，Y 轴已翻转为远离用户增大 `0..2031`）与到达毫秒时间戳 `now_ms`。
- Produces（本任务先新增以下 `wn8030_mt*` 接口，旧 `wn8030_pointer*` / `wn8030_gesture*` 留在 Task 3 与 `KeyboardCover.cpp` 一起原子移除，确保本提交上 `check-keyboard-cover-host.py` 同样保持可编译通过）：
  ```c
  #define WN8030_MT_ID 0x31u
  #define WN8030_MT_SLOTS 15u
  #define WN8030_MT_MAX_FINGERS 8u
  #define WN8030_MT_MAX_REPORT 144u
  #define WN8030_MT_MAX_OUT 3u
  #define WN8030_MT_JUMP_COUNTS 300
  #define WN8030_MT_STAGE_TIMEOUT_MS 8u

  struct wn8030_mt_slot {
      uint8_t active, contact_id, touching;
      uint16_t x, y;
  };
  struct wn8030_mt_finger {
      uint8_t contact_id;
      uint16_t x, y;
  };
  struct wn8030_mt {
      struct wn8030_mt_slot slots[WN8030_MT_SLOTS];
      struct wn8030_mt_finger staged[WN8030_MT_MAX_FINGERS];
      uint8_t staged_count, staged_packets_left, staged_buttons;
      uint32_t staged_at_ms;
      uint8_t buttons, fingers_down, ts_started;
      uint32_t at_ms, last_ts21;
      uint32_t reports, sent, restarts, wide;
      uint32_t gaps[WN8030_GAP_BUCKETS];
  };
  struct wn8030_mt_batch {
      unsigned count;
      uint32_t length[WN8030_MT_MAX_OUT];
      uint8_t data[WN8030_MT_MAX_OUT][WN8030_MT_MAX_REPORT];
  };

  unsigned wn8030_mt_report(struct wn8030_mt *state, const uint8_t touchpad[WN8030_TOUCHPAD_REPORT],
                            uint32_t now_ms, struct wn8030_mt_batch *out);
  ```

- [ ] **Step 1: 在 `UniXNU-sheng/package/tests/wn8030_host.c` 编写失败的解包与状态机单测**

在 `wn8030_host.c` 新增一个严格按 `MultitouchSupport` `MTCompactV7HeaderUnpack` + `MTCompactV7BinaryContactUnpack` 位域规则复刻的测试辅助解包器 `unpack_v7(...)`，逐条断言：
1. **四角极值与中心坐标映射**：`(0, 0)` → `mt = (-4674, 0)`；`(3047, 2031)` → `mt = (+4674, +5550)`；`(1523, 1015)` → `mt ≈ (0, +2774)`；`contact_id = 0` 与 `contact_id = 200` 均被映射到合法的 `slot_id ∈ [1, 15]`。
2. **生命周期与单包抬手双帧收敛（Review Focus #2）**：
   - 首帧单指落下：`count == 1, length[0] == 13`，解包 `state == 3 (MakeTouch), finger == 2, major == 100, minor == 100, size == 30, pressure == 10 (20g)`；
   - 次帧移动（`+13 ms`）：`count == 1, length[0] == 13`，同一 `slot_id`，`state == 4 (Touching)`，21-bit 时间戳精确增加 `13`（并测 `0x1ffff8 -> 0x000005` 回绕单调性）；
   - 单包抬手（全零接触槽位，`button == 0`）：**同一次调用返回 `count == 2`**：第 0 帧 `length == 13` 含该 `slot_id` 且 `state == 7, major == 0, minor == 0, size == 0, pressure == 0`；第 1 帧 `length == 4` 为 `{0x31, 0, ...}` 且 21-bit 时间戳比第 0 帧 `+1`；紧接着再来全空报告返回 `count == 0`（空闲抑制）。
3. **物理微动点按与双指右键力值规则**：
   - 双指接触且 `buttons = 0`：两指均为 `pressure == 10`（`20g`），帧头 `button == 0`；
   - 双指接触且 `buttons = 1`：帧头 `button == 1`，第 0 个在位触点 `pressure == 100`（`200g`），第 1 个触点 `pressure == 10`（`20g`，合力 `220g ∈ (170, 300)`）；松开微动恢复 `button == 0` 与 `pressure == 10`。
4. **四指混合分包拼帧、手掌过滤抗死等与无续包冲刷（Review Focus #3）**：
   - 标准四指两包：第 1 包 `count = 4`（含 ID 1,2,3）返回 `0` 帧；`+2 ms` 第 2 包 `count = 0`（含 ID 4）返回 `1` 帧 `length == 4 + 4*9 == 40`，4 个触点齐全；
   - 第 1 包 `count = 4` 但槽位 2 因手掌已被清零（仅剩 ID 1,2 两个有效槽位）→ 返回 `0` 帧；`+2 ms` 第 2 包 `count = 0`（含 ID 4）到达后 `staged_packets_left` 归零，**立即输出 3 个有效触点帧**而不死等第 4 指；
   - 固件不发续包：第 1 包 `count = 4`（ID 1,2,3）返回 `0` 帧；`+13 ms` 直接来下一帧 `count = 4`（ID 1,2,3 新位置）→ 先冲刷出上一帧 `length == 31`（`count == 1`），再暂存新帧；若紧接着来全抬包（`touching == 0`），同次调用依次输出 `[0]` 冲刷帧、`[1]` 三指 `state = 7` 帧、`[2]` 4B 空收敛帧（共 `3` 帧，触及 `WN8030_MT_MAX_OUT` 上界）。
5. **60 ms 原地停顿保持 vs 跨屏跳变同帧退休（Review Focus #4）**：
   - 单指或四指停顿 `200 ms` 后移动 `20 counts`（`<= 300`）：保持原 `slot_id` 且 `state == 4`，`restarts == 0`；
   - 5 指（两包拼成）间隔 `100 ms` 后同一组 `contact_id` 整体跳变 `+400 counts`（`> 300`）：`restarts` 递增，产出的单帧包含 **5 条旧槽位 `state = 7` + 5 条新槽位 `state = 3` 共 10 条记录（`length == 4 + 10 * 9 == 94 <= 144`）**，无截断无丢失。

- [ ] **Step 2: 运行主机测试确认红灯失败**

Run: `cd UniXNU-sheng && python3 -I scripts/check-wn8030-host.py`
Expected: FAIL（`wn8030_mt_report` 未定义）。

- [ ] **Step 3: 在 `Wn8030.h` 与 `Wn8030.c` 实现 `wn8030_mt_report`**

按 Spec 第 3.3 与 5.2 节精确实现坐标换算、位域打包、分包计数暂存、15 槽位分配/退休、21-bit 单调毫秒时间戳与同次调用尾随 4B 空帧逻辑。

- [ ] **Step 4: 运行 `Wn8030` 与 `KeyboardCover` 主机测试及内核参数单独编译检查**

Run:
`cd UniXNU-sheng && python3 -I scripts/check-wn8030-host.py && python3 -I scripts/check-keyboard-cover-host.py`
（若 `/Volumes/UniXNUBuild` 已挂载，再在 `UniXNU/` 下运行：`python3 -I local-tools/kernel-compile-check.py ../UniXNU-sheng/package/Wn8030.c --tree /Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/tree --out "$TMPDIR/kcc"`）
Expected: `PASS WN8030: <N> checks`、`PASS keyboard HID` 两遍全绿，单独编译 `rc 0`。

- [ ] **Step 5: 提交 `Wn8030` 编码器（零 AI 署名）**

在关沙箱环境下逐个暂存 `package/Wn8030.h`、`package/Wn8030.c`、`package/tests/wn8030_host.c`，以用户身份提交（提交说明：`feat(keyboard): pack cover touchpad contacts into Apple MTCompactV7 frames`），执行 `git log -n 1` 核验无 AI 署名。

---

### Task 3: 在 `KeyboardCover.cpp` 实现双 `IOHIDDevice` 拆分、移除旧模拟中间层并更新主机测试

**Files:**
- Modify: `UniXNU-sheng/package/Wn8030.h`（移除旧 `wn8030_pointer*` / `wn8030_gesture*` / `wn8030_shortcut_reports`，保留 `WN8030_GAP_BUCKETS`、`WN8030_POINTER_GAP_MS`、`wn8030_gap_bucket`）
- Modify: `UniXNU-sheng/package/Wn8030.c`（同步移除旧实现）
- Modify: `UniXNU-sheng/package/tests/wn8030_host.c`（同步移除旧模拟层单测）
- Modify: `UniXNU-sheng/package/KeyboardCover.cpp`
- Modify: `UniXNU-sheng/package/tests/keyboard-hid/MockHid.h`
- Modify: `UniXNU-sheng/package/tests/keyboard_cover_host.cpp`

**Interfaces:**
- Consumes: Task 2 的 `struct wn8030_mt`、`struct wn8030_mt_batch`、`wn8030_mt_report`、`WN8030_MT_MAX_REPORT`。
- Produces:
  - 保持外部 C 接口（`sheng_keyboard_cover_allocate` / `input` / `enable` / `tick` / `output_sink`）签名 100% 不变（`KeyboardProbe.cpp` 零改动）；
  - macOS 下 `ShengKeyboardCover` 仅暴露键盘（`0x05`）与多媒体键（`0x06`），内部以“先子后父”顺序托管 `ShengTrackpadCover`（`Transport = "FIFO"`, `VID = 0, PID = 0`, `Built-In = true`，无 `HIDDefaultBehavior`，输入缓冲 `144` 字节，6 个静态 Feature Report 带 `setLength`）。

- [ ] **Step 1: 扩展 `MockHid.h` 并在 `keyboard_cover_host.cpp` 编写失败的 macOS 双设备单测**

1. 在 `MockHid.h` 中：
   - 为 `IOService` 增加 `bool terminated = false; IOService *attachedProvider = nullptr;` 及 `bool attach(IOService *p)` / `void detach(IOService *)` / `virtual bool init() {return true;}` / `void terminate() {terminated = true; stop(attachedProvider);}`；
   - 为 `IOHIDDevice` 增加 `std::map<std::string, bool> boolProperties;` 记录 `setProperty(key, bool)`，并在 `handleReport` 中同步记录 `reportSenders.push_back(this)`；支持按计数注入第 N 次 `start` / `withCapacity` / `addEventSource` 失败。
2. 在 `keyboard_cover_host.cpp`（`#if NATIVE_COVER_POINTER` 分支）验证：
   - **描述符检查**：`ShengKeyboardCover` 的描述符只含 `0x05` 键盘与 `0x06` 多媒体键（不含鼠标 `0x1a` 与 `0x07` 电源键）；`ShengTrackpadCover` 的描述符合法闭合（`stack.empty()`），含 `(0x01, 0x02)` 鼠标、`(0x0D, 0x05)` 触控板及 `(0xFF00, 0x0C)` 下 `0x31` 输入（总长 `144` 字节）与 `0xD1, 0xD3, 0xD9, 0xD0, 0xA1, 0x7F` 特征项；
   - **属性隔离**：`ShengKeyboardCover` 具有 `HIDDefaultBehavior == true`、`Transport == "I2C"`；`ShengTrackpadCover` **不具有** `HIDDefaultBehavior`，具有 `Built-In == true`、`Transport == "FIFO"`、`VID == 0`、`PID == 0`；
   - **启动回滚零泄漏（Review Focus #5 下半）**：依次注入 `ShengKeyboardCover` 与 `ShengTrackpadCover` 在 `withCapacity`、`addEventSource`、`IOHIDDevice::start` 各步失败（特别包含“子触控板 `start` 成功、父键盘 `IOHIDDevice::start` 失败”），断言每次 `start` 返回 `false`、子触控板若曾启动必已 `terminated == true`，且 `release()` 后 `liveObjects == baseline`；
   - **6 个 Feature Report 精确校验（Review Focus #5 上半）**：构造容量 `1024`、初始 `setLength(521)` 的 `IOBufferMemoryDescriptor` 调 `trackpad->getReport(..., kIOHIDReportTypeFeature, id)`：
     - `0xDB` 返回 `kIOReturnUnsupported`；
     - `0xD1` 返回 `kIOReturnSuccess`、`desc->length == 2`、`{0xd1, 0x6e}`；
     - `0xD3` 返回 `desc->length == 15`、小端序标志 `1`、行列 `18 × 26`、`Max Packet Size == 1024`；
     - `0xD9` 返回 `desc->length == 17`（首字节 `0xd9` + 16 字节负载：小端 `uint32` `9350`、`5550`，小端 `int16` `-4674, 0, 4674, 5550`）；
     - `0xD0` 返回 `desc->length == 16`、`0xA1` 返回 `desc->length == 7`、`0x7F` 返回 `desc->length == 3`（`{0x7f, 0, 0}`）；容量不足（如 4 字节缓冲读 `0xD9`）返回 `kIOReturnNoSpace`；
   - **数据分流、`ShengTouchpadTiming` 与原始宽报文日志**：
     - 提交键盘 `0x05` 与多媒体 `0x06` 报文均由 `cover` 发送；提交触控板 `0x19` 报文产生的 `0x31` 帧均由 `trackpad` 发送（`cover` 不发任何指针或合成快捷键报文）；
     - `ShengTouchpadTiming` 仍挂在 `cover` 上，包含 `29` 个 `uint32`（`layout == 1`、`reports`、`mt.sent`、`mt.restarts`、`gaps[8]`、`native_keyboard_stats[17]`），`sheng_keyboard_cover_tick(cover)` 照旧刷新；
     - 头 4 次 `count > 3` 触控板报文及紧随其后的下一包照旧打印 `sheng keyboard: touchpad report (processed) with ...` 日志；
     - `cover->stop(&provider)` 后 `trackpad` 已 `terminated == true`，此后再提交 `0x19` 报文不再产生输出，`release()` 后 `liveObjects == baseline`。

- [ ] **Step 2: 运行 `check-keyboard-cover-host.py` 确认红灯失败**

Run: `cd UniXNU-sheng && python3 -I scripts/check-keyboard-cover-host.py`
Expected: FAIL（`ShengTrackpadCover` 尚未实现，旧 `KeyboardCover.cpp` 引用已移除的 `wn8030_pointer`）。

- [ ] **Step 3: 实现 `KeyboardCover.cpp` 双设备拆分与 Feature Report**

按 Spec 第 3.2、5.3 节更新 `KeyboardCover.cpp`（保持文件头说明同步反映 macOS 下键盘与内置苹果多点触控板双设备架构，所有 `IOLog` 格式串保持字面量）。

- [ ] **Step 4: 运行 `UniXNU-sheng` 全套主机测试确认全绿**

Run:
`cd UniXNU-sheng && python3 -I scripts/check-wn8030-host.py && python3 -I scripts/check-keyboard-cover-host.py && python3 -I scripts/check-log-formats.py && python3 -I scripts/check-keyboard-service-host.py && python3 -I scripts/check-keyboard-link-host.py && python3 -I scripts/check-keyboard-trace-host.py && python3 -I scripts/check-lid-clamshell-host.py`
Expected:
- `PASS WN8030`
- `PASS keyboard HID (iPadOS): 5200 checks`（一字未变）
- `PASS keyboard HID (macOS): <N> checks`
- `PASS log formats`
- 其余键盘与合盖主机测试全部 PASS。

- [ ] **Step 5: 提交 `UniXNU-sheng` 驱动与测试改动（零 AI 署名）**

在关沙箱环境下逐个暂存 `package/Wn8030.h`、`package/Wn8030.c`、`package/tests/wn8030_host.c`、`package/KeyboardCover.cpp`、`package/tests/keyboard-hid/MockHid.h`、`package/tests/keyboard_cover_host.cpp`，以用户身份提交（提交说明：`feat(keyboard): expose the macOS cover touchpad as a built-in Apple multitouch trackpad`），执行 `git log -n 1` 核验无 AI 署名。

---

### Task 4: 更新 `porting.toml`、无 `sudo` 完整构建下一版镜像（如 `cd25`）并更新 `HANDOFF.md`

**Files:**
- Modify: `UniXNU-sheng/porting.toml`
- Modify: `HANDOFF.md`

**Interfaces:**
- Consumes: Task 1–3 提交后的 `UniXNU` 与 `UniXNU-sheng` 本地 `main`。
- Produces: 通过校验的 `porting.toml`、完整构建出的 `kernel.macho` / `payload.img` 及顺延编号（如 `cd25-s2` / `cd25-nap`）启动镜像与溯源记录、同步更新的 `HANDOFF.md`。

- [ ] **Step 1: 更新 `UniXNU-sheng/porting.toml` 并运行移植记录校验**

更新 `keyboard` 与 `diagnostics` 条目的 `findings`、`limits`（写明“内置苹果触控板模拟尚未上机验证，4 指原始分包形态待实机日志确认”；若 `porting.toml` 中仍有“`hid-nanosic-wn8030.c` 出自 Linux 主线”的旧表述一并修正为社区分支）与主机测试证据（填入 Task 3 提交的 40 位 SHA-1）。
Run: `cd UniXNU && python3 -I scripts/porting-record.py check --device ../UniXNU-sheng --base upstream/main`
Expected: `sheng: 18 structured areas checked`。随后在 `UniXNU-sheng` 提交 `porting.toml`（`docs(porting): record the built-in Apple multitouch trackpad integration`）。

- [ ] **Step 2: 挂载构建盘与只读系统映像，执行完整无 `sudo` 构建**

1. 若 `/Volumes/UniXNUBuild` 未挂载，关沙箱执行 `hdiutil attach /Volumes/12873/UniXNU-build.sparsebundle`；若 `/tmp/unixnu-os-26C5035r` 未挂载，只读挂载 `141-22233-021.dmg`；运行 `./scripts/check-env.sh` 确认全部 `ok`。
2. 构建期间不触碰任何源码仓库，按工作区顺延编号（下称 `cd25`）在 `UniXNU/` 下运行：
   `./unixnu build kernel payload --os macos-27 --data-ramdisk /Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/runtime/data.dbr > out/build-logs/cd25-build.log 2>&1`
3. 核验构建产物：
   - 退出码 `0`，构建日志中 `build-gop-legacy-display-27.py` 输出 `vtables ['__ZTV18ShengKeyboardCover', '__ZTV18ShengTrackpadCover'] match the original diversities`（两张虚表 PAC 签名校验通过），且 `prelink.log` 零错误；
   - `python3 -I local-tools/macho-string-section.py <kernel.macho> 'sheng keyboard: touchpad report (processed) with'` 确认格式串位于 `com.apple.kernel:__TEXT,__cstring`；
   - 运行核心 `tests/codesign/test_text_fixup.py` 确认 9/9 `OK`。

- [ ] **Step 3: 生成只读备份、变体载荷与 `cd25` v4 测试镜像并记录溯源**

按 `UniXNU/local-tools/README.md` 第 5 节流程：
1. 记录 `cd25-build.json`，只读备份 `kernel.macho.cd25-<hash8>` 与 `payload.cd25-base.img`；
2. 生成两份变体镜像并经 `bootimg-contents.py --payload` 核对：
   - `UniXNU/out/flash/boot-v4-payload.bigwin-cd25-s2.img`（`--arg enable-jobs=com.openssh.sshd`）
   - `UniXNU/out/flash/boot-v4-payload.bigwin-cd25-nap.img`（`--arg enable-jobs=com.openssh.sshd --arg keyboard-nap=300`）
3. 记录 `cd25-images.json`，卸载 `/tmp/unixnu-os-26C5035r`。

- [ ] **Step 4: 更新工作区 `HANDOFF.md` 并提交文档**

更新 `HANDOFF.md`“现在的状态”与“等用户定的”第 9 项，详细列出主机测试结果、单独编译与完整构建核验结果、标注上机状态为 `Not run on hardware`，写明实机验收步骤（`ioreg -r -c AppleMultitouchDevice -l`、手势跟手体验、`System Settings -> Trackpad` 面板及 4 指原始抓包日志检查），在工作区提交 `HANDOFF.md`（零 AI 署名）。

- [ ] **Step 5: 上机验证（严格门控）**

等待用户当次明确同意后，先检查 `fastboot getvar current-slot` 与 `slot-retry-count:a`（`<= 4` 时 `fastboot set_active a`），执行 `fastboot boot` 启动 `cd25-nap`，将实机结果写回 `HANDOFF.md` 与 `porting.toml`。
