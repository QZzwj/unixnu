# 设计文档：小米平板 6S Pro（sheng）键盘壳触控板原生苹果多点触控驱动接入方案（方案 A）

- 日期：2026-11-19
- 状态：Approved（2026-11-19 用户审阅通过）
- 目标环境：小米平板 6S Pro（`sheng`，SM8550，12 GiB 本机配置），UniXNU `macos-27.3-26C5035r`
- 涉及仓库与范围：
  - `UniXNU`：`kits/XnuPrelink/fileset_emit.py`、`kits/XnuPrelink/test_fileset_emit.py`、`profiles/os/macos-27.3-26C5035r/profile.toml`、`tests/macos/test_macos27_system_integration.py`
  - `UniXNU-sheng`：`package/Wn8030.h`、`package/Wn8030.c`、`package/KeyboardCover.cpp`、`package/tests/wn8030_host.c`、`package/tests/keyboard_cover_host.cpp`、`package/tests/keyboard-hid/MockHid.h`、`porting.toml`
  - 仅影响 macOS 目标（`XNU_TARGET_OS_OSX == 1`）；iPadOS 目标（`XNU_TARGET_OS_OSX == 0`）保持现有单设备手指集合路径零改动

---

## 1. 背景与目标（Intent & Why）

在 macOS 27.3 上，通用 `IOHIDEventDriver` / `AppleUserHIDEventDriver` 不会把第三方触控板的 HID 手指集合转换成指针与多指手势事件。此前驱动在 `UniXNU-sheng` 中走了一条临时中间层：将 `WN8030` 的 21 字节触控板报告（`0x19`）在内核里折算为相对鼠标位移、离散滚轮步数（每 48 counts 一格）和四指滑动后的 `Control + 方向键` 快捷键注入。这套中间层能动、能切屏，但桌面切换不跟手、双指滚动无像素级平滑与惯性、不支持双指捏合缩放、不支持轻点点按（Tap to click），系统设置里也没有“触控板”面板。

用户确认采用**方案 A**：让键盘壳触控板在 macOS 眼里成为一块苹果内置多点触控板，把每根手指的坐标与状态直接交给苹果自己的多点触控驱动栈（`AppleMultitouchTrackpadHIDEventDriver` → `AppleMultitouchDevice` → 用户态 `HSTouchHIDService.plugin` + `MultitouchSupport.framework`），跟手动画、阻尼惯性、双指缩放、轻点点按、三指拖移及 `System Settings -> Trackpad` 设置面板全部由系统原生负责，并拿掉原有的鼠标与快捷键模拟中间层。

---

## 2. 范围界定（Goals, Non-Goals & Anti-Goals）

### 2.1 目标（Goals）
1. **接入苹果原生多点触控栈**：触控板在 IORegistry 中挂载 `AppleMultitouchTrackpadHIDEventDriver` → `AppleMultitouchDevice` → `AppleMultitouchDeviceUserClient`（由 `WindowServer` 内的 `HSTouchHIDService.plugin` 打开）。
2. **获得完整原生手势与交互体验**：
   - 单指跟手移动（享苹果原生触控板指针加速曲线）、轻点点按（Tap to click）与物理微动点按/拖拽；
   - 双指轻点或点按触发辅助点按（右键）、双指像素级平滑滚动与松手惯性动量、双指捏合缩放与旋转、双指智能缩放；
   - 三指/四指左右跟手切换桌面空间与全屏应用、上滑跟手进入调度中心（Mission Control）、下滑 App Exposé、捏合打开 Apps、三指拖移（可在系统设置内自由开关）。
3. **点亮系统设置“触控板”面板**：`System Settings -> Trackpad` 正常识别为内置触控板，跟踪速度、自然滚动、轻点点按、三指/四指手势选项实时生效。
4. **移除旧中间层并保持完整兼容**：在 macOS 路径拿掉 `wn8030_pointer_report*`、`wn8030_gesture*`、`wn8030_shortcut_reports` 中间层；保留键盘与多媒体键原有通用 HID 行为、保留 `ShengTouchpadTiming` 诊断属性（兼容 `local-tools/touchpad-timing.py`）以及 `count > 3` 原始 `0x19` 报文抓包日志；iPadOS 路径保持逐字节兼容。

### 2.2 非目标（Non-Goals）
1. **物理 Taptic Engine 震动与二段重压（Force Click）**：小米键盘壳触控板底部是传统机械微动开关，无线性马达与真实压力传感器，不做二段重压查词，也不虚构硬件马达反馈。
2. **键盘壳 `devauth` 身份认证**：6–8 分钟无认证失灵问题属于 `KeyboardProbe.cpp` 与安全世界链路（正通过 `cd23-nap` 与独立课题跟进），不在本方案中混改。
3. **iPadOS 触控板路径改造**：iPadOS 已有原生 `SmartCoverServiceFilter.plugin` 驱动标准 HID 手指集合，保持原样不动。

### 2.3 禁区与反目标（Anti-Goals）
1. **严禁让苹果内置键盘驱动误绑小米键盘**：不得把键盘接口与苹果触控板放在同一个 `Transport = "FIFO"` 或 Apple `VID/PID` 设备下导致 `AppleTopCaseDriverV2` 的 `Mac MTP Keyboard` 接管键盘并按 MacBook 的 `Fn`/Globe 表改乱键位。
2. **严禁引入未预链接的 `CFBundleIdentifier` 阻塞 IOKit 静默**：预链接闭合必须保证所有可能匹配的 `IOKitPersonalities` 指向的目标驱动均已在核内，不得重现 `IOKit never went quiet` 启动挂起。
3. **严禁在 `MTCompactV7` 报文中漏调长度或混入非法槽位号**：Feature Report 必须通过 `setLength` 返回真实字节数，触点 `identifier` 必须严格落在 `1..15`。

---

## 3. 逆向实证依据与硬件约束（Verified Binary Facts & Constraints）

以下事实均已通过反汇编 `26C5035r` `kernelcache.decompressed`、宿主 macOS 27 `MultitouchSupport.framework`、`HSTouchHIDService.plugin`、`PreferencePanesSupport.framework` 及真机 M5 MacBook `ioreg` 逐字节核实：

### 3.1 内核匹配与预链接闭合（`26C5035r` `kernelcache.decompressed`）
- `profile.toml` 现已预链接 `com.apple.driver.AppleMultitouchDriver`、`com.apple.driver.AppleTopCaseHIDEventDriver`、`com.apple.driver.AppleInputDeviceSupport` 与 `com.apple.driver.AppleHIDKeyboard`。
- 带 `"HSTouchHIDService" = true` 的现代触控板匹配表位于无代码（codeless）扩展 **`com.apple.driver.AppleTopCaseDriverV2`** 中（外部依赖仅 `AppleMultitouchDriver` + `IOHIDFamily` + `kpi.*`）。其中 **`Mac MTP MT - Mac17,11`** 与兜底项 **`Mac MTP MT - TopCase - MTP`** 匹配条件为：
  - `IOProviderClass = "IOHIDInterface"`
  - `Transport = "FIFO"`
  - `DeviceUsagePairs = [{"DeviceUsagePage": 1, "DeviceUsage": 2}]`
  - 并自带最优免握手属性：`BuildAMDAtStart = True`、`BuildAMDWithMTInit = False`（启动即创建 `AppleMultitouchDevice`，不等待 `{0x60, 0x02}` 初始化包）、`SupportReportInfo = False`、`UnleashUnsupported = True`、`TrackpadEmbedded = True`、`MT Built-In = True`、`MTPowerStatsDisable = True`、`HSTouchHIDService = True`、`parser-type = 1000`、`parser-options = 39`、`ApplePreferenceIdentifier = "com.apple.AppleMultitouchTrackpad"`、`ApplePreferenceCapability = 2`。
- `AppleTopCaseDriverV2` 本身无代码段（**占 `0` 字节 `__PRELINK_TEXT`**），但其 185 条 `IOKitPersonalities` 中混有指向未预链接 kext（如 `com.apple.driver.AppleActuatorDriver`、`com.apple.driver.AppleUSBTopCaseDriver`、`com.apple.driver.AppleUSBHostMergeProperties`）的条目。实测核验发现：不能通过强行把 `AppleActuatorDriver` 塞进 `roots` 来解决，因为 `AppleActuatorDriver` 的 `__TEXT`（`0xfffffe0007375980..0xfffffe000737774c`）恰好切掉了 `__PRELINK_TEXT` 中唯一能容纳原生 XNU `__TEXT`（`0x1da038` 字节）的连续空洞尾部（使最大空洞从 `0x1db750` 缩至 `0x1d9980`，差 `0x6b8` 字节溢出）。正确且零空间开销的做法是：**只将无代码的 `com.apple.driver.AppleTopCaseDriverV2` 纳入 `profile.toml` `roots`，并在 `UniXNU/kits/XnuPrelink/fileset_emit.py` 的 `rebase_collection` 中自动剔除 `IOKitPersonalities` 里目标 `CFBundleIdentifier` / `CFBundleIdentifierKernel` 不在 `closure` 内的悬空 personality 条目**——既保住 `__PRELINK_TEXT` 空洞，又彻底杜绝任何悬空驱动阻塞 IOKit 静默（即便插入真 Apple 外设也不会挂死匹配）。

### 3.2 Feature Report 握手协议（`AppleMultitouchDevice::_cacheDeviceProperties` & `decodeDeviceProperty`）
- 内核 `AppleMultitouchHIDEventDriverV2::simpleGetReport`（`0xfffffe000987c7e0`）向 `IOHIDDevice::getReport(buffer, kIOHIDReportTypeFeature, id)` 传入容量 1024、`setLength(521)` 的 `IOBufferMemoryDescriptor`，**在 `getReport` 返回后通过 `buffer->getLength()` 读取实际报告总长度 `1 + payload_len`，并跳过首字节 `buffer[0]`（Report ID）将剩余 `payload_len` 字节交给 `decodeDeviceProperty`**。因此 `getReport` **必须先对 `report` 调用 `setLength(1 + payload_len)` 再写入 `[id, payload...]`**。
- `_cacheDeviceProperties` 先尝试可选 TLV 聚合报告 `0xDB`（返回 `kIOReturnUnsupported` 即跳过），随后依次读取 6 个独立 Feature Report：
  1. **`0xD1`（Family ID，负载 1B）**：`0x6e`（`110`，与 Apple Silicon M5 内置 FIFO 触控板一致；缺此项 `MTDeviceStart` 报 `familyID is invalid` 并中止启动）。
  2. **`0xD3`（`rDEVICE_BASIC_INFO`，负载 14B）**：`[0] = 0x01`（Little-Endian），`[1] = 18`（`Sensor Rows`），`[2] = 26`（`Sensor Columns`），`[3..4] = {0x07, 0x95}`（大端 `bcdVersion = 1941`），`[5..7] = 0`，`[8..11] = {0x00, 0x04, 0x00, 0x00}`（小端 `Max Packet Size = 1024`），`[12] = 0`（`ExtendedFeatures`），`[13] = 0`。
  3. **`0xD9`（`Sensor Surface Descriptor`，负载 16B，`_MTParseSensorSurfaceDescriptor` 强制要求长度严格等于 16）**：
     - `[0..3]` 小端 `uint32`：`Sensor Surface Width = 9350`（对应小米触控板真实宽度 `93.50 mm`，单位 `0.01 mm`）；
     - `[4..7]` 小端 `uint32`：`Sensor Surface Height = 5550`（对应真实高度 `55.50 mm`，单位 `0.01 mm`）；
     - `[8..9]` 小端 `int16`：`minX = -4674`；
     - `[10..11]` 小端 `int16`：`minY = 0`；
     - `[12..13]` 小端 `int16`：`maxX = +4674`；
     - `[14..15]` 小端 `int16`：`maxY = +5550`。
  4. **`0xD0`（`Sensor Region Descriptor`，负载 15B）**：采用 Apple Silicon 内置 FIFO 触控板实机描述块 `{0x02, 0x01, 0x00, 0x10, 0x01, 0x00, 0x1a, 0x00, 0x02, 0x10, 0x02, 0x01, 0x0c, 0x02, 0x00}`。
  5. **`0xA1`（`Sensor Region Param`，负载 6B）**：`{0x00, 0x00, 0x04, 0x00, 0x00, 0x02}`。
  6. **`0x7F`（`Critical Errors`，负载 2B）**：`{0x00, 0x00}`。

### 3.3 输入帧格式：`MTCompactV7`（Report ID `0x31 = 49`）
- 内核 `AppleMultitouchTrackpadHIDEventDriver`（`0xfffffe0009f23b10`）与 `AppleMultitouchHIDEventDriverV2`（`0xfffffe000987c208`）以及用户态 `MultitouchSupport`（`parser-type = 1000` 下的 `MTParse_CompactV7BinaryPath` `0x1a74fcc74`）均原生支持 **Report ID `0x31`**。
- 总长度为 **`4 + 9 * N` 字节**（`0 <= N <= 15`，单帧最大 `4 + 15 * 9 = 139` 字节，容纳最多 15 个活跃或同帧退休槽位；当 `N == 0` 时仅 4 字节头，`MTParse_CompactV7BinaryPath` 在 `0x1a74fce00` 明确支持 4 字节空触点帧并返回有效）：
  - **4 字节帧头（`MTCompactV7HeaderUnpack` `0x1a74fc920` & 时间基 `0x1a74f749c`）**：
    - `hdr[0] = 0x31`；
    - `hdr[1..3]`（小端 24-bit `hdr_word`）：
      - `bit 0`：`button`（物理微动按下为 `1`，松开为 `0`）；
      - `bit 1`：`multireport/suppress`（置 `0`）；
      - `bit 2`：保留标志（置 `0`）；
      - `bits 3..23`：**21-bit 毫秒时间戳 `now_ms & 0x1fffff`**（反汇编 `0x1a74f749c` 证实内部时间基为 `12000 ticks/s`，`delta_ts * 12` 直接折算帧间隔，故 `1 tick` 严格等于 **`1 ms`**，并在 `0x1a74fcc1c` 自动解缠 21-bit 回绕）。
  - **每根手指 9 字节（`MTCompactV7BinaryContactUnpack` `0x1a74fc988`）**：
    - 坐标换算：`MTCompactV7BinaryContactUnpack` 将 13-bit 有符号整数 `(raw_x, raw_y)` 解包为 `mt_x = sext13(raw_x) * 2`、`mt_y = sext13(raw_y) * 2 + 5000`（单位均为 `0.01 mm`）。对应经 `wn8030_touchpad_report` 翻转后 `x ∈ [0, 3047]`（向右增大）、`y ∈ [0, 2031]`（远离用户向转轴增大）：
      - `raw_x = (int32_t)((x * 4674 + 1523) / 3047) - 2337` → `mt_x ∈ [-4674, +4674]`；
      - `raw_y = (int32_t)((y * 2775 + 1015) / 2031) - 2500` → `mt_y ∈ [0, +5550]`；
    - 位域布局（`c[0..8]`）：
      - `c[0] = raw_x & 0xff`；
      - `c[1] = ((raw_x >> 8) & 0x1f) | ((raw_y & 0x07) << 5)`；
      - `c[2] = (raw_y >> 3) & 0xff`；
      - `c[3] = ((raw_y >> 11) & 0x03) | ((finger_type & 0x07) << 2) | ((state & 0x07) << 5)`：
        - `finger_type`：有效手指填 `2`（Index/常规手指）；
        - `state`：新落下首帧填 `3`（`MakeTouch`），持续接触帧填 `4`（`Touching`），抬起帧填 `7`（`OutOfRange`）；
      - `c[4] = touchMajor`：接触中填 `100`（解包约 `8.00 mm`），抬起帧（`state == 7`）填 `0`；
      - `c[5] = touchMinor`：接触中填 `100`（解包约 `7.00 mm`），抬起帧填 `0`；
      - `c[6] = size`：接触中填 `30`，抬起帧填 `0`；
      - `c[7] = pressure`（反汇编 `HSTouchHIDService` `0x1087c8..0x108810` 核实：`c[7] < 128` 时解包力值为 `2 * c[7]` 克；Stage 1 普通点按激活阈值为 `125g`（中）/ `170g`（重）、释放阈值为 `93.75g`；Stage 2 Force Click 重压阈值为 `300g`）：
        - 抬起帧（`state == 7`）填 `0`；
        - 普通轻触未按微动（`button == 0`）填 **`10`**（`20g < 93.75g`，绝不误触发点按）；
        - 物理微动按下（`button != 0`）时，仅对主触点（本帧第一个接触中的槽位）填 **`100`**（`200g`），其余触点仍填 **`10`**（`20g`）：无论单指点按（`200g`）还是双指右键点按（合力 `220g`、单指峰值 `200g`），均稳定越过 `170g`（兼容轻/中/重三档设置）且严格低于 `300g`（绝不误触发二段重压查词）！
      - `c[8] = (slot_id & 0x0f)`：`slot_id ∈ [1, 15]`，bit 4（未知速度抑制位）与高 3 位角度均置 `0`。

### 3.4 系统设置面板识别（`PreferencePanesSupport` `MTTGestureBackEnd`）
- 反汇编 `-[MTTGestureBackEnd builtInTrackpadType]`（`0x2142f5978`）证实：当 `VendorID = 0, ProductID = 0`（与真机 Apple Silicon 内置触控板相同）时，`MTTGestureBackEnd` 通过 `IOPropertyMatch = {"ApplePreferenceIdentifier": "com.apple.AppleMultitouchTrackpad"}` 命中服务并返回 `builtInTrackpadType = 1`；无物理 `AppleActuatorDevice` 实例时自动隐藏触感反馈强度滑块，其余所有手势开关均完整可用。

---

## 4. 方案对比与选型结论（Approaches）

| 方案 | 核心做法 | 优势 | 劣势与风险 | 结论 |
| --- | --- | --- | --- | --- |
| **方案 A（已选定）**：双 `IOHIDDevice` 拆分 + `AppleTopCaseDriverV2` `MTCompactV7` (`0x31`) 原生触控板模拟 | 键盘留在 `ShengKeyboardCover`（`I2C`），触控板拆出 `ShengTrackpadCover`（`FIFO`）匹配 `Mac MTP MT`，回答 6 个静态 Feature Report 并输出 `0x31` 触点帧 | 一次到位获得跟手切屏、像素级惯性滚动、捏合缩放、轻点点按、三指拖移及系统设置触控板面板；移除全部鼠标/快捷键模拟中间层；即使硬件最多报 3 指也可直接在系统设置切为原生三指手势 | 需在 `Wn8030.c` 实现多包拼帧与 `1..15` 槽位生命周期状态机（纯 C 主机可完整单测） | **采用** |
| **方案 B**：保留鼠标模拟中间层，额外建内核 `IOHIDEventService` 直接派发 `Digitizer → DockSwipe → Velocity` 事件树 | 在驱动里自己算滑动进度与松手速度，组装苹果私有三层 `IOHIDEvent` 推入事件队列 | 不接触 `MultitouchSupport` 包格式 | 需额外维护内核 `IOHIDEventService` PAC 虚表或劫持 `dispatchEvent`；手写锁轴/回弹物理曲线体验难调；仍无双指惯性滚动、捏合缩放、轻点点按和系统设置面板 | 放弃 |
| **旧方案（离散快捷键）**：认出四指滑动后注入 `Control + ←/→/↑` 键盘报文 | 纯键盘 HID 快捷键触发 | 代码最少 | 画面完全不跟手，其他多指体验与鼠标滚轮均停留在基础模拟水平 | 被本方案取代 |

---

## 5. 详细架构与模块设计（Architecture & Component Design）

```
WN8030 I2C 帧 (KeyboardProbe.cpp，零接口改动)
   │
   ├─ 0x05 键盘 / 0x06 多媒体键 ──► ShengKeyboardCover : IOHIDDevice
   │                                (Transport="I2C", VID=0x15d9, PID=0x00a3, HIDDefaultBehavior=true)
   │                                 └─► AppleUserHIDEventDriver (原样驱动键盘与 Caps Lock LED)
   │
   └─ 0x19 触控板原始报告 ──► wn8030_touchpad_report (Y 翻转 + 无置信度手掌抬起)
                              │
                              ▼
                        wn8030_mt_report (Wn8030.c 纯 C 核心：PTP 多包拼帧 + 1..15 槽位跟踪 + 60ms 丢帧跳变退休)
                              │  产出 0..2 帧 0x31 MTCompactV7 报文 (4 + 9*N 字节)
                              ▼
                        ShengTrackpadCover : IOHIDDevice (由 ShengKeyboardCover 内部托管生命周期)
                        (Transport="FIFO", VID=0, PID=0, UsagePage=1/Usage=2, 6 个静态 Feature Report)
                              │
                              ▼
                        IOHIDInterface
                         └─► AppleMultitouchTrackpadHIDEventDriver (AppleTopCaseDriverV2: Mac MTP MT)
                              └─► AppleMultitouchDevice (Family ID=110, 93.50×55.50 mm)
                                   └─► HSTouchHIDService.plugin + MultitouchSupport.framework (WindowServer)
                                        └─► 跟手桌面切换 / 调度中心 / 惯性滚动 / 捏合缩放 / 轻点点按 / 系统设置面板
```

### 5.1 组件 1：内核预链接纳入无代码 `AppleTopCaseDriverV2` 并裁剪闭包外悬空 Personality（`UniXNU`）
- 在 `UniXNU/kits/XnuPrelink/fileset_emit.py` 的 `rebase_collection` 中：当 `closure is not None` 且保留条目的 `IOKitPersonalities` 为字典时，遍历并移除所有目标驱动（`CFBundleIdentifierKernel` 优先，否则 `CFBundleIdentifier`）不在 `closure` 内且不属于 `com.apple.kernel` / `com.apple.kpi.*` 的悬空 personality 条目；在 `kits/XnuPrelink/test_fileset_emit.py` 增补单测覆盖该裁剪行为。
- 在 `UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml` 的 `["kernel"."prelink"].roots` 列表中添加 `"com.apple.driver.AppleTopCaseDriverV2"`（**不添加 `AppleActuatorDriver`**，保留 `__PRELINK_TEXT` 连续空洞）。
- 在 `UniXNU/tests/macos/test_macos27_system_integration.py` 增加主机测试，校验 `com.apple.driver.AppleTopCaseDriverV2` 在 `roots` 中，且在 `kernelcache.decompressed` 可用时验证 `rebase_collection` 保留了 `Mac MTP MT - Mac17,11` / `Mac MTP MT - TopCase - MTP` 并裁剪掉指向 `AppleActuatorDriver` 与 `AppleUSBTopCaseDriver` 的悬空 personality。

### 5.2 组件 2：`Wn8030` 纯 C 多点触控帧组装与 `MTCompactV7` 编码器（`UniXNU-sheng`）
- **清理旧中间层**：从 `package/Wn8030.h` 与 `package/Wn8030.c` 移除仅服务于旧 macOS 模拟层的 `struct wn8030_pointer`、`wn8030_pointer_report*`、`struct wn8030_gesture`、`wn8030_gesture*`、`wn8030_shortcut_reports`（保留 `WN8030_GAP_BUCKETS`、`wn8030_gap_bucket`、`WN8030_POINTER_GAP_MS` 供 `ShengTouchpadTiming` 诊断延续使用）。
- **新增纯 C 状态机 `struct wn8030_mt` 与 `wn8030_mt_report`**：
  1. **多包混合模式拼帧（支持 1–8 指，抗手掌过滤不死等）**：
     - 单包 `0x19` 报告固定含 3 个槽位（`WN8030_TOUCHPAD_FINGERS = 3`）与末尾总触点数 `count = touchpad[20]`。
     - 当 `count <= 3` 且当前无待拼帧（或 3 个槽位均无手指接触且 `count > 0`）：本包即为完整单包帧，立即结算。
     - 当 `count > 3`（截断至 `capped = min(count, WN8030_MT_MAX_FINGERS)`，`WN8030_MT_MAX_FINGERS = 8`）：若此前已有未拼完的残帧，先将残帧结算进输出批次；随后开启新拼帧窗口，按 Windows PTP 混合模式每包 3 槽规律计算剩余续包数 **`staged_packets_left = (capped - 1) / 3`**（`count = 4..6` 固定再等 `1` 包，`count = 7..8` 再等 `2` 包——不依赖本包经 `wn8030_touchpad_report` 抬起手掌后剩几个有效触点，避免因手掌被过滤而永远凑不够 `expected` 死等！）。
     - 当 `staged_packets_left > 0` 期间收到 `count == 0` 且至少有 1 个接触槽位的续包：将新手指按 `contact_id` 去重追加进 `staged[]` 并递减 `staged_packets_left`，归零即刻结算输出完整多指帧；若中途收到新的 `count > 0` 首包、全抬空包、或距首包到达已超过 `8 ms`（即硬件实际不发 `count == 0` 续包），先立即结算已收集的 `staged[]` 帧再处理新包，保证任何固件行为下均不丢帧、不卡死。
  2. **15 槽位映射与 60 ms 丢抬手帧跳变保护**：
     - 维护最多 `WN8030_MT_SLOTS = 15` 个活跃槽位（对应 4-bit `slot_id = 1..15`，彻底隔离 `WN8030` 可能发出的 `contact_id = 0` 或 `> 15`）。
     - 若距上一帧间隔 `now_ms - state->at_ms > WN8030_POINTER_GAP_MS (60 ms)` 且同一 `contact_id` 的位置曼哈顿跳变 `|dx| + |dy| > WN8030_MT_JUMP_COUNTS (300 counts ≈ 9 mm)`：判定中间丢失过一次抬手帧，递增 `state->restarts`，将该旧槽位标为本帧 `state = 7`（在旧坐标抬起退休），同时为当前新坐标分配**另一个空闲的新 `slot_id`** 以 `state = 3`（`MakeTouch`）落下！这样既消除丢抬手帧引起的跨屏闪移，又保证手指原地停顿（如四指切屏停在半途观察再继续滑，`|dx| + |dy| <= 300`）时槽位不断开、手势不中断。
  3. **帧生成、立即空帧收敛与空闲抑制**：
     - 新出现的触点首帧发 `state = 3`（`MakeTouch`），后续帧发 `state = 4`（`Touching`）；上一帧在位而本帧消失的触点发一帧 `state = 7`（`OutOfRange`，最后已知坐标，半径/面积/压力全 0）后释放槽位。
     - **同次调用尾随 4 字节空帧收敛（关键）**：反汇编 `MultitouchSupport`（`mt_CleanupOldPaths` → `MTAlg_IssueContactFrameCallbacks`）确认，携带 `state = 7` 触点记录的那一帧不会立即把内部 `path->state` 清零，必须再收到一帧不含该槽位的后续帧才会触发最终 0 触点回调；而 `WN8030` 抬手或 `KeyboardProbe.cpp` 的 `releaseInputs()`（合盖/翻折/断链）只会发**单次**全抬 `0x19` 报告随后静默。因此：每当本帧产生了 `state = 7` 抬起记录、且结算后在位接触槽位数为 `0` 且 `button == 0` 时，**`wn8030_mt_report` 必须在同一次调用中紧接 `state = 7` 帧之后立即追加产出一帧 4 字节纯空帧 `{0x31, 0, ts+1...}`**！此后若再收到连续全空且 `button == 0` 的报告则返回 `0` 帧（不重复刷空包）。
     - 单帧最大字节数定为 `WN8030_MT_MAX_REPORT = 144`（容纳全部 15 个槽位同帧出现，如多个旧槽位 `state = 7` 退休同时多个新槽位 `state = 3` 落下，`4 + 15 * 9 = 139 <= 144`）；一次 `wn8030_mt_report` 调用最多产出 **`WN8030_MT_MAX_OUT = 3` 帧**（极端情况：`[0]` 冲刷上一轮未拼满的 `count > 3` 残帧 + `[1]` 全抬 `state = 7` 帧 + `[2]` 尾随 4 字节空收敛帧；常规情况产出 0、1 或抬手收尾时的 2 帧）。

### 5.3 组件 3：`KeyboardCover.cpp` 双设备拆分与探针零侵入集成（`UniXNU-sheng`）
- **`KeyboardProbe.cpp` 保持零改动**：继续通过 `sheng_keyboard_cover_allocate`、`sheng_keyboard_cover_input`、`sheng_keyboard_cover_enable`、`sheng_keyboard_cover_tick`、`sheng_keyboard_cover_output_sink` 五个 C 函数驱动。
- 在 `KeyboardCover.cpp`（`#if NATIVE_COVER_POINTER` 分支，可重命名宏为 `NATIVE_COVER_MACOS`）中：
  1. **`ShengTrackpadCover : public IOHIDDevice`**：
     - 仅重写与 `ShengKeyboardCover` 完全相同的 11 个 `IOHIDDevice` 虚函数（`build-gop-legacy-display-27.py` 自动扫描 `KeyboardCover.o` 中全部 `__ZTV` 虚表完成 PAC 签名校验与原始槽位绑定，无需改构建脚本）。
     - `start(provider)` 中不设 `HIDDefaultBehavior`，设置 `setProperty("Built-In", true)`，调用 `IOHIDDevice::start(provider)`；`newTransportString()` 返回 `"FIFO"`，`newProductString()` 返回 `"Apple Internal Keyboard / Trackpad"`，`newVendorIDNumber()` 与 `newProductIDNumber()` 返回 `0`。
     - `newReportDescriptor` 返回包含 Mouse (`0x01/0x02`, Report `0x02`)、Touch Pad (`0x0D/0x05`, Report `0x3F`) 与 Vendor Multitouch (`0xFF00/0x0C`, Input Report `0x31` 144B + Feature Reports `0xD1, 0xD3, 0xD9, 0xD0, 0xA1, 0x7F`) 的报告描述符；输入缓冲区容量设为 `kLongestTrackpadReport = 144`（足够容纳 15 个槽位同帧并发 `4 + 15 * 9 = 139` 字节）。
     - `getReport` 对 `kIOHIDReportTypeFeature` 按 `options & 0xff` 返回上述 6 张静态表（格式 `[id, payload...]`，先调 `report->setLength(total)` 再 `writeBytes`），其余 ID（含 `0xDB`）返回 `kIOReturnUnsupported`；`setReport` 对输出/特征设置静默返回 `kIOReturnSuccess`（避免用户态或驱动写配置报错）。
  2. **`ShengKeyboardCover : public IOHIDDevice`**：
     - **先子后父的原子启动与安全回滚顺序（关键）**：在 `ShengKeyboardCover::start(provider)` 中，完成自身 `inputLoop`、`gate`、`inputReport` 与 `HIDDefaultBehavior` 属性准备后，**先分配并启动 `ShengTrackpadCover`（`init()` → `attach(provider)` → `start(provider)`），成功后再调用自身 `IOHIDDevice::start(provider)`**。原因：`IOHIDDevice::start(provider)` 内部会调用 `registerService()` 触发异步 `IOCatalogue` 匹配，而 `KeyboardProbe.cpp` 在 `start()` 返回 `false` 时只调 `detach()` + `release()` 不调 `terminate()`；先启动 `trackpad` 可保证 `trackpad` 任一步失败时 `this` 尚未注册；若 `this->IOHIDDevice::start(provider)` 随后失败，则对已启动的 `trackpad` 执行 `trackpad->terminate()` + `OSSafeReleaseNULL(trackpad)`，做到两条失败路径均零悬空注册、零内存泄漏。
     - 在 `stop(provider)` 中先对 `trackpad` 执行 `terminate()` 并 `OSSafeReleaseNULL(trackpad)`。
     - `submit(bytes, length)`：键盘（`0x05`）和多媒体键（`0x06`）照旧交由 `ShengKeyboardCover` 自身 `deliver`；触控板（`0x19`，21 字节）先保留头 4 次 `count > 3` 及其下一包的十六进制 `IOLog` 抓包日志，再经 `wn8030_mt_report` 生成 `0x31` 帧交给 `trackpad->deliver` 提交，并照旧每秒及每次 `tick()` 在 `ShengKeyboardCover` 上发布 `ShengTouchpadTiming`（layout 1：`words[1]=reports`、`words[2]=mt.sent`、`words[3]=mt.restarts`、`words[4..11]=mt.gaps`、`words[12..28]=native_keyboard_stats`）。
     - 当合盖或翻折到背面时，`KeyboardProbe.cpp` 的 `releaseInputs()` 会发送全零 `0x19` 报告，`wn8030_mt_report` 自动把所有在位手指以 `state = 7` 抬起并放开微动按键。

---

## 6. 本方案拟定的工程默认决策与留给实现阶段的细节

### 6.1 拟定的默认工程决策（供用户审阅）
1. **采用 `Transport = "FIFO"` + `VID = 0, PID = 0` 匹配 `Mac MTP MT`**：相比伪造 USB/SPI `VID=0x05ac, PID=0x0265/0x0340`，`Mac MTP MT` 原生开启 `BuildAMDAtStart = True`、`SupportReportInfo = False`、`UnleashUnsupported = True` 与 `MT Built-In = True`，免去多余初始化握手且不会显示外置蓝牙触控板配对按钮或假电量。
2. **只预链接无代码 `AppleTopCaseDriverV2`，并在 `fileset_emit.py` 自动裁剪闭包外悬空 personality**：避免 `AppleActuatorDriver` 切碎 `__PRELINK_TEXT` 唯一大空洞引发预链接布局溢出，同时在工具层一劳永逸消除 `AppleActuatorDriver` / `AppleUSBTopCaseDriver` 悬空引用。
3. **直接替换刚写好的离散快捷键中间层（不改写历史，用新的正向提交演进）**：保持 Git 历史线性可追溯，主机单测同步迁移到校验双设备、6 个 Feature Report 与 `0x31` `MTCompactV7` 报文解包不变量。

### 6.2 留给实现阶段自主决定的细节（Left to the Builder）
1. `wn8030_mt` 内部暂存结构体字段命名与单次调用输出最多 3 帧缓冲的传递形式（例如固定三帧结构体 `struct wn8030_mt_batch` 含 `count`、`len[3]`、`bytes[3][WN8030_MT_MAX_REPORT]`）。
2. `MockHid.h` 中为测试双 `IOHIDDevice` 实例新增的区分标记（例如在 `handleReport` 记录中同时记下发送方 `IOHIDDevice *` 指针及 `setProperty(const char *, bool)` 属性表）。
3. 构建输出的新测试镜像按构建时刻工作区最新编号顺延（例如当前已有 `cd24`，顺延命名为 `cd25-s2` 与带 `keyboard-nap=300` 的 `cd25-nap`）。

---

## 7. 验证矩阵（Verification Matrix）

1. **主机测试（ASan + UBSan）**：
   - `UniXNU`：`tests/macos/test_macos27_system_integration.py`、`tests/build`、`check-unixnu.py` 全绿；
   - `UniXNU-sheng`：
     - `check-wn8030-host.py`：用独立解包断言逐位核对 `MTCompactV7` 帧头（21-bit ms 时间戳回绕、微动按键位）、坐标四角极值（`(-4674, 0)` 到 `(+4674, +5550)`）、单指/双指/四指分包拼帧、不发续包时的超时/顶出兜底、抬起 `state = 7` + 4B 空帧收敛、60 ms 丢抬手跳变退休与原地停顿保持、微动按下时主指 `200g` / 其余指 `20g` 力值规则；
     - `check-keyboard-cover-host.py`：iPadOS（5200 项检查零回归）与 macOS（双设备生命周期、启动失败全路径零泄漏、6 个 Feature Report `setLength` 与字节精确匹配、键鼠并发线程安全、`ShengTouchpadTiming` 记录兼容）；
     - `check-log-formats.py`、`check-keyboard-service-host.py`、`check-keyboard-link-host.py`、`porting-record.py check` 全部通过。
2. **单独编译与完整构建**：
   - `Wn8030.c` 经 `local-tools/kernel-compile-check.py` 编译 `rc 0`；
   - `./unixnu build kernel payload --os macos-27` 退出码 `0`（`build-gop-legacy-display-27.py` 校验 `ShengKeyboardCover` 与 `ShengTrackpadCover` 两张 `IOHIDDevice` 虚表 PAC 签名全部通过），`macho-string-section.py` 核对新增日志格式串位于 `__TEXT,__cstring`。
3. **实机验证（仅在获用户当次明确同意后执行 `fastboot boot`）**：
   - `ioreg -r -c AppleMultitouchDevice -l` 确认 `Family ID = 110`、`Sensor Surface Width = 9350`、`Sensor Surface Height = 5550`、`AppleMultitouchDeviceUserClient` 已由 `WindowServer` 打开；
   - 验证单指移动、轻点点按、物理点按拖拽、双指右键、双指平滑滚动与惯性、双指捏合缩放、三/四指左右跟手切换桌面与全屏窗口、上滑跟手进入调度中心，以及 `System Settings -> Trackpad` 面板设置项生效；
   - 读取统一日志中 `touchpad report` 十六进制行，确认硬件 4 指报告的真实分包形态。
