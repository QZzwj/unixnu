# WPA1 / WPA2-Mixed（TKIP）与 WPA3-SAE Wi-Fi 协议支持（方案 A）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为小米平板 6S Pro（`sheng`）上的 UniXNU Wi-Fi 协议栈（`Ath12kWifi` + `UniXNU-sheng`）补齐 WPA/WPA2-Personal 混合模式（`TKIP` 组播 + `CCMP` 单播）、纯 WPA1-Personal（`TKIP`/`CCMP`）以及 WPA2/WPA3-Transition 与纯 WPA3-SAE（NIST P-256/P-384/P-521，H&P + H2E，802.11w PMF）完整支持，消除混合模式路由 `-3903` 拒连问题，保持零外部库依赖与上游认证状态机零修改。

**Architecture:** 在 `Ath12kWifi/userspace/nw_crypto_ec.c` 基于内置 `src/tls/libtommath.c` 自闭环实现 `sae.c` / `dragonfly.c` 所需的 21 个 `crypto_bignum_*` 与 23 个 `crypto_ec_*` 原语（含雅可比射影坐标标量乘与通用扩展欧几里得模逆）；扩展 `nw_control.h` 与 `nw_cfg80211_control.c` 支持 `NL80211_AUTHTYPE_SAE`（含 `NW_CONTROL_ATTR_AUTH_DATA`）、`WLAN_AKM_SUITE_SAE` 及 `NW_CONTROL_ATTR_WPA_VERSIONS`（`1 | 2 | 4`）；在 `supplicant.config`、`prepare-supplicant.py`、`nw_supplicant_frontend.c` 与 `driver_sheng.c` 开启 TKIP、WPA1、SAE（`sae_pwe = 2`）及 SAE 错密即时上报；在 `UniXNU-sheng/package/WifiScan.h` 增补能力位 `{1, 13, 48, 49, 75, 76}`（WEP `bit 0` 保持 `0`）。

**Tech Stack:** C11（`Ath12kWifi` 用户态/内核桥接与 `WifiScan.h`）、Python 3.11+ 标准库（构建脚本与 ASan+UBSan 测试驱动）、TOML（`porting.toml`）。

**Spec:** [`docs/superpowers/specs/2026-11-24-wifi-wpa1-tkip-sae-design.md`](../specs/2026-11-24-wifi-wpa1-tkip-sae-design.md)

## Global Constraints

- **上游认证代码零修改硬约束**：严禁改动 `sae.c`、`dragonfly.c`、`wpa.c`、`sme.c`；`out/wpa-src/native-adapter.json` 与 `out/wpa-{host,macos,ios}/report.json` 中 `"authentication_algorithms_modified"` 必须保持 `false`。
- **零外部加密库依赖**：`nw_crypto_ec.c` 只能依赖 `wpa_supplicant` 内置头与 `src/tls/libtommath.c`（所有 `mp_*` 为 `static`，零全局符号污染），确保 `host`、`macos`、`ios` 三目标单命令编译通过。
- **TKIP Michael MIC 方向契约**：`wpa_supplicant` 在调用 `driver->set_key` 前已输出 `[16B TK | 8B STA-TX MIC | 8B STA-RX MIC]`，`driver_sheng.c` 必须原样透传 32 字节，严禁二次翻转。
- **WEP 明确排除**：`WifiScan.h` 的 `bit 0` 必须保持 `0`，不启用 `CONFIG_WEP` 或 `NL80211_AUTHTYPE_SHARED_KEY`。
- **安全与仓库规范**：绝不打印密钥或口令内容；绝不暂存 `UniXNU-sheng/scripts/policies/macos-27.3-26C5035r/` 下 9 个本机策略文件；提交用用户身份、英文 `type(scope): subject`、逐个列文件、不 `--amend`、**零 AI 署名**；未经用户当次明确同意绝不执行 `fastboot`。

## Review Focus

1. **`crypto_bignum_to_bin` 对 `0` 值与 P-521 66 字节前导零填充、以及奇合数模逆**：P-521 阶与素数位宽为 `521 bits`（`66` 字节，首字节范围 `0x00..0x01`），序列化点坐标与标量时 `padlen = 66` 必须精确前补 `0x00`；`dragonfly_get_random_qr_qnr` 与雅可比转仿射均依赖 `crypto_bignum_inverse`，必须同时覆盖素数模数、奇合数模数及不互素返回 `-1`（在 Task 1 单测钉死）。
2. **雅可比坐标边缘点（`O + P`、`P + O`、`P + P` 倍点、`P + (-P) = O`、`q * G = O`、链外点拒绝）**：若 `crypto_ec_point_add` 未显式分流 `x1 == x2` 的倍点与互逆点，将产生 `0/0` 退化；且 `crypto_ec_point_mul` / `add` 必须在入口拒绝不在曲线上的非无穷远点（在 Task 1 单测钉死）。
3. **`wpa_supplicant` Group 20 / Group 21 与 DH 组链接依赖 `NEED_MODEXP=y`、`NEED_SHA384=y`、`NEED_SHA512=y`**：仅设 `CONFIG_SAE=y` 会因 `dh_groups.o` 引用 `crypto_dh_init`/`crypto_dh_derive_secret` 链接失败，且不会编译 `sha384*.o` / `sha512*.o`；同时 `tools/test-supplicant.py` 不能残留 `-DCONFIG_NO_TKIP` 或漏传 `-DCONFIG_SAE` 导致 `struct wpa_supplicant` ABI 错位（在 Task 1 & Task 3 实测钉死）。
4. **`arm64e` 下 `libtommath.c` 28-bit `DIGIT_BIT` 截断与 `forced_memzero` 清零**：`crypto_bignum_init_uint` 必须用 `WPA_PUT_BE32` + `mp_read_unsigned_bin`（测试 `0xdeadbeefU`），`crypto_bignum_deinit` 在 `clear` 时必须对 `mp->alloc * sizeof(mp_digit)` 调 `forced_memzero`（在 Task 1 钉死）。
5. **SAE 错密的两种对端响应路径与 64 字符口令兼容**：无论 AP 在 Confirm 阶段返回 `WLAN_STATUS_CHALLENGE_FAIL (15)` 还是返回 `status=0` 但携带不匹配的 Confirm 令牌（仅在 `SAE_CONFIRMED` 且匹配 `pending_bssid` 时判定），都必须立即发出 `NW_CONTROL_REPORT_RESULT (NW_CONTROL_AUTH_FAILED)`；64 位十六进制输入同时写入 `psk` 与 `sae_password`（在 Task 3 钉死）。
6. **64 位控制属性位图、开放网络 `wpa_versions == 0` 与 `porting.toml` 双分区归属**：新增属性后 `NW_CONTROL_ATTR_COUNT <= 64`；`package/tests/wifi_scan_host.c` 属于 `porting.toml` 的 `diagnostics` 分区而 `WifiScan.h` / `Ath12kWifi` 属于 `network` 分区，两处都必须同步更新（在 Task 2 & Task 4 钉死）。

---

### Task 1: 在 `Ath12kWifi` TDD 实现自闭环 `userspace/nw_crypto_ec.c` 并验证 P-256/P-384/P-521 与真实 SAE 握手

**Files:**
- Create: `UniXNU-sheng/drivers/Ath12kWifi/userspace/nw_crypto_ec.c`
- Create: `UniXNU-sheng/drivers/Ath12kWifi/tests/ec_sae_test.c`
- Create: `UniXNU-sheng/drivers/Ath12kWifi/tools/test-ec-sae.py`

- [ ] **Step 1: 切回 `Ath12kWifi` 本地 `main` 分支并编写失败的 `ec_sae_test.c` + `test-ec-sae.py`**
  - `git -C UniXNU-sheng/drivers/Ath12kWifi checkout main`（位于 `84e02e0`）。
  - 创建 `tools/test-ec-sae.py`：使用 `clang -O1 -g -Wall -Wextra -Werror -fsanitize=address,undefined` 编译链接 `tests/ec_sae_test.c`、`userspace/nw_crypto_ec.c` 及 `out/wpa-src/src/` 下真实 `common/sae.c`、`common/dragonfly.c`、`common/ieee802_11_common.c`、`crypto/{crypto_internal.c,dh_groups.c,sha256*.c,sha384*.c,sha512*.c,aes-*.c,random.c}`、`utils/{common.c,os_unix.c,wpabuf.c,wpa_debug.c}`。
  - 在 `tests/ec_sae_test.c` 覆盖：
    1. 全部 21 个 `crypto_bignum_*` 函数（含 `0` 值 `to_bin`、`padlen` 补零与溢出返回 `-1`、素数与奇合数 `inverse`、非互素返回 `-1`、`legendre` `1/-1/0`、`rshift`、`sqrmod`、`exptmod`）；
    2. Groups `19, 20, 21` 全部 23 个 `crypto_ec_*` 函数（含 P-521 `prime_len == 66` & `prime_len_bits == 521`、基点在曲线上、`q * G == infinity`、`(q - 1) * G == -G`、`G + (-G) == infinity`、`G + G == 2 * G`、`2*G + 3*G == 5*G`、`to_bin`/`from_bin` 66B 往返、篡改坐标 `is_on_curve == 0` 且 `mul`/`add` 返回 `-1`、不支持的 Group `18`/`99` 返回 `NULL`）；
    3. 调用真实 `sae_set_group` / `sae_prepare_commit` / `sae_derive_pt` / `sae_prepare_commit_pt` / `sae_write_commit` / `sae_parse_commit` / `sae_process_commit` / `sae_write_confirm` / `sae_check_confirm`，对 **Groups 19, 20, 21** 全量跑通 **H&P** 与 **H2E** 双端握手，断言 STA 与 AP 的 `pmk`（32B）与 `pmkid`（16B）逐字节一致，且错密或篡改 Confirm 均被 `sae_check_confirm` 拒绝。

- [ ] **Step 2: 运行 `python3 tools/test-ec-sae.py` 确认红灯失败**

- [ ] **Step 3: 实现 `userspace/nw_crypto_ec.c`**
  - 基于 `#include "tls/libtommath.c"` 实现 21 个 `crypto_bignum_*` 与 23 个 `crypto_ec_*`（FIPS 186-4 P-256 / P-384 / P-521 常量表、雅可比射影坐标运算、扩展欧几里得模逆、无偏拒绝采样随机数）。

- [ ] **Step 4: 运行 `python3 tools/test-ec-sae.py` 确认 ASan+UBSan 全绿，并提交到 `Ath12kWifi` `main`**
  - Commit: `feat(crypto): implement NIST P-256/P-384/P-521 EC and bignum primitives for SAE`（零 AI 署名）。

---

### Task 2: 在 `Ath12kWifi` TDD 扩展 `nw_control.h` 与 `nw_cfg80211_control.c`

**Files:**
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/include/nw_control.h`
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/src/nw_cfg80211_control.c`
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/tests/cfg80211_control_test.c`

- [ ] **Step 1: 在 `tests/cfg80211_control_test.c` 增补 SAE 认证、WPA 版本与 TKIP 密钥失败单测**
  - 在测试 `wiphy.cipher_suites` 加入 `WLAN_CIPHER_SUITE_TKIP`；
  - 测试 `NW_CONTROL_AUTHENTICATE`：`NL80211_AUTHTYPE_SAE (4)` + `NW_CONTROL_ATTR_AUTH_DATA` 正确透传到 `cfg80211_mlme_auth`（断言 `request->auth_type == NL80211_AUTHTYPE_SAE` 及 `auth_data_len` / 内容一致），缺失或 `< 4` 字节的 `AUTH_DATA` 返回 `NW_CONTROL_INVALID`；
  - 测试 `NW_CONTROL_ASSOCIATE`：`WLAN_AKM_SUITE_SAE` + `NW_CONTROL_ATTR_WPA_VERSIONS = NL80211_WPA_VERSION_3` + `MFP = 1`、`NL80211_WPA_VERSION_1` + `WLAN_CIPHER_SUITE_TKIP`、开放网络 `wpa_versions = 0`、以及省略 `NW_CONTROL_ATTR_WPA_VERSIONS` 时默认 `NL80211_WPA_VERSION_2`；
  - 测试 `NW_CONTROL_SET_KEY`：`WLAN_CIPHER_SUITE_TKIP` 32B 密钥通过、16B 密钥返回 `NW_CONTROL_INVALID`。

- [ ] **Step 2: 运行 `python3 tools/test-cfg80211-control.py` 确认红灯失败**

- [ ] **Step 3: 修改 `include/nw_control.h` 与 `src/nw_cfg80211_control.c`**
  - 新增 `NW_CONTROL_ATTR_AUTH_DATA`、`NW_CONTROL_ATTR_WPA_VERSIONS` 及 64 位上限静态断言；
  - 扩展 `authenticate()` 与 `associate()`。

- [ ] **Step 4: 运行 `tools/test-cfg80211-control.py` 及全部 `tools/test-control*.py` 确认绿灯并提交**
  - Commit: `feat(control): support SAE authentication payloads, WPA versions and TKIP keys`（零 AI 署名）。

---

### Task 3: 在 `Ath12kWifi` 开启 TKIP / WPA1 / SAE 并跑通离线 AP 端到端矩阵与三目标构建

**Files:**
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/userspace/supplicant.config`
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/tools/prepare-supplicant.py`
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/userspace/nw_supplicant_frontend.h`
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/userspace/nw_supplicant_frontend.c`
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/userspace/driver_sheng.c`
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/tools/test-supplicant.py`
- Modify: `UniXNU-sheng/drivers/Ath12kWifi/tests/supplicant_test.c`

- [ ] **Step 1: 扩展 `tools/test-supplicant.py` 与 `tests/supplicant_test.c` 覆盖全协议矩阵并确认红灯**
  - 在 `test-supplicant.py` 更新宏与测试模式列表：`("wpa2", "wpa2-mixed-tkip", "wpa1-tkip", "wpa3-sae", "wpa3-transition", "open", "wrong", "wrong-sae", "scan")`。
  - 在 `supplicant_test.c` 新增对应离线 AP 流程断言（含混合模式 16B CCMP PTK + 32B TKIP GTK 及 Michael MIC RX/TX 翻转字节核验、WPA1 Microsoft IE + 64-hex PMK + HMAC-MD5/RC4 四次握手、WPA3-SAE H2E 真实双端 Commit/Confirm + AES-CMAC SHA256 四次握手 + IGTK 安装、WPA2/WPA3 Transition 自动优选 SAE+MFP、SAE 错密立即收到 `NW_CONTROL_AUTH_FAILED`）。

- [ ] **Step 2: 实现 `supplicant.config`、`prepare-supplicant.py`、`nw_supplicant_frontend.{h,c}` 与 `driver_sheng.c`**
  - 移除 `CONFIG_NO_TKIP=y`，开启 `CONFIG_SAE=y`、`NEED_MODEXP=y`、`NEED_SHA384=y`、`NEED_SHA512=y`；
  - 在 `prepare-supplicant.py` 挂载 `nw_crypto_ec.c` 与 `notify.c` `wpas_notify_sae_password_mismatch` 通知转发；
  - 在 `nw_supplicant_frontend.c` 设 `SET sae_pwe 2`、配置 `WPA RSN` / `CCMP TKIP` / `SAE` 套件组合（64-hex 同时设 `psk` 与 `sae_password`），并提供 `nw_supplicant_sae_confirm_pending` / `nw_supplicant_sae_confirm_check` 供 `driver_sheng.c` 在本地 SAE Confirm 校验失败时触发 `WRONG_KEY`；
  - 在 `driver_sheng.c` 补齐 `WPA_DRIVER_FLAGS_SAE`、TKIP/WPA1/SAE 能力位、`sheng_authenticate` SAE 支持（仅非空 `auth_data` 时编码 TLV）、`sheng_associate` `NW_CONTROL_ATTR_WPA_VERSIONS`、`sheng_set_key` `WPA_ALG_TKIP` 透传。

- [ ] **Step 3: 运行 `Ath12kWifi` 全套单测与 `host` / `macos` / `ios` 三目标构建并提交**
  - Run: 全部 `tools/test-*.py` + `build-supplicant.py --target host` / `macos` / `ios`；核验三份 `report.json` 中 `"authentication_algorithms_modified": false`；
  - Commit: `feat(supplicant): enable WPA1, TKIP and WPA3-SAE in native station backend`（零 AI 署名）。

---

### Task 4: 在 `UniXNU-sheng` 补齐网卡能力位、推进 `Ath12kWifi` 子模块指针并更新 `porting.toml`

**Files:**
- Modify: `UniXNU-sheng/package/WifiScan.h`
- Modify: `UniXNU-sheng/package/tests/wifi_scan_host.c`
- Modify: `UniXNU-sheng/drivers/Ath12kWifi` (submodule pointer)
- Modify: `UniXNU-sheng/porting.toml`

- [ ] **Step 1: 在 `package/tests/wifi_scan_host.c` 编写 16 个能力位与 `WEP == 0` 断言并确认红灯**
  - Run: `python3 -I UniXNU-sheng/scripts/check-wifi-scan-host.py`（预期 FAIL）。

- [ ] **Step 2: 更新 `package/WifiScan.h` 增补 `{1, 13, 48, 49, 75, 76}` 能力位**

- [ ] **Step 3: 运行 `UniXNU-sheng` 全部主机 Wi-Fi 与内核模块检查确认绿灯**
  - Run: `check-wifi-scan-host.py`、`check-wifi-association.py`、`check-wifi-control.py`、`check-wifi-dma.py`、`check-wifi-event.py`、`check-wifi-firmware.py`、`check-wifi-log-export-host.py`、`check-wifi-rx.py`、`check-wifi-scan-policy-host.py`、`check-wifi-scan-result-host.py`、`check-log-formats.py`，以及 `build-ath12k-wifi.py` / `build-wifi-userspace.py` 验证。

- [ ] **Step 4: 提交 `UniXNU-sheng` 功能改动与 `porting.toml` 记录（零 AI 署名）**
  - Commit 1: `feat(wifi): enable WPA1, TKIP and WPA3-SAE across card capabilities and Ath12kWifi`
  - 更新 `porting.toml` 对应分区并通过 `python3 -I UniXNU/scripts/porting-record.py check --device UniXNU-sheng --base 7f12410`；
  - Commit 2: `docs(porting): record WPA1, TKIP and WPA3-SAE Wi-Fi support`
