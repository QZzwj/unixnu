# 设计文档：小米平板 6S Pro（sheng）磁吸键盘壳 XNU 全内核态 `devauth` 认证方案

- 日期：2026-11-19
- 状态：已实现（2026-11-20，用户 2026-11-19 晚下令按 4carbon 的方案实现；计划 `docs/superpowers/plans/2026-11-19-keyboard-devauth.md`；Not run on hardware）
- 目标环境：小米平板 6S Pro（`sheng`，SM8550，12 GiB 本机配置及 8 GiB 通用配置），UniXNU `macos-27.3-26C5035r`（核心代码兼容 `ipados-27.0.1-24A446`）
- 涉及仓库与范围：
  - `UniXNU-sheng/drivers/ShengUfs`（子模块）：`RootCommands.h`、`NativeUfs.cpp` 及主机单测（新增仅内核内部调用的窄 UFS 描述符查询与 RPMB WLUN `0xC4` 帧收发接口）
  - `UniXNU-sheng`：`package/KeyboardService.h`、`package/KeyboardProbe.cpp`、`package/Wn8030.h`、`package/Wn8030.c`、`package/QcomScm.h`、`package/QcomTeeMsg.h`、`package/QcomTeeMsg.c`、`package/ShengRpmb.h`、`package/ShengRpmb.c`、`package/ShengDevauth.h`、`package/ShengDevauth.c`、`package/ShengDevauthProbe.cpp`、`package/LegacyDisplayProbe.cpp`、`proprietary-files.txt`、`scripts/stage-devauth-firmware.py`、`board.toml`、`scripts/build-gop-legacy-display-27.py`、`scripts/build-gop-legacy-display.py`、配套 ASan+UBSan 主机测试与 `porting.toml`

---

## 1. 背景与目标（Intent & Why）

在 `cd21` 与 `cd24-nap` 的实机运行取证中已 100% 证实：小米平板 6S Pro 的磁吸键盘壳内含独立控制器（Nanosic `0x38`，经背部 3 针 Pogo Pin 常电供电并与主板侧 I2C9 桥接芯片 `WN8030` 单线通信），每次上电吸合或从自身低功耗休眠被唤醒后，都会按约 `60.4 s` 间隔向平板发出 **1 次初始认证请求 `0x24 (00 30)` + 6 次重复认证请求 `0x24 (64 94)`**；若连续 **7 次**未获应答，壳内控制器即主动关闭键盘矩阵（`0x05`/`0x06`）与触控板（`0x19`）输入上报，直到物理分离断电重吸为止。同时，`cd24-nap` 实机证伪了拉低主板 GPIO 57（`PinSleep`）500 ms 的小睡试验——该引脚仅休眠主板桥 `0x18`，无法使 Pogo 常电供电的壳内控制器 `0x38` 复位。

本方案的目标是：**撤除已证伪的 `keyboard-nap` 试验代码，在 XNU 内核中完整打通 `WN8030` 双向认证握手、高通 QTEE `SMCINVOKE` 对象传输、UFS RPMB（`0x2000`）回调监听与 `devauth.mbn`（`0x2020`）离线令牌计算**，使磁吸键盘壳在开机锁屏输密码阶段及整个日常使用周期内一次认证通过、永久不断流。

---

## 2. 范围界定（Goals, Non-Goals & Anti-Goals）

### 2.1 目标（Goals）
1. **撤除无效试验代码**：移除 `KeyboardService.h` 与 `KeyboardProbe.cpp` 中的 `keyboard-nap` / `keyboard-nap-ms` 逻辑与测试，保持代码库干净。
2. **完成 `WN8030` 双向认证协议栈**：收到壳发来的 `0x24` 后，驱动自动走完 `0x31 ("MIAUTH") → 0x32 (challenge) → 0x33 (token)` 四步握手，并在认证通过后自动同步一次背光与输入状态（`statePending = true`）；支持重吸、链路恢复及壳闲置唤醒后的再次认证。
3. **全内核态 QTEE + RPMB + `devauth` 闭环**：在 `UniXNU-sheng/package/` 内通过单一专用工作线程完成 QTEE `SMCINVOKE` 对象调用、共享内存桥（`SHM_BRIDGE` 自适应探测）、RPMB `0x2000` CBO 监听器注册及 `devauth.mbn` 加载与 `0x2020` 令牌计算；锁屏登录前即可生效，且双系统（macOS 27 / iPadOS 27）可直接共用。
4. **合规复用本机固件管线**：在 `proprietary-files.txt` 登记 `qcom/sm8550/sheng/devauth.mbn` 的 SHA-256 指纹，经 `extract-files.py` 拉取至本地 `.cache/firmware/`（git 忽略），由 `stage-devauth-firmware.py` 打包进载荷 `/private/var/ngpu/firmware/qcom/sm8550/sheng/devauth.mbn`。

### 2.2 非目标（Non-Goals）
1. **通用多进程用户态 TEE 子系统**：不向用户态暴露 `/dev/tee*`、`IOUserClient` 或通用多租户对象句柄表，不为任意第三方 TA 提供用户态加载通道。
2. **QTEE 文件系统监听器（`/persist` `0x2001`）**：参考实测确认 `devauth` 执行 `0x2020` 时缺文件系统监听器会返回非致命状态码 `0xaa00000d`（仅跳过将键盘 UID 写入 `/persist` 缓存），响应缓冲区 `+8..+23` 仍返回合法 16 字节离线令牌，故不实现 FS 监听器。
3. **触控屏 `0x1d` 手写笔帧过滤与苹果原生触控板模拟（方案 A）**：这两项各有独立问题记录与设计计划，与本方案修改面正交（若与触控板方案 A 先后合入，仅在 `Wn8030.h/.c` 各自增减独立函数），不在本方案混改。

### 2.3 禁区与反目标（Anti-Goals）
1. **严禁将厂商二进制或敏感标识入库**：`devauth.mbn` 严禁进入任何 git 仓库；代码、测试与日志中严禁写入本机芯片号或真实键盘 UID 原文（日志最多打印认证阶段、状态码与计数器，不打印键盘唯一 UID）。
2. **严禁抄袭无许可证代码**：协议常量与结构体布局仅依据 Linux GPL 参考资料研读及 Qualcomm BSD-3-Clause 开源仓库（`qualcomm/minkipc`、`quic/quic-teec`）规范独立编写为自有 `BSD-2-Clause-Patent` 纯 C 模块，绝不复制无许可证仓库的源码。
3. **严禁毒化 `ShengUfs` 传输状态**：RPMB WLUN `0xC4` 的探测、描述符读取或 `UNIT ATTENTION` 重试遇到非零 SCSI/Query 状态时，**绝不可调用会将 `gHost.poisoned = true` 置位的 `hostProtocolError()`**，确保任何 RPMB 失败最坏只令键盘认证降级而不影响根卷与 Data 卷读写。
4. **严禁阻塞 `KeyboardProbe` 实时输入线程**：QTEE SMC 调用、固件 VFS 读取与 UFS RPMB I/O 必须在独立的 `ShengDevauthProbe` 内核线程上异步执行，`keyboardThread` 只做无阻塞投递与唤醒收包，保证认证期间触控板（13 ms/帧）与霍尔传感器零卡顿。

---

## 3. 核实的硬件与协议约束（Verified Protocol & Hardware Facts）

### 3.1 `WN8030` 认证帧协议（对照 `hid-nanosic-wn8030.c`）
- **关键帧头差异**：普通控制命令（`0x21`/`0x23`/`0x25`/`0x2e`）第 2 字节（寄存器 `0x5c` 后的 `f[2]`）为 **`0x4E`**，而**所有认证下行命令（`0x31`/`0x32`/`0x33`）的 `f[2]` 必须为 `0x4F`**！其余帧结构一致：写寄存器 `0x5c` + 66 字节负载（共 67 字节），校验和 `f[8 + len] = wn8030_sum8(f + 2, 6 + len)`。
- **四步交互字节布局**：
  1. **壳 → 主机 `0x24`（`Wn8030AuthRequest`）**：`frame[0]=0x57`, `frame[3] ∈ {0x22,0x23,0x24}`, `frame[5..7]={0x38,0x80,0x24}`；`frame[9]` 为 `0x00`/`0x01`（初次）或 `0x64`（每 ~60.4 s 重复请求）。
  2. **主机 → 壳 `0x31`（`xm_auth_init`）**：`f[0..7] = {0x32, 0x00, 0x4f, 0x31, 0x80, 0x38, 0x31, 0x06}`，`f[8..13] = {'M','I','A','U','T','H'}`，`f[14] = wn8030_sum8(f + 2, 12)`（`0x37`；原写 `0x26` 是算错了，2026-11-19 实现时按 Linux 驱动的逐字节相加核对更正）。
  3. **壳 → 主机 `0x31`（`Wn8030AuthInit`）**：`frame[5..7] = {0x38, 0x80, 0x31}`，**`frame[11..26]` 为 16 字节键盘壳 `uid[16]`**。
  4. **主机 → 壳 `0x32`（`xm_auth_s3t1`）**：`f[0..7] = {0x32, 0x00, 0x4f, 0x31, 0x80, 0x38, 0x32, 0x14}`（负载 20 字节），`f[8..11] = {0x00, 0x00, 0x00, 0x02}`（离线密钥槽 2），`f[12..27]` 填实机验证过的固定 16 字节主机挑战常量 `{0x80, 0x3d, 0x84, 0x36, 0x29, 0x82, 0xde, 0x6a, 0x0e, 0x68, 0x1d, 0x3d, 0x6b, 0x32, 0xa5, 0xa6}`，`f[28] = wn8030_sum8(f + 2, 26)`。
  5. **壳 → 主机 `0x32`（`Wn8030AuthChallenge`）**：`frame[5..7] = {0x38, 0x80, 0x32}`，**`frame[25..40]` 为 16 字节壳随机挑战 `challenge[16]`**。
  6. **主机 → 壳 `0x33`（`xm_auth_s5t1`）**：`f[0..7] = {0x32, 0x00, 0x4f, 0x31, 0x80, 0x38, 0x33, 0x10}`（负载 16 字节），`f[8..23] = token[16]`，`f[24] = wn8030_sum8(f + 2, 22)`；发送成功后置 `service.statePending = true` 重新同步键盘背光与指示灯状态。

### 3.2 ARM SMCCC / Qualcomm SCM 与内存桥约束（对照 `arm-smccc.h`、`qcom_scm.c`、`MemoryMapLib.c`）
- **UEFI 预留区已就绪**：`uefi-sheng` 的 `MemoryMapLib.c` 已将 `qtee-region@d8300000`（`5 MiB`）与 `ta-region@d8800000`（`138 MiB`）标为 `Reserv`，XBL/ABL 已在进内核前完成 QTEE 与 TA 区域初始化。
- **SMCCC Function ID 编码**：`fn = (type << 31) | (1u << 30 /* SMC64 */) | ((owner & 0x3f) << 24) | ((svc & 0xff) << 8) | (cmd & 0xff)`：
  - **QTEE 对象调用（注意 `owner = ARM_SMCCC_OWNER_TRUSTED_OS = 50 = 0x32`，非 SiP `2`！）**：
    - `QCOM_SCM_SMCINVOKE_INVOKE`：`type = 0 (STD)`, `owner = 50`, `svc = 0x06`, `cmd = 0x02` → **`0x72000602`**，`x1 = qcom_scm_args(4, RW, VAL, RW, VAL) = 0x0224`，`x2 = in_paddr`, `x3 = in_size`, `x4 = out_paddr`, `x5 = out_size`；返回 `x0 = scm_rc`，`x1 = response_type`（`3` 表示 `QCOMTEE_RESULT_INBOUND_REQ_NEEDED` 回调请求），`x2 = (int64_t)invoke_result`。
    - `QCOM_SCM_SMCINVOKE_CB_RSP`：`type = 0 (STD)`, `owner = 50`, `svc = 0x06`, `cmd = 0x01` → **`0x72000601`**，`x1 = qcom_scm_args(2, RW, VAL) = 0x0022`，`x2 = out_paddr`, `x3 = out_size`；返回值同上。
  - **共享内存桥（`owner = ARM_SMCCC_OWNER_SIP = 2`, `svc = 0x0c`）**：
    - 启动时先探测 `QCOM_SCM_INFO_IS_CALL_AVAIL`（`type = 1 (FAST)`, `owner = 2`, `svc = 0x06`, `cmd = 0x01` → `0xc2000601`）与 `QCOM_SCM_MP_SHM_BRIDGE_ENABLE`（`0x42000c1c`）：若支持且返回值非 `4`（`SHMBRIDGE_RESULT_NOTSUPP`），则对分配给 QTEE 的物理连续共享内存池调用 `QCOM_SCM_MP_SHM_BRIDGE_CREATE`（`0x42000c1e`，`x1 = 4`，`x2 = paddr | 0x6 /* RW */`，`x3 = paddr | 0x6`，`x4 = size | (1u << 9)`，`x5 = 0x3 /* VMID_HLOS */`）；若返回不支持则直接使用物理地址。
    - 12 GiB 机器兼容：分配共享内存时优先使用 32-bit 掩码 `0xfffff000ULL`（低端已领用内存），不足时回退 36-bit 掩码 `0xfffffffff000ULL`，每次 SMC 前后对 `in_shm`、`out_shm` 及 `rpmb_shm` 执行 `dc civac` + `dsb sy` 缓存一致性维护。
  - **SMC 中断与 `WAITQ` 处理**：
    - `x0 == 1`（`QCOM_SCM_INTERRUPTED`）：照 `AdspProbe.cpp` 原样将 `x0 = 1`、`x6 = session` 循环重入；
    - `x0 == 2`（`QCOM_SCM_WAITQ_SLEEP`）：记下 `wq_ctx = (uint32_t)x1`、`smc_call_ctx = (uint32_t)x2`。初始化时通过 `WAITQ_GET_INFO`（`0xc2002404`）查询 `hwirq = res.x2 & 0xffff`（若落在 GIC SPI 范围 `32..1019` 则通过 `armcpu_spi_attach(hwirq, /*edge=*/true, ...)` 挂接上升沿唤醒中断；同时带 `10 ms` 超时轮询兜底以兼容无中断或 ESPI），收到唤醒或超时后调 `WAITQ_GET_WQ_CTX`（`0xc2002403`）确认，再以 `WAITQ_RESUME`（`0x42002402`，`x1 = 1`，`x2 = smc_call_ctx`）恢复调用；
    - `x0 == -12`（`QCOM_SCM_V2_EBUSY`）：`IOSleep(30)` 最多重试 20 次。

### 3.3 QTEE MinkIPC 消息协议、特权凭据与 `devauth` 调用链（对照 `qcomtee` & `minkipc`）
- **内核特权注册免 CBOR**：在 `ROOT` 对象（`id = 1`）上调用 `QCOMTEE_ROOT_OP_REG_WITH_CREDENTIALS`（`op = 5`, `counts = 0x1100`: `IO[0] = QCOMTEE_MSG_OBJECT_NULL (0)`, `OO[0] -> client_env`）。因调用方位于 EL1 内核态，传入 `NULL` 凭据直接获得特权 `client_env` 对象，零 `QCBOR` 依赖。
- **本地回调对象（NS bit `0x80000000`）**：
  1. `0x80000000`（`Primordial Object`）：处理 `op = 0`（`MAP_REGION`：读取 `IO[0]` 指向的 `0x80000002` 共享内存对象，向 `OB[0]` 写入 20 字节紧凑结构 `{uint64_t paddr, uint64_t len, uint32_t perms = 6}`，并在 `OO[0]` 返回 `0x80000002`）、`op = 1`（`YIELD`：`IOSleep(1)`）、`op = 2`（`SLEEP`：按 `IB[0]` 毫秒数 `IOSleep`）。
  2. `0x80000001`（`RPMB IListenerCBO`）：处理 `op = 0`（`request`：`counts = 0x4020`，执行 `ShengRpmb` 分发处理 `rpmb_shm` 中的命令，返回时置 `OB[0].size = 0`、向 `OB[1]` 写入 `uint32_t(0)` 并置 `OB[1].size = 4`、`OO[0..3] = 0`）与 `op = 1`（`wait`：单线程串行执行永不重入，直接返回 `0`）。
  3. `0x80000002`（`RPMB Memory Object`）：对应 `24 KiB`（6 页，`>= TZ_MAX_BUF_LEN = 20,040` 字节）物理连续共享缓冲 `rpmb_shm`。
  - 每次 `INVOKE` 或 `CB_RSP` 返回时，解析并清零 `out_shm` 尾部的异步释放消息（`qcomtee_async_release_msg`, `version >> 16 == 1`, `op == 0xffff`）。
- **初始化与单次令牌请求序列**：
  1. 注册监听器：`IClientEnv_open(client_env, 87 /* CRegisterListenerCBO_UID */, &reg_obj)` → `IRegisterListenerCBO_register(reg_obj, 0x2000, cbo=0x80000001, mo=0x80000002)`（`op = 0`, `counts = 0x0201`, `IB[0] = uint32_t(0x2000)`）。
  2. 加载 `devauth` TA：通过 `sheng_fw_open("/private/var/ngpu/firmware/qcom/sm8550/sheng/devauth.mbn")` 读入 `143,448` 字节镜像；调 `IClientEnv_open(client_env, 122 /* IQSEEComCompatAppLoader */, &loader_obj)` → `IQSEEComCompatAppLoader_loadFromBuffer`（`op = 1`, `counts = 0x1012`, `IB[0] = elf_bytes[143448]`, `IB[1] = "devauth\0"[8]`, `OB[0] = dist_name[256]`, `OO[0] -> app_controller`；入站共享缓冲 `in_shm` 分配为 `256 KiB` 以容纳整份 ELF，出站 `out_shm` 分配为 `16 KiB`）。
  3. 计算 16 字节离线令牌（`0x2020`）：构造 128 字节 `req`：
     - `req[0..3] = le32(1)`，`req[4..7] = le32(0x2020)`，`req[8..11] = 0`；
     - `req[12..43]` = `uid[16]` 的 32 字节大写十六进制 ASCII（`"%02X"` × 16）；
     - `req[44..51]` = `"00000002"`（8 字节 ASCII）；
     - `req[52..67]` = `challenge[16]`（16 字节原始二进制）；
     - `req[68..127]` = 全 `0`；
     调用 `IQSEEComCompat_sendRequest(app_controller, ...)`（`op = 0`, `counts = 0x0424`: `IB[0]=req[128]`, `IB[1]=rsp_zero[128]`, `IB[2]={0,0}`, `IB[3]=le32(1)`, `OB[0]=req_out[128]`, `OB[1]=rsp_out[128]`, `IO[0..3]=0`）。当返回 `0` 且 `le32(rsp_out + 0)` 为 `0` 或 `0xaa00000d` 时，取 **`rsp_out[8..23]`** 作为 16 字节 `token`。

### 3.4 UFS RPMB（`0x2000` / WLUN `0xC4`）协议细节（对照 `librpmbservice` & `ShengUfs`）
- **RPMB 监听器 4 条命令（`ShengRpmb.c`）**：
  - `0x101`（`TZ_CM_CMD_RPMB_INIT`）：返回 `dev_type = 9`（`UFS_RPMB`）、`num_sectors`（512B 扇区数：UFS `< 0x300` 取 Unit Descriptor `[15..18]` 大端 `qLogicalBlockCount / 2`，`>= 0x300` 取 `unit_data[19] * 256`）与 `rel_wr_count`（Geometry Descriptor `geo_data[23]` `bRPMB_ReadWriteSize`）；按请求 `version`（`1` 或 `>= 2`）填充 `20B` 或 `40B` 响应头。
  - `0x102`（`TZ_CM_CMD_RPMB_READ`）：按 `rel_wr_count` 分批，每批先向 WLUN `0xC4` 发 12B `SECURITY PROTOCOL OUT`（`{0xB5, 0xEC, 0x00, 0x01, 0, 0, len_be32, 0, 0}`, `len = 512`）写入 1 帧读请求，再发 `SECURITY PROTOCOL IN`（`{0xA2, 0xEC, 0x00, 0x01, 0, 0, num_bytes_be32, 0, 0}`）读回 `temp_blk_cnt * 512` 字节。
  - `0x103`（`TZ_CM_CMD_RPMB_WRITE`）：按 `rel_wr_count`（`frames_per_op`）分批，每批依次发：① `SPO (0xB5)` 写入 `frames_per_op * 512` 字节数据帧；② `SPO (0xB5)` 写入 512 字节 `READ_RESULT_REG` 帧（前 510 字节为 `0`，末 2 字节大端 `0x00, 0x05`）；③ `SPI (0xA2)` 读回 512 字节结果帧。
  - `0x104`（`TZ_CM_CMD_RPMB_PARTITION`）：与 `librpmbservice` 一致，返回 `num_partitions = 0, status = -1, rsp_buff_offset = 16`。
- **`ShengUfs` 安全隔离要点（关键硬件防坑）**：
  - 绝不发送返回变长短包（`residual > 0`）的 `REQUEST SENSE (0x03)`（会触发 `RootCommands.h:314` 的 `hostProtocolError(6)` 毒化整控制器！）；首次打开 WLUN `0xC4` 时改发无数据阶段的 **`TEST UNIT READY`（6B CDB `{0,0,0,0,0,0}`, `direction = 0, dataBytes = 0`）** 最多 3 次以安全清除上电 `UNIT ATTENTION`（`*scsiStatus == 0x02`）。
  - 新增 `hostQueryReadDesc` 使用池化槽位 `hostSlotTake(&pooled)`（绝不裸抢运行期槽 0），支持 `opcode = 0x01`（`READ DESCRIPTOR`），允许响应 `Data Segment Length` 落在 `[minNeeded, maxRequested]` 内，且任何非零响应状态仅返回错误码、绝不置位 `gHost.poisoned`。

---

## 4. 方案对比与架构选型结论（Approaches）

| 方案 | 核心架构 | 优势 | 劣势与风险 | 选型结论 |
| --- | --- | --- | --- | --- |
| **方案一（用户已选定）**：全内核态自闭环驱动栈 + `/private/var/ngpu/` VFS 按需加载 `devauth.mbn` | `Wn8030` 握手 + `ShengDevauthProbe` 专用内核线程（`QcomTeeMsg` + `ShengRpmb` + `ShengDevauth`）+ `ShengUfs` 内部窄 C 导出；固件经 `stage-devauth-firmware.py` 放入 Data addon | 锁屏输密码前即就绪（`native_gpu_addon_install` 在 `launchd` 前已完成）；macOS 27 与 iPadOS 27 共用同一套内核代码；免 `QCBOR`、免用户态守护进程签名/沙箱与多套跨态 IPC；不占内核镜像体积 | 需在内核编写约 400–500 行紧凑 C 协议层（可 100% 在主机用 ASan+UBSan 单测验证） | **采用** |
| **方案二**：内核通用 QTEE/RPMB 代理 + 用户态 `launchd` 守护进程 | 内核暴露 `IOUserClient` 转发 QTEE 与 RPMB，用户态跑 `qteesupplicant` + `sheng-devauth` | 贴近 Linux 社区进程边界 | 需额外维护三套跨态 IPC、用户态 `arm64e` 编译签名与 `launchd` 缓存，代码量与故障点翻倍，且双系统需分别适配 | 放弃 |
| **旧试验方案**：`keyboard-nap` 定时拉低 `PinSleep` | 每 5 分钟睡主板桥 500 ms | 仅几十行代码 | **`cd24-nap` 实机已证伪**：桥休眠不复位 Pogo 供电的壳内 MCU，7 次照样锁死 | **撤除** |

---

## 5. 模块划分与详细设计（Component Architecture）

```
[KeyboardProbe 线程 (实时 I2C9)]                         [ShengDevauthProbe 线程 (异步 QTEE + RPMB)]
      │                                                               │
      ├─ 收到 0x24 ──► 发 0x31 ("MIAUTH")                             ├─ 等待 Data addon 就绪 + 读取 devauth.mbn
      ├─ 收到 0x31 ──► 存 uid[16]，发 0x32 (s3t1)                     ├─ SCM 探测 SMCINVOKE / SHM_BRIDGE / WAITQ
      ├─ 收到 0x32 ──► 存 challenge[16] ──(无阻塞投递邮箱)──────────► ├─ ROOT(5) 拿特权 client_env
      │   (继续正常收发键鼠/霍尔事件，零阻塞)                         ├─ 注册 0x2000 RPMB CBO 监听器 ──► ShengUfs (WLUN 0xC4)
      │                                                               ├─ Loader(122) loadFromBuffer(devauth.mbn)
      │                                                               └─ sendRequest(0x2020) 算出 token[16]
      ├─ 收到唤醒 & 校验会话代次一致 ◄────(写回 token[16] + 唤醒)───────┘
      └─ 发 0x33 (token[16]) + 置 statePending=true 同步背光
```

### 5.1 组件 1：`ShengUfs` 窄 RPMB 与描述符接口（`UniXNU-sheng/drivers/ShengUfs`）
- 在 `RootCommands.h` / `NativeUfs.cpp` 新增两个仅对内核导出的 `extern "C"` 函数（由调用方以 `weak_import` 引用）：
  1. `int native_ufs_rpmb_info(uint32_t *sectors512, uint32_t *rel_wr_count)`：使用 `hostSlotTake` 读取 Device (`0x00`)、Geometry (`0x07`)、RPMB Unit (`0x02`, `index = 0xC4`) 描述符计算容量与可靠写帧数，并对 `lun = 0xC4` 执行 `TEST UNIT READY` 清除初始 `UNIT ATTENTION`。
  2. `int native_ufs_rpmb_transfer(int to_device, const void *in_frames, void *out_frames, uint32_t frame_count)`：校验 `gHost.ready`、`1 <= frame_count <= kDataMax / 512`，使用池化槽位及槽内 `slot.data` 缓冲向 `lun = 0xC4` 发送 12B `SECURITY PROTOCOL OUT (0xB5)` 或 `IN (0xA2)`（协议 `0xEC`, ID `0x0001`）；若遇 `UNIT ATTENTION`（`*scsiStatus == 0x02` 且 `sense key == 0x06`）自动重试一次。

### 5.2 组件 2：纯 C 协议与编解码模块（`UniXNU-sheng/package/`，零内核头文件依赖，100% 主机可测）
1. **`Wn8030.h` / `Wn8030.c`（认证帧扩展 + 状态机 `struct wn8030_auth`）**：
   - 新增通用底层打包或专用函数 `wn8030_auth_init_cmd`（`0x31`）、`wn8030_auth_s3t1_cmd`（`0x32`）、`wn8030_auth_s5t1_cmd`（`0x33`），`f[2]` 固定填 `0x4F`；`wn8030_parse` 在 `Wn8030Frame` 中解析返回 `0x24` 的参数字节、`0x31` 的 `uid[16]`（`frame[11..26]`）和 `0x32` 的 `challenge[16]`（`frame[25..40]`）。
   - 新增纯 C 状态机 `struct wn8030_auth`：跟踪 `attach_gen`（每次物理分离、链路中断或重吸递增，自动作废在途旧令牌）、当前握手阶段（`Idle` / `SentInit` / `SentChallenge` / `WaitingToken` / `Authenticated`）与单轮超时（如 `5000 ms` 未完成则回 `Idle` 等待下一次 `0x24` 重试）；即使已处于 `Authenticated`，若壳因闲置休眠唤醒再次发来 `0x24`，状态机立即开启新一轮握手应答。
2. **`QcomTeeMsg.h` / `QcomTeeMsg.c`（QTEE `SMCINVOKE` 缓冲编解码器）**：
   - 纯 C 实现 `qcomtee_msg_object_invoke` 请求序列化（64-bit 对齐偏移计算）、`qcomtee_msg_callback` 反序列化与响应回填、`Primordial` `MAP_REGION` 打包，以及 `out_shm` 尾部异步释放消息扫描清零。通过函数指针注入底层 `invoke_smc` / `cb_rsp` 传输，使整套回调重入循环可在宿主机用假 QTEE 完整模拟单测。
3. **`ShengRpmb.h` / `ShengRpmb.c`（`0x2000` 监听器命令分发器）**：
   - 纯 C 实现 `0x101`（v1/v2 `INIT`）、`0x102`（分批 `READ`）、`0x103`（分批 `WRITE` + `READ_RESULT_REG`）、`0x104`（`PARTITION`）解析与边界检查（校验 `req_buff_offset`、`num_sectors * 512` 均严格落在 `TZ_MAX_BUF_LEN` 内，防止越界读写），通过函数指针调用存储后端。
4. **`ShengDevauth.h` / `ShengDevauth.c`（会话编排与 `0x2020` 报文构造）**：
   - 基于 `QcomTeeMsg` 串联：`ROOT(5)` 获取 `client_env` → 注册 `0x2000` 监听器 → `Loader(122)` 加载 `devauth` ELF → 构造 128B `0x2020` 请求（含 32B 大写 Hex UID + `"00000002"` + 16B challenge）、容忍 `0xaa00000d` 状态并提取 `+8..+23` 的 16B `token`。

### 5.3 组件 3：内核探针、线程协作与固件打包（`UniXNU-sheng`）
1. **`ShengDevauthProbe.cpp`**：
   - 由 `LegacyDisplayProbe.cpp` 的 `native_legacy_display_late_probe()` 在 `sheng_keyboard_probe()` 之前通过 `weak_import` 启动（默认随 `keyboard=1` 启用，可通过启动参数 `keyboard-auth=0` 显式关闭以便排障对比）。
   - 工作线程启动后：先探测 `SMCINVOKE` 可用性、查询并可选挂载 `WAITQ` 中断、探测 `SHM_BRIDGE` 并分配 3 块物理连续共享内存（`in_shm` `256 KiB`、`out_shm` `16 KiB`、`rpmb_shm` `24 KiB`）；随后等待 `/private/var/ngpu/firmware/qcom/sm8550/sheng/devauth.mbn` 可读（每 `250 ms` 重试，最长 `120 s`）并完成监听器注册与 `devauth` TA 装载（加载完成后即释放临时读入的 ELF 堆缓冲）。
   - 若键盘壳开机第 1 次 `0x24`（`+64 ms`）到达时 `ShengDevauthProbe` 尚未完成 TA 装载，`KeyboardProbe` 看到 `sheng_devauth_ready() == false` 则暂不回复 `0x31`，静待约 60 秒后第 2 次 `0x24 (64 94)` 到达时（此时 TA 早已就绪）一次完成握手。
   - 暴露轻量异步邮箱接口：`bool sheng_devauth_request(uint32_t gen, const uint8_t uid[16], const uint8_t challenge[16], void (*done)(void *ctx, uint32_t gen, int status, const uint8_t token[16]), void *ctx)`。
2. **`KeyboardProbe.cpp` & `KeyboardService.h`**：
   - 删除 `napMs`、`napDue`、`napPulseMs`、`io.nap()` 及 `keyboard-nap` 启动参数；
   - 在 `handleFrame()` 中接入 `wn8030_auth` 状态机，收到 `0x32` 时投递给 `sheng_devauth_request`，完成回调写入待发送令牌并 `thread_wakeup(&gWake)`，由 `keyboardThread` 主循环发出 `0x33` 命令、递增成功计数器并打一行不含敏感 UID 的统一日志 `sheng keyboard: cover authenticated (gen %u, ms %u, auth %d)`；保留 `ShengTouchpadTiming` 29 个 32-bit 字布局完全兼容现有 `local-tools/touchpad-timing.py`。
3. **固件提取与载荷打包**：
   - `UniXNU-sheng/proprietary-files.txt` 新增 `# Auth` 段：`qcom/sm8550/sheng/devauth.mbn|33c6a607b159b824d6b65a61d6693c72afa39dbe7c2b344d574cb197f3750a04`（`143,448` B）；
   - 新增 `UniXNU-sheng/scripts/stage-devauth-firmware.py`（与 `stage-video-firmware.py` 同构），加入 `board.toml` 的 `[payload.runtime] firmware_tools` 列表。

---

## 6. 留给实现阶段的工程细节（Left to the Builder）

1. `native_devauth_stats[]` 诊断计数数组的内部槽位排布（记录当前初始化阶段、SMC 最后返回值、RPMB 读写次数、令牌成功/失败次数），以及是否通过只读 `sysctl` 或统一日志暴露失败步骤。
2. `QcomTeeMsg` 内部局部对象槽位表的小型定长数组实现方式（本方案固定只需 3 个本地回调对象：`Primordial`、`RPMB CBO`、`RPMB MemObj`）。
3. `ShengDevauthProbe` 加载完 `devauth.mbn` 后，是否将 `in_shm` 从 `256 KiB` 缩减为 `4 KiB`（或直接常驻保留一份共享缓冲池直至下次复原）。

---

## 7. 验证矩阵（Verification Matrix）

1. **主机单测（ASan + UBSan，TDD 先红后绿）**：
   - `ShengUfs`（`drivers/ShengUfs/tests/`）：验证描述符读取长度边界、`lun = 0xC4` `TEST UNIT READY` 清除 `UNIT ATTENTION`、`0xB5`/`0xA2` 帧读写、以及错误状态下 `gHost.poisoned` 保持 `false`；
   - `check-wn8030-host.py`：验证 `0x31`/`0x32`/`0x33` 帧头 `0x4F` 与校验和、`0x24`/`0x31`/`0x32` 解析偏移、四步状态机流转、中途分离重吸 `attach_gen` 作废旧令牌、超时恢复与闲置唤醒重认证；
   - 新增 `check-qcomtee-host.py` & `check-devauth-host.py`：用假 QTEE + 假 RPMB 存储验证 `SMCINVOKE` 请求/回调重入循环、`Primordial::MAP_REGION`、异步释放尾块清零、`ShengRpmb` 的 `0x101..0x104` 边界防护、以及 `ShengDevauth` 的 `0x2020` Hex UID 编码与 `0xaa00000d` 容忍提取；
   - `check-keyboard-service-host.py`（确认撤除 `nap` 后全部检查通过）、`check-log-formats.py`（确保新增日志格式串全部为 `__TEXT,__cstring` 字面量）、`porting-record.py check` 全部通过。
2. **单独编译与完整镜像构建**：
   - `local-tools/kernel-compile-check.py` 单独编译新增/修改的内核源文件 `rc 0`；
   - `extract-files.py --section Auth` 拉取校验 `devauth.mbn` 通过；`./unixnu build kernel payload --os macos-27` 退出码 `0`，`macho-string-section.py` 核对新增日志串在 `__TEXT,__cstring`。
3. **实机验证（仅在获用户当次明确同意后执行 `fastboot boot`）**：
   - 统一日志确认 `sheng devauth:` 完成 QTEE 握手、RPMB 注册与 `devauth.mbn` 加载，且在键盘壳第 1 或第 2 次 `0x24` 请求后打印 `sheng keyboard: cover authenticated`；
   - 连续使用并静置观察 **30 分钟以上**（远超 7 分钟原锁死阈值）：确认 `auth` 请求在认证通过后停止重复追问、键盘打字与触控板全程不断流、分离重吸与合盖开盖后均能自动重新通过认证。
