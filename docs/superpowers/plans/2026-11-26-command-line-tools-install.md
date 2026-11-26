# Command Line Tools 安装修复（方案 A + B）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用一次放开文件系统保护的维护开机，把平板上的 `/Library/Apple` 从指向只读模板的链接换成模板的完整副本，让 PackageKit 能装 CLT 和后台配置数据（方案 A）；同时把种子脚本改成整份复制 `Library/Apple`，准备给上游的 PR（方案 B）。

**Architecture:** A 有三块：本机变体工具能改载荷设备树 `/chosen/asmb` 的 `lp-sip0`；修复脚本改成整份 `ditto`，并在 SIP 文件系统保护打开时先拒绝；用 `cd35-oc` 的载荷打一个 `lp-sip0 = 2` 的维护镜像。B 在 `upstream/main` 上开分支改 `make-macos-data-seed.py`，同一个提交再重放到本地 `main`。

**Tech Stack:** Python 3 标准库（`unittest`）、POSIX `sh`、GNU mtools、macOS `ditto`/`find`/`csrutil`。

**Spec:** [`docs/superpowers/specs/2026-11-26-command-line-tools-install-design.md`](../specs/2026-11-26-command-line-tools-install-design.md)（问题记录 [`docs/issues/2026-11-26-command-line-tools-install.md`](../../issues/2026-11-26-command-line-tools-install.md)）。用户 2026-11-26 选了"A+B"。

## Global Constraints

- 提交用 git 配置里的用户身份，说明英文 `type(scope): subject`，**不写任何 AI 署名**；逐个列文件 `git add`；不 `--amend`；不 force push。
- **不推送、不开 PR**：B 的分支只在本地准备好，推送和开 PR 前先问用户。
- 往平板发任何东西（含 `fastboot boot`）先得到用户当次同意；`sudo` 由用户在自己的终端里跑；对平板的其余操作只读。不把槽位 `b` 设成活动槽位；`slot-retry-count:a` ≤ 4 时 `fastboot set_active a`。
- Python 只用标准库。`UniXNU` 的测试照现有写法 `python3 -I -B -m unittest …`。
- 修复脚本不能含单引号（经 `sh -c '…'` 整段传过去）。
- `UniXNU-sheng/scripts/policies/` 下 9 个改动文件不提交、不还原。`git worktree add` 要关沙箱。
- 主机测试、单独构建、上机分开写；没上机的写 "Not run on hardware"。

## 决定

| 项 | 取值 | 依据 |
| --- | --- | --- |
| 维护开机的 `lp-sip0` | `2`（只有 `CSR_ALLOW_UNRESTRICTED_FS`） | XNU `kern_csr.c` `csr_bootstrap()` 把 `lp-sip0` 低 32 位直接当 SIP 位掩码；只放开文件系统这一项 |
| `--sip0` 接受的范围 | `0` 到 `0xffffffff`，`int(VALUE, 0)` | XNU 只用低 32 位（`(uint32_t)uint64_value`） |
| 维护镜像的底 | `payload.cd35-oc.img`（已含 `gpu-owned-coherent=1`、`enable-jobs=com.openssh.sshd`） | 平板现在跑的就是它，只差这一个值 |
| 维护镜像名 | 载荷 `<P>/payload.cd35-sipfs.img`，镜像 `UniXNU/out/flash/boot-v4-payload.bigwin-cd35-sipfs.img` | `<P>` = `/Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/payload` |
| 判断 SIP 已放开 | `csrutil status` 输出里有 `Filesystem Protections: disabled` | 放开部分保护时 `csrutil` 打印逐项配置 |
| 脚本副本名 | 先复制到 `/Library/Apple.copy`，旧链接改名 `/Library/Apple.template-link` | 改名失败时 `/Library/Apple` 不受影响 |
| B 的改法 | `READONLY` 去掉 `'Library/Apple'`；`KEEP` 加 `'Library/Apple/'` | `link_template_files()` 用 `relative.startswith(KEEP)` 判断保留真文件 |
| B 的分支 | 工作树 `UniXNU-pr-seed-library-apple`，分支 `fix/macos-seed-library-apple`，从当场 `git fetch upstream` 后的 `upstream/main` 开 | `CLAUDE.md`"分支"一节 |

## Review Focus

1. **正常开机（SIP 全开）里误跑脚本**：必须在动任何东西之前退出，不留 `/Library/Apple.copy`，`/Library/Apple` 还是链接。→ Task 2 `test_refuses_while_filesystem_protection_is_on`。
2. **`ditto` 复制不完整**（条目数和模板不一致）：必须删掉副本、不改名。→ Task 2 `test_incomplete_copy_is_removed_and_nothing_renamed`。
3. **改 `lp-sip0` 碰到别的字节**：设备树只能有这 1 个值变，`lp-sip1`（4 字节）和 `unixnu.toml` 不变。→ Task 1 `test_sets_lp_sip0_and_nothing_else`。
4. **种子里的内核扩展包内出现链接**：B 之后 `Library/Apple` 下全是真文件，其余 `READONLY` 目录仍是整目录链接。→ Task 4 `test_library_apple_stays_a_real_copy`。
5. **11-25 失败留下的 `/Library/Apple.new`**：脚本要删掉它，而且只删这个名字。→ Task 2 `test_converts_the_link_to_a_full_copy` 里的断言。

---

### Task 1: 变体工具改 `/chosen/asmb` 的 `lp-sip0`

**Files:**
- Modify: `UniXNU/local-tools/make-payload-variant.py`（文档字符串、`new_adt`、`main`）
- Test: `UniXNU/local-tools/tests/test_make_payload_variant.py`

**Interfaces:**
- Produces: 命令行 `--sip0 VALUE`；`new_adt(reader, blob, values, sip0=None) -> bytes`；最后一行的 `adt:` 部分在有 `--sip0` 时含 `lp-sip0=0x2` 这样的一项。

- [ ] **Step 1: 写失败的测试**

`make_adt()` 的 `chosen` 加第二个子节点 `node('asmb', [('lp-sip0', struct.pack('<Q', 0)), ('lp-sip1', struct.pack('<I', 1))])`（和真实载荷一样）。新增：

```python
def test_sets_lp_sip0_and_nothing_else(self):
    self.make_base()
    line = self.accepted('--sip0', '2')
    self.assertIn('adt: lp-sip0=0x2', line)
    # 再跑一次留下输出，逐字节比：只有 lp-sip0 的 8 字节变了，值是 2；toml 不变
    ...
    self.assertEqual(changed_offsets, set(range(off, off + 8)))
    self.assertEqual(struct.unpack_from('<Q', adt, off)[0], 2)
    self.assertEqual(self.read(self.out, TOML_PATH), toml(ARGS))

def test_refuses_bad_sip0(self):
    self.make_base()
    for text in ('-1', '0x100000000', 'abc', ''):
        with self.subTest(text=text):
            self.assertRefused(self.run_tool('--sip0', text))
    for adt, word in ((node('device-tree', [], [node('chosen', [])]), 'asmb'),
                      (node('device-tree', [], [node('chosen', [], [node('asmb', [])])]), 'lp-sip0'),
                      (node('device-tree', [], [node('chosen', [], [node('asmb', [('lp-sip0', bytes(4))])])]), '8 bytes')):
        with self.subTest(word=word):
            self.make_base(adt=adt)
            self.assertRefused(self.run_tool('--sip0', '2'), word)
```

`lp-sip0` 的偏移用 `adt-chosen.py` 的 `read_node` 找（测试里照 `adt_chosen` 的方式加载那个模块）。

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd UniXNU && python3 -I -B -m unittest local-tools/tests/test_make_payload_variant.py -v 2>&1 | tail -5`
Expected: 两个新测试 FAIL（`unrecognized arguments: --sip0`）；其余测试照旧通过（`asmb` 子节点不影响它们）。

- [ ] **Step 3: 实现**

- `parse_sip0(text) -> int`：`int(text, 0)`，不在 `0..0xffffffff` 就 `Refusal`。
- `new_adt` 多一个 `sip0`：在 `reader.find_chosen(blob)` 拿到的 `/chosen` 子节点里找唯一的 `name == b'asmb\0'`，其中唯一的 `lp-sip0`，长度必须是 8，原地 `struct.pack_into('<Q', …)`。找不到或不唯一、长度不对都 `Refusal`，信息里分别带 `asmb`、`lp-sip0`、`8 bytes`。`find_chosen` 现在只返回 `/chosen` 的属性：照它的写法补一个返回子节点的读法，不改 `adt-chosen.py` 的现有行为。
- `main`：`--sip0` 单独给也算"有事可做"；最后一行 `changes` 加上 `lp-sip0=0x…`。
- 文档字符串加一段 `--sip0 VALUE`：说明它是本地启动策略的 SIP 位掩码，`2` 只放开文件系统保护，用于一次性的维护开机。

- [ ] **Step 4: 跑全部测试**

Run: `cd UniXNU && python3 -I -B -m unittest discover -s local-tools/tests 2>&1 | tail -3`
Expected: `OK`（原来 107 项加 2 项）。

- [ ] **Step 5: 提交（`UniXNU` 本地 `main`）**

```bash
git -C UniXNU add local-tools/make-payload-variant.py local-tools/tests/test_make_payload_variant.py
git -C UniXNU commit -m "feat(local-tools): set the local boot policy lp-sip0 in a payload variant"
```

---

### Task 2: 修复脚本改成整份复制，SIP 没放开时拒绝

**Files:**
- Modify: `scripts/tablet-fix-library-apple.sh`（重写）
- Create: `scripts/tests/test_tablet_fix_library_apple.py`

**Interfaces:**
- Consumes: 无。
- Produces: 脚本的环境变量 `FIX_LIBRARY_APPLE_ROOT`（假根，演练用）、`FIX_LIBRARY_APPLE_CSRUTIL`（`csrutil` 的路径，默认 `/usr/bin/csrutil`）；退出码 0 成功、1 拒绝；撤销命令 `cd /Library && mv Apple Apple.copy && mv Apple.template-link Apple`。

- [ ] **Step 1: 写失败的测试**

测试在临时目录造假根：`System/Library/Templates/Data/Library/Apple/` 下放 `Library/Bundles/X.bundle/Contents/Info.plist`、`System/Library/Extensions/Y.kext/Contents/Info.plist`、`System/Library/Receipts/com.apple.files.data-template.bom`、空的 `System/Library/InstallerSandboxes/`；`Library/Apple` 是指向这个模板的链接；`Library/Apple.new/` 是 11-25 那次留下的空目录。`csrutil` 用一个打印给定文字的小脚本代替。脚本用 `subprocess.run(['sh', '-c', script_text], env=…)` 运行（和平板上 `sudo sh -c '…'` 收到的一样）。

```python
def test_converts_the_link_to_a_full_copy(self):      # csrutil 打印 "Filesystem Protections: disabled"
    self.assertEqual(result.returncode, 0)
    self.assertFalse(apple.is_symlink()); self.assertTrue(apple.is_dir())
    for rel in ('System/Library/Extensions/Y.kext/Contents/Info.plist', 'Library/Bundles/X.bundle/Contents/Info.plist'):
        p = apple / rel
        self.assertFalse(any(q.is_symlink() for q in [p, *p.parents][:6]))   # 一路都是真目录、真文件
        self.assertEqual(p.read_bytes(), (template / rel).read_bytes())
    self.assertTrue((apple / 'System/Library/InstallerSandboxes').is_dir())
    self.assertEqual(os.readlink(library / 'Apple.template-link'), str(template))
    self.assertFalse((library / 'Apple.new').exists()); self.assertFalse((library / 'Apple.copy').exists())

def test_refuses_while_filesystem_protection_is_on(self):   # csrutil 打印 "System Integrity Protection status: enabled."
    self.assertEqual(result.returncode, 1); self.assertIn('lp-sip0', result.stdout + result.stderr)
    self.assertTrue(apple.is_symlink()); self.assertFalse((library / 'Apple.copy').exists())

def test_incomplete_copy_is_removed_and_nothing_renamed(self):
    # PATH 里放一个假 ditto：只复制模板的一部分
    self.assertEqual(result.returncode, 1)
    self.assertTrue(apple.is_symlink()); self.assertFalse((library / 'Apple.copy').exists())

def test_second_run_refuses_and_undo_restores_the_link(self):
    # 第一次成功；第二次退出码 1（不是链接）；跑撤销命令后 Library/Apple 又是指向模板的链接

def test_script_has_no_single_quote(self):
    self.assertNotIn("'", SCRIPT.read_text())
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `python3 -I -B -m unittest scripts/tests/test_tablet_fix_library_apple.py -v 2>&1 | tail -8`
Expected: 前四个 FAIL（旧脚本不查 SIP、建的是 `Apple.new`、留下链接结构）；`no_single_quote` 通过。

- [ ] **Step 3: 重写脚本**

顺序：检查 `/Library/Apple` 是链接、模板在、`Apple.template-link` 不存在 → `"$csrutil" status | grep -q 'Filesystem Protections: disabled'`，否则说明要先启动 `lp-sip0=2` 的维护镜像并退出 1 → `rm -rf` 掉 `Apple.new` 和 `Apple.copy` → `ditto "$template" "$library/Apple.copy"` → 比 `find … | wc -l`，不等就删副本、退出 1 → 比两边 `find … -flags +restricted | wc -l`，不等只打印提醒 → 两次 `mv` → `ls -ldO` 打印结果。文件头注释改写：为什么要维护开机（11-25 20:55 被 `System Policy … file-write-unlink /Library/Apple` 拒绝）、整份复制的理由、撤销命令（也要在维护开机里跑）。不含单引号。

- [ ] **Step 4: 跑测试，确认通过**

Run: `python3 -I -B -m unittest scripts/tests/test_tablet_fix_library_apple.py -v 2>&1 | tail -3`
Expected: `OK`（5 项）。

- [ ] **Step 5: 提交（工作区仓库）**

```bash
git add scripts/tablet-fix-library-apple.sh scripts/tests/test_tablet_fix_library_apple.py
git commit -m "fix(scripts): copy /Library/Apple whole and refuse while SIP protects it"
```

---

### Task 3: 打维护镜像 `cd35-sipfs`

**Files:**
- 产出（git 忽略）：`<P>/payload.cd35-sipfs.img`、`UniXNU/out/flash/boot-v4-payload.bigwin-cd35-sipfs.img`
- Modify: `HANDOFF.md`（速览第 1 条、问题记录第 1 条）

**Interfaces:**
- Consumes: Task 1 的 `--sip0`。
- Produces: 维护镜像的路径和 SHA-256，Task 5 用。

- [ ] **Step 1: 确认构建盘挂着、底镜像对得上**

Run: `ls /Volumes/UniXNUBuild/unixnu-out >/dev/null && shasum -a 256 <P>/payload.cd35-oc.img | cut -c1-8`
Expected: `5f3df698`（HANDOFF 记的 `cd35-oc` 载荷）。

- [ ] **Step 2: 出载荷变体并核对设备树只差一个字节**

Run（`UniXNU/` 下）：`python3 -I local-tools/make-payload-variant.py <P>/payload.cd35-oc.img <P>/payload.cd35-sipfs.img --sip0 2`
Expected: 最后一行 `adt: lp-sip0=0x2, args: unchanged`。再用 `mcopy` 取出两份 `kernel.macho.adt` 逐字节比：只有 1 个字节不同（`lp-sip0` 低字节 0→2）。

- [ ] **Step 3: 打 v4 镜像、核对、记溯源**

Run：

```sh
python3 -I local-tools/make-bootimg-v4.py /Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/boot/boot-bigwin.img ../uefi-sheng/Resources/Scripts/mkbootimg.py out/flash/boot-v4-payload.bigwin-cd35-sipfs.img <P>/payload.cd35-sipfs.img
python3 -I local-tools/bootimg-contents.py out/flash/boot-v4-payload.bigwin-cd35-sipfs.img --payload <P>/payload.cd35-sipfs.img
python3 -I local-tools/record-build-provenance.py cd35-images --artifact out/flash/boot-v4-payload.bigwin-cd35-s2.img \
  out/flash/boot-v4-payload.bigwin-cd35-oc.img out/flash/boot-v4-payload.bigwin-cd35-sipfs.img
```

Expected: `bootimg-contents.py` 报载荷一致；`cd35-images.json` 重写为三条（工具按给的 `--artifact` 整份重写，所以三个都要给），`s2`、`oc` 两条的哈希和原来一样。

- [ ] **Step 4: 写进 HANDOFF 并提交**

速览第 1 条和问题记录第 1 条写上：维护镜像路径、SHA-256 前缀、载荷前缀、只改了 `lp-sip0`、**Not run on hardware**、上机步骤指向 Task 5。

```bash
git add HANDOFF.md
git commit -m "docs(handoff): record the cd35-sipfs maintenance image"
```

---

### Task 4: 种子脚本整份复制 `Library/Apple`（方案 B）

**Files:**
- Modify: `scripts/make-macos-data-seed.py`（`READONLY`、`KEEP`、文件头说明）——在工作树 `UniXNU-pr-seed-library-apple` 里
- Create: `tests/macos/test_seed_library_apple.py`

**Interfaces:**
- Consumes: 现有 `link_template_directories(mount)`、`link_template_files(mount) -> (kept, linked)`。
- Produces: 分支 `fix/macos-seed-library-apple` 上的一个提交；同一个提交 cherry-pick 到 `UniXNU` 本地 `main`。

- [ ] **Step 1: 开工作树（关沙箱）**

```bash
git -C UniXNU fetch upstream
git -C UniXNU worktree add ../UniXNU-pr-seed-library-apple -b fix/macos-seed-library-apple upstream/main
```

先确认 `upstream/main` 上 `READONLY` 还含 `'Library/Apple'`；已经改了就停下，用上游的。

- [ ] **Step 2: 写失败的测试**

照 `tests/macos/test_seed_output_ownership.py` 的方式加载脚本（用空模块顶替 `packed_ramdisk`）。在临时目录造一个"挂载点"：`Library/Apple/System/Library/Extensions/Y.kext/Contents/Info.plist`、`Library/Documentation/a.txt`、`Library/Preferences/p.plist`、`Applications/x`，依次调 `link_template_directories(mount)`、`link_template_files(mount)`。

```python
def test_library_apple_stays_a_real_copy(self):
    self.assertNotIn('Library/Apple', seed.READONLY)
    self.assertFalse((mount / 'Library/Apple').is_symlink())
    plist = mount / 'Library/Apple/System/Library/Extensions/Y.kext/Contents/Info.plist'
    self.assertFalse(plist.is_symlink()); self.assertTrue(plist.is_file())

def test_other_readonly_directories_are_still_one_link(self):
    self.assertTrue((mount / 'Library/Documentation').is_symlink())
    self.assertEqual(os.readlink(mount / 'Library/Documentation'), '/System/Library/Templates/Data/Library/Documentation')
    self.assertTrue((mount / 'Applications/x').is_symlink())          # KEEP 以外的文件照旧换成链接
    self.assertFalse((mount / 'Library/Preferences/p.plist').is_symlink())
```

- [ ] **Step 3: 跑测试，确认失败**

Run（工作树里）：`python3 -I -B -m unittest tests/macos/test_seed_library_apple.py -v 2>&1 | tail -5`
Expected: `test_library_apple_stays_a_real_copy` FAIL；另一项通过。

- [ ] **Step 4: 改脚本**

`READONLY` 去掉 `'Library/Apple'`，`KEEP` 加 `'Library/Apple/'`。文件头那段 `READONLY` 的说明改成：`/Library/Apple` 整份复制（约 53 MB），因为 PackageKit 要在 `/Library/Apple/System/Library/InstallerSandboxes` 建沙箱、在 `Receipts` 写收据，链接到只读系统卷会让每个苹果签名包的安装以 `PKInstallErrorDomain` 100 失败；包仍保持完整，`eed4b37` 的理由不受影响。种子打包后的实际大小（现在 21.5 MB，上限 256 MiB）要用户下次 `sudo` 构建种子时才能量，PR 说明里写成估计值并注明。

- [ ] **Step 5: 跑测试**

Run（工作树里）：`python3 -I -B -m unittest discover -s tests/macos 2>&1 | tail -3`
Expected: `OK`（原有项全过，加新的 2 项）。

- [ ] **Step 6: 提交，并重放到本地 `main`**

```bash
git -C ../UniXNU-pr-seed-library-apple add scripts/make-macos-data-seed.py tests/macos/test_seed_library_apple.py
git -C ../UniXNU-pr-seed-library-apple commit -m "fix(seed): copy Library/Apple whole so PackageKit can install Apple packages"
git -C UniXNU cherry-pick <该提交>
python3 -I -B -m unittest discover -s UniXNU/tests/macos 2>&1 | tail -3   # 本地 main 上再跑一次
```

不推送。说明里不写本地分支名和镜像名。

（执行后补：最终审查指出新种子会让本机 200 MiB 的 macOS 载荷超限，本地 `main` 的 `7f8cdbc` 已用 `c430ed3` 撤回；B 只留在分支上，缺口见设计文档方案 B。）

---

### Task 5: 上机（每一步等用户当次同意）

**Files:**
- Modify: `HANDOFF.md`、`docs/issues/2026-11-26-command-line-tools-install.md`、`docs/superpowers/specs/2026-11-26-command-line-tools-install-design.md`（状态）
- 证据（git 忽略）：`UniXNU/out/boot-logs/cd35-sipfs-<日期时间>/`

**Interfaces:**
- Consumes: Task 2 的脚本、Task 3 的镜像。

- [ ] **Step 1: 启动维护镜像（用户同意后，关沙箱）**：读 `current-slot`、`slot-retry-count:a`、`battery-voltage`；`python3 -I local-tools/boot-sheng.py out/flash/boot-v4-payload.bigwin-cd35-sipfs.img`。
- [ ] **Step 2: SSH 只读确认**：`csrutil status` 里有 `Filesystem Protections: disabled`。没有就停下，不跑脚本，回 Task 1 查 DarwinBoot 是否改写了 `/chosen/asmb`。
- [ ] **Step 3: 用户跑脚本**：`python3 -I local-tools/tablet-ssh.py -t "sudo sh -c '$(cat ../scripts/tablet-fix-library-apple.sh)'"`；只读核对 `ls -ldO /Library/Apple /Library/Apple.template-link`。
- [ ] **Step 4: 回到正常镜像（用户同意后）**：脚本打印 `flushed to disk` 后，用户 `sudo shutdown -r now` 重启并按住音量下键进 fastboot（不强制重启；接着电源时不关机），再`boot-sheng.py out/flash/boot-v4-payload.bigwin-cd35-oc.img`。只读核对：`csrutil status` 为 `enabled`；`log show --predicate 'process == "kernelmanagerd"'` 没有校验失败；开机正常。
- [ ] **Step 5: 用户在系统设置 → 软件更新装 CLT**；只读核对 `install.log` 出现 `Extracting`、`Install Succeeded`，`pkgutil --pkgs | grep CLTools` 5 项，`xcode-select -p`、`clang --version`、`git --version`；顺带看后台配置数据是否不再报错 100。
- [ ] **Step 6: 记录并提交**：结果写进三份文档（On hardware 的写清楚是哪一步看到的）；失败就按日志定位下一关，不叠猜测的改动。

```bash
git add HANDOFF.md docs/issues/2026-11-26-command-line-tools-install.md docs/superpowers/specs/2026-11-26-command-line-tools-install-design.md
git commit -m "docs: record the Command Line Tools fix on hardware"
```

- [ ] **Step 7: 问用户要不要推 B 的分支、给上游开 PR**（PR 说明附 Step 4、5 的上机结果）。
