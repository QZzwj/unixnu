# 计划：记录 FairPlay 内核接口的调用结果，禁掉 ReportMemoryException

日期：2026-11-27。用户选"再加一个内核诊断"。

## 背景

`cd44`：FairPlay 的设备树查询全部有答案（内核 `-42651` 为 0），但 Music 进程里生成 SPC 的调用 `SU5w9IgPxSEXTjNDt9IiuqxEKWM` 仍在 16 ms 内返回 `-42966`，期间内核和各 FairPlay 守护进程都没有日志。要先分清：是某个 FairPlayIOKit 内核接口返回了错误，还是内核接口都成功、失败只在 Music 进程内。

## 做法

1. **XNU 补丁** `iokit-fairplay-uc-call-report.patch`（macOS profile）：在 `IOUserClient::callExternalMethod` 返回前，如果对象的类名以 `com_apple_driver_FairPlayIOKit` 开头，记下：选择器、返回值、调用进程 pid、标量入参个数、结构入参字节数（用了内存描述符时标最高位）、调用后的标量出参个数和结构出参字节数、`mach_absolute_time()`。64 格环形缓冲 `unixnu_uc_calls`（写法同 `unixnu_dt_misses`：先清 `seq`、release 屏障、最后发布），另按选择器 0..63 计调用次数、失败次数、最后一次失败的返回值，64 及以上记进 `unixnu_uc_other_selectors`。补丁按真实的中间状态生成（原版加上在它之前打的 `offline-component-load-probes`、`zzw-native-adreno-sandbox-grant`、`zzwb-native-sandbox-grant-set-properties`）。
2. **板级导出** `kern.unixnu_fp_calls`：`package/FpCallExport.h` 格式化、`BootDiagExport.c` 读取（先后两次读 `seq` 夹住拷贝，中间 acquire 屏障）；主机测试 `scripts/check-fp-calls-export-host.py`（ASan+UBSan）。
3. **禁掉 `ReportMemoryException`**：`BootWatchdogPolicy.c` 内置参数改成 `disable-jobs=com.apple.cameracaptured,com.apple.ReportMemoryException`，测试跟着改。
4. `porting.toml` 记一笔，`UniXNU` 的 `tests/macos` 检查补丁。

## 验收（上机）

- 播放一首歌后读 `kern.unixnu_fp_calls`：`SU5w…` 失败前后有没有返回非 0 的选择器。有：反汇编 FairPlayIOKit 里这个选择器的处理函数，找返回这个值的地方；没有：失败只在 Music 进程内，按用户的决定考虑收手。
- 开机后一段时间内没有 `ReportMemoryException` 进程，`launchctl print system/com.apple.ReportMemoryException` 显示已禁用。
