# 调研与设计草稿：sheng 上的"完整系统盘"

日期：2026-11-26。状态：**草稿，方向待用户定，没写代码**。

来源：Claude 自己读源码、在平板上只读实测，加上 4carbon（`agy`，`gemini-4-carbon-high`）的调研报告（原文见 [`2026-11-26-complete-system-disk-agy-report.md`](2026-11-26-complete-system-disk-agy-report.md)）。4carbon 的结论凡是下面用到的，都标明是否经 Claude 核对。

起因：Command Line Tools 装不上（[问题记录](../../issues/2026-11-26-command-line-tools-install.md)），根子在 Data 卷的构造方式。用户问：是不是做一整块系统盘就不会再有这类问题。

## 一、结论摘要

1. **"像真 Mac 那样把系统卷和 Data 卷放进同一个 APFS 容器"（方案 E）不建议做。** 根卷的完整性靠 `ShengUfs` 对只读窗口逐块校验（`UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp` 约 2482–2499 行，`vrootVerifyBlock`），同一容器里一有写入，容器元数据就变，逐块校验无法成立；还要改掉"IPSW 镜像原样不动"的上游设计。工作量以周计，上游几乎不会接受。
2. **真正要根治的是"Data 卷里有指向只读系统卷的链接"。** 这一类可以在不动根卷架构的前提下解决：
   - **这台平板（不清数据）**：沿用这次的维护开机办法，把剩下的链接全部换成真文件（4carbon 叫它 A+）。
   - **新装设备和上游（方案 D2）**：种子缩成只含骨架和账户设置的小种子，首次开机时在平板本地把模板完整复制进 Data。
3. **"不在同一卷组"维持现在的补丁模拟。** 等实际碰到哪个功能因此出错，再单独补。

## 二、现状（已核实的事实）

### Data 卷是怎么来的

| 步骤 | 事实 | 依据 | 核对 |
| --- | --- | --- | --- |
| 1 | 在 Mac 上用 `sudo make-macos-data-seed.py` 从 IPSW 的 OS 镜像复制约 0.8 GiB 的 `/System/Library/Templates/Data`，然后把 `READONLY` 四个目录各换成一个整目录链接，把 `KEEP`（`private/`、`Users/`、`Library/Preferences/`、`Library/Keychains/`）以外的**每个文件**换成指向模板的链接 | `UniXNU/scripts/make-macos-data-seed.py` 第 57–70、155–166、290–307 行 | Claude 读过 |
| 2 | 打包成 `DBRDISK1`：只去零页、不压缩，上限 256 MiB；`seed-data-grow.py` 在 Mac 上把容器扩到整个分区（本机约 210 GiB），打包后仍只有非零页（现在 21.5 MB） | `PackedRamdisk.h`、`seed-data-grow.py` 头注释 | Claude 读过；21.5 MB 实测 |
| 3 | 种子随**每一个**启动镜像的载荷带进设备（`initrd`），本机 macOS 载荷上限 200 MiB，已用 176 MiB | `UniXNU/scripts/unixnu/payload.py` 第 274–277 行；`UniXNU-sheng/board.toml` 约第 239 行 | Claude 读过 |
| 4 | 内核里 `NativeRamBlock` 把种子的每个非零页单独 `IOMallocZero(4096)` 存在内存里，常驻 | `UniXNU/drivers/RamBlock/NativeRamBlock.cpp` 第 378–387 行 | Claude 读过 |
| 5 | 挂 Data 之前接上 `userdata` 末尾的持久区：`SHNGDATA` 头、位图、页区，只记被改过的页；头里记着种子的哈希 | `UniXNU/drivers/RamBlock/PersistOverlay.h` 头注释；`NativeUfs.cpp` 第 1481–1502 行 | Claude 读过 |
| 6 | 持久区只套在**同一个种子**上。种子一换（重新生成、改大小、切换 skip-setup），旧持久区就不再生效；只有启动菜单的 "Install and boot"（`data-reset=1/2`）会重建它 | `NativeRamBlock.cpp` 第 206–213 行；`PersistOverlay.h` 第 19–21 行 | Claude 读过 |
| 7 | 换了种子而没有 `data-reset` 时：大于 2 GiB 的盘"没有易失模式，写入会一直等"（返回 `kIOReturnNotReady`），而 Data 挂载失败会 `panic("offline scratch Data mount failed")` | `NativeRamBlock.cpp` 第 471–496 行；`macos-owner-data-firmlinks.patch` 第 238 行 | Claude 读过代码；**"因此开机 panic"是推断，没上机** |

所以：**这台平板现在的 Data 内容全靠"种子 `39f9ad3f` + 持久区"。种子一换就等于从头开始。** 方案 B（改种子）对这台平板不是升级，而是重装。

### 两类问题的现状

- **链接**：方案 A 已把 `/Library/Apple` 换成真目录（53 MB，1273 项，SIP 全开后开机正常，CLT 装上可用）。平板上 Data 卷里普通用户能看到的部分，**还剩 1951 个指向模板的单文件链接**（2026-11-26 只读实测；`Users` 和 `private/var/folders` 没统计）：`Library/Application Support` 777 个、`Library/User Template` 415、`Library/Ruby` 348、`usr/share` 172、`Library/Scripts` 87 等。另外三个整目录链接（`Library/Application Support/Apple`、`Library/Documentation`、`Library/WebServer`）也还在。任何往这些位置原地写的程序都会碰到只读。
- **卷组**：根卷（OS 窗口，另有 SystemOS 叠在上面）和 Data 卷在不同的 APFS 容器里。`macos-owner-volume-group.patch` 在 IORegistry 里让它们看起来在同一卷组，并把 `/` 的空间报成 Data 的；但为了避开两个容器 inode 号重叠，故意**没有**置 `MNT_EXT_ROOT_DATA_VOL` 和 `VOL_CAP_FMT_VOL_GROUPS`（补丁第 1–12 行，Claude 没逐行读，取自 4carbon 报告）。CLT 第一关（`DistributionKit` 的卷组检查）靠它过了。

## 三、方案比较

| 方案 | 做法 | 消除整目录链接 | 消除单文件链接 | 这台平板要清数据吗 | 载荷 / 常驻内存 | `restricted` 标志 | 上游 | 工作量 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A（已做一部分） | 维护开机（`lp-sip0=2`）里 `ditto` 换目录 | 逐个 | 否 | 否 | 不变 | 保留 | 本机手段 | 小 |
| **A+** | 维护开机里把**所有**"链接目标等于 `/System/Library/Templates/Data/<同路径>`、且模板里对应项不是链接"的条目换成真文件 | 是 | 是 | 否 | 不变（持久区多用 < 0.8 GiB） | 保留 | 本机手段 | 约 1 天 |
| B | 种子整份复制 `Library/Apple` 或全部 `READONLY` | 是 | 否 | **是**（换种子） | +50 MiB 以上，超本机 200 MiB 上限；常驻内存同增 | 丢失（构建 Mac 开着 SIP） | 偏低 | 小 |
| C1 | 在 Mac 上做出完整 Data，按 `SHNGDATA` 格式预填持久区，随 `userdata` 烧写，载荷只带极小的种子 | 是 | 是 | **是** | 种子极小 | 丢失 | 中偏低（`userdata` 构建要依赖 macOS） | 2–3 天 |
| C2 | `ShengUfs` 直接把持久区发布成可写块设备，不再要种子 | 是 | 是 | **是** | 0 | 取决于怎么初始化 | 中 | 4–6 天 |
| **D2** | 小种子（骨架 + 账户设置）+ 首次开机在平板本地 `ditto` 展开模板 | 是 | 是 | 新装才用；对这台等同重装 | 种子约 2–5 MiB，省约 18 MiB | 保留（在设备上复制） | 高 | 2–4 天 + 机制验证 |
| E | 系统卷和 Data 卷同一容器 | 是 | 是 | **是** | 0 | — | 极低 | 数周 |

几点说明：
- C1 的思路是 Claude 先从 `PersistOverlay.h` 的格式看出来的，4carbon 也独立提了。它不用改内核，但要把 `userdata` 镜像做成 Android sparse 格式（中间一大段不写），而且要清数据。在 D2 可行的前提下，它没有明显优势。
- D2 的关键是首次开机由谁、在什么权限下复制，见下一节。

## 四、D2 的关键设计点和疑点

4carbon 提的做法：借现有的 `apfs_boot_util` 垫片（`macos-apfs-boot-shim.patch`：launchd 在 mount-phase-1/2 运行它，必须成功；自签版本以只读方式叠加覆盖在 `apfs.fs` 的资源目录上，Claude 已核对），在它里面检查标记文件，第一次开机时用系统自带的 `/usr/bin/ditto` 把模板展开进 Data，完成后写标记并 `sync`。

Claude 核对后认为下面几处还没落地，4carbon 报告里"完美解决""100%"的说法偏乐观：
1. **SIP 放行办法没验证。** 它给了两条路：
   - ① 给自签程序签 `com.apple.rootless.install.heritable` 权限：AMFI 对非苹果签名的程序给不给这类受限权限不确定，要实验。
   - ② 改 XNU 的 `kern_csr.c`，加一个"首次展开期间放行、完成后锁死"的开关：可控，但是新的内核补丁，安全上要论证。
   - 现成的退路是这次的做法：首次安装用 `lp-sip0=2` 的维护开机。
2. **耗时没量过。** 4carbon 估"数秒至十余秒"，没有依据。这台平板这次解 CLT 时写盘约 1.3 MiB/s（当时 CPU 被安装器占满），复制 53 MB 的 `/Library/Apple` 也花了一点时间。0.8 GiB 很可能要几分钟，而 mount-phase 要求必须成功，会拖住开机。要实测，并保证中途断电后能续做。
3. **顺序约束**：Data 挂上时内核马上按 `/usr/share/firmlinks` 建 firmlink，小种子里必须保留那十几个顶层目录（4carbon 指出，Claude 认同）。首个用户的家目录要从 `User Template` 复制，而 `User Template` 本身现在有 415 个链接，所以展开要在建用户之前，或者展开后再补一次。
4. **苹果原生的链接要原样保留**：模板里本来就有包内的相对链接（`/Library/Apple` 里有 30 个），A+ 和 D2 都只能处理"种子造出来的、指向模板同路径"的链接。

## 五、建议的分阶段路线

1. **第一阶段（这台平板，不清数据）：A+。**
   - 写一个幂等脚本，在主机假目录上测过，在一次维护开机里把三个整目录链接和所有种子造的单文件链接换成真文件。用户家目录里的链接一并统计，处理与否另外定。
   - 验证：全盘不再有指向模板同路径的链接；回到正常开机后 `kernelmanagerd` 正常；顺带确认 XProtect 这类后台更新能装上。
   - 先要回答：要不要做？现在 CLT 已经能用了，A+ 是预防性的。
2. **第二阶段（新装设备、给上游）：D2。**
   - 先做两个小实验：① 自签程序带 rootless 权限能不能写 `/Library/Apple`；② 0.8 GiB 模板在平板上 `ditto` 要多久。根据结果选"垫片里展开"还是"首次安装用维护开机展开"。
   - 再改种子脚本（小种子模式）和垫片，在新的 Data（"Install and boot"）上验证。
   - 和上游讨论后提 PR。这会替代分支 `fix/macos-seed-library-apple` 上的方案 B。
3. **第三阶段（远期、可选）：C2。** 去掉种子，`ShengUfs` 直接提供可写的 Data 块设备，首次开机 `newfs_apfs` 再展开。好处是载荷里不再有种子、Linux 主机也能完整构建；代价是重写存储层的一块。卷组能力位等碰到具体问题再补，不做方案 E。

## 六、要用户定的

1. 这台平板要不要做 A+（不清数据，预防性，约 1 天）？
2. D2 要不要开始做那两个小实验，为上游方案铺路？
3. 方案 B 的分支要不要关掉，等 D2 有结果再说？

## 七、待核实清单

- 平板上 `Users`、`private/var/folders` 等普通用户读不到的地方还有多少模板链接（要 root 统计）。
- 另外三个 `READONLY` 目录的大小和文件数，以及其中有没有带 `restricted` 的条目。
- 换种子不 `data-reset` 时开机是否真的 panic（只在代码上推出来）。
- `board.toml` 的 200 MiB 是人为保守值，还是受启动分区或引导程序限制。
- D2 的两个实验（权限、耗时），以及 `apfs_boot_util` 运行时 `ditto` 需要的库是否都已就绪。
- 没有原生卷组能力位，对 Time Machine 本地快照、Spotlight、`clonefile`、App Store 更新有没有实际影响。
