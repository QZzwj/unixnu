# 问题记录：根因还没定位的问题

- 建立：2026-11-19 09:4x
- 用途：交给 4carbon 定位根因。这里只列根因还没定位、或者还差一步没证实的问题。已经定位的不在这里（见文末"不在本文档范围"）。
- 来源：工作区 `HANDOFF.md` 的"待解决的新增实机问题记录"第 5、7 条，"接下来"第 6 项，以及 2026-11-19 上午取的日志。细节冲突时以 `HANDOFF.md` 为准；定位有了结果，写回本文档对应条目和 `HANDOFF.md`。

## 接手前要知道的

### 机器和仓库

- 目标：小米平板 6S Pro（sheng，SM8550，12 GiB）上的 macOS 27.3（`macos-27.3-26C5035r`），用 UniXNU 构建，`fastboot boot` 只从内存启动。
- 工作区（本仓库）放 `HANDOFF.md`、`docs/`、`scripts/`。`UniXNU/`（核心）、`UniXNU-sheng/`（设备，平板的驱动大多在 `package/` 和 `drivers/`）、`UniXNU-sm8550-common/`、`uefi-sheng/` 是四个独立的 git 仓库。改代码之前先读对应仓库的 `AGENTS.md`。
- 平板现在跑的是 `cd24-nap`（2026-11-19 09:02 启动）：`cd23` 加四指手势，启动参数多一个 `keyboard-nap=300`。各镜像的内容和哈希见 `HANDOFF.md`"现在的状态"。
- 构建输出在外置盘的磁盘映像里：`hdiutil attach /Volumes/12873/UniXNU-build.sparsebundle`，挂在 `/Volumes/UniXNUBuild`。

### 连平板、取日志

- 在 `UniXNU/` 下运行 `python3 -I local-tools/tablet-ssh.py '<命令>'`。它按主机密钥找到平板再连。密钥和登录名在 `UniXNU/out/ssh/`（git 忽略），沙箱里要关沙箱运行。
- 平板时钟是太平洋时间（-0800），加 16 小时就是这台 Mac 的时间。下文的时刻都是平板时间。
- 取统一日志的坑：
  - 要写全路径 `/usr/bin/log`，否则会被 zsh 的内建命令抢走。
  - 内核在日志里的进程名是 `kernel.development`，`process == "kernel"` 匹配不到，要用 `processID == 0`。
  - 开机头二三十秒的行带的是校时前的时间（见问题 4）。取这次开机的要用 `--last boot`。
  - 取上一次开机末尾的日志时，`--start` 设在末尾附近几乎取不到；要从当天早些时候（比如 `05:00`）起取，再在本机按时间筛（问题 4）。
  - 平板日志很大（一小时几万行），取回来放 `UniXNU/out/boot-logs/<目录>/`（git 忽略）。
- 驱动的实时诊断：`sysctl -n kern.unixnu_touch_diag`（触控）；`ioreg -r -c ShengKeyboardCover -l`，用 `local-tools/touchpad-timing.py` 解码（键盘壳计数器）。

### 规矩（来自 `CLAUDE.md` 和用户的要求，必须遵守）

- 往平板发任何东西之前，先得到用户当次的同意，包括 `fastboot boot`。不把槽位 b 设成活动槽位；平板接着电源时不要关机；`fastboot flash userdata` 只有用户明确要求才做。
- 对平板只读。会改变平板状态的命令（例如 `pmset displaysleepnow`、拉起或停掉服务）要先问；不在平板上留临时文件。
- 要 `sudo` 的命令由用户在自己的终端里运行。
- 不能进任何仓库、提交说明、PR、issue 或外部服务的内容：芯片号、平板的 SSH 密钥和地址、局域网 IP、SSID、fastboot 序列号、本机生成的根卷策略文件、录屏和平板日志原文、苹果的系统文件和厂商固件。引用日志时只摘消息文本，不贴含地址的行。
- 提交用 git 配置里用户自己的身份，说明里不写任何 AI 署名；逐个列出文件提交；推送和开 PR 先问用户。
- 说"定位了"之前，要有当回合取到的证据。主机测试、单独编译、上机看到的现象分开写；推出来的结论要标明"推断"。

## 问题清单

| # | 问题 | 影响 | 状态 |
|---|------|------|------|
| 1 | 键盘壳吸合后约 7 分钟，键盘和触控板一起失灵 | 日常用不了键盘壳；锁屏输不了密码 | **根因已证实**（`cd24-nap` 实机 3×7=21 次未应答 `0x24` 认证锁死，`PinSleep` 小睡已证伪）；2026-11-20 按 4carbon 的 `devauth` 设计实现；`cd28` 注册 RPMB 监听失败；**`cd30` 上修好**（映射对象改用新号后注册成功，壳认证后 10 分钟没再请求、触控板过了 7 分钟仍有输入）；`cd31` 上认证照旧通过，用户用下来键盘、触控板都正常 |
| 2 | 触控屏突发满屏假触点失灵（`0x1d` 手写笔帧污染基线已证实）及合盖过夜开盖假触点 | 触控彻底失灵 / 开盖像死机 | **日常突发失灵已在 `cd24-nap` 100% 证实为 `data_type == 0x1d` 手写笔帧污染前 1,948 节点基线**；合盖过夜还差合盖期基线采样一步；2026-11-19 按统一修复方案实现（过滤、合盖停喂加开盖重建、自愈），Not run on hardware |
| 3 | 登录前 `audiomxd` 每秒约 1,900 次重复同一个失败 | 开机阶段白耗 CPU，挤掉更早的日志 | 没查 |
| 4 | 每次开机时钟从 `2026-11-16 17:20:31` 起跑；`log show` 的时间窗查询取不全 | 早期日志时间错乱，取证容易漏 | 没查 |
| 5 | Wi-Fi 连着时 5 GHz 扫描被固件拒绝 | 5 GHz 网络看不到或一分钟后消失 | 归档里的旧记录，可能已过时，要先复核 |
| 6 | 日志里看到、还没分诊的两类异常 | 不明 | 没查 |
| 7 | 系统设置侧边栏的文字标签显示成菜单栏的字（"View"、"Edit"、"File"） | 界面上的字错乱 | 没查（2026-11-20 `cd28` 用户拍到） |
| 8 | 触控板多指手势没生效 | 不能用手势切空间、开调度中心 | **`cd31` 上修好**：`cd30` 上四指滑动时壳从不报超过 3 个触点，改成三指手势（设备仓库 `29674e0`）；用户 2026-11-21 确认三指左右滑切空间、上滑开调度中心，两指滚动正常 |
| 9 | 合盖后系统不睡，拔电放包里约 10 小时把电耗光；接着充电器时只能慢充、`IsCharging` 报 No | 合盖拔电放着会把电耗光、发热；充电慢 | 不睡**已知**：日常镜像没开 `platform-sleep=1`，`sleep 0 (sleep prevented by powerd)`；慢充没查 |
| 10 | 系统设置里电池"建议维修"、最大容量"—"；接在电脑 USB 口上放电却显示在充电 | 电池健康看不了；充电状态误导 | **部分定位**：`powerd` 找不到电池组（2026-11-23，见第 10 条）；放电报在充电没查 |

---

### 1. 键盘壳吸合后约 7 分钟，键盘和触控板一起失灵（根因已在 `cd24-nap` 实机 100% 证实）

**现象**（用户 2026-11-18 16:17、18:10、21:32，2026-11-19 09:52 报告）：键盘和触控板同时没有响应；把壳拉开再吸上，两者立即恢复。`cd21` 上开机后 6–8 分钟、用户还在用的时候就停了，所以和静默无关。

**链路**：平板主板上的桥接控制器 Nanosic WN8030（I2C9，`0x884000`，从地址 `0x4c`），GPIO：复位 58、睡眠 57、中断 62、状态 56；供电 `vreg_l12b_1p8`、`vreg_l13b_3p3`。键盘矩阵（报告 `0x05`/`0x06`）和触控板（报告 `0x19`）都在壳里的控制器（`0x38`）后面，经背部 3 针 pogo 和桥通信。驱动在 `UniXNU-sheng/package/KeyboardProbe.cpp`、`KeyboardService.h`、`Wn8030.c`、`KeyboardCover.cpp`、`KeyboardLink.h`。

**`cd24-nap` 实机取证与最终结论（2026-11-19 09:52–10:05 只读采集，On hardware，证据在 `UniXNU/out/boot-logs/cd24-20261119-0952/`）**：
- **结论已 100% 证实**：失灵根因确为**键盘壳内 MCU（`0x38`）每轮激活周期严格发出 1 次初始认证请求 `0x24 (00 30)` + 6 次重复请求 `0x24 (64 94)`（间隔约 `60.4 s`），共 7 次未获应答后主动关闭键盘与触控板输入上报**（加速度计 `0x64` 与桥接保活回复照常）；同时**实机证伪了 `keyboard-nap=300`（拉低主板 GPIO 57 `PinSleep` 500 ms）**。
- **运行 53 分钟内完整的 3 轮“7 次认证锁死”（`auth = 21 = 7 + 7 + 7`）时间线（平板时间 PST = 本地 − 16h）**：
  1. **第 1 轮（开机首次吸合 `17:02:23` → `17:09:21`，`auth 0 → 7`）**：
     - 吸合后 64 ms 发出 `38802401 00300000`（#1），随后 `17:04:19`、`17:05:19`、`17:06:20` 发 `38802401 64940000`（#2～#4）。
     - `17:07:18.805` 第 1 次 `nap`（`auth = 4`），唤醒报 `cover attached again`（`3880a20d 0100ff33`）；但仅 **1.6 秒后（`17:07:21.046`）壳继续发出重复请求 `64940000`（#5）**，接着 `17:08:21`（#6）、`17:09:21`（#7）走满 7 次停止。
  2. **第 2 轮（`17:13:16` 用户首次操作唤醒闲置休眠的壳内 MCU → `17:20:19`，`auth 7 → 14`）**：
     - 开机头 11 分钟无人触碰键盘壳，壳内 MCU（`0x38`）进入自身低功耗闲置；`17:13:16.470` 用户按键/触控唤醒它时，壳内 MCU 重新从 `00300000`（#1）起算新一轮 7 次（这也完整解释了此前 `cd20` 6 次物理吸合为何出现 43 次认证请求）。
     - 用户持续使用期间，`17:17:18.079` 发出本轮第 4 次请求（`auth = 11`），2 秒后 `17:17:20.102` 执行第 3 次 `nap`；然而 **`17:18:18.494`（距上次精确 `60.415 s`）第 5 次请求 `64940000` 毫厘不差到来**，至 `17:20:19.338` 满第 7 次（`auth = 14`）锁死。此后在活跃锁死态下经历 5 次 `nap`（`17:22`–`17:42`）均无任何新认证或输入。
  3. **第 3 轮（`17:44:54` 用户物理分离重吸 → `17:51:58`，`auth 14 → 21`）**：
     - `17:44:54.596` 分离、`17:44:54.987` 重吸重新上电（状态帧 `0100ff23`），`17:44:55.078` 发 `00300000`（#1）；中间 `17:45:53`–`17:51:27` 合盖、`17:47:31` 执行 `nap` 均未打断计时；开盖 30 秒后于 **`17:51:58.069` 发出本轮第 7 次请求（`auth = 21`）再次锁死**。`17:55` 两次相隔 48 秒读 `ioreg`：主板桥 `stage = 7`、`i2c failures = 0`、`commands` `390 → 394`、`other frames` `767 → 775`，而键盘报告停在 `26`、触控板报告停在 `312`、`auth` 停在 `21`。
- **为什么 `PinSleep` 小睡无效及 `0x23`/`0x33`、`0030`/`6494` 的含义**：
  - GPIO 57（`PinSleep`）只让平板主板上的 I2C 桥 WN8030（`0x18`）休眠；壳内 MCU（`0x38`）由背部 Pogo Pin 常电供电，桥休眠不会使其掉电复位。`0x23` 是壳刚上电握手后的吸合宣告，`0x33`（多 bit 4）是桥自己睡醒重询在位壳的状态回报。
  - 认证帧 `38802401` 后跟参数首字节 `0x00`（`00 30`）对应 `hid-nanosic-wn8030.c:749` 注释的初始认证请求（`0x0/0x1 - init auth`），`0x64`（`64 94`）对应每分钟一次的重复请求（`0x64 - repeat request auth`）。
- **查重**：`UniXNU/*`、`CrossDarwin/*`、`rponeawa/*` 无 XNU 侧 `WN8030` 认证或 `devauth` 实现；社区实现仅有 Linux `hid-nanosic-wn8030.c` + Qualcomm BSD-3-Clause `quic-teec`/`minkipc`（含 `librpmbservice` `0x2000`）+ `sheng_devauth`。
- **下一步（用户 2026-11-19 10:12 已选定）**：撤掉无效的 `keyboard-nap` 试验代码，走正路设计并实现 XNU 侧 `WN8030` 认证握手 + QTEE `devauth` 令牌计算（先交付设计文档）。
- **实现（2026-11-20）**：按设计文档 `docs/superpowers/specs/2026-11-19-keyboard-devauth-design.md` 和计划 `docs/superpowers/plans/2026-11-19-keyboard-devauth.md` 做完，`keyboard-nap` 已撤除；镜像 `cd28`。做了什么、上机怎么验、风险见 `HANDOFF.md`"现在的状态"第一条。**Not run on hardware。**
- **上机（2026-11-20 `cd28`，On hardware）**：认证会话停在第 3 步注册 RPMB 监听：`sheng devauth: open failed (rc -5, step 3, result 1, scm 0, callbacks 1, …)`。第 1、2 步（取 client env、开服务 87）成功，注册时 QTEE 回调 1 次后返回 1（不具体的错误）；没加载 `devauth.mbn`、没发令牌，RPMB 一条没发。壳照旧 7 次请求后失灵（吸合 17:22:23 起 7 次，到 17:27:29 停；用户 17:43:08 重吸后 4 秒登录，平板时间）。跟 Linux 逐项对照找到的唯一差别：`MAP_REGION` 回的映射对象 Linux 会给新号，我们回了内存对象自己的号。诊断镜像 `cd29`（设备仓库 `20a5e7e` 改成新号 `0x80000003`，`9b14971` 把每次回调的 cxt/op/counts/IO/OO/回答打进日志）待上机。
- **上机（2026-11-20 `cd30`，On hardware）**：注册时 QTEE 的那一次回调就是 `MAP_REGION`（`callback 1: cxt 80000000 op 0 counts 1110 ob 20 io 80000002 oo 80000003 answer 0`），映射对象改用新号（`0x80000003`，照 Linux）后注册成功，`devauth.mbn` 24 ms 加载完；壳第二次请求时完整握手，RPMB 读 1 次，令牌 10 ms，`cover authenticated (gen 1, ms 33, auth 4)`。之后 10 分钟没有新的认证请求，触控板过了 7 分钟仍有输入。**根因修好。** 还没看：连续 30 分钟以上、重吸和合盖后的新一轮认证。
- **上机（2026-11-20 `cd31`，On hardware）**：认证照旧走通（`token (gen 1, ms 9, … rpmb reads 1 writes 0 errors 0)`、`cover authenticated (gen 1, ms 30, auth 4)`），`0x31`、`0x32` 帧按新措辞打出。用户说键盘打字、触控板都正常。认证（06:23）后到 06:27:37 合盖没再请求；合盖后系统醒着跑了约 10 小时（见第 9 条），这段时间壳一行日志都没有，没有新的认证请求。重吸和开盖后的新一轮认证这次没发生，仍没看过。

---

### 2. 屏幕触控失灵（`cd24-nap` 上已 100% 证实 `0x1d` 手写笔帧污染基线）及合盖过夜开盖满屏假触点

**现象 A（日常亮屏使用中突发触控彻底失灵，2026-11-19 09:52 用户在 `cd24-nap` 上报告，已 100% 定位证实）**：
- **时间线（On hardware，平板时间 PST，证据在 `UniXNU/out/boot-logs/cd24-20261119-0952/`）**：
  - `17:27:34` 熄屏，`17:44:04.496` 触屏唤醒亮屏（`cd23` 背光修复生效：`22 ms` 亮屏）。
  - `17:44:35.237`、`17:44:36.539` 用户两次点按右上角菜单栏控制中心 `(1350, 30)` 正常响应。
  - **`17:44:37.092`** 同一毫秒内突然冒出 `contact 1, 2, 3, 4, 6, 8, 9, 10, 11, 12`，`17:44:37.099` 起内核以 120 Hz 狂刷 `IOHIDTransducerState overload`（至 `17:55:45` 达 `57,398` 条；`17:45:53`–`17:51:27` 合盖期间因 `TouchLid.h` 丢包降为 `0`，开盖瞬间立即恢复狂刷）。
- **`kern.unixnu_touch_diag` 决定性矩阵证据（On hardware）**：
  - 间隔 48 秒（跨 `5,798` 帧）的两份快照显示：`contacts = 12`（12 槽全满）、`quiet = 0`、`reference-frames = 5865`（基线完全锁死不动）、`peaks-max = 24`、`overflows = 83,862`。
  - 40×60 差值矩阵在 **`row 32, col 28`（精确第 `1,948` 个节点）处一分为二**：
    - **前 `1,948` 个节点（`row 0, col 0` 至 `row 32, col 27`，`over300 = 1945` + `under300 = 3` = `1,948`）**：`row 0, col 0..17`（18 节点 = `36 B`）含 `-1667`、`6907`、`-5388` 等值；`row 0, col 18 .. row 32, col 17`（`1,920` 节点 = `4 × 480`）**全部恒为 `+9940` ～ `+10039`（`+10,000`）**；`row 32, col 18..27`（10 节点 = `20 B`）出现极值 `min = -15539@(32,20)`、`max = +35570@(32,24)`（因 `int16_t matrix <= 32767`，`delta = +35570` 直接证明 `reference[32,24]` 被写成了负数 `-25570`）。
    - **后 `452` 个节点（`row 32, col 28` 至 `row 39, col 59`，对应屏幕顶部 `ui_y ≈ 0..190 pt`）**：**全部在 `-68` ～ `+44` 正常零基线范围内**（解释了为何 `17:44:35` 点顶部 `ui_y = 30 pt` 即 `row 39` 时仍有效）。
- **字节级根因（对照 `ianchb/xiaomi-sheng-thp` 的 `xiaomi_sheng_thp.cpp:1442` 与 `nvt_stylus.cpp:14–27`）**：
  - NT36532E 在 **`frame[257 + 0x38] == 0x1d`** 时输出的是**手写笔扫描帧（`RawStylusFrame`）**而非互电容矩阵（其 `frame[257 + 24]` 仍为 `2` 或 `4`）：`+0x40..+0x64`（36 B = 18 节点）为 `SpecialHeader`，`+0x64..+0xf64`（`4 × 480 × 2` B = `1,920` 节点）为无笔时全 `0` 的 `tip_x/tip_y/ring_x/ring_y` 平面，`+0xf64..+0xf78`（20 B = 10 节点）为帧尾元数据，**`+0xf78` 起（`(0xf78 - 0x40) / 2 = 1948`，精确落在 `row 32, col 28`）才是 `mutual_block_values[600]`（约 `+10,000` 的普通互电容值）**。
  - 本机 `NVT_THP_PEEK_LEN` 仅 `32` 字节（未读到 `0x38`），`TouchProbe.cpp:956–971` 未过滤 `data_type == 0x1d`，把无笔的 `0x1d` 帧送入 `nvt_touch_process`。因前 `1,948` 节点相对 `+10,000` 基线呈 `-10,000` 负差值（头部孤立正点面积 `1 < 2`），被判为 `touching == 0`，连续 8 帧后将 `reference[0..1947]` 逐步拉到 `0`（及帧尾负值）。`17:44:37.092` 芯片切回普通触控帧（全屏 `+10,000`）瞬间，前 `1,948` 节点暴涨为 `+10,000` 正差值，打满 12 个触点槽令 `touching == 1`、`quiet_frames = 0`，**永久死锁错误基线**。
  - 查重：`UniXNU/*`（含 `ShengNovatekTouch`）、`CrossDarwin/*`、`rponeawa/*` 均无 `0x1d` 手写笔帧过滤或基线失锁自愈修复。

**现象 B（合盖过夜后开盖满屏假触点，2026-11-19 约 09:00 用户在 `cd21-s2` 上报告："平板睡眠睡了一晚上睡死了"）**：`cd21-s2` 上 08:22:56 合盖，16:42:36 开盖，之后叫不醒，用户强制重启进 fastboot。

**已经确认的**（原始日志在 `UniXNU/out/boot-logs/cd24-20261119-0902/`：`pmset-log.txt`、`prevboot-15-16.log`、`prevboot-15-16-tail.log`、`prevboot-kernel.log`）：
- 系统没死也没睡：一夜没有 Sleep/Wake 记录。开盖后显示完成唤醒（16:42:36.111 `Did Wake`），锁屏显示密码框（16:42:36.125）。直到 16:43:55.132 日志突然中断之前，WindowServer、壁纸解码、`launchd` 都照常工作。没有内核崩溃报告，也没有内存紧张。
- 开盖后 2 毫秒（16:42:36.008），触点编号 9、11、12 在同一毫秒按下。之后 80 秒里 12 个编号反复按下、抬起，同时有 9102 次 `IOHIDTransducerState overload` 和 4792 次 `hid_event_callback: Invalid event type: 11`。早上几次正常使用时每分钟只有 1–15 次按下，没有 overload。
- 键盘壳没有送进任何键（问题 1），只有一次电源键（16:42:58–16:43:02）。

**机制（读代码定位的，`UniXNU-sheng` `68784b5`）**：
- 合盖时触控线程不停，每帧照样进 `nvt_touch_process`（`package/TouchProbe.cpp` 第 971 行），闸门只在 `publish()` 里丢掉结果（第 455–465 行，`package/TouchLid.h`）。
- 基线只在连续 8 帧没有手指、手掌之后才跟着面板走（`drivers/ShengNovatekTouch/NvtTouchCore.c` 第 365–380 行）。
- 开盖后只要有触点，基线就一动不动；开盖本身也不重置触控核心。所以一条错的基线会让假触点永远消不掉。

**现象 B 还差的一步（推断，没在过夜现场直接读到矩阵）**：过夜那一次基线具体是被哪种输入带偏的？
- (a) 合盖时盖子贴在玻璃上，触点忽隐忽现，每次空出 8 帧基线朝"盖着"的读数挪一点；
- (b) 合盖期间磁铁/噪声同样诱发过 `data_type == 0x1d` 手写笔扫描帧（与现象 A 完全同源！表现为同样打满 12 个槽位、持续报 `IOHIDTransducerState overload`）；
- (c) 8 小时温漂叠加换用电池时的接地变化。

**统一修复方案（用户 2026-11-19 10:12 指定暂只落文档，后续下令再改代码）**：
1. **协议层过滤非触控帧**：`NVT_THP_PEEK_LEN` 扩至 `64` 字节，读取 `frame[NVT_THP_HEADER_LEN + 0x38]`（`data_type`），凡 `data_type == 0x1d` 绝不送入 `nvt_touch_process`；并在 `nvt_start_scanning()` 下发 `nvt_set_custom_cmd(c, 0x04, 0)` 显式关闭手写笔扫描开关。
2. **合盖停喂与开盖重置**：合盖期间停止向 `nvt_touch_process` 喂帧并保持 doze；开盖瞬间调用 `nvt_touch_reset(s->core)` 重采 72 帧（`0.6 s`）干净中位数基线。
3. **异常基线失锁自愈兜底**：连续 `>= 60` 帧（`0.5 s`）出现大面积节点异常偏移（如 `> 300` 个节点 `|delta| > 1000`）或满槽静止超时时，自动调用 `nvt_touch_reset()` 重建基线。

**实现（2026-11-19，用户下令"按照 4carbon 的设计方案逐一实现"；计划 `docs/superpowers/plans/2026-11-19-touch-stylus-frames-baseline.md`）**：
- 第 1 项：帧头窥视扩到 64 字节，`data_type == 0x1d` 的帧在窥视后和整帧读完后各查一次，都不进 `nvt_touch_process`（`ShengNovatekTouch` `1b25deb`，`UniXNU-sheng` `9d82fd4`、`12b3c36`）。**没发 `nvt_set_custom_cmd(c, 0x04, 0)`**：查过 `xiaomi-sheng-thp` 和能找到的 NT36532E Linux 驱动，没有任何来源说明 `0x04` 命令的含义，往触控固件发未经证实的命令风险大于收益；过滤已足以挡住手写笔帧。手写笔帧不触发抬起（参考实现遇到它只衰减手掌状态）。
- 第 2 项：合盖时（macOS，跟键盘探针的盖子状态）第一帧发一次"全部抬起"，之后的帧只窥视不读不喂；开盖第一帧调 `nvt_touch_rebuild()` 重采 72 帧中位数基线（保留诊断计数器，不用会清零计数器的 `nvt_touch_reset()`）。合盖期间照旧 3 秒后发 doze 命令。
- 第 3 项：阈值取得比方案保守，防手掌误判：连续 60 帧满足"`<= -1000` 的节点 `>= 300` 个"或"`|delta| >= 1000` 的节点 `>= 960` 个（面板 40%）"或"12 个槽位全被占"之一，就重建；重建那一帧返回 0 个触点（系统收到抬起）（`ShengNovatekTouch` `fd955f0`）。主机测试覆盖了现象 A 的毒化基线、高于面板的基线、必须连续、手掌和十指 3 秒不误判、计数器保留。
- 诊断：`kern.unixnu_touch_diag` 多一行 `touch rebuilds lid=… heal=… abnormal-run=… stylus=… lid-skipped=… lid-stylus=…`（只在处理过的帧上取快照，合盖期间或纯手写笔帧期间读会超时）；日志 `sheng touch: reference rebuilt after the lid opened …`、`sheng touch: reference rebuilt, 60 frames far off the panel …`。
- 主机测试、单独编译通过；镜像见 `HANDOFF.md`。**Not run on hardware。** 现象 B 是不是同一原因，等上机看合盖期间 `lid-stylus` 计数涨不涨（合盖期间的帧只窥视不读，手写笔帧记在 `lid-stylus`，不进 `stylus`）。

---

### 3. 登录前 `audiomxd` 每秒约 1,900 次重复同一个失败

**现象**：每次开机、用户登录之前，`audiomxd`（`[com.apple.bluetooth:BTAudioRoutingRequest]`）循环打这几行：`TargetUserSession NULL 0` → `### TargetUserSession, but no console user?` → `### UpdateAudioState failed to start XPC: kUnexpectedErr (No user logged in)` → `### audioaccessoryd died` → `-[MXAudioAccessoryServices handleServerDeath]: audioaccessoryd died :(` → `Invalidating`。一轮 6 到 8 行。登录后停止。
- 这次开机（`cd24-nap`）取到的 17:02:46.619–17:04:14.930（88.3 秒，登录前）：`audiomxd` 共 1,339,468 行，`### audioaccessoryd died` 167,434 次，也就是每秒约 1,900 轮、约 15,000 行（`UniXNU/out/boot-logs/cd24-20261119-0902/prevboot-1640-1702.log`；文件名里的时间窗不准，内容是这次开机的头 88 秒）。
- 上一次开机（`cd21-s2`）05 点那一小时：`audiomxd` 约 156 万行。
- 影响：开机阶段白耗 CPU；统一日志的配额被挤占，更早的记录会被挤掉。

**还不知道的**：`audioaccessoryd` 登录前是根本没起来（它可能是按用户会话起的），还是起来后崩了（找 `audioaccessoryd` 的崩溃报告和 `launchd` 里它的状态）？为什么 `audiomxd` 不退避就立刻重试？真 Mac 上登录前是不是也这样（多半不是，否则日志会被打爆）？和本机的蓝牙驱动（`UniXNU-sheng` 的 `drivers/QcaBluetooth`、`package/BluetoothProbe.cpp`）有没有关系？

**建议的定位步骤**：只读查 `launchctl print system/com.apple.audioaccessoryd`（或对应的用户域）、`/Library/Logs/DiagnosticReports` 里 `audioaccessoryd` 的报告、登录前那几分钟 `launchd` 关于它的行。下次开机时，在用户登录前读一次 `ps`，看它在不在。

---

### 4. 每次开机时钟从 `2026-11-16 17:20:31` 起跑；`log show` 的时间窗查询取不全

**现象**：
- `pmset -g log` 里，最近每次开机都是 `2026-11-16 17:20:31`（或 `:32`）`powerd process is started`。联网校时后时间才跳对：这次是 17:02:46.607 的 `=== system wallclock time adjusted` 和 `timed` 的 `settimeofday`。校时前的内核行带着 11-16 的时间（例如键盘壳的吸合行 `2026-11-16 17:21:15`）。
- 2026-11-19 取上一次开机末尾的日志时：`log show --start '2026-11-18 16:40:00' --end '2026-11-18 17:02:30'` 一行也没返回那段时间，却返回了这次开机 17:02–17:04 的 136 万行（超出了 `--end`）。同一个谓词（WindowServer 的 `presence: touching`）下，`--start '16:42:30' --end '16:44:00'` 只返回 3 行；从 `05:00` 起取、再按分钟数，16:42 和 16:43 两分钟共有 402 行。

**还不知道的**：
- 11-16 17:20:31 是哪里来的：RTC 没读、读错，还是从某个保存的时间（Data 种子、`data.dbr` 的生成时间、NVRAM）恢复的？
- 不联网时时间是不是一直错的（影响证书、Kerberos、日志）？
- `log show` 的异常是不是因为每次开机时间先倒退两天、再向前跳。

**建议的定位步骤**：读 `UniXNU`、`UniXNU-sheng` 里设置开机时间的代码（找 RTC、`clock_set_calendar`、PMIC RTC 相关的驱动或补丁）；对照 `data.dbr` 和种子文件的时间戳；用 `log show --last boot` 和 `log stats` 看日志库按什么时间建索引。

---

### 5. Wi-Fi 连着时 5 GHz 扫描被固件拒绝（旧记录，先复核）

**来源**：归档时没做完的事项（`HANDOFF.md`"接下来"第 6 项，细节在归档 `HANDOFF.md` 的"cd17 构建成功"一条：`git -C UniXNU show origin/local/on-main-20261117:HANDOFF.md`）。
- 连着网时，5 GHz 那一批 9 个信道的扫描每次都被固件拒绝（`received scan start failure event`，`status 9`）。连在 2.4 GHz 上时，列表里的 5 GHz 网络一分钟后消失。
- 信道在扫描请求发出时就记成"扫过"，失败也照记，20 秒内不重试。
- 之后上游收了 Wi-Fi 的改动（`UniXNU-sheng#134`），设备仓库的 Wi-Fi 模块指针换成了上游的 `f087c7d`，所以先看现在的版本里还有没有这个毛病。

**建议的定位步骤**：先复核。连着 Wi-Fi 读 `sysctl -n kern.unixnu_wifi_log`（约 500 行的环，约 6 分钟填满），看还有没有 `status 9`。还有的话，对照 Linux ath12k 驱动里 `status 9` 的含义和"连着网时扫描 5 GHz"的条件。

---

### 6. 日志里看到、还没分诊的异常

- `vm: host_statistics64() count is larger than expected (actual:104 > HOST_VM_INFO64_COUNT:62). This is most likely a bug in sysmond [342] and is likely to result in memory corr…`。上一次开机（05:23:25–16:43:54）共 39,034 次，约每秒一次：`sysmond` 38,980 次，`PerfPowerServices` 54 次。用户态要的结构比内核的大，可能是内核源码和 27.3 用户态的 `vm_statistics64` 版本不一致。影响可能是活动监视器等读到的内存统计不全。
- `IOUserHIDEventDriver … createEventForDigitizerCollection generates null event: dispatched input report not present in digitizer collection`：上一次开机从 06:15:57 起共 180 次，这次开机到 17:03:58 已有 20 次。服务是 `0x100000265`（"Offline HID input probe"，触控和按键共用的那个 HID 设备）。可能是报告的结构和描述符对不上。

这两条只需要先判断有没有实际影响，再决定要不要细查。

### 7. 系统设置侧边栏的文字标签显示成菜单栏的字

**现象**（用户 2026-11-20 05:3x 用 `cd28` 时拍照）：系统设置左侧栏里，"Appearance" 那一行的字显示成 "View"，"Desktop & Dock" 那一行显示成一串竖线或 "Edit … Edit … Edit" 这样叠在一起的残字，账户那一行（头像右边）显示成 "File"。图标正常，其他行（Wi-Fi、Bluetooth、General、Displays 等）的字正常。四张照片里错的行和错成的字不完全一样：选中 "Desktop & Dock" 的那张里 "Appearance" 是对的、"Desktop & Dock" 是几道竖线；选中 "Sign in" 或 "Wi-Fi" 的几张里 "Appearance" 变成 "View"，账户行变成 "File"。错出来的字 "File"、"Edit"、"View" 正是菜单栏上的菜单名。

**已知的相关记录**：`HANDOFF.md` 里 2026-11-18 用户拍到过 `Install Command Line Developer Tools` 警告窗的标题和正文是一片杂点（没查）；`cd19`/`cd20` 修过侧边栏 SF Symbol 空白（IOSurface 纹理对齐，`AdrenoMetal` `0b9ed7d`），那次是图标空白，这次是字串到别的层上。

**推断（没有证据）**：文字层的内容来自另一块表面上早先画好的菜单栏文字，像是按 IOSurface 号或 GPU 地址缓存的纹理在表面释放、号被重新分配以后没有失效，新表面拿到了旧内容。要先确认：同一块侧边栏重开设置后还错不错、错的是不是总是菜单栏的字、只在设置里还是别的应用也有。

### 8. 触控板多指手势没生效

**现象**（用户 2026-11-20 报告，`cd28`）：触控板多指手势不起作用；用户没说具体做的是哪一种手势。

**现在能做的手势**（`cd24` 起，设计 `docs/superpowers/specs/2026-11-18-touchpad-gestures-design.md`）：只有四指左滑、右滑（切换空间，发 Control+→/←）和上滑（调度中心，Control+↑）。两指滚动是普通滚动；捏合、三指拖移、四指下滑、画面跟手都没做。

**`cd28` 这次开机的日志**：驱动会把开机后头几份"触点数大于 3"的触控板报告原样打进统一日志（`sheng keyboard: touchpad report (processed) with N contacts…`），每次识别出的滑动也有一行（`sheng keyboard: four-finger swipe, …`）。这次开机两种都是 0 行：驱动一次都没收到 4 指以上的报告。要分清是用户没用四指，还是这块板最多只报 3 个触点（设计里用户认可的兜底：量出来从不超过 3 就改成三指手势）。下次上机请用户四指在板上左右滑几次，再看这两行。

**`cd30` 上的测量（2026-11-20 06:1x）**：按请求四指左右滑了几次，驱动仍然一次都没收到触点数大于 3 的报告，用户说"当前多指仍然无法切换"。结论：这块壳四指也只报 3 个触点。按设计里用户认可的兜底改成三指手势（设备仓库 `29674e0`：触点数 3 及以上、三个槽位都按着就算滑动；三指不再滚动，两指滚动不变），`cd31` 待上机。

**`cd31` 上机（2026-11-20 06:21 开机，用户 2026-11-21 06:1x 确认）**：开机约 1 分钟内日志有 22 行 `three-finger swipe`（`previous space`、`next space`、`Mission Control`），`wide reports 0`，三指就是触点数 3 的报告。用户说三指左右滑切空间、三指上滑开调度中心、两指滚动都正常。**修好。**

### 9. 合盖后系统不睡、电源变成电池，耗光电量；接着充电器只能慢充

**现象**（2026-11-21 读 `cd31` 那次开机的统一日志，按 `bootUUID 835D63D8` 筛，On hardware）：
- 11-20 06:27:37（本地时间；平板时间 14:27:37）合盖：`sheng keyboard: lid closed`、`PMRD: clamshell closed 1, disabled 0/0, desktopMode 0, ac 1`、`PMRD: System sleep prevented by kPMConfigPreventSystemSleep`。
- 1 秒后 `pmset -g log`：`Using AC(Charge: 86)` 变成 `Using Batt(Charge: 86)`；同一秒 `IOgPTPPlugin` 打 `External Power Connected: false`。
- 之后系统没睡：内核日志每小时约 6,300 行，一直写到 16:41:43（平板时间 00:41:43）突然停，没有关机记录。最可能是电池耗尽。11-21 早上平板在 fastboot 里读到 3464 mV。
- 11-21 06:21 再开机，接着充电器：`pmset -g batt` 报 `1%; AC attached; not charging`；`ShengBattery`：`IsCharging = No`、`ExternalConnected = Yes`、适配器 4806 mV / 1500 mA（33 W 的头只按 5 V 1.5 A 在供）；`InstantAmperage` 约 +600 mA，电压 2 分钟升了约 26 mV，在慢慢充。

**已弄清**（用户 2026-11-21 06:4x："我离电放包里背着一天"）：合盖那一秒切到电池是用户拔了电。合盖不睡是日常镜像本来就不开系统睡眠：这次开机 `pmset -g` 是 `sleep 0 (sleep prevented by powerd)`，启动参数里没有 `platform-sleep=1`。睡眠走的是上游 UniXNU #299 加设备仓库 `patches/xnu-12377/sheng-platform-sleep.patch` 的平台睡眠钩子，只在归档里 `cd17`–`cd20` 的 `-sleep` 测试镜像里开过（`platform-sleep=1 platform-sleep-wake-after=60 darkwake=1`）；睡眠第 3 级（合盖 15 分钟以上）和第 5 级（拔电 1 小时）没做过。

**还不知道**：充电为什么只按 5 V 1.5 A（33 W 的头），`IsCharging = No` 和正的电流为什么对不上。

### 10. 电池"建议维修"、最大容量"—"；电脑 USB 口上放电却显示在充电

**现象**（2026-11-23 `cd31`，On hardware，平板接在 Mac 的 USB 口上）：`system_profiler SPPowerDataType` 是 `Condition: Service Recommended`、`Maximum Capacity: —`；`ShengBattery` 的 `IsCharging = Yes`，`Amperage` 却是 −502 mA；适配器 4853 mV、500 mA（电脑 USB 口）。

**已知的**：`powerd` 每次评估电池健康都失败：`Failed to find battery pack with ID 0`、`Failed to validate battery health data (packId=0 serial=(null) status=0x0)`、`Failed to create persistent storage (status=0xe00002d8, serviceFlags=4)`、`Failed to evaluate battery health data`。`powerd`（macOS 27.3）里和电池组有关的字符串：类名 `AppleSmartBattery`、`AppleSmartBatteryManager`，字段 `Serial`、`BatterySerialNumber`、`PackIndex`、`BatteryData`、`Qmax`、`WeightedRa`、`CellVoltage`、`ChemID`、`LifetimeData`、`DesignCycleCount70`、`DesignCycleCount9C`、`FccComp2`、`PermanentFailureStatus`、`BatteryCellDisconnectCount`；我们的电源对象是 `ShengBattery : IOPMPowerSource`，这些都没有。`Failed to get serial number from pack (packId=%u serviceFlags=0x%llx)` 这一行说明要序列号。

**还不知道**：`powerd` 凭什么认电池组（类名、某个字段，还是两者都要），缺了哪几样会判"建议维修"；要反汇编 `powerd` 或对照真机的 `ioreg -r -c AppleSmartBattery`。放电报在充电：`IsCharging` 来自固件电池状态码等于 1，这个码只写在 `log=1` 的板级日志（`BootLog.c` 的充电器行）里，日常镜像读不到；11-21 在专用充电器上正好相反（在充、报不在充）。

## 不在本文档范围（根因已定位，见 `HANDOFF.md`）

- 设备 Terminal 装 Command Line Tools 失败：`/Library/Apple` 是只读链接，PackageKit 建不出安装沙箱（第 1 条）。
- 触摸点击误弹 `Apps`（第 2 条）、`Privacy & Security` 密码弹窗拒绝正确密码（第 3 条）。
- 桌面壁纸黑屏：`QcomIris` `VtHost.cpp` 48 槽上限导致内存泄漏，修复没做（第 4 条）。
- 不合盖熄屏时的小亮点：内核进度条（第 6 条，已修，没上机）。
