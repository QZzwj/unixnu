# 附录：4carbon 的调研报告原文

> 来源：`agy`（Antigravity CLI 1.5.17，模型 `gemini-4-carbon-high`）2026-11-26 15:37 在一个只含上游公开源码和已脱敏文档的分析仓库里写成，未改动。文中路径 `src/UniXNU/...`、`src/UniXNU-sheng/...` 对应工作区的 `UniXNU/...`（本地 `main` `8f6b6a6` 前后）和 `UniXNU-sheng/...`（`eac0a16`），`docs/issue-clt.md`、`docs/design-clt.md` 对应 `docs/issues/2026-11-26-command-line-tools-install.md` 和 `docs/superpowers/specs/2026-11-26-command-line-tools-install-design.md`。它的结论经 Claude 核对后的取舍见 [`2026-11-26-complete-system-disk-design-draft.md`](2026-11-26-complete-system-disk-design-draft.md)。

---

# UniXNU macOS 27.3（sheng / 小米平板 6S Pro）"完整系统盘"磁盘布局调研报告

> **调研范围说明**：本报告基于仓库内 `docs/` 问题与设计记录、`src/UniXNU/` 上游脚本/文档/驱动/XNU 补丁（`macos-27.3-26C5035r`）及 `src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp` 进行离线只读源码级分析。文中严格区分**事实**（直接由当前仓库代码、补丁或实机记录证实，附 `文件:行号`）、**推断**（基于现有代码逻辑、XNU/APFS 机制与调用链作出的技术推导）与**不确定 / 待核实**（涉及当前仓库快照未收录文件或尚未上机实测的行为）。

---

## 一、执行摘要与核心结论

在小米平板 6S Pro（`sheng`，SM8550，UFS 4 KiB 逻辑块）上运行 UniXNU 的 macOS 27.3（`26C5035r`）时，当前系统盘与真 Mac 的差异集中在两类架构折中上：

1. **"Data 卷里有指向只读系统卷的链接"**
   - **事实**：为将约 0.8 GiB 的 `/System/Library/Templates/Data` 塞入上限 256 MiB 的 `DBRDISK1` 打包种子并随每个启动载荷（FAT 卷，本机上限 200 MiB）传递，`make-macos-data-seed.py` 做了两层裁剪（`src/UniXNU/scripts/make-macos-data-seed.py:10-17`）：
     1. 将 `READONLY` 四个目录（`Library/Apple`、`Library/Application Support/Apple`、`Library/Documentation`、`Library/WebServer`）各替换为一个指向 `/System/Library/Templates/Data/<目录>` 的整目录符号链接（`src/UniXNU/scripts/make-macos-data-seed.py:70`、`src/UniXNU/scripts/make-macos-data-seed.py:155-166`）；
     2. 将 `KEEP`（`private/`、`Users/`、`Library/Preferences/`、`Library/Keychains/`）以外的**所有常规文件**逐个替换为指向模板对应文件的符号链接（`src/UniXNU/scripts/make-macos-data-seed.py:58`、`src/UniXNU/scripts/make-macos-data-seed.py:290-307`）。
   - **后果**：不仅 PackageKit 安装所有苹果签名包（Command Line Tools、XProtect/MRT/Gatekeeper 配置数据）因无法在 `/Library/Apple/System/Library/InstallerSandboxes` 与 `Receipts` 写入而全部报 `PKInstallErrorDomain` Code=100（**事实**，`docs/issue-clt.md:32-53`、`docs/issue-clt.md:82`），而且**仅替换 4 个 `READONLY` 目录仍不足以根除第二层单文件符号链接**——任何对 `KEEP` 之外模板预置文件的原地覆写，或通过系统设置新建第二个用户时复制 `/Library/User Template` 下的链接文件，仍存在触发 `EROFS` 或污染新用户主目录的隐患（**推断**，基于 `src/UniXNU/scripts/make-macos-data-seed.py:210-218` 与 `src/UniXNU/scripts/make-macos-data-seed.py:298-306`）。

2. **"系统卷与 Data 卷不在同一个 APFS 卷组"**
   - **事实**：真 Mac 在单个 APFS 容器内承载同一卷组的 `System`、`Data` 及 `Preboot`、`Recovery`、`VM`、`Hardware` 角色卷；而 UniXNU 当前实际挂载了**多达 4 个独立的单卷 APFS 容器**——UFS 只读窗口上的 `OS`、`SystemOS`（`MNT_UNION` 叠在 `/` 上）、`App`，以及 `NativeRamBlock` + UFS 尾部持久覆盖层上的 `Data`（`src/UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml:210-225`、`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-union-one-volume.patch:1-7`、`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-data-firmlinks.patch:26-31`）。
   - **事实**：目前依靠 8 个 XNU 补丁在内核 VFS 与 IORegistry 层模拟单卷组行为；其中 `macos-owner-volume-group.patch` 已打通 IORegistry 卷组发现与 `/` 剩余空间上报，但因为独立 APFS 容器各自从低位分配重叠的 inode 号，故意未置位 `MNT_EXT_ROOT_DATA_VOL` 和 `VOL_CAP_FMT_VOL_GROUPS`（`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-volume-group.patch:1-12`）。

### 核心推荐路线

- **彻底解决第一类问题（链接问题）收益极高、风险可控，应分两步根治**：
  1. **存量设备（不清数据）**：采用**方案 A 的增强形态（A+：维护开机全量模板链接实体化）**。先验证当前 `/Library/Apple` 替换后的 PackageKit 安装全流程，再在同一 `lp-sip0 = 2` 维护开机机制下，将其余 3 个 `READONLY` 目录以及 `link_template_files()` 生成的所有指向 `/System/Library/Templates/Data/...` 的单文件符号链接（排除模板自身原本就是符号链接的条目）全部用 `ditto` 原地实体化为真实目录/文件。不改 `seedHash`、不刷 `userdata`、仅消耗 < 0.8 GiB 持久层空间，即可让现有 210 GiB Data 卷 100% 消除人工跨卷链接。
  2. **新装设备与上游演进**：不建议硬推全量进种子的方案 B（受载荷上限与内核常驻内存双重制约），也不必强求重刷大镜像的纯方案 C；推荐推进**方案 D 的工程化形态（D2：微型配置种子 + 设备端首启受控 `ditto` 展开模板）**，中长期再演进至 **C2 + D2（`ShengUfs` 原生可写 Data 块设备 + 设备端首启建卷与展开，彻底取消每次开机必带的 `data.dbr` 种子）**。
- **对于第二类问题（不在同一 APFS 卷组），明确不推荐实施方案 E（物理合并至同一可写 APFS 容器）**：
  - 同一 APFS 容器共享可写容器超级块、对象映射表与空间分配位图，一旦合入可写 `Data` 卷，会直接摧毁 UniXNU 依赖的"IPSW 镜像逐字节不变 + `VerifiedRoot` 4 KiB 静态块级 SHA-256 校验 + `ShengUfs` 根窗口纯只读隔离"安全基石，且与 `SystemOS` 联合挂载冲突，改造成本与变砖风险远大于收益。应继续维持 `macos-owner-volume-group.patch` 等现有补丁体系，仅在发现具体系统组件因 `VOL_CAP_FMT_VOL_GROUPS` 缺失受阻时，针对性评估虚拟 inode 偏移与能力位补齐。

---

## 二、现状剖析：当前 Data 卷的完整生命周期

下面按时间顺序逐步追踪 Data 卷从构建主机诞生、进设备、落盘持久化、离线扩容到重置重来的全生命周期。

### 阶段 1：构建主机制作初始种子（`make-macos-data-seed.py`）

1. **挂载只读系统卷并拷贝完整模板到临时卷**
   - **事实**：脚本必须以 `root`（`sudo`）在 macOS 主机上运行，以保留模板中的 `root` 及 `_windowserver` 等系统服务账户属主（`src/UniXNU/scripts/make-macos-data-seed.py:6-7`、`src/UniXNU/scripts/make-macos-data-seed.py:87-88`）。
   - **事实**：脚本只读挂载 IPSW 的 `OS` 镜像（`src/UniXNU/scripts/make-macos-data-seed.py:100-121`），创建 `2g` 的临时裸 APFS 卷 `scratch.cdr`（`src/UniXNU/scripts/make-macos-data-seed.py:310-321`、`src/UniXNU/scripts/make-macos-data-seed.py:358`），调用 `ditto` 将 `/System/Library/Templates/Data`（约 0.8 GiB）复制到 `scratch`（`src/UniXNU/scripts/make-macos-data-seed.py:11`、`src/UniXNU/scripts/make-macos-data-seed.py:127-153`、`src/UniXNU/scripts/make-macos-data-seed.py:359`）。
   - **事实**：在开启 SIP 的构建 Mac 上，任何进程都无权写入 `SF_RESTRICTED`（`0x00080000`）标志和 `com.apple.rootless` 扩展属性；`copy_template()` 专门捕获源条目带 `SF_RESTRICTED` 时的 `Operation not permitted` 错误并放行，导致拷贝出的条目全部丢失 `restricted` 标志（`src/UniXNU/scripts/make-macos-data-seed.py:124-152`）。

2. **链接化裁剪与预置账户/跳过设置**
   - **事实**：按参数可选创建 `.AppleSetupDone` 和本地管理员账户 `dslocal` 记录（`src/UniXNU/scripts/make-macos-data-seed.py:190-208`、`src/UniXNU/scripts/make-macos-data-seed.py:360-366`）。
   - **事实**：`link_template_directories()` 将 `READONLY` 四个目录（`Library/Apple`、`Library/Application Support/Apple`、`Library/Documentation`、`Library/WebServer`）整目录删除，替换为指向 `/System/Library/Templates/Data/<relative>` 的单个符号链接（`src/UniXNU/scripts/make-macos-data-seed.py:70`、`src/UniXNU/scripts/make-macos-data-seed.py:155-166`、`src/UniXNU/scripts/make-macos-data-seed.py:367`）。
   - **事实**：`link_template_files()` 遍历整个临时卷，除 `KEEP = ('private/', 'Users/', 'Library/Preferences/', 'Library/Keychains/')` 前缀下的常规文件保留为真文件外，其余所有常规文件一律 `unlink()` 并替换为指向 `/System/Library/Templates/Data/<relative>` 的符号链接（`src/UniXNU/scripts/make-macos-data-seed.py:58`、`src/UniXNU/scripts/make-macos-data-seed.py:290-307`、`src/UniXNU/scripts/make-macos-data-seed.py:368`）。
   - **事实**：随后写入 `SkipSetupItems`、用 `ditto` 从模板 `Library/User Template` 创建首个管理员主目录（带 `.skipbuddy`）、写入键盘布局与自动登录配置，并删除宿主机产生的 `.fseventsd` 与 `.Spotlight-V100`（`src/UniXNU/scripts/make-macos-data-seed.py:168-181`、`src/UniXNU/scripts/make-macos-data-seed.py:210-258`、`src/UniXNU/scripts/make-macos-data-seed.py:369-377`）。

3. **二次拷贝消除残留块、固定卷 UUID 并打包为 `DBRDISK1`**
   - **事实**：新建 `512m` 的 APFS 卷 `seed.cdr`，把裁剪后的 `scratch` 再次 `ditto` 进去并清理日志目录，确保镜像中不残留此前被删大文件的任何物理块（`src/UniXNU/scripts/make-macos-data-seed.py:16-17`、`src/UniXNU/scripts/make-macos-data-seed.py:356`、`src/UniXNU/scripts/make-macos-data-seed.py:378-381`）。
   - **事实**：若传入 `--volume-uuid`，`set_volume_uuid()` 直接扫描裸容器内所有 `APSB` 卷超级块，将偏移 `240..256` 改为目标 UUID（与内核宏 `XNU_OWNER_DATA_VOLUME_UUID` 一致）并重算 Fletcher-64 校验和（`src/UniXNU/scripts/make-macos-data-seed.py:17-18`、`src/UniXNU/scripts/make-macos-data-seed.py:260-288`、`src/UniXNU/scripts/make-macos-data-seed.py:384-385`）。
   - **事实**：调用 `packed_ramdisk.pack(raw, base)` 将裸镜像按非零 4 KiB 页区间打包成 `DBRDISK1` 格式（魔数 `DBRDISK1`、版本 1、页大小 4096、展开逻辑字节数、最多 65536 个 `(offset, length)` extent 对及拼接的数据字节，仅省略全零页、**不压缩**，文件体积硬上限 256 MiB = `0x10000000`）（`src/UniXNU/scripts/make-macos-data-seed.py:10`、`src/UniXNU/scripts/make-macos-data-seed.py:386-387`、`src/UniXNU/drivers/DarwinBoot/DarwinBootPkg/Driver/PackedRamdisk.h:2-4`、`src/UniXNU/drivers/DarwinBoot/DarwinBootPkg/Driver/PackedRamdisk.h:20-42`）。

### 阶段 2：何时扩展 APFS 容器（构建主机离线扩容，而非设备端扩容）

- **事实**：Data 卷的 APFS 容器扩容**完全在构建主机（Mac）上离线完成**，设备端内核或驱动不会在运行时扩容 APFS 容器。`make-macos-data-seed.py` 末尾首次调用 `seed-data-grow.py`（`src/UniXNU/scripts/make-macos-data-seed.py:389-390`），针对具体平板容量构建时也可单独调用 `seed-data-grow.py`（`src/UniXNU/scripts/seed-data-grow.py:4-15`、`src/UniXNU/docs/guide/userdata.md:68-85`）。
- **事实**：在 `--auto` 模式下，`auto_gib()` 读取 `fastboot getvar partition-size:userdata`（或 `--userdata-bytes`），扣除 `userdata-root` 根镜像大小（4 KiB 向上取整）、`GUARD_BLOCKS`（1024 个 4 KiB 块 = 4 MiB 安全隔离带）和 `reserve_mib`（日志保留区，默认 1024 MiB），再按持久区自身开销 `store_blocks(pages) = 1 + ceil(pages / 32768) + pages` 折算可容纳的最大整 GiB 数，最后**再留出 1 GiB 余量**（支持范围 `3..1024 GiB`）（`src/UniXNU/scripts/seed-data-grow.py:33-72`）。本机最终得到的持久区 Data 容量约为 210 GiB（空闲约 199 GiB，`docs/issue-clt.md:85`）。
- **事实**：`seed-data-grow.py` 在主机创建逻辑大小为 `target`（如 210 GiB）的稀疏文件 `seed.raw`，将 `base.dbr` 的非零 extents 写入对应偏移，通过 `hdiutil attach -nomount` 挂载裸镜像并执行 `diskutil apfs resizeContainer <container> 0` 离线扩展 APFS 容器；校验容器 UUID 未变后，重新打包为仅含非零页的 `DBRDISK1` 文件（目前 `data.dbr` 约 21.5 MB），卷 UUID 保持不变（`src/UniXNU/scripts/seed-data-grow.py:156-191`、`docs/issue-clt.md:81`）。

### 阶段 3：种子怎样进到设备（载荷打包 → Bootloader → UEFI → DarwinBoot）

1. **打入每次启动的 FAT 载荷**
   - **事实**：只要内核开启 `CONFIG_XNU_OWNER_DATA_MOUNT`，`payload.py` 的 `check_data_input()` 就**强制要求每次构建载荷都必须传入原始种子**（`--data-ramdisk`），即使设备上已有持久化的 Data 覆盖层也不能省略或更换种子（`src/UniXNU/scripts/unixnu/payload.py:57-70`、`src/UniXNU/docs/concepts/payload.md:108-113`）。
   - **事实**：若带 `--skip-setup`，`skip_setup_seed()` 会读写挂载种子副本修改设置并缓存为 `data-skip-setup-<hash>.dbr`（`src/UniXNU/scripts/unixnu/payload.py:114-128`、`src/UniXNU/scripts/unixnu/payload.py:160-165`）。
   - **事实**：种子被复制为 FAT 载荷卷内的 `/EFI/UniXNU/Payloads/scratch-data.img`，并在 `unixnu.toml` 的 `xnu`（及可选 `install`）启动项写入 `initrd = "Payloads/scratch-data.img"`；设备树生成阶段在 `/chosen/memory-map` 中预留 16 字节 `PackedRAMDisk`（或非打包时的 `RAMDisk`）占位符（`src/UniXNU/scripts/unixnu/payload.py:217-266`、`src/UniXNU/docs/concepts/payload.md:68-79`、`src/UniXNU/docs/concepts/payload.md:115-122`）。
   - **事实**：`payload.py` 校验所有载荷文件总和不超过 `board.toml [payload] size_mib`（默认 192 MiB，本机 `UniXNU-sheng/board.toml` 设为 200 MiB 且已用 176 MiB），然后通过 `mformat`/`mcopy` 写入 `payload.img`，最终由 `./unixnu bootimg` 作为 Android `boot` 镜像的 ramdisk 刷入或 `fastboot boot` 传入设备内存（`src/UniXNU/scripts/unixnu/payload.py:92-112`、`src/UniXNU/scripts/unixnu/payload.py:274-287`、`docs/design-clt.md:118`）。

2. **UEFI 与 DarwinBoot 交接**
   - **事实**：平板原生 Android Bootloader 加载 `boot` 镜像，经 BootShim 进入 UEFI，`UniXNURamDiskDxe` 暴露 FAT 载荷卷，`UniXNU.efi` 解析 `unixnu.toml` 将 `scratch-data.img` 读入内存作为 `Ramdisk` 交给 `DarwinBoot`（`src/UniXNU/docs/concepts/boot-chain.md:7-64`、`src/UniXNU/docs/concepts/payload.md:5`）。
   - **事实**：`DarwinBoot` 用 `RamdiskLayout()` 校验 `InputSize <= 256 MiB` 及 `DBRDISK1` extent 表合法性（`src/UniXNU/drivers/DarwinBoot/DarwinBootPkg/Driver/PackedRamdisk.h:14-43`）；在 `PackedRAMDisk` 模式下直接将打包字节流拷入内核连续物理窗口，并把 `(physical, bytes)` 填入 `/chosen/memory-map/PackedRAMDisk` 后跳入 EL1 XNU（`src/UniXNU/docs/concepts/boot-chain.md:68-83`、`src/UniXNU/docs/concepts/payload.md:115-122`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:358-367`）。

### 阶段 4：XNU 早期导入种子与计算身份（此时尚未连接持久区）

- **事实**：XNU IOKit 启动 `NativeRamBlock::start()`，从 `/chosen/memory-map/PackedRAMDisk` 映射打包种子并调用 `ramPackedLayout()` 解析出逻辑容量 `logical`（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:353-377`、`src/UniXNU/drivers/RamBlock/SparseDisk.h:13-25`）。
- **事实**：当 `logical > 2 GiB`（`0x80000000ULL`，平板 ~210 GiB Data 走此分支）时，置 `isBig = true`，通过 `seedImportSparse()` **仅为种子的每个非零 4 KiB 页分配 `IOMallocZero(4096)` 内核内存并拷贝**；这些种子非零页在开机期间常驻内核内存（仅在 `NativeRamBlock::free()` 释放）（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:74-76`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:378-387`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:612-616`）。
- **事实**：随后 `seedIdentity()` 对磁盘逻辑大小及所有非零页的页号与页内容计算 SHA-256，存入 `seedHash`（即**种子身份**）；若带 `boot-payload-release=1`，则将引导器物理窗口中的原始 `PackedRAMDisk` 内存页归还给 XNU VM，最后 `registerService()` 发布块设备（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:394-434`、`src/UniXNU/docs/concepts/userdata.md:68`）。
- **事实**：块设备发布后，`apfs.kext` 会立即扫描该盘以识别容器与卷 UUID（发布 `IOMedia`）；此时持久区尚未挂接（`direct == false`），`isBig` 分支对所有读请求直接返回内存中的种子页（未命中返回全零页），对任何写请求一律返回 `kIOReturnNotReady`（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:471-496`）。

### 阶段 5：何时连接持久区、何时写进持久区（按需覆盖层，从不整盘预写种子）

1. **挂载 `/System/Volumes/Data` 前夕连接持久区**
   - **事实**：在根卷 `/`（及 `SystemOS` 联合挂载）就绪、内核 `load_init_program()` 准备启动 `launchd` 前，调用 `native_owner_macos_data_prepare()`（`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-data-firmlinks.patch:158-239`）。
   - **事实**：该函数首先调用 `native_ram_block_volume_seed(XNU_OWNER_DATA_VOLUME_UUID, ...)`，在 IORegistry 查找唯一匹配该卷 UUID 的 `IOMedia`，回溯到父节点 `NativeRamBlock` 并调用 `ram->attachStore()`（`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-data-firmlinks.patch:166-167`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:632-686`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:712-717`）。
   - **事实**：`attachStore()` 在 `data-persist=2`（读写模式，`1` 为只读探测）下调用 `ShengUfs` 的 `native_ufs_store_open(persist::windowBlocks(pages), &first, &why)`（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:219-226`、`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1515-1558`）。
   - **事实**：`native_ufs_store_open()` 将持久区窗口定位于 UFS LUN 0 `userdata` 分区尾部日志保留区（`log-reserve=<MiB>`，默认 1024 MiB）紧下方：`first = gStoreGeometry.last + 1 - reserve - blocks`，要求窗口下方至少留出 `imageBlocks + 1024`（即 `SHNGROOT` 根镜像 + 4 MiB guard）且通过 `hostStoreOpen(first, blocks)` 校验（`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1503-1513`、`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1538-1556`）。
     > **待核实注记**：`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1485` 顶部注释曾写窗口不超过分区的四分之一（`"at most a quarter of the partition"`），但 `:1538-1556` 的函数体并无 1/4 限制，且实机 210 GiB Data 显然已占 `userdata` 大部分空间；**推断**该注释为早期遗留描述，实际准入以未收录在当前仓库快照中的 `RootCommands.h` `hostStoreOpen()` 实现为准。

2. **何时写进持久区：稀疏位图写覆盖层（PersistOverlay）**
   - **事实**：**种子的初始内容永远不会整盘拷贝进 UFS 持久区**。持久区是一个按 4 KiB 页索引的稀疏覆盖层（1 个 4 KiB 头部块 + 位图块 + 全部逻辑页槽位，`src/UniXNU/scripts/seed-data-grow.py:59-61`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:231-236`）。
   - **事实**：首次初始化持久区（`persist::Open::Fresh`，`state = 3`）仅建立持久区头部与空白位图；已有匹配 `seedHash` 与 `pages` 的持久区恢复时（`mode == 2`，`state = 2`），直接置 `direct = true`，**既不把持久区读入 RAM，也不把种子写入 UFS**（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:248-255`）。
   - **事实**（结合 `DirectDisk.h` 调用签名的**推断**）：进入 `direct` 模式后，随后执行的 `mount("apfs", "/System/Volumes/Data", ...)`（`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-data-firmlinks.patch:199`）及运行时的每一次真实写操作，才会通过 `directReadWrite()` -> `directDiskIO()` 将被修改的 4 KiB 页写入 UFS 持久区窗口并将位图对应 bit 置 1（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:97-98`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:195-203`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:552-588`）；读取时，位图 bit=1 的页从 UFS 持久区读取，bit=0 的页仍由内存中的 `SeedDisk big`（或全零页）回答（**推断**，依据 `src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:97-98`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:252` 与 `src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:571-572`）。
   - **事实**：默认在支持 `native_ufs_store_write_cached` 且未指定 `data-fua=1` 时启用缓写（`writeBack = true`），收到同步请求或首次写入后 5 秒空闲定时器（`kFlushSeconds = 5`）到期时，先发 `native_ufs_store_sync()` 刷盘数据页再落盘脏位图块；若传 `data-fua=1` 则每次写直接带 FUA 落盘（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:99-159`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:281-291`、`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1616-1636`；注：`src/UniXNU/docs/concepts/userdata.md:70` 仅描述了早期 FUA 直写行为）。

### 阶段 6：什么情况下 Data 卷会"重新开始"（重置或失效）

代码实际实现了严格的防误擦机制，需区分**"主动清空重建"**与**"身份失配拒挂"**：

1. **显式传入 `data-reset=1` 或 `data-reset=2`（唯一会主动重建持久区的途径）**
   - **事实**：启动菜单选择 `"Install and boot"` 确认项附加 `data-reset=1` 或 `2` 时，`discardRequested()` 为真，`overlay.open()` 丢弃旧覆盖层页、以当前种子的 `pages` 与 `seedHash` 全新初始化持久区（`persist::Open::Fresh`，`native_data_persist_state = 3`），Data 彻底回到种子初始状态（`data-reset=2` 同时触发 Setup）（`src/UniXNU/scripts/unixnu/payload.py:254-265`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:210-213`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:235`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:248-250`）。

2. **种子身份（`seedHash`）或逻辑容量（`pages`）发生任何变化**
   - **事实**：以下任一操作都会改变 `seedHash`（由逻辑大小 + 非零页索引及内容 SHA-256 决定，`src/UniXNU/docs/concepts/userdata.md:68`）：
     - 用 `seed-data-grow.py` 改为不同的 `--gib` 大小（`src/UniXNU/scripts/seed-data-grow.py:13-14`、`src/UniXNU/docs/guide/userdata.md:85-86`）；
     - 重新运行 `make-macos-data-seed.py` 生成新种子（随机盐、时间戳、APFS 事务或文件内容变化，`src/UniXNU/scripts/make-macos-data-seed.py:192`、`src/UniXNU/scripts/make-macos-data-seed.py:358`）；
     - 切换 `--skip-setup`（修改了种子内偏好设置文件，`src/UniXNU/scripts/unixnu/payload.py:114-128`）。
   - **事实（代码精确行为 vs 文档简述的差异）**：虽然文档简述为"不同大小会让 Data 重新开始"，但 `NativeRamBlock.cpp` 的实际逻辑是**未收到 `data-reset=1/2` 时绝不擅自覆写持久区**——当持久区为空白、损坏或记录的是另一个 `seedHash` 时，`overlay.open()` 返回 `persist::Open::Kept`（`native_data_persist_state = 7`），保持 `overlay.active = false` 与 `direct = false`，打印提示要求用户使用 `"Install and boot"`（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:49-51`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:211-212`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:244-247`）。对于 `<= 2 GiB` 的小盘，当次开机会退化为纯内存临时盘从种子跑；而对于本机 `> 2 GiB`（`isBig == true`）的 210 GiB 大盘，因 `direct == false` 拒绝一切写入（`kIOReturnNotReady`），读写挂载 `/System/Volumes/Data` 会直接失败并触发 `panic("offline scratch Data mount failed: %d")`（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:74-76`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:471-496`、`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-data-firmlinks.patch:210`、`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-data-firmlinks.patch:238`），直到用户显式以 `data-reset=1/2` 启动才会清空旧数据重新开始。

3. **修改 `log-reserve=<MiB>` 启动参数**
   - **事实**：持久区起始块依赖 `reserveBlocks()`，改动 `log-reserve` 会使窗口在 UFS 上发生偏移，原头部无法被读到（视为空白/不匹配，进入 `Kept` 状态），同样导致旧持久区失效（`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1500-1502`、`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1546`）。

4. **执行 `fastboot flash userdata` 重刷根分区镜像**
   - **事实**（含 fastboot 行为**推断**）：虽然 `userdata-root.img` 文件本身只到最后一个窗口/对象末尾（`src/UniXNU/scripts/unixnu/userdata.py:133-142`），但重刷 `userdata` 分区会覆盖/擦除该分区（**推断**高通 ABL 在刷入分区前执行整分区 erase/unmap），从而抹掉分区尾部的持久区数据（`src/UniXNU/docs/guide/userdata.md:94`、`docs/design-clt.md:17`），之后首次启动同样需经 `Install and boot`（`data-reset`）新建持久区。

---

## 三、现有八个 macOS XNU 补丁与两类问题的关系全景

在评估候选方案前，先梳理 `src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/` 下全部 8 个补丁各自承担的职责（均为**事实**）：

| 补丁文件 | 解决的问题 | 核心机制与关键源码位置 |
| --- | --- | --- |
| `macos-owner-data-firmlinks.patch` | 跨设备挂载 Data 并建立 firmlinks + Cryptex 视图 | `apfs.kext` 仅为同一卷组的 Data 建 firmlink；补丁在 `kern_exec.c` 挂载 `/System/Volumes/Data`，按 `/usr/share/firmlinks` 调 `vnode_setasfirmlink()`，并在 `vfs_lookup.c` 补齐名字缓存未命中时的跨设备 firmlink 跟随；另用 union/bind 构建 `/System/Volumes/Preboot/Cryptexes/OS`（`:38-132`、`:158-263`） |
| `macos-read-only-system-volume.patch` | 防止 `launchd` 重挂 `/` 为读写而停机 | 无原生卷组时 `vfs.generic.apfs.rosp` 为 `0`，`launchd` `mount-phase-2` 会调 `mount -uw /` 失败（退出码 66）；Data 挂载就绪后劫持该 sysctl 返回 `2`（`:14-58`、`:68-72`） |
| `macos-apfs-boot-shim.patch` | 绕过 `launchd` 对根容器角色卷的创建要求 | `launchd` `mount-phase-1/2`（`RequireSuccess`）运行 `apfs_boot_util` 在根容器建 VM 等角色卷；补丁将 owner 签名的空操作 `apfs_boot_util` union 覆盖到 `apfs.fs/Contents/Resources`（`:11-44`） |
| `macos-hardware-volume.patch` | 提供 `/System/Volumes/Hardware` 写入点 | 无 `Hardware` 角色卷会导致 `mobileactivationd` 每 10 秒崩溃重启；将该挂载点 firmlink 到 Data 卷 `/private/var/db/hardware-volume`（`:14-45`） |
| `macos-vm-volume.patch` | 提供 `/System/Volumes/VM` 交换文件写入点 | 无 `VM` 角色卷会导致 swapfile 创建报 `EROFS`、压缩内存满后双核空转卡死；将该挂载点 firmlink 到 Data 卷 `/private/var/vm`（`:17-54`） |
| `macos-union-one-volume.patch` | 消除 `/` 上 `OS` + `SystemOS` 双卷双设备号冲突 | `SystemOS` union 叠在 `OS` 上使 `/` 出现两个挂载和两个 `st_dev`，导致 `CoreServices` `FileIDTree` abort；补丁在 `getfsstat`/`stat`/`statfs`/`getattrlist` 中隐藏底层 `OS` 挂载并统一报顶层 union 的设备号（`:16-34`、`:91-176`） |
| `macos-owner-volume-group.patch` | 在 IORegistry 伪造同一 APFS 卷组并共享 `/` 可用空间 | 标记 Data 块设备为 `Internal` + `Solid State`；在 IORegistry 给 `SystemOS`、`OS`、`Data` 写入相同 `VolGroupUUID`、`RoleValue`（`1`/`64`）并交叉 `attachToParent`；将 `/` 的 `statfs`/`getattrlist` 容量与剩余块代理到 Data 卷；**因独立容器低位 inode 重叠，保持 `MNT_EXT_ROOT_DATA_VOL` 与 `VOL_CAP_FMT_VOL_GROUPS` 不置位**（`:1-12`、`:207-344`、`:460-620`） |
| `macos-owner-root-authenticated-open.patch` | 放行无 Apple 封印根卷上的受认证打开 | `kernelmanagerd` 调 `openat_authenticated_np`（`O_DP_AUTHENTICATE`）要求 Apple 封印，原样 `OS` 卷无封印报 `EAUTH`；补丁在 `EAUTH` 后重开并仅放行位于经块级校验的只读根挂载设备上的 vnode（`:18-61`、`:73-79`） |

---

## 四、候选方案深度评估与取舍对比

除了题目列出的 **方案 A–E**，结合源码分析我们额外提出一个针对性更强的组合补充方案 **方案 F（存量设备 A+ 全量链接实体化 + 新装设备 D2 微型种子首启 `ditto` 展开，远期演进 C2 原生 UFS 可写块设备）**。以下逐一按统一维度评估。

---

### 方案 A：维持现状、逐个修补（维护开机把另外三个 `READONLY` 目录也换成真目录，遇新写入点再补）

- **核心做法**：保持种子与内核不变；像已对 `Library/Apple` 做的那样，通过设备树 `/chosen/asmb` `lp-sip0 = 2`（`CSR_ALLOW_UNRESTRICTED_FS`）的内存维护开机（`fastboot boot`），用 `ditto` 将其余三个 `READONLY` 目录（`Library/Application Support/Apple`、`Library/Documentation`、`Library/WebServer`）也从 `/System/Library/Templates/Data` 整份复制为 Data 卷上的真目录，完成后重启回 `lp-sip0 = 0` 正常镜像（**事实**，`docs/design-clt.md:43-67`、`src/UniXNU/scripts/make-macos-data-seed.py:70`）。
- **要改的文件或组件**：
  - 上游 `UniXNU` / `UniXNU-sheng`：**零改动**；
  - 本地工具与脚本：沿用变体工具 `make-payload-variant.py --sip0 2` 及扩展后的维护脚本（如 `scripts/tablet-fix-library-apple.sh`，循环处理 4 个目录，`docs/design-clt.md:57-66`）。
- **现有设备数据与迁移**：**无需清数据，原地无损迁移**；改动页直接落入现有 UFS 持久层，不改变 `seedHash`（**事实**，`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:208-209`）。
- **`restricted` 标志和 SIP**：维护开机放开文件系统保护时，设备端 `ditto` 可完整保留模板的 `SF_RESTRICTED` 标志与 `com.apple.rootless` 扩展属性；切回正常镜像后 SIP 全开（`lp-sip0 = 0`），按 `rootless.conf` 路径与文件标志双重保护，与真 Mac 一致（**事实**，`docs/design-clt.md:47`、`docs/issue-clt.md:72-75`）。注意板子上无本地 `libbootpolicy` 策略，核验 SIP 必须用 `csr_check()` 而非 `csrutil status`。
- **`kernelmanagerd` 内核扩展校验**：整目录 `ditto` 后 bundle 内无指向包外的符号链接，且保留了 `restricted` 属性；`Library/Apple` 替换后实机已验证开机与 `kernelmanagerd` 正常，其余三个目录不含 kext（**事实**，`docs/issue-clt.md:47`；其余三目录不含 kext 属**推断**）。
- **与现有补丁的关系**：与现有 8 个补丁完全正交，全部保留不变。
- **上游可能的接受度**：不涉及上游代码变更；但作为手工打补丁手段，**无法解决上游新刷机用户的开箱即用问题**。
- **工作量粗估**：**极小**（约 0.5 天，脚本在 `Library/Apple` 基础上扩展目录列表并上机跑一次）。
- **主要风险**：
  1. **治标不治本（遗留单文件链接）**：`make-macos-data-seed.py:290-307` 在 `KEEP` 之外生成的数千个**单文件符号链接**（如 `/Library/User Template` 下预置文件、`/Library/` 其他子目录下的预置 plist/db）依然留在 Data 卷上，后续原地改写文件或新建第二用户时仍可能踩坑（**推断**）；
  2. 每次 `Install and boot`（`data-reset`）或新刷设备都得手工重做一次维护开机；
  3. 维护开机期间 SIP 文件系统保护关闭，若误做其他操作（如登录 Apple ID / 跑第三方程序）可能影响 FairPlay 等状态，需严格只跑拷贝脚本即重启（`docs/design-clt.md:92`）。
- **怎么验证**：
  - 维护开机内核对 `csr_check(CSR_ALLOW_UNRESTRICTED_FS) == 0`，跑完脚本检查 4 个目录均非 symlink、条目数与模板一致、`ls -ldO /Library/Apple` 带 `restricted`；
  - 切回正常开机核对 `csr_check(CSR_ALLOW_UNRESTRICTED_FS) != 0`、`kernelmanagerd` 日志无报错，通过系统设置"软件更新"完整安装 CLT 与后台 XProtect 更新，检查 `pkgutil --pkgs` 收据与 `clang --version`（`docs/design-clt.md:79-84`）。

---

### 方案 B：种子改成整份复制 `READONLY` 目录（或至少 `Library/Apple`）

- **核心做法**：修改 `make-macos-data-seed.py`，将 `'Library/Apple'`（或全部 4 个 `READONLY` 目录）从 `READONLY` 移入 `KEEP`，使构建种子时直接保留其完整目录和文件副本（`docs/design-clt.md:103-108`）。
- **要改的文件或组件**：
  - `src/UniXNU/scripts/make-macos-data-seed.py:58`、`src/UniXNU/scripts/make-macos-data-seed.py:70`（调整 `KEEP` 与 `READONLY`；若全移出则可删 `:155-166` 与 `:367`）；
  - 设备仓库 `UniXNU-sheng/board.toml`（当前快照未收录，据 `docs/design-clt.md:118` 需上调 `[payload] size_mib = 200` 并更新注释）；
  - 若 4 个目录加总使种子超过 `512m` 裸镜像容量，还需调大 `src/UniXNU/scripts/make-macos-data-seed.py:378` 的 `new_volume(raw, '512m')`。
- **载荷与内存硬约束评估（关键缺陷）**：
  1. **载荷体积触顶**：`DBRDISK1` 只去零页不压缩（`src/UniXNU/drivers/DarwinBoot/DarwinBootPkg/Driver/PackedRamdisk.h:2-4`）。仅复制 `Library/Apple`（53 MB，`docs/issue-clt.md:80`）就会使种子从 21.5 MB 涨到约 72–75 MB，本机载荷从 176 MiB 涨到约 226 MiB，直接突破本机 `board.toml` 的 200 MiB 上限被 `src/UniXNU/scripts/unixnu/payload.py:275-277` 拒绝（`docs/design-clt.md:118`）；即使扩到上游 256 MiB 上限（`src/UniXNU/drivers/DarwinBoot/DarwinBootPkg/Driver/PackedRamdisk.h:20`、`src/UniXNU/drivers/RamBlock/SparseDisk.h:14`），余量也仅剩约 30 MiB，若再把另外 3 个 `READONLY` 目录也塞进来，极可能直接撑爆 256 MiB 硬上限（**推断**，需实测其余 3 个目录大小）。更不可能把整个 0.8 GiB 模板放进种子。
  2. **永久挤占内核常驻内存（Wired RAM）**：**事实**——在 `NativeRamBlock::start()` 中，对于 `> 2 GiB` 的 `isBig` 盘，驱动调用 `seedImportSparse()` 为种子中的**每一个非零 4 KiB 页**通过 `IOMallocZero(4096)` 分配独立内核内存并常驻至死机/关机（`boot-payload-release=1` 仅释放引导器的 `PackedRAMDisk` 拷贝，不释放 `big.page[]`，见 `src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:379-386`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:408-420`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:612-616`）。因此种子每膨胀 50–100 MiB，平板内核 wired 内存就永久少 50–100 MiB！
- **现有设备数据与迁移**：**不能平滑迁移，会触发身份失配或清数据**。重打种子会改变 `seedHash`；存量设备若直接启动带新种子的载荷而不加 `data-reset`，会落入 `persist::Open::Kept`（`state = 7`）导致 `isBig` 盘挂载 Data 失败 panic；加 `data-reset=1/2` 则清空全部现有数据（**事实**，`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:244-247`、`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:471-496`）。存量设备依然只能走方案 A。
- **`restricted` 标志和 SIP**：种子在开着 SIP 的构建 Mac 上生成，`copy_template()` 会剥离全部 `SF_RESTRICTED` 与 `com.apple.rootless`（**事实**，`src/UniXNU/scripts/make-macos-data-seed.py:128-152`、`docs/design-clt.md:117`）。平板运行时虽然仍受 `rootless.conf` 路径级 SIP 保护（`docs/issue-clt.md:72`），但文件自身缺少 `restricted` 标志，与真 Mac 并不完全一致。
- **`kernelmanagerd` 内核扩展校验**：bundle 完整性没问题（无包外链接），但**不确定 / 待核实** `kernelmanagerd` 是否接受 `/Library/Apple/System/Library/Extensions` 下缺失 `SF_RESTRICTED` 与 `com.apple.rootless` 的内核扩展（`docs/design-clt.md:117`）。
- **与现有补丁的关系**：全部保留不变。
- **上游可能的接受度**：**偏低至中等**。仅加 `InstallerSandboxes`/`Receipts` 空目录子集或许因体积小容易被接受，但那又无法让 `/Library/Apple/System/Library/CoreServices` 下的 XProtect 更新写入（**事实**，`docs/design-clt.md:53`、`docs/design-clt.md:118`）；整份复制 +50 MiB 挤占紧俏的 200/256 MiB 载荷预算与内核常驻内存，上游很可能会质疑性价比。
- **工作量粗估**：**小**（代码改动仅数行，约 0.5–1 天；但上机验证需备机或清空持久区实测）。
- **主要风险**：载荷超限（或突破 ABL `boot` 分区上限）、常驻内核内存增加、无 `restricted` 标志引发 `kernelmanagerd` 拒载 kext、且依然未消除 `KEEP` 之外的单文件链接。
- **怎么验证**：主机跑种子构建测量 `.dbr` 与 `payload.img` 大小、检查 bundle 内无符号链接；必须在全新持久区（`data-reset=1`）上机验证 `kernelmanagerd` 日志、SIP 路径保护与 CLT/XProtect 安装。

---

### 方案 C：在 Mac 上做出"完整的 Data 容器"，作为 `userdata` 持久区初始内容直接 `fastboot flash userdata`

- **核心做法**：绕开启动载荷 256 MiB 限制，在构建 Mac 上像苹果安装器那样把 `/System/Library/Templates/Data`（~0.8 GiB）整份复制到 APFS Data 容器（完全不做 `READONLY` 目录链接和 `link_template_files` 单文件链接），离线扩容到目标容量（如 210 GiB），作为 `userdata` 分区尾部持久区的初始内容随 `fastboot flash userdata` 刷入。
- **持久区与种子身份怎么对接（两条技术子路径对比）**：
  - **子路径 C1（兼容现有 `PersistOverlay` 覆盖层格式）**：
    - 载荷仍带一个极小的"锚点空壳种子"（例如仅含 `NXSB` 大小元数据、几乎无文件块，体积 < 2 MiB），算出固定 `seedHash`（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:396-399`）；
    - 主机离线构建脚本按 `PersistOverlay` 格式（1 块 Header + 位图块 + 数据页，`src/UniXNU/scripts/seed-data-grow.py:59-61`），将完整 210 GiB Data 容器的所有非零页写入持久区窗口对应偏移、置位位图，并在 Header 写入该锚点 `seedHash`（精确 Header 字段定义位于未收录的 `PersistOverlay.h`，属**待核实**）；
    - 开机时 `NativeRamBlock::attachStore()` 校验 `seedHash` 命中，直接走 `Resumed`（`state = 2`，`direct = true`，`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:251-255`），内核无需改动挂载与覆盖层逻辑。
  - **子路径 C2（退役 `NativeRamBlock` 覆盖层，`ShengUfs` 直接发布原生可写 Data 块设备）**：
    - 既然完整 APFS Data 容器已在 UFS 分区上，不再套一层 `seedHash` + 位图 Overlay：持久区窗口直接存放裸 APFS 容器；
    - 在 `src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp` 中基于现有的 `native_ufs_store_read` / `native_ufs_store_write_cached` / `native_ufs_store_sync`（`:1581-1636`）新增一个可写的 `IOBlockStorageDevice` 子类（如 `NativeUfsDataBlock`，处理 512B/4KiB 扇区对齐与读改写）；
    - 修改 `src/UniXNU/scripts/unixnu/payload.py:57-70` 允许原生 UFS Data 模式不传 `--data-ramdisk`（省去每次开机必带种子的束缚），并修改 `src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-data-firmlinks.patch:165-168` 从按 `NativeRamBlock` 查找改为按该原生 UFS Data 块设备查找 `XNU_OWNER_DATA_VOLUME_UUID`。
- **要改的文件或组件**：
  - 主机脚本：改造 `src/UniXNU/scripts/make-macos-data-seed.py`（新增 `--full-container` 不做链接替换，将临时卷扩至 `2g+` 后离线 `resizeContainer`）与 `src/UniXNU/scripts/unixnu/userdata.py:133-180`；
  - **关键工程约束（镜像稀疏编码）**：`SHNGROOT` 根镜像在 `userdata` 分区头部（偏移 `0` 起），而持久区窗口在分区末尾（`last + 1 - reserve - blocks`，`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1546`），两者跨越整块 ~250 GiB 分区！`userdata.py` 若仍输出平坦 raw 镜像，文件逻辑体积会高达 ~250 GiB；必须将 `userdata.py` 改为输出 **Android Sparse Image 格式**（将中间未分配区与 210 GiB APFS 容器内的全零空闲块编码为 `DONT_CARE` / `FILL` 块，使实际刷机数据仅比原来多约 0.8 GiB）（**推断**，需核实 `sheng` ABL 对 sparse chunk 的处理）；
  - 内核/驱动：走 C1 则驱动零改动（仅需对齐 `PersistOverlay.h` 格式）；走 C2 则改 `NativeUfs.cpp`、`payload.py`、`macos-owner-data-firmlinks.patch`。
- **现有设备数据与迁移**：**必须 `fastboot flash userdata`，会彻底清空平板上现有的 210 GiB 数据**（**事实**，`src/UniXNU/docs/guide/userdata.md:94`、`docs/design-clt.md:17`），对当前在用设备不可直接采用（除非人工全量备份再迁回）。
- **`restricted` 标志和 SIP**：**存在与方案 B 相同的宿主机 SIP 缺口**——因为完整 Data 容器依然是在开启 SIP 的构建 Mac 上用 `ditto` 制作的，所有 `SF_RESTRICTED` 与 `com.apple.rootless` 在构建时均被剥离（**事实**，`src/UniXNU/scripts/make-macos-data-seed.py:128-152`）；除非额外编写离线 APFS B-tree inode/xattr 修补器或在设备首启补打标志。
- **`kernelmanagerd` 内核扩展校验**：彻底消除了所有目录链接与单文件链接，bundle 完整；但与方案 B 一样，需核实缺失 `SF_RESTRICTED` / `com.apple.rootless` 时 `kernelmanagerd` 是否放行。
- **与现有补丁的关系**：保留全部卷组、firmlink、只读系统卷补丁（走 C2 仅微调 `macos-owner-data-firmlinks.patch:165-168` 的块设备发现入口）。
- **上游可能的接受度**：**中等偏低**。首先 `userdata` 构建目前支持 Linux 主机（`src/UniXNU/docs/guide/userdata.md:5`、`src/UniXNU/scripts/unixnu/userdata.py:64-68`），把 macOS 专属的 `hdiutil`/`diskutil`/`sudo ditto` 强绑进 `userdata` 镜像构建会破坏跨平台构建体验；其次失去设备端菜单一键 `"Install and boot"`（`data-reset`）离线重置 Data 的能力（走 C2 时无种子可重置，必须连电脑重刷十余 GiB 的 `userdata`）。
- **工作量粗估**：C1 约 **2–3 天**（含 Android sparse 镜像生成与 `PersistOverlay` 离线打包）；C2 约 **4–6 天**（含 `NativeUfs` 可写 `IOBlockStorageDevice` 实现与并发压测）。
- **主要风险**：刷机清数据；250 GiB 跨度的 Android sparse image 在 `sheng` ABL 上的兼容性（`DONT_CARE` 块若未清零而残留脏数据会污染未覆盖区）；宿主机丢失 `restricted` 标志；丧失免 PC 的 `Install and boot` 重置能力。
- **怎么验证**：在测试环境或用户明确授权清盘后刷入 sparse `userdata`，校验 GPT CRC（`native_ufs_store_gpt_check == 0`，`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1882-1894`）、全盘无指向 `/System/Library/Templates/Data` 的非原生符号链接、验证 `kernelmanagerd` 与 PackageKit 安装。

---

### 方案 D：设备端首次开机时，从只读 OS 窗口里的模板把完整内容复制进 Data（不经载荷，或在 SIP 生效前完成）

- **核心做法**：载荷中不再携带庞大的模板文件或链接树，只带一个极小的"微型配置种子"（空 210 GiB APFS 容器 + 账户 `dslocal` / `.AppleSetupDone` / `SkipSetupItems` 等定制项，预计仅 ~2–5 MiB）；设备首次开机（或 `data-reset` 后首次启动）挂载只读根卷 `/` 与可写 `/System/Volumes/Data` 后，直接在平板本地将 `/System/Library/Templates/Data`（~0.8 GiB）完整复制进 `/System/Volumes/Data`，写入完成标记文件；后续开机检测到标记文件直接跳过。
- **关键架构辨析：由谁在什么时机执行复制？**
  1. **不能在 `RamBlock` 或 `ShengUfs` 块驱动层完成（事实 + 原理）**：`NativeRamBlock`（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:67`）和 `NativeUfsBlock`（`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1904`）均工作在 512B/4KiB 扇区层，不解析 APFS B-tree、压缩文件（`decmpfs`）、扩展属性与 ACL；复制必须在 `OS` 与 `Data` 两个 APFS 卷挂载进 VFS 后进行。
  2. **子路径 D1（纯内核 VFS C 代码在 `native_owner_macos_data_prepare` 内递归拷贝）——不推荐**：
     - 虽然 `kern_exec.c` 已有简单的目录/文件写出辅助函数 `native_gpu_addon_install`（`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-data-firmlinks.patch:126`），但在 XNU 启动时，`csr_bootstrap()` 与 `early_security_init`（AMFI/Sandbox MACF）早已生效（`src/UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml:62`、`src/UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml:103-107`）；更重要的是，macOS 模板包含大量透明压缩文件（`UF_COMPRESSED` + `com.apple.decmpfs`）、ACL、扩展属性、特殊标志与硬链接，手写内核 VFS 递归拷贝极易遗漏元数据且代码体量庞大（**推断**）。
  3. **子路径 D2（推荐：利用现有 `apfs_boot_util` 早期启动钩子 + 受控 SIP 豁免调用系统自带 `/usr/bin/ditto`）**：
     - **事实依据**：UniXNU 已经通过 `macos-apfs-boot-shim.patch` 在 Data 挂载后将自签的 `apfs_boot_util`（CDHash 位于 owner trust cache）union 覆盖到 `apfs.fs/Contents/Resources`，并且 `launchd` 会在极早期的 `mount-phase-1/2`（`RequireSuccess`，早于普通守护进程和用户登录）同步调用它（`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-apfs-boot-shim.patch:1-35`）；同时加入工程/owner trust cache 的二进制会被 AMFI 识别为平台二进制（`src/UniXNU/docs/concepts/security.md:92-93`）。
     - **SIP 放行机制（两种可选设计，属推断/待验证）**：
       - **机制 ①（纯用户态权限签名）**：为该早期引导 helper 签入苹果安装器同款的 `com.apple.rootless.install.heritable` 权限（与 `system_installd` 相同，`docs/issue-clt.md:50`），使其派生的 `/usr/bin/ditto` 在 `lp-sip0 = 0` 全程不关的情况下合法写入 `/Library/Apple` 并保留全部 `SF_RESTRICTED` 与 `com.apple.rootless`；
       - **机制 ②（内核一次性启动门控，100% 确定可控）**：因 XNU 由源码编译（`src/UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml:37`），可在 `kern_csr.c` 增加一个单向锁存开关（仅在首启展开期间对特定引导 helper 或在展开完成锁存前放行 `CSR_ALLOW_UNRESTRICTED_FS`），`ditto` 跑完立即单向写死锁存位恢复完整 SIP，无需二次重启！
- **要改的文件或组件**：
  - `src/UniXNU/scripts/make-macos-data-seed.py`：新增 `--empty-template`（或 `--micro-seed`）模式，不在种子中拷入模板文件或生成链接，仅写入定制的 `dslocal` 用户记录、偏好设置与待展开配置；
  - `UniXNU/scripts/macos-boot-shims`（`macos-apfs-boot-shim.patch:3` 引用的 `apfs_boot_util` 源码，当前快照未收录）及可选的 `kern_csr.c` / `macos-apfs-boot-shim.patch`：检测 `/System/Volumes/Data/private/var/db/.unixnu-template-ready` 不存在时，执行 `/usr/bin/ditto /System/Library/Templates/Data /System/Volumes/Data`（保护微型种子已写入的定制文件不被覆盖，并补建首个用户主目录），最后写入标记文件并 `sync`。
- **现有设备数据与迁移**：
  - 若用于全新安装（或 `Install and boot` 重置），无需刷 `userdata`，首次开机耗时数秒至十余秒自动完成 0.8 GiB UFS 写入；
  - 对现有设备，不能直接替换为微型种子（会改变 `seedHash`），但**完全同样的受控 `ditto` helper 可直接在现有设备上把残留符号链接一次性原地实体化（即后文方案 F 的 A+ 迁移）**，零丢数据！
- **`restricted` 标志和 SIP**：**完美解决宿主机 SIP 缺口**！复制发生在平板本地，源文件是只读系统卷上带完整 `SF_RESTRICTED` 与 `com.apple.rootless` 的原始模板，经受控豁免的设备端 `/usr/bin/ditto` 复制后，所有标志、扩展属性、ACL、属主 100% 与真 Mac 一致，且正常进入系统时 SIP 全开（`lp-sip0 = 0`）。
- **`kernelmanagerd` 内核扩展校验**：100% 原生完整目录 + 原生 `restricted` 标志，彻底消除方案 B/C 的校验顾虑。
- **与现有补丁的关系**：直接复用 `macos-apfs-boot-shim.patch` 与 `macos-owner-data-firmlinks.patch`，其余补丁保持不变；同时因微型种子仅 ~2–5 MiB，`NativeRamBlock` 的 `SeedDisk big` 常驻内核内存比现状还省约 16–19 MiB（`src/UniXNU/drivers/RamBlock/NativeRamBlock.cpp:380-386`），载荷空间瞬间宽裕 ~18 MiB！
- **上游可能的接受度**：**高**。既不突破 200/256 MiB 载荷限制、不增加构建耗时与镜像体积，又消除了构建 Mac 因 SIP 丢失 `restricted` 的警告（`src/UniXNU/scripts/make-macos-data-seed.py:150-152`），还完整保留了启动菜单一键 `"Install and boot"`（`data-reset=1/2`）设备端自恢复能力！
- **工作量粗估**：**中等**（约 2–4 天：裁剪微型种子逻辑 + 扩展 `apfs_boot_util` 首启 `ditto` 与幂等恢复保护 + 验证权限或内核一次性 CSR 门控）。
- **主要风险**：
  1. 首启拷贝中途若断电需保证幂等可重入（未见 `.unixnu-template-ready` 标记则下次启动继续覆盖补齐）；
  2. 需注意执行顺序：`native_owner_macos_data_prepare` 在挂载 Data 时就会立刻查 `/usr/share/firmlinks` 对应的 Data 目标顶层目录（如 `Users`、`Library`、`Applications`、`System`、`private` 等，`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-data-firmlinks.patch:66-78`）——因此**微型种子里仍须保留这十几个顶层空目录骨架**（仅占几 KiB），以确保内核建立 firmlink 成功，随后再由 `apfs_boot_util` 填充完整内容！
  3. 需实机确认 `mount-phase-1` 时 `/usr/bin/ditto` 所需的动态库（含 `/System/Cryptexes/OS` 视图，此时已在 `native_owner_macos_cryptex_view` 建好，`macos-owner-data-firmlinks.patch:101-132`）能否无阻塞运行。
- **怎么验证**：构建微型种子载荷，在测试环境或 `data-reset=1` 下测试首次开机耗时、中断重入、第二次开机跳过逻辑；核查全盘 0 个指向 `/System/Library/Templates/Data` 的人工链接、核查 `ls -ldO /Library/Apple` 的 `restricted` 标志、`csr_check()`、`kernelmanagerd` 与 CLT/XProtect 安装。

---

### 方案 E：让系统卷和 Data 卷真正进同一个 APFS 容器、同一卷组

- **核心做法**：放弃 IPSW 原样只读窗口 + 独立 Data 容器的分离架构，在构建阶段（或设备安装器阶段）新建一个统一的读写 APFS 容器，在其中按苹果原生卷组规范创建 `System`（Role `1`）、`Data`（Role `64`）以及 `Preboot`、`Recovery`、`VM`、`Hardware` 角色卷，写入 UFS 分区并由可写 UFS 块驱动直接挂载。
- **对核心组件的颠覆性冲击（事实 + 深度推导）**：
  1. **打破 IPSW 原样镜像原则**：`userdata.py` 与 `profile.toml` 的设计前提是逐字节保留 IPSW 的 `OS`、`Cryptex1,SystemOS`、`Cryptex1,AppOS` 磁盘镜像不变，钉死 `os_image_sha256` 等哈希（**事实**，`src/UniXNU/docs/concepts/userdata.md:3`、`src/UniXNU/scripts/unixnu/userdata.py:3`、`src/UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml:218-225`）。重建单容器必须解包重灌，原镜像哈希全部作废。
  2. **导致 `VerifiedRoot` 逐块校验彻底失效（最致命影响）**：
     - **事实**：根卷本身没有 Apple 官方封印清单（`Sealed: No, no snapshot`，需靠 `lp-sip1 = 1` 放行未签名根，见 `src/UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml:103-110`、`src/UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml:213`），系统完整性完全依赖自签的 `VerifiedRoot` 策略对只读窗口的每 4 KiB 块校验静态 SHA-256 哈希表（`src/UniXNU/scripts/make-root-policies.py:57-79`、`src/UniXNU/scripts/unixnu/root_policies.py:26-49`、`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:2048-2050`、`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:2482-2499`）。
     - **推断（基于 APFS 容器物理结构）**：同一 APFS 容器内的所有卷共享容器超级块（`NXSB`）、检查点环、容器对象映射表（`omap`）和空间分配位图。只要 `Data` 或 `VM` 卷发生任何一次写入，APFS 就会更新容器事务号并改写容器元数据块与空闲块分配状态，导致底层块设备内容动态变化，静态 4 KiB 块哈希表立即校验失败（返回 `kIOReturnNotPrivileged`，`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:2493-2498`）！若取消 `VerifiedRoot`，在 `lp-sip1 = 1` 且无 Apple 封印的条件下，根卷将失去块级防篡改能力，且依赖 `native_owner_root_accepted` 的 `macos-owner-root-authenticated-open.patch:31-33` 也会连锁失效。
  3. **`SystemOS` Cryptex 联合挂载的连带冲突**：
     - **事实**：当前 `/` 并非单纯的 `OS` 卷，而是将 `Cryptex1,SystemOS` 以 `MNT_UNION` 叠在 `OS` 之上（`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-union-one-volume.patch:1-7`）。
     - **推断**：如果只把 `OS` 与 `Data` 合入同一容器，而 `/` 顶层依然叠着另一容器的 `SystemOS` union，`apfs.kext` 与用户态看到的 `/` 挂载点仍不属于该容器，无法真正退役现有补丁；若要把 `SystemOS` 内容也离线合并进 `System` 卷（或仿照真 Mac 放入同容器 `Preboot` 卷并打通 dyld/launchd 全套 Preboot 启动链），则相当于完整重造一套第三方 macOS 安装器（`macOS Restore`）。
  4. **对 `macos-owner-volume-group.patch` 等 8 个补丁的影响**：
     - 理想状态下（若连 `SystemOS`、`Preboot`、`VM`、`Hardware` 全部按真 Mac 角色卷合入同一容器），`apfs.kext` 可原生接管 firmlinks、`vfs.generic.apfs.rosp`、角色卷挂载、卷组属性及 `MNT_EXT_ROOT_DATA_VOL` / `VOL_CAP_FMT_VOL_GROUPS`（不再有双容器低位 inode 重叠问题，`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-volume-group.patch:8-9`），从而有望删减 `macos-owner-data-firmlinks.patch`（firmlink 部分）、`macos-read-only-system-volume.patch`、`macos-apfs-boot-shim.patch`、`macos-hardware-volume.patch`、`macos-vm-volume.patch`、`macos-owner-volume-group.patch`；
     - 但只要根卷仍无 Apple 官方密码学封印（`FSIOC_AUTH_FS`），`macos-owner-root-authenticated-open.patch`（以及替代 `VerifiedRoot` 的新信任锚机制）**仍然无法省去**（**事实 + 推断**，`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-root-authenticated-open.patch:18-26`）。
  5. **`ShengUfs` 必须重写为通用全功能读写块驱动**：
     - **事实**：现有 `NativeUfs` 根路径只读，写路径仅限尾部隔离窗口（`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:912-919`、`src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1481-1485`）。方案 E 要求将整个根+数据容器暴露为通用读写 `IOBlockStorageDevice`，任何 UFS DMA/缓存同步缺陷都会直接损坏根系统容器。
- **现有设备数据与迁移**：**必须彻底重刷 `userdata`，清空全部数据**，无法原地迁移。
- **`restricted` 标志和 SIP**：在宿主机合成单容器同样受宿主机 SIP 限制丢失 `restricted`；且失去 `VerifiedRoot` 后根卷自身安全性显著退步。
- **`kernelmanagerd` 内核扩展校验**：若重写根信任机制不当，`openat_authenticated_np` 会报 `EAUTH` 导致所有系统 dext 无法启动、IOKit 卡死（**事实**，历史前车之鉴见 `src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-root-authenticated-open.patch:3-6`）。
- **上游可能的接受度**：**极低（几乎不可能接受）**。违背 UniXNU 跨 iOS/iPadOS/macOS 统一的"原样 IPSW 窗口 + `VerifiedRoot` 只读块校验"核心架构哲学。
- **工作量粗估**：**极大**（至少 3–6 周以上，涉及全套镜像合成器、UFS 通用读写存储栈、Cryptex 整合及新根信任架构设计，且每次升级 IPSW 都要重跑复杂合成）。
- **主要风险**：摧毁块级根校验安全边界；UFS 写故障直接损毁根系统卷；工程复杂度失控。
- **怎么验证**：需构建完整单容器镜像并重写内核信任判定后，验证 `diskutil apfs list` 原生卷组、断电抗毁性、`openat_authenticated_np`（系统 dext）、SIP 与升级流程。

---

### 补充推荐方案 F：分治组合方案（存量设备 `A+` 全量模板链接实体化 + 新装设备 `D2` 微型种子首启展开，远期可选 `C2` 原生 UFS Data 块设备）

针对方案 A–E 各自的短板，我们提出一个兼顾**存量零损迁移**、**新装彻底无链接**、**保留完整 `restricted` 标志**、**缩减载荷与内核内存占用**且**完全保留 `VerifiedRoot` 安全边界**的补充方案：

1. **针对存量设备（`A+`：维护开机一次性全量实体化人工模板链接）**：
   - **原理（事实 + 精确推导）**：检查 `src/UniXNU/scripts/make-macos-data-seed.py:155-166` 与 `:290-307` 可知，种子脚本制造的所有人工跨卷链接都满足一个精确充要特征：**Data 卷上的路径 `L` 是符号链接，其 `readlink(L)` 等于 `'/System/Library/Templates/Data/' + rel`，且只读系统卷模板中对应的源路径 `'/System/Library/Templates/Data/' + rel` 本身是目录或常规文件（而非符号链接）**（苹果原生就设计为符号链接的条目，在模板里本身也是符号链接，从而被精准排除！已被用户或系统改写为真文件的条目不再是符号链接，同样不会被触碰！）。
   - 在 `lp-sip0 = 2` 维护开机里跑一个幂等扫描脚本，对全部匹配该特征的目录（含剩余 3 个 `READONLY` 目录）和常规文件执行 `ditto` 实体化 + 原子替换，一次性在现有 210 GiB Data 卷上彻底消灭全部人工跨卷符号链接，耗时不到一分钟，仅占 < 0.8 GiB 持久层空间，不改 `seedHash`，零数据丢失。

2. **针对新装设备与上游（`D2`：微型配置种子 + `apfs_boot_util` 首启受控 `ditto` 展开）**：
   - 将 `data.dbr` 瘦身为仅含顶层 firmlink 空目录骨架 + 账户/跳过设置配置的微型种子（~2–5 MiB），解决 200/256 MiB 载荷瓶颈并节省 ~18 MiB 常驻内核内存；首次开机在 `apfs_boot_util` 阶段用平板本地 `/usr/bin/ditto` 从只读模板原样展开完整 0.8 GiB 内容（保留全部 `SF_RESTRICTED` 与 `com.apple.rootless`）。

3. **远期存储栈减负（`C2 + D2`：原生 UFS 可写 Data 窗口 + 设备端 `newfs_apfs` + `ditto`）**：
   - 在 `ShengUfs` 将尾部持久窗口直接封装为可写 `IOBlockStorageDevice`，首次开机（或 `data-reset=1/2`）直接在平板上跑 `/sbin/newfs_apfs -v Data -U <UUID>` 建卷并运行 `ditto` 展开模板。这样：**载荷彻底去掉 `scratch-data.img`（0 字节种子）**、**内核常驻 `SeedDisk` 内存降为 0**、**Linux 主机也能无痛构建完整 macOS 启动链**（消除 `src/UniXNU/docs/guide/userdata.md:5` 对 macOS `hdiutil`/`diskutil` 的依赖），同时仍保留免 PC 的 `"Install and boot"` 重置能力与 `VerifiedRoot` 只读根校验！

4. **针对"不在同一 APFS 卷组"的务实补齐（替代高危方案 E）**：
   - 保持现有 8 个补丁提供的 IORegistry 卷组与 `/` 空间映射；若后续实测确有个别软件因 `VOL_CAP_FMT_VOL_GROUPS` 或 `MNT_EXT_ROOT_DATA_VOL` 未置位而受阻（`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-volume-group.patch:8-9`），可在 VFS 层评估为只读系统卷做高位 inode 号映射以消除低位 inode 碰撞，再安全开启卷组能力位，工作量与风险不及方案 E 的十分之一（**推断**）。

---

### 六种方案横向对比总表

| 评估维度 | A：逐个修补 `READONLY` | B：种子整份复制 `READONLY` | C：Mac 预制完整 Data 刷入 `userdata` | D（含 D2）：设备端首启从模板复制 | E：真正合并进同一 APFS 容器/卷组 | F（推荐组合）：存量 `A+` + 新装 `D2`（远期 `+C2`） |
| --- | --- | --- | --- | --- | --- | --- |
| **消除 4 个 `READONLY` 目录链接** | 是 | 是（或仅 `Library/Apple`） | 是 | 是 | 是 | **是** |
| **消除 `KEEP` 外单文件链接** | 否 | 否（0.8 GiB 超 256 MiB 上限） | 是 | 是 | 是 | **是（存量与新装均彻底消除）** |
| **消除跨容器非原生卷组** | 否（靠补丁模拟） | 否（靠补丁模拟） | 否（靠补丁模拟） | 否（靠补丁模拟） | 是 | 靠现有补丁模拟（按需补齐能力位） |
| **现有设备是否清数据** | **不清数据** | 新装有效；存量不换种子不清，换种子必清 | **必清数据**（重刷 `userdata`） | 新装有效；存量不可直接换微型种子 | **必清数据**（重刷 `userdata`） | **存量走 `A+` 不清数据**；新装走 `D2` |
| **载荷体积影响** | +0 MiB | **+50 MiB 以上**（突破本机 200 MiB 上限） | C1 降至 ~2 MiB；C2 降至 0 MiB | **降至 ~2–5 MiB**（省 ~18 MiB） | 降至 0 MiB | 存量 +0；新装 **降至 ~2–5 MiB（远期 0 MiB）** |
| **内核常驻内存（`SeedDisk`）** | 维持 ~21.5 MiB | **永久多占 50+ MiB wired RAM** | 降至 0–2 MiB | **降至 ~2–5 MiB** | 0 MiB | 新装 **降至 ~2–5 MiB（远期 0 MiB）** |
| **`restricted` 标志与 SIP** | **完整保留**，正常开机 SIP 全开 | **构建时丢失标志**，仅靠路径级 SIP | **构建时丢失标志**，仅靠路径级 SIP | **设备端复制完整保留**，SIP 全开 | 构建时丢失标志；且削弱根卷校验 | **完整保留**，正常开机 SIP 全开 |
| **`kernelmanagerd` 校验** | 已实机验证通过 | **待核实**（缺 `restricted` 是否被拒） | **待核实**（缺 `restricted` 是否被拒） | 通过（原样 bundle + 原生标志） | 高风险（需重写认证打开信任链） | **通过** |
| **对 `VerifiedRoot` 根校验影响** | 无影响（完全保留） | 无影响（完全保留） | 无影响（完全保留） | 无影响（完全保留） | **致命破坏**（动态容器写使静态块哈希失效） | **无影响（完全保留）** |
| **免 PC 的 `data-reset` 重置** | 支持 | 支持 | C1 复杂；C2 不支持（需重刷分区） | **支持** | 不支持（需重刷分区） | **全程支持** |
| **上游接受度** | 仅作本地运维手段 | 偏低（载荷膨胀 + 缺标志） | 中偏低（破坏跨平台构建 + 刷机重） | **高** | **极低**（违背核心只读窗口架构） | **高**（`D2` 契合上游架构） |
| **工作量粗估** | 极小（0.5 天） | 小（0.5–1 天 + 备机验证） | 中（2–6 天） | 中（2–4 天） | 极大（3–6 周+） | 第一阶段 1 天；第二阶段 2–4 天 |

---

## 五、推荐分阶段实施路线

### 第一阶段（当下立即执行，零清盘风险）：完成实机 CLT/XProtect 验收并升级为 `A+` 全量链接实体化

1. **完成 PackageKit 全链路实机闭环验证**：
   - 背景已知这台平板通过 `lp-sip0 = 2` 维护开机完成了 `/Library/Apple`（53 MB，1273 项）的 `ditto` 实体化并正常开机、`kernelmanagerd` 正常。下一步直接在正常开机（`lp-sip0 = 0`）下通过系统设置"软件更新"安装 Command Line Tools 与后台 XProtect/MRT 配置数据，验证 `docs/issue-clt.md:100-102` 尚未走过的解包、落盘、`rootless_mkdir_restricted`、写 `/Library/Apple/System/Library/Receipts` 与执行 `postinstall` 脚本全流程。
2. **编写并执行 `A+` 全量模板链接实体化脚本（根治本机所有残留链接）**：
   - 在主机假目录充分单测后，利用同一次 `lp-sip0 = 2` 维护开机（`fastboot boot`，不刷闪存），将剩余 3 个 `READONLY` 目录以及 `/System/Volumes/Data` 下所有指向 `/System/Library/Templates/Data/<rel>` 的人工单文件符号链接（严格限定模板对应源路径 `!S_ISLNK`）用 `ditto` 批量替换为真实文件，校验 `csr_check()` 后切回正常镜像。至此，本机在不丢任何数据、不改 `seedHash` 的前提下，Data 卷文件结构已 100% 对齐真 Mac。

### 第二阶段（面向新装设备与上游提交）：实现方案 `D2`（微型配置种子 + 首启受控 `ditto` 展开）

1. 在 `make-macos-data-seed.py` 增加微型种子构建模式（仅保留 firmlink 所需顶层空目录骨架、卷 UUID 与账户/跳过设置配置），使打包种子降至 ~2–5 MiB。
2. 扩展 `apfs_boot_util`（`macos-apfs-boot-shim.patch` 已挂载的早期引导工具），在首次开机（或 `data-reset=1/2` 重置后）尚无 `.unixnu-template-ready` 标记时，在受控 SIP 安装权限（或内核一次性首启 CSR 门控）下调用 `/usr/bin/ditto` 将 `/System/Library/Templates/Data` 完整展开至 `/System/Volumes/Data`（跳过覆盖微型种子已放置的定制配置文件，并从模板创建初始用户目录）。
3. 经完整回归测试后向上游提交 PR，彻底取代现有的 `READONLY` / `link_template_files` 符号链接妥协。

### 第三阶段（中长期按需演进）：`C2 + D2` 无种子原生 UFS Data 与按需补齐卷组能力位

1. **存储层去种子化（可选）**：当希望彻底解除 `payload.py:68-69` "每次构建载荷必须携带原始种子"的限制并支持纯 Linux 主机完整构建时，在 `ShengUfs` 将尾部持久窗口发布为可写 `IOBlockStorageDevice`，由第二阶段的早期引导工具在空分区/重置时直接执行 `/sbin/newfs_apfs` + `/usr/bin/ditto` 初始化 Data 卷。
2. **卷组层守住边界（不做方案 E）**：继续保留 `VerifiedRoot` 只读窗口与 `macos-owner-volume-group.patch` 模拟卷组；仅当实测遇到明确依赖 `VOL_CAP_FMT_VOL_GROUPS` 或 `MNT_EXT_ROOT_DATA_VOL` 的关键应用时，再做只读层虚拟 inode 偏移与能力位补丁。

---

## 六、做最终决定前还需核实的关键问题

在拍板推进第二、三阶段改动（以及若仍考虑方案 B/C）前，建议按优先级核实以下 7 项未知或未收录信息：

1. **PackageKit 在模拟卷组上的后半程安装行为（最高优先级，实机立即可测）**
   - `/Library/Apple` 换成真目录后，实际触发一次系统设置的"软件更新"安装 CLT 与后台 XProtect，确认解包、跨目录原子移动、`system_installd` 调用 `rootless_mkdir_restricted`、写 `Receipts` 及 `CLTools_Executables.pkg` 的 `postinstall`（`domakewhatis`、`spctl developer-mode enable-terminal`）是否一次跑通，还是会暴露其他模拟卷组边界问题（`docs/issue-clt.md:84`、`docs/issue-clt.md:100-102`）。
2. **模板内原生符号链接与其余三个 `READONLY` 目录的精确画像**
   - 在只读挂载的 `26C5035r` `OS` 镜像上统计：① `Library/Application Support/Apple`、`Library/Documentation`、`Library/WebServer` 各自的精确字节数、文件数与是否含 `SF_RESTRICTED` 条目；② `/System/Library/Templates/Data` 内部原本就以 symlink 形式存在的路径清单（及系统卷上的 `Data.symlink-patterns`），确保 `A+` 脚本与 `D2` 展开器精确保留苹果原生符号链接。
3. **本机 `UniXNU-sheng/board.toml` 与启动分区硬上限（当前仓库快照未收录）**
   - 核实 `UniXNU-sheng/board.toml` 的 `[payload] size_mib`（200 MiB）受限于平板 `boot_a`/`boot_b` 分区实际大小还是人为保守值，以及高通 ABL 在 `fastboot boot` 与闪存启动时允许的最大 `boot.img` 尺寸（`docs/design-clt.md:118`）。
4. **缺失 `SF_RESTRICTED` / `com.apple.rootless` 对 `kernelmanagerd` 的影响（仅在考虑方案 B/C 时必查）**
   - 若仍考虑在宿主机离线生成完整 `/Library/Apple`（方案 B 或方案 C），需核实 `kernelmanagerd` 加载校验 `/Library/Apple/System/Library/Extensions` 下的 kext 时是否强制要求 `SF_RESTRICTED` 或 `com.apple.rootless` 扩展属性（`docs/design-clt.md:117`）。
5. **当前快照未收录驱动头文件的实现约束**
   - 检查完整代码树中的 `ShengUfs/RootCommands.h`（核实 `hostStoreOpen()` 对持久区窗口大小的具体限制，确认 `src/UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp:1485` 注释中的"1/4 分区"是否已废弃）以及 `RamBlock/PersistOverlay.h`、`DirectDisk.h`、`SeedDisk.h`（若评估方案 C1 需核对精确头部结构）。
6. **方案 `D2` 早期启动环境与权限机制验证**
   - 检查完整代码树中 `UniXNU/scripts/macos-boot-shims` 的实现，验证在 `launchd` `mount-phase-1/2` 阶段直接调用 `/usr/bin/ditto` 时的动态库就绪情况，以及给 trust cache 二进制签入 `com.apple.rootless.install.heritable` 能否在 `lp-sip0 = 0` 下直接写 `/Library/Apple` 并设置 `SF_RESTRICTED`（若受限则采用内核一次性首启 CSR 门控）。
7. **非原生卷组残余缺口的实际影响面**
   - 实测日常与开发高频功能（Time Machine 本地快照/备份、Spotlight 索引、APFS `clonefile`、App Store 应用安装与更新、`diskutil info /`）在 `VOL_CAP_FMT_VOL_GROUPS` 与 `MNT_EXT_ROOT_DATA_VOL` 未置位（`src/UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-volume-group.patch:8-9`）的现状下是否有实际报错，用实证决定第三阶段是否需要触碰 VFS 卷组能力位。
