# 键盘壳 XNU 全内核态 `devauth` 认证 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 键盘壳发来 `0x24` 认证请求时，内核自己走完 WN8030 四步握手，用平板自己的 QTEE 加载 `devauth.mbn` 算出 16 字节离线令牌回给壳，壳不再在 7 次请求后锁死键盘和触控板。

**Architecture:** 纯 C、主机可测的四层：`Wn8030` 认证帧和状态机、`QcomTeeMsg`（QTEE `SMCINVOKE` 消息编解码和回调循环，传输经函数指针注入）、`ShengRpmb`（`0x2000` RPMB 监听器命令分发，存储经函数指针注入）、`ShengDevauth`（会话编排和 `0x2020` 报文）；内核胶水 `ShengDevauthProbe.cpp` 持有 SMC、共享内存、专用线程和邮箱；`ShengUfs` 导出两条不毒化主机的 RPMB 接口；`KeyboardProbe.cpp` 接状态机、投递邮箱、发 `0x33`。

**Tech Stack:** C11（`package/*.c/.h`，主机和内核共用）、C++17（内核探针、`ShengUfs`）、Python 3 标准库脚本；主机测试带 ASan/UBSan。

**Spec:** `docs/superpowers/specs/2026-11-19-keyboard-devauth-design.md`（4carbon）。事实核对（2026-11-19，本计划作者）：WN8030 认证帧字节与 `ianchb/sm8550-mainline@sheng-7.3.4` `drivers/hid/hid-nanosic-wn8030.c:504-548,748-785` 一致；`0x2020` 报文、`rsp+8` 取令牌、容忍 `0xaa00000d` 与 `map220v/sheng_devauth` `main.c` 一致；QTEE 消息格式、回调循环、primordial `MAP_REGION`、NULL 凭据取特权 `client_env`（`core.c:891`）与 Linux `drivers/tee/qcomtee/` 一致；SMC 编号与 `drivers/firmware/qcom/qcom_scm.c:2350-2420`、`qcom_tzmem.c:127-152` 一致；监听器接口与 `qualcomm/minkipc` `listeners/listenercbo/idl/*.idl`、`listeners/librpmbservice/rpmb_service.c:166-190` 一致；`devauth.mbn` 在钉住的 `ianchb/sheng-firmware@2c1e2729…` 里，143,448 字节。

**参考资料（只读、不入库）：** `out/reference/devauth/`（工作区，git 忽略）：`linux-qcomtee/`、`linux-qcom-scm/`（GPL-2.0，只研读事实）、`linux-wn8030/hid-nanosic-wn8030.c`（GPL）、`minkipc/`（BSD-3-Clause-Clear，含 `LICENSE.txt`）、`sheng_devauth/`（**无许可证，只能读事实，一行都不能抄**）。

## Global Constraints

- 代码在 `UniXNU-sheng/`（本地 `main`）和它的子模块 `drivers/ShengUfs/`（本地 `main` `f020bd6`，与设备仓库钉的 `9d527ae` 内容相同）。计划和交接文档在工作区仓库。
- 新文件一律 `SPDX-License-Identifier: BSD-2-Clause-Patent`，按事实独立编写；不复制 GPL 或无许可证代码。
- 提交：git 配置里用户自己的身份；**说明里不写任何 AI 署名**；英文 `type(scope): subject`；逐个列出文件；不 `--amend`；不推送。`UniXNU-sheng` 的 `scripts/policies/macos-27.3-26C5035r/` 下 9 个改过的文件和未跟踪的 `drivers/Ath12kWifi` 绝不 stage。`git commit` 要关沙箱跑。
- 绝不入库：`devauth.mbn` 或任何厂商二进制、芯片号、键盘壳 UID 原文。日志只打阶段、状态码、计数器。
- `keyboardThread` 绝不做 SMC、VFS 读或 UFS I/O；这些只在 `ShengDevauthProbe` 的专用线程上做。
- RPMB 路径的任何失败都不能让 `ShengUfs` 置 `gHost.poisoned` 或清 `gHost.ready`；最坏只是认证失败。
- `IOLog` 格式串必须是字面量（`scripts/check-log-formats.py`）。
- 只接 macOS 27 的构建（`scripts/build-gop-legacy-display-27.py`）；iPadOS 的构建脚本不改（裁定见 Task 7）。
- 定值（逐字使用）：
  - 认证下行帧 `f[0..7] = {0x32, 0x00, 0x4f, 0x31, 0x80, 0x38, cmd, len}`，校验 `f[8+len] = wn8030_sum8(f+2, 6+len)`，前面加寄存器字节 `0x5c`，共 67 字节；`0x31` 负载 `"MIAUTH"`（6）；`0x32` 负载 `{0,0,0,2}` + 主机挑战 `{0x80,0x3d,0x84,0x36,0x29,0x82,0xde,0x6a,0x0e,0x68,0x1d,0x3d,0x6b,0x32,0xa5,0xa6}`（20）；`0x33` 负载 `token[16]`（16）。
  - 上行帧：`frame[0]=0x57`、`frame[3]∈{0x22,0x23,0x24}`、`frame[5..7]={0x38,0x80,kind}`；`0x24` 的参数在 `frame[9]`（`0x00/0x01` 初次、`0x64` 重复）；`0x31` 的 `uid = frame[11..26]`；`0x32` 的 `challenge = frame[25..40]`。
  - 单轮握手超时 `5000 ms`。
  - SMC：`INVOKE = 0x72000602`、`x1 = 0x224`、`x2..x5 = in_pa, in_size, out_pa, out_size`；`CB_RSP = 0x72000601`、`x1 = 0x22`、`x2, x3 = out_pa, out_size`；返回 `x0` 为 SCM 结果、`x1` 为 response type（`3` = 需要回调）、`x2` 为 invoke 结果。`x0 == 1` 按 `AdspProbe.cpp` 的方式带 `x6` 续调；`x0 == -12` `IOSleep(30)` 重试至多 20 次；`x0 == 2`（WAITQ_SLEEP）`x1 = wq_ctx`、`x2 = smc_call_ctx`，见 Task 7 裁定。
  - SHM bridge：`IS_CALL_AVAIL = 0xc2000601`（`x1 = 1`，`x2 = 0x02000c1c`）；`ENABLE = 0x42000c1c`，返回 `x1 == 4` 表示不支持；`CREATE = 0x42000c1e`，`x1 = 4`（`qcom_scm_args(4, VAL, VAL, VAL, VAL)`），`x2 = pa | 6`、`x3 = pa | 6`、`x4 = size | (1 << 9)`、`x5 = 3`。
  - QTEE 消息：`invoke = {u32 cxt, op, counts; args[n] (8 字节: u32 offset, size 或 u32 object)}`，负载起点 `align8(12 + 8n)`，每个缓冲 `align8(size)`；`callback = {u32 result, cxt, op, counts; args[n]}`，负载起点 `align8(16 + 8n)`；`counts` 四个 4 位：IB、OB、IO、OO。对象号：`NULL 0`、`ROOT 1`，本地对象带 `0x80000000`：primordial `0x80000000`、RPMB 监听器 `0x80000001`、RPMB 共享内存 `0x80000002`；`op & 0xffff`，`0xffff` RELEASE、`0xfffe` RETAIN。异步消息在 out 缓冲尾部（不忙时从 0、回调时从回调消息之后起）：`{u32 version, op}`，`version >> 16 == 1`，`op == 0xffff` 时后跟 `u32 counts, ids[counts]`；扫完把这段清零。
  - 调用序列：`ROOT(1)` op `5` counts `0x1100`（IO `0`→OO `client_env`）；`client_env` op `0` counts `0x1001`（IB `u32 87`→OO `reg`）；`reg` op `0` counts `0x0201`（IB `u32 0x2000`，IO `0x80000001`、`0x80000002`）；`client_env` op `0`（IB `u32 122`→OO `loader`）；`loader` op `1` counts `0x1012`（IB `elf`、IB `"devauth\0"`（8 字节），OB `dist_name[256]`→OO `app`）；`app` op `0` counts `0x0424`（IB `req[128]`、IB `zero[128]`、IB 空、IB `u32 1`，OB `req_out[128]`、OB `rsp_out[128]`，IO 4 个 `0`）。
  - 回调：primordial op `0` MAP_REGION（OB `{u64 pa, u64 len, u32 perms=6}` 20 字节、IO `0x80000002`→OO `0x80000002`），op `1` YIELD、op `2` SLEEP（IB `u32 ms`）；RPMB 监听器 op `0` request（OB[0] 尺寸写 0，OB[1] 写 `u32 0` 尺寸 4，OO 4 个 `0`；先按 `rpmb_shm` 开头的 `cmd_id` 分发），op `1` wait（直接返回 0）。
  - `0x2020` 请求 128 字节：`[0..3]=le32 1`、`[4..7]=le32 0x2020`、`[8..11]=0`、`[12..43]` = `uid` 的大写十六进制 32 字符、`[44..51]="00000002"`、`[52..67]=challenge`、其余 0；结果 0 且 `le32(rsp_out)` 为 `0` 或 `0xaa00000d` 时令牌 = `rsp_out[8..23]`。
  - RPMB 监听器（`TZ_MAX_BUF_LEN = 20040`，请求和响应都在 `rpmb_shm` 偏移 0 处原地）：`0x101` INIT（`version` 1：`{cmd, ver, status, sectors, rel_wr}` 20 字节；`>=2`：再加 `dev_type = 9` 和 4 个保留，40 字节）；`0x102` READ、`0x103` WRITE（请求 `{cmd, sectors, req_len, req_off, ver, rel_wr}`，响应 `{cmd, status, res_len, res_off = 20, ver}` 后接数据）；`0x104` PARTITION（`{cmd, status = -1, num_partitions = 0, rsp_off = 16}`）。读写按 `rel_wr_count` 分批：读每批 `SPO(0xB5) 512 B 请求帧` + `SPI(0xA2) n*512 B`；写每批 `SPO n*512 B` + `SPO 512 B READ_RESULT_REG 帧（末两字节 0x00,0x05）` + `SPI 512 B`。CDB 12 字节 `{op, 0xEC, 0x00, 0x01, 0, 0, len_be32, 0, 0}`，WLUN `0xC4`。
  - 共享内存：`in_shm 256 KiB`、`out_shm 16 KiB`、`rpmb_shm 24 KiB`，物理连续，先用掩码 `0xfffff000`，失败再 `0xfffffffff000`；每次 SMC 前后 `dc civac` + `dsb sy`。
  - 固件：`/private/var/ngpu/firmware/qcom/sm8550/sheng/devauth.mbn`；`proprietary-files.txt` 新段 `# Auth`：`qcom/sm8550/sheng/devauth.mbn|<SHA-256>`，指纹由 `extract-files.py --section Auth` 下载后实测填入（设计文档给的是 `33c6a607b159b824d6b65a61d6693c72afa39dbe7c2b344d574cb197f3750a04`，两者不同就停下来查）。等文件可读：每 `250 ms` 一次、最长 `120 s`。
  - 启动参数 `keyboard-auth=0` 关掉认证（默认随 `keyboard=1` 开）。
- 说"通过"之前当回合跑过命令；主机测试、单独编译、完整构建、上机分开写；没上机写 "Not run on hardware"。

## Review Focus

1. 握手进行中壳被拉开（或链路中断）再吸上：旧令牌晚到不能发给新壳；新一轮 `0x24` 照常应答。→ Task 2 测试 `a detach drops the token in flight`。
2. `devauth` 还没就绪时的第一次 `0x24`：不应答（不发 `0x31`），下一次就绪后的 `0x24` 一次走完。→ Task 2 测试 `not ready: no answer, the next request completes`。
3. QTEE 回调里给出越界的 offset/size（超出 out 缓冲、或 OB 尺寸大于给的空间）：拒绝、回错误码，不越界读写。→ Task 3 测试 `callback args outside the buffer are refused`。
4. RPMB 请求的 `req_buff_offset`/`num_sectors` 越过 `TZ_MAX_BUF_LEN`：返回错误状态，不调存储。→ Task 4 测试 `oversized request is refused before storage`。
5. RPMB 的 SCSI 出错（CHECK CONDITION、短包、超时）：返回错误，`ShengUfs` 不进隔离态，之后根卷读照常。→ Task 6 测试 `rpmb faults never quarantine the host`。

---

### Task 1: 撤掉 `keyboard-nap` 试验

**Files:**
- Modify: `UniXNU-sheng/package/KeyboardService.h`（删 `napMs`、`napDue` 和 `step()` 里的三行 nap 逻辑及注释）
- Modify: `UniXNU-sheng/package/KeyboardProbe.cpp`（删 `napPulseMs`、`KeyboardIO::nap()`、`sheng_keyboard_probe` 里 `keyboard-nap`/`keyboard-nap-ms` 的解析）
- Modify: `UniXNU-sheng/package/tests/keyboard_service_host.cpp`（删 `naps`/`napAt`/`nap()` 桩和两段 nap 测试）
- Modify: `UniXNU-sheng/porting.toml`（`keyboard` 区里说 nap 试验的 findings/evidence 改成"已撤除，`cd24-nap` 上证伪"）

- [ ] **Step 1:** 删掉测试里的 nap 段，跑 `python3 scripts/check-keyboard-service-host.py`，预期仍 PASS（检查数会减少，记下新数）。
- [ ] **Step 2:** 删 `KeyboardService.h`、`KeyboardProbe.cpp` 的 nap 代码。`grep -n "nap" package/KeyboardService.h package/KeyboardProbe.cpp package/tests/keyboard_service_host.cpp` 只剩与 nap 试验无关的词（应当为空）。
- [ ] **Step 3:** 验证：`check-keyboard-service-host.py`、`check-wn8030-host.py`、`check-keyboard-cover-host.py`、`check-log-formats.py` 全 PASS；`cd ../UniXNU && python3 scripts/porting-record.py check --device ../UniXNU-sheng` 通过；单独编译 `KeyboardProbe.cpp`（命令见 Task 8 Step 6）`rc 0`。
- [ ] **Step 4: 提交**：`git add package/KeyboardService.h package/KeyboardProbe.cpp package/tests/keyboard_service_host.cpp porting.toml`；`git commit -m "revert(keyboard): remove the nap experiment, which did not keep the cover's input"`。

### Task 2: WN8030 认证帧与握手状态机

**Files:**
- Modify: `UniXNU-sheng/package/Wn8030.h`、`UniXNU-sheng/package/Wn8030.c`
- Test: `UniXNU-sheng/package/tests/wn8030_host.c`（`scripts/check-wn8030-host.py`）

**Interfaces:**
- Produces（`Wn8030.h`）：
  ```c
  #define WN8030_AUTH_INIT 0x31u
  #define WN8030_AUTH_S3T1 0x32u
  #define WN8030_AUTH_S5T1 0x33u
  #define WN8030_AUTH_BYTES 16u
  #define WN8030_AUTH_TIMEOUT_MS 5000u
  /* Wn8030Frame gains: */  uint8_t auth_param; const uint8_t *uid; const uint8_t *challenge;  /* set for AuthRequest / AuthInit / AuthChallenge */
  /* Authentication commands with the register byte (67 bytes): frame byte 2 is 0x4f, not the control commands' 0x4e. */
  uint32_t wn8030_auth_init(uint8_t out[1 + WN8030_COMMAND_BYTES]);
  uint32_t wn8030_auth_s3t1(uint8_t out[1 + WN8030_COMMAND_BYTES]);
  uint32_t wn8030_auth_s5t1(uint8_t out[1 + WN8030_COMMAND_BYTES], const uint8_t token[WN8030_AUTH_BYTES]);
  enum wn8030_auth_stage {Wn8030AuthIdle, Wn8030AuthSentInit, Wn8030AuthSentChallenge, Wn8030AuthWaitingToken, Wn8030AuthDone};
  enum wn8030_auth_action {Wn8030AuthNothing, Wn8030AuthSendInit, Wn8030AuthSendS3t1, Wn8030AuthAskToken, Wn8030AuthSendToken};
  struct wn8030_auth {
      uint32_t gen;                         /* bumped by wn8030_auth_reset: a token for an older gen is dropped */
      uint8_t stage;                        /* enum wn8030_auth_stage */
      uint32_t since_ms;                    /* when the current stage began */
      uint8_t uid[WN8030_AUTH_BYTES], challenge[WN8030_AUTH_BYTES], token[WN8030_AUTH_BYTES];
      uint32_t requests, unanswered, rounds, done, timeouts, stale;   /* counters for the log and ioreg */
  };
  /* One cover frame (kind AuthRequest/AuthInit/AuthChallenge; others return Nothing). ready: the token service can take a request. */
  enum wn8030_auth_action wn8030_auth_frame(struct wn8030_auth *a, const Wn8030Frame *f, uint32_t now_ms, int ready);
  /* The token service answered for gen; returns SendToken (a->token holds it) only for the current gen while WaitingToken and status 0. */
  enum wn8030_auth_action wn8030_auth_token(struct wn8030_auth *a, uint32_t gen, int status, const uint8_t token[WN8030_AUTH_BYTES], uint32_t now_ms);
  void wn8030_auth_sent_token(struct wn8030_auth *a, uint32_t now_ms);   /* stage Done, ++done */
  void wn8030_auth_reset(struct wn8030_auth *a);                          /* detach / link interrupted: ++gen, stage Idle */
  void wn8030_auth_tick(struct wn8030_auth *a, uint32_t now_ms);         /* a stage other than Idle/Done older than the timeout: Idle, ++timeouts */
  ```
- 规则：`0x24`：`++requests`；`!ready` → `++unanswered`，Nothing；否则 stage = SentInit，`++rounds`，SendInit（任何阶段都重开，含 Done：壳闲置醒来会重新要）。`0x31`：stage 不是 SentInit → Nothing；否则存 uid，stage = SentChallenge，SendS3t1。`0x32`：stage 不是 SentChallenge → Nothing；否则存 challenge，stage = WaitingToken，AskToken（调用方用 `a->gen`、`a->uid`、`a->challenge` 投递）。`wn8030_parse` 遇 `0x24`/`0x31`/`0x32` 帧把 `auth_param = frame[9]`、`uid = frame + 11`、`challenge = frame + 25` 填上（对应 kind 才填）。

- [ ] **Step 1: 写失败的测试**（`wn8030_host.c` 新增，`main` 里调用）：
  - `auth commands`：三条命令 67 字节，`out[0]==0x5c`，`out[1..8]` 等于定值头，`out[3]==0x4f`；`0x31` 的 `out[9..14]=="MIAUTH"` 且 `out[15]==0x37`（逐字节相加；设计文档原写 `0x26` 是算错了，2026-11-19 按 Linux `nanosic_wn8030_checksum8` 更正）；`0x32` 的 `out[9..12]=={0,0,0,2}`、`out[13..28]` 等于主机挑战、`out[29]==wn8030_sum8(out+3,26)`；`0x33` 的 `out[9..24]==token`、`out[25]==wn8030_sum8(out+3,22)`；其余字节为 0。
  - `auth frames parse`：构造 `0x24`（`frame[9]=0x64`）、`0x31`（`frame[11..26]=0..15`）、`0x32`（`frame[25..40]=0xa0..0xaf`）帧，断言 kind、`auth_param`、`uid`/`challenge` 指针内容。
  - `a full round`：ready=1，`0x24`→SendInit，`0x31`→SendS3t1，`0x32`→AskToken，`wn8030_auth_token(gen,0,tok)`→SendToken 且 `a.token==tok`，`sent_token` 后 stage Done、`done==1`。
  - `not ready: no answer, the next request completes`：ready=0 时 `0x24`→Nothing、`unanswered==1`；ready=1 的下一次 `0x24` 起整轮走完。
  - `a detach drops the token in flight`：走到 AskToken 记下 gen，`wn8030_auth_reset`，`wn8030_auth_token(old_gen,0,tok)`→Nothing、`stale==1`。
  - `out of order frames are ignored`：Idle 时 `0x31`、`0x32` → Nothing；SentInit 时 `0x32` → Nothing。
  - `a stuck round times out`：AskToken 后 `wn8030_auth_tick(now+4999)` 不变，`now+5000` → Idle、`timeouts==1`；之后到的 token → Nothing。
  - `an idle cover asks again`：Done 后再来 `0x24` → SendInit、`rounds==2`。
  - `a failed token`：`wn8030_auth_token(gen, -5, …)` → Nothing，stage Idle。
- [ ] **Step 2:** `python3 scripts/check-wn8030-host.py` 预期编译失败。
- [ ] **Step 3: 实现**：三条命令共用一个 `static` 打包函数（与 `wn8030_control` 相同布局，只换 `f[2]`），不要复制 `wn8030_control` 的函数体。
- [ ] **Step 4:** `check-wn8030-host.py`、`check-keyboard-cover-host.py`（iPadOS 与 macOS 两遍）PASS。
- [ ] **Step 5: 提交**：`git add package/Wn8030.h package/Wn8030.c package/tests/wn8030_host.c`；`git commit -m "feat(keyboard): add the cover authentication frames and handshake state"`。

### Task 3: QTEE 消息编解码与回调循环（`QcomTeeMsg`）

**Files:**
- Create: `UniXNU-sheng/package/QcomTeeMsg.h`、`UniXNU-sheng/package/QcomTeeMsg.c`
- Modify: `UniXNU-sheng/package/QcomScm.h`（加带 owner 和 fast 位的编码，原 `qcom_scm_fn` 不变）
- Create: `UniXNU-sheng/package/tests/qcomtee_host.c`、`UniXNU-sheng/scripts/check-qcomtee-host.py`（与 `check-touch-lid-host.py` 同样的写法）

**Interfaces:**
- Produces（`QcomScm.h`）：
  ```c
  #define QCOM_SCM_OWNER_SIP 2u
  #define QCOM_SCM_OWNER_TRUSTED_OS 50u
  static inline uint32_t qcom_scm_fn_call(int fast, uint32_t owner, uint32_t svc, uint32_t cmd);  /* bit 31 fast, bit 30 SMC64 */
  static inline uint32_t qcom_scm_args4(unsigned count, unsigned t0, unsigned t1, unsigned t2, unsigned t3);
  ```
- Produces（`QcomTeeMsg.h`）：
  ```c
  #define QTEE_OBJ_NULL 0u
  #define QTEE_OBJ_ROOT 1u
  #define QTEE_OBJ_LOCAL 0x80000000u        /* the NS bit: objects this side hosts */
  #define QTEE_OP_RELEASE 0xffffu
  #define QTEE_OP_RETAIN 0xfffeu
  #define QTEE_RESULT_CALLBACK 3u           /* response type: the out buffer holds a callback request */
  #define QTEE_MAX_ARGS 16u
  enum qtee_arg_type {QteeIB, QteeOB, QteeIO, QteeOO};
  struct qtee_arg {uint8_t type; void *buf; uint32_t size; uint32_t object;};   /* OB: size in = room, out = bytes written; OO: object out */
  /* Lays an invocation into in (args ordered IB*, OB*, IO*, OO*; returns 0, or -22 for bad order/count, -7 if it does not fit). */
  int qtee_build_invoke(uint8_t *in, uint32_t in_size, uint32_t cxt, uint32_t op, const struct qtee_arg *args, unsigned n);
  /* After success: copies each OB back (size from the message, never above the room given) and each OO object id. */
  int qtee_read_invoke(const uint8_t *in, uint32_t in_size, struct qtee_arg *args, unsigned n);
  /* A callback request in out: validates counts and every buffer arg against out_size; fills args (buf points into out). */
  struct qtee_callback {uint32_t cxt, op; unsigned n; struct qtee_arg args[QTEE_MAX_ARGS];};
  int qtee_parse_callback(uint8_t *out, uint32_t out_size, struct qtee_callback *cb);
  /* Writes result, the OB sizes (each <= the size QTEE gave) and the OO ids back into the callback message. */
  int qtee_finish_callback(uint8_t *out, uint32_t out_size, const struct qtee_callback *cb, int32_t result);
  /* Scans the async messages (from 0 when not answering a callback, else after the callback message) and zeroes that tail; returns
   * how many object releases it read. */
  unsigned qtee_drain_async(uint8_t *out, uint32_t out_size, int answering_callback);
  /* The transport and the local objects, injected so the loop runs on the host. smc: 0 = INVOKE, 1 = CB_RSP; returns 0 and the
   * response type and result, or a negative SCM error. dispatch: a callback on a local object; returns the result to send back. */
  struct qtee_session {
      uint8_t *in, *out; uint32_t in_size, out_size;
      void *ctx;
      int (*smc)(void *ctx, int callback_response, uint64_t *type, int64_t *result);
      int32_t (*dispatch)(void *ctx, struct qtee_callback *cb);
      uint32_t invokes, callbacks, releases;   /* counters */
  };
  /* Invokes cxt.op and answers every callback until QTEE returns; *result is QTEE's result (0 success). Returns 0 or the SCM error. */
  int qtee_invoke(struct qtee_session *s, uint32_t cxt, uint32_t op, struct qtee_arg *args, unsigned n, int32_t *result);
  ```
- 回调里 op 为 RELEASE/RETAIN 时，`qtee_invoke` 自己回 0，不交给 `dispatch`。`dispatch` 返回负值时按 Linux `qcomtee_msg_set_result` 的映射写回（`-12`→`-97` KMEM，其余负值→`-96` UNAVAIL，正值原样）。
- 缓存一致性和物理地址不在这一层（由 `smc` 回调负责）。

- [ ] **Step 1: 写失败的测试**（`qcomtee_host.c`，假 QTEE 是测试文件里的一个 `smc` 实现：解码 `in`，按脚本写输出或塞一个回调到 `out`）：
  - `fn ids`：`qcom_scm_fn_call(0,50,6,2)==0x72000602`、`(0,50,6,1)==0x72000601`、`(1,2,6,1)==0xc2000601`、`(0,2,0x0c,0x1c)==0x42000c1c`、`(0,2,0x0c,0x1e)==0x42000c1e`、`(1,2,0x24,3)==0xc2002403`、`(0,2,0x24,2)==0x42002402`；`qcom_scm_args4(4,2,0,2,0)==0x224`、`qcom_scm_args4(2,2,0,0,0)==0x22`。
  - `invoke layout`：`loader op 1` 的参数（IB 10 字节、IB 8 字节、OB 256、OO）→ `counts==0x1012`，`args[0].offset==align8(12+8*4)==48`，`args[1].offset==48+16`，`args[2].offset==64+8`，负载拷贝正确。
  - `results read back`：假 QTEE 把 OB 尺寸改成 11、写入字节、OO 写 `0x1234`；`qtee_read_invoke` 后 `args[2].size==11`、内容一致、`args[3].object==0x1234`；OB 回报尺寸大于给的空间 → 返回错误。
  - `callback round trip`：假 QTEE 第一次返回 type 3，在 `out` 放一个对 `0x80000000` op 0 的回调（OB 20、IO `0x80000002`、OO）；`dispatch` 填映射信息并设 OO；`qtee_invoke` 发 CB_RSP，假 QTEE 检查回填（result 0、OB 尺寸 20、OO `0x80000002`），第二次返回 type 0 结果 0；`callbacks==1`。
  - `release and retain are answered here`：回调 op `0xffff`/`0xfffe` 不调 `dispatch`，回 0。
  - `callback args outside the buffer are refused`：offset+size 超出 `out_size`、counts 超 `QTEE_MAX_ARGS` → `qtee_parse_callback` 失败，`qtee_invoke` 回 `-2`（INVALID）给 QTEE 且不调 `dispatch`。
  - `async releases are drained`：`out` 头部放一条 `{0x00010002, 0xffff, 2, ids}` → `qtee_drain_async(…,0)==2`，该区域清零；版本主号不对 → 0 并清零。
  - `scm errors stop the loop`：`smc` 返回 `-5` → `qtee_invoke` 返回 `-5`。
- [ ] **Step 2:** `python3 scripts/check-qcomtee-host.py` 预期编译失败。
- [ ] **Step 3: 实现**两个文件；`QcomScm.h` 加编码。参考 `out/reference/devauth/linux-qcomtee/{qcomtee_msg.h,core.c,async.c}` 的事实，自己写。
- [ ] **Step 4:** `check-qcomtee-host.py` PASS；`check-adsp-host.py`（用 `QcomScm.h`）仍 PASS。
- [ ] **Step 5: 提交**：`git add package/QcomTeeMsg.h package/QcomTeeMsg.c package/QcomScm.h package/tests/qcomtee_host.c scripts/check-qcomtee-host.py`；`git commit -m "feat(tee): add the QTEE object invocation codec and callback loop"`。

### Task 4: RPMB 监听器命令分发（`ShengRpmb`）

**Files:**
- Create: `UniXNU-sheng/package/ShengRpmb.h`、`UniXNU-sheng/package/ShengRpmb.c`
- Create: `UniXNU-sheng/package/tests/devauth_host.c`（本任务先放 RPMB 部分，Task 5 往里加）、`UniXNU-sheng/scripts/check-devauth-host.py`（编 `tests/devauth_host.c`、`ShengRpmb.c`，Task 5 再加 `ShengDevauth.c`、`QcomTeeMsg.c`）

**Interfaces:**
- Produces（`ShengRpmb.h`）：
  ```c
  #define SHENG_RPMB_LISTENER 0x2000u
  #define SHENG_RPMB_BUF_LEN 20040u          /* TZ_MAX_BUF_LEN */
  #define SHENG_RPMB_FRAME 512u
  struct sheng_rpmb_storage {
      void *ctx;
      int (*info)(void *ctx, uint32_t *sectors512, uint32_t *rel_wr_count);
      /* to_device 1: SECURITY PROTOCOL OUT of frames*512 bytes from buf; 0: SECURITY PROTOCOL IN into buf. 0 or an error. */
      int (*transfer)(void *ctx, int to_device, void *buf, uint32_t frames);
  };
  struct sheng_rpmb_stats {uint32_t inits, reads, writes, partitions, errors, last_cmd; int32_t last_status;};
  /* One listener request at buf[0..len) (request and response in place). Returns 0 (a response was written) or -1 (unknown command,
   * buffer too small); the response status carries storage errors. */
  int sheng_rpmb_dispatch(const struct sheng_rpmb_storage *st, uint8_t *buf, uint32_t len, struct sheng_rpmb_stats *stats);
  ```
- 读写的分批和帧序照 Global Constraints；`num_sectors == 0`、`req_buff_offset + num_sectors*512 > len`、响应 `20 + 数据 > len`、`rel_wr_count == 0` 都在调存储前返回错误状态（`-1`）。写批的结果帧（`SPI` 读回的 512 字节）拷进响应数据区；读的数据拷进响应数据区。

- [ ] **Step 1: 写失败的测试**（假存储记录每次 `transfer` 的方向和帧数，可注入失败）：
  - `init v1 and v2`：`info` 给 `sectors=4096, rel_wr=2`；v1 响应 20 字节 `{0x101,1,0,4096,2}`；v2 40 字节且 `dev_type==9`；`info` 失败 → `status==-1`。
  - `read in batches`：`num_sectors=5`、`rel_wr=2` → 三批：每批 `SPO 1 帧` + `SPI 2/2/1 帧`；响应 `res_off==20`、`res_len==5*512`，数据就是假存储给的。
  - `write in batches`：`num_sectors=3`、`rel_wr=2` → 两批，每批 `SPO n 帧`、`SPO 1 帧（末两字节 00 05，其余 0）`、`SPI 1 帧`；响应数据是最后的结果帧。
  - `partition`：响应 `{0x104, -1, 0, 16}`。
  - `oversized request is refused before storage`：`req_buff_offset` 越界、`num_sectors` 使数据超 20040、`len < 20040` → 无 `transfer` 调用，错误状态或 `-1`。
  - `storage failure is a status`：第二批 `transfer` 失败 → 响应 `status != 0`，`errors==1`。
- [ ] **Step 2:** `python3 scripts/check-devauth-host.py` 预期编译失败。
- [ ] **Step 3: 实现**。参考 `out/reference/devauth/minkipc/listeners/librpmbservice/{rpmb_service.h,rpmb_service.c,rpmb_ufs.c,rpmb.c}`。
- [ ] **Step 4:** `check-devauth-host.py` PASS。
- [ ] **Step 5: 提交**：`git add package/ShengRpmb.h package/ShengRpmb.c package/tests/devauth_host.c scripts/check-devauth-host.py`；`git commit -m "feat(tee): add the RPMB listener for the secure world"`。

### Task 5: `devauth` 会话编排（`ShengDevauth`）

**Files:**
- Create: `UniXNU-sheng/package/ShengDevauth.h`、`UniXNU-sheng/package/ShengDevauth.c`
- Modify: `UniXNU-sheng/package/tests/devauth_host.c`、`UniXNU-sheng/scripts/check-devauth-host.py`

**Interfaces:**
- Consumes: Task 3 的 `qtee_session`/`qtee_invoke`/`qtee_callback`；Task 4 的 `sheng_rpmb_dispatch`/`sheng_rpmb_storage`。
- Produces（`ShengDevauth.h`）：
  ```c
  #define SHENG_DEVAUTH_PRIMORDIAL 0x80000000u
  #define SHENG_DEVAUTH_RPMB_CBO 0x80000001u
  #define SHENG_DEVAUTH_RPMB_MEM 0x80000002u
  #define SHENG_DEVAUTH_CLIENT_REGISTER_LISTENER 87u
  #define SHENG_DEVAUTH_CLIENT_APP_LOADER 122u
  #define SHENG_DEVAUTH_OFFLINE_TOKEN 0x2020u
  #define SHENG_DEVAUTH_FS_UNAVAILABLE 0xaa00000du
  enum sheng_devauth_stage {DevauthNone, DevauthClientEnv, DevauthListener, DevauthLoaded, DevauthFailed};
  struct sheng_devauth {
      struct qtee_session qtee;                 /* in/out buffers, smc set by the caller; dispatch set by sheng_devauth_init */
      struct sheng_rpmb_storage storage;
      uint8_t *rpmb; uint32_t rpmb_size; uint64_t rpmb_pa;     /* the listener's shared memory (>= SHENG_RPMB_BUF_LEN) */
      void (*sleep_ms)(void *ctx, uint32_t ms);                /* primordial SLEEP / YIELD */
      uint32_t client_env, register_obj, loader, app;
      uint8_t stage;
      int32_t last_result; int last_scm;        /* what the failing step got */
      uint8_t failed_step;
      struct sheng_rpmb_stats rpmb_stats;
      uint32_t tokens, token_failures;
  };
  void sheng_devauth_init(struct sheng_devauth *d);   /* sets qtee.dispatch and qtee.ctx = d */
  int sheng_devauth_open(struct sheng_devauth *d);                                   /* ROOT op 5 → client_env; listener registration */
  int sheng_devauth_load(struct sheng_devauth *d, const uint8_t *elf, uint32_t size); /* loader op 1 → app */
  int sheng_devauth_token(struct sheng_devauth *d, const uint8_t uid[16], const uint8_t challenge[16], uint8_t token[16]);
  /* exposed for the test: the 128-byte 0x2020 request */
  void sheng_devauth_request(const uint8_t uid[16], const uint8_t challenge[16], uint8_t req[128]);
  ```
- `dispatch`：primordial（MAP_REGION 写 `{rpmb_pa, rpmb_size, 6}`、OO `0x80000002`；YIELD `sleep_ms(1)`；SLEEP `sleep_ms(IB 的 u32)`）；`0x80000001` op 0 → `sheng_rpmb_dispatch(&storage, rpmb, rpmb_size, &rpmb_stats)` 后按定值填 OB/OO，op 1 → 0；`0x80000002` 上的任何 op → 0；其它对象 → `-2`。
- 每步失败记 `failed_step`（1 client_env、2 open listener service、3 register、4 open loader、5 load、6 token）、`last_result`、`last_scm`，`stage = DevauthFailed`。

- [ ] **Step 1: 写失败的测试**（在 `devauth_host.c` 里写一个按序列打脚本的假 QTEE：每次 INVOKE 解码 `cxt/op/counts` 并断言与 Global Constraints 的调用序列一致，返回下一个 OO 对象号；在 `register` 和 `token` 两步之间插入回调：一次 MAP_REGION、一次 RPMB INIT 请求（把 `0x101` v2 请求写进 `rpmb`）、一次 release 异步消息）：
  - `request layout`：`sheng_devauth_request` 的 128 字节：`[0..3]=01 00 00 00`、`[4..7]=20 20 00 00`、`[12..43]` 是 uid `{0x00,0x01,…,0x0f}` 的 `"000102030405060708090A0B0C0D0E0F"`、`[44..51]="00000002"`、`[52..67]=challenge`、其余 0。
  - `open, load and one token`：三个函数依次成功，`stage==DevauthLoaded`，假 QTEE 记录的 invoke 序列和 counts 与定值完全一致（`0x1100`、`0x1001`(87)、`0x0201`(0x2000, IO 0x80000001, 0x80000002)、`0x1001`(122)、`0x1012`（IB[1] 是 8 字节 `"devauth\0"`）、`0x0424`（IB[3]==1，IO 全 0））；回调后 `rpmb_stats.inits==1`；`token` 等于假 QTEE 放在 `rsp_out[8..23]` 的字节。
  - `fs listener missing is fine`：`rsp_out[0..3] = 0xaa00000d` 仍返回令牌；`0x12345678` → 失败，`token_failures==1`。
  - `a failing step is recorded`：让 `loader op 1` 返回结果 `5` → `sheng_devauth_load` 失败，`failed_step==5`、`last_result==5`、`stage==DevauthFailed`。
  - `map region gives the listener memory`：MAP_REGION 回调的 OB 是 `{rpmb_pa, rpmb_size, 6}`，OO `0x80000002`。
- [ ] **Step 2:** `check-devauth-host.py` 预期编译失败。
- [ ] **Step 3: 实现**。
- [ ] **Step 4:** `check-devauth-host.py`、`check-qcomtee-host.py` PASS。
- [ ] **Step 5: 提交**：`git add package/ShengDevauth.h package/ShengDevauth.c package/tests/devauth_host.c scripts/check-devauth-host.py`；`git commit -m "feat(keyboard): compute the cover's offline token with the devauth application"`。

### Task 6: `ShengUfs` 的 RPMB 接口（子模块）

**Files:**
- Modify: `UniXNU-sheng/drivers/ShengUfs/RootCommands.h`（新的不毒化的 RPMB 命令路径和描述符查询）
- Modify: `UniXNU-sheng/drivers/ShengUfs/NativeUfs.cpp`（两个 `extern "C"` 导出）
- Modify: `UniXNU-sheng/drivers/ShengUfs/tests/RootCommandsBridge.cpp`、`tests/RootCommands.cpp`（主机模型里加 WLUN `0xC4` 的 SPO/SPI 与描述符读取，故障注入）
- Modify: `UniXNU-sheng/drivers/ShengUfs/README.md`（一段说明）

**Interfaces:**
- Produces（`NativeUfs.cpp`，供 `ShengDevauthProbe.cpp` 以 `weak_import` 引用）：
  ```c++
  extern "C" int native_ufs_rpmb_info(uint32_t *sectors512, uint32_t *rel_wr_count);   // 0 or an IOReturn-style error
  extern "C" int native_ufs_rpmb_transfer(int to_device, void *buf, uint32_t frames); // 1 <= frames <= kDataMax / 512
  ```
- `info`：池化槽（`hostSlotTake`）发 QUERY READ DESCRIPTOR（opcode `0x01`）读 Device（`0x00`）、Geometry（`0x07`，`bRPMB_ReadWriteSize` 在第 23 字节）、Unit（`0x02`，index `0xC4`）；UFS 规范版本（Device 描述符 `wSpecVersion`，第 16–17 字节大端）`< 0x300` 时 `sectors512 = qLogicalBlockCount(Unit[11..18] 大端) / 2`（按 4 KiB 逻辑块折算成 512 字节扇区，实现者对照 `out/reference/devauth/minkipc/listeners/librpmbservice/rpmb_ufs.c` 的做法核对字节位置），`>= 0x300` 时 `sectors512 = Unit[19] * 256`（同样核对）；之后对 LUN `0xC4` 发 `TEST UNIT READY` 至多 3 次清掉 `UNIT ATTENTION`。
- `transfer`：池化槽，12 字节 CDB（定值），方向 1 时先把 `frames*512` 字节拷进槽的数据区；`UNIT ATTENTION`（状态 `0x02`、sense key `0x06`）重试一次；方向 0 时把数据区拷回 `buf`。
- **不毒化**：RPMB 命令和描述符查询走一条新的等待/校验路径，任何响应头不对、短包、sense 长度不对、超时都只返回错误码，不调 `hostProtocolError`，不改 `gHost.ready`/`gHost.poisoned`。但已在隔离态（`gHost.poisoned`）或没就绪时直接返回 `kIOReturnNotReady`。不发 `REQUEST SENSE`。
- 实现者先读 `drivers/ShengUfs/AGENTS.md`、`README.md` 的 Tests 一节和 `RootCommands.h` 里 `hostScsiIssue`/`hostScsiAwait`/`hostQueryRead`/`hostSlotTake`。

- [ ] **Step 1: 写失败的测试**（`tests/RootCommands.cpp`：主机模型对 `cmd[2]==0xC4` 的 `0xB5`/`0xA2` 记下数据并回放，对 QUERY READ DESCRIPTOR 回固定描述符）：
  - `rpmb info`：Device 描述符 `wSpecVersion=0x0310`、Unit `[19]=0x40`、Geometry `[23]=2` → `sectors512==0x4000`、`rel_wr_count==2`；模型看到 TEST UNIT READY 到 LUN `0xC4`。
  - `rpmb transfer`：方向 1 的 2 帧数据原样进模型；方向 0 从模型回读；CDB 字节与定值一致。
  - `rpmb faults never quarantine the host`：分别注入 `CheckCondition`、`Residual`、`Tag`、`SenseLength`、`Timeout`，`native_ufs_rpmb_transfer` 返回非 0，之后 `ufs_test_poisoned()==false`，`ufs_test_read(0,1,32,…)==0`。
  - `unit attention is retried once`：第一次回 `0x02` + sense key 6，第二次成功 → 返回 0。
- [ ] **Step 2:** `clang++ -std=c++17 -Wall -Wextra -Werror -fsanitize=address,undefined -g tests/RootCommands.cpp -o $TMPDIR/ufs/rc && $TMPDIR/ufs/rc` 预期编译失败或断言失败。
- [ ] **Step 3: 实现**。
- [ ] **Step 4:** 同一命令两行 `PASS:`；`python3 tests/check_root_path_host.py --output $TMPDIR/ufs-root` PASS。
- [ ] **Step 5: 提交（子模块，`main`）**：`git -C drivers/ShengUfs switch main`（若还在 `9d527ae` 的分离头上；两者内容相同），`git -C drivers/ShengUfs add RootCommands.h NativeUfs.cpp tests/RootCommandsBridge.cpp tests/RootCommands.cpp README.md`；`git -C drivers/ShengUfs commit -m "feat(shengufs): add RPMB transfers that never quarantine the host"`。

### Task 7: 内核探针 `ShengDevauthProbe.cpp`、构建接入和固件

**Files:**
- Create: `UniXNU-sheng/package/ShengDevauthProbe.cpp`
- Modify: `UniXNU-sheng/package/LegacyDisplayProbe.cpp`（`native_legacy_display_late_probe()` 里 `sheng_keyboard_probe()` 之前 `if (sheng_devauth_probe) sheng_devauth_probe();`，`weak_import` 声明）
- Modify: `UniXNU-sheng/scripts/build-gop-legacy-display-27.py`（`ShengDevauthProbe` 进 `compile_cpp` 列表，`QcomTeeMsg`、`ShengRpmb`、`ShengDevauth` 进 `compile_c` 列表，新文件进 `sources`）
- Modify: `UniXNU-sheng/proprietary-files.txt`（`# Auth` 段）
- Create: `UniXNU-sheng/scripts/stage-devauth-firmware.py`；Modify: `UniXNU-sheng/scripts/stage-video-firmware.py`（两者共用的部分提到 `scripts/stage_firmware.py` 的一个函数里，两个脚本各十几行，不复制函数体）
- Modify: `UniXNU-sheng/board.toml`（`firmware_tools` 加 `scripts/stage-devauth-firmware.py`）
- Modify: `UniXNU-sheng/drivers/ShengUfs`（子模块指针，Task 6 的提交）

**Interfaces:**
- Consumes: Task 3/4/5 的 C 接口；Task 6 的 `native_ufs_rpmb_info`/`native_ufs_rpmb_transfer`。
- Produces（`extern "C"`，`KeyboardProbe.cpp` 以 `weak_import` 引用）：
  ```c++
  extern "C" void sheng_devauth_probe(void);      // keyboard=1 and keyboard-auth != 0: starts the "devauth" thread
  extern "C" bool sheng_devauth_ready(void);      // the application is loaded and the thread takes requests
  // Queues one request (one slot; a newer request replaces an unstarted one). done runs on the devauth thread.
  extern "C" bool sheng_devauth_submit(uint32_t gen, const uint8_t uid[16], const uint8_t challenge[16],
                                       void (*done)(void *ctx, uint32_t gen, int status, const uint8_t token[16]), void *ctx);
  extern "C" volatile uint32_t native_devauth_stats[16];   // [0] stage, [1] failed step, [2] last result, [3] last scm, [4] tokens,
      // [5] token failures, [6] callbacks, [7] rpmb inits, [8] reads, [9] writes, [10] rpmb errors, [11] shm bridge (0 none, 1 yes),
      // [12] firmware waits, [13] waitq sleeps, [14] requests, [15] ms of the last token
  ```
  文件作用域里有一行 `const char kDevauthFirmware[] = "/private/var/ngpu/firmware/qcom/sm8550/sheng/devauth.mbn";`（单独一行，`stage-devauth-firmware.py` 用正则读它，与视频脚本读 `VideoProbe.cpp` 的 `kFirmware` 同法）。
- 线程流程：探 `INVOKE(0,0,0,0)`（`x0 == -1`（`QCOM_SCM_ERROR`，Linux 映射成 `-EIO`）表示 QTEE 不认这个调用，即停，`[1]=1`；其它返回值——包括因空缓冲而报的参数错——都说明调用存在）；`IS_CALL_AVAIL(SHM_BRIDGE_ENABLE)` 和 `ENABLE` 决定要不要 `CREATE` 三块内存；分配三块内存；`sheng_devauth_open`；等固件文件；读进临时堆缓冲拷到 `in_shm` 的负载里（`qtee_build_invoke` 会拷，所以直接把读出的缓冲传进去），`sheng_devauth_load` 后释放临时缓冲；`ready = true`；之后在邮箱上睡，有请求就 `sheng_devauth_token` 并回调 `done`。每个阶段打一行 `sheng devauth:` 日志（只有阶段、结果码、计数，无 UID）。
- **裁定（WAITQ）**：不挂 WAITQ 中断。`x0 == 2` 时 `IOSleep(10)` 后发 `WAITQ_RESUME`（`0x42002402`，`x1 = 1`，`x2 = smc_call_ctx`），累计 5 s 仍睡就失败；`[13]` 计次数。理由：SM8550 的 Linux 设备树没有 SCM 的 waitq 中断，`sheng_devauth` 在 Linux 上照样工作；代价：若 QTEE 真要 waitq，每次等待多 10 ms，或在 5 s 后认证失败并在日志里看到 `waitq`。
- **裁定（iPadOS）**：只接 macOS 27 构建脚本。代价：iPadOS 上键盘壳照旧 7 次后锁死。
- `smc` 回调：`dc civac` in/out/rpmb 三块（`cleanToPoc` 同 `AdspProbe.cpp` 的写法，函数在本文件里另写一份同名 static；不跨文件改 `AdspProbe.cpp`），SMC，再 `dc civac`。
- `storage` 回调接 `native_ufs_rpmb_*`；两者任一不存在（weak import 为空）则 `info` 返回错误。

- [ ] **Step 1:** 固件：`proprietary-files.txt` 加 `# Auth` 段（先不写指纹行），运行 `python3 scripts/extract-files.py --help` 看用法，把 `qcom/sm8550/sheng/devauth.mbn` 拉进 `.cache/firmware/`（要联网，关沙箱；只下载这一个文件），`shasum -a 256` 实测，与设计文档的值比较，一致就写入指纹行；不一致就停下报告。确认 `git status` 里没有 `.cache`。
- [ ] **Step 2:** `stage_firmware.py` + 两个脚本 + `board.toml`；运行 `python3 scripts/stage-devauth-firmware.py $TMPDIR/stage-auth` 和 `python3 scripts/stage-video-firmware.py $TMPDIR/stage-video`，各自打印 `Staged …` 且 `report.json` 正确。
- [ ] **Step 3:** 写 `ShengDevauthProbe.cpp`、改 `LegacyDisplayProbe.cpp`、改构建脚本。
- [ ] **Step 4:** 验证：`check-qcomtee-host.py`、`check-devauth-host.py`、`check-log-formats.py` PASS；单独编译 `ShengDevauthProbe.cpp` 和 `LegacyDisplayProbe.cpp`（命令见 Task 8 Step 6，`-I ../UniXNU-sheng/package`；`LegacyDisplayProbe.cpp` 若因生成的 ABI 头编不了，如实记录）`rc 0`，`strings` 里有 `sheng devauth:` 的日志串。
- [ ] **Step 5: 提交**：`git add package/ShengDevauthProbe.cpp package/LegacyDisplayProbe.cpp scripts/build-gop-legacy-display-27.py proprietary-files.txt scripts/stage_firmware.py scripts/stage-devauth-firmware.py scripts/stage-video-firmware.py board.toml drivers/ShengUfs`；`git commit -m "feat(keyboard): run the devauth application in the secure world from a kernel thread"`。

### Task 8: 键盘线程接入认证

**Files:**
- Modify: `UniXNU-sheng/package/KeyboardProbe.cpp`
- Modify: `UniXNU-sheng/porting.toml`（`keyboard` 区：findings 写认证的实现、`limits` 里"Cover authentication … not implemented"改掉，加 host 证据）

**Interfaces:**
- Consumes: Task 2 的 `wn8030_auth_*`、`wn8030_auth_init/s3t1/s5t1`；Task 7 的 `sheng_devauth_ready`、`sheng_devauth_submit`。
- `Keyboard` 加 `struct wn8030_auth auth;` 和邮箱回写区 `volatile uint32_t tokenGen; volatile int tokenStatus; uint8_t tokenBytes[16]; volatile uint32_t tokenSeq; uint32_t tokenSeen;`。
- `handleFrame()` 里 `0x24/0x31/0x32` 帧：`wn8030_auth_frame(&kb->auth, &f, now, sheng_devauth_ready && sheng_devauth_ready() && authEnabled)`，按动作发 `0x31`/`0x32`（`writeBuffer`），或 `sheng_devauth_submit(kb->auth.gen, kb->auth.uid, kb->auth.challenge, tokenDone, nullptr)`。保留现有的 `logAttach("asks for authentication", now)` 行和 `bump(15)`。
- `tokenDone`（在 devauth 线程上）：写 `tokenGen/tokenStatus/tokenBytes`，`__atomic_add_fetch(&tokenSeq, 1)`，`thread_wakeup(&gWake)`。
- `serve()` 循环：`tokenSeq != tokenSeen` 时调 `wn8030_auth_token(...)`，SendToken 就 `writeBuffer(wn8030_auth_s5t1)`，成功则 `wn8030_auth_sent_token`、`kb->service.statePending = kb->link.attached`，打 `IOLog("sheng keyboard: cover authenticated (gen %u, ms %u, auth %d)\n", …)`；失败打一行 `sheng keyboard: cover authentication failed (gen %u, status %d, step %u)`（`step` 取 `native_devauth_stats[1]`，弱引用为空时 0）。每轮循环 `wn8030_auth_tick(&kb->auth, now)`；`serve()` 的唤醒条件加上 `tokenSeq != tokenSeen`。
- `detachCover()`、`interruptCover()` 调 `wn8030_auth_reset(&kb->auth)`。
- `keyboard-auth` 启动参数：`sheng_keyboard_probe` 里读，默认 1。
- 不改 `ShengTouchpadTiming` 的 29 个字（`local-tools/touchpad-timing.py` 依赖）；认证计数放进 `native_keyboard_stats` 现有的 `[15]` 不够时，新开 `extern "C" volatile uint32_t native_keyboard_auth[8]`（requests、unanswered、rounds、done、timeouts、stale、last gen、last ms）。

- [ ] **Step 1:** 实现上面的接入。
- [ ] **Step 2:** `check-wn8030-host.py`、`check-keyboard-service-host.py`、`check-keyboard-cover-host.py`、`check-log-formats.py` PASS。
- [ ] **Step 3:** `porting.toml` 更新；`cd ../UniXNU && python3 scripts/porting-record.py check --device ../UniXNU-sheng` 通过。
- [ ] **Step 4:** 单独编译（构建盘挂着）：`cd ../UniXNU && python3 -I local-tools/kernel-compile-check.py ../UniXNU-sheng/package/KeyboardProbe.cpp --tree /Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos/tree --out $TMPDIR/kcc -I ../UniXNU-sheng/package -I drivers/QcomGeniSpi` → `rc 0`，警告数不多于改动前（先跑一次记下基线）；`strings $TMPDIR/kcc/KeyboardProbe.o | grep 'cover authenticated'`。
- [ ] **Step 5: 提交**：`git add package/KeyboardProbe.cpp porting.toml`；`git commit -m "feat(keyboard): answer the cover's authentication with the devauth token"`。

### Task 9: 构建镜像并更新交接文档

- [ ] 挂构建盘、`scripts/check-env.sh`；把 `141-22233-021.dmg` 只读挂到系统盘目录；`cd UniXNU && ./unixnu build kernel payload --os macos-27 --data-ramdisk <output>/runtime/data.dbr`，日志 `UniXNU/out/build-logs/cdN-build.log`，退出码 0、warning/error 0 处；另存内核和基础载荷、记溯源、做 `s2` 变体（`enable-jobs=com.openssh.sshd`）、打 v4 镜像、`bootimg-contents.py --payload` 核对；`macho-string-section.py` 核对 `sheng devauth:` 和 `sheng keyboard: cover authenticated` 在 `com.apple.kernel:__TEXT,__cstring`；载荷里有 `firmware/qcom/sm8550/sheng/devauth.mbn`（`report.json` 或载荷清单）。
- [ ] 更新 `HANDOFF.md`（"现在的状态"、"等用户定的"第 13 项、问题记录第 1 条）：做了什么、裁定（WAITQ、iPadOS）、上机要看的（`sheng devauth:` 各阶段日志、`native_devauth_stats`、`cover authenticated`、30 分钟以上不锁死、分离重吸和合盖开盖后再认证）。**Not run on hardware。** 提交工作区仓库。
