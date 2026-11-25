# 设计文档：小米平板 6S Pro（sheng）WPA1 / WPA2-Mixed（TKIP）与 WPA3-SAE Wi-Fi 协议支持方案（方案 A）

- 日期：2026-11-24
- 状态：Approved（用户已确认协议范围与零外部依赖方案 A）
- 目标环境：小米平板 6S Pro（`sheng`，SM8550，12 GiB 本机配置），UniXNU `macos-27.3-26C5035r`（同步兼容 `ios-27` 用户态构建）
- 涉及仓库与范围：
  - `UniXNU-sheng/drivers/Ath12kWifi`：
    - 新增：`userspace/nw_crypto_ec.c`、`tests/ec_sae_test.c`、`tools/test-ec-sae.py`
    - 修改：`include/nw_control.h`、`src/nw_cfg80211_control.c`、`userspace/supplicant.config`、`tools/prepare-supplicant.py`、`userspace/nw_supplicant_frontend.c`、`userspace/driver_sheng.c`、`tests/cfg80211_control_test.c`、`tests/supplicant_test.c`、`tools/test-supplicant.py`
  - `UniXNU-sheng`：
    - 修改：`package/WifiScan.h`、`package/tests/wifi_scan_host.c`、`drivers/Ath12kWifi`（子模块指针）、`porting.toml`

---

## 1. 背景与目标（Intent & Why）

在 `cd32-s2` / `cd33-s2` 实机排查中，平板可以正常连接 5 GHz 纯 AES-CCMP 路由器（`security=wpa3-transition, rsn=[mcast=aes_ccm, ucast={aes_ccm}, auths={psk sae}]`，以 `WPA2-PSK` 回退关联），但无法连接 2.4 GHz 常见家用兼容模式路由器（`security=wpa2-personal-mixed, rsn=[mcast=tkip, ucast={aes_ccm tkip}, auths={psk}], wpa=[mcast=tkip, ucast={ccmp tkip}, auths={psk}]`）。实机统一日志定位到 `airportd` / `IO80211` 在下发关联 ioctl 之前即直接报错 **`Error Domain=com.apple.wifi.apple80211API.error Code=-3903`（`kA11Refused / Unsupported capability`）**，根本未进入内核驱动。

进一步核查全链路代码与二进制证实，当前 Wi-Fi 协议栈在三层同时只放行了 Open 与纯 CCMP 的 WPA2-Personal：
1. **macOS `IO80211` 能力位门控（`UniXNU-sheng/package/WifiScan.h`）**：`kCardCaps`（request 12，12 字节位图）未置位 `bit 1`（TKIP）、`bit 13`（WPA1）、`bit 48/49`（802.11w MFP capable/required）与 `bit 75/76`（SAE / WPA3-Personal），导致组播密码为 `TKIP` 的 WPA/WPA2 混合网络、纯 WPA1 网络以及纯 WPA3-SAE 网络全部在用户态被 `-3903` 拦截；同时未置 `bit 75` 时，`IO80211` 无法走 `cipher = 10` 原始口令下发 SAE 密码。
2. **用户态 `wpa_supplicant` 构建与前端配置（`Ath12kWifi/userspace/`）**：`supplicant.config` 显式开启了 `CONFIG_NO_TKIP=y` 且未开启 `CONFIG_SAE=y`；同时因采用 `CONFIG_TLS=internal` + `CONFIG_CRYPTO=internal`（零 OpenSSL/wolfSSL 外部动态库依赖），上游 `crypto_internal.c` 不包含 `sae.c` / `dragonfly.c` 所需的椭圆曲线（`crypto_ec_*`）与通用大数（`crypto_bignum_*`）实现；`nw_supplicant_frontend.c` 亦硬编码了 `proto RSN` 与 `key_mgmt WPA-PSK WPA-PSK-SHA256`。
3. **控制通道与内核 `cfg80211` 桥接（`driver_sheng.c` + `nw_cfg80211_control.c`）**：
   - `driver_sheng.c` 未向 `wpa_supplicant` 宣告 `WPA_DRIVER_CAPA_ENC_TKIP`、`WPA_DRIVER_CAPA_KEY_MGMT_WPA_PSK`、`WPA_DRIVER_CAPA_KEY_MGMT_SAE`、`WPA_DRIVER_FLAGS_SAE`，`sheng_set_key` 拒绝 `WPA_ALG_TKIP`，`sheng_authenticate` 拒绝 `WPA_AUTH_ALG_SAE` 及 `auth_data`；
   - `nw_cfg80211_control.c` 的 `authenticate()` 只接受 `NL80211_AUTHTYPE_OPEN_SYSTEM`，`associate()` 硬编码 `NL80211_WPA_VERSION_2` 且只放行 `WLAN_AKM_SUITE_PSK` / `WLAN_AKM_SUITE_PSK_SHA256`（拒绝 `WLAN_AKM_SUITE_SAE`）。而底层 `mac80211`（`mlme.c:9374-9472`）与 `ath12k`（`mac.c:5839-5843`，`WMI_CIPHER_TKIP` 含 8B TX/RX Michael MIC）本身已完整具备 TKIP 与 SAE 支持。

### 1.1 上游与社区先例核查
开发前已执行跨仓全量检索（`git fetch --all` 后检索 `UniXNU/*`、`CrossDarwin/*`、`rponeawa/*`、`Ath12kWifi` 全部分支与提交历史 `CONFIG_SAE` / `WPA_ALG_TKIP` / `SHENG_WIFI_CAP`，以及 `gh search prs --owner UniXNU` / `rponeawa` 检索 `TKIP`、`SAE`）：**查过，没有现成实现**。

---

## 2. 范围界定（Goals, Non-Goals & Anti-Goals）

### 2.1 目标（Goals）
1. **完整支持 WPA/WPA2-Personal 混合模式（TKIP 组播 + CCMP 单播）**：解决家用路由器默认 `wpa2-personal-mixed`（`mcast=tkip, ucast={ccmp, tkip}`）报 `-3903` 无法连接的问题，优先协商单播 `CCMP` + 组播 `TKIP` 并正确完成 32 字节 TKIP GTK（含 RX/TX Michael MIC 顺序转换）安装与重协商。
2. **完整支持纯 WPA1-Personal（Microsoft OUI `00:50:f2:01`，TKIP 或 CCMP）**：同时兼容 `IO80211` 下发的 32 字节预派生 PMK（`key_cipher == 6` → 64 位十六进制）与 8..63 字节 ASCII 口令（`key_cipher == 10`），支持 `EAPOL_KEY_TYPE_WPA (254)`、`HMAC-MD5 + RC4`（Key Info Version 1）四次握手与组密钥握手。
3. **完整支持纯 WPA3-Personal（SAE）与 WPA2/WPA3-Transition**：
   - 支持 NIST P-256（Group 19）、P-384（Group 20）、P-521（Group 21）三条标准 ECC 曲线；
   - 同时支持 **Hunting-and-Pecking（H&P）** 与 **Hash-to-Element（H2E，`sae_pwe = 2`）** 两种 PWE 派生机制，兼容旧 WPA3 路由与强制 H2E 的现代路由；
   - 在 WPA2/WPA3-Transition 路由上自动优先升级为 `SAE` + `802.11w PMF (AES-128-CMAC BIP)`；
   - SAE 密码错误时（无论 AP 返回 `WLAN_STATUS_CHALLENGE_FAIL` 还是本地 `sae_check_confirm` 校验不通过）立即向内核上报 `NW_CONTROL_AUTH_FAILED` → `NW_RES_BAD_KEY` → `kAssocBadKey (21)`，不拖延至 15 秒超时。
4. **零外部库依赖与审计契约保持不变**：继续使用 `wpa_supplicant` 内置 `libtommath` 单文件原语实现自闭环 `userspace/nw_crypto_ec.c`，不链接 OpenSSL / wolfSSL / 系统私有加密库；保持上游 `sae.c`、`dragonfly.c`、`wpa.c` 等全部认证算法源码零修改（`native-adapter.json` 与 `report.json` 中 `"authentication_algorithms_modified": false`）。

### 2.2 非目标（Non-Goals）
1. **不支持 WEP-40 / WEP-104 与 Shared Key 认证**：WEP 已被 IEEE 802.11 废弃且存在严重安全缺陷，用户已明确排除；`WifiScan.h` 中 `bit 0`（WEP）保持清零，`supplicant.config` 不启用 `CONFIG_WEP`。
2. **不支持 802.1X 企业网（EAP-TLS / PEAP / MSCHAPv2）与 OWE / SAE-PK / Wi-Fi 7 MLO EPPKE**：本次聚焦个人/家用加密协议栈（Open / WPA1-PSK / WPA2-PSK / WPA2-PSK-SHA256 / WPA3-SAE）。

### 2.3 禁区与反目标（Anti-Goals）
1. **严禁修改上游密码学与协议状态机文件**：不得改动 `src/common/sae.c`、`src/common/dragonfly.c`、`src/rsn_supp/wpa.c` 或 `wpa_supplicant/sme.c`；仅允许在 `prepare-supplicant.py` 中注册驱动文件与挂载 `notify.c` / `wpa_supplicant.c` 通知钩子。
2. **严禁在 `driver_sheng.c` 二次翻转 TKIP Michael MIC**：上游 `wpa_supplicant`（`wpa.c` 中 `wpa_supplicant_install_ptk` / `wpa_supplicant_install_gtk`）在调用 `set_key` 前已将 Authenticator 视角的 `[16..23] Tx MIC | [24..31] Rx MIC` 翻转为 Station 视角的 `[16B TK | 8B STA-TX MIC | 8B STA-RX MIC]`，与 `mac80211` 及 `ath12k` `WMI_CIPHER_TKIP` 期望布局完全一致，驱动层必须原样透传 32 字节密钥。
3. **严禁破坏 64 位控制属性掩码与现有 `WifiNet.cpp` 口令边界**：`nw_control_builder.attributes` 为 `uint64_t` 位图，`NW_CONTROL_ATTR_COUNT` 必须严格小于 `64`；`WifiNet.cpp` 已支持 `key_cipher == 6`（32B PMK → 64 hex）与 `key_cipher == 10`（8..63B ASCII 口令），保持其既有校验契约不变。

---

## 3. 逆向与源码实证依据（Verified Binary & Source Facts）

1. **`IO80211` `kCardCaps` 能力位语义（`26C5035r` & macOS 27 `IO80211` 核实）**：
   - `SHENG_WIFI_CAPS_BYTES = 12`（共 96 bits，`bit n` 位于 `caps[n / 8]` 的 `1 << (n % 8)`）：
     - `bit 0`：WEP（**保持 `0`**）；
     - `bit 1`：TKIP（允许单播/组播 `TKIP` cipher 通过预检，消除混合模式路由 `-3903`）；
     - `bit 13`：WPA1（允许 Microsoft WPA IE `00:50:f2:01` 通过预检）；
     - `bit 48`：802.11w MFP Capable（PMF 可选支持）；
     - `bit 49`：802.11w MFP Required（允许关联带 `MFPR=1` 的纯 WPA3-SAE 路由）；
     - `bit 75`：SAE 能力与原始口令传递（使 `IO80211` 允许 `AKM 8` 并在 `assoc_request27.network` 中以 `key_cipher = 10` 下发原始 ASCII 口令，而非仅做主机端 WPA2 PBKDF2）；
     - `bit 76`：`_rsnAuthSAE_SHA256` 认证选择器放行位。
   - 原有 10 个能力位 `{2, 3, 6, 9, 10, 14, 17, 19, 22, 46}` 保持不变，合计置位 **16 个 bit**。
2. **`wpa_supplicant` Makefile 对 SHA-384 / SHA-512 与 SAE 的编译规则（`out/wpa-src/wpa_supplicant/Makefile`）**：
   - `CONFIG_SAE=y`（`Makefile:274-289`）自动开启 `-DCONFIG_SAE`、`sae.o`、`NEED_AES_SIV=y`、`NEED_ECC=y`（`-DCONFIG_ECC`）、`NEED_DH_GROUPS=y`、`NEED_HMAC_SHA256_KDF=y`、`NEED_DRAGONFLY=y`（`dragonfly.o`）。
   - **关键构建事实**：
     - `Makefile`（第 `1620-1697` 与 `1375-1376` 行）通过 **`NEED_SHA384=y`** 与 **`NEED_SHA512=y`**（而非 `CONFIG_SHA384`）触发 `-DCONFIG_SHA384`、`-DCONFIG_SHA512`、`NEED_HMAC_SHA384_KDF=y`、`NEED_HMAC_SHA512_KDF=y` 以及 `sha384*.o` / `sha512*.o` 编译。若漏设 `NEED_SHA384=y` / `NEED_SHA512=y`，Group 20（P-384，需 SHA-384）与 Group 21（P-521，需 SHA-512）在 `sae.c` 中会因宏未定义而运行期拒绝。
     - 同时，`CONFIG_SAE=y` 自动置位 `NEED_DH_GROUPS=y`（编译 `dh_groups.o` 引用 `crypto_dh_init` 与 `crypto_dh_derive_secret`），而 `crypto_internal-modexp.o` + `tls/bignum.o` 仅在 **`NEED_MODEXP=y`**（`Makefile:1342`）下编译；经实测 `tls/bignum.o` 仅导出 `bignum_*` 而不导出任何 `mp_*` 符号，与 `nw_crypto_ec.c` 静态 `#include "tls/libtommath.c"` 零冲突。因此必须在 `supplicant.config` 中同时声明 `CONFIG_SAE=y`、`NEED_MODEXP=y`、`NEED_SHA384=y`、`NEED_SHA512=y`。
   - 移除 `CONFIG_NO_TKIP=y` 后，`Makefile:398-406` 默认已启用 `NEED_SHA1=y`、`NEED_MD5=y`、`NEED_RC4=y` 与 `CONFIG_INTERNAL_RC4=y`（编译 `rc4.o`、`md5.o`、`md5-internal.o`），且内核 `ath12k`（`mac.c:14468` `ath12k_cipher_suites` 首位已宣告 `WLAN_CIPHER_SUITE_TKIP`，`src/nw_net.c:505` 已内置 `michael_mic` shash），完整覆盖 WPA1 EAPOL-Key v1（HMAC-MD5 + RC4）与 TKIP 加解密。
3. **`sae.c` + `dragonfly.c` 所需的精确 `crypto_*` 符号集合与 `libtommath` 陷阱规避**：
   - 静态扫描全量 80 个编译单元确认共引用 **21 个 `crypto_bignum_*` 函数** 与 **20 个 `crypto_ec_*` 函数**（外加 `crypto.h` 声明的 3 个辅助函数 `crypto_ec_get_generator`、`crypto_ec_point_x`、`crypto_ec_point_debug_print` 一并实现供主机测试调用；完全不引用 `crypto_ec_key_*`、`crypto_ecdh_*` 或 ASN.1 接口）：
     - `crypto_bignum_*`（21 个）：`init`, `init_set`, `init_uint`, `deinit`, `to_bin`, `rand`, `add`, `mod`, `exptmod`, `inverse`, `sub`, `div`, `addmod`, `mulmod`, `sqrmod`, `rshift`, `cmp`, `is_zero`, `is_one`, `is_odd`, `legendre`。
     - `crypto_ec_*`（23 个）：`crypto_ec_init`, `crypto_ec_deinit`, `crypto_ec_prime_len`, `crypto_ec_prime_len_bits`, `crypto_ec_order_len`, `crypto_ec_get_prime`, `crypto_ec_get_order`, `crypto_ec_get_a`, `crypto_ec_get_b`, `crypto_ec_get_generator`, `crypto_ec_point_init`, `crypto_ec_point_deinit`, `crypto_ec_point_x`, `crypto_ec_point_to_bin`, `crypto_ec_point_from_bin`, `crypto_ec_point_add`, `crypto_ec_point_mul`, `crypto_ec_point_invert`, `crypto_ec_point_compute_y_sqr`, `crypto_ec_point_is_at_infinity`, `crypto_ec_point_is_on_curve`, `crypto_ec_point_cmp`, `crypto_ec_point_debug_print`。
   - **三个 `tls/libtommath.c` 实现陷阱（`arm64e` 必现）**：
     1. 在非 `__x86_64__`（即 `arm64e`）上 `libtommath.c:70` 定义 `DIGIT_BIT = 28`，`mp_set(a, b)` 会截断 `val >= 2^28`；因此 `crypto_bignum_init_uint` 必须用 `WPA_PUT_BE32` + `mp_read_unsigned_bin` 读入完整 32 位无符号整数。
     2. `mp_clear` 仅对 `0..used-1` 做非 volatile 赋零（被 `-O2` 死存储消除且漏清高字）；`crypto_bignum_deinit(n, clear)` 在 `clear && mp->dp` 时必须先调 `forced_memzero(mp->dp, (size_t)mp->alloc * sizeof(mp_digit))`。
     3. `libtommath.c:58` 定义了 `LTM_NO_NEG_EXP`（无 `mp_invmod`），且不含 `mp_addmod`/`mp_sqrmod`；因此由 `mp_add`+`mp_mod`、`mp_sqr`+`mp_mod` 组合模加/模平方，并用扩展欧几里得算法直接实现通用模逆 `crypto_bignum_inverse(a, m, c)`。
4. **内核 `mac80211` 对 `NL80211_AUTHTYPE_SAE` 的载荷格式要求（`deps/linux/net/mac80211/mlme.c:9412-9472`）**：
   - `sme.c`（`sme_auth_build_sae_commit` / `sme_auth_build_sae_confirm`，`external == 0`）构造的 `params.auth_data` 前 4 字节固定为小端 `le16 auth_transaction`（Commit=`1`, Confirm=`2`）与 `le16 status_code`（`0` 或 `WLAN_STATUS_SAE_HASH_TO_ELEMENT = 126`），其后紧跟 Commit/Confirm 载荷。
   - `mac80211` `ieee80211_mgd_auth` 在 `req->auth_type == NL80211_AUTHTYPE_SAE (4)` 且 `req->auth_data_len >= 4` 时，恰好从 `req->auth_data[0..3]` 解析 `trans` 与 `status`，并将 `req->auth_data + 4`（长度 `auth_data_len - 4`）拼入 802.11 Authentication 管理帧发出；收到对端帧后通过 `nl80211_send_rx_auth` → `NW_CONTROL_AUTH_FRAME` 送回 `driver_sheng.c` → `EVENT_AUTH`！两者字节布局天然 1:1 对齐。

---

## 4. 方案对比与选型结论（Approaches）

| 方案 | 核心做法 | 优势 | 劣势与风险 | 结论 |
| --- | --- | --- | --- | --- |
| **方案 A（已选定）**：零外部依赖自闭环 `nw_crypto_ec.c`（基于内置 `libtommath`）+ 全栈开启 TKIP / WPA1 / SAE | 在 `Ath12kWifi/userspace/nw_crypto_ec.c` 实现 NIST P-256/P-384/P-521 与 21 个 `crypto_bignum_*` 原语；打通 `nw_control` / `driver_sheng` / `nw_cfg80211_control` / `WifiScan.h` | 构建产物保持单静态自包含二进制（同时兼容 `host`、`macos`、`ios` 三目标），无系统私有 dylib 符号漂移或沙箱限制，代码量紧凑（~600 行纯 C）且可用 ASan+UBSan 全量单元测试 | 需仔细验证雅可比射影坐标边缘情况（无穷远点、`P == Q` 倍点、`P == -Q` 相消、非曲线点拒绝） | **采用** |
| **方案 B**：引入外部 `wolfSSL` / `OpenSSL` 源码包进 `deps/` | 下载锁定第三方密码库并在三目标交叉编译 | 复用现成 ECC 实现 | 大幅膨胀源码包、构建时长与二进制体积，破坏 `Ath12kWifi` 极简依赖锁结构 | 放弃 |
| **方案 C**：桥接 Apple 私有 `corecrypto` / `CommonCrypto` | 调用系统动态库接口 | 少写椭圆曲线运算 | `CommonCrypto` 未公开底层点加/标量乘/二次剩余原语（H&P 与 H2E 必需），私有符号跨 iOS/macOS 版本脆弱 | 放弃 |

---

## 5. 详细架构与模块设计（Architecture & Component Design）

```
macOS airportd / CoreWiFi / IO80211
  ├─ kCardCaps (WifiScan.h): 新增 bits {1(TKIP), 13(WPA1), 48(MFPC), 49(MFPR), 75(SAE+RawPass), 76(SAE_SHA256)}
  └─ kAssociate (WifiNet.cpp): Open | cipher=6 (32B PMK -> 64 hex) | cipher=10 (8..63B ASCII 口令)
        │
        ▼  NW_CONTROL_JOIN_REQUEST
nw_supplicant_frontend.c (unixnu-wpa_supplicant)
  ├─ 全局 sae_pwe = 2 (H&P + H2E 双支持)
  ├─ 64-hex PMK: key_mgmt="WPA-PSK WPA-PSK-SHA256", proto="WPA RSN", pairwise/group="CCMP TKIP", ieee80211w=1
  └─ 8..63B 口令: key_mgmt="WPA-PSK WPA-PSK-SHA256 SAE", proto="WPA RSN", pairwise/group="CCMP TKIP", ieee80211w=1
        │
        ├─ SAE 握手 (sae.c + dragonfly.c) ──► nw_crypto_ec.c (P-256/384/521 + bignum over libtommath.c)
        ├─ WPA1/WPA2/WPA3 EAPOL 四次握手 & GTK/IGTK 握手 (wpa.c: MD5/RC4, SHA1/TKIP, SHA256/CCMP/BIP)
        ▼
driver_sheng.c  ◄══════►  nw_cfg80211_control.c (内核 Ath12kWifi)
  ├─ NW_CONTROL_AUTHENTICATE: auth_type ∈ {OPEN(0), SAE(4)} + NW_CONTROL_ATTR_AUTH_DATA (trans/status/payload)
  ├─ NW_CONTROL_ASSOCIATE:    akm ∈ {0, PSK, PSK_SHA256, SAE} + NW_CONTROL_ATTR_WPA_VERSIONS (1|2|4) + TKIP/CCMP
  ├─ NW_CONTROL_SET_KEY:      CCMP(16B) / TKIP(32B, 原样透传 STA TX/RX MIC) / BIP-CMAC-128(16B IGTK)
  └─ NW_CONTROL_REPORT_RESULT: WPA/SAE 错密立即上报 NW_CONTROL_AUTH_FAILED -> kAssocBadKey (21)
```

### 5.1 组件 1：自闭环椭圆曲线与大数原语 `userspace/nw_crypto_ec.c`
- **大数表示与模运算**：
  - `struct crypto_bignum` 直接封装 `mp_int`（来自 `#include "tls/libtommath.c"`），`crypto_bignum_deinit(n, clear)` 统一调用 `mp_clear`（其内部清零 `dp` 内存）并 `os_free`。
  - `crypto_bignum_to_bin(a, buf, buflen, padlen)`：拒绝负数、`padlen > buflen`、`n > buflen` 以及 `padlen > 0 && n > padlen`（越界返回 `-1`）；当 `a == 0` 时，`padlen == 0` 返回 `0`，`padlen > 0` 清零 `padlen` 字节并返回 `padlen`；当 `padlen > n` 时前导补 `0x00` 并返回 `padlen`，否则返回 `n`。
  - `crypto_bignum_rshift(a, n, r)`：拒绝 `n < 0` 或负数，支持 `r == a` 原地右移。
  - `crypto_bignum_rand(r, m)`：拒绝 `m <= 0`；按 `bits = mp_count_bits(m)` 申请 `(bits + 7) / 8` 随机字节（`os_get_random`），掩去最高字节多余高位后循环采样（上限 256 次），确保严格均匀落在 `[0, m - 1]`（消除简单取模带来的偏差）。
  - `crypto_bignum_inverse(a, m, c)`：对 `m <= 1` 或 `a == 0` 返回 `-1`；先将 `a` 规约到 `[0, m - 1]`，运行有符号扩展欧几里得算法（维护非负 `r0, r1` 与模 `m` 归约的系数 `t0, t1`，每步由 `mp_div` 求商 `q` 并更新 `t_{next} = (t0 - (q * t1 mod m) + m) mod m`），若最终 `r0 != 1` 返回 `-1`，否则输出 `c = t0 ∈ [0, m - 1]`。
  - `crypto_bignum_legendre(a, p)`：采用欧拉判别准则计算 `t = (a mod p)^((p - 1) / 2) mod p`：`t == 0` 返回 `0`，`t == 1` 返回 `1`，`t == p - 1` 返回 `-1`，计算异常返回 `-2`（绝不在异常时返回 `-1` 混淆二次非剩余）。
- **NIST 标准素数域椭圆曲线（IANA Groups 19 / 20 / 21）**：
  - 内置 FIPS 186-4 官方大端常量表（素数 $p$、阶 $q$、系数 $a = p - 3$、系数 $b$、基点 $(G_x, G_y)$）：
    - **Group 19（secp256r1 / P-256）**：`prime_len = 32`，`prime_bits = 256`；
    - **Group 20（secp384r1 / P-384）**：`prime_len = 48`，`prime_bits = 384`；
    - **Group 21（secp521r1 / P-521）**：`prime_len = 66`，`prime_bits = 521`（`crypto_ec_prime_len` 返回 `66`，`crypto_ec_prime_len_bits` 返回 `521`——`sae.c` 的 H&P 掩码与 `dragonfly.c` 均依赖精确的 `521` bit 位宽！）；
    - 其他 Group 返回 `NULL`（使 `sae_set_group` 干净跳过不支持的组）。
  - **点表示、原地别名与固定步数雅可比射影坐标标量乘**：
    - `struct crypto_ec_point` 保存仿射坐标 `(x, y)` 与 `infinity` 标志；`crypto_ec_point_add` / `crypto_ec_point_mul` / `crypto_ec_point_invert` 全面支持输入与输出指向同一对象的原地别名（`sae.c:1462-1464` 实传 `c == a` 与 `res == p`）。
    - `crypto_ec_point_mul` 对标量先模曲线阶 `q`（若 `b == 0` 或 `p->infinity` 直接置 `res->infinity = 1` 并返回 `0`），按曲线固定位宽 `prime_bits` 执行固定轮次 Montgomery ladder / double-and-add-always 雅可比坐标运算，全程仅在末尾转回仿射坐标时做 **1 次** 模逆。
    - `crypto_ec_point_to_bin(e, point, x, y)`：`point->infinity` 返回 `-1`；`x` 与 `y` 均可单独传 `NULL`（`sae.c:1466` 实传 `y == NULL`），非空缓冲区补零填充至 `prime_len` 并返回 `0`。
    - `crypto_ec_point_compute_y_sqr(e, x)`：先对 `x` 模 `p` 规约再计算 $(x^3 + ax + b) \bmod p$（**不拒绝 $x \ge p$**，因 `sae.c:183` 在恒定时间 H&P 虚迭代中会传入未掩码的 $x \ge p$）。
    - `crypto_ec_point_from_bin(e, val)`：读入 `2 * prime_len` 字节 `(x || y)`，严格校验 $0 \le x < p$、$0 \le y < p$ 且 `crypto_ec_point_is_on_curve(e, pt) == 1`（与 `crypto_openssl.c` 一致，链外点直接返回 `NULL`，杜绝无效曲线攻击）。

### 5.2 组件 2：控制通道与内核 `cfg80211` 扩展（`nw_control.h` & `nw_cfg80211_control.c`）
- 在 `include/nw_control.h` 的 `enum nw_control_attribute` 末尾（`NW_CONTROL_ATTR_COUNT` 之前）新增两个属性：
  - `NW_CONTROL_ATTR_AUTH_DATA`（47）：承载 `NL80211_AUTHTYPE_SAE` 的 `[le16 trans, le16 status, payload...]`，长度范围 `4..4096` 字节；
  - `NW_CONTROL_ATTR_WPA_VERSIONS`（48）：`u32`，取值组合自 `NL80211_WPA_VERSION_1 (1)`、`NL80211_WPA_VERSION_2 (2)`、`NL80211_WPA_VERSION_3 (4)`（未携带时默认回退为 `pairwise ? NL80211_WPA_VERSION_2 : 0`，保持向后兼容）。
  - 此时 `NW_CONTROL_ATTR_COUNT == 49 < 64`（追加 `_Static_assert(NW_CONTROL_ATTR_COUNT <= 64, ...)` 防止未来越界 64 位属性掩码）。
- 在 `src/nw_cfg80211_control.c`：
  - `authenticate()`：允许 `auth == NL80211_AUTHTYPE_OPEN_SYSTEM (0)` 或 `auth == NL80211_AUTHTYPE_SAE (4)`：
    - 当 `auth == NL80211_AUTHTYPE_OPEN_SYSTEM` 时，禁止携带非空 `NW_CONTROL_ATTR_AUTH_DATA`；
    - 当 `auth == NL80211_AUTHTYPE_SAE` 且 `!local` 时，强制要求 `NW_CONTROL_ATTR_AUTH_DATA` 存在且 `4 <= auth_data_len <= 4096`，填入 `auth_request.auth_data` 与 `auth_request.auth_data_len` 后交由 `cfg80211_mlme_auth` 处理。
  - `associate()`：
    - `akm` 校验新增放行 `WLAN_AKM_SUITE_SAE`（`0x000fac08`）；
    - 读取可选 `NW_CONTROL_ATTR_WPA_VERSIONS`：若携带则校验无未知位（`!(versions & ~(NL80211_WPA_VERSION_1 | NL80211_WPA_VERSION_2 | NL80211_WPA_VERSION_3))`）且有加密套件时 `versions != 0`、开放网络时 `versions == 0`，写入 `assoc_request.crypto.wpa_versions`；未携带时保持原默认行为 `pairwise ? NL80211_WPA_VERSION_2 : 0`。
  - `set_key()`：现有代码已按 `key_length <= 32` 放行并调用 `cipher_supported(&rdev->wiphy, cipher)` + `cfg80211_validate_key_settings`（对 `WLAN_CIPHER_SUITE_TKIP` 精确要求 `key_len == 32`、序列号 `0` 或 `6` 字节），无需改逻辑，只需在单测 `cfg80211_control_test.c` 的 `wiphy.cipher_suites` 中加入 `WLAN_CIPHER_SUITE_TKIP` 并覆盖 32B 成功与非 32B 拒绝用例。

### 5.3 组件 3：用户态 `wpa_supplicant` 配置、前端与 `driver_sheng.c`
- **`userspace/supplicant.config`**：
  - 移除 `CONFIG_NO_TKIP=y`；
  - 新增 `CONFIG_SAE=y`、`NEED_MODEXP=y`、`NEED_SHA384=y`、`NEED_SHA512=y`；更新顶部注释说明支持范围。
- **`tools/prepare-supplicant.py`**：
  - `src/drivers/drivers.mak` 的 `CONFIG_DRIVER_SHENG` 块中追加 `DRV_OBJS += ../src/drivers/nw_crypto_ec.o`；
  - 在 `wpa_supplicant/notify.c` 中引入 `nw_supplicant_frontend.h` 并在 `wpas_notify_sae_password_mismatch` 内调用 `nw_supplicant_auth_failed(wpa_s, "WRONG_KEY")`（与既有 `wpa_supplicant.c` 钩子同属事件通知层）；
  - 软链接表新增 `"src/drivers/nw_crypto_ec.c": "userspace/nw_crypto_ec.c"`；
  - `native-adapter.json` 保持 `"authentication_algorithms_modified": False`。
- **`userspace/nw_supplicant_frontend.{h,c}`**：
  - `join()` 在 `ADD_NETWORK` 之前先执行 `fixed_command(supplicant, "SET sae_pwe 2")`（即 `SAE_PWE_BOTH`，使后续 `SELECT_NETWORK` 自动为 H2E 预派生 `ssid->pt`）；
  - 当 `password_length == 64` 时：
    - 若为合法 64 位十六进制串（如 `IO80211` `key_cipher == 6` 转换的 32B PMK，或 64 位十六进制口令）：配置 `key_mgmt WPA-PSK WPA-PSK-SHA256 SAE`、未加引号的 `SET_NETWORK %d psk <64hex>` 以及加引号的 `SET_NETWORK %d sae_password "<64hex>"`（同时满足 WPA1/WPA2 预派生 PMK 与 WPA3-SAE 口令需求）；
    - 若为非十六进制的 64 字符 ASCII 口令：配置 `key_mgmt SAE` 与 `SET_NETWORK %d sae_password "<encoded>"`。
  - 当 `8 <= password_length <= 63`（ASCII 口令）时：
    - `key_mgmt`: `"WPA-PSK WPA-PSK-SHA256 SAE"`；`SET_NETWORK %d psk "<encoded>"`；
  - 所有加密网络统一配置 `proto WPA RSN`、`pairwise CCMP TKIP`、`group CCMP TKIP`、`ieee80211w 1`。
  - 新增辅助函数 `nw_supplicant_sae_confirm_pending(void *context, const u8 *bssid)` 与 `nw_supplicant_sae_confirm_check(void *context, int was_pending)`，使 `driver_sheng.c` 无需包含 `wpa_supplicant_i.h` 即可精确检测本地 `sae_check_confirm` 失败。
- **`userspace/driver_sheng.c`**：
  - `sheng_init()`：
    - `capability.flags` 增加 `WPA_DRIVER_FLAGS_SAE`；
    - `capability.key_mgmt` 增加 `WPA_DRIVER_CAPA_KEY_MGMT_WPA_PSK | WPA_DRIVER_CAPA_KEY_MGMT_SAE`；
    - `ciphers` 映射 `switch` 增加 `case RSN_CIPHER_SUITE_TKIP: driver->capability.enc |= WPA_DRIVER_CAPA_ENC_TKIP; break;`。
  - `sheng_authenticate()`：
    - 接受 `WPA_AUTH_ALG_OPEN`（映射 `nl_auth = 0`，要求 `auth_data_len == 0` 且不编码 `NW_CONTROL_ATTR_AUTH_DATA`）与 `WPA_AUTH_ALG_SAE`（映射 `nl_auth = 4`，当 `!local_state_change` 时要求 `parameters->auth_data && 4 <= auth_data_len <= 4096` 并写入 `NW_CONTROL_ATTR_AUTH_DATA`）。
  - `sheng_associate()`：
    - 计算 `u32 wpa_versions = 0`：若 `parameters->wpa_proto & WPA_PROTO_WPA` 则置 `1`（`NL80211_WPA_VERSION_1`）；若 `parameters->wpa_proto & WPA_PROTO_RSN` 则置 `wpa_key_mgmt_sae(parameters->key_mgmt_suite) ? 4 : 2`（`NL80211_WPA_VERSION_3` 或 `_2`）；写入 `NW_CONTROL_ATTR_WPA_VERSIONS`。
    - `pairwise` 与 `group` 继续通过 `wpa_cipher_to_suite(WPA_PROTO_RSN, ...)` 转换为标准 IEEE `00-0f-ac` 选择子（`TKIP = 0x000fac02`, `CCMP = 0x000fac04`），满足 `cfg80211` 对所有 WPA 版本的统一 cipher suite 编码要求。
  - `sheng_set_key()`：
    - `switch (parameters->alg)` 新增 `case WPA_ALG_TKIP: cipher = RSN_CIPHER_SUITE_TKIP; break;`，32 字节密钥原样透传（不做二次 MIC 翻转）。
  - `sheng_event()`（SAE 本地 Confirm 校验失败兜底）：
    - 在处理 `NW_CONTROL_AUTH_FRAME` 时，若收到的帧为 `WLAN_AUTH_SAE`（`auth_type == 3`）、`auth_transaction == 2`（Confirm）、`status_code == 0`，先通过 `nw_supplicant_sae_confirm_pending(driver->context, event.auth.bssid)` 记录事件前是否正处于等待对端 Confirm 的 `WPA_AUTHENTICATING + SAE_CONFIRMED` 状态（排除乱序/伪造帧干扰），在 `wpa_supplicant_event(..., EVENT_AUTH, &event)` 返回后由 `nw_supplicant_sae_confirm_check` 检测若已跌落至 `WPA_DISCONNECTED` 则立即触发 `nw_supplicant_auth_failed(driver->context, "WRONG_KEY")`。

### 5.4 组件 4：`UniXNU-sheng` 网卡能力位与移植记录（`WifiScan.h` & `porting.toml`）
- 在 `UniXNU-sheng/package/WifiScan.h` 定义具名常量并加入 `sheng_wifi_caps_fill` 的 `has[]` 数组：
  - `SHENG_WIFI_CAP_TKIP = 1u`
  - `SHENG_WIFI_CAP_WPA1 = 13u`
  - `SHENG_WIFI_CAP_MFP_CAPABLE = 48u`
  - `SHENG_WIFI_CAP_MFP_REQUIRED = 49u`
  - `SHENG_WIFI_CAP_SAE = 75u`
  - `SHENG_WIFI_CAP_SAE_SHA256 = 76u`
  - 保持 `bit 0`（WEP）为 `0`，总置位数由 `10` 增至 `16`。
- 更新 `UniXNU-sheng/package/tests/wifi_scan_host.c` 校验全部 16 个能力位及 `bit 0 == 0`。
- 更新 `UniXNU-sheng/porting.toml` 的 `network` 与 `diagnostics` 分区并校验 `porting-record.py check`。

---

## 6. 验证与测试矩阵（Verification Plan）

1. **椭圆曲线与 SAE 密码学单测（`tools/test-ec-sae.py` + `tests/ec_sae_test.c`，ASan + UBSan）**：
   - 覆盖全部 21 个 `crypto_bignum_*` 边界（前导零填充、缓冲区溢出拒绝、素数与奇合数模逆、非互素返回 `-1`、Legendre 符号 `1 / -1 / 0`、均匀随机范围）；
   - 覆盖 Groups 19 / 20 / 21 全部 `crypto_ec_*` 操作（基点在曲线上、$q \cdot G = \mathcal{O}$、$(q - 1) \cdot G = -G$、$G + (-G) = \mathcal{O}$、$2G + 3G = 5G$、序列化往返、非曲线点检测）及未知 Group 返回 `NULL`；
   - 直接链接真实上游 `sae.c` + `dragonfly.c`，对 Groups 19 / 20 / 21 分别执行完整双端 STA ↔ AP **H&P** 与 **H2E** 握手，验证两端派生出完全一致的 32B `PMK` 与 16B `PMKID`，并验证篡改 Confirm / 错密被拒绝。
2. **控制通道与 `cfg80211` 单测（`tools/test-cfg80211-control.py`，ASan + UBSan）**：
   - 验证 `NL80211_AUTHTYPE_SAE` + `NW_CONTROL_ATTR_AUTH_DATA` 透传与缺失/过短拒绝；
   - 验证 `WLAN_AKM_SUITE_SAE`、`NL80211_WPA_VERSION_1 / _2 / _3` 及省略属性时的默认兼容；
   - 验证 `WLAN_CIPHER_SUITE_TKIP` 32B 密钥安装成功与 16B 长度被 `cfg80211_validate_key_settings` 拒绝。
3. **真实 `wpa_supplicant` 离线 AP 端到端协议矩阵（`tools/test-supplicant.py`，覆盖 8 个模式）**：
   - `wpa2`（既有纯 CCMP + 组重协商 + 重放防护）；
   - `wpa2-mixed-tkip`（RSN IE `mcast=TKIP, ucast=CCMP+TKIP`：验证协商单播 16B CCMP + 组播 32B TKIP，并逐字节核对 RX/TX Michael MIC 已按 Station 方向翻转）；
   - `wpa1-tkip`（Microsoft WPA IE `dd 16 00 50 f2 01 ...` + 64-hex PMK：验证 `WPA_VERSION_1`、`EAPOL_KEY_TYPE_WPA (254)`、`HMAC-MD5 + RC4` 解密安装 32B TKIP PTK 与 32B TKIP GTK）；
   - `wpa3-sae`（RSN IE `AKM=SAE (8), MFPR=1` + RSNXE H2E：真实双端 SAE Commit/Confirm + AES-128-CMAC SHA256 四次握手安装 CCMP PTK + GTK + BIP IGTK）；
   - `wpa3-transition`（RSN IE `AKM={PSK, SAE}, MFPC=1`：验证自动优选 `SAE` + `WPA_VERSION_3` + `MFP=1`）；
   - `open`、`wrong`（WPA2 错密）、`wrong-sae`（SAE 错密立即上报 `NW_CONTROL_AUTH_FAILED`，涵盖 AP `CHALLENGE_FAIL` 与本地 Confirm 不匹配）、`scan`。
4. **多目标构建与跨仓回归**：
   - `Ath12kWifi` 全部 `tools/test-*.py` 通过，`build-supplicant.py --target host / macos / ios` 三目标构建 0 error 且 `"authentication_algorithms_modified": false`；
   - `UniXNU-sheng` 全部 `scripts/check-wifi-*.py`、`check-log-formats.py`、`porting-record.py check` 绿灯通过。
