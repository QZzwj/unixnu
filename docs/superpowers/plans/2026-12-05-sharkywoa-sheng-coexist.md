# SharkyWoA-sheng 与本机 dev macOS 的分区冲突和并存路径

- **日期**：2026-12-05
- **目标设备**：小米平板 6S Pro（`sheng`，SM8550，本机 12 GiB）
- **对照仓库**：[SharkyWoA/SharkyWoA-sheng](https://github.com/SharkyWoA/SharkyWoA-sheng)，`main`，`pushed_at` `2026-12-05T12:36:58Z`
- **当前状态**：只读核对。本回合没有对平板做 `fastboot`，没有刷写，没有读取实机 GPT。几何来自本仓库的 `board.toml` 和存储代码，安装器行为来自上述提交里的脚本。

---

## 1. 结论

SharkyWoA-sheng 安装的是 **Windows 11 26H2 ARM64**，自带一键安装器 `installer/install.sh`。按这个安装器的 dual 或 single 模式直接装，会毁掉本机 dev macOS 的用户数据。

用户文件不在 `boot_a` / `boot_b`。当前 macOS 用主机上的 `fastboot boot` 内存镜像启动。可写内容在 `userdata` 尾部一块 210 GiB 的 `SHNGDATA` 持久存储里。安装器从这块尾部切出 Windows 分区，WinPE 再对目标分区做 `format`。

在备份核对完成之前，对这台平板不要执行：

```bash
./installer/install.sh
fastboot flash partition:0 gpt_both0_dual.bin
fastboot flash userdata
```

`fastboot boot` 现有 macOS 镜像不改 `userdata`，可以继续用。

---

## 2. 本机 userdata 几何

来源：

- `UniXNU-sheng/board.toml`：`userdata.first_lba = 3094592`，`last_lba = 64007162`，`lba_bytes = 4096`
- 同一文件里 `macos-27.3-26C5035r` 的覆盖：根卷（OS、SystemOS、App 和各自的 `.vroot` 表）16.4 GiB；`data_gib = 210`。注释写明 215 GiB 会与根卷重叠 36 MiB，210 GiB 留下约 5 GiB
- `UniXNU/drivers/RamBlock/PersistOverlay.h`：窗口 = 1 个头块 + 位图 + 每页一块。魔数 `SHNGDATA`。页 `i` 的位置由页号决定，不能靠截断末尾来缩小
- `UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp`：存储窗口开在 `userdata` 末尾、默认 1024 MiB 日志保留区之下。放不下时 `store_open` 返回 `size`；与根卷重叠时返回 `overlaps the root image`。头对不上当前种子时，磁盘只跑种子，不套用旧覆盖层

4 KiB 扇区下的算术（本回合用本地 Python 复算）：

| 区段 | 大小 | 在 userdata 内的起点 |
| :--- | :--- | :--- |
| 整段 `userdata` | 60,912,571 扇区，232.36 GiB | LBA 3,094,592 |
| 只读根卷 | 16.4 GiB | 头部 |
| 根卷与存储之间的空隙 | 约 5 GiB | 根卷之后 |
| `SHNGDATA` 窗口 | 55,051,921 扇区，210.01 GiB（55,050,240 页 + 1,680 个位图块 + 1 个头块） | 偏移 5,598,506 扇区，21.36 GiB |
| 日志保留 | 1 GiB（默认 `log-reserve=1024`） | 最尾，存储结束于 231.36 GiB |

210 GiB 窗口加 1 GiB 日志保留，占满 232.36 GiB 分区里根卷和空隙以外的空间。安装器要求的最小 Windows 侧占用是 32 GiB 系统 + 9 GiB `winstage` + 300 MiB `winesp`，共 41.29 GiB。这段空隙里放不下。

---

## 3. 安装器实际写什么

来源：`installer/install.sh`、`installer/gen_dual_gpt.py`、`installer/generate_payload.py`。分区号由 `generate_payload.py` 按模式填进 WinPE 的 diskpart 脚本。

### 3.1 dual（默认 Windows 64 GiB，且默认重新分区）

`gen_dual_gpt.py` 保留一份写死的 1–28 分区表，缩短分区 29（`userdata`），在尾部追加：

| 新分区 | 编号 | 大小 |
| :--- | :--- | :--- |
| `winesp` | 30 | 300 MiB |
| `winstage` | 31 | 9 GiB |
| `win11` | 32 | 参数指定，默认 64 GiB，下限 32 GiB |

相对本机这张 232.36 GiB 的 `userdata`：

| Windows 大小 | 从尾部切走 | 剩下的 userdata | 切进 SHNGDATA 的长度 | 210 GiB 窗口还能放下 |
| :--- | :--- | :--- | :--- | :--- |
| 64 GiB | 73.29 GiB | 159.07 GiB | 72.29 GiB | 不能，`store_open` 返回 `size` |
| 32 GiB | 41.29 GiB | 191.07 GiB | 40.29 GiB | 不能，同样返回 `size` |

随后 `install.sh` 执行 `fastboot flash partition:0`，擦除 `winesp`，把 WinPE 镜像写入 `winstage`，再 `fastboot boot` UEFI。WinPE 对分区 32 做 `format fs=ntfs quick label=WIN11`，对分区 30 做 FAT32。被格式化的扇区就是 `SHNGDATA` 的高页号。

GPT 一旦换成较短的 `userdata`，内核按新的 `last_lba` 重算窗口起点。旧头块留在原来的绝对 LBA 上，新窗口对不上。即便尾部字节还在，下一次 macOS 启动也不会把这份覆盖层套回去。尾部被 NTFS 格式化之后，把旧 GPT 写回去也找不回那一段页。

### 3.2 single

WinPE 的目标是分区 27（`rescue`，当作 ESP）、分区 28（`super`，当作安装介质）、分区 29（`userdata`，当作 Windows）。分区 29 会被 `format fs=ntfs`。根卷和整块 `SHNGDATA` 一起没。`install.sh` 还会擦除 `rescue`，并把 staging 镜像写入 `super`。

### 3.3 GPT 模板

`gen_dual_gpt.py` 文件头写明，1–28 分区和磁盘 GUID 来自 **OS3.0.303.0** 的 `gpt_both0.bin`，不是从当前设备读出来的表。本仓库 `UniXNU-sheng/board.toml` 的固件针是 **OS3.0.305.0**。`fastboot flash partition:0` 换上的是整张模板，不是在本机现表上只改尾部。本回合没有读实机 GPT，303.0 与 305.0 的 Unique GUID 是否一致尚未在这台平板上核对。

---

## 4. 现在可以做的

平板继续用现有 `fastboot boot` 镜像。不要刷 `partition:0`，不要刷 `userdata`，不要启动已经带上 WinPE 格式化脚本的那次 `fastboot boot`。

平板已经进入这块 macOS 时，把用户可见的目录拷到电脑。`HOST` 用平时 SSH 上平板的地址。

```bash
mkdir -p "$HOME/sheng-macos-backup"
rsync -aH --numeric-ids --info=stats2 -e ssh \
  "HOST:/Users" "$HOME/sheng-macos-backup/Users"
rsync -aH --numeric-ids --info=stats2 -e ssh \
  "HOST:/Applications" "$HOME/sheng-macos-backup/Applications"
du -sh "$HOME/sheng-macos-backup/Users" "$HOME/sheng-macos-backup/Applications"
```

拷完后核对文件数量，并打开几个认得的文件。这一份是以后还能回到这块 macOS 的依据。`SHNGDATA` 只保存相对种子改过的页，逻辑目录拷贝覆盖的是用户能看到的文件；它不代替整盘扇区映像。

---

## 5. 以后若要和 Windows 并存

一条路径。备份核对完成之前停在第 4 节。

1. 把 `data_gib` 从 210 收到能在 `userdata` 尾部腾出至少 42 GiB 的尺寸（32 GiB Windows + 9 GiB staging + 300 MiB ESP，再留对齐）。页号是固定槽位，缩小只能新建存储窗口，再把文件拷回去，不能把现有窗口从末尾截断。
2. 读出本机当前 LUN0 GPT，只缩短 `userdata` 并追加 `winesp` / `winstage` / `win11`。不用 `gen_dual_gpt.py` 里那份 OS3.0.303.0 模板。刷 `partition:0` 之前先把现表存到电脑，并和模板逐项对过 Unique GUID。
3. 用新的较小 Data 启动 macOS，把第 4 节的备份拷回去，再核对。
4. 然后才让 WinPE 只格式化新建的 `win11` 和 `winesp`。

这一步会改全机分区表，执行前另一次明确同意。槽位 b 仍然不能设成活动槽位。`slot-retry-count:a` 小于等于 4 时先 `fastboot set_active a`。

---

## 6. 本回合没有做的

- 没有 `fastboot getvar`，没有读实机 GPT，所以上表是仓库几何，不是平板当场回读。
- 没有克隆 SharkyWoA-sheng，脚本是用 `gh api` 从 `main` 读的。
- 没有上机。Windows 安装本身 Not run on hardware。
