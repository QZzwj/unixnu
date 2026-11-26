# 代码审查：软件钥匙包 A1+（`cd40`）

日期：2026-11-27。审查人：Claude（没参与实现）。对象：`UniXNU/drivers/AppleKeyStoreState` `31fd30e`、`UniXNU-sheng` `b203323`、`UniXNU` `458aae2`，对照 [设计第 3 版](2026-11-26-software-keybag-passcode-design.md) 第 11 节。

结论：**没有挡上机的代码错误**。有一处设计上的缺口（下面 A），可能让 A1+ 修不好目标密码框，要在第一次上机时看日志确认；另有一处风险（B）和三处小问题（C–E）。

## 核实过的

1. **选择器 17/35 的空指针检查**：`scalarInputCount == 1 && !scalarInput` 回 `kIOReturnBadArgument`；明细回调只在 `scalarInput` 非空时读第一个入参。
2. **macOS 默认开启真的生效**：反汇编 `cd40` 构建目录里的 `KeyStoreProbe.o`，`_native_aks_per_user_not_found` 在没有 `aks-user-notfound` 启动参数时返回 1，参数为 0 时返回 0。说明板级包带着 `XNU_TARGET_OS_OSX` 编译（宏来自 `build-xnu-4k-baseline.sh` 的 `DEPLOYMENT_TARGET_FLAGS`）；驱动里 `mode >= 0` 时以板级结果为准，所以 `aks-user-notfound=0` 能关掉，只需要做一个载荷变体。
3. **主机测试重跑**：`AppleKeyStoreState/test_closed_boundary.py` PASS，`UniXNU-sheng/scripts/check-aks-diag-export-host.py` PASS。
4. **诊断导出**：结构体和文本缓冲都用 `IOMallocData` 堆分配；格式化留两字节给换行和结尾；256 个选择器加 32 条记录最长约 15 KB，小于 16 KiB 缓冲，超出也只截断。
5. **`pam_aks` 没有退步**：`pam_aks.so` 用当前用户 uid 跑 `LocalAuthentication.framework/Support/lastatus <uid>`，退出码 0 才通过；`lastatus` 用 `MKBGetDeviceLockState({DeviceHandle: uid, ExtendedDeviceLockState: YES})`，只在状态为 0 或 7 时退出 0。`MKBGetDeviceLockState` 出错时直接返回错误码（`NotFound` 为 -8）。**`cd39` 上机实测**（2026-11-27 00:39，平板时钟 08:39）：`lastatus 501` 日志 `501:3`、退出码 1，`lastatus 0` 也是 `0:3`、退出码 1。改前是 3，改后是 3 或 -8，都不是 0/7，`pam_aks` 改前改后都拒绝。

## 发现

### A. 设计缺口（重要）：带 `pam_aks` 的 PAM 链，A1+ 修不好

`/etc/pam.d` 里 `authorization_la`、`authorization_lacont`、`authorization_aks`、`screensaver_la`、`screensaver_new_la` 及对应的 `_aks` 都写着 `auth required pam_aks.so`。按上面第 5 条，这几条链在本机（不论有没有 A1+）都会失败。

A1+ 的思路是让 LocalAuthentication 走 `LACPasscodePAMHelper` 用 PAM 校验密码。它用哪条 PAM 服务，取决于请求里的 `pamService`（`LACMutablePasscodeVerificationRequest.pamService`，可选字符串，由调用方给），静态看不出"隐私与安全性"和 Resume Data Sync 两个对话框传的是什么。`authorizationhost` 里有拼 `authorization_la` / `authorization_lacont` 的代码。

- 如果这两个对话框用的是不含 `pam_aks` 的链（`checkpw`、`authorization` 之类），A1+ 能修好。上游 PR #2 说 Screen Sharing 的系统设置密码框能通过，说明至少有一个对话框是这样。
- 如果用的是带 `pam_aks` 的链，A1+ 修不好，还需要让 `lastatus` 拿到 0 或 7。这一步要先弄清 `MobileKeyBag` 把 `DeviceHandle: 501` 原样交给内核（正数）还是换成 `-501`；如果是原样交，可以考虑对正数用户句柄回 `sls=0`，和 LocalAuthentication 查的 `-uid` 区分开。**这是新方向，没核实，不在 A1+ 里。**
- 怎么确认：上机后在对话框里输一次密码，看 LocalAuthentication 的日志 `Verifying user %s(%u) using PAM service: %{public}@`，以及 `pam_aks` 的 `helper return value %d`。

### B. 风险：别的进程按用户句柄查 17/35 也会拿到 `NotFound`

设计只核实了 `coreauthd`（LocalAuthentication）、`cdpd`、内核 `KE[0]` 三处。按用户句柄查设备状态的可能还有 `securityd`（数据保护钥匙串）等，它们看到 `NotFound` 的反应没查过。上机时：

- 读 `kern.unixnu_aks_diag` 的 `selectors:` 里带 `/u` 的项和 `recent:` 里的 pid，找出是哪些进程在查；
- 试一下钥匙串（"密码" App、Safari 自动填充、`security find-generic-password`）；
- 有问题时用 `aks-user-notfound=0` 的变体对照。

### C. 小问题（只影响诊断）：环形记录的读写顺序

写的一方先用 relaxed 把 `seq` 置 0，再普通写各字段，最后 release 写 `seq`，中间没有 release 屏障，字段可能先于"置 0"被别的核看到。读的一方普通拷贝后用 relaxed 重读 `seq`，中间没有 acquire 屏障。结果可能读到拼接的一条记录。修法：写方置 0 后加 `__atomic_thread_fence(__ATOMIC_RELEASE)`，读方拷贝后、重读前加 `__atomic_thread_fence(__ATOMIC_ACQUIRE)`。

### D. 小问题：格式化循环在 `ring_seq == UINT32_MAX` 时不结束

`AksDiagExport.h` 里 `for (uint32_t s = first; s <= d->ring_seq; ++s)`，`ring_seq` 为 `0xffffffff` 时 `s` 回绕，循环不停，`sysctl` 卡在内核里。要 42.9 亿次非加解密调用才会到，实际碰不到；按条数循环即可修掉。

### E. 小问题：每次调用都重写开机诊断页

`aks_publish()` 在每次 AKS 调用（包括高频的 10/11 加解密）里扫 256 个选择器并 `snprintf`，以前是 96 个。开销不大，是原有写法放大了。

## 建议

- A1+ 可以上机，C–E 留到下次改内核时一起修。
- 上机验收在设计第 11 节步骤之外加两项：A 的 PAM 服务名日志，B 的调用方 pid 和钥匙串检查。
- `cd41`（`cd40` 内核加 FairPlay 设备树属性）和 `cd40` 的 A1+ 是同一个内核；只测 Music 用 `cd41a`（`cd39` 内核）。
