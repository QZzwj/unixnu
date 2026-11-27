# 计划：只给 FairPlay 的设备身份属性

日期：2026-11-27。用户选"只给 FairPlay"（不放进设备树，用户态看不到）。

## 背景

`cd42` 的 `kern.unixnu_dt_miss` 显示，FairPlayIOKit 的 `_getDeviceProperty`（我们内核里调用点返回地址 `0xfffffff00a2e07bc`）查不到两个属性，各报一次 `-42651`：

- `/chosen` 的 `unique-device-id`：真 Mac 上 16 字节二进制；
- 根节点的 `serial-number`：真 Mac 上 32 字节，10 个可见字符加 0 填充。

`cd42` 那次开机抓到的记录里，只有 FairPlay 查这两个键。

## 做法

1. **XNU 补丁**（扩展 `iokit-dt-property-miss-report.patch`）：`getProperty(const char *)` 查不到时，记录之后再问一个弱引用的板级钩子 `unixnu_dt_property_fallback(entry, key, caller)`，钩子返回非空就当作查到。返回的是借用的对象，板级负责让它一直有效。
2. **板级钩子**（新文件 `package/FairPlayIdentity.cpp`），只在全部满足时回答：
   - 键是 `serial-number`（且对象是根 `IOPlatformExpertDevice`）或 `unique-device-id`；
   - 可以抢占（`preemption_enabled()`），排除中断上下文和持有自旋锁的调用方；
   - `OSKextGetLoadedKextSummaryForAddress(caller)` 查到的 kext 正好是 `com.apple.driver.FairPlayIOKit`（只拿 kext 摘要自己的锁）；
   - 没有 `fp-identity=0`（macOS 默认开，iPadOS 默认关，`fp-identity=1` 可打开）。
3. **值**：照 `SoftwareAES` 派生钥匙的办法，`SHA-256(标签 || /chosen unique-chip-id)`。标签 `"UniXNU FairPlay serial-number"` 取 10 个字符（`0-9A-Z` 去掉 `I`、`O`，共 34 个），补 0 到 32 字节；标签 `"UniXNU FairPlay unique-device-id"` 取前 16 字节。芯片号只从内存里的设备树读（`SecureDTLookupEntry`，不拿锁），值不进仓库。第一次用到时生成，`OSData` 一直留着。
4. **纯逻辑放头文件** `package/FairPlayIdentity.h`（取值、判定），主机测试 `scripts/check-fairplay-identity-host.py`（ASan+UBSan）。
5. 构建脚本把 `FairPlayIdentity.cpp` 编进去、链进去；`porting.toml` 记一笔；`UniXNU` 的 `tests/macos` 检查补丁里的钩子调用。

## 验收（上机）

- 第一次播放时 `-42651` 消失（或剩下的不再是这两个键）；看有没有新的 `-42650`（缓冲长度不对，`FairPlayUtilities.cpp:52`）。
- `ioreg -l` 和"关于本机"里**没有**序列号，`IOPlatformSerialNumber` 仍不存在。
- SPC 是否不再报 `-42966`、Music 能否出声。不能出声也要记下新的错误码。
