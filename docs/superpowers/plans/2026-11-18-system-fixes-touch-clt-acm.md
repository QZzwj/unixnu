# 触控温漂幽灵点击、系统/数据卷组对等与 AppleCredentialManager 系统层修复实施计划

> **For agentic workers:** Follow TDD (`test-driven-development`) and `verification-before-completion` on each task, committing each independent change with zero AI attribution before moving to the next.

**Goal:** 在系统组件/内核层彻底修复小米平板 6S Pro（`sheng`，12 GiB，macOS 27.3 `26C5035r`）上定位到的三项实机缺陷，并与已完成的设置侧边栏图标修复（`AdrenoMetal` `0b9ed7d`）一起重编内核与载荷、打包 `cd19` v4 内存启动镜像以供上机验收。

**Architecture:**
1. **触控热漂移基线跟踪修复（`ShengNovatekTouch` + `UniXNU-sheng`）**：用"活跃触点/手掌局部保护区（`±4` 节点）+ 全局静默节点逐帧慢速跟踪"替代全屏一刀切的 `if (!peak_active)` 基线门控，并要求新建触点至少具备 2 个越过噪声门限的耦合电容节点（`area >= 2`），从根源上消除温升后基线更新锁死及单点/单通道热刺（如 `(row=0, col=4)` → Dock `Apps` `(115, 1015)`）误触发点击。
2. **macOS 系统卷与数据卷 APFS Volume Group 对等（`UniXNU` `macos-owner-volume-group.patch`）**：在 `native_owner_macos_data_prepare` 挂载 `/System/Volumes/Data` 并设好 firmlinks 后，置位 `vfs_setmntsystemdata(data_mount)`（`MNTK_SYSTEMDATA` → `MNT_EXT_ROOT_DATA_VOL`），在 IORegistry 将 `/` 与 `/System/Volumes/Data` 对应的 `AppleAPFSVolume` 绑定为共享 Data `UUID` 的同一 Volume Group（设置 `VolGroupUUID`、`RoleValue` `1`/`64`、`Role` `System`/`Data`、`VolGroupMntFromName`、跨容器 sibling 视图及 Data 底层块设备的 `Internal` 互联属性），并令根卷 `/` 的 `statfs`/`getattrlist` 汇报共享数据卷的真实可用空间（`202+ GiB` 而非只读 cryptex 的 `138 MiB`），使 `IASFilesystemUtils`、`DistributionKit`、`softwareupdated`、`PackageKit` 与 Finder 完整识别原生 System+Data 卷组。
3. **内核 `AppleCredentialManager` 无 SEP 凭据引擎集成（`UniXNU` `profile.toml`）**：在 `macos-27.3-26C5035r/profile.toml` 的 `kernel.prelink.roots` 中纳入苹果原生 `com.apple.driver.AppleCredentialManager` 并排除仅经 `OSDynamicCast` 元类引用的 `!com.apple.driver.AppleSEPManager`（预链接闭包 0 未解析符号），同时在 `adt.defaults.u32` 中声明 `insecure_hpr = 1` 使 `ACMKernelUtils::useSEPDevice()` 返回 `false`，启用原生内核态 Credential Engine（`KE[0]`）响应 `coreauthd` / `ACMLib` / `tccd` 的上下文与凭据请求，保留 OpenDirectory 真实口令校验。

---

### Task 1: 修复 `ShengNovatekTouch` 面板温漂基线锁死与单点热刺误触

**Files:**
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch/NvtTouchCore.h`
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch/NvtTouchCore.c`
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch/Test/touch-core.c`
- Modify: `UniXNU-sheng/drivers/ShengNovatekTouch/README.md`
- Modify: `UniXNU-sheng/porting.toml`
- Modify: `UniXNU/docs/drivers/sheng-novatek-touch.md`, `UniXNU/docs/zh/drivers/sheng-novatek-touch.md`

- [ ] **Step 1 (Red)**: 在 `Test/touch-core.c` 新增两项合成矩阵回归用例：
  1. 存在驻留手指 `(20, 30)` 按住期间，面板其余区域发生 `+400` 慢速温漂——验证远端节点 `reference` 持续收敛而驻留手指不被吸收、坐标偏移 `< 20`；
  2. 模拟长时静置后 `(row=0, col=4)` 已漂移至 `250` 及单节点热刺 `340` 时用户在 `(20, 30)` 多次点击——验证 `(row=0, col=4)` 不产生第 2 个触点且基线在点击及抬指帧内收敛归零。编译运行确认旧代码失败（红灯）。
- [ ] **Step 2 (Green)**: 在 `NvtTouchCore.h` 定义 `NVT_REF_PROTECT_SPAN 4` 与 `NVT_MIN_ONSET_AREA 2`；在 `NvtTouchCore.c` 要求新触点激活满足 `found[c].area >= NVT_MIN_ONSET_AREA`，并在触点与手掌识别后对所有不在活跃 `slot` / 手掌峰值 `±NVT_REF_PROTECT_SPAN` 邻域内的节点执行 `1/NVT_REFERENCE_RATE` 基线跟随（保留 `peak_active` 供局部掉帧保持判断）。
- [ ] **Step 3 (Verify & Commit)**: 运行 `clang -Wall -Wextra -Werror` 编译并执行 `Test/touch-core.c` 通过（绿灯）；更新 `README.md`、`UniXNU-sheng/porting.toml` 并跑通 `porting-record.py check`；在 `ShengNovatekTouch` 与 `UniXNU-sheng` 分别提交（零 AI 署名）。

---

### Task 2: 实现 macOS 系统卷与数据卷 APFS Volume Group、内置盘属性与容器空间对等

**Files:**
- Create: `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-owner-volume-group.patch`
- Modify: `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/series`
- Modify: `UniXNU/tests/macos/`（新增补丁与配置校验单测）

- [ ] **Step 1 (Red)**: 在 `UniXNU/tests/macos/` 新增主机测试，断言 `macos-27.3-26C5035r` 补丁序列包含 `macos-owner-volume-group.patch`，且补丁覆盖 `vfs_setmntsystemdata`、IORegistry `VolGroupUUID` / `RoleValue`（`1` & `64`）/ `Physical Interconnect Location` 以及根 union 空间映射。运行确认失败（红灯）。
- [ ] **Step 2 (Green)**: 基于 `tree/.cache/xnu-work` 编写 `macos-owner-volume-group.patch`：
  1. `bsd/kern/kern_exec.c`：在 `native_owner_macos_data_prepare` 完成 firmlinks 后调用 `vfs_setmntsystemdata(data_mount)` 并调用 `native_owner_macos_volume_group` 绑定根卷（含上层 SystemOS union 与下层 OS 根卷）与 Data 卷的 IORegistry 属性与容器可见性；
  2. `iokit/Kernel/IOBSD.cpp`：实现 `native_owner_macos_volume_group`，按 `BSD Name` 查找 `AppleAPFSVolume`，写入共享 `VolGroupUUID`（取 Data 卷 `UUID`）、`RoleValue`（`1` / `64`）、`Role`（`System` / `Data`）、`VolGroupMntFromName`，为 Data 底层 `IOBlockStorageDevice` 补齐缺失的 `Internal` / `Solid State` 属性，并在 `gIOServicePlane` 将 System 与 Data 卷互相挂入对方 `AppleAPFSContainer` 子集合（保留各自 `parents[0]` 不变）；
  3. `bsd/vfs/vfs_subr.c`、`bsd/vfs/vfs_syscalls.c`、`bsd/vfs/vfs_attrlist.c`：提供 `native_owner_root_space` 辅助函数，在锁安全地遍历 `mountlist` 找到活动 `MNTK_SYSTEMDATA` 挂载时，将根 union `"/"` 的 `f_blocks` / `f_bfree` / `f_bavail` 与 `ATTR_VOL_SIZE` / `ATTR_VOL_SPACEFREE` / `ATTR_VOL_SPACEAVAIL` 映射为数据卷容器空间（关机卸载 Data 后自动回退为根卷自身统计值）。
- [ ] **Step 3 (Verify)**: 运行 `./unixnu status --json --os macos-27` 与 `tests/macos` 主机单测确认通过（绿灯）。

---

### Task 3: 在 `macos-27.3-26C5035r` 集成内核 `AppleCredentialManager` 无 SEP 引擎

**Files:**
- Modify: `UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml`
- Modify: `UniXNU/docs/drivers/sheng-novatek-touch.md`, `UniXNU/docs/zh/drivers/sheng-novatek-touch.md`
- Modify: `UniXNU/tests/macos/`

- [ ] **Step 1 (Red)**: 在 `tests/macos` 单测中断言 `profile.toml` 的 `kernel.prelink.roots` 包含 `com.apple.driver.AppleCredentialManager` 与 `!com.apple.driver.AppleSEPManager`，且 `adt.defaults.u32.insecure_hpr == 1`。运行确认失败（红灯）。
- [ ] **Step 2 (Green)**: 更新 `UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml` 写入上述配置并附上清晰英文工程注释；同步更新 `UniXNU/docs` 双语触控文档说明局部基线跟踪与耦合面积门限。
- [ ] **Step 3 (Verify & Commit)**: 跑通 `UniXNU` 全套主机单测（`tests/build`、`tests/macos`、`tests/terminal`、`kits/XnuPrelink`、`local-tools/tests`、`docs` `npm run build`），在 `UniXNU` 分主题干净提交（零 AI 署名）。

---

### Task 4: 无 `sudo` 重编内核与载荷、打包 `cd19` v4 内存启动镜像并归档待上机验收

**Files:**
- Build outputs in `/Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/` and `UniXNU/out/flash/`
- Modify: `HANDOFF.md`, `walkthrough.md`

- [ ] **Step 1**: 只读预挂 OS DMG 到 `/tmp/unixnu-os-26C5035r`，在 `UniXNU/` 执行 `./unixnu build kernel --os macos-27 --data-ramdisk <output>/runtime/data.dbr` 与 `./unixnu build payload --os macos-27 --data-ramdisk <output>/runtime/data.dbr`，卸载临时 DMG；补跑 `tests/codesign/test_text_fixup.py`。
- [ ] **Step 2**: 校验新 `kernel.macho` 与 `payload.img`：确认 `__PRELINK_INFO` 含 `com.apple.driver.AppleCredentialManager`、符号表含 `_native_owner_macos_volume_group` 与更新后的 `_nvt_touch_process`、ADT `/defaults` 含 `insecure_hpr = 1`、GPU 运行时含 `AdrenoMetal` `0b9ed7d`（16 字节 `IOSurface` 对齐）。
- [ ] **Step 3**: 另存只读基础载荷 `payload.cd19-base.img`，用 `local-tools/` 打包 `boot-v4-payload.bigwin-cd19-s2.img` 与 `boot-v4-payload.bigwin-cd19-sleep.img`，写出溯源 JSON 并通过 `bootimg-contents.py` 校验。
- [ ] **Step 4**: 更新并提交 `HANDOFF.md`（主机测试与编译通过标注清楚，硬件项如实标 `Not run on hardware`），向用户汇报构建产物并征求当次 `fastboot boot` 上机验收许可。
