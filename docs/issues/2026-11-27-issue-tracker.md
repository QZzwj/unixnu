# 问题处理与问题记录（2026-11-27）

macOS 27.3（26C5035r）在小米平板 6S Pro（sheng）上，2026-11-26 至 2026-11-27 实测中发现的问题。每条写清现象、证据、根因（标明"已确认"或"推断"）、做过什么、现在的状态和下一步。详细过程在 [`HANDOFF.md`](../../HANDOFF.md)。平板日志和取证原文都在 `UniXNU/out/boot-logs/`，不入库。

状态说明：**已修复**＝上机验证过；**已处理待验**＝改了但没上机；**进行中**；**未定位**；**结论**＝已有解释，不需要改代码。

## 总表

| 编号 | 问题 | 状态 | 最近的镜像 |
|---|---|---|---|
| P1 | Apple Music 一直切歌、没声音 | 进行中 | `cd45-music`（未上机） |
| P2 | iCloud / 隐私与安全性密码框不认正确密码 | **已修复**（`cd42` 起） | `cd42-music` 上验证 |
| P3 | 照片一打开就闪退 | **已修复**（`cd43` 起） | `cd43`/`cd44` 上验证 |
| P4 | 照片滚动不刷新，切换页面才刷新 | 未定位 | — |
| P5 | `ReportMemoryException` 占用大量 CPU | 治标：已处理待验（`cd45`）；治本：未做 | `cd45-music`（未上机） |
| P6 | 进程超内存上限后没有用 swap | 结论 | — |
| P7 | 开机后整体很卡，`WindowServer` 长时间 85–100% | 未定位 | — |
| P8 | Music 歌词页绿块、偶发杂音 | 未定位（旧问题） | — |
| P9 | 软件钥匙包 A1+ 的遗留项 | 待办 | — |

---

## P1 Apple Music 一直切歌、没声音

- **现象**：能加载歌词、封面，点歌后几秒就跳下一首，没声音。偶尔有歌能完整放（`cd38` 上的《Redo》），之后没再复现。
- **证据**：每首歌的钥匙请求都失败。`FigPKDCPECryptorCreateKeyRequest` 报 `-42966`，也就是 `ICError -7101 "Failed to generate server playback context data"`：本机生成 SPC（发给苹果钥匙服务器的请求）就失败了。之后播放器报 `MPCEnginePlayerError 16`，静默跳过这首。
- **已排除**：
  - Music 看到虚拟机标志（`cd38` 加 `vmm-hide=…,Music` 后照旧）；
  - 加密驱动拒绝请求（`cd39` 的计数：`isKeySupported` 没被问过，也没有畸形请求）；
  - 系统代理（`cd38` 起没有连接被拒）。
- **已做**：
  1. `SoftwareAES` 开放 FairPlay Streaming 钥匙 `0x89c`（`cd37`）。
  2. 定位内核 `-42651`：在 `FairPlayIOKit` 的 `_getDeviceProperty` 里，表示"设备树节点在，属性不在"（`FairPlayUtilities.cpp:44`）。属性名是加密的，静态看不出来。
  3. 加内核诊断 `kern.unixnu_dt_miss`，记下设备树里"查了但不存在"的属性（`cd42`）。查出 FairPlay 要的是三个：`/product` 的 `product-id`、根节点的 `serial-number`、`/chosen` 的 `unique-device-id`。
  4. 用户选"只给 FairPlay"：这三个属性只在 FairPlayIOKit 来查时才回答，序列号和设备编号按芯片号派生，不进仓库；用户态看不到（`system_profiler` 显示 `Unavailable`），设备树里也没有（`cd43`、`cd44`）。
  5. **`cd44` 上内核 `-42651` 降到 0 次，但 SPC 仍报 `-42966`。** 时序：Music 进程里的 FairPlay 先用应用证书建会话，430 ms 后成功；接着生成 SPC 的调用 16 ms 就失败了。这段时间内核和各 FairPlay 守护进程都没有日志。
- **根因**：未定位。已确认失败发生在 Music 进程内部那段混淆过的 FairPlay 代码里，设备树这条线已经补完。
- **下一步**：`cd45` 加了 `kern.unixnu_fp_calls`，记录 Music 调 FairPlayIOKit 内核接口的每一次调用：选择器、返回值、pid、参数大小。上机后看 `-42966` 之前有没有内核接口返回错误。有，就反汇编那个接口的处理函数；没有，说明问题只在 Music 进程内部，由用户决定要不要收手。
- **风险**：即使本地 SPC 能生成，苹果服务器也可能拒绝这台机器。

## P2 iCloud / 隐私与安全性密码框不认正确密码 —— 已修复

- **现象**：Resume Data Sync、隐私与安全性的密码框输入正确的登录密码也被拒绝；`sudo` 和 `dscl . -authonly` 都正常。
- **根因（已确认）**：软件钥匙包对"用户钥匙包状态"的查询（句柄 `-501`）回答"无密码"，LocalAuthentication 于是判定"空密码"直接拒绝。
- **处理**：A1+（`AppleKeyStoreState` `31fd30e`、`UniXNU-sheng` `b203323`）：macOS 上对用户句柄回 `kIOReturnNotFound`，LocalAuthentication 改走 PAM 的 `authorization` 链校验密码。代码审查见 [`docs/superpowers/specs/2026-11-27-keybag-a1plus-code-review.md`](../superpowers/specs/2026-11-27-keybag-a1plus-code-review.md)。
- **验证（`cd42-music`，On hardware）**：日志 `using PAM service: authorization`。空密码：`OpenDirectory - The authtok is incorrect`，被拒；正确密码：通过。"密码" App 正常。
- **遗留**：见 P9。

## P3 照片一打开就闪退 —— 已修复

- **现象**：`cd42` 上打开照片就崩，09:37–09:40（平板时钟）3 分钟内 6 份崩溃报告。
- **证据**：`-[CAMetalLayer setPixelFormat:]` 抛 `CAMetalLayerInvalid: unsupported extended range format`，崩溃前照片记了 `IPXDefaultViewFullHDR` 为 1。
- **根因（已确认）**：`cd41` 起往设备树补了 `/product` `product-id`，系统因此认出这是带 XDR 屏的 MacBook Pro，照片打开了 HDR 全屏，申请了扩展范围的像素格式，而我们的 Metal 不支持。去掉后照片不再闪退（`cd43`）。
- **处理**：`product-id` 不放进设备树（`UniXNU` `e963000`），只给 FairPlay（`UniXNU-sheng` `33b0924`）。

## P4 照片滚动不刷新，切换页面才刷新

- **现象**：照片网格上下滚动，画面不动；切换到别的页面再回来，照片才更新。`cd38` 上是"滚动延迟、部分照片没渲染完"，现在更严重。
- **已知**：照片网格是 `PXGView`，用 MetalKit 的 `MTKView` 画。`cd43` 上滚动没反应时，系统负载很高（`WindowServer` 100%、iCloud 同步相关进程合计占用大量 CPU），照片 32 次在主线程现取数据。
- **根因**：未定位。推测方向：滚动时帧没画出来，或者画了没交给屏幕（drawable / display link / `CAMetalLayer` 的呈现），只有切换页面时整棵图层树更新才显示出来。没核实。
- **下一步**：上机时用户边滚动，同时抓 `Photos` 和 `WindowServer` 的日志，看有没有 `nextDrawable` 超时、drawable 用完、display link 不回调之类的记录；再对比关掉 Music、等 iCloud 同步结束后的表现。

## P5 `ReportMemoryException` 占用大量 CPU

- **现象**：活动监视器里 `ReportMemoryException` 占用很高（`cd43` 上 62%），像是内存泄漏。
- **根因（已确认，三层）**：
  1. **每个用到图形的进程，都背着约 60–80 MB 常驻的 GPU 内存**：`DockHelper` 占用 112 MB，其中 GPU 驱动映射的内存 81 MB，主要是 4 块（16、28、16、16 MB），全部驻留；`UserNotificationCenter` 84 MB，其中 63 MB。两者都开着我们的 GPU 驱动 `AGXDeviceUserClient`（Adreno740）。不画界面的 `linkd` 只有 7.9 MB，没有这块。
  2. **苹果给这些小进程定的内存上限是按真 Mac 的用量定的**：`DockHelper`、`linkd`、`LocalAuthenticationRemoteService` 15 MB，`amsengagementd` 20 MB，`UserNotificationCenter` 50 MB。GPU 这块一加就超。超的是"建议上限"，系统只发通知，不杀进程（`cd44` 一次开机 8 个进程超限）。
  3. **每超一次，系统就拉起 `ReportMemoryException` 给那个进程写完整的内存报告**：要逐个扫几千个内存区域（`DockHelper` 约 8,800 个），每次满负荷 30–64 秒。
- **处理**：
  - 治标（`cd45`，未上机）：内置启动参数里禁掉 `com.apple.ReportMemoryException`（`UniXNU-sheng` `8dc1ac7`），不再生成报告。
  - 治本（未做）：降低每个进程的 GPU 内存。这几块 16/28 MB 是 GPU 栈哪一层分配的还没找到：Metal 翻译层和驱动源码里都没有这些尺寸的常量。驱动里已有按进程统计 GPU 缓冲的表 `native_adreno_bo_owners`，目前只写进板级开机日志；下一步可以把它导出成 sysctl，再按分配者找。
- **影响面（推断）**：几十个带界面的进程，每个多出约 70 MB，合计可能有几个 GB，和整机内存紧张（`cd39` 上空闲内存只剩 36 MB）有关。没有逐进程加总核实。

## P6 进程超内存上限后没有用 swap —— 结论

- **问题**：为什么超了内存上限，系统没有把内存换出到 swap？
- **结论**：
  1. **超的是"每个进程的内存预算"，不是整机内存不够。** 这个预算按进程的内存占用（phys_footprint）计算，压缩或换出到 swap 的页仍然算在里面，所以 swap 本来就解决不了单个进程超预算。
  2. **超出的那部分是 GPU 驱动映射、驻留着的内存（IOKit 共享映射）**，不能被压缩，也不能换出。
  3. **整机层面还没到需要 swap 的程度。**
     - 压缩器模式是 4（压缩加 swap，开着），最多 5 个 swap 文件，开机时 swap 文件创建线程也启动了。
     - `cd44` 上：压缩器用了 13,633 段（上限 169,622），可用页约 1.7 GB（`memorystatus_level` 17%），`swapouts=0`，`vm.swapusage` 为 0。
     - 7 天日志里一次都没有创建过 swap 文件。
  4. **真需要时 swap 文件能不能建出来**：路径 `/System/Volumes/VM/swapfile*` 落在 Data 卷上（与 `/System/Volumes/Data` 同一设备，可写，剩 192 GiB），`dynamic_pager` 开机跑过一次、正常退出。**理论上可以，但从没真正触发过，未验证。**
- **附带事实**：内核看到的内存 `hw.memsize` 是 9.44 GiB（12 GiB 机器里内核管理的窗口），页大小 4 KiB。

## P7 开机后整体很卡

- **现象**：开机、登录后一段时间界面迟钝。
- **证据（`cd43`/`cd44`）**：`WindowServer` 85–100%；开机后的 iCloud 同步（`cloudd` 78%、`nsurlsessiond` 74%）；`PasswordBreachAgent` 54%；`photolibraryd` 一度卡住；还有 P5 的 `ReportMemoryException`。
- **根因**：未定位。`WindowServer` 高占用多半和图形翻译层的开销有关（推断）；iCloud 同步是开机后一段时间的正常行为。
- **下一步**：`cd45` 先去掉 `ReportMemoryException` 这一项，再观察；`WindowServer` 需要单独做性能取样。

## P8 Music 歌词页绿块、偶发杂音（旧问题）

- **绿块**：歌词页背景出现纯绿色块。全零的 YCbCr 转成 RGB 正好是纯绿，推测是动态背景（封面视频）的画面缓冲是空的。`cd38` 上没有出现之前那种 `&8f0` 像素格式错误，是另一个触发点。未定位。
- **杂音**：40 分钟里只对上一次 `coreaudiod` 的 `Audio IO Overload`（调度延迟约 56 ms）。和 CPU 负载的关系不确定。未定位。
- **下一步**：Music 能出声以后再查；出现时记下时间。

## P9 软件钥匙包 A1+ 的遗留项

- 审查里三个只影响诊断的小问题（环形记录的读写顺序、`ring_seq` 接近上限时循环不结束、每次调用都重写诊断页），留到下次改钥匙包代码时修。
- 还没测过：非空的错误密码（空密码已确认会被真正校验后拒绝）、锁屏解锁、改密码后新旧密码的正反测试。
- 各进程按用户句柄查询钥匙包状态都拿到 `NotFound`（主要是 `coreauthd`，另有 `ctkd`、`duetexpertd`、`assistantd`、`corespotlightd`），目前没看到副作用。

---

## 相关镜像（都在 `UniXNU/out/flash/`，从内存启动）

| 镜像 | 内容 | 上机 |
|---|---|---|
| `cd41a-music`（`4fbaafc7`） | `cd39` 内核加两个设备树属性 | 是 |
| `cd42-music`（`862c7da1`） | 设备树缺失记录、A1+、带 `product-id` | 是（照片闪退） |
| `cd43-music`（`e91bc781`） | 只给 FairPlay 的 `serial-number`/`unique-device-id`，去掉 `product-id` | 是 |
| `cd44-music`（`435862f6`） | 再加只给 FairPlay 的 `product-id` | 是（`-42651` 为 0） |
| `cd45-music`（`6009b731`） | FairPlay 调用记录 `kern.unixnu_fp_calls`、禁掉 `ReportMemoryException` | 否 |
