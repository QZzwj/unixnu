# Focus Pen 交互优化实施计划（参考 Allenwdk/NativeFocusPenPro）

日期：2026-12-03  
目标设备：Xiaomi Pad 6S Pro（`sheng`，SM8550，12 GiB）+ macOS 27.3（`26C5035r`）  
参考实现：[`Allenwdk/NativeFocusPenPro`](https://github.com/Allenwdk/NativeFocusPenPro)（`30cd94f`，`BSD-2-Clause-Patent`）  
上游核查结论（2026-12-03）：已检索 `UniXNU/*`（Open PR `ShengHidInput#7`、`UniXNU-sheng#163`、`UniXNU#340`，本地已合入）、`CrossDarwin/*`、`rponeawa/*`，均无针对 `sheng` macOS 的 BLE 低延迟连接参数协商、笔画/离屏提笔冻结状态机、边缘失帧桥接或 BLE `180F`/`2A19` 统一电量发布实现。

---

## 1. 现状痛点与对照取舍

| 维度 | `sheng` 现状痛点 | `NativeFocusPenPro` 方案 | `sheng` macOS 27.3 适配策略 |
|---|---|---|---|
| **BLE 压感/按键延迟** | 实测 p95 103 ms、最大 311 ms 批量到达（`reports/focus-pen-macos.md`），导致落笔慢、抬笔粘滞、按键迟钝 | `CBCentralManager` 监控 `didUpdateConnectionParameters:` 并请求 `setDesiredConnectionLatency:-8`（`Low-Fixed`），慢连接限次重试（≤2 次） | **完全引入**：在 `xiaomi-pen-status.m` 增加严格 ABI 校验的 `setDesiredConnectionLatency:-8` 与参数回调限次重试，并对已配对且 HID 在线的笔保持非侵入 CoreBluetooth 客户端句柄 |
| **笔画中途丢帧断线** | `TouchProbe.cpp` 固定 `penTimeout=100 ms` 且 `misses >= 2`（仅 16 ms）直接 `releasePen()`，倾斜/边缘偶发丢帧直接扯断笔画或拖拽 | `UkePenStroke.h` 分离悬停（100 ms）与按压（150 ms / 500 ms）坐标超时，`EdgeContact` 边缘容错 | **核心适配**：新增 `package/TouchPenStroke.h`，按悬停（100 ms / 2 帧）vs 按压（150 ms，BLE 活跃 200 ms，边缘 300 ms）分离超时；按压中途 THP 失帧时即时重采 BLE，若 BLE 已归零立刻抬笔，若仍正压则保活笔画；`assert_wait_deadline` 按压时每 25 ms 检查 BLE 抬笔 |
| **抬笔回勾 / 误拖** | `NativeHidInput::sendPen()` 抬笔帧用最新悬停坐标发 `MouseUp` 与 Digitizer 抬笔，手腕抬起偏移导致笔画尾勾与小按钮误拖 | `UkePenHover.cpp:315-342` 在 `lifting` 帧冻结于 `(lastX, lastY)` 收尾，下一帧悬停再自由移动 | **完全引入**：在 `TouchProbe.cpp`（`StrokeState`）和 `NativeHidInput.cpp`（`penWasContact` + `penLastContactX/Y`）双层冻结抬笔坐标于最后有效接触点 |
| **BLE 压感过期窗口与快点** | 固定 500 ms 过期，BLE 意外断流时容易出现半秒“粘滞拖拽”；无历史样本去重 | `PressureHistory` 32 槽环形缓冲、`forOnset` 8 ms 前瞻 / 16 ms 等待防止旧笔画压感串扰、`pressureMaxAgeNs = 240 ms` | **自适应引入**：保留 `TouchPen.h` 500 ms 兜底；在 `TouchPenStroke.h` 引入 `PressureHistory` + `BleCadence`（连续 ≥3 帧间隔 < 60 ms 自动收紧至 240 ms，退回慢间隔时平滑恢复 500 ms）与 `lastZeroBleNs` 防旧压感串扰 |
| **侧键/焦点键响应** | `penActionTick` 25 ms 轮询才发快捷键，悬停 120 Hz 时快按可能延迟 25 ms 甚至漏检 | 原始 HID 低延迟通道实时处理手势 | **内核优化**：`NativeHidInput::sendPen()` 在按键变化时经 `inputLoop` 串行即时触发快捷键（8.3 ms），并共享去重 `penPrevButtons`；离屏 `penActionTick` 由 25 ms 收紧至 15 ms |
| **取下笔后电量消失** | `xiaomi-pen-status.m` 仅读 `ShengBattery` 磁吸 PMIC `Soc`，取下写字即显示“电量未知”，系统电池组件不可见 | 订阅 BLE `180F`/`2A19` 电量服务，与 PMIC 磁吸/充电态合并，并通过 `IOPowerSources` 发布系统配件电源 | **完全引入**：新增 `PenBatteryPolicy.h` 合并 PMIC（磁吸/充电电流 `TxIout`）与 BLE `180F`/`2A19` 电量，驱动菜单栏/设置页/灵动胶囊并弱链接发布 `IOPowerSources`（无权限时静默降级不报错） |
| **Focus Pen Pro (`0x5081`) 兼容** | `PenBlePressure.h` 仅收 2 字节 Report 5；`NativeHidInput.cpp`/`FocusPenKeymap.h` 仅按 `0x4d80` 处理 | 支持 P81c `0022:5081` 14 字节 Report 5（0..16383）及 Report 2 `0x58` 双击 / `0x6e` 捏合 | **增量兼容**：保留 M80p `0x4d80` 100% 不变，同时在 `PenBlePressure.h`/`NativeHidInput.cpp`/`FocusPenKeymap.h` 兼容 `0x5081` 14 字节压感（线性缩放到 `0..8191`）、`"BluetoothLowEnergy"` 传输名与 `0x58` 双击键 |
| **不盲目照搬的 `uke`/iPadOS 专有项** | `sheng` N81A 已有标定电极中心与边缘外推（`TouchPen.h`），无硬件 `panelTip` 位，无 `SpringBoard` / `PencilPairingAngel` | CSOT 硬编码边缘偏移（253/280/490/536）、`panelTip(0x10, 0)`、FE10/FE11 120Hz 槽位与马达 | **不照搬**：不对已标定 `sheng` 直线边缘做未实测坐标形变；不引入 `uke` 专用 `FE10` 固件协议与 iPadOS 私有 XPC |

---

## 2. 涉及文件与仓库

1. **`UniXNU-sheng/drivers/ShengHidInput/`（子模块）**
   - `PenBlePressure.h`：增加 `sheng_pen_ble_decode_pressure_for_pid()` 支持 P81c `0x5081` 14 字节 Report 5（0..16383 → 0..8191），保留 M80p 行为不变。
   - `PenMotion.h`：One Euro 滤波器断帧复位阈值微调为 150 ms（与 `pressedPositionAgeNs` 对齐）。
   - `NativeHidInput.cpp`：
     - `penBle` 兼容 `0x5081`、`"BluetoothLowEnergy"` 与 `0x58` 双击键；
     - `sendPen()` 抬笔点坐标冻结（`penWasContact` / `penLastContactX` / `penLastContactY`）；
     - 120 Hz 在屏按键边沿串行分发 + 离屏 `penActionTick` 收紧至 15 ms。
   - `test_pen_send.py`（新增）：主机 ASan/UBSan 测试 `NativeHidInput::sendPen()` 抬笔冻结、防尾勾、120 Hz 按键去重与 `PenBlePressure.h`（M80p + P81c）。

2. **`UniXNU-sheng/`**
   - `package/TouchPenStroke.h`（新增）：纯整数、零浮点笔画与压感状态机（`PressureHistory`、`BleCadence`、`positionAgeLimit`、`atRawPanelEdge`、`StrokeState`）。
   - `package/TouchProbe.cpp`：macOS `touch-pen=1` 路径接入 `penStroke::StrokeState` 与动态 `assert_wait_deadline`（iPadOS 零改动）。
   - `scripts/build-gop-legacy-display-27.py`：将 `TouchPenStroke.h` 纳入 `KITS` 源码哈希列表。
   - `scripts/pen/PenBatteryPolicy.h`（新增）：PMIC + BLE `180F`/`2A19` 统一电量与充电状态裁决。
   - `scripts/pen/FocusPenKeymap.h`：兼容 `0x5081` 与 `"BluetoothLowEnergy"`。
   - `scripts/pen/xiaomi-pen-status.m`：BLE `setDesiredConnectionLatency:-8` 与 `didUpdateConnectionParameters:` 限次重试；BLE `180F`/`2A19` 读取+通知+轮询；统一电量 UI + 灵动胶囊 + 弱链接 `IOPowerSources` 发布；诊断摘要追加无隐私延迟与电量来源字段。
   - `package/tests/pen_stroke_host.cpp`（新增）+ `scripts/pen/tests/battery.c`（新增）+ `scripts/pen/tests/native.m`（扩展）+ `scripts/check-pen-port-host.py`（接入全部新测试）。

---

## 3. 验证清单（全部完成前不可声称通过）

- `UniXNU-sheng/drivers/ShengHidInput`: `test_touch_send.py` + `test_pen_send.py`
- `UniXNU-sheng`: `check-pen-port-host.py`（含全部 C/C++/ObjC ASan/UBSan `-Werror` 与 `pen_stroke_host.cpp`、`battery.c`、`native.m`、`check-focus-pen-host.py`）、`check-pen-addon-host.py`、`check-touch-host.py`、`check-log-formats.py`
- macOS 27.3 真实内核目标编译：`build-sheng-source-drivers.py` 编译 `ShengHidInput`（`NativeHidInput.cpp`）与 `ShengInputTransport`（`TouchProbe.cpp`），确认 0 warning / 0 error 且 ABI 校验通过
- 用户态 `arm64e` 构建与签名：`build-focus-pen.py`
- 所有硬件状态如实标注 `Not run on hardware`
