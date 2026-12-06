# 计划：AirDrop 双向单播打通与 WCN7850 日常共存设计方案（基线：`cd88al`）

更新时间：2026-12-06（同步至工作区 `21ee2e0`、`UniXNU-sheng @ f467e6f`、`Ath12kWifi @ 944145a`，待测镜像 `cd88al-awdl-uctx-on`）。

## 1. 背景与当前进度的精确分界线（`cd88ae` → `cd88al`）

前序工作（详见 [`HANDOFF.md`](../../../HANDOFF.md) 及 [`docs/issues/2026-12-05-awdl-peer-never-posted-legacy-version.md`](../../issues/2026-12-05-awdl-peer-never-posted-legacy-version.md)）已通过实机验证打通以下全部前置环节：

- **BLE 近场唤醒**：`QcaBluetooth` 双向收发 Apple Continuity `Type 0x05` 广播，`sharingd` 正常唤醒 `:8770`。
- **AWDL 同步与协议解析**：`cd88ae`（`slot 0 != 0`）、`cd88af`（版本 `0xa2`）、`cd88ah`（20 B `0x07` HT Capabilities）、`cd88aj`（AW 时钟最小延迟滤波）均已实机确认生效——Mac 端 `AWDL AF parse error reason=1`、`Failed to parse event[48]`、`have HTorVHT:0`、`SYNC_INFO / SyncErrors` 全部清零，Mac 已将平板加入固件对端缓存（`Add cache indication … peer VALID, role 6`）。
- **双向发现与 ND6 邻居注入**：`cd88ag` 已完成 `IOCTL 415` → XNU `ifnet_notice_node_presence/absence` 邻居注入与 `IOCTL 120` 14 项 AWDL 字典空口编码——Mac 内核已 `Posted Peer Presence` 并发现平板 `_airdrop._tcp` 且收到组播 mDNS 数据帧；平板 `ndp` 已登记 Mac/iPhone `fe80::…%awdl0` 且发现对方 `_airdrop._tcp`。

`cd88ak` 实机定位了当前唯一剩余的传输阻塞层——**L2 双向单播数据帧**：

1. **根因四（平板 → 对端）**：平板提交的 213 个单播数据帧全部在 Linux `mac80211` 的 `ieee80211_tx_h_check_assoc()` 中因未关联被 `TX_DROP`，从未进入 `ath12k` WMI 层（`sv=0, oc=0/0/0/0`）。已在 `cd88al`（`Ath12kWifi @ 826a5bb`）打补丁放行 `NL80211_IFTYPE_P2P_DEVICE`，待上机验证。
2. **根因五（对端 → 平板）**：平板收到的 116 个发给本机的单播数据帧中，107 帧带 `Retry` 位、99 帧为重复 `SA+seq`（`sf=107/99`），表明 WCN7850 射频未在 SIFS 内回 802.11 ACK，导致 Mac 计 100% `txFailOther` 并在 ~7 s 后 `Due to Inactivity` 撤销缓存。`cd88al`（`Ath12kWifi @ 944145a`）已加入 `rxcfg` bit 16（去 `promisc`）与 bit 17（主动扫描）三段自动步进诊断，待上机验证。

## 2. 源码复核确认的后续关键问题（`cd88al` 之后）

1. **WCN7850 硬件 SIFS ACK 机制**：当前 `P2P_DEVICE`（`link 15`）只执行了 `WMI_VDEV_CREATE`，从未执行 `vdev_start` / `vdev_up` 或自对端 AST 创建，驻留靠 `WMI_START_SCAN`；射频上唯一 `up` 的 VDEV 是使用伪 MAC（`ar->mac_addr ^ 0x6d`）的 `WMI_VDEV_TYPE_MONITOR`。若 `cd88al` 三档扫描参数仍无法让 RXPCU 回 ACK，须引入绑定 `awdl0` 真实 MAC 与 `BSSID = 00:25:00:FF:94:73` 的非 Monitor 活跃锚点 VDEV。
2. **平板单播发射未对齐对端低功耗槽位**：`nw_awdl_bridge.c:1645-1669` 只要本机 `slot_freq != 0` 即无条件弹出单播包发射，而连在 2.4 GHz Wi-Fi 上的低功耗 Mac 仅 ~9% 时间（`slot 2/8/10`）在 AWDL 信道上；平板加速后 16 槽全开，大部分单播 TCP SYN 会射向空信道。
3. **单播发包硬编码 `dont_wait_for_ack = true`**：`nw_awdl_bridge.c:600` 对所有帧关闭 ACK 等待与 MAC 重传，单播 Data/Action 需改为按目的地址组播位动态设置 `dont_wait_for_ack = (frame[4] & 0x01u) != 0u`。
4. **入站单播重传帧未去重**：`nw_awdl_bridge.c:841-881` 统计 `rxd_self_dup` 后仍将所有 99 个重复重传帧注入 32 槽 `rx_slots` 并上送 XNU 网络栈。
5. **传输与共存收口项**：`NW_AWDL_MAX_FRAME_LEN`（1500u）与满载 MTU 封装长（1540 B）统一、`IOCTL 120` 单播服务请求空口化编码、`sheng_awdl_country_defaults()` 槽位对齐、重叠槽首帧 MIF 保活防 Mac 20–30 s `Posted Peer Absence`、睡眠唤醒 `power_on` 恢复、`en0` STA + `awdl0` 无损共存与默认开启 `awdl=1`。

> **内核段预算约束**：`cd88al` 的 `com.apple.kernel` 非代码 `__TEXT` 余量已降至 **`10,201 B`**（上限 `1,945,600 B`）。新增常量表须放 `__DATA_CONST,__const`，运行时结构全部堆分配（零静态 `.bss` 增长），并在单播跑通后清理过渡诊断格式串回收余量。

## 3. 分阶段实施路线（Phase 1 → Phase 5）

### Phase 1：`cd88al` 上机实测与遥测分流（先验证不盲改）
- 征得用户当次同意后上机启动 `UniXNU/out/flash/boot-v4-payload.bigwin-cd88al-awdl-uctx-on.img`（保持亮屏 `caffeinate`），执行：
  `nohup sh /private/var/tmp/awdl-only.sh 20 32776 100:98312,200:229384 >/dev/null 2>&1 &`
- 同步在 Mac 端执行有限次数 `ping6 -c 120 fe80::<平板EUI64>%awdl0` 并记录内核/wifip2pd 日志。
- 分流判读：
  1. 看 `ub sv=/oc=`、`ua ud=` 与 Mac `RxPkts`，确认 `mac80211` 放行后单播发包是否已达固件与 Mac；
  2. 看三段（`rc=0x10`、`0x11`、`0x13`）的 `ub sf=` 重传比例与 `rx_psf/rx_mif`，判断是否已触发硬件 SIFS ACK，或需进入 Phase 2.1 活跃锚点 VDEV。

### Phase 2：`cd88am` —— 双向 L2 单播可靠收发闭环
- **2.1 硬件 SIFS ACK 根治（当 `cd88al` 三档仍不回 ACK 时启用）**：
  - 在 `ath12k` 侧实现 `awdl0` 真 MAC（`nw_awdl_get_self_mac`）活跃非 Monitor 锚点 VDEV（优先 `WMI_VDEV_TYPE_STA` 伪关联零信标锚点 `bssid=00:25:00:FF:94:73, aid=1`，预留 `rxcfg` 位切换 `WMI_VDEV_TYPE_IBSS`），`vdev_start` + `peer_create(00:25:00:FF:94:73)` + `vdev_up`，让 RXPCU 硬回 16 µs SIFS ACK；同时验证免 Monitor VDEV 直接以 `FP` 收发同 BSSID AWDL 帧的可行性。
  - 若 `WMI_OFFCHAN_DATA_TX_SEND_CMDID` 不可用，将单播 Data 帧切至该锚点 VDEV 的原生硬件 `dp_tx` 数据环。
- **2.2 单播发射与接收健壮性修复（`nw_awdl_proto.c` + `nw_awdl_bridge.c`）**：
  1. 新增 `nw_awdl_proto_peer_ready_on_chan(proto, da, freq_mhz, now_us)`（校验当前及 `+6 ms` 槽尾保护窗），`nw_awdl_bridge.c` 按目的对端在线槽位挑包发送（单播超时兜底 `320 ms`），避免向低功耗离线对端盲射且不阻塞组播 mDNS；
  2. `awdl_hw_tx_raw_dot11()` 改为 `params.dont_wait_for_ack = (frame[4] & 0x01u) != 0u;`；
  3. `nw_awdl_data_rx_hook()` 增加 8 槽 per-SA `(sa, seq_ctrl)` 重传去重表，命中 `Retry && 同 SA + seq_ctrl` 仅计 `rxd_self_dup` 后直接丢弃；
  4. 进入新社交信道槽位且 `peer_count > 0` 时槽首优先补发 MIF，消除 Mac 20–30 s 间歇 `Posted Peer Absence`。

### Phase 3：`cd88an` —— AirDrop 双向文件传输完整闭环（`AWDL-only`）
- 将 `NW_AWDL_MAX_FRAME_LEN` 由 `1500u` 升至 `1600u`，实测 `ping6 -s 1452`（1540 B 802.11 帧）无截断。
- 修复 `WifiAwdlCore.h`：`sheng_awdl_country_defaults()` 对齐 Apple 槽位（`0/2/10 = 5G, 8 = 6`）；`IOCTL 120` 非本地单播服务请求先转为空口字典压缩格式，再由 `nw_awdl_proto` 合成带实时时间戳与必需 TLV 的完整单播 MIF。
- 实测 Everyone 模式下 Mac ↔ 平板、iPhone ↔ 平板双向弹窗与文件收发（1 MB 图片、>100 MB 大文件、多文件目录），两端校验 `shasum -a 256`；若 `sharingd` 实测遇无 SEP 钥匙串报错（`-25308` / `-34018`），复用 `macos-music-bridge-inject.patch` 机制增加受控 `airdrop-compat=1` 软件密钥回退。

### Phase 4：`en0` Wi-Fi STA + `awdl0` 日常不断网共存与默认开启
- **路径 4A（首选）**：若 Phase 2.1 非 Monitor 锚点 VDEV 已能独立收发 AWDL 广播与单播并硬回 ACK，彻底移除全局截流的 `WMI_VDEV_TYPE_MONITOR`，保持 `en0` 硬件 REO 100% 原生零影响，利用双信道时分/同频并发按需在 BLE 近场或 AirDrop 面板活跃期提升社交槽占空比。
- **路径 4B（兜底）**：若广播帧仍需 Monitor VDEV，改为仅在 `EXPLICIT_AWDL` 活跃会话期启停一次，并重写 `dp_mon.c` 在 `mon_dst_srng` 锁外通过无锁队列 + 原厂 `ath12k_wifi7_dp_rx_msdu_coalesce()` 安全转交 `en0` 帧。
- 修复 `WifiAwdlCore.h` 睡眠唤醒 `power_on` 恢复，清理过渡诊断串回收 `__TEXT` 余量至 `>11 KB`；通过 `en0` + AirPlay + 睡眠唤醒 + 连续 10 次双向 AirDrop 全回归后，将 `awdl=1` 设为 `macos-27` 默认项。

### Phase 5（进阶）：仅限联系人（Contacts Only）与上游归档
- 与 Apple ID / `akd` / `identityservicesd` 线合流验证 iCloud AirDrop 身份证书；征得同意后整理独立分支向上游及 `LLM-Docs` 提交。

## 4. 验证门禁

- **宿主机门禁**：`test-awdl-proto.py`、`test-p2p-awdl.py`、`test-mainline-runtime.py`、`check-wifi-awdl-host.py`、`check-ath12k-exports.py`、`check-log-formats.py`、`scripts/kernel-text-budget.py`、`bootimg-contents.py --payload` 全部 PASS。
- **实机门禁（每次 `fastboot boot` 前均须获当次同意）**：
  1. **M1（Phase 1–2）**：`ub sf=` 重传率 `< 15%`，Mac `Cached:<72:5F:11…>` `txOk > 0` 且 `RxPkts > 0`，双向 `ping6` 与 `:8770` TCP 连通；
  2. **M2（Phase 3）**：双向显示隔空投送图标并完成 1 MB / >100 MB / 多文件互传，SHA-256 一致；
  3. **M3（Phase 4）**：`en0` 在线不断网、无手工 `sysctl`、休眠唤醒自愈下随时双向收发 AirDrop 且 AirPlay 零回归。
