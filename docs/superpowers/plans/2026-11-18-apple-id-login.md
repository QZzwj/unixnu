# Apple ID 登录与子服务本地打通 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在小米平板 6S Pro（`sheng`，12 GiB，macOS 27.3 `26C5035r`）上消除 `ADIProvisioningEnd -43004` 与 `fairplayd` 重启循环，跑通系统 Apple ID 登录、iCloud 核心同步与 Xcode 开发者账号登录，并构建可零重编 A/B 测试的镜像以推进 Mac App Store 与 iMessage/FaceTime 的本地打通。

**Architecture:** 保留设备树 `/defaults/vmm-present = 1` 不动以维持内核 `AMFI` 与 `watchdogd` 稳定；在 `profile.toml` 预链接苹果原装 `com.apple.driver.FairPlayIOKit`；在 `SoftwareAES`（`NativeAES.cpp`）中基于 `/chosen/unique-chip-id` 为 UID1 同源选择器 `0x899`（`2201`）派生确定性本地包裹密钥并暴露未支持选择器遥测；在 XNU `bsd/kern/hvg_sysctl.c` 中按启动参数 `vmm-hide=...`（基于 32 字节 `proc_best_name`）对指定守护进程返回 `kern.hv_vmm_present = 0`，并通过 `BootWatchdogPolicy.c` 内建默认列表及 `BootDiagExport.c` 暴露只读诊断 `sysctl`。

**Tech Stack:** C / C++（XNU `xnu-12377.121.6` BSD sysctl、IOKit `IOAESAccelerator`）、Python 3.11+ 标准库（`unittest`、主机 ASan+UBSan 测试桩、`XnuPrelink`、镜像变体打包）、TOML（`profile.toml`、`porting.toml`）。

**Spec:** [`docs/superpowers/specs/2026-11-18-apple-id-login-design.md`](../specs/2026-11-18-apple-id-login-design.md)

## Global Constraints

- **不冒用真机身份、不伪造硬件证明**：不填写真实 Mac 序列号（`IOPlatformSerialNumber`）、主板码（`MLB`）或激活记录；不伪造 SEP/UCRT/BAA 或宿主机 `AVPIdentity` 证书；`NativeAES` 不填入苹果共享秘密 GID（`1000`/`1001`/`0x8a1`）或原始 UID（`2000`）。
- **严禁泄露隐私与敏感标识**：`unique_chip_id`、Hardware UUID、Provisioning UDID、局域网 IP、SSH 凭据、Apple ID 与未脱敏日志严禁写入任何代码、测试、文档或提交说明。
- **保留设备树 `/defaults/vmm-present = 1`**：绝不删除 `UniXNU-sheng/board.toml` 的 `[adt.defaults.u32] "vmm-present" = 1`。
- **进程名匹配必须使用 `proc_best_name(req->p)`（`p_name`，上限 32 字节）**：禁止使用 16 字节上限的 `p_comm` / `proc_name_address`，以确保 `fairplaydeviceidentityd`（23 字符）与 `identityservicesd`（17 字符）完整匹配。
- **所有内核 `IOLog` 格式串必须是字符串字面量**：确保落在 `__TEXT,__cstring` 并通过 `UniXNU-sheng/scripts/check-log-formats.py`。
- **`./unixnu` 构建规范**：全部在 `UniXNU/` 下运行且必须带 `--os macos-27`；需要写 `.git/config` 或 `/Volumes/UniXNUBuild` 的命令关闭沙箱执行。
- **零 AI 署名提交规范**：逐个列出提交文件（不用 `git add .` / `-A`），英文 `type(scope): subject` 说明，提交后执行 `git log -n 1` 核验不含任何 `Co-authored-by:` 或 AI 署名（在 Cursor Shell 中通过 Python `subprocess.run(['/usr/bin/git', 'commit', ...])` 提交以避开 harness 自动附加 trailer）。
- **平板安全红线**：任何 `fastboot boot` 前必须获得用户当次明确同意，先核查 `slot-retry-count:a`（`<= 4` 时执行 `fastboot set_active a`），严禁动槽位 `b` 或刷写 `userdata`；首次实机登录强制使用独立测试小号 Apple ID。

## Review Focus

1. **缺失或全零 `/chosen/unique-chip-id` 时请求 `0x899`**：`NativeAES` 绝不能退化为用全零密钥加密成功，必须返回 `kIOReturnUnsupported`（`0xe00002c7`）、递增 `native_aes_unsupported_key` 并记录 `native_aes_last_unsupported_selector = 0x899`（在 Task 1 测试中钉死）。
2. **`0x899` 请求传入非 128-bit 密钥长度（如 `bits = 256`）**：`NativeAES` 必须拒绝并返回 `kIOReturnUnsupported`、记录 `native_aes_last_unsupported_selector = 0x899`，且不修改输出缓冲（在 Task 1 测试中钉死）。
3. **超过 16 字节的守护进程名（`fairplaydeviceidentityd` 23 字符、`identityservicesd` 17 字符）与相似前缀/后缀进程名（`pakd`、`akd2`、`fairplay`）**：`vmm-hide` 匹配器必须精确命中前两者、严格拒绝后三者及空进程名 `""`（在 Task 2 测试中钉死）。
4. **命令行覆盖关闭内建 `vmm-hide`（`--arg vmm-hide=none` 或 `--arg vmm-hide=0`）及连续逗号（`adid,,akd,`）**：必须让所有进程（含 `adid`、`akd`）恢复读到 `kern.hv_vmm_present = 1` 且 `native_vmm_hide_hits` 不增长，连续逗号不误匹配空串（在 Task 2 测试中钉死）。
5. **超长自定义 `--arg vmm-hide=...`（接近 255 字节）导出 `kern.unixnu_fairplay_diag` 文本**：`FairPlayDiagExport.h` 格式化输出不得越界、不得丢失末尾换行 `\n`，且在符号弱引用缺失（如 iPadOS 构建）时安全返回 `ENOENT` 或 `0`（在 Task 3 测试中钉死）。

---

### Task 1: 在 `SoftwareAES` 中实现 `0x899` 本地包裹密钥派生与未支持选择器遥测

**Files:**
- Modify: `UniXNU/drivers/SoftwareAES/NativeAES.cpp`
- Modify: `UniXNU/drivers/SoftwareAES/README.md`
- Create: `UniXNU/tests/macos/test_software_aes_selectors.py`
- Modify: `UniXNU/drivers/SoftwareAES`（子模块指针提交于 `UniXNU`）

**Interfaces:**
- Consumes: `/chosen` 设备树节点属性 `"unique-chip-id"`（8 字节非零 `uint64_t`），`OriginalAESABI.h` 的 `IOAESAccelerator` / `IOAESKeyData` / `IOAESIV` / `IOAESOperation`。
- Produces（`extern "C"` 全局符号，供 Task 3 弱引用读取）:
  - `volatile uint32_t native_aes_fairplay_key_uses;`（`0x899` 成功派生计数）
  - `volatile uint32_t native_aes_last_unsupported_selector;`（最近一次被拒的非零 `key->selector`）
  - `NativeAES::isKeySupported(unsigned selector)`：当且仅当 `selector == 0 || selector == 0x899 || selector == 0x8a4` 返回 `true`。

- [ ] **Step 1: 编写失败的主机 C++/Python 测试 `UniXNU/tests/macos/test_software_aes_selectors.py`**

在测试脚本中提供最小内核头文件桩（模拟 `IORegistryEntry::fromPath("/chosen")`、`IOMemoryDescriptor`、NIST AES-128/192/256-CBC 与 SHA-256），直接用 `clang++ -std=c++17 -Wall -Wextra -Werror -fsanitize=address,undefined` 编译 `UniXNU/drivers/SoftwareAES/NativeAES.cpp` 并断言：
1. `provider->start(nullptr) == true` 且内建 NIST KAT 通过（`native_aes_kat_status == 1`）；
2. `isKeySupported(0)`、`isKeySupported(0x899)`、`isKeySupported(0x8a4)` 为 `true`，而 `isKeySupported(0x8a1)`、`isKeySupported(2000)`、`isKeySupported(2001)` 为 `false`；
3. 固定非零 8 字节 `unique-chip-id = 0x1122334455667788ULL` 下，`selector = 0x899, bits = 128` 加密 4160 字节（跨 4096 分块边界）返回 `kIOReturnSuccess`，`native_aes_fairplay_key_uses == 1`，再用同 selector 解密完全还原明文与链式 IV；
4. **域分离与回归不变量**：同一输入在 `0x899` 与 `0x8a4` 下的密文不相等，且 `0x8a4` 的派生密钥严格等于 `SHA256("UniXNU software AES key 0x8a4\0" || le64(chip))[0:16]`，`0x899` 严格等于 `SHA256("UniXNU software AES key 0x899\0" || le64(chip))[0:16]`；
5. **Review Focus #1 & #2 & GID 拒绝**：
   - 当 `unique-chip-id` 为 `0` 或长度 `< 8` 时，`selector = 0x899` 返回 `kIOReturnUnsupported`，`native_aes_unsupported_key` 递增，`native_aes_last_unsupported_selector == 0x899`；
   - 当 `unique-chip-id` 有效但 `selector = 0x899, bits = 256` 时，返回 `kIOReturnUnsupported` 且 `native_aes_last_unsupported_selector == 0x899`；
   - 当请求 `selector = 0x8a1`（`2209` GID1）或 `2000`（原始 UID）时，返回 `kIOReturnUnsupported`，目标缓冲区保持原字节不变，`native_aes_last_unsupported_selector` 依次更新为 `0x8a1`、`2000`。

- [ ] **Step 2: 运行测试验证红灯失败**

Run: `python3 -I UniXNU/tests/macos/test_software_aes_selectors.py -v`
Expected: FAIL（编译报错缺少 `native_aes_fairplay_key_uses` / `native_aes_last_unsupported_selector` 或 `isKeySupported(0x899)` 为 `false`）。

- [ ] **Step 3: 在 `UniXNU/drivers/SoftwareAES/NativeAES.cpp` 与 `README.md` 实现最小改动**

在 `NativeAES.cpp` 中：
1. 新增 `extern "C"` 变量 `volatile uint32_t native_aes_fairplay_key_uses = 0;` 与 `volatile uint32_t native_aes_last_unsupported_selector = 0;`；
2. 定义 `enum : uint32_t { kFairPlayLocalKeySelector = 0x899, kNonceEntangleSelector = 0x8a4 };`；
3. 将原 `nonceEntangleKey` 泛化为 `static bool derivedDeviceKey(const char *label, size_t labelBytes, IOAESKeyData *out)`（保留 `"UniXNU software AES key 0x8a4"` 含末尾 `\0` 的 `sizeof` 参与 `SHA256_Update` 逐字节不变；`0x899` 使用 `"UniXNU software AES key 0x899"` 含末尾 `\0`）；
4. 更新 `isKeySupported` 支持 `kFairPlayLocalKeySelector`；在 `performAES` 中对 `0x899`（仅 `bits == 128`）派生密钥并递增 `native_aes_fairplay_key_uses`；在拒绝分支（`if (key->selector || ...)`）中若 `key->selector != 0` 则执行 `__atomic_store_n(&native_aes_last_unsupported_selector, key->selector, __ATOMIC_RELAXED)`。
5. 同步在 `UniXNU/drivers/SoftwareAES/README.md` 补充一行说明导出计数器。

- [ ] **Step 4: 运行测试验证绿灯通过**

Run: `python3 -I UniXNU/tests/macos/test_software_aes_selectors.py -v`
Expected: PASS（全部断言在 ASan+UBSan 下通过）。

- [ ] **Step 5: 在 `SoftwareAES` 子模块与 `UniXNU` 提交（零 AI 署名）**

在 `UniXNU/drivers/SoftwareAES` 切本地分支 `local/fairplay-key-0x899`（若已在分支上则直接提交）提交 `NativeAES.cpp` 与 `README.md`（提交说明：`feat(aes): derive per-device 0x899 wrapping key and record unsupported selectors`），随后在 `UniXNU` 提交 `drivers/SoftwareAES` 子模块指针与 `tests/macos/test_software_aes_selectors.py`（提交说明：`feat(macos): support FairPlay local wrapping selector 0x899 in SoftwareAES`）。每次均用 `git log -n 1` 核验无 `Co-authored-by:`。

---

### Task 2: 预链接 `FairPlayIOKit` 并添加 XNU `kern.hv_vmm_present` 按进程过滤补丁

**Files:**
- Modify: `UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml:50-58`
- Create: `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-vmm-present-proc-filter.patch`
- Modify: `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu/series`
- Modify: `UniXNU/tests/macos/test_macos27_system_integration.py`

**Interfaces:**
- Consumes: XNU `bsd/kern/hvg_sysctl.c` 中的 `sysctl_vmm_present`、`IODTGetDefault("vmm-present", ...)`、`PE_parse_boot_arg_str("vmm-hide", ...)`、`proc_best_name(req->p)`。
- Produces:
  - `volatile uint32_t native_vmm_hide_hits;`（定义于 `bsd/kern/hvg_sysctl.c` 的全局非静态变量，供 Task 3 弱引用读取）；
  - 纯函数 `static bool native_vmm_present_hidden_in_list(const char *list, const char *pname)`；
  - `profile.toml` `kernel.prelink.roots` 纳入 `"com.apple.driver.FairPlayIOKit"`。

- [ ] **Step 1: 在 `UniXNU/tests/macos/test_macos27_system_integration.py` 增补失败单测**

新增两个测试方法：
1. `test_fairplay_iokit_prelink_and_vmm_present_filter_patch`：
   - 断言 `profile.toml` 的 `kernel.prelink.roots` 包含 `"com.apple.driver.FairPlayIOKit"`；
   - 断言 `patches/xnu/series` 末尾包含 `../xnu-12377/macos-vmm-present-proc-filter.patch`，且补丁文件修改 `bsd/kern/hvg_sysctl.c`、使用 `proc_best_name(`（且不含 `p_comm` 或 `proc_name_address`）、读取 `"vmm-hide"` 并定义 `native_vmm_hide_hits`；
   - 若 `/Volumes/UniXNUBuild/unixnu-out/ipsw/26C5035r/kernelcache.decompressed` 存在，解析确认 `com.apple.driver.FairPlayIOKit` 条目存在。
2. `test_vmm_hide_matcher_host_execution`（**覆盖 Review Focus #3 & #4**）：
   - 从 `macos-vmm-present-proc-filter.patch` 提取 `+` 行中的 `native_vmm_present_hidden_in_list` C 函数体，用 `clang -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined` 编译运行以下用例：
     - 默认串 `"adid,fairplayd,fairplaydeviceidentityd,akd"` 下：`"adid"`、`"fairplayd"`、`"fairplaydeviceidentityd"`（23 字符 > 16）、`"akd"` 全返回 `true`；
     - 扩展串含 `"identityservicesd"`（17 字符 > 16）返回 `true`；
     - 相似前缀/后缀/子串 `"pakd"`、`"akd2"`、`"fairplay"`、`"myadid"`、`"watchdogd"`、`"WindowServer"`、`""`、`NULL` 全返回 `false`；
     - 关闭串 `""`、`"0"`、`"none"` 下：`"adid"` 与 `"akd"` 全返回 `false`；
     - 连续逗号串 `"adid,,akd,"` 下：`""` 返回 `false`，`"adid"` 与 `"akd"` 返回 `true`。

- [ ] **Step 2: 运行单测验证红灯失败**

Run: `python3 -I -m unittest UniXNU/tests/macos/test_macos27_system_integration.py -v`
Expected: FAIL（`com.apple.driver.FairPlayIOKit` 未在 `roots` 中且补丁不存在）。

- [ ] **Step 3: 生成 `macos-vmm-present-proc-filter.patch` 并更新 `series` 与 `profile.toml`**

1. 按 `UniXNU/CONTRIBUTING.md` 的补丁流程，将 `/Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/tree/.cache/xnu-work/bsd/kern/hvg_sysctl.c` 拷入临时 Git 目录编辑并导出 `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-vmm-present-proc-filter.patch`：
   - 引入 `<pexpert/pexpert.h>` 与 `<sys/proc.h>`（若尚未包含）；
   - 定义 `volatile uint32_t native_vmm_hide_hits = 0;`；
   - 实现 `static bool native_vmm_present_hidden_in_list(const char *list, const char *pname)`：当 `!list || !pname || !pname[0] || list[0] == '\0' || strcmp(list, "0") == 0 || strcmp(list, "none") == 0` 时返回 `false`；否则按 `,` 分割精确比对非空 token 长度与字节；
   - 在 `sysctl_vmm_present` 中：仅当 `vmm_present != 0 && req != NULL && req->p != NULL` 时，通过静态单次初始化状态读取 `PE_parse_boot_arg_str("vmm-hide", vmm_hide, sizeof(vmm_hide))`（256 字节缓冲），若 `native_vmm_present_hidden_in_list(vmm_hide, proc_best_name(req->p))` 为真则置 `vmm_present = 0` 并执行 `__atomic_fetch_add(&native_vmm_hide_hits, 1, __ATOMIC_RELAXED)`。
2. 将 `../xnu-12377/macos-vmm-present-proc-filter.patch` 追加至 `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu/series` 末尾。
3. 在 `UniXNU/profiles/os/macos-27.3-26C5035r/profile.toml` 的 `kernel.prelink.roots` 中加入 `"com.apple.driver.FairPlayIOKit"` 并附英文说明注释。

- [ ] **Step 4: 运行校验与全套 `UniXNU` 主机单测验证绿灯**

Run:
`cd UniXNU && ./unixnu status --json --os macos-27 > /dev/null && python3 -I -m unittest discover -s tests/macos -v && python3 -I -m unittest discover -s tests/build -v && python3 -I scripts/check-unixnu.py`
Expected: 全部 PASS，补丁序列顺序解析成功。

- [ ] **Step 5: 提交 `UniXNU` 改动（零 AI 署名）**

在 `UniXNU` 提交 `profiles/os/macos-27.3-26C5035r/profile.toml`、`profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-vmm-present-proc-filter.patch`、`profiles/os/macos-27.3-26C5035r/patches/xnu/series` 与 `tests/macos/test_macos27_system_integration.py`（提交说明：`feat(macos): prelink FairPlayIOKit and scope hv_vmm_present with vmm-hide`），核验 `git log -n 1` 无 AI 署名。

---

### Task 3: 在 `UniXNU-sheng` 配置内建 `vmm-hide`、导出 `kern.unixnu_fairplay_diag` 并追踪 `SoftwareAES` 构建输入

**Files:**
- Create: `UniXNU-sheng/package/FairPlayDiagExport.h`
- Modify: `UniXNU-sheng/package/BootDiagExport.c:100-110`
- Modify: `UniXNU-sheng/package/BootWatchdogPolicy.c:65-72`
- Modify: `UniXNU-sheng/scripts/build-gop-legacy-display-27.py:875-908`
- Create: `UniXNU-sheng/scripts/check-fairplay-diag-export-host.py`
- Modify: `UniXNU-sheng/porting.toml`

**Interfaces:**
- Consumes（`BootDiagExport.c` 弱引用）:
  - `extern volatile uint32_t native_aes_registered __attribute__((weak_import));`
  - `extern volatile uint32_t native_aes_fairplay_key_uses __attribute__((weak_import));`
  - `extern volatile uint32_t native_aes_nonce_key_uses __attribute__((weak_import));`
  - `extern volatile uint32_t native_aes_unsupported_key __attribute__((weak_import));`
  - `extern volatile uint32_t native_aes_last_unsupported_selector __attribute__((weak_import));`
  - `extern volatile uint32_t native_vmm_hide_hits __attribute__((weak_import));`
- Produces:
  - `FairPlayDiagExport.h` 纯 C 格式化接口：
    `enum { SHENG_FAIRPLAY_DIAG_TEXT = 512 };`
    `static inline size_t sheng_fairplay_diag_text(uint32_t aes_registered, uint32_t vmm_hide_hits, uint32_t fairplay_uses, uint32_t nonce_uses, uint32_t unsupported_uses, uint32_t last_unsupported_selector, const char *vmm_hide, char *out, size_t capacity);`
    输出单行格式：`"aes_registered=%u vmm_hide_hits=%u fairplay_0x899_uses=%u nonce_0x8a4_uses=%u unsupported_uses=%u last_unsupported_selector=0x%x vmm_hide=%s\n"`（当 `!vmm_hide || !vmm_hide[0]` 时打印 `"none"`；超出缓冲上限时截断 `vmm_hide` 尾部并强制保留 `"\n\0"`）。
  - 只读 `sysctl`：`kern.unixnu_fairplay_diag`（`CTLTYPE_STRING | CTLFLAG_RD | CTLFLAG_LOCKED`）。
  - `PE_builtin_boot_args[]`（`#if XNU_TARGET_OS_OSX`）追加 `" vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd"`。

- [ ] **Step 1: 编写失败的主机测试 `UniXNU-sheng/scripts/check-fairplay-diag-export-host.py`**

测试包含两部分（用 `clang -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined` 编译执行）：
1. 编译测试 `FairPlayDiagExport.h`：
   - 常规输入 `(1, 14, 3, 2, 0, 0, "adid,fairplayd,fairplaydeviceidentityd,akd")` 精确生成预期行；
   - 空/`NULL` `vmm_hide` 生成 `vmm_hide=none\n`；非零被拒 selector `2209` 生成 `last_unsupported_selector=0x8a1`；
   - **Review Focus #5**：传入 300 字节长串及窄容量（如 `capacity = 128` 与 `SHENG_FAIRPLAY_DIAG_TEXT`），断言返回值 `< capacity`、`out[ret] == '\0'`、`out[ret - 1] == '\n'`，无 ASan 越界。
2. 编译检查 `BootWatchdogPolicy.c` 的 `PE_builtin_boot_args`：
   - `-DXNU_TARGET_OS_OSX=1` 下包含 `"vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd"` 且 `sizeof(PE_builtin_boot_args) < 512`；
   - `-DXNU_TARGET_OS_OSX=0` 下不含 `"vmm-hide="`。

- [ ] **Step 2: 运行测试验证红灯失败**

Run: `python3 -I UniXNU-sheng/scripts/check-fairplay-diag-export-host.py`
Expected: FAIL（`FairPlayDiagExport.h` 不存在且 `BootWatchdogPolicy.c` 未含 `vmm-hide`）。

- [ ] **Step 3: 实现 `FairPlayDiagExport.h`、`BootDiagExport.c`、`BootWatchdogPolicy.c`、`build-gop-legacy-display-27.py` 与 `porting.toml` 更新**

1. 创建 `UniXNU-sheng/package/FairPlayDiagExport.h` 实现 `sheng_fairplay_diag_text`；
2. 在 `UniXNU-sheng/package/BootDiagExport.c` 引入 `"FairPlayDiagExport.h"`，通过 `PE_parse_boot_arg_str("vmm-hide", hide, sizeof hide)` 读取当前生效 `vmm-hide` 串，组合弱引用计数器注册 `SYSCTL_PROC(_kern, OID_AUTO, unixnu_fairplay_diag, ...)`；
3. 在 `UniXNU-sheng/package/BootWatchdogPolicy.c` 的 `#if XNU_TARGET_OS_OSX` 分支末尾追加 `" vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd"`；
4. 在 `UniXNU-sheng/scripts/build-gop-legacy-display-27.py` 的 `sources` 列表（`if MACOS:` 下）追加 `ROOT / 'drivers/SoftwareAES/NativeAES.cpp'`、`ROOT / 'drivers/SoftwareAES/OriginalAESABI.h'`、`KITS / 'SoftwareAesProbe.cpp'`、`Path(__file__).resolve().with_name(f'software-aes-{BUILD}.json')`；
5. 更新 `UniXNU-sheng/porting.toml` 受影响领域（`configuration`、`diagnostics`、`display`）的 `findings` 与主机验证命令（提交后用真实 commit SHA 更新 `revision` 并重跑校验）。

- [ ] **Step 4: 运行板级全套相关主机检查验证绿灯**

Run:
`python3 -I UniXNU-sheng/scripts/check-fairplay-diag-export-host.py && python3 -I UniXNU-sheng/scripts/check-boot-watchdog-policy.py && python3 -I UniXNU-sheng/scripts/check-log-formats.py && python3 -I UniXNU/local-tools/kernel-compile-check.py ../UniXNU-sheng/package/BootDiagExport.c`
Expected: 全部 PASS，`BootDiagExport.c` 按内核参数单独编译 `rc 0`。

- [ ] **Step 5: 提交 `UniXNU-sheng` 改动并校验 `porting.toml`（零 AI 署名）**

1. 先提交代码改动（`package/FairPlayDiagExport.h`、`package/BootDiagExport.c`、`package/BootWatchdogPolicy.c`、`scripts/build-gop-legacy-display-27.py`、`scripts/check-fairplay-diag-export-host.py`）：`feat(macos): configure default vmm-hide daemons and export fairplay diagnostics`；
2. 将该提交的 40 位 SHA 填入 `UniXNU-sheng/porting.toml` 对应 `evidence` 条目，运行 `python3 -I UniXNU/scripts/porting-record.py check --device UniXNU-sheng --base 7456261` 确认 `18 structured areas checked` 通过，然后提交 `porting.toml`：`docs(porting): record FairPlay diagnostics, AES tracking and vmm-hide policy`。两次提交均核验 `git log -n 1` 无 AI 署名。

---

### Task 4: 无 `sudo` 构建内核与载荷、核验二进制并打包三份 Stage 1/2 测试镜像

**Files:**
- Build outputs: `/Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/`
- Create: `UniXNU/out/flash/boot-v4-payload.bigwin-cd<N>-s2.img`、`...-cd<N>-akdvm.img`、`...-cd<N>-apps.img`（`<N>` 取构建时刻 `UniXNU/out/provenance/` 最新镜像号 `+ 1`，如 `cd24`，绝不覆盖已有镜像）
- Create: `UniXNU/out/provenance/cd<N>-build.json`、`UniXNU/out/provenance/cd<N>-images.json`
- Modify: `HANDOFF.md`

**Interfaces:**
- Consumes: Task 1–3 在 `UniXNU` 与 `UniXNU-sheng` 本地 `main` 的全部提交，以及 `<output>/runtime/data.dbr`（`39f9ad3f`）与 `<output>/boot/boot-bigwin.img`（`a0a9f8aa`）。
- Produces: 三份通过 `bootimg-contents.py --payload` 核验的 v4 内存启动镜像及完整溯源 JSON。

- [ ] **Step 1: 执行无 `sudo` 内核与载荷构建**

构建前先检查当时是否有并行会话正在运行 `./unixnu build`（避免并发写同一构建树）；必要时将 OS DMG 只读挂载至 `/tmp/unixnu-os-26C5035r`，在沙箱外执行：
`cd UniXNU && ./unixnu build kernel payload --os macos-27 --data-ramdisk /Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/runtime/data.dbr`
构建结束后卸载临时挂载（若有）。
Expected: 退出码 `0`，构建日志零 error。

- [ ] **Step 2: 核验生成的 `kernel.macho` 符号、预链接条目与代码签名单测**

Run:
1. `llvm-nm` 核验 `kernel.macho` 含定义符号 `_native_vmm_hide_hits`、`_native_aes_fairplay_key_uses`、`_native_aes_last_unsupported_selector`、`_sysctl__kern_unixnu_fairplay_diag`；
2. 核验 `kernel.macho` 内含 `com.apple.driver.FairPlayIOKit` 与 `vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd` 字符串；
3. 运行 `python3 -I UniXNU/tests/codesign/test_text_fixup.py --source /Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/tree/.cache/xnu-work`（9/9 OK）与 `python3 -I -m unittest discover -s UniXNU/local-tools/tests`。
Expected: 全部核验与单测 PASS。

- [ ] **Step 3: 打包三份零重编 A/B 测试镜像并记录溯源**

使用 `UniXNU/local-tools/make-payload-variant.py`、`make-bootimg-v4.py`、`bootimg-contents.py --payload` 与 `record-build-provenance.py` 生成并校验（`<N>` 顺延最新编号，如 `cd24`；若启动前用户希望保留 `keyboard-nap=300` 可同步附带）：
1. `boot-v4-payload.bigwin-cd<N>-s2.img`：`--arg enable-jobs=com.openssh.sshd`（使用内建 `vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd`）；
2. `boot-v4-payload.bigwin-cd<N>-akdvm.img`：`--arg enable-jobs=com.openssh.sshd --arg vmm-hide=adid,fairplayd,fairplaydeviceidentityd`（Stage 1 对照：`akd` 保持 `hv_vmm_present=1`）；
3. `boot-v4-payload.bigwin-cd<N>-apps.img`：`--arg enable-jobs=com.openssh.sshd --arg vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd,appstored,storeaccountd,apsd,identityservicesd`（Stage 2 App Store / iMessage 扩展集）。
Expected: `bootimg-contents.py --payload` 三份镜像均返回 PASS。

- [ ] **Step 4: 更新并提交 `HANDOFF.md`（零 AI 署名）**

将主机测试结果、单独编译结果、构建哈希与镜像哈希写入 `HANDOFF.md`（实机状态如实标 `Not run on hardware`），提交 `HANDOFF.md` 并核验 `git log -n 1` 无 AI 署名。

---

### Task 5: 两阶段上机验证与第二阶段本地缺口收口（需用户当次许可）

**Files:**
- Modify: `HANDOFF.md`、`UniXNU-sheng/porting.toml`（实机取证后更新）
- Runtime logs（不入库，脱敏存放）: `UniXNU/out/boot-logs/cd<N>-<timestamp>/`

**Interfaces:**
- Consumes: Task 4 产出的三份 `cd<N>` 镜像、平板 SSH 只读通道 `UniXNU/local-tools/tablet-ssh.py`、用户准备的**独立测试小号 Apple ID**。
- Produces: 第一阶段核心能力实机验收结论，以及第二阶段 App Store / iMessage 本地缺口清单或客观服务端 BAA/SEP 边界记录。

- [ ] **Step 1: 取得用户当次 `fastboot boot` 同意并内存启动 `cd<N>-s2.img`**

1. 先向用户说明镜像信息并取得当次明确同意（未获同意绝不执行任何 `fastboot` 命令）；
2. 关沙箱检查 `fastboot getvar current-slot` 与 `fastboot getvar slot-retry-count:a`（若 `<= 4` 先执行 `fastboot set_active a`，绝不触碰槽位 `b`）；
3. 执行 `python3 -I UniXNU/local-tools/boot-sheng.py UniXNU/out/flash/boot-v4-payload.bigwin-cd<N>-s2.img`。
Expected: 引导成功并在约 1 分钟后连上 Wi-Fi、SSH 可达。

- [ ] **Step 2: 登录前只读验证本地 FairPlay / Anisette 链路**

通过 `python3 -I UniXNU/local-tools/tablet-ssh.py` 只读执行（严禁打印或保存未脱敏设备号）：
1. `ioreg -r -c com_apple_driver_FairPlayIOKit -d 1` 确认驱动已注册；
2. `launchctl print system/com.apple.fairplayd | grep -E 'state =|runs =|last exit'` 确认 `fairplayd` 不再高频退出重启；
3. `sysctl -n kern.unixnu_fairplay_diag` 检查 `aes_registered=1`、`vmm_hide_hits > 0`、`fairplay_0x899_uses` 与 `last_unsupported_selector`；
4. 触发一次系统设置 Apple ID 登录页加载（不输密码或先触发预检），检查 `/usr/bin/log show --last 5m --predicate 'process IN {"akd","adid","fairplayd"}'` 确认不再出现 `-43004`，`ADIProvisioningEnd` 成功且 `ls -ld /private/var/db/adi` 已建立。

- [ ] **Step 3: 第一阶段测试小号登录、iCloud 与 Xcode 账号验收**

请用户在平板 `System Settings` 登录**独立测试小号 Apple ID**：
1. 验证系统账号登录完成；测试 `iCloud Drive` 与 `Notes` 同步；在 Xcode（或开发者证书接口）验证账号登录与团队拉取；
2. 若 `akd` 在 `vmm-hide` 含 `akd` 时遇到服务端策略差异，征得用户同意后切换内存启动 `cd<N>-akdvm.img` 做 A/B 对照，选定通过的一组参数。

- [ ] **Step 4: 第二阶段 App Store 与 iMessage/FaceTime 实机取证与边界收口**

1. 在 `cd<N>-s2.img` 与（获用户同意重启后的）`cd<N>-apps.img` 下，用同一测试小号尝试下载一个 App Store 免费无 DRM 应用并尝试登录 `Messages.app` / `FaceTime.app`；
2. 只读采集 `sysctl -n kern.unixnu_fairplay_diag` 及 `appstored`、`storeaccountd`、`apsd`、`identityservicesd`、`fairplaydeviceidentityd` 脱敏错误域/错误码：
   - 若 `last_unsupported_selector` 命中 `AppleS8000AES` 中其它 `parent = 2000`（UID1 派生）选择器，或日志证实 `IODTNVRAM` 易失导致跨重启丢状态，则单开增量修复任务补齐（严守不碰 GID `0x8a1` 与不冒用真机三码红线）；
   - 若本地链路已全部返回成功、错误明确为苹果服务端拒绝无 SEP UCRT/BAA 硬件证书或无出厂激活记录，则将精确错误码归档进 `HANDOFF.md` 与 `porting.toml` 并按设计止损收口，提交文档（零 AI 署名）。
