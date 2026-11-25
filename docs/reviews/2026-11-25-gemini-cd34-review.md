# Gemini 在 `cd34` 里的三套实现：审查结论（2026-11-25）

审查对象是 2026-11-25 12:19–15:14 提交进各仓库 `main` 的三套方案（`HANDOFF.md`"现在的状态"第一条）：

- Apple ID / 本地 FairPlay
- 磁吸键盘壳原生苹果触控板（方案 A）
- WPA1 / TKIP / WPA3-SAE Wi-Fi（方案 A）

做法：三个只读审查各管一套，每条发现由我再读代码核对。能写失败测试的，先写失败测试再修。

结论一览：

- 没有阻断问题。
- 一条会让用户现有的 5 GHz 路由器连不上（Wi-Fi 第 1 条），已修。
- 另外修了 6 条，记下 7 条没修。
- 全部只经过主机测试和编译验证，**Not run on hardware**。

`UniXNU` 在审查期间按上游重放过，下面引用的 `UniXNU` 提交号是重放后的：

| 重放前 | 重放后 |
| --- | --- |
| `7e156a8` | `140a7d5` |
| `a1e3b1c` | `513716f` |
| `66baf51` | `9c0d0a3` |
| `8c3fb41` | `0f8e63f` |
| `da13ac5` | `7c54031` |

内容没有变。重放前的历史留在分支 `backup/main-pre-gpu-20261125`。

## Wi-Fi（`UniXNU-sheng/drivers/Ath12kWifi`，`UniXNU-sheng`）

| # | 发现 | 结论 | 处理 |
| --- | --- | --- | --- |
| 1 | airportd 给的是预先算好的 PMK（cipher 6，转成 64 位十六进制）时，`nw_supplicant_frontend.c` 把 SAE 也列进 `key_mgmt`，还把这串十六进制设成 `sae_password`。同时支持 PSK 和 SAE 的 AP 上，wpa_supplicant 优先走 SAE。SAE 的 PMK 是从口令本身推出来的，拿 PMK 当口令只会失败，最后报"密码错误"，也不会退回 PSK。用户自己那台 5 GHz `wpa3-transition` 路由器正是这类，`cd32` 上原本能连。 | 属实（读代码，加失败用例复现） | 已修：`Ath12kWifi` `75a5108`。PMK 只走 `WPA-PSK WPA-PSK-SHA256`，不设 `sae_password`。新增离线用例 `wpa3-transition-pmk`。 |
| 2 | 内核会组播 `NL80211_CMD_MICHAEL_MIC_FAILURE`，但用户态 `nw_wireless_event.c` 没有这一类，直接丢掉。结果 TKIP 的 MIC 失败报告和 60 秒反制措施都不生效。 | 属实 | 已修：`72f8273`，按 `driver_nl80211_event.c` 的做法转成 `EVENT_MICHAEL_MIC_FAILURE`，加了单测。 |
| 3 | 口令先经 `printf_encode` 转义，再放进普通引号。`wpa_config_parse_psk` 按字面取引号里的内容，于是 `"`、`\` 和 UTF-8 字节原样变成 `\"`、`\\`、`\xNN`，推出的密钥是错的。`psk` 这一行是上游 `7a70ef0`（11-04）就有的，Gemini 把同样的写法抄到了 `sae_password`。 | 属实（加失败用例复现：4 次握手 MIC 不符） | 已修：`ad3f7ff`。`psk` 原样传入，含 NUL 的直接拒绝；`sae_password` 改用 `P"..."`。新增 `wpa2-marks`、`wpa3-sae-marks` 两个用例。 |
| 4 | `WifiScan.h` 新加的能力位 48、49、75、76 没有反汇编证据。只有 bit 1（TKIP）有 `Apple80211Associate2` 的代码依据；13 与公开的 `apple80211_var.h` 枚举一致。 | 无法在主机上核实 | 没改代码，`porting.toml` 已如实写明。上机时若 5 GHz 过渡网络在 `cd35` 上连不上，先编一版去掉 75/76 的内核做 A/B。 |
| 5 | EC 运算不是恒定时间：`jac_add` 遇到无穷远点会提前返回，libtommath 的除法也随数值变时。没有 H2E 的 AP 会走 hunting-and-pecking，理论上属于 Dragonblood 那一类计时泄露。 | 属实，属已知局限 | 没改。正确性方面都核对过：点校验、拒绝无穷远点、逆元、Legendre、补零。 |
| 6 | SAE confirm 之后关联失败（比如驱动返回错误）也报成"密码错误"。 | 可能 | 没改，上机看日志再说。 |
| 7 | `crypto_ec_point_add` 在 `jac_init` 失败时会漏释放（只在内存不足时发生）。 | 属实，影响极小 | 没改。 |
| 8 | `porting.toml` 和 `HANDOFF.md` 说 `driver_sheng.c`"交换 Michael MIC 密钥顺序"、走"external_auth"。实际是原样传递：wpa_supplicant 本身就用 nl80211 的顺序，TX 在 16..23、RX 在 24..31；SAE 走的是 wpa_supplicant 自己的 SME，经 `NW_CONTROL_AUTHENTICATE` 带 auth data。 | 属实（记录不准；密钥顺序本身是对的） | 已改：`UniXNU-sheng` `eac0a16`，以及 `HANDOFF.md`。 |

## 触控板（`UniXNU-sheng`、`UniXNU/kits/XnuPrelink`）

| # | 发现 | 结论 | 处理 |
| --- | --- | --- | --- |
| 1 | 槽位刚在上一帧抬起（state 7），下一帧落下的新触点就按"最小空闲"拿回同一个槽。设计文档自己写明 `mt_CleanupOldPaths` 要先收到一帧不含该槽的帧才会结束路径，所以拇指搁着、食指连点两下时，第二下会接上旧路径。 | 属实（加失败用例复现） | 已修：`0a65ba3`。上一帧抬起的槽隔离一帧，除非没有别的空槽；全抬后的空帧解除隔离。 |
| 2 | 第 8 字节高 3 位是角度。Linux `hid-magicmouse` 按 `(tdata[8] >> 5) - 4` 解，0 是极端角度，中性值是 4。设计文档只写了"置 0"，没给依据。 | 属实（Linux 源码原文） | 已修：`0a65ba3`，改填 4。 |
| 3 | 触控板 `start` 失败会让 `ShengKeyboardCover::start` 也返回 `false`，自 `cd30` 起实机验证过的打字随之丢失。 | 属实 | 已修：`420adbb`。键盘照常启动，打一行 `sheng keyboard: cover touchpad did not start, keyboard only`。修的过程中 ASan 还抓到键盘自身启动失败时回滚会对空指针调用 `terminate()`，一并修了。 |
| 4 | 四触点帧的后半包里没有按下的触点（第 4 指抬起或被当作手掌）时，会先把前 3 指发出去，再全部抬起，下一帧又按下。 | 属实（审查者用真实 `Wn8030.c` 跑探针复现） | 没改。`cd30` 实测四指滑动时壳从不报 3 个以上触点（`wide reports 0`），这条路径实际走不到；而改成"空的后半包也算续包"，万一真是全抬的报告，手指会卡住不抬。上机看 `mt.wide` 计数，不为 0 再说。 |
| 5 | Y 方向的 `+5000` 偏移、`0xD9` 不对称的 Y 范围、1 ms 时间戳单位，公开资料里都查不到。 | 无法在主机上核实 | 上机第一项就看：触点是否落在声明的面上。 |
| 6 | `porting.toml` 还在描述已删除的相对指针和三指快捷键。 | 属实 | 已改：`eac0a16`，标成"已被 MTCompactV7 触控板取代"。 |
| 7 | `native_keyboard_hid_stats[0..2]` 两个设备一起计数，每次吸附 `[0]` 加 2。 | 属实，只影响诊断 | 没改。 |

核对过、没有问题的：

- 21 字节报告的所有读取都在固定偏移内。
- 一帧最多 15 条记录，`MAX_OUT` 到不了。
- 引用计数平衡；投递都在探测线程，没有释放后使用。
- `0xD9` 等特征报告的字节正确。
- `1be71b0` 的 `0ULL` 消除歧义是对的。
- `XnuPrelink` `9fed6d0` 在真实 kernelcache 上只裁掉 `AppleTopCaseDriverV2` 指向闭包外的 57 个 personality，`Mac MTP MT` 保留。

## Apple ID / FairPlay（`UniXNU`、`SoftwareAES`、`XnuPrelink`、`UniXNU-sheng`）

没有阻断问题。核对过、没有问题的：

- `vmm-hide` 补丁按名字精确匹配，`akd` 不会匹配 `akd_helper`。
- `0x899` 派生的密钥跨开机不变；没有芯片号时拒绝。
- `XnuPrelink` 的 `+4` addend 按槽位地址精确绑定。
- `1732a96` 挪到 `__DATA_CONST` 的 17+4 个字符串只当 `snprintf` 格式和 `strlcat` 数据用，没有一个进 `IOLog` 或 `os_log`。
- 诊断导出有长度上限。
- 提交里没有 AI 署名，也没有敏感值。

| # | 发现 | 结论 | 处理 |
| --- | --- | --- | --- |
| 1 | `0x899` 只在 128 位密钥时派生。FairPlayIOKit 实际要多长没有证据。 | 计划里就是这样定的，属于待上机核实的假设 | 上机先看 `kern.unixnu_fairplay_diag`：`fairplay_0x899_uses` 为 0 且 `last_unsupported_selector=0x899`，就说明要的不是 128 位。 |
| 2 | 包裹密钥 = SHA-256(公开标签 + `unique-chip-id`)。芯片号任何本地进程都能用 `ioreg` 读到，所以 `/private/var/db/adi`、`fpsd` 里的状态，本机任何进程都能解开。 | 设计上的后果 | 设计文档写了"对软件不保密"，这里把后果写明。 |
| 3 | `HANDOFF.md` 说 `test_software_aes_selectors.py` 做了"arm64e `-mkernel` ABI 校验"。实际只是用主机 `clang++` 加 ASan/UBSan 编译真实的 `NativeAES.cpp`。 | 属实（记录夸大） | `HANDOFF.md` 已改。 |
| 4 | 早退路径上没有清零栈上的派生密钥；没有芯片号时 `isKeySupported(0x899)` 仍返回 true；开机自检让 `unsupported_uses` 从 1 起算。 | 属实，影响小 | 没改。 |
| 5 | `vmm-hide` 超过 255 字节会被静默截断；不去空格，写成 `adid, akd` 时不会隐藏 `akd`。 | 属实 | 没改，写进用法说明：逗号后不留空格。 |

## 主机验证（2026-11-25，沙箱外）

- **`Ath12kWifi`**：
  - `tools/test-supplicant.py`：13 个离线模式全部 `passed`。
  - `tools/test-wireless-events.py`：通过。
  - `tools/build-supplicant.py --target macos`：退出码 0。
- **`UniXNU-sheng`**：
  - `check-wn8030-host.py`：`PASS WN8030: 2829 checks`。
  - `check-keyboard-cover-host.py`：iPadOS 5200、macOS 8189 checks。
  - `check-log-formats.py`：68 处。
  - `check-wifi-scan-host.py`：PASS。
  - `porting-record.py check --base 1732a96`：18 个区通过。
- **审查者另外跑过（未改动的部分）**：
  - `tools/test-ec-sae.py`：ASan/UBSan 下 78 s 通过。
  - `tests/macos`：47 项。
  - `XnuPrelink`：67 项。
  - `check-fairplay-diag-export-host.py`、`check-boot-watchdog-policy.py`、`check-boot-log-host.py`：通过。
