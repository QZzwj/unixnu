# Apple Music：没声音、全屏播放页纯绿（4carbon 分析原文 + Claude 核对）

- 2026-11-26，4carbon（agy，`gemini-4-carbon-high`）在隔离的分析仓库里只读分析，输入是下面附录的脱敏证据和当时的源码副本（`AdrenoMetal`、`metal2vulkan`、`Adreno740`、`SoftwareAES` 的 `NativeAES.cpp`、Apple ID 设计文档、`vmm-hide` 内核补丁）。报告中 `src/…` 路径指那份副本：`src/fairplay/NativeAES.cpp` = `UniXNU/drivers/SoftwareAES/NativeAES.cpp`，`src/fairplay/apple-id-login-design.md` = `docs/superpowers/specs/2026-11-18-apple-id-login-design.md`，`src/AdrenoMetal` = `UniXNU/drivers/AdrenoMetal`，`src/Adreno740` = `UniXNU/drivers/Adreno740`。
- 记录在 `HANDOFF.md`"待解决的新增实机问题记录"第 11 条。

## Claude 核对（对着源码，2026-11-26）

- **属实**：
  - `NativeAES::isKeySupported()` 只对 `0`、`0x899`、`0x89c`、`0x8a4` 返回真，别的选择器直接返回假、**不计数**；`performAES()` 开头的参数检查（长度不是 16 的倍数、位数不是 128/192/256）也在计数之前返回。所以此前"没有任何被拒的 AES 请求"只覆盖走到 `performAES` 选择器分支的请求，FairPlayIOKit 若先问 `isKeySupported(X)` 得到假就放弃，计数器看不到。这一点修正了 HANDOFF 里的说法。
  - `supportsFamily:` 对 `1001..1003`（Apple1–3）、`3001/3002` 回答真（`bridge/NativeMetalCapabilities.rs`）；`familyForCaller` 只对 `RenderBox.framework` 屏蔽 Apple3 及以上。
  - 插件只给 CoreAnimation 关压缩（`CAEnableIOSurfaceCompression`、`CA_DISABLE_FRAMEBUFFER_COMPRESSION`），只读地查询 MobileGestalt 压缩能力字典，不覆盖。
  - YCbCr 定点系数表与报告一致；全零 YCbCr 转 RGB 得 R=B=0、G>0（纯绿），这一步是算术，成立。
- **推断、待上机核实**：
  - 谁请求了 `&8f0`、绿色具体画在哪一层，报告给的是两条候选路径，没有证据定案。
  - FairPlay 的 5 个原因排序是推断；"首次播放 3 次重试后锁死"的说法与现象吻合，但没有 FairPlayIOKit 内部证据。
  - 报告里的 `&8f0` 名称（`kCVPixelFormatType_Lossless_420YpCbCr8BiPlanarFullRange`）和 `-6680`（`kCVReturnInvalidPixelFormat`）与 CoreVideo 公开头文件的命名一致，没在本机头文件里逐字核对。
- **不照做**：
  - 报告建议"移走 `/private/var/db/fpsd`"会丢掉本机 FairPlay 状态，要先征得用户同意，做备份，由用户用 `sudo` 执行。
  - 报告建议"拦截 `CVPixelBufferCreate` 把 `&8f0` 换成 `420f`"要改导入表，风险大，排在"如实回答能力"之后。
- **便宜的下一步**：在 `isKeySupported()` 的拒绝分支加计数和"最后一个被问到的选择器"，导出到 `kern.unixnu_fairplay_diag`，就能知道 FairPlayIOKit 在 `0x89c` 之后还想要什么键。

---

## 4carbon 报告原文

- **分析对象**：小米平板 6S Pro（`sheng`，SM8550 / Adreno 740），UniXNU 上的 macOS 27.3（`26C5035r`），机型身份 `Mac17,11`（`EVIDENCE.md:3`、`EVIDENCE-music.md:3`）
- **分析范围**：仅基于 `EVIDENCE-music.md`、`EVIDENCE.md` 及本仓库 `src/fairplay`、`src/AdrenoMetal`、`src/metal2vulkan`、`src/Adreno740` 源码做只读静态分析。
- **表述约定**：文中严格区分 **【事实】**（附精确 `文件:行号` 或证据原文引用）、**【推断】**（基于源码与实机日志的逻辑推导）与 **【不确定】**（涉及未开源系统二进制内部实现、需上机实证确认的环节）。

---

## 执行摘要

1. **问题 A（FairPlay Streaming 生成 SPC 失败 `-42966` / 内核 `FairPlayIOKit` `-42651`，无声）**：
   - **最可能根因（【推断】）**：Apple Music 播放受保护曲目（CBCS 加密且请求可持久化密钥 `Key should have been persistable?: YES`，`EVIDENCE-music.md:6`）时，本地生成 SPC（Server Playback Context）不仅需要 `0x899`/`0x89c` 软件派生包裹键，还依赖 **硬件安全芯片/设备身份证明链（SEP / BAA / GID `0x8a1` 或预置 FairPlay 根密钥包）**，或受到 **旧 `/private/var/db/fpsd` 持久化状态与新开放的 `0x89c` 软件派生键不一致**、`NativeAES::isKeySupported()` 静默拒绝未计数选择器（如 `0x8a1`/`0x89b`）、以及 `Music` 及媒体辅助进程看到 `kern.hv_vmm_present=1` 的叠加影响。
   - **推进策略**：先跑已备好的 `vmm-hide=...,Music` 变体镜像排除 `Music` 进程内 VM 分支因素，同时清理/隔离 `/private/var/db/fpsd` 排除残留包裹状态并修复回环代理 `Connection refused`；若干净状态下最终收敛到缺少 SEP/BAA 或芯片共享秘密 GID（`0x8a1`），则触及 `src/fairplay/apple-id-login-design.md:36` 与 `src/fairplay/apple-id-login-design.md:155-159` 定义的无 SEP 非苹果硬件客观物理边界。
2. **问题 B（全屏播放页专辑封面以外背景整片纯绿，伴随 `CVPixelBufferCreate` 对 `&8f0` 返回 `-6680`）**：
   - **最可能根因（【事实】+【推断】）**：`'&8f0'`（`0x26386630`）是 Apple 无损压缩 8-bit 4:2:0 Full-Range 双平面 YCbCr 格式。本机内核 `IOSurface` 无 Apple AGX 驱动支持该压缩布局，`CVPixelBufferCreate` 返回 `-6680`（`kCVReturnInvalidPixelFormat`）。上游图像/媒体框架之所以请求 `'&8f0'`，与本机机型为 Apple Silicon `Mac17,11`、MobileGestalt 压缩字典以及 `AdrenoMetal` 在 `MTLDevice` 上宣称 `MTLGPUFamilyApple1..Apple3`（`src/AdrenoMetal/bridge/NativeMetalCapabilities.rs:182`）有关（【推断】）。分配失败导致下游复用了未写入的全零 YCbCr 缓冲（或绑定了 `nil` 双平面纹理槽位读回全 `0`），而 **YCbCr 全零 `(Y=0, Cb=0, Cr=0)` 经标准 BT.601/BT.709/BT.2020 矩阵转 RGB 时 R、B 被钳位为 `0`，G 分量恒为显著正值（线性 `0.30~0.53`，sRGB `0.58~0.76`）**，在 `Music` 进程自身的背景 Metal 着色器（或 `AdrenoMetal` 的 `YCbCrConverter` 计算管线）中被渲染并模糊为整片纯绿背景。
   - **修复策略**：先用板上 `clang` 探针与 `CVPixelBufferCreate` 断点定位请求 `'&8f0'` 的具体系统框架（极可能为 `CMPhoto` / `ImageIO`，因其同样出现在照片 App 的 `80x80`、`520x520`、`1200x1200` 方形缩略图上，`EVIDENCE-music.md:14`），优先在能力查询点（如 `familyForCaller` 或对应配置键）如实回答不支持无损压缩使其自然回退到 `'420f'`/`'BGRA'`，同步核查 `VTPixelTransferSession` 对 `'420f'` 的兼容性。

---

## 问题 A：FairPlay Streaming 生成 SPC 失败（`-42966` / `-42651`）无声分析

### A.1 软件 AES 不再拒绝请求后，`FairPlayIOKit` 仍报 `-42651` 的可能原因（按可能性从高到低排序）

先梳理已知错误链基线（**【事实】**）：
- 每次点击播放时，`Music` 进程内 `FigCPECryptorPKD` 调用 `FigPKDCPECryptorCreateKeyRequest` 失败返回 `err=-42966 keyRequest:0x0`，日志打印 `ck_logRequestDataCreationFailed: FAILED to create SPC on cryptor (error = -42966)`、`Encryption method: CBCS-mode per-sample AES encryption`、`Key should have been persistable?: YES`，`com.apple.han` 同报 `-42966`，紧邻 `ckr_setContentKey: … Using this content key`（`EVIDENCE-music.md:6`）。
- 内核 `FairPlayIOKit` 仅在**单次开机后第一次播放的那一刻**连续报 **3 次** `Assertion failure: status == -42651`；之后同一次开机内即使重开 `Music` 也不再出现 `-42651`，但 SPC 每次仍报 `-42966`（重新登录 Apple 账号后 8 分钟内 242 次，`EVIDENCE-music.md:7`、`EVIDENCE-music.md:9`）。（注：`-42651` 与 `-42966` 的苹果内部私有枚举符号名不在本仓库源码中，具体枚举名**【不确定】**）。
- 在 `src/fairplay/NativeAES.cpp:38-42` 与 `src/fairplay/NativeAES.cpp:215-219` 开放 `0x89c`（按 `/chosen/unique-chip-id` 域分离 SHA-256 派生）之前，`0x89c` 被拒 3 次，与 `-42651` 次数一致；开放之后，`0x89c` 在开机 2 分钟内被调用 12 次、之后 13 次，`0x899` 被调用 1 次，`performAES` 中没有任何被拒的 AES 请求（`native_aes_unsupported_key == 0`），但首次播放时 `-42651` **依然出现 3 次**（`EVIDENCE-music.md:8`）。

由此可先得出一个关键结构性**【推断】**：`FairPlayIOKit` 在首次收到 FairPlay Streaming（FPS）请求时会执行一个最多重试 3 次的惰性会话/密钥包初始化流程，一旦 3 次均以 `-42651` 失败，本次开机内 `FairPlayIOKit` 或 `fairplayd` 会将 FPS 状态锁死为不可用并直接快速失败返回给上层（表现为 `Music` 持续 `-42966` 而内核不再打断言）。开放 `0x89c` 让该初始化走过了“调用 `performAES(0x89c)`”这一步，但在紧随其后的校验或下游步骤上仍然触发了同一个失败出口 `-42651`。

以下按可能性从高到低列出 5 类原因、依据与设备端区分方法：

---

#### 排序 1（最高可能）：缺少硬件设备身份认证（SEP / BAA）或芯片共享秘密 GID（`0x8a1`），触发 Apple Music DRM（尤其 `persistable = YES`）硬件信任根边界

- **【事实】依据**：
  1. `EVIDENCE-music.md:6` 记录本次播放请求明确要求 **可持久化内容密钥**（`Key should have been persistable?: YES`，CBCS AES 加密）。
  2. `EVIDENCE-music.md:10` 证实本机无安全芯片（SEP）：`akd` 报 `Anisette succeeded, but BAA failed`（SEP 密钥生成失败 `-26275`），IDS 与 iCloud 钥匙串圈同样因无 SEP 失败。
  3. `src/fairplay/apple-id-login-design.md:36` 已静态确认：Apple Music DRM 曲目、Apple TV+ 等 FairPlay 内容 DRM 依赖全芯片共享硬件秘密 **GID**（`parent = 1001`，如选择器 `2209` / `0x8a1`），而非仅依赖每机独立 UID1（`parent = 2000`）；同时 `src/fairplay/apple-id-login-design.md:157` 指出本机 `mobileactivationd` 为占位进程 `unixnu-absentd`，无法签发硬件 UCRT / BAA 客户端证书（`DeviceIdentityIssueClientCertificateWithCompletion` 失败）。
- **作用机理（【推断】）**：
  - 与仅需 `0x899` 包裹本地 OTP 状态的 Anisette（`adid`）不同，FairPlay Streaming 生成 SPC（尤其是 `persistable = YES` 的 Apple Music 订阅流/离线可用密钥）需要 `fairplayd` / `fairplaydeviceidentityd` 将设备级 FairPlay 身份（FPDI / FairPlay 硬件证书或预置密钥包）装入 `FairPlayIOKit` 以加密构造 SPC。
  - 由于本机没有 SEP/UCRT/BAA，在开机阶段 `fairplaydeviceidentityd` 无法完成硬件身份签发（或只能写入未就绪/软件降级的空状态）；到第一次播放时，`FairPlayIOKit` 尝试用 `0x89c` 导入或解封 FPS 设备密钥包时发现缺少合法的硬件身份材料（或待解封的出厂 FairPlay 载荷本应由硬件 GID/UID 保护，软件随机派生键解出明文无法通过内部完整性/签名校验），遂 3 次返回 `-42651`。
- **如何在设备上区分**：
  - 在开机后首次点击播放的同一时间窗口，抓取 `fairplaydeviceidentityd`、`fairplayd` 与内核日志：
    ```sh
    log show --last 5m --info --debug --predicate 'process IN {"fairplaydeviceidentityd", "fairplayd", "adid", "akd"} OR senderImagePath CONTAINS[c] "FairPlay"'
    ```
  - 若看到 `fairplaydeviceidentityd` 在开机或首次播放时先一步报 `DeviceIdentityIssueClientCertificate` / BAA / `-26275` / `ucSendFPDIMessage` 失败，且清空 `/private/var/db/fpsd` 重启后首次播放依然报完全相同的 FPDI/BAA 错误与 `-42651`，即可确认卡在无 SEP/BAA/GID 硬件边界。

---

#### 排序 2（高可能）：软件派生的 UID 类密钥（`0x89c` / `0x899`）与已落盘的 `fpsd`/`adi` 旧数据、易失 NVRAM 状态或待解包载荷期望的密钥不一致

- **【事实】依据**：
  1. `src/fairplay/NativeAES.cpp:88-107` 实现的是**纯无填充、无认证标签的 `AES-CBC`**（注释 `src/fairplay/NativeAES.cpp:87`：`No padding, hidden device keys...`）。无论密钥正确与否，`cbc(..., IOAESDecrypt)` 对任意 16 字节整数倍密文都会返回 `0`（`kIOReturnSuccess`），不会在 `NativeAES` 层报错。
  2. `src/fairplay/apple-id-login-design.md:166` 显示第一阶段只开放了 `0x899`（未开放 `0x89c`），而 `0x89c` 是后续才开放的（`EVIDENCE-music.md:8`）；在这两个阶段之间，`/private/var/db/fpsd` 与 `/private/var/db/adi` 已在磁盘 Data 分区持久化了早期运行产物（`src/fairplay/NativeAES.cpp:33`）。
  3. `src/fairplay/NativeAES.cpp:40` 与 `src/fairplay/NativeAES.cpp:215-218` 中，`0x89c` 同时允许 `key->bits == 128 || key->bits == 256`，且使用 `sizeof(kFairPlayStreamingKeyLabel)`（含末尾 `\0` 共 30 字节）拼接 8 字节 `/chosen/unique-chip-id` 计算 SHA-256。
  4. `src/fairplay/apple-id-login-design.md:152` 记录：当前 `make-sheng-adt.py` 注入的 `IODTNVRAM`（`empty_nvram_proxy`）是**纯内存易失块，重启即清空**，而 `FairPlayIOKit` 明确引用了 `IONVRAM-FORCESYNCNOW-PROPERTY`。
- **作用机理（【推断】）**：
  - **子情形 2a（本地脏状态 / NVRAM 失步）**：在尚未开放 `0x89c` 的旧启动周期（或切换 Apple ID 前后，`EVIDENCE-music.md:9`），`fairplayd` 已在 `/private/var/db/fpsd` 写入了半初始化或旧世代包裹文件；或者 `FairPlayIOKit` 在上一次开机把防重放计数/世代号写进了内存态 `IODTNVRAM`，重启后 NVRAM 归零而磁盘 `/private/var/db/fpsd` 仍保留旧密文。当本次开机用 `0x89c`/`0x899` 解密校验时，`NativeAES` 返回成功，但 `FairPlayIOKit` 校验解密出的明文魔数、HMAC 或 NVRAM 单调计数失败，报 `-42651`。
  - **子情形 2b（`0x89c` 解包对象并非本机自产密文）**：`0x899` 明确是“本机加密落盘、本机解密读回”的自洽包裹键；但如果 `FairPlayIOKit` 在首次播放时用 `0x89c` 去解密一段**来自系统固件/驱动内嵌或苹果服务端下发的预包裹数据**（该数据在真机上与芯片出厂熔断 UID1 或服务端已知派生关系绑定，而非由本机 `NativeAES` 先加密生成），那么用本机自定义的 `"UniXNU software AES key 0x89c\0" || chip_id` 去 `IOAESDecrypt` 必然解出乱码，触发 `FairPlayIOKit` 内部校验失败 `-42651`（3 次重试恰对应未开放 `0x89c` 时被拒的 3 次 `performAES`！）。
- **如何在设备上区分**：
  1. **排除旧文件与 NVRAM 失步**：查看 `ls -la /private/var/db/fpsd /private/var/db/adi` 的时间戳与文件列表，以及 `ioreg -l -p IODeviceTree -n options`（或 `nvram -p`）中是否有 `FairPlay` 相关键；将 `/private/var/db/fpsd` 临时移走备份（如 `mv /private/var/db/fpsd /private/var/db/fpsd.bak`），在**同一次开机内**重启 `fairplayd`（或重启整机）后点击播放，观察首次播放是否仍出 `-42651`。
  2. **区分“加密自产数据”还是“解密外来数据”**：在 `NativeAES.cpp`（或只读诊断计数）中分别统计 `0x89c` 的 `IOAESEncrypt` 次数与 `IOAESDecrypt` 次数（见 `src/fairplay/NativeAES.cpp:200` 参数 `operation`）。如果在全新清空 `/private/var/db/fpsd` 的前提下，首次播放触发 3 次 `-42651` 期间 `0x89c` **只发生了 `IOAESDecrypt` 而从未发生过配对的 `IOAESEncrypt`**，即可铁证 `FairPlayIOKit` 正在用 `0x89c` 解密非本机软件键生成的外部密文。

---

#### 排序 3（中高可能）：`FairPlayIOKit` 查询了 `NativeAES` 未支持的选择器或能力，但被 `isKeySupported()` 等前置路径静默拒绝（未计入 `native_aes_unsupported_key`）

- **【事实】依据**：
  1. 在 `src/fairplay/NativeAES.cpp:220-226` 中，计数器 `native_aes_unsupported_key` 与 `native_aes_last_unsupported_selector` **仅在 `NativeAES::performAES()` 执行到第 220 行时才会写入**！
  2. 而在 `src/fairplay/NativeAES.cpp:74-77` 中，虚函数 `NativeAES::isKeySupported(unsigned selector)` 只对 `0`、`0x899`、`0x89c`、`0x8a4` 返回 `true`，对所有其他 selector（如 GID1 派生的媒体 DRM 键 `0x8a1`/`2209`、其他 UID1 派生键 `0x89b`/`2203`、原始键 `1000`/`1001`/`2000` 等，见 `src/fairplay/apple-id-login-design.md:109`、`src/fairplay/apple-id-login-design.md:151`）直接返回 `false`，**完全不更新任何计数器**！
  3. 此外，`src/fairplay/NativeAES.cpp:193` 在 IORegistry 上显式暴露了布尔属性 `NativeAESSoftwareKeysOnly = true`；`src/fairplay/NativeAES.cpp:73` 固定返回算法名 `"AES-CBC"`；`src/fairplay/NativeAES.cpp:78` `getSupportedOptions()` 固定返回 `1`；`src/fairplay/NativeAES.cpp:204-205` 对非 16 字节对齐（`bytes & 15`）或非 128/192/256 位请求直接提前返回 `kIOReturnBadArgument`（同样早于第 220 行的统计计数！）。
- **作用机理（【推断】）**：
  - “没有任何被拒的 AES 请求”（`EVIDENCE-music.md:8`）仅证明没有不支持的 selector 走到 `performAES()` 第 220 行，**并不能排除** `FairPlayIOKit` 在跑完 `0x89c` 步骤后，先调用 `aes->isKeySupported(0x8a1)`（或 `0x89b` 等）探测下一步所需的媒体/身份密钥，收到 `false` 后根本不调 `performAES()` 就直接中止并报 `status == -42651`！
  - 这也能完美解释为什么开机前 2 分钟 `0x89c` 用了 12 次而在开放 `0x89c` 前只记了 3 次拒绝（`EVIDENCE-music.md:8`）：开机时的调用方先问了 `isKeySupported(0x89c)` 得到 `false` 便跳过了 `performAES`，而首次播放路径上某一步直接调了 `performAES(0x89c)`（开放前被拒 3 次），开放后走到了下一个检查 `isKeySupported(X)` 的关卡！
- **如何在设备上区分**：
  - 在不重编内核前，可先在主机侧对 `26C5035r` 的 `com.apple.driver.FairPlayIOKit` 二进制（`src/fairplay/apple-id-login-design.md:15` 已做过符号核验）静态反查所有调用 `IOAESAccelerator::isKeySupported`、`performAES` 及读取 `NativeAESSoftwareKeysOnly` 的位置及传入的 selector 常量（纯静态分析即可百发百中看清是否查了 `0x8a1` 或 `0x89b`）。
  - 若后续需要上机验证，可在 `NativeAES::isKeySupported()` 返回 `false` 分支及 `performAES()` 第 205 行 `kIOReturnBadArgument` 分支补充诊断计数（排除自检 `2001`，`src/fairplay/NativeAES.cpp:160`、`src/fairplay/NativeAES.cpp:190`）。

---

#### 排序 4（中等可能）：`Music` 进程（及未列入 `vmm-hide` 的媒体/账户辅助守护进程）看到 `kern.hv_vmm_present = 1`，导致用户态 VM 分支与 `fairplayd` 实体机分支错配

- **【事实】依据**：
  1. `src/fairplay/macos-vmm-present-proc-filter.patch:33-53` 与 `src/fairplay/macos-vmm-present-proc-filter.patch:61-92` 按 `proc_best_name(req->p)` 做精确逗号分隔全名匹配。
  2. 当前默认配置为 `vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd`（`EVIDENCE-music.md:3`、`src/fairplay/apple-id-login-design.md:124`）。`Music` **不在名单中**，且 `apsd`、`itunescloudd`、`amsengagementd`、`storeaccountd`、`mediaremoted` 等辅助进程也都不在名单中（`EVIDENCE-music.md:10` 已实锤 `apsd` 走了虚拟机分支 `AppleVirtualPlatform:Identity`）。
  3. `src/fairplay/apple-id-login-design.md:15` 指出，当读到 `kern.hv_vmm_present = 1` 时，苹果 FairPlay 相关客户端代码会转向半虚拟化通道（如查找不存在的 `AvpFairPlayDriver` 或携带 VM 标志）。
- **作用机理（【推断】）**：
  - 注意首次播放时内核 `FairPlayIOKit` **确实收到了调用并报了 3 次 `-42651`**（`EVIDENCE-music.md:7`），说明 `Music` 看到 `hv_vmm_present = 1` 并没有彻底阻止请求到达 `FairPlayIOKit`（`Music` 内的 `MediaToolbox` 仍通过 XPC 请求了看到 `hv_vmm_present = 0` 的 `fairplayd`）。因此它单独解释 `-42651` 的概率低于前三条。
  - 但仍有两种耦合可能：① `Music`（`MediaToolbox` / `FigCPECryptorPKD`）因读到 `hv_vmm_present = 1`，在发给 `fairplayd` 的 SPC 请求参数字典中填入了 VM 客户机模式标志/版本，而处于物理机模式的 `fairplayd` + `FairPlayIOKit` 将其判为非法请求组合返回 `-42651`；或者在 `fairplayd` 首次失败后，`Music` 每次后续重试都在进程内直接因找不到 `AvpFairPlayDriver` 快速返回 `-42966`；② 参与 Apple Music 订阅密钥/账户令牌协商的后台守护进程（如 `itunescloudd`、`amsengagementd`、`apsd`）因处于 VM 分支未能准备好上游凭证。
- **如何在设备上区分**：
  - 直接使用已备好的 `vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd,Music` 镜像做 A/B 对比（详见 A.2）；若怀疑其他守护进程，再用 `--arg` 零重编追加 `itunescloudd,amsengagementd,storeaccountd,apsd` 观察日志差异。

---

#### 排序 5（较低可能）：平台属性（`IOPlatformSerialNumber`、MLB、机型 `Mac17,11` 配套设备树/IORegistry 属性）缺失或格式不符

- **【事实】依据**：
  1. 本机机型身份声明为 Apple Silicon 的 `Mac17,11`（`EVIDENCE-music.md:3`）。
  2. 根据项目安全红线 `src/fairplay/apple-id-login-design.md:41` 与 `src/fairplay/apple-id-login-design.md:153`，系统严禁填写任何真机序列号（`IOPlatformSerialNumber`）或主板码（`MLB`）；目前仅确认 `ShengEthernet`（`en0`）具备 `IOBuiltin = true` 与固定单播 MAC，且 `IOPlatformUUID` 由 `unique-chip-id` 稳定生成。
  3. 本机的 Anisette 设备令牌签发已经成功（`Anisette succeeded`，`EVIDENCE-music.md:10`）。
- **作用机理（【推断】）**：
  - 之所以排在末位，是因为同样依赖 `FairPlayIOKit` 与本机平台属性的 `adid`（Anisette）和 `fairplayd` 常驻启动均已成功通过，说明 `FairPlayIOKit` 并未在入口处因缺少真机序列号而直接拒绝工作。
  - 但不能完全排除 `FairPlayIOKit` 内部专门构建 Streaming SPC 的子例程会额外读取 `IOPlatformExpertDevice` 或 `/chosen` 下的某个非空字节属性（例如检查 `IOPlatformSerialNumber` / `serial-number` / `chip-id` / `board-id` 键是否存在且长度非零），当返回 `NULL` 时触发内部断言 `status == -42651`。
- **如何在设备上区分**：
  - 在设备上只读执行 `ioreg -rd1 -c IOPlatformExpertDevice` 与 `ioreg -p IODeviceTree -n chosen -l`，列出当前实际存在与缺失的属性键；结合 `FairPlayIOKit` 二进制中 `IORegistryEntry::getProperty` / `copyProperty` 引用的字符串常量表比对是否存在空指针早退（遵守 `src/fairplay/apple-id-login-design.md:153` 纪律：仅核验格式属性存在性，绝不填入真机序列号或算号三码）。

---

### A.2 已准备好的 `vmm-hide=...,Music` 变体镜像：能区分什么、不能区分什么及下一步排查清单

#### 1. 它能区分什么
- **精确隔离 `Music` 主进程自身的虚拟化分支效应**：根据 `src/fairplay/macos-vmm-present-proc-filter.patch:45-50` 与 `src/fairplay/macos-vmm-present-proc-filter.patch:88-90`，追加 `,Music` 后，`proc_best_name` 为 `"Music"` 的进程调用 `sysctlbyname("kern.hv_vmm_present", ...)` 将得到 `0` 而非 `1`，并递增 `native_vmm_hide_hits`。
- 它能直接回答两个是非题：
  1. **`Music`（含其进程内加载的 `MediaToolbox` / `AVFCore` / `CoreFP`）是否读取了 `kern.hv_vmm_present`？**（对比启动 `Music` 并点击播放前后 `native_vmm_hide_hits` 的增量，或在日志中观察分支变化）。
  2. **`Music` 进程看到 `hv_vmm_present = 1` 是否就是导致 `FairPlayIOKit -42651` 或 `FigPKDCPECryptorCreateKeyRequest -42966` 的充分原因？**（若该镜像下 `-42651` 消失，或错误推进到网络请求 CKC 阶段，即证实为 `Music` 进程内 VM 分支所致）。

#### 2. 它不能区分什么
1. **不能区分 `Music` 进程之外的独立辅助守护进程 / XPC 服务看到 `hv_vmm_present = 1` 的影响**：`native_vmm_present_hidden_in_list` 是精确全名匹配（`src/fairplay/macos-vmm-present-proc-filter.patch:48`）。诸如 `itunescloudd`、`amsengagementd`、`mediaremoted`、`storeaccountd`、`apsd`（已确认走 `AppleVirtualPlatform:Identity`，`EVIDENCE-music.md:10`）以及任何沙箱媒体/DRM XPC helper 进程仍会读到 `1`。
2. **不能区分不经 `kern.hv_vmm_present` 的虚拟化检测**：若某个内核扩展直接调用 `IODTGetDefault("vmm-present", ...)` 读取设备树 `/defaults/vmm-present`（该值必须保持为 `1` 以免 `AMFI` panic，`src/fairplay/apple-id-login-design.md:49`），`sysctl` 过滤对其无效。
3. **不能区分所有非虚拟化根因**（即 A.1 排序 1、2、3、5 及 A.3）：
   - 缺少硬件 SEP / BAA / GID（`0x8a1`）导致的设备身份或内容 DRM 拒绝；
   - `/private/var/db/fpsd` 中残留的旧包裹状态或 `0x89c` 解密外部密文不匹配；
   - `NativeAES::isKeySupported()` 静默返回 `false` 的未观测 selector；
   - `IOPlatformExpertDevice` / 易失 `IODTNVRAM` 属性缺失；
   - `lo0` 本地回环 `Connection refused` 引起的网络阻塞。

#### 3. 如果该镜像仍失败，下一步具体该看什么

1. **必查 `sysctl` 项（必须在开机后“第一次点击播放”前后各读一次做差分）**：
   - `sysctl kern.bootargs`：确认 `vmm-hide=...` 未超出内核补丁中的 `static char vmm_hide[256]` 缓冲区（`src/fairplay/macos-vmm-present-proc-filter.patch:62`）及引导加载器 1000 字节上限（`src/fairplay/apple-id-login-design.md:53`）。
   - 读取板级导出的 FairPlay / SoftwareAES 只读 `sysctl`（见 `src/fairplay/apple-id-login-design.md:119` 与 `src/fairplay/apple-id-login-design.md:173`，如 `sysctl -a | grep -E 'unixnu|aes|fairplay|vmm'`），重点记录首次播放触发 3 次 `-42651` 前后的瞬间增量：
     - `native_vmm_hide_hits`（`src/fairplay/macos-vmm-present-proc-filter.patch:30`）
     - `native_aes_fairplay_89c_uses`、`native_aes_fairplay_key_uses`（`0x899`）、`native_aes_completed`、`native_aes_bytes`（`src/fairplay/NativeAES.cpp:19-29`）：确认首次播放那 1 秒内 `0x89c` 究竟被调了 0 次、1 次还是 3 次，每次处理了多少字节。
     - `native_aes_unsupported_key`、`native_aes_last_unsupported_selector`、`native_aes_last_unsupported_bits`（`src/fairplay/NativeAES.cpp:20-26`）：复核是否仍为 `0`。

2. **必抓 `log show` 日志谓词（紧抓首次播放触发 `-42651` 的时间窗）**：
   - **谓词 ① — 抓首次播放前后的完整内核+守护进程错误链**：
     ```sh
     log show --last 3m --info --debug --predicate '
       senderImagePath CONTAINS[c] "FairPlay" OR
       process IN {"fairplayd", "fairplaydeviceidentityd", "adid", "Music", "akd", "itunescloudd", "amsengagementd"} AND (
         eventMessage CONTAINS "-42651" OR
         eventMessage CONTAINS "-42966" OR
         eventMessage CONTAINS "SPC" OR
         eventMessage CONTAINS "FigCPE" OR
         eventMessage CONTAINS "FPDI" OR
         eventMessage CONTAINS "DeviceIdentity" OR
         eventMessage CONTAINS "BAA"
       )'
     ```
   - **谓词 ② — 排查是否有其他辅助进程落入 `AvpFairPlayDriver` / `AppleVirtualPlatform` 分支**：
     ```sh
     log show --last 10m --info --debug --predicate '
       eventMessage CONTAINS[c] "AvpFairPlay" OR
       eventMessage CONTAINS[c] "AppleVirtualPlatform"'
     ```

3. **必查文件、目录与 IORegistry 节点**：
   - `/private/var/db/fpsd` 与 `/private/var/db/adi`：`ls -laeO /private/var/db/fpsd /private/var/db/adi`，检查文件生成时间是否早于 `0x89c` 启用日期，并做一次备份移走 `/private/var/db/fpsd` 后的干净启动对照。
   - `ioreg -r -c com_apple_driver_FairPlayIOKit -l -w 0`：查看挂载在其下的 `FairPlayIOKitUserClient` 子节点的 `IOUserClientCreator` 属性，确认实际打开内核驱动的客户端进程列表。
   - `ioreg -rd1 -c IOPlatformExpertDevice` 与 `nvram -p`：核查平台属性与易失 NVRAM 中的 FairPlay 同步键（`src/fairplay/apple-id-login-design.md:152-153`）。

---

### A.3 本地回环 `Connection refused`（`lo0`）对播放的影响、确认与规避

#### 1. 对播放各阶段的影响分析
- **已知证据（【事实】）**：`Music` 进程有 23 次连接本机回环地址（`lo0`）某端口被拒（`Connection refused`），证据指出系统代理可能指向一个未在运行的本地代理（`EVIDENCE-music.md:11`）；同时当前报错停在 `FigPKDCPECryptorCreateKeyRequest … err=-42966 keyRequest:0x0`（`EVIDENCE-music.md:6`）。
- **对“生成 SPC 与请求密钥（CKC）”的影响（【推断】）**：
  1. **SPC 本地生成阶段**：`keyRequest:0x0` 表明失败发生在本地构造 SPC 二进制载荷时（伴随内核 `FairPlayIOKit -42651`），通常无需访问外网——**除非** `Music` / `fairplayd` 本地尚未缓存苹果 FPS 服务器证书（FairPlay Application Certificate）而需先通过 HTTPS 拉取证书，此时死代理被拒会导致证书拉取失败。但鉴于日志已走到 `ckr_setContentKey: … Using this content key` 并触发内核 `FairPlayIOKit -42651`（`EVIDENCE-music.md:6-7`），当前 `-42651` 主因仍在本地 FairPlay 栈。
  2. **CKC 远端换取阶段（必然阻断项）**：即便修好了本地 SPC 生成，下一步 `Music` 必须通过 HTTPS POST 将 SPC 发往苹果密钥服务器（KSM）换取 CKC（Content Key Context）才能装入解密器。若系统 HTTP/HTTPS/SOCKS 代理指向死掉的 `127.0.0.1:<port>` 且不回退直连，KSM 请求会直接因 `ECONNREFUSED`（POSIX 61）失败，曲目依然无法起播。
- **对“取流（音频分片与无 DRM 试听）”的影响（【推断】）**：
  - HLS 播放列表（`.m3u8`）、CBCS 加密音频分片（`.m4a`/`.mp4`）以及不带 FairPlay DRM 的曲目免费试听流（Preview）/ 本机导入无 DRM 曲目云端匹配均走 `CFNetwork` / `AVAssetDownload`。若命中失效的本机代理，会导致取流直接报错无法缓冲，或每次连接先在 `lo0` 碰壁重试引发严重起播卡顿。

#### 2. 怎么在设备上确认
1. **核查系统代理配置**：
   ```sh
   scutil --proxy
   networksetup -listallnetworkservices
   ```
   检查输出中 `HTTPEnable`、`HTTPSEnable`、`SOCKSEnable`、`ProxyAutoConfigEnable` 是否为 `1` 且 `HTTPProxy`/`HTTPSProxy`/`SOCKSProxy` 指向 `127.0.0.1` 或 `localhost`。
2. **核查回环端口监听状态**：
   ```sh
   netstat -anv -p tcp | grep 127.0.0.1
   ```
   确认该端口确实无进程处于 `LISTEN` 状态。
3. **关联 `Music` 网络日志与无 DRM 对照**：
   - 运行 `log show --last 5m --info --predicate 'process == "Music" AND (subsystem == "com.apple.network" OR subsystem == "com.apple.CFNetwork")'`，确认 23 次 `Connection refused` 对应的目标域名与端口号。
   - 在 `Music` 内播放一首**本地导入的无 DRM 音频文件**（如普通 `.mp3`/`.m4a`）及一首在线曲目的**免费试听片段**，直接区分音频输出硬件（扬声器/耳机路由）+ 纯网络取流是否正常。

#### 3. 怎么规避
- **场景 A（网络可直接访问外网或由上游网关透明分流）**：关闭指向无效本地端口的系统代理（以服务名 `Ethernet` 或 `Wi-Fi` 为例）：
  ```sh
  networksetup -setwebproxystate "Wi-Fi" off
  networksetup -setsecurewebproxystate "Wi-Fi" off
  networksetup -setsocksfirewallproxystate "Wi-Fi" off
  networksetup -setautoproxystate "Wi-Fi" off
  ```
- **场景 B（必须经本机代理才能连通苹果媒体/鉴权域名）**：先拉起对应的本地代理进程，确认 `127.0.0.1:<port>` 正常监听且 `curl -I https://music.apple.com` 返回 HTTP 200 后，完全退出并重开 `Music`。

---

## 问题 B：全屏播放页整片纯绿与 `&8f0` 像素格式 `-6680` 分析

### B.4 `&8f0` 格式定义、CoreVideo/IOSurface 选用条件及本仓库压缩能力宣称核查

#### 1. `&8f0` 是什么格式，`-6680` 代表什么
- **【事实】**：
  - `'&8f0'` 的大端四字符码（FourCC / `OSType`）为 `0x26386630`。
  - 本仓库 `src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:65-69` 的注释已记录 CoreVideo 双平面 Full-Range YCbCr FourCC 家族命名规则：
    `// CoreVideo full-range two-plane OSTypes: 420f, 422f, 444f, xf20, xf22, xf44, pf20, pf22, pf44, &f20, &f22, &f44.`
    同时 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5317-5318` 记录了另一个以 `'&'` 开头的苹果压缩表面格式 `'&w4a'`。
  - 在 CoreVideo 公开像素格式编码规范中，前缀 `'&'` 表示 **Apple 硬件无损压缩（Lossless Compressed）**，`'8'` 表示 **8-bit**，`'f'` 表示 **Full-Range（全范围亮度 0–255，对应未压缩 `'420f'` `0x34323066`，见 `src/metal2vulkan/crates/metal2vulkan/src/bind/ycbcr_convert.rs:70`）**，`'0'` 表示 **4:2:0 双平面（Bi-Planar）**。因此 `'&8f0'` 即 **`kCVPixelFormatType_Lossless_420YpCbCr8BiPlanarFullRange`（无损压缩的 8-bit 4:2:0 Full-Range 双平面 YCbCr 格式）**。
  - `CVPixelBufferCreate` 返回的 **`-6680`** 是 CoreVideo 公开错误码 **`kCVReturnInvalidPixelFormat`**（请求的像素格式在当前系统/驱动下不受支持或无法创建对应的 `IOSurface`）。

#### 2. CoreVideo / IOSurface / 上层框架根据什么决定使用 `&8f0`
- **【事实】**：
  1. `EVIDENCE-music.md:14` 显示 `CVPixelBufferCreate` 对 `&8f0` 报 `-6680` 不仅出现在 `Music` 进程（13 次，`width N, height N` 正方形尺寸），还出现在 **照片 App**（`80x80`、`520x520`、`1200x1200`，同样全是正方形缩略图/封面尺寸）。
  2. `EVIDENCE.md:17` 的栈证实照片 App 使用 `ImageIO` + `CMPhotoDecompressionSession` 解码图像到 `IOSurface`。
  3. `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:480` 与 `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:495` 证实系统中存在 MobileGestalt 无损压缩能力字典查询 `MGCopyAnswer(CFSTR("AoKnINTLPoKML3ctoP0AZg"))`。
- **【推断】与【不确定】**：
  - **【推断】**：`CVPixelBufferCreate` 本身不会凭空把调用方请求的格式改成 `&8f0`（相反，正是 `CVPixelBufferCreate` 在校验格式表或向内核 `IOSurface` 申请压缩平面布局时因本机未加载 Apple AGX kext 拒绝了 `&8f0` 并返回 `-6680`）。真正决定请求 `&8f0` 的是 **`CVPixelBufferCreate` 的上游调用方**（从 `Music` 全屏封面背景与 `Photos` `80x80`/`520x520`/`1200x1200` 共现的正方形特征看，最可能是 **`CMPhoto.framework` / `ImageIO` 静态图像解码器**或 `VideoToolbox` / `MediaToolbox` 动态封面解码器，优先把 JPEG/HEIF 全范围 YCbCr `420f` 源图解码为省带宽的无损压缩 `&8f0`）。
  - **【推断】触发上游选用 `&8f0` 的判定依据通常来自以下三者之一**（由于 `CMPhoto` / `ImageIO` / `CoreVideo` 源码不在本仓库内，在跑断点/探针前具体是哪一项拍板属 **【不确定】**）：
    1. **平台身份与 MobileGestalt**：本机声明为 Apple Silicon `Mac17,11`（`EVIDENCE-music.md:3`），若 `MGCopyAnswer("AoKnINTLPoKML3ctoP0AZg")` 或芯片代际表返回非空压缩能力字典，解码框架会默认开启无损压缩输出；
    2. **`MTLDevice` 宣称支持 `MTLGPUFamilyApple1..Apple3`**：在苹果生态中，凡支持 `MTLGPUFamilyApple1` 的真机 GPU 均原生支持统一内存无损压缩（见 `src/metal2vulkan/crates/metal2vulkan-conformance/src/metal_side.rs:2244-2246`），而本仓库 `AdrenoMetal` 对 `supportsFamily:` 的 `Apple1..Apple3` 返回了 `YES`；
    3. **虚拟化标志未抑制或调用早于插件加载**：`AdrenoMetal` 仅在打开 Metal 设备时设置了 CoreAnimation 的 `CAEnableIOSurfaceCompression = false`（`src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:228`），该偏好项既不影响 `CMPhoto`/`CoreVideo`，在 `MTLDevice` 初始化前也尚未写入。

#### 3. 本仓库源码压缩能力宣称全量核查（`AdrenoMetal` / `metal2vulkan` / `Adreno740`）

核查结论（**【事实】**）：三个目录**没有任何代码直接声称支持 `'&8f0'` 或 Apple 无损帧缓冲/IOSurface 压缩**，甚至多处主动关闭 CoreAnimation 压缩；但为了兼容 macOS Metal 设备发现、沙箱准入和着色器特性门控，**在 `MTLDevice` GPU 家族与 `IORegistry` 类名上模拟了内置 Apple Silicon GPU**，具体如下：

1. **IOSurface 属性、对齐与环境变量层（`AdrenoMetal`）**：
   - `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:227-228`（普通客户端进程）与 `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:571-572`（RenderServer）：调用 `CFPreferencesSetAppValue(CFSTR("CAEnableIOSurfaceCompression"), kCFBooleanFalse, kCFPreferencesCurrentApplication)` 显式要求关闭 CoreAnimation 的 IOSurface 压缩。
   - `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:448-449` 与 `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:502`：设置 `setenv("CA_DISABLE_FRAMEBUFFER_COMPRESSION", "1", 1)` 及 `CAEnableFramebufferCompression = false`。
   - `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:480` 与 `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:495`：RenderServer 只读查询 `MGCopyAnswer(CFSTR("AoKnINTLPoKML3ctoP0AZg"))` 记录诊断位 `bit4`，未做覆盖。
   - `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4673-4674` 与 `src/AdrenoMetal/bridge/NativeMetalCapabilities.rs:68-76`：`iosurfaceTextureAlignmentBytes` 与 `iosurfaceReadOnlyTextureAlignmentBytes` 固定回答 `16`（非压缩线性行对齐）。
   - `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4846-4866`：`newTextureWithDescriptor:iosurface:plane:` 仅按未压缩线性平面导入内存；`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:65-72` 虽然在 `YCbCrRange::from_surface_format` 的 Full-Range 匹配分支中列了 `0x26663230 | 0x26663232 | 0x26663434`（`&f20`/`&f22`/`&f44`，未含 `&8f0` `0x26386630`），但 `src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:540-676` 完全按未压缩线性字节行解析平面，无任何无损压缩解包实现，也未向系统注册任何 `IOSurface` 压缩格式支持表。

2. **`MTLDevice` 能力层（`AdrenoMetal` + `metal2vulkan`）**：
   - **向系统宣称了 Apple GPU 家族与统一内存内置设备身份（可疑诱因）**：
     - `src/AdrenoMetal/bridge/NativeMetalCapabilities.rs:182`：`"supportsFamily:" => [1001, 1002, 1003, 3001, 3002].contains(&arg) as u64`，对 `MTLGPUFamilyApple1`（`1001`）、`Apple2`（`1002`）、`Apple3`（`1003`）及 `Common1`/`Common2`（`3001`/`3002`）返回 **`1`（`YES`）**。
     - `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5244-5250`：`familyForCaller` 仅对 `RenderBox.framework` 屏蔽 `family >= 1003`（`Apple3+`），对 `ImageIO` / `CMPhoto` / `VideoToolbox` / `MediaToolbox` / `Music` 均原样返回 `Apple1..Apple3 = YES`；`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4694-4698` 的 `supportsFeatureSet:` 同样映射到 `MTLGPUFamilyApple1..Apple5`。
     - `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4677`：`hasUnifiedMemory` 返回 `YES`。
     - `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:44`、`src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:55` 及 `src/AdrenoMetal/IOGPUMetalDeviceShim.h:33`、`src/AdrenoMetal/IOGPUMetalDeviceShim.h:153-192`：macOS 下插件主类继承 `IOGPUMetalDevice`，返回的前端设备继承 `_MTLDevice`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5465`、`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5481`），并通过 `iogpu::install` 注入 `isBuiltIn -> YES`、`acceleratorPort -> port` 及 `IOGPUMetal*` 类方法解析桩。
   - **明确回答不支持或未实现的压缩/扩展格式能力**：
     - `src/AdrenoMetal/bridge/NativeMetalCapabilities.rs:189-205`：`supportsComputeCompressedTextureWrite`、`supportsBufferWithIOSurface`、`supportsExtendedXR10Formats`、`supportsYCBCRFormats12`、`supportsYCBCRPackedFormats12`、`supportsMemorylessRenderTargets` 均明确返回 `0`（此外 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5316-5319` 专门将 `supportsExtendedXR10Formats` 压为 `0` 以防系统选用 `'&w4a'` 压缩交换面）。
     - `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4705-4708`：`initFeatureQueries`、`initGPUFamilySupport`、`initWorkarounds` 均置为空函数 `{}`，阻止 `_MTLDevice` 基类填入 Apple GPU 硬件特性表。
     - `src/AdrenoMetal/IOGPUMetalDeviceShim.h:64-72` 与 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:945-961`：所有未显式实现的 `IOGPUMetalDevice` / `MTLDeviceSPI` 选择器统一由 `resolveStub` 或 `answerMissing` 返回 `0`/`NO`。
     - `src/metal2vulkan/docs/METAL-COVERAGE.md:66`、`src/metal2vulkan/docs/METAL-COVERAGE.md:1405`、`src/metal2vulkan/docs/METAL-COVERAGE.md:2559`、`src/metal2vulkan/docs/METAL-COVERAGE.md:2594`：`supportsBCTextureCompression` 与 `MTLTextureDescriptor.compressionType`（有损/无损压缩枚举）均为 `missing`；`src/metal2vulkan/crates/metal2vulkan-conformance/src/rt_side.rs:309` 标明运行时 `lossless_compression: false`。（注：`src/metal2vulkan/crates/metal2vulkan-runtime/src/pixel_format_info.rs:73-98` 的 `Device::pixel_format_info` 保存了 Apple M3 Max 的 `MTLPixelFormatInfo.flags` 测量值，但仅被桥内部 `nmb_device_linear_bytes_per_row` `src/AdrenoMetal/bridge/NativeMetalObjects.rs:806` 调用，未对外替换系统 SPI）。

3. **`IORegistry` 属性与服务类层（`Adreno740` + `AdrenoMetal`）**：
   - `src/Adreno740/NativeAdrenoAccelerator.cpp:7-8`、`src/Adreno740/NativeAdrenoAccelerator.cpp:16-25`：加速器 `IOService` 类名故意命名为 **`AGXAccelerator`**（继承 `IOAccelerator`，`src/AdrenoMetal/OriginalAcceleratorABI.h:11-14`），仅重写 `newUserClient` 与计数用的 `copyProperty`（`src/Adreno740/NativeAdrenoAccelerator.cpp:34-48`），**本仓库源码内未向其写入任何压缩支持或 `IOSurface` 格式属性**。
   - `src/Adreno740/NativeAdrenoPublish.cpp:12-14`、`src/Adreno740/NativeAdrenoPublish.cpp:455`、`src/Adreno740/NativeAdrenoPublish.cpp:1272-1290`：UserClient 类名故意命名为 **`AGXDeviceUserClient`** 以通过原装沙箱检查，但对非本插件（`type != 0x4147`/`0x4148`）的原装 `IOGPU` 库连接请求一律返回 `kIOReturnUnsupported`；仅设置 `"NativeSandboxGrant"`（`:1289`），另在 `NativeAdrenoGmuService.cpp:81` 和 `NativeAdrenoSmmuService.cpp:78-83` 设置内部寄存器窗口属性。

---

### B.5 为什么失败会表现为整片纯绿色，以及绿色是在哪一层画出来的

#### 1. 数学事实：全零字节作为 YCbCr 转成 RGB 必然是高饱和纯绿色
- **【事实】（直接由本仓库实测对齐 Metal 硬件的定点公式推导）**：
  - 在 RGB 格式中全零 `(0, 0, 0)` 是黑色；但在 8-bit 无符号 YCbCr 中，中性消色差（黑/白/灰）对应的色度零点是 **`(Cb = 128, Cr = 128)`**（10-bit 为 `512`）。当缓冲区或采样值为**全零 `(Y = 0, Cb = 0, Cr = 0)`** 时，10-bit 尺度下的色度偏移量 `Cb' = (0 << 2) - 512 = -512`、`Cr' = (0 << 2) - 512 = -512` 均处于**最大负偏移**（见 `src/metal2vulkan/crates/metal2vulkan/src/bind/ycbcr_convert.rs:40-46`）。
  - 代入 `src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:529-538` 的定点转换系数表计算 `v = clamp((L + kb * Cb' + kr * Cr' + 2048) >> 12, 0, 2048)`（输出通道值 `v / 2048`）：
    - **Full-Range（`420f` / `&8f0`，`Y = 0` 时 `L = 0`）**：
      - **BT.709**（`R: (-1, 12900)`, `G: (-1534, -3835)`, `B: (15201, 1)`，`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:534`）：
        - `R` 分子 `= 0 + 512 - 6,604,800 < 0` → 钳位为 **`0.0`**；
        - `B` 分子 `= 0 - 7,782,912 - 512 < 0` → 钳位为 **`0.0`**；
        - `G` 分子 `= 0 + (-1534)(-512) + (-3835)(-512) + 2048 = +2,750,976` → `>> 12 = 671` → **`G = 671 / 2048 ≈ 0.3276`**（线性值；若经 sRGB 曲线 `src/metal2vulkan/crates/metal2vulkan/src/bind/ycbcr_convert.rs:47-56` 则约为 **`0.606`**，对应 8-bit `RGB(0, 155, 0)`）。
      - **BT.601**（`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:533`）：`R = 0.0`，`B = 0.0`，**`G = 1083 / 2048 ≈ 0.5288`**（线性；sRGB 约 **`0.754`**，对应 `RGB(0, 192, 0)`）。
    - **Video-Range（`420v`，`Y = 0` 时 `L = 9576 × (-64) = -612,864`）**：
      - **BT.709**（`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:532`）：`R = 0.0`，`B = 0.0`，**`G = 617 / 2048 ≈ 0.3013`**（线性；sRGB 约 **`0.585`**，对应 `RGB(0, 149, 0)`）。
      - **BT.601**（`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:531`）：`R = 0.0`，`B = 0.0`，**`G = 1088 / 2048 ≈ 0.5313`**（线性；sRGB 约 **`0.756`**，对应 `RGB(0, 193, 0)`）。
  - 因此，无论使用哪种标准色度矩阵、Full 还是 Video 范围，**全零 YCbCr 输入转出的 RGB 恒为 R=0、B=0、G 显著大于 0 的整片纯绿色**。

#### 2. 绿色是在哪一层画出来的（【推断】）
- **排除项（【事实】+【推断】）**：
  - 全屏播放页前景的**专辑封面本身显示正常**，只有“专辑封面以外的背景”是整片纯绿（`EVIDENCE-music.md:13`），且系统整体桌面正常（`EVIDENCE.md:27`），证明**不是** `WindowServer` 桌面合成或 `GpuScanoutClient.h:50` 扫描输出层染色。
  - `Music` 错误日志中无 `vt:` 内核视频解码桥报错，也无 `native-metal` 报错（`EVIDENCE-music.md:15`），说明**不是**硬件视频解码器写坏像素，也**不是** Metal 管线编译/提交拒绝。
- **生成绿色的具体层次（【推断】，以下两条子路径必居其一，具体是哪一条在未抓纹理日志前属【不确定】）**：
  - Apple Music 全屏播放页的背景层是“专辑封面动态流光/高斯模糊动效层”（先将封面解码/缩放到小尺寸方形像素缓冲 `width N, height N`，再由 `Music` 进程内的 Metal 背景着色器采样、模糊并铺满背景 `CAMetalLayer`）。当 `CVPixelBufferCreate(..., '&8f0', ...)` 连续 13 次返回 `-6680`（`NULL`）时：
    1. **子路径 A（下游预分配的未压缩 YCbCr 缓冲保持全零被采样）**：上游 `&8f0` 解码缓冲创建失败（或回退到 `420f` 后在像素拷贝环节如 `VTPixelTransferSession` 失败，呼应 `EVIDENCE-music.md:16` 的 `VTPixelTransferSession BuildChain: Failed for '420f'`），导致一块已分配但从未被写入像素的 `420f`/`420v` `IOSurface`（物理页初始全 `0x00`）被送入渲染层：
       - 若渲染层以双平面 YCbCr `MTLPixelFormat`（如 `500` `YCBCR8_420_2P`）在 `plane: 0` 上创建纹理，则由 **`AdrenoMetal` 桥内的 `YCbCrConverter` 计算管线**（`src/AdrenoMetal/bridge/NativeMetalObjects.rs:1298-1315` → `src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:372-421`）在 GPU 上把全零平面转换成纯绿 `(0, G, 0)` 纹理，再由 **`Music` 的全屏模糊着色器**画满背景；
       - 若渲染层（如 `Music` 自身着色器或 `CoreImage`）分别在 `plane: 0`（`R8Unorm`）与 `plane: 1`（`RG8Unorm`）绑定双平面纹理并在自己的 fragment/compute shader 内做 YCbCr→RGB 乘矩阵，则直接在 **`Music` 进程自身的 Metal 背景渲染 Pass** 中算出纯绿画到背景 drawable 上。这两种方式在 Metal 层都是完全合法的调用，因此 `native-metal` 零报错（契合 `EVIDENCE-music.md:15`）。
    2. **子路径 B（`CVPixelBuffer` 为 `NULL` 导致双平面着色器采样 `nil` 纹理槽位读回全 `0`）**：`CVPixelBufferCreate` 返回 `-6680` 使 `CVPixelBufferRef` 为 `NULL`，`CVMetalTextureCache` 在进入 `AdrenoMetal` 之前即返回 `nil` 的 `Y` 纹理与 `CbCr` 纹理（因而 `AdrenoMetal` 零日志）；而 **`Music` 的双平面 YCbCr 背景着色器**未拦截 `nil` 纹理便提交了绘制，在 Vulkan `nullDescriptor` 下采样空槽位读回 `(0.0, 0.0, 0.0, 0.0)`（参见 `src/metal2vulkan/crates/metal2vulkan-runtime/src/tests/nil_slots.rs:1-20`），着色器内的 YCbCr→RGB 矩阵同样将 `(0, 0, 0)` 算成整片纯绿画在 `Music` 的背景 `CAMetalLayer` 上，再对常数纯绿做全屏模糊，结果仍是整片纯绿。

---

### B.6 修复方案、最小改动点、风险与验证方法

#### 1. 前置一步定界（板上 5 分钟探针，消除【不确定】项）
利用平板已有的 `clang`（`EVIDENCE.md:28`），在动手改码前先跑两个只读确认，锁定请求 `'&8f0'` 的精确框架：
1. **抓取 `CVPixelBufferCreate` 调用栈**：在 `Music` 打开全屏播放页时，用 LLDB 对 `CVPixelBufferCreate` 下条件断点 `(uint32_t)$x3 == 0x26386630`（ARM64 第 4 参数 `pixelFormatType` 在 `w3`）执行 `bt`，直接读出是 `CMPhoto`（`ImageIO`）、`VideoToolbox` 还是 `MediaToolbox` 传入了 `'&8f0'`。
2. **跑 20 行 ObjC 探针**：打印 `MGCopyAnswer(CFSTR("AoKnINTLPoKML3ctoP0AZg"))` 的返回值（参考 `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:495`），并对一张正方形 JPEG 调用默认参数的 `CMPhotoDecompressionSession`，看是否复现 `-6680`；同时测试 `CVPixelBufferCreate(..., '420f', ...)` 与 `VTPixelTransferSession` 在偶数正方形尺寸（如 `520x520`）下是否成功。

#### 2. 修复方案与最小改动点（按“如实回答不支持 → 格式降级兜底”优先级）

##### 方案一（优先推荐，治本）：在能力查询点如实回答不支持无损压缩，使上游自然选择 `'420f'` 或 `'BGRA'`
- **分支 1A — 若回溯栈显示调用方（如 `CMPhoto` / `ImageIO` / `VideoToolbox`）在创建缓冲前查询了 `MTLDevice` 能力**：
  - **最小改动点**：
    1. 先检查 `Music`/`Photos` 标准错误或日志中是否有 `src/AdrenoMetal/IOGPUMetalDeviceShim.h:70`（`stubbed ...`）或 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:950`（`missing ...`）打印的未覆盖私有 selector；若基类 `_MTLDevice` 有未被覆盖且默认返回非零的压缩查询方法，在 `src/AdrenoMetal/IOGPUMetalDeviceShim.h:157-190` 的 `deviceMethods[]` 中显式注册返回 `NO`/`0`。
    2. 若调用方同 `RenderBox.framework` 一样通过 `[device supportsFamily:MTLGPUFamilyApple1]`（`1001..1003`）推断 Apple GPU 具备硬件无损压缩，则在 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5244-5250` 的 `familyForCaller` 中，仿照第 5247 行对 `RenderBox.framework` 的处理，对确认的解码框架镜像（如 `/CMPhoto.framework/`）在查询 `Apple1..Apple3`（`1001..1003`）时返回 `NO`（保留 `Common1`/`Common2`）。
  - **风险**：**切勿**在 `src/AdrenoMetal/bridge/NativeMetalCapabilities.rs:182` 全局删掉 `1001, 1002, 1003`——`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4692-4693` 已记录全局回答 `NO` 会导致 ASTC 等能力被拒，且可能影响 `WindowServer` / `QuartzCore` 着色器变体选择；按调用方镜像精确收敛风险最低。

- **分支 1B — 若回溯栈显示调用方根本不查 `MTLDevice`，而是直接读 MobileGestalt（如 `AoKnINTLPoKML3ctoP0AZg`）或系统压缩开关**：
  - **最小改动点**：
    1. 若该框架支持类似 `CA_DISABLE_FRAMEBUFFER_COMPRESSION`（`src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:448`）的环境变量或 `CFPreferences` 键，在 `NativeAdrenoMetalPlugin.mm:228` 与 `:448` 一并注入（若发生在 `MTLDevice` 初始化之前，则配置到全局 launchd 环境或板级配置）。
    2. 若硬编码读取 MobileGestalt 压缩能力字典或 `CoreVideo`/`CMPhoto` 内部能力位，则按板级 `payload text_fixups` 规范（见 `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:563-565` 注释：macOS 上严禁在进程内 `vm_write` 改写签名代码页，否则触发代码签名校验杀死进程）在只读核实单条分支后让压缩能力判定返回 `0`，可同时根治 `Music` 全屏背景与 `Photos` 缩略图的 `&8f0` `-6680`。
  - **风险**：修改全局压缩字典或框架判定前，必须确认 `WindowServer` 帧缓冲格式不回退为半精度 `'RGhA'`（参考 `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm:533-536` 中“未选中压缩格式且处于虚拟化标志时退回 `RGhA`”的历史踩坑记录）。

##### 方案二（备选兜底）：在客户端进程将 `'&8f0'` 请求透明回退为未压缩 `'420f'`（若 `VTPixelTransferSession` 对 `'420f'` 仍失败则回退 `'BGRA'`）
- **最小改动点**：
  - `'&8f0'`（无损压缩 8-bit 4:2:0 Full-Range）对应的未压缩等价格式即为 `'420f'`（`0x34323066`），本仓库 `src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:65-72` 与 `src/AdrenoMetal/bridge/NativeMetalObjects.rs:1298-1315` 已完整支持 `'420f'` `IOSurface` 导入与 GPU YCbCr→RGB 转换。
  - 若需仅在 `AdrenoMetal` 插件仓库内兜底，可在 `src/AdrenoMetal/NativeAdrenoMetalPlugin.mm` 的构造函数中仅改写已加载镜像的导入符号指针表（`__AUTH_got` / `__la_symbol_ptr`，绝不写 `__TEXT` 签名代码页），拦截 `CVPixelBufferCreate` / `CVPixelBufferCreateWithAttributesDictionary`：当 `pixelFormatType` 为 `'&8f0'`（`0x26386630`）时替换为 `'420f'`（`0x34323066`）（同族 `'&8v0' -> '420v'`、`'&f20' -> 'xf20'` 一并映射）。
- **风险与 `420f` 连带隐患**：
  1. **时机风险**：若 `Music` 在首次触发 Metal 设备发现加载 `NativeAdrenoMetal.bundle` **之前**就已经调用了 `CVPixelBufferCreate`，插件内的导入表拦截将错过前几次调用。
  2. **`VTPixelTransferSession` 兼容性风险**：`EVIDENCE-music.md:16` 与 `EVIDENCE.md:26` 记录过 `VTPixelTransferSession BuildChain: Failed for '420f' (77 x 13 ...)`。虽然 `77x13` 很可能因 4:2:0 奇数尺寸触发 `QcomIris VtHost` 参数错误（`-536870206` `kIOReturnBadArgument`），而封面尺寸 `80x80`/`520x520`/`1200x1200` 为偶数尺寸大概率可正常走通，但如果实测偶数尺寸下 `'420f'` 仍触发 `VTPixelTransferSession` 失败，则需让解码输出格式直接回退为 `'BGRA'`（`0x42475241`）。

#### 3. 验证方法
1. **探针级验证**：在平板上用 `clang` 编译运行最小测试程序，确认修复后默认图像解码（`CMPhotoDecompressionSession`）产出的 `CVPixelBufferGetPixelFormatType(pb)` 为 `'420f'`（`0x34323066`）或 `'BGRA'`（`0x42475241`），不再返回 `-6680`，且导入 `AdrenoMetal` 渲染读回像素的 RGB 分量与原图一致（非 `(0, G, 0)`）。
2. **Apple Music 实机视觉与日志验收**：
   - 打开 `Music` 进入全屏播放页，依次切换红色、蓝色、黑白等不同主色调专辑封面的曲目，确认封面以外的全屏动态模糊背景随封面色彩正常变化，**整片纯绿彻底消失**。
   - 采集日志验证零报错：
     ```sh
     log show --last 3m --info --predicate '(process == "Music" OR process == "Photos") AND (eventMessage CONTAINS "-6680" OR eventMessage CONTAINS "&8f0" OR eventMessage CONTAINS "BuildChain" OR eventMessage CONTAINS "native-metal")'
     ```
     确认 `-6680` 与 `&8f0` 出现次数为 **0**，且未引入新的 `VTPixelTransferSession BuildChain: Failed` 或 `native-metal` 拒绝。
3. **跨应用与桌面回归验证**：
   - 打开 **照片 App** 浏览图库缩略图，确认此前 `80x80`、`520x520`、`1200x1200` 的 `&8f0` `-6680` 报错（`EVIDENCE-music.md:14`）同步清零。
   - 检查桌面窗口拖动与合成帧率正常，确认 `WindowServer` 仍维持 8-bit `BGRX`/`BGRA` 扫描输出无回退。

---

## 附录：交给 4carbon 的脱敏证据

环境同 EVIDENCE.md（Adreno 740，AdrenoMetal + metal2vulkan runtime v2，macOS 27.3，机型身份为 Apple Silicon 的 Mac17,11）。软件 AES 驱动见 `src/fairplay/NativeAES.cpp`；Apple ID / FairPlay 的设计与已开放的选择器见 `src/fairplay/apple-id-login-design.md`；内核对 `kern.hv_vmm_present` 按进程名隐藏的补丁见 `src/fairplay/macos-vmm-present-proc-filter.patch`（默认名单 `adid,fairplayd,fairplaydeviceidentityd,akd`，Music 不在其中，其余进程看到 1）。

## A. 没有声音：FairPlay Streaming 生成 SPC 失败
1. 每次播放：Music 进程内 `FigCPECryptorPKD … FigPKDCPECryptorCreateKeyRequest … err=-42966 keyRequest:0x0`，`ck_logRequestDataCreationFailed: FAILED to create SPC on cryptor (error = -42966)`，`Encryption method: CBCS-mode per-sample AES encryption`，`Key should have been persistable?: YES`；`com.apple.han` 一行 `… returned with status: -42966`。紧挨着有 `ckr_setContentKey: … Using this content key`（content key recipient 匹配）。
2. 内核 `FairPlayIOKit` 在第一次播放的那一刻 3 次 `Assertion failure: status == -42651`；之后同一次开机内不再出现（Music 重开也不再出现），但 SPC 照样每次失败。
3. 软件 AES：开放 selector `0x89c`（UID 派生，按芯片号派生 128 位）后 FairPlay 确实在用（开机 2 分钟用了 12 次、之后 13 次），没有任何被拒的 AES 请求；`0x899` 用 1 次。开放 0x89c 之前 0x89c 被拒 3 次，和 -42651 次数一致；开放之后 -42651 仍 3 次。
4. 用户重新登录了 Apple 账户（播放时系统要求），登录后 SPC 仍失败（8 分钟 242 次）。
5. 其他背景：akd 报 `Anisette succeeded, but BAA failed`（设备身份认证失败，SEP 密钥生成 -26275）；IDS、iCloud 钥匙串圈都因无安全芯片失败；`apsd` 走 `AppleVirtualPlatform:Identity`。
6. Music 网络：23 次连接本机回环地址某端口被拒（`Connection refused`，lo0）——系统代理可能指向一个没在运行的本地代理。

## B. 全屏播放页整片纯绿色（专辑封面以外的背景）
1. Music 进程 13 次 `CVPixelBufferCreate returned err -6680. width N, height N, pixel format &8f0`（另一次在照片 App 里也见到同样的 `&8f0`，80x80、520x520、1200x1200）。
2. Music 的错误级日志里没有 Metal 插件（native-metal）报错，也没有视频解码桥（内核 `vt:`）报错。
3. 以前（照片）见过 `VTPixelTransferSession BuildChain: Failed for '420f'`。
