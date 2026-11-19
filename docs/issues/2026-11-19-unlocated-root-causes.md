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
| 1 | 键盘壳吸合后约 7 分钟，键盘和触控板一起失灵 | 日常用不了键盘壳；锁屏输不了密码 | 头号怀疑是认证没人应答，没证明；`cd24-nap` 上有新线索 |
| 2 | 合盖过夜后开盖，触控屏满屏假触点、不恢复 | 平板像死机，只能强制重启 | 机制已定位到触控基线，还差一步没证实，屏幕当时亮没亮不知道 |
| 3 | 登录前 `audiomxd` 每秒约 1,900 次重复同一个失败 | 开机阶段白耗 CPU，挤掉更早的日志 | 没查 |
| 4 | 每次开机时钟从 `2026-11-16 17:20:31` 起跑；`log show` 的时间窗查询取不全 | 早期日志时间错乱，取证容易漏 | 没查 |
| 5 | Wi-Fi 连着时 5 GHz 扫描被固件拒绝 | 5 GHz 网络看不到或一分钟后消失 | 归档里的旧记录，可能已过时，要先复核 |
| 6 | 日志里看到、还没分诊的两类异常 | 不明 | 没查 |

---

### 1. 键盘壳吸合后约 7 分钟，键盘和触控板一起失灵

**现象**（用户 2026-11-18 16:17、18:10、21:32 报告）：键盘和触控板同时没有响应；把壳拉开再吸上，两者立即恢复。`cd21` 上开机后 6–8 分钟、用户还在用的时候就停了，所以和静默无关。

**链路**：平板主板上的桥接控制器 Nanosic WN8030（I2C9，`0x884000`，从地址 `0x4c`），GPIO：复位 58、睡眠 57、中断 62、状态 56；供电 `vreg_l12b_1p8`、`vreg_l13b_3p3`。键盘矩阵（报告 `0x05`/`0x06`）和触控板（报告 `0x19`）都在壳里的控制器后面，经背部 3 针 pogo 和桥通信。驱动在 `UniXNU-sheng/package/KeyboardProbe.cpp`、`KeyboardService.h`、`Wn8030.c`、`KeyboardCover.cpp`、`KeyboardLink.h`。

**已经确认的**（证据都在 `HANDOFF.md` 第 5 条）：
- 失灵期间：`attached 1`、链路中断位 0、`input enabled 1`、`i2c failures 0`。每条命令照样收到两帧回复（`other frames ≈ 2 × commands`）；每 12 秒的保活和触控板开关命令一直在发、一直有回复；加速度帧照样来。
- 认证请求（`0x24`）大约每分钟一次。`cd21` 上 05:24:45 是第 1 次、05:31:19 是第 7 次，输入在第 7 次前后停掉，之后 46 分钟不再请求。归档里 `cd14` 一个 43 分钟的吸合周期也正好 7 次（`/Volumes/12873/UniXNU-archive-20261117/boot-logs/cd14-1117-1214/wake2-all.txt`）。
- 合盖再开盖（驱动只是关、开输入，重发状态）救不回来。

**已经排除的**：
- "`0xe4` 供电通知只发一次、掉电不刷新"：原厂和社区 Linux 驱动也只在吸上和拿开时通知。
- "保活后盲读、命令之间没有间隔导致冲撞"：命令都有回复。
- "触控板静默时重发开关就能救回"：`cd21` 上一直在发，没救回，已经撤掉（`5d66913`）。
- "壳在位时链路断过、没重发状态"：代码缺口是真的，已补（`e54bc4f`），但失灵现场没有中间状态帧，不是这一次的原因。

**头号怀疑（没证明）**：壳要平板做认证，问 7 次没人应答就停掉键盘和触控板，重吸等于重新上电、倒计时重来。
- 驱动现在只计数、不应答（`KeyboardProbe.cpp` 开头的说明；`porting.toml` 键盘条目的限制也写着认证没实现）。
- 认证流程按社区驱动的读法（`ianchb/sm8550-mainline` 分支 `sheng-7.3.4` 的 `drivers/hid/hid-nanosic-wn8030.c`，作者 map220v；这个驱动不在 Linux 主线里）：壳发 `0x24` → 平板回 `0x31`（`MIAUTH`）→ 壳回 UID → 平板发 `0x32` 挑战 → 壳回挑战 → 平板发 `0x33` 令牌。令牌由小米的 `devauth` 可信应用在高通安全世界里算，Linux 上由守护进程经 MinkIPC 装载，还要 RPMB 监听。
- 对这个怀疑不利或还缺的：不知道不应答认证的 Linux 上是不是同样失灵；另一款小米键盘（无触控板）的社区说明把认证守护进程叫"可选"；`cd20` 上 6 次吸合共 43 次请求，比"每次 7"多出的那部分是什么事件引起的不知道。
- 之前一次关于认证细节的后台调研没有产出（报告写出来之前被安全检查拦下）。这条路要不要走、怎么走，由用户定。

**`cd24-nap` 上的新线索**（2026-11-19 09:2x 只读取的，`UniXNU/out/boot-logs/cd24-20261119-0902/cd24-keyboard.log`；只是开机头 20 分钟，还没跟用户确认键盘实际能不能用）：
- 启动参数 `keyboard-nap=300`：每 5 分钟把睡眠引脚（GPIO 57）拉低 500 ms 再放开（`KeyboardService.h`、`KeyboardProbe.cpp` 的 `nap()`）。
- 每次睡眠后 0.6 秒都有 `cover attached again`（17:07:19、17:12:20、17:17:20、17:22:21）。这时状态帧的第 8 字节是 `0x33`（`3880a20d 0100ff33 …`），开机吸合时是 `0x23`（`3880a20d 0100ff23 …`）。
- 认证帧有两种参数：`38802401 00300000 …`（开机后第一次，日志时间是校时前的 `2026-11-16 17:21:15`；以及第二次睡眠后的 17:13:16）和 `38802401 64940000 …`（其余各次）。第一次睡眠后的下一帧（17:07:21）还是 `6494`。
- 17:16:17 和 17:17:18 前后有触控板帧（`input 47496`，序列 `tttttttttttttttt`），这时开机约 15 分钟，累计认证 11 次；`cd21` 上输入在第 7 次前后就停了。按"每次上电 7 次"算，第二次睡眠（17:12:20）之后到 17:17:18 只问了 4 次。
- 要定位的：睡眠是不是真的让壳重新开始计数（`0x33` 和 `0x23` 的区别是什么、`0030` 和 `6494` 各代表什么）；输入能不能撑过开机后 30 分钟以上；如果第 7 次请求之前睡一次就能续命，说明"认证没人应答"是失灵的原因。

**建议的定位步骤**：
1. 先问用户 `cd24-nap` 上键盘和触控板现在用着怎么样、有没有停过，以及停的时刻。
2. `log show --last boot --predicate 'processID == 0 AND eventMessage CONTAINS "sheng keyboard"'`：把每次睡眠、`attached again`、认证帧和 `input` 的时刻排成一张表，看输入停没停、停在第几次请求之后（从上一次睡眠算起）。
3. 对照社区驱动和原厂驱动（`MiCode/Xiaomi_Kernel_OpenSource` 分支 `sheng-u-oss` 的 `nanosic_platform.c`），弄清状态帧第 8 字节各位（`0x23`/`0x33`/`0x00`）和认证帧参数（`00 30`、`64 94`）的含义。
4. 还不知道的：每条命令的两帧回复是桥发的还是壳发的；壳内控制器重启时一定有状态帧吗；键盘是不是和触控板真的一起失灵（`cd20` 上键盘报告太少，证据弱）。

---

### 2. 合盖过夜后开盖，触控屏满屏假触点、不恢复

**现象**（用户 2026-11-19 约 09:00："平板睡眠睡了一晚上睡死了"）：`cd21-s2` 上 08:22:56 合盖，16:42:36 开盖，之后叫不醒，用户强制重启进 fastboot。

**已经确认的**（原始日志在 `UniXNU/out/boot-logs/cd24-20261119-0902/`：`pmset-log.txt`、`prevboot-15-16.log`、`prevboot-15-16-tail.log`、`prevboot-kernel.log`）：
- 系统没死也没睡：一夜没有 Sleep/Wake 记录。开盖后显示完成唤醒（16:42:36.111 `Did Wake`），锁屏显示密码框（16:42:36.125）。直到 16:43:55.132 日志突然中断之前，WindowServer、壁纸解码、`launchd` 都照常工作。没有内核崩溃报告，也没有内存紧张。
- 开盖后 2 毫秒（16:42:36.008），触点编号 9、11、12 在同一毫秒按下。之后 80 秒里 12 个编号反复按下、抬起，同时有 9102 次 `IOHIDTransducerState overload` 和 4792 次 `hid_event_callback: Invalid event type: 11`。早上几次正常使用时每分钟只有 1–15 次按下，没有 overload。
- 键盘壳没有送进任何键（问题 1），只有一次电源键（16:42:58–16:43:02）。

**机制（读代码定位的，`UniXNU-sheng` `68784b5`）**：
- 合盖时触控线程不停，每帧照样进 `nvt_touch_process`（`package/TouchProbe.cpp` 第 971 行），闸门只在 `publish()` 里丢掉结果（第 455–465 行，`package/TouchLid.h`）。
- 基线只在连续 8 帧没有手指、手掌之后才跟着面板走（`drivers/ShengNovatekTouch/NvtTouchCore.c` 第 365–380 行）。
- 开盖后只要有触点，基线就一动不动；开盖本身也不重置触控核心。所以一条错的基线会让假触点永远消不掉。

**还差的一步（推断，没证实）**：基线是怎么错的？
- (a) 合盖时盖子贴在玻璃上，触点忽隐忽现（`TouchLid.h` 开头写着最多 10 个、每秒约 120 次）。每次空出 8 帧，基线就朝"盖着"的读数挪一点，8 小时后变成"盖着"的样子。
- (b) 8 小时的温漂（`HANDOFF.md` 第 2 条：开机约 2 小时后会出固定位置的假触点），加上 16:18:46 从外接电源换到电池时的接地变化。
- 06:15 那次合盖只有 1.3 秒，开盖正常。两种原因都符合这一点。
- 另外不知道开盖后屏幕物理上亮没亮，要问用户。

**建议的定位步骤**（读诊断是只读的，合盖、开盖要用户动手）：
1. 请用户合盖 30 分钟以上。合着的时候读 `sysctl -n kern.unixnu_touch_diag | head -4`：有 `slot` 行，说明核心在跟踪盖子；`reference-frames` 在涨，说明基线在动。隔几分钟再读一次，看 `delta` 行的 `min`/`max` 怎么变。
2. 开盖后马上读一次：有没有不抬起的 `slot` 行，`over300` 多大，`reference-frames` 停没停。
3. 想单独看 (b)：开盖状态下放 2 小时以上不碰，同样读诊断。
4. 修法的方向已经写在 `HANDOFF.md` 第 7 条（开盖时重建基线，卡住触点的兜底）。定位只需要分清 (a)、(b)，修不修、怎么修由用户定。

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

## 不在本文档范围（根因已定位，见 `HANDOFF.md`）

- 设备 Terminal 装 Command Line Tools 失败：`/Library/Apple` 是只读链接，PackageKit 建不出安装沙箱（第 1 条）。
- 触摸点击误弹 `Apps`（第 2 条）、`Privacy & Security` 密码弹窗拒绝正确密码（第 3 条）。
- 桌面壁纸黑屏：`QcomIris` `VtHost.cpp` 48 槽上限导致内存泄漏，修复没做（第 4 条）。
- 不合盖熄屏时的小亮点：内核进度条（第 6 条，已修，没上机）。
