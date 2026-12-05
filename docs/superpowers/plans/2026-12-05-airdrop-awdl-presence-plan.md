> 进度（2026-12-05 22:5x）：Phase 0 的打包和 cd88af 上机已完成。Mac 仍未上报平板，新出现 wifip2pd `Failed to parse event[48]`，正在逆向。详见 HANDOFF 当条和 `docs/issues/2026-12-05-awdl-peer-never-posted-legacy-version.md`。

# 计划：AirDrop 双向发现与传输 —— 审查 agy 方案后的实施计划（cd88af → cd88ag → 之后）

## Context

- **目标（/goal）**：让平板与 Mac/iPhone 双向互相发现，并通过现有路线（Ath12kWifi AWDL bridge、awdl0、wifip2pd、AWDL-only 模式 rxcfg=32776）打通 AirDrop。
- **cd88ae 上机结果（2026-12-05 20:24 测试窗口）**：
  - slot 0 修复生效：Mac 对平板的 reason=1 从 100 多次连续报错降到 1 次，Mac 也解析了平板的 SUI 变化。
  - 但 Mac 从未上报平板：没有 `Posted Peer Presence`、没有 `Waiting set routable`、没有 `no overlap slots`。平板经 awdl0 的 TCP 照旧超时。
- **今天逆向找到的根因**（26C5035r IO80211Family，结论待上机核对）：
  - Mac 只在 `IO80211AWDLPeer::shouldStopAFProcessing → isPeerRoutable → setPeerRoutable` 这条路径上上报对端（`postPeerPresence`）。
  - `isLegacyPeerNotRoutable` 把 0x15 版本字节 ≤ 0x1f 的对端当成“老版本对端”，还要求它的 `issynced`（`ivars+0x683`）为真。`issynced` 由 `monitorPeersTimeline` 写入：Mac 用平板 sync params 里的 `tx_counter`/`aw_seq`/`presence_mode`/`aw_period`，以及帧头的 `phy_tx − target_tx` 推算平板的 AW 时间轴，误差必须小于 0x199a µs（约 6.5 ms）。
  - 平板发的版本是 0x10，而且 `phy_tx = target_tx = 组帧时间`，接收时间戳又来自监听环轮询时的 `ktime`，时间轴误差达不到要求。于是平板永远不可路由，相关判断全是 debug 级日志，默认看不到。
  - Mac 自己发的版本是 0xa2（`buildAWDLVersionTlv`）。
- **已完成**（本会话，主机测试已在当回合跑过）：
  - `Ath12kWifi @ bcb2c84`：版本 TLV 改为 0xa2，帧头的 0x10 不变。`test-awdl-proto` 485 项 PASS，`test-p2p-awdl` 742 项 PASS。
  - `UniXNU-sheng @ 9532878`：子模块指针。
  - cd88af 内核与 payload 已构建：exit 0、0 warning（`UniXNU/out/build-logs/cd88af-awdl-ver.log`），尚未打包。系统镜像仍挂在 `/tmp/unixnu-os-26C5035r`。

## agy 方案审查结论（逐条对照代码 / XNU 源码 / 逆向）

| agy 的说法 | 结论 | 依据 | 处理 |
|---|---|---|---|
| 卡点 1：awdl0 带 `IFEF_IPV6_ND6ALT`，又从不调 `ifnet_notice_node_presence`，单播 IPv6 永远卡在 ND6 | **成立，是第二个必修项** | `ShengEthernet.cpp:508` 设了 0x003e0000；`package/` 里没有任何 presence 调用。XNU `nd6_nbr.c:616` 在 ND6ALT 接口上不发 NS，`:959` 丢弃 NA；`nd6_alt_node_present → nd6_cache_lladdr` 写邻居项并放出挂起的包（`dlil.c:6686`）。本机 awdl0 的链路本地地址就是 MAC 的 EUI-64，AF_LINK 形式可用。kernel.macho 里有 `_ifnet_notice_node_presence/_absence`。 | Phase A |
| 2a：IOCTL 120 单播服务请求是裸帧 | 代码属实（`WifiAwdlCore.h:1187-1196`：16 B 头，时间戳为 0，没有 0x04/0x12/0x05/0x0C/0x06），影响未验证 | — | Phase B，先加计数确认它是否真的发生 |
| 2b：COUNTRY_CODE 写入旧序列 | 属实（`WifiAwdlCore.h:392-431`，`seq[0]=6, seq[8]=149`），只在平板自己当 master 时影响重叠 | — | Phase B |
| 2c：`set_chanseq_mhz` 不保护 slot 0 | 属实（`nw_awdl_proto.c:274`） | 与 reason=1 是同一条路径 | Phase A（顺手做，带测试） |
| 2d：唤醒后 `power_on` 不恢复 | 代码属实（`WifiAwdlCore.h:798-826`），影响取决于 wifip2pd 唤醒后会不会重发 POWER(1)，没验证过 | — | Phase C，睡眠测试时核对 |
| 卡点 3：1540 B 数据帧、单播不等 ACK | 部分属实：数据帧和管理帧一样走 `rdev_mgmt_tx`（WMI mgmt TX）、`dont_wait_for_ack=true`（`nw_awdl_bridge.c:583`）；1542 B 能否发出没验证过 | — | Phase B，先用 `ping6 -s` 实测再改 |
| 卡点 4：要补 0x16 Bloom / 0x14 SyncTree，Mac 才会判定可路由 | **不成立** | `isPeerRoutable` 不读任何邻居列表 TLV；真正卡住的是版本 0x10 走“老版本对端”这条路径。Mac 的 `Waiting set routable` 只出现过 iPhone `FA:F6…`，从没出现过平板。 | 不做；由 bcb2c84 替代 |
| `ifnet_set_delegate(awdl0, en0)`、`ifnet_notice_primary_elected`、`nw_abi` 加 `srvinfo[48]` | 没有依据或没有必要 | 板级层已能从 `onAwdlStateChanged` 拿到 `status.peers[]`；srvinfo 先填 0 | 不做 |
| 卡点 5：en0+awdl0 共存（2A 次级 VDEV / 2B 延迟队列） | 推测，没有固件证据 | — | Phase D，单独设计 |
| 卡点 6：TLS/SEP、仅限联系人 | 合理但很靠后 | — | Phase C/D，遇到再做 |
| HANDOFF:335 旧结论“no overlap slots 已 100% 消除”“Mac 对平板 Waiting set routable” | **与日志不符** | Mac 日志里从没出现过平板的这两条 | 改 HANDOFF |

agy 的三个决策问题：先在 AWDL-only 下跑通再做共存（与用户之前选的路线一致，采纳）；先做“所有人”模式（采纳）；每次上机都先征得用户同意（照做）。

## Phase 0 —— 存档与 cd88af 打包（批准后马上做）

1. **打包 cd88af**：沿用 cd88ae 的命令，`N=cd88af-awdl-ver`（命令已从会话记录核对过）。
   - `make-payload-variant --arg awdl=1`，然后 diff `scripts/baselines/awdl-on.args`。
   - 检查 trustcache 里的 NativeMetal CDHash。
   - `make-bootimg-v4`，`bootimg-contents`。
   - `hdiutil detach`，`record-build-provenance`。
   - `scripts/kernel-text-budget.py`，余量必须 > 0。
2. **文档**：
   - 新建 `docs/issues/2026-12-05-awdl-peer-never-posted-legacy-version.md`：可路由判定链、版本门槛、时间轴公式（用文字描述）、日志掩码（哪些默认不记）、核对命令。不放苹果反汇编。
   - 更新 HANDOFF：cd88ae 上机结果；根因；agy 审查结论；改正 :335 和“平板当前”那一行（现在是 cd88ae，已重连 Wi-Fi，rxcfg 已清掉）。
   - 把本计划存成 `docs/superpowers/plans/2026-12-05-airdrop-awdl-presence-plan.md`。
   - 按文件逐个提交，不加 AI 署名。
3. **cd88af 单独上机**（用户 2026-12-05 选择：先确认根因，再做 Phase A）：
   - 打包完成后，先问用户是否同意上机。同意后做开机前检查，再 `boot-sheng.py`，流程见下面“上机验证”。
   - 这次只看 Mac 侧：有没有 `Posted Peer Presence for 72:5F:11…`，wifip2pd 有没有发现平板。平板侧的 TCP 预计仍然不通（还缺 Phase A），不算失败。
   - 等用户安排上机的这段时间里，我先开始做 Phase A。
   - 如果 Mac 仍然没有上报平板：停下 Phase A 的上机计划，回到可路由判定链继续排查，看是 RSSI 气泡、`[0x7c]≥2`，还是 `Cannot post (LLAValid/AWDLOn)`；必要时请用户在自己的终端里打开 Mac 的 Wi-Fi 调试日志。
4. **查重**（CLAUDE.md 要求）：`gh search prs --owner UniXNU` 搜 `awdl` / `node_presence` / `ND6ALT`，CrossDarwin、rponeawa 同样搜一遍，结果写进 HANDOFF 当条。

## Phase A —— cd88ag：平板侧 ND6 邻居注入 + slot 0 全路径保护

**A1 驱动（`Ath12kWifi`）**：
- `nw_awdl_proto` 加 `peer_gen`：新增或删除对端时加一。
- `nw_awdl_bridge.c:1194` 的 `state_changed` 触发条件，从“对端数量变化”扩展为“`peer_gen` 变化”，避免一个对端换成另一个时不通知。
- `nw_awdl_proto_set_chanseq_mhz` 在 `next[0]==0` 时，用首选 5 GHz 社交信道填上（没有就用第一个非零社交信道），idle 和 active 都处理。
- 测试加在 `tests/awdl_proto_test.c`：`peer_gen` 在新增和过期时递增；`set_chanseq_mhz` 传入 slot 0 = 0 时，发出去的 0x12 和 sync params 的 slot 0 都不为 0。先确认测试失败，再改实现。

**A2 板级（`UniXNU-sheng/package`）**：
- `WifiAwdlCore.h` 加纯 C 的 presence 跟踪器，主机可测：
  - 输入当前 `status.peers[]` 和现在的时间。
  - 输出“需要通告出现”的列表（新对端，或 RSSI 变化 ≥ 8 dB）和“需要通告消失”的列表（离开超过宽限期，暂定 30 s，避免 5 s 过期造成抖动）。
  - 最多 16 项，状态放在 `gAwdlState` 里，堆分配。
- `WifiAwdl.cpp` 的 `onAwdlStateChanged`：调用跟踪器，然后：
  - 出现：`ifnet_notice_node_presence(awdl0, AF_LINK sdl, rssi, lqm=100, npm=100, srvinfo 全 0)`。
  - 消失：`ifnet_notice_node_absence`。
  - awdl0 关闭或睡眠（`handle_sleep` / 关闭路径）时全部通告消失。
  - 这两个 KPI 在 `kpi_interface.h` 里受 `KERNEL_PRIVATE` 保护，所以在本文件里写 `extern "C"` 原型，与 XNU `dlil.c` 的签名一致，照 `sheng_ethernet_awdl_ifnet` 的写法。
  - 每次通告记一行日志（有上限）。
  - 链接风险：这两个符号属于私有 KPI。构建后用 `nm` 确认引用都已解析，开机日志里也没有加载失败。如果无法链接，就停下来报告，不另找绕过的办法。
- 测试加在 `scripts/check-wifi-awdl-host.py`：新增、宽限期内重新出现、超时消失、RSSI 阈值、睡眠时全部清空。

**A3 抓取脚本**：`scripts/tablet-awdl-only-capture.sh` 每 10 s 记一次 `ndp -an | grep awdl0`。对状态里每个对端的 EUI-64 地址 `ping6 -c1 -I awdl0`，记 `netstat -s -p icmp6` 的摘要。因为 AWDL-only 时 SSH 不通，只能事后读文件。

**A4 构建 cd88ag**：
- 主机门禁：`test-awdl-proto`、`test-p2p-awdl`、`test-mainline-runtime`、`check-wifi-awdl-host`。
- 打包流程同 Phase 0，余量 > 0。
- 逐项提交，然后 bump 子模块。

## 上机验证（每次都先征得用户当次同意；先查 slot、retry、unbootable、电压，retry ≤ 4 时 `set_active a`）

- 流程：
  1. `boot-sheng.py <镜像> --wait 60`。
  2. 开机后设 `sysctl kern.unixnu_awdl_rxcfg=32776`，用 nohup 启动抓取脚本。
  3. 用户断网（不关 Wi-Fi），平板、Mac、iPhone 都打开隔空投送，**保持 4–5 min**（cd88ae 只有 88 s）。
  4. 结束后关开 Wi-Fi 重连。
- **Mac 侧，验证 bcb2c84**：
  - 内核 `Posted Peer Presence for 72:5F:11…`。
  - wifip2pd `Posted peer presence for 72:5f:11… on awdl0`。
  - Mac 发现平板的 `_airdrop._tcp`，Finder 隔空投送窗口里出现平板。
- **平板侧，验证 Phase A**：
  - `ndp` 出现 Mac/iPhone 的 `fe80::…%awdl0` 邻居项。
  - `ping6` 有回应。
  - rapportd/sharingd 经 awdl0 的 TCP 能建立，平板的隔空投送里出现 Mac/iPhone。
- **最后发一个 1 MB 文件**，Mac → 平板和平板 → Mac 各一次，两边用 `shasum -a 256` 核对。
- 结果按“主机测试 / 单独编译 / 上机现象”分开写进 HANDOFF 并提交。

## Phase B —— 数据面可靠性（发现打通之后，按实测结果决定做哪些）

- 用 `ping6 -s 56/1000/1452` 测大帧，读 TX completion 状态：
  - 1542 B 发不出，就查 WMI mgmt TX 的长度上限。
  - 单播丢包高，就让单播数据帧 `dont_wait_for_ack=false`，并统计 TX 状态。
- IOCTL 120：先加计数和日志，确认 wifip2pd 确实会发单播服务请求，再改成由 `nw_awdl_proto` 组完整 MIF（真实时间戳 + 0x04/0x12/0x05/0x18/0x0C/0x06 + 请求 TLV），附测试。
- `sheng_awdl_country_defaults` 对齐 proto 的苹果布局（slot 0/2/10 = 5 GHz，slot 8 = 6），附测试。
- 可选：如实填写 `phy_tx`/`target_tx`，让 Mac 的 `issynced` 成立（改版本后它不再阻塞可路由判定）。只有 Mac 发给平板的单播排程出问题时才做。

## Phase C —— 文件收发闭环与稳定性

- “所有人”模式下双向收发：单个文件、100 MB 以上的大文件、多个文件。
- 如果 sharingd 报 SEP 或钥匙串错误（-25308 / -34018），再评估 agy 提的 `airdrop-compat` 注入。
- 睡眠/唤醒：核对 2d，唤醒后 awdl0 能否自动恢复；不能就修 `power_on` 的恢复，附测试。

## Phase D —— en0 + awdl0 共存（单独出设计）

- AirDrop 在 AWDL-only 下稳定后，再评估 agy 的 2A（次级 VDEV + AST peer）和 2B（锁外延迟队列）。
- 先做固件可行性实验，单独写设计文档，与用户确认后再动手。

## 约束（照旧）

- 提交英文 `type(scope): subject`，逐个列文件，不加 AI 署名，不 amend，不 push。
- 推送、开 PR、往 LLM-Docs 提交都先问用户。
- 苹果二进制、反汇编、平板日志、局域网地址都不入库。
- 本机 9 个策略文件不 stage。
- 构建按 cd88 系列的惯例在本机跑（外置盘磁盘映像、增量编译）。
