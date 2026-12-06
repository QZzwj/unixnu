# Mac 从不上报平板（没有 `Posted Peer Presence`）的逆向记录

2026-12-05。对象：
- macOS 26C5035r 内核缓存里的 `com.apple.iokit.IO80211Family`（带符号），提取方法与 [reason=1 的记录](2026-12-05-awdl-af-parse-error-reason1.md) 相同；
- 本机（Mac，macOS 27.2.1 26B131）的 `/usr/libexec/wifip2pd`。

苹果的二进制和反汇编只放在会话的临时目录里，不进任何仓库；本文只记结论。

## 现象（cd88ae，Not a fix）

- slot 0 修复之后，Mac 对平板（`72:5F:11…`）的 reason=1 从 100 多次连续报错降到 1 次，Mac 也解析了平板的 SUI 变化。
- 但 Mac 从未上报平板：内核没有 `Posted Peer Presence`，wifip2pd 没有 `Posted peer presence for … on awdl0`，也没有 `Waiting set routable` 或 `no overlap slots`。平板经 awdl0 的 TCP 照旧超时。
- HANDOFF 里旧的说法（"Mac 侧 `no overlap slots` 已 100% 消除""Mac 对平板打印 `Waiting set routable`"）与日志不符：这两条从来只出现在 iPhone 身上，没有出现在平板身上。

## Mac 上报对端的唯一路径

- 每一帧动作帧：`actionFrameProcessInput → actionFrameReport`。`actionFrameReport` 先调 `doMinimalAFProcessing`，再调 `shouldStopAFProcessing`。
- 上报发生在 `shouldStopAFProcessing → isPeerRoutable → setPeerRoutable → postPeerPresence`。`setPeerRoutable` 也会从 `monitorPeerRssi` 和 `peerDiscoveredOnBothSide` 调到。
  - `setPeerRoutable` 失败时可能记 `Cannot post peer presence (LLAValid, AWDLOn)`。
  - 成功后，内核 `pppDone` 记 `Posted Peer Presence …`，wifip2pd 记 `Posted peer presence for … on awdl0`。
- 对端的 0x15 版本 TLV 里 devclass 是 8 或 4（或 peer 的某个标志位已置）时，`shouldStopAFProcessing` 直接调 `setPeerRoutable`，不经过下面的判定。
- `actionFrameReport` 里打印 `Waiting set routable` 和 `no overlap slots` 的那一段只更新跟踪状态，不决定能否上报。

## `isPeerRoutable` 的判定

- **RSSI 气泡**：对端不是"在 5 GHz 上发现的双频对端"，而且 RSSI 低于 peer manager 的气泡阈值时，判不可路由，日志 `outside bubble`（默认会记）。
- **老版本对端**：`isLegacyPeerNotRoutable` 返回真时，判不可路由。
- **已观察状态（state 2）**：要求下面任一条件成立：
  - 计数达到 2；
  - RSSI 高于一个阈值；
  - 按版本主号取阈值（主号 0 是 -60，主号 1 是 -55），并持续 1000 ms。
- **其它状态**：计数达到 2，而且 RSSI 不低于阈值 +3，记 `moving from NO ROUTE -> ROUTABLE`（debug 级）。

## 根因一：版本 0x10 让平板成了"老版本对端"

- `parseAwdlVersionTlv` 把 0x15 的第一个字节存为 version，第二个字节存为 devclass。
- `isLegacyPeerNotRoutable`：
  - version 大于 0x1f 的不是老版本，直接返回假。
  - 否则在最近 1000 ms 内有过某个事件时返回真。
  - 再否则，只有 `issynced` 为真，而且 version 大于 0xf 或 RSSI ≥ -60 时才可路由。
- `issynced` 只在 `monitorPeersTimeline` 里写入：Mac 推算对端的 AW 时间轴，与自己的时间轴相差小于 0x199a µs（约 6.5 ms）才置位。
  - 对端的时间：`tx_counter × 1024 + (接收时间 − phy_tx + target_tx)`。前两项取自 sync params（0x04），后两项取自动作帧头。
  - Mac 的时间：用对端 `aw_seq` 按 `presence_mode` 取整，减去自己的 `aw_seq`，乘 AW 周期，再加上自己的偏移量；比较时取 20 位有符号差。
- 平板的问题：
  - 版本 TLV 发的是 0x10（≤ 0x1f），走老版本这条路；
  - 帧头的 `phy_tx = target_tx = 组帧时间`，没有反映真实发出时刻；
  - 平板记的接收时间是监听环轮询时的 `ktime`，不是硬件时间戳。
  - 结果时间轴误差达不到 6.5 ms，平板永远不可路由，而相关日志全是 debug 级，默认看不到。
- Mac 自己的 `buildAWDLVersionTlv` 写 `{0x15, 02 00, 0xa2, devclass}`。
- **修复** `Ath12kWifi @ bcb2c84`：0x15 改为 0xa2，动作帧头的版本字节 0x10 不变。主机测试：`test-awdl-proto` 485 项 PASS，`test-p2p-awdl` 742 项 PASS。

## cd88af 上机结果（2026-12-05 22:33，含 bcb2c84）

- 用户看到：平板的隔空投送里能看到它自己、能给自己投送；Mac 和 iPhone 仍然看不到平板。
- Mac 内核：照旧收到平板的帧（SUI 在变），reason=1 只出现 5 次就 `RECOVERED`；仍然没有 `Posted Peer Presence`，平板反复被 `Posted Peer Absence`。
- **新现象：wifip2pd 对平板连续报 `Failed to parse event[48]: <整个事件的十六进制>`**。
  - 22:2x 开始出现（cd88af 开机后），之前的 cd88ad/cd88ae 窗口里一次都没有，也没有针对其它对端的。
  - 22:2x–22:3x 共约 1000 次，载荷 994–1267 B，每种长度都失败。
  - 事件布局：前 0x48 B 是内核的 `apple80211_act_frm_hdr`（对端 MAC、信道、标志、RSSI、时间戳），后面是平板发出的整帧动作帧（从 `7f 00 17 f2 08 10 03 00` 开始）。
  - wifip2pd 里有 `AWDLActionFrame`、`Failed to convert raw apple80211_act_frm_hdr to AWDLActionFrame.Header.` 等字符串，可见 wifip2pd 会自己解码新版本对端的动作帧。
  - 结论：改版本后 Mac 内核把平板当新版本对端，开始把整帧交给 wifip2pd，但 wifip2pd 解码失败。解码失败的具体规则还在逆向（见下一节）。
- 平板侧（AWDL-only 约 3 分钟）：跟随 Apple master（`is_master=0`），2 个对端，数据帧计数第一次不为 0（发 58 / 收 37）。wifip2pd 发了两次 IOCTL 120（单播服务请求）。
- 平板收到的 Apple 帧与我们发的帧，TLV 长度对比（类型:值长度，十进制）：
  - Apple PSF：`04:73 12:41 05:21 06:13 18:40 0c:47 07:20 11:14 15:2 21:14`
  - Apple MIF：`04:73 12:41 05:21 18:40 0c:47 07:20 11:14 21:14 10:40 15:2 06:13 02:61 02:…`
  - 我们的 MIF：`04:71 12:38 05:21 18:40 0c:13 06:9 15:2 02:122 02:40 …`，末尾还有几个 0x01。
  - 差别：0x04 是 71/73，0x12 是 38/41，0x06 是 9/13，0x0c 是 13/47；我们不发 0x07/0x11/0x21，Apple 的帧里看不到 0x01。

## wifip2pd 解码失败的规则（Mac 26B131 的 wifip2pd）

- **解码路径**：
  - 事件分发按跳转表把事件 48 交给动作帧解码。
  - 0x48 B 头转成 `AWDLActionFrame.Header`，唯一的拒绝条件是头偏移 0x40 的 `chain_rssi_present` 为负。
  - 帧体用 Swift Codable 的二进制解码器解析：
    - category 必须是 0x7f，OUI 必须是 00:17:f2；
    - OUI type 必须是 8，subtype 必须是 0 或 3；
    - 帧头的版本字节、`phy_tx`/`target_tx` 不检查。
  - 之后逐个解 TLV，每种类型有自己的解码器。
- **出错时怎么处理**：
  - 任何越界读（`lengthOutOfBounds`）都让整帧失败。
  - 类型不认识或类型不符（`incorrectType`）只跳过该 TLV。
  - 不检查必带的 TLV，没有总长上限，TLV 末尾多出的字节忽略。
- **其它 TLV 都能通过**：
  - 0x04 只读 71 B，0x12 读 38 B，正好是我们的长度；Apple 多出的字节被忽略。
  - 0x05 读 19 B，0x18 读 40 B。
  - 0x0c 按 flags 0x0b22 读 13 B。
  - 0x06 在 SSTH 位图为 0 时读 9 B。
  - 0x15 不检查取值。
  - Apple 的 0x07/0x11/0x21 不是必需的。
- **失败的是 0x02 Service Response**：每个样本都死在第二个 0x02（40 B 的 `_appsvcprepair` PTR）。
  - Apple 的空口格式：`nameLen u16（= 名字长度 + 1）| 名字 | rrtype u8 | rdlen u16 | 0x0000 | rdata`。
  - 我们发出去的是 `nameLen = 名字长度 + 3`，名字后面跟着 `00 <type> 01`。解码器把 `00 0c` 当成名字的一部分，读到一个 12 字节的标签就越界，整帧失败。
  - 名字用固定字典压缩，不是 DNS 消息偏移。`c0 0a` 是 `_tcp.local`，`c0 0b` 是 `_udp.local`，`c0 0c` 只是 `local`，`c0 01`–`c0 09` 是 airplay/raop/airdrop 一类，`c0 0d`/`c0 0e` 是 ip6/ip4.arpa（跳过）。`c0 00` 或大于 `c0 0e` 都会失败。名字必须以"服务.协议.local"收尾，协议只能是 tcp/udp。
  - 第一个 0x02（ip6.arpa 反解记录）只被跳过，不致命。
- **这些格式不是我们的驱动编出来的**：`WifiAwdlCore.h` 的 `sheng_awdl_service_tlvs_apply` 把平板上 Apple wifip2pd 经 IOCTL 120 交来的 TLV 原样存下、原样发出。这是 wifip2pd 交给内核的格式（名字用 DNS 消息式的压缩指针）。Apple 内核里有 `IO80211AWDLPeerManager::setAwdlPeerServiceRequest` 存下服务描述，再由 `buildServiceResponseTlvs` 重新编成空口格式。我们缺的就是这一步转换。

## Apple 内核怎样把 IOCTL 120 的服务记录编成空口格式（26C5035r IO80211Family）

- **IOCTL 120 的输入**（每个 TLV 是 `type u8 | len u16 | value`）：
  - 0x02：`keyLen u16 | key | valLen u16 | fragOff u16 | value`，key 是 `名字 | 00 | rrtype | 01`。
  - `initWithUserAddress` 的检查：2 < keyLen ≤ 0x200，keyLen + 6 < len，keyLen + valLen + 6 ≤ len，valLen 不为 0，fragOff 必须为 0。PTR 的 valLen < 0x1f5，SRV 的 5 < valLen < 0x1f5。
  - 0x01 是浏览请求，只进浏览表，从不上空口：`copyData` 只被 `_copyTLV` 调用，而 `_copyTLV` 只由 `buildServiceResponseTlvs` 以记录类型 2 调用。
- **名字的转换**：
  - 先展开 wifip2pd 用的 D2D 两字节代码（`putAsNameD2Dv1`，表 `_v1_labels`）：`c0 0c` → `_tcp.local`，`c0 1c` → `_udp.local`，`c0 11` → `local`，`c0 27`（指回记录名）→ 去掉。末尾不是 0 时补一个 0。
  - 再用 AWDL 字典重新压缩（`compressAwdl`，表 `_awdl_labels` 共 14 项）：逐字节扫描，遇到第一个 0 停下（0 不写出）；每个位置取表序第一个匹配的项，写成两字节代码，否则照抄这个字节。字典：`c0 01`–`c0 03` 是 `_airplay._tcp.local` / `_airplay._udp.local` / `_airplay`，`c0 04`–`c0 06` 同样是 `_raop`，`c0 07`–`c0 09` 同样是 `_airdrop`，`c0 0a` `_tcp.local`，`c0 0b` `_udp.local`，`c0 0c` `local`，`c0 0d` `ip6.arpa`，`c0 0e` `ip4.arpa`。
  - 例：`_airdrop._tcp.local` 编成 `c0 07`；`<实例>._airdrop._tcp.local` 编成 `<实例标签> c0 07`。
- **空口记录**（`copyData`）：`02 | len = n + v + 7 | nameLen = n + 1 | 名字（n 字节，无结尾） | rrtype | rdlen = v | 00 00 | rdata（v 字节）`。
  - PTR 的 rdata 按名字同样展开再压缩（`c0 27` 去掉后只剩实例标签）。
  - SRV 的 rdata 前 6 字节（优先级、权重、端口）照抄，目标主机按名字处理（`c0 11` → `c0 0c`）。
  - TXT 和其它类型的 rdata 照抄。
- **发哪些、按什么顺序**（`buildServiceResponseTlvs`）：
  - 只发名字里含 `airplay`、`raop` 或 `airdrop` 的记录（`validRecordForBonjourOffload`，区分大小写；控制项 `bonjour_offload_accept_any_record` 打开时才不过滤）。`_appsvcprepair` 一类默认不发。
  - 先发全部 PTR，再发 SRV，再发 TXT，各自按入队顺序。
  - 只放在 MIF 和单播 MI 里，PSF 不带；模板 0x4b0 B，放不下的记录跳过并在 0x06 的 flags 置 0x20。
  - ip6.arpa 的 PTR 不当 0x02 发：`updateLocalRequests` 单独存一份（后到的覆盖），在 MIF 里作为 0x10 发出，内容是 `03 | 目标主机（压缩后）`，也就是 SRV 指向的那个主机名（wifip2pd 用的是一个 UUID）。
- **0x06**（`buildServiceParamTlv`）：`06 | len | flags | 00 00 | SUI u16 | 字节位图 u32 | 非零字节`。
  - SUI：IOCTL 119 设置，此后每次 0x02 的增删加一（`updateLocalRequests`）。
  - SSTH：对每条已入队的 0x02 记录（不论名字过滤）取展开后名字的 CRC-8（多项式 0x07，初值 0，查表 `crc = table[crc ^ byte]`），在 32 字节位图里置位；字节位图第 i 位表示第 i 个字节非零（`updateSSTH`）。浏览记录记在另一张图里，不进 0x06。
- 以上的表项（14 + 4 项字符串）、CRC 参数、SUI 和 SSTH 的写入点都已对照反汇编逐字节核过；名字过滤用到的三个字符串也核过。

## 修复（cd88ag，2026-12-06 00:09 已上机，结果见下一节）

- `UniXNU-sheng @ d25457d`（`WifiAwdlCore.h`）：存储的 IOCTL 119/120 状态不变，推给驱动时按上面的规则编码：0x06（SUI + 记录算出的 SSTH）、0x10（ip6.arpa PTR 的目标）、0x02（只含 airplay/raop/airdrop，PTR → SRV → TXT），不发 0x01。
- `Ath12kWifi @ 98aabf8`：驱动从板级传来的 0x10 取主机名，替换写死的 `sheng-macos`，MIF 的 ARPA 因此和 SRV 的目标主机一致；0x10 不再当服务重复发。
- 与 Apple 的差别：我们的 0x02 在 PSF 里也带（解码器照样能解），放不下时驱动按游标轮换而不是跳过；`compressAwdl` 遇到整串等于记录名时写 `c0 00`（wifip2pd 会因此失败），我们不做这一步，D2D 输入本来也碰不到。
- 主机验证（当回合）：
  - `check-wifi-awdl-host` 1617 项 PASS（新增的用例用合成记录，逐字节比对整段输出），`test-awdl-proto` 517 项 PASS，`test-p2p-awdl` 742 项 PASS，`test-mainline-runtime` PASS。
  - 会话临时目录里的交叉核对（样本来自平板日志，不入库）：板级 C 实现与逆向代理独立写的 Python 模型，对 9 个样本的 0x02、0x10、SSTH 输出逐字节一致；把板级输出喂给真实的驱动组帧代码，得到的 9 个 MIF 和 9 个 PSF 在 wifip2pd 解码模型里全部能解开（原来 9/9 失败）。解码模型是对反汇编的重写，不是真的 wifip2pd。
- **置信度**：
  - 记录布局：解码器与 wifip2pd 自己的编码器一致，置信度高。
  - 名字规则：来自反汇编，模拟器还没拿真实的 Apple 帧验证过，置信度中高。
  - 模拟器（只用 Python 标准库，在会话临时目录）的结果：9 个样本都死在同一处；只改布局时死在名字末尾；布局改好、`c0 0c` 换成 `c0 0a` 后整帧能解开。

## cd88ag 上机结果（2026-12-06 00:09，AWDL-only，rxcfg=32776）

用户结果：Mac 和 iPhone 的隔空投送里仍然看不到平板，平板也看不到它们。日志显示两边都比上一轮前进了一层，然后停在同一个地方：经 awdl0 的单播 TCP 两个方向都建不起来。

- **发现层已经通了（Mac 方向）**：
  - Mac 的 wifip2pd 不再报 `Failed to parse event[48]`（0 次）。
  - 内核第一次出现 `Posted Peer Presence for 72:5F:11…`，wifip2pd 发现了平板的 `…._airdrop._tcp.local`（-31 dBm）。
  - Mac 的 mDNSResponder 经 awdl0 收到了平板发的组播 mDNS 应答，rapportd 解析出平板 `_appsvcprepair` 的 SRV（端口和主机名都对）。
- **发现层已经通了（平板方向）**：
  - 平板 wifip2pd 60 s 内收到 259 个动作帧，0 丢弃，`Posted peer presence for <Mac 的 awdl0 MAC> on awdl0`。
  - 它对 Mac 和 iPhone 的 `_airdrop._tcp` 实例发起了 TXT 浏览，对两台的 `_appsvcprepair` 报 `datapath established`，并开始解析主机的 AAAA。
  - Phase A 生效：平板 `ndp` 里有 Mac 和 iPhone 的 `fe80::…%awdl0` 邻居项，`wifi-awdl: node presence` 正常登记。
- **卡住的地方：单播**：
  - Mac 的 rapportd 往平板发 TCP SYN，重传 7 次以上没有回应。
  - 平板的 rapportd 往 Mac 和 iPhone 发起 TCP，约 26 s 后两条连接都以失败告终。
  - 平板驱动整个窗口只收到 5 个 AWDL 数据帧（`da=55/5`），发出了 55 个。
  - Mac 内核：`Ignoring cache request for 72:5F:11…, … CPC 0 max 8 have HTorVHT:0`，随后 `cachePeer: Peer could not be cached`，`Cached peer count 0`。
  - sharingd 在发现平板约 48 s 后以 `isAirDropable=false` 丢掉它，因为连接一直建不起来。
- **还没解释的现象**：Mac 隔二三十秒给平板报一次 `Posted Peer Absence`（00:09:57、00:10:20），收到下一帧又重新报出现。放到 HT 修好之后再看。

## 根因二：平板不带 HT/VHT 能力，Mac 不肯把它放进固件对端缓存（26C5035r IO80211Family）

- `IO80211P2PDataPathManager::addPeerToFWCache` 先查 `IO80211AWDLPeer::hasHTorVHTCaps()`，即对端对象的 `htCapable` 或 `vhtCapable` 标志。两个都是 0 就打 `have HTorVHT:0`，不缓存。不在固件缓存里的对端收不到单播数据。
- 这两个标志只从收到的帧里来：
  - **0x07 Enhanced Data Rate Capabilities**：`doMinimalAFProcessing` 跳过 TLV 头和值开头的 2 个字节，把剩下的部分交给 `IO80211Peer::parseHTCapTLV`。不超过 26 B 就当作 HT Capabilities 元素的正文收下，并置 `htCapable`。Apple 自己的 `buildEnhDataRateTlv` 写的是 `00 00` 加 18 B，值长 20。
  - **0x11 IEEE80211 Container**：里面的 VHT Capabilities 元素（12 B 正文）经 `parseVhtCapTLV` 置 `vhtCapable`。
- 平板从来没发过这两个 TLV。Mac 和 iPhone 的每个 PSF、MIF 里都有 `07:20` 和 `11:14`（平板抓到的帧的 TLV 列表）。
- wifip2pd 那一侧：平板发的 0x07 和 Apple 的一样长、结构相同，所以 wifip2pd 读的字节数和读 Apple 帧时一样，不会越界。wifip2pd 里 `HTCapabilities must be at least …` 这条检查属于元素容器（0x11）的解析器，0x07 不经过它。

## 修复（cd88ah，2026-12-06 00:44 已上机，结果见下一节）

- `Ath12kWifi @ ad5d6c1`：PSF 和 MIF 都带 0x07，值是 `00 00` 加 18 B 的 HT Capabilities 正文：
  - 20 MHz，SM 省电关闭，20 MHz 短 GI，RX MCS 0–7，A-MPDU 无额外限制。
  - 信道序列只用 20 MHz 的操作类，所以不声明 40 MHz。
  - `NW_AWDL_OMIT_HT_CAPS` 可以把它去掉，供诊断用。
  - 0x11（VHT）先不发：`hasHTorVHTCaps` 两者有一个就够。
- `UniXNU-sheng @ fa82546`：子模块指针。
- 主机验证（当回合）：
  - `test-awdl-proto` 537 项 PASS（新用例先因符号未定义编译失败，实现后通过）。
  - `test-p2p-awdl` 742 项 PASS，`test-mainline-runtime` PASS。
  - 会话临时目录里的端到端核对：板级输出经驱动组帧后，18 个帧在 wifip2pd 解码模型里全部能解开，0x07 位于 0x0c 之后、0x06 之前。
- 查重：`gh search prs` 在 UniXNU、CrossDarwin、rponeawa 下搜 `awdl HT capabilities`、`HTorVHT`、`enhanced data rate awdl`，都没有结果。本地 `git log --all -S ENH_DATA_RATE` 只命中 `2c3ca00`，那次只定义了标签，没有发送。查过，没有。
- 上机要看：
  - Mac 内核不再打 `have HTorVHT:0`，`Cached peer count` 变成 1。
  - Mac 发给平板的 SYN 有回应，平板驱动的 `da=` 接收数明显增长。
  - 平板发往 Mac 的 TCP 能建立。

## cd88ah 上机结果（2026-12-06 00:44，启动会话 `6799DE02…`）

用户结果：仍然互相看不到。根因二已在实机上确认修好，卡点又往下走了一层。

- **HT 修复生效**：Mac 内核不再打 `have HTorVHT:0`，改为 `addPeerToFWCache: Adding peer=72:5F:11…`、`Caching peer: (72:5F:11…) (I:0) (V:a2) (CC:149)`、`Add cache indication … peer VALID, role 6`。5 次缓存，每次约 4–10 s 后以 `Due to Inactivity` 撤销。
- **新的卡点：单播一帧都没成功**：
  - Mac 每次缓存平板后都往它发包。`Cached:<72:5F:11…>` 的统计：`txQ` 21–40，`txOk` 全 0，失败 100%，全部记在 `txFailOther`，`txNoAck` 为 0，`RxPkts` 全 0。
  - 这些数组有 16 项，按信道序列的 16 个 slot 计数（对照：同一窗口里 Mac 和 iPhone 在 slot 0、2、8、9、10 上收发了 270 多个包，失败 4%）。Mac 对平板的失败集中在 slot 2、8、10，正好是平板 idle 序列里有信道的那几个（0/2/10 = 149，8 = 6）。
- **这次 AWDL-only 只持续了约 100 s**（平板 en0 08:47:08 断开，08:48:49 重连）：
  - Mac 的 5 次缓存都落在平板 en0 还连着的时候。那时平板按共存规则大部分时间留在家里的信道上，在自己的 AWDL slot 里多半不在，100% 失败在预期之内，说明不了 AWDL-only 的情况。
  - AWDL-only 的 100 s 里 Mac 没有给平板报 absence，也没有"No Action frames"，说明平板的帧连续可见。但 Mac 也没有再缓存平板：rapportd 早先的 SYN 已在 00:47:09 用完（11 个 SYN），sharingd 没有对平板发 HELLO。
  - 平板这边：08:47:41 平板 wifip2pd 发现了 Mac 的 `_airdrop._tcp`（"SRV cached in peer, resolve ready"），08:47:54 发现了 iPhone 的；rapportd 连 Mac 的 TCP 在 08:48:06 失败。窗口里平板发了 20 个数据帧，Mac 一次缓存都没触发，所以平板的单播 SYN 没有被 Mac 收到。
  - 平板监控口在 Mac 那次缓存窗口（00:47:01–05，Mac 排队 33 帧）里只多看到 6 个 AWDL 数据帧（不分目的地址），说明 Mac 发给平板的单播基本没被平板的射频听到。
- **Mac 在这个窗口里处于 AWDL Low Power**：`LQM-WiFi:AWDL State … Low Power(4) DutyCycle 10 … AWDL Active Time 599ms(9%)`，master 是 iPhone，Mac 的 en0 在 2.4 GHz（`Infra on 2G. set awdl_aftxmode suppress`）。也就是说 Mac 只有约 9% 的时间在 AWDL 信道上，单播必须正好落进双方共同的 64 TU slot。
- **其它核对过、不是卡点的**：
  - Mac 的 wifip2pd 解析平板主机名时 `Cannot find datapath for e3d7881c-…`，随即 `Recovered by providing ad-hoc AAAA record to fe80::705f:11ff:fee1:5765`，地址正确。
  - Mac 的 wifip2pd 从空口拿到了平板 AirDrop 实例的 PTR/TXT（"SRV cached in peer, resolve ready"）。
  - 08:48:46 的 `awdl: runtime stopped/enabled` 是用户重连 Wi-Fi 时 wifip2pd 重启 AWDL，不是故障。
  - Mac 的 sharingd 有 `dropping endpoint - isAirDropable=false`，端点名被日志隐去，没法对应到具体设备。
- **还要查清的两个方向**（下一版先加计数再改行为）：
  - 平板什么时候在信道上：平板的 slot 时钟由收到父节点帧时的主机时间（监控环处理时刻，不是硬件时间）推出，`rs=123/109` 说明约一半的同步帧和本地时钟差超过 1.5 ms。再加上每个 slot 的 ROC 启动延迟，平板实际在信道上的时间和它宣称的 slot 对得多准，现在没有数据。
  - 平板什么时候发单播：数据帧只按平板**自己的**信道序列放行，不看目的对端的序列。对一个只有 9% 时间在 AWDL 上的 Mac，这样发出去的帧大多落空。
  - 另外两条也可能有影响：IOCTL 120 的单播服务请求仍是裸帧（16 B 头、时间戳为 0、没有同步 TLV），数据帧不等 ACK、没有硬件重传。

## cd88ai 上机结果（2026-12-06 01:24，只加计数，AWDL-only 09:25:57–09:29:57 平板时间，满 4 min）

用户结果：仍然互相看不到；Mac 能看到 iPhone，看不到平板。

- **根因三：平板的 AW 时钟跟不住网络，Mac 判定平板不同步**：
  - Mac 内核对平板打 `SYNC_INFO: … MI AF has sequence number:(50216), current window:(50240) … timeSync(Dut:false Peer:false), SyncErrors(8)`，之后 `SyncErrors(16)`。平板帧里宣称的 AW 序号比 Mac 当前的窗口晚 3–26 个 AW（约 50–430 ms）。
  - 平板侧 `al` 行同父节点的漂移：`dr` 的最后值在 −74 ms 到 +435 ms 之间跳，每 30 s 的最大值 440–590 ms，超过 8 ms 的帧 482 个。漂移为正表示接收时间戳偏晚：时间戳取的是 RX 环被处理时的主机时间，最多晚到半秒。
  - 旧逻辑见到偏差超过 1536 µs 就整体重同步，于是平板的时钟会跟着一个晚到的时间戳跳到"过去"，宣称的 AW 序号落后，slot 也错开。`rs=707/1192`：约 37% 的父节点帧触发了重同步。
  - `al k=` 在当前 slot 对上的约 60%（1145/1898），说明平板的时钟有时对、有时错。
- **Mac 在整个 AWDL-only 窗口里一直缓存着平板，但一个单播都没发出去**：
  - Mac 每秒 ping 平板，`Cached:<72:5F:11…>` 每 5 s 一行，`txQ` 5–11，`txOk` 全 0，失败全在 `txFailOther`，`txNoAck` 一直是 0，`RxPkts` 全 0。
  - `txNoAck` 为 0 说明 Mac 根本没把帧发到空口（发了没 ACK 才记 NoAck），结合 `timeSync Peer:false`，是 Mac 认为平板不同步、不给它排单播。
- **平板发的单播数据帧一个 WMI 完成都没有**：
  - `txd=134/73/118`：单播 134、组播 73，单播里 118 帧发出时目的端按它自己的序列正在这个信道上。
  - `ud=0/0/0/0`，`um=0/0/0/0`。全部完成都记在组播类：`g=2890/31/0/0`，正好等于 PSF 983 + MIF 1865 + 组播数据 73。单播数据帧既没有成功也没有失败的完成事件。
  - ath12k 把 `WMI_OFFCHAN_DATA_TX_COMPLETION_EVENTID` 当未知事件静默丢掉（只有调试日志），而 AWDL 的 ROC 打开了 `scan_f_offchan_data_tx`。如果固件把这类数据帧的完成报在这个事件上，每个单播帧都会泄漏 skb 和一个 txmgmt idr 槽（上限 512）。
  - 因为单播帧不完成，`tl`（提交到完成的延迟，按顺序配对）被错配，平均 1–3 s，不可信。`roc=0/0`：ROC 就绪在请求返回前已处理，测不出延迟。
- **平板 ping 的结果**：平板对 Mac（`46:34:ad…`）和 iPhone（`3A:0A:B5…`）的单播 ping 全部丢失。`ff02::1` 偶尔多收到回包（09:26:25 +4，最长 231 ms；09:29:01 +1，120 ms），说明对端偶尔有单播回到平板。`rxd` 发给平板的数据帧整段只有 5 个。
- Mac 侧 `ping6` 的正常输出因为进程被 kill 而丢在缓冲区里，只留下 01:25:59–01:26:03 的 5 行 `No route to host`（Mac 01:25:58 撤销、01:26:03 重新上报平板）。下次用 `ping6 -c <次数>` 让它自己退出。

## 修复（cd88aj，Not run on hardware）

- `Ath12kWifi @ e7a295f`：同步父节点改用最小延迟滤波。接收时间戳只会偏晚，偏晚只会让我们看起来"超前"：
  - 偏差 < −1536 µs（证明我们落后）：立即采用这一帧。
  - 偏差 > +1536 µs：不动时钟，计入 `resync_late_held`；只有连续 3 s、至少 8 个新帧都说我们超前，才把时钟往回拨"这段时间里最小的偏差"（`resync_ahead_shift`）。
  - 换父节点照旧立即采用；每个新帧只判断一次，对旧数据的重算不再改时钟或计数。
  - 测试 `test_clock_min_delay_filter`：4 s 的帧大多晚 5–400 ms、每四帧有一帧及时，时钟不动、误差 < 2 ms；人为让时钟落后 6 ms，下一帧及时帧立刻纠正；父节点时间轴后退 10 ms，前 3 s 不动，之后拨回、误差 < 2 ms。原来"5 ms 晚到的单帧要重同步"的断言改成"不重同步"，并补一条"落后时立即重同步"。
- `Ath12kWifi @ b829d9a`：新补丁 `ath12k-awdl-offchan-data-compl.patch`（最后应用，只改 `wmi.c`）。解析 `WMI_OFFCHAN_DATA_TX_COMPLETION_EVENTID`（`desc_id, status, pdev_id`），走 `wmi_process_mgmt_tx_comp` 完成帧、释放 idr，hook 照常按类别计数；`ua` 行加 `oc=事件数/没配上的`。如果下次 `oc` 仍是 0、`ud` 仍是 0，说明固件把单播数据帧静默丢了，要换发送方式（例如给对端建固件 peer）。
- 字段布局按高通 WMI 的 `wmi_offchan_data_tx_compl_event_fixed_param`（desc_id、status、pdev_id 依次排列），没有在本机固件上核对过；`oc` 的第二个数会暴露配不上的情况。
- 主机测试：`test-awdl-proto` 773 项 PASS，`test-p2p-awdl` 742 项 PASS，`test-mainline-runtime` PASS，`check-wifi-awdl-host` 1617 项 PASS；补丁以 fuzz 0 应用，打过补丁的 `wmi.c` 通过语法检查。
- 查重：`git log --all -S` 搜 `OFFCHAN_DATA_TX_COMPLETION_EVENTID:`、`offchan_data_tx_compl`、`ahead_win`、`minimum-delay`；上游 ath11k、ath12k 只定义了这个事件号，没有处理；`gh search prs --owner UniXNU` 搜 `offchan data tx completion`、`awdl clock`、`awdl resync`。查过，没有。

## cd88aj 上机结果（2026-12-06 01:47 启动，AWDL-only 平板时间 09:50:31–10:01:16）

- 平板 09:57:32 自动睡眠（`synchronous sleep quiesce complete`、`awdl: runtime stopped (sleep quiesce)`），10:00:49 才醒，Mac 01:57:21 撤销平板。实际有效的 AWDL-only 时间约 7 min。下次测试时要让平板屏幕保持常亮。
- **时钟修复生效**：整个窗口 Mac 对平板没有一条 `SYNC_INFO`/`SyncErrors`（cd88ai 有 8→16）。平板 `rs` 从 cd88ai 的 707 次/4 min 降到 151 次/7.5 min。平板同父节点的接收时间戳仍然偶尔晚到 0.5 s（`dr` 每 30 s 最大 0.42–0.52 s），滤波把它们挡在时钟外。
- **Mac → 平板仍然发不出去**：
  - Mac 每 16 s 一轮：把平板加入固件缓存（`Add cache indication … peer VALID, role 6`，与 iPhone 相同），排队的帧几乎立刻全部失败（`txFail` 100%，全在 `txFailOther`，`txNoAck` 0），约 7 s 后以 `Due to Inactivity` 删掉，8 s 后重来。
  - 失败落在 Mac 的 slot 2、8、9、10，正是 Mac 给 iPhone 发送成功最多的几个 slot（iPhone 同期 1168 帧，失败 1%）。
  - Mac 发给平板的帧是 VO（ping），`RxPkts` 一直是 0。
  - 平板这次收到了 76 个发给自己的数据帧（cd88ai 只有 5 个），其中 40 个在 09:55:12–09:55:42。还不知道是谁发的、平板有没有回 ACK。
- **平板 → Mac 仍然没有完成事件**：`txd` 单播 90，`ud=0/0/0/0`，`oc=0/0`。cd88aj 加的 offchan 完成事件一次都没来：固件没有用这个事件报告这些帧，而是收下后既不发完成、也不报错。组播数据和动作帧照常完成（`g=3959/26/0/0`）。
- Mac 侧的缓存只记 `Non-SDB: infra on 0`（iPhone 是 `SDB: infra on 40`），版本 `V:a2`、控制信道 149，与 iPhone 一致。

## 修复（cd88ak，Not run on hardware）

- `Ath12kWifi @ fb27d83`：新补丁 `ath12k-awdl-offchan-data-tx.patch`（在 offchan 完成补丁之后应用，只改 `wmi.c`）。
  - P2P 设备上的单播数据帧改用 `WMI_OFFCHAN_DATA_TX_SEND_CMDID`（高通给 ROC 期间数据帧用的命令，固定参数与 mgmt 命令相同，完成走 `WMI_OFFCHAN_DATA_TX_COMPLETION_EVENTID`，cd88aj 已能处理）。
  - 只在固件声明 `WMI_TLV_SERVICE_OFFCHAN_TX_WMI`（123）或 `WMI_TLV_SERVICE_OFFCHAN_DATA_TID_SUPPORT`（144）时这样发；都没有就照旧走 mgmt 命令。
  - 服务位在 service-available 时记一行 `awdl: wmi svc offchan_tx_wmi=… offchan_data_tid=…`，发送时也写进 `ub` 行的 `sv=`。
- `Ath12kWifi @ d847e55`：发给自己的数据帧里，带 Retry 位的、SA 与序号重复的分别计数，记最后一个发送方的前 3 字节。新的 `ub` 行：`sf=重传/重复/发送方前缀 oc=完成事件/没配上/走 offchan 命令/没有服务位 sv=…`。
  - 读法：Mac 的帧大量带 Retry、重复，说明平板没有回 ACK；几乎不带 Retry，说明 Mac 发出来的少、但平板收到的都回了 ACK，问题在 Mac 那边的调度。
- 测试：`test-awdl-proto` 773 项 PASS（加了 offchan 发送的源码不变式），`test-p2p-awdl` 742 项 PASS，`test-mainline-runtime` PASS（新增重传/重复计数断言），`check-wifi-awdl-host` 1617 项 PASS。主机测试不编译 `wmi.c`，offchan 发送只有源码不变式和真机构建覆盖。
- 查重：`git log --all -S` 搜 `WMI_OFFCHAN_DATA_TX_SEND_CMDID :`、`rxd_self_retry`；上游 ath11k、ath12k 只定义了这个命令号；`gh search prs --owner UniXNU` 搜 `offchan data tx send`、`awdl unicast`、`WMI_OFFCHAN_DATA_TX`。查过，没有。

## cd88ak 上机结果（2026-12-06 02:22 启动，AWDL-only 平板时间 10:26:33–10:33:28，平板全程醒着）

用户结果：仍然互相看不到。这一轮找到了两个方向各自的根因。

- **根因四（平板 → 对端）：单播数据帧在 mac80211 里就被丢了，从没到过驱动**：
  - bridge 提交了 213 个单播数据帧（`txd`），可 `ub` 行 `sv=0`、`oc=0/0/0/0`：`ath12k_wmi_mgmt_send` 里新加的判断一次都没碰到单播数据帧，也就是说它们根本没到 WMI 这一层。
  - 编进去的 `out/mac80211/tx.c` 与主线逐字节相同。主线的 `ieee80211_tx_h_check_assoc` 对单播数据帧要求目的站点已关联，否则 `TX_DROP`；AWDL 对端永远不是关联站点，组播不受这条限制。这和"只有组播数据有完成、单播一个都没有"完全吻合，cd88ai/cd88aj 的"单播没有完成事件"也是这个原因，与固件无关。
  - 主机上复现：主线运行时测试（真实 mac80211 + 假驱动）里，bridge 提交一个单播 AWDL 数据帧后 `txd_uc == 1`，但假驱动的 `tx()` 没收到，断言失败。
- **根因五（对端 → 平板）：平板不回 ACK**：
  - 发给平板的 116 个数据帧里，107 个带 Retry 位，99 个与上一帧的 SA、序号相同（`sf=107/99`）。发送方是 iPhone（`3a:0a:b5…`）和 `da:82:02…`（应是 Mac 这次的 AWDL 地址）。对方收不到 ACK 才会这样重传，Mac 那边的 `txFailOther` 也是这个结果。
  - ROC 用的 scan vdev 地址就是 awdl0 的 MAC（scan link 的 vdev 用 `vif->addr` 创建）。可疑的是 ROC 的扫描方式：上游 ROC 本来就是被动扫描（`scan_f_passive`），我们的补丁又加了混杂过滤（`scan_f_promisc_mode`）。两者都可能让固件不把发给 awdl0 的帧当作自己的、不回 ACK。光看源码定不下来。

## 修复与诊断（cd88al，Not run on hardware）

- `Ath12kWifi @ 826a5bb`：`tools/prepare-mac80211.py` 把 `tx.c` 生成为打过补丁的副本（其余 82 个文件照旧是指向主线的符号链接），补丁 `mac80211-awdl-p2p-device-data.patch` 让 `check_assoc` 像放行 OCB 一样放行 P2P 设备；`out/mac80211/source.json` 记录补丁和输入、输出哈希。单播帧此后走组播数据已经验证可用的同一条路，序号由 mac80211 分配，ROC 合并照旧。README 写明了这处偏离主线。
  - 先写失败测试：主线运行时测试断言单播 AWDL 数据帧到达假驱动，改前失败（`tx_frames == frames_before + 1u`），改后通过。
- `Ath12kWifi @ 944145a`：`kern.unixnu_awdl_rxcfg` 加两位，下一个 ROC 生效：bit 16（65536）去掉混杂过滤，bit 17（131072）改成主动扫描。`ub` 行的 `rc=` 记录当前用的方式（0x10 | 位）。
- 抓取脚本 `aea8b9e`：第三个参数按 AWDL-only 窗口开始后的秒数依次写 rxcfg。这次用 `100:98312,200:229384`，一个窗口里依次测三种方式：0–100 s 原样，100–200 s 去掉混杂过滤，200 s 后再改成主动扫描。看每段 `sf` 里 Retry 的比例。
- 测试：`test-awdl-proto` 773 项 PASS（加了 ROC 方式的源码不变式），`test-p2p-awdl` 742 项 PASS，`test-mainline-runtime` PASS（新增单播到达驱动、rxcfg 新位的断言），`check-wifi-awdl-host` 1617 项 PASS。
- 查重：`git log --all -S` 搜 `NL80211_IFTYPE_P2P_DEVICE)`（补丁目录）、`ROC_NO_PROMISC`，只有本次提交和更早的 hw.c link_id 修复 `fd66e94`（另一个丢帧点）；`gh search prs --owner UniXNU` 搜 `check_assoc`、`awdl mac80211 unicast`、`awdl ack`、`scan_f_promisc_mode`；`gh search code` 在 CrossDarwin、rponeawa 搜 `ieee80211_tx_h_check_assoc`。查过，没有。

## cd88al 上机结果（2026-12-06 10:13–10:27，启动会话 `DAE7DCA5…`）

用户结果：仍然互相看不到，但**平板 → 对端单播数据发送端到端首次跑通**，且三段扫描 A/B 排除扫描标志后经源码审计锁定了平板不回 SIFS ACK 的真正根因。

- **根因四修复实机生效（平板 → 对端单播跑通）**：
  - 固件同时声明 `WMI_TLV_SERVICE_OFFCHAN_TX_WMI`（123）与 `WMI_TLV_SERVICE_OFFCHAN_DATA_TID_SUPPORT`（144）（`ub sv=103`）。
  - 237 帧单播数据经 `WMI_OFFCHAN_DATA_TX_SEND_CMDID` 下发（`oc=0/0/237/0`），经 `WMI_MGMT_TX_COMPLETION_EVENTID` 返回完成事件（`ua ud=177/14/46/0`）。
  - `txd=237/108/181`：发出时对端在信道上的 181 帧中 **177 帧获得硬件 ACK（97.8%）**；46 帧 NoACK 基本对应发往离槽对端的 56 帧。
  - Mac 内核 `Cached:<72:5F:11…>` 首次录得 **`RxPkts = 123`**（`[30 6 17 0 1 2 0 0 36 2 26 2 1 0 0 0]`），其中 46 帧是在平板 `en0` 仍关联且 `monvdev=OFF` 时送达的。
  - **首次录得双向单播 IPv6 `ping6` 回包**：平板 `ping.log` 收到 Mac（`18:18:11` 1 rx +1 dup 1308 ms；`18:18:41` 1 rx +13 dup 893 ms）与 iPhone（`18:25:58` 1 rx +2 dup 233 ms）的 Echo Reply。
- **三段 ROC 扫描 A/B 排除扫描标志**：
  - `rc=10`（被动+混杂）、`rc=11`（去混杂）、`rc=13`（主动+去混杂）三段均无 SIFS ACK：Mac 侧 `txQ=626, txOk=0, txFailOther=626 (100%)`，平板侧 `ub sf=81/77`（`rc=13` 亦出现 `+2` 重复 Retry；`en0` 在线且 `monvdev=OFF` 时亦出现 `sf=11/8`）。重连 Wi-Fi 后固件未卡死。
- **根因五（真正根因）：mac80211 创建 `P2P_DEVICE` 时忽略了 `params->macaddr`**：
  - `deps/linux/net/mac80211/iface.c:2214–2228`（`ieee80211_if_add`）的 `NL80211_IFTYPE_P2P_DEVICE` 分支与 `ndev` 分支（2265 行）不同，直接调用 `ieee80211_assign_perm_addr()` 把 **`en0` 出厂 MAC（`wiphy->perm_addr`）** 写入 `wdev->address` / `sdata->vif.addr` / `sdata->vif.bss_conf.addr`，完全忽略了 `bridge` 传入的 `awdl0` LAA MAC。
  - 随后 `ath12k_mac_vdev_create()`（`mac.c:10263, 10286`）用 **`en0` 出厂 MAC** 创建固件 `P2P_DEVICE` VDEV，导致 WCN7850 硬件 RXPCU 收到 `RA = 72:5F:11:E1:57:65` 单播帧时判定非本机地址、绝不发 16 µs SIFS ACK（且关闭混杂过滤后不再把该单播帧送入 RX）。
  - 同时确认 `nw_awdl_bridge.c:600` 保持 `dont_wait_for_ack = true` 正确（`offchannel.c:1010` + `wmi.c:786` + `cd88al` `ud=177/14/46/0` 表明固件已执行单播 ACK/重传并回报状态 0/3）。
- **附带观察**：
  - iPhone（SDB ch 40）当选 Master 后（`t=396–666s`），`adopt_chanseq` 把 slot 8 的 ch 40 滤为 0，使 ch 6 ROC 冻结 4.5 min（`c=294/0/1607`），2.4 GHz 关联的 Mac 失去 slot 8 交汇。
  - `en0` 在线且 `monvdev=OFF` 时（`t=95..245s`），平板仍收到 129 PSF + 243 MIF + 12 单播数据并成功发回 45/51 获 ACK 单播帧，`md4 ri=1220/0`、`en0` 零卡顿，为后续无 monitor vdev 的 `en0 + awdl0` 共存提供了重要线索。

## 修复（cd88am，已构建打包，Not run on hardware）

- 镜像：`UniXNU/out/flash/boot-v4-payload.bigwin-cd88am-awdl-p2pmac-on.img`（`210,915,328` B，SHA-256 `43e47c5b5b90b3e1a08a45028c476c3a0264922cff10d9ff5e38ac336cc870e4`），构建 0 警告 0 错误，`__TEXT` 余量 `9,642 B`，UEFI 内核 `472370e2…` 不变，启动参数与 `scripts/baselines/awdl-on.args` 逐字一致，NativeMetal CDHash `ab6399…` 在 trustcache 内；来源 `UniXNU/out/provenance/cd88am-awdl-p2pmac-on.json`。

- `Ath12kWifi @ 49fc32d`：新增 `tools/patches/mac80211-awdl-p2p-device-macaddr.patch`，修补 `net/mac80211/iface.c` 让 `NL80211_IFTYPE_P2P_DEVICE` 在 `params && is_valid_ether_addr(params->macaddr)` 时采纳 `params->macaddr` 并同步写入 `wdev->address` / `vif.addr` / `bss_conf.addr`；在 `tools/prepare-mac80211.py` 注册 `iface.c`（`out/mac80211/source.json` 同时记录 `iface.c` 与 `tx.c` 补丁及哈希）、`README.md` 说明偏离、`nw_awdl_bridge.c` 打印 `p2p up` 实际 MAC。先写红测 `memcmp(last_p2p_vif_addr, st.self_mac, 6u) == 0` 确认失败，补丁后通过。
- `Ath12kWifi @ 820e65a`：
  - 新增 `nw_awdl_proto_peer_ready_on_chan()`（含 6 ms 槽尾保护），`nw_awdl_bridge_step()` 扫描 `tx_slots` 优先发送就绪帧（组播、对端在槽、或滞留 ≥ 320 ms 兜底）并保持同对端 FIFO 顺序，仅剩离槽单播待发时不置 `tx_kick`（`next_wait_ms > 0`）；
  - `nw_awdl_data_rx_hook()` 按 `(SA, TID, sequence control)` 对带 `Retry` 位的自收单播帧在解封前去重（16 槽堆内缓存），保留 `rxd_self / rxd_self_retry / rxd_self_dup` 遥测；
  - `nw_awdl_proto_recompute_election()` 在 Master 无 ch 6 且 slot 8 为空/非社交信道时保留 `slot 8 = ch 6`；
  - 有对端时进入每个新 AW 槽位发送槽首 MIF 保活；零新增日志格式串。
- `UniXNU-sheng @ c0759a4`：子模块指针。
- 宿主机验证（当回合）：`test-awdl-proto.py`（795 项 + cd88q 不变式）、`test-p2p-awdl.py`（742 项）、`test-mainline-runtime.py`（`allocations=1686 frees=1686` 零泄漏）、`test-buffers.py`、`test-cfg80211-control.py`、`check-wifi-awdl-host.py`（1617 项，`sleep-ack=0 ms`）、`check-ath12k-exports.py`（35/35）、`check-log-formats.py`（119/119）全部 PASS。
- 查重（2026-12-06）：`git log --all -S` 与 `gh search prs` 查过 `UniXNU/*`、`CrossDarwin/*`、`rponeawa/*` 的 `params->macaddr`、`peer_ready_on_chan`、`awdl`（除 `UniXNU#328` 外无相关改动）。查过，没有。
- 上机要看：`awdl: p2p up` 打印真实 `awdl0` MAC（`72:5f:11:…`）；`ub sf=` 重传率从 92% 骤降；Mac `Cached:<72:5F:11…>` 首次出现 **`txOk > 0`**；双向 `ping6` 丢包率下降、AirDrop `:8770` TCP 连通。若固件对 `P2P_DEVICE` 仍不回硬 ACK，则直接切入方案 Phase 2.1（独立非 Monitor 锚定 VDEV + `peer_create(00:25:00:FF:94:73)`）。

## cd88am 上机结果（2026-12-06 12:09，启动会话 `17CE52F1…`）

- **根因五实机彻底修好，且意外解锁 `en0 + awdl0` 不断网共存（`rxcfg=0`、`monvdev=OFF`）**：
  - `awdl: p2p up slot=1 mac=72:5f:11:e1:57:65` 证实 `P2P_DEVICE` 已采用 `awdl0` 真实 MAC。
  - 在 `en0` 正常连网且不启 monitor vdev 时，平板 `rxd=271/5/0`，`ub sf=0/0`（轻载）→ `21/8`（128 KB TCP 压测，重传率从 `cd88al` 的 **95% 降至 7.7%**，8 帧重复全部被去重拦截）；Mac `Cached:<72:5F:11…>` 首次录得 **`txOk = 49 / 57`（单窗最高 `6/6 = 100%`）**、**`RxPkts = 35`**。
  - 对端槽位门控命中率 100%：`txd=260/8/260`，`ud=206/38/9/0`（仅 3.5% NoACK；38 帧 `DISCARD` 来自 TCP 突发灌满固件离信道队列到槽尾）。
  - 双向 `ping6` 经 `awdl0` 最低 RTT **`13.744 ms`**；带 `SO_RECV_ANYIF` 的双向满载 1500 B MTU TCP 128 KB 随机二进制往返（256 KB）仅 **`2.0 s`、SHA-256 逐字节一致**，`en0` Wi-Fi 零断流（`md4 ri=1948/0`）。
- **根因六（休眠唤醒永久卡死 `inactive`）**：
  - 平板息屏休眠 51 min 唤醒后，`awdl0` 永久停在 `status: inactive`（`sharingd` 仍在 `awdl0:8770` 监听并通过回环广播，故访达只看到平板自己）；即使手动开关 Wi-Fi（`wifi: radio off/on applied`）亦无法恢复。
  - 代码根因：`sheng_awdl_handle_sleep()` 清零 `st->power_on = 0u`，`sheng_awdl_handle_wake()` 漏恢复 `power_on`，且 macOS `airportd` 的 `kPower(1)` 仅发往 `en0` 不发往 `awdl0`。

## 修复（cd88an，已构建打包，Not run on hardware）

- `Ath12kWifi @ caf0bfa`：`nw_awdl_bridge.c` 增加 6 帧 WMI 离信道数据 TX 在途流控（80 ms 陈旧保护 + 完成回调重arm `tx_kick`），消除 TCP 突发槽尾 `DISCARD`。
- `UniXNU-sheng @ be70ffe`：`WifiAwdlCore.h` 增加 `power_before_sleep`（兼容 `ShengSleep` + `PMRootDomain` 双次休眠调用），唤醒恢复 `power_on` 并调用 `sheng_awdl_sync_hardware()`；显式关 Wi-Fi 保持关闭；`WifiNet.cpp` `kPower(0/1)` 经弱符号 `sheng_wifi_awdl_radio_power()` 联动 `WifiAwdl.cpp`；`sheng_awdl_country_defaults()` 对齐 Apple 槽位（`0/2/10 = 5 GHz`、`8 = ch 6`）；更新 `Ath12kWifi` 至 `caf0bfa`。
- 查重（2026-12-06）：`git log --all -S` 查 `power_before_sleep`、`TX_INFLIGHT_CAP`，`gh search prs --owner UniXNU` 查 `awdl wake`、`awdl sleep`，无重复。查过，没有。
- 宿主机验证（当回合）：8 套测试全量 PASS（`check-wifi-awdl-host` 1625 项 `sleep-ack=0 ms`、`test-mainline-runtime` `allocations=1767 frees=1767`、`test-awdl-proto` 795 项、`test-p2p-awdl` 742 项等）。
- 镜像：`UniXNU/out/flash/boot-v4-payload.bigwin-cd88an-awdl-wake-on.img`（`210,915,328` B，SHA-256 `cc12838c81ab15d426226034666f04c2a374b6c7f8a48e3a6e810cc455381591`），0 警告 0 错误，`__TEXT` 余量 `9,626 B`，UEFI 内核 `472370e2…` 不变，启动参数与 `scripts/baselines/awdl-on.args` 一致，NativeMetal CDHash `ab6399…` 在 trustcache 内；来源 `UniXNU/out/provenance/cd88an-awdl-wake-on.json`。

## cd88an 上机结果（2026-12-06 16:08–16:47，启动会话 `3EE24897…`）

- **真机访达隔空投送首次完成双向交互（`en0` 全程在线、`rxcfg=0` 未开 monitor vdev）**：
  - 平板访达隔空投送界面首次出现本机 MacBook Air；用户点击发送后，MacBook Air 实时收到请求并弹出 macOS 27「Use AirDrop Code」通知（`User accepted AirDrop notification`、`txQ=12, txOk=11, RxPkts=10, txNoAck=0`），平板随后弹出 6 位隔空投送验证码输入框。
  - 输入验证码后转圈卡在 `No PIN info found in TXT record` / `Pin Pairing resolve callback -- no endpoints returned`——因为此时平板处于下述根因七的 `p=0` 失聪状态，收不到 Mac 更新后携带 PIN 信息的 MIF/TXT 广播。
  - 配合临时 `rxcfg=0` 刷新完成双向 256 KB 随机二进制 TCP（512 KB 总量）：建连 `732 ms`、Mac → 平板 `2.08 s`（`126 KB/s`）、往返 SHA-256 逐字节一致；Mac 内核 `Cached:<72:5F:11…>` 累计 **`txQ=2578, txOk=2449 (95.0%), txFail=5%, txNoAck=0, RxPkts=2196`**，`wifip2pd` 零解析错误。
- **根因七（WCN7850 ROC 扫频清掉 `HTT_RX_RING_SELECTION_CFG` MO 过滤）**：
  - `t=109s` 起 `md2 dv=660`（`hp=tp=5280`）冻结长达 10 分钟，而状态环 `ss` 持续涨到 `14,083`；期间对端全部超时（`p=0`）后永久不再恢复。
  - 对照实验：在 `rxcfg=0`（`monvdev=OFF`）下仅重发一次 `mode 1` 过滤命令（`sysctl -w kern.unixnu_awdl_rxcfg=0`），1.0 s 内 `dv` 立即解冻并收到苹果 PSF（`660 → 668`），随后在下一次 ROC 又冻住；连续 10 s 每 `0.5 s` 刷新一次后，4 个苹果对端瞬间全部恢复（`p=4, is_master=0`、`dv: 670 → 1356`、`a: +164`、`md4 ri=404/0`、`en0` 零卡顿），Mac 立即 `Posted peer presence`。
  - 代码根因：`nw_awdl_bridge.c` 的 `awdl_hw_set_rx_filter()` 缓存 `rt->rx_filter_mode == mode`，当 `p=0` 或连续留在 `en0` 同信道（ch 44）使 `want_rx_mode` 保持 `1` 时不再重发 `HTT_RX_RING_SELECTION_CFG`，ROC 扫频清掉过滤后芯片即对 MO 动作帧永久失聪。
- **连带定位（7b / 7c）**：
  - 7b：附近关联 ch 44 的苹果设备当 Master 时，`nw_awdl_proto.c` 的 `adopted_idle` 四槽全填 ch 44，丢掉了中国区主信道 ch 149 和 ch 6，Mac 日志报 `no overlap slots`。
  - 7c：`NW_AWDL_TX_INFLIGHT_CAP = 6` 在 6 Mbps 下 1500 B 突发约 `13 ms` > `6 ms` 槽尾保护，256 KB 回程仍有 `+38` 次 `DISCARD` 拖慢至 `29 s`。

## 修复（cd88ao，已构建打包，Not run on hardware）

- `Ath12kWifi @ 944ace2`：
  - `nw_awdl_bridge.c`：在 `nw_awdl_bridge_drain_scan_events()` 每次 `ev_foreign` 置 `rt->rx_filter_mode = -1`（并在 `nw_roc_request()` 同步 drain 后立即重下），保证每次 ROC 就绪自动重发 `HTT_RX_RING_SELECTION_CFG`，彻底消除 `p=0` / 同信道失聪（零 monitor vdev、零新增日志串）；
  - `nw_awdl_proto.c`：采纳 Master 信道序列时在 `adopted_active` / `adopted_idle` 始终保底法规 5 GHz 主信道（如 `CN`/`US` 的 ch 149）与 ch 6；
  - 收紧 `NW_AWDL_TX_INFLIGHT_CAP` 至 `3` 帧、`nw_awdl_proto_peer_ready_on_chan()` 槽尾保护至 `8 ms`。
- `UniXNU-sheng @ ae5c87a`：更新 `Ath12kWifi` 至 `944ace2`。
- 查重（2026-12-06）：`git log --all -S` 查 `rx_filter_mode = -1`、`NW_AWDL_TX_INFLIGHT_CAP`、`NW_AWDL_TX_MIN_REMAIN_MS`，`gh search prs --owner UniXNU` 查 `rx_filter_mode`、`rxdma_ring_sel_config`、`adopted_idle`，无重复。查过，没有。
- 宿主机验证（当回合）：8 套测试全量 PASS（`test-awdl-proto` 805 项 + cd88q 不变式、`test-p2p-awdl` 742 项、`test-mainline-runtime` `allocations=1788 frees=1788`、`test-buffers`、`test-cfg80211-control`、`check-wifi-awdl-host` 1625 项 `sleep-ack=0 ms`、`check-ath12k-exports` 35/35、`check-log-formats` 119/119）。
- 镜像：`UniXNU/out/flash/boot-v4-payload.bigwin-cd88ao-awdl-rxfresh-on.img`（`210,915,328` B，SHA-256 `98294c4261a1f32be5f6539de4e1027bc6f696f744bd28aeeced19d9aef486da`），0 警告 0 错误，`__TEXT` 余量 `9,626 B`（0 B 增量），UEFI 内核 `472370e2…` 不变，启动参数（891 B）与 `scripts/baselines/awdl-on.args` 逐字一致，NativeMetal CDHash `ab6399…` 在 trustcache 内；来源 `UniXNU/out/provenance/cd88ao-awdl-rxfresh-on.json`。

## cd88ao 上机结果（2026-12-06 17:04–17:41，启动会话 `ACA0F856…`）

- **根因七 100% 实机根治，MacBook 访达首次发现平板（`en0` 866.7 Mbps 全程在线、`rxcfg=0` 零 monitor vdev）**：
  - 连续运行 37 分钟期间，`md2 dv` 持续增至 `2,181+`（再未冻结），苹果动作帧 `a = 1,202+`，对端长期维持 `p = 3..4`，平板 `wifip2pd` 累计 `received=4615 dropped=0`，`en0` 零卡顿（`md4 ri=642/0`），`ub sf=4/0`（0 重复帧）。
  - 本机 MacBook 访达隔空投送首次发现平板（`"MacBook Pro"`），双端 `wifip2pd` 均完成 `_airdrop._tcp.local` PTR+SRV+TXT `resolve ready`；在 MacBook 点击平板后成功弹出「AirDrop Code Required」对话框。
- **根因八（CN 社交信道误纳 AP 家信道 ch 44，引发 `no overlap slots` / 1 秒 `Posted Peer Absence` 抖动与验证码推送丢包）**：
  - 在 `CN` 地区，Apple AWDL 社交信道仅含 **ch 6 与 ch 149**（`(6/149/149)`），不含 ch 44；因当前 Wi-Fi AP 在 ch 44，附近当选 Master 的苹果设备在其 `infra(44)` 槽位中通告了 ch 44（类似 Mac 的 `[44 0 149 0 0 0 0 0 6 0 149 0 0 0 0 0]`）。
  - `nw_awdl_proto.c` 原逻辑用非分国别的 `nw_awdl_is_social_channel(5220)` 判断，导致：① 第 1 帧将 `preferred_5g_freq_mhz` 覆写为 `5220`（`ch 44`）；② 第 2 帧起 `nw_awdl_proto_master_channel()` 返回 `44`（Mac 侧报 `CC:44`），使 `cd88ao` 的 ch 149 保底失效；③ `idle_chanseq` 按 `{0, 4, 8, 12}` 仅在槽 12 放置 `149`（与 Mac 的槽 `2, 10` 零交汇）；④ 因 `home_freq_mhz == 5220` 时离信道间隔为 `0 ms`，**90% 的 ROC 消耗在 ch 44（`c=18/773/68`）**。
  - 结果：Mac 每帧打印 `no overlap slots with [ 72:5F:11:E1:57:65 ]`、每 `1.000 s` 报 `Posted Peer Absence` 并清空 `awdl0` QUIC 路径（`current_path_event: 3`），在槽 `2, 8, 10` 上 `txFailOther` 丢弃了全部 Mac → 平板 AirDrop Code 推送包，同时平板因 90% 时间停在 ch 44 而未在访达列出 MacBook。
  - 期间 `UURemote` 持有 `PreventUserIdleSystemSleep`，T4（休眠唤醒与 Wi-Fi 开关联动）尚未实测。

## 修复（cd88ap，已构建打包，Not run on hardware）

- `Ath12kWifi @ 6a51d36`：
  - `nw_awdl_proto.c`：新增 `country_primary_5g_channel()`（始终按国家码返回法规 5 GHz 主信道，不受 `preferred_5g_freq_mhz` 污染）与 `is_country_social_channel()`（`CN` 仅允许 `6/149`、`EU/JP` 仅允许 `6/44`、`US/CA/XX` 允许 `6/44/149`）；
  - `nw_awdl_proto_recompute_election()` 严格以 `is_country_social_channel()` 过滤 Master `chanseq`（彻底剔除 CN 下的 `infra(44)`），构造 `idle_chanseq` 时优先采纳 Apple 规范发现槽位 `{0, 2, 8, 10}` 并保底 `slot 8 = ch 6`（4 槽已满时替换非规范槽位）与 `slots 0/2/10 = reg_5g`；零新增日志格式串；
  - `tests/awdl_proto_test.c`：新增 2 帧 `mix44`（`infra(44)` 混 `2/4/10/12=149` 且无 ch 6）与 `all44` CN 回归测试（验证 `master_channel == 149`、零 ch 44 且 `0/2/10=149, 8=6`，先红后绿），更新 `cn_dense` 空闲槽断言对齐 `{0, 2, 8, 10}`。
- `UniXNU-sheng @ d384088`：更新 `Ath12kWifi` 至 `6a51d36`。
- 查重（2026-12-06）：`git log --all -S 'is_country_social_channel'`、`gh search prs --owner UniXNU 'country social channel'`，无重复。查过，没有。
- 宿主机验证（当回合）：8 套测试全量 PASS（`test-awdl-proto` 882 项 + cd88q 不变式、`test-p2p-awdl` 742 项、`test-mainline-runtime` `allocations=1788 frees=1788`、`test-buffers`、`test-cfg80211-control`、`check-wifi-awdl-host` 1625 项 `sleep-ack=0 ms`、`check-ath12k-exports` 35/35、`check-log-formats` 119/119）。
- 镜像：`UniXNU/out/flash/boot-v4-payload.bigwin-cd88ap-awdl-cnsocial-on.img`（`210,915,328` B，SHA-256 `a0fbf9363b93b9f2e9fd547dbfe2f3aed2160d52c0fa3e98a7a62ccaae5ba019`）；payload `payload.cd88ap-awdl-cnsocial-on.img`（SHA-256 `82c964758104b436ef4bbf843c109952751664add85e98fa4fd4804338a67d32`）；内核 `kernel.macho`（SHA-256 `b51b89572c8a735e69c2f63da3732b822ea3a42c28ac62c3f15221ec09c66e65`）；0 警告 0 错误，`__TEXT` 余量 `9,610 B`，UEFI 内核 `472370e2…` 不变，启动参数与 `scripts/baselines/awdl-on.args` 逐字一致，NativeMetal CDHash `ab6399…` 在 trustcache 内；来源 `UniXNU/out/provenance/cd88ap-awdl-cnsocial-on.json`。

## cd88ap 上机结果（2026-12-06 17:59–18:25，启动会话 `CF82E82B…`）

- **根因八 100% 实机根治**：`c=515/0/722`（`c44 == 0`）、Mac 内核 38 次 `CC:149`（0 次 `CC:44`、0 次 `no overlap slots`）、`md2 dv` 涨至 `17,725+`（`a=2,964+`）、`en0` 零卡顿（`md4 ri=2266/0`）、平板 `wifip2pd` `dropped=0`、Mac `txQ=813, txOk=711 (87.5%), txNoAck=0, RxPkts=483`、平板 `ud=385/11/33/0`。
- **根因九（`WifiAwdl.cpp:255-263` `onAwdlRx()` 入站 `292–576 B` 以太网帧 100% 静默丢包黑洞）**：
  - `onAwdlRx()` 传 `maxchunks = nullptr` 给 `mbuf_allocpacket()` 且拒绝 `mbuf_next(m) != nullptr`。XNU 对中等以太网帧（`~292–576 B`）分配两段串联小 mbuf 链，导致全部落在该区间的入站帧被静默释放丢弃（发送侧 `awdlOutput()` 用 `mbuf_copydata()` 不受影响）。
  - 实机二分探针：Mac → 平板 `<= 224 B` 5/5、`230–512 B` **0/5（100% 黑洞）**、`>= 540 B` 5/5；`20×391 B + 20×128 B` 分层对账 `rxd_self +34`、`rx_data +34` 但 `awdl0 Ipkts +17`（全为 `128 B`、`391 B` 全部死在 `WifiAwdl.cpp:259`）；TCP `64 B` `407 ms` 正常、`391 B` `0/391 B` 超时。
  - 直接解释全部三现象：① 输完 AirDrop 代码后 Mac 重传 12 次 SPAKE2+ ServerHello 被吞（平板 `rxbytes=0` 死等转圈）；② Mac 连上平板 `_appsvcprepair._tcp` 完成 TLS 1.3 后，4 条连接加密 protobuf RPC（~300–550 B）重传 7–8 次被吞导致 `isAirDropable=false`；③ 平板 0.1 s 建连 Mac `_appsvcprepair._tcp` 同样卡在 TLS 后 RPC，等 20.2 s 超时降级后才刷出 Mac。
- **次要问题**：`NW_AWDL_STA_ROC_MIN_GAP_MS = 128 ms` 阻塞 `slot 0→2` 与 `slot 8→10`（间隔 `65.5 ms`），非升级态每秒仅上 1 次 ch 149，致 Mac 7 分钟内 8 次 `shouldRemovePeerFromNDP: No Action frames for(2533mSec)`；另平板系统残留未启动代理 `127.0.0.1:7897` + WPAD 影响 `AirDropNW.IDS`。

## 修复（cd88aq，已上机，结果见下一节）

- `Ath12kWifi @ f86f525`：`nw_awdl_bridge.c` 将 `NW_AWDL_STA_ROC_MIN_GAP_MS` 从 `128 ms` 调优为 `56 ms`（`< 65.5 ms` 单槽间隔），解锁 CN/全局 `slot 0/2/8/10` 全部触发同时保留 ~75% STA 主信道时间（0 对端 `192 ms` 与流媒体 `250 ms` 不变）；`tests/mainline_runtime_test.c` 新增 CN 1 超帧 3× ch 149 + 1× ch 6 与 `< 56 ms` 门控回归测试（先红后绿）。
- `UniXNU-sheng @ 2a9cc26`：`package/WifiAwdl.cpp` `onAwdlRx()` 显式传 `unsigned int maxchunks = 1` 分配单段连续 cluster，并增加 `nullptr` 回退与逐段 `mbuf_next()` 安全拷贝循环（与 `WifiNet.cpp` 一致）；`scripts/check-wifi-awdl-host.py` 新增 `onAwdlRx` 静态守卫（先红后绿）；更新 `Ath12kWifi` 至 `f86f525`。
- 查重（2026-12-06）：`git log --all -S` 查 `onAwdlRx`、`mbuf_allocpacket`、`NW_AWDL_STA_ROC_MIN_GAP_MS`，`gh search prs` 查 `UniXNU` / `CrossDarwin` / `rponeawa`，无重复（仅无关 `UniXNU#328`）。查过，没有。
- 宿主机验证（当回合）：8 套测试全量 PASS（`test-awdl-proto` 882 项 + cd88q 不变式、`test-p2p-awdl` 742 项、`test-mainline-runtime` `allocations=1893 frees=1893`、`test-buffers` `live DMA: 0`、`test-cfg80211-control`、`check-wifi-awdl-host` 1625 项 `sleep-ack=0 ms` + 静态不变式、`check-ath12k-exports` 35/35、`check-log-formats` 119/119）。
- 镜像：`UniXNU/out/flash/boot-v4-payload.bigwin-cd88aq-awdl-rxmbuf-on.img`（`210,915,328` B，SHA-256 `52740fa7bddd12c76682fba6a78cb6c3b9182249097828e4a96c9a7dfdac1a9c`）；payload `payload.cd88aq-awdl-rxmbuf-on.img`（SHA-256 `0ecfc45c27b2bac2dd76fea888216400ae80bb02ba418be38901467a33da3d0d`）；内核 `kernel.macho`（SHA-256 `929f313fb6956ef2df658717e88f3133f55ff12dd25e43015ac99f0734fe7f39`）；0 警告 0 错误，`__TEXT` 余量 `9,610 B`（0 B 增量），UEFI 内核 `472370e2…`（12 GiB）不变，启动参数（900 B）与 `scripts/baselines/awdl-on.args` 逐字一致，NativeMetal CDHash `ab6399…` 在 trustcache 内；来源 `UniXNU/out/provenance/cd88aq-awdl-rxmbuf-on.json`。

## cd88aq 上机结果（2026-12-06，启动会话 `01AA9CC5…`）

- **根因九（`292–576 B` 入站黑洞）与 `56 ms` 槽位节奏 100% 实机根治**：
  - MacBook → 平板 11 档 UDP 二分探针（`64..1400 B`）全量通过，**`bad = 0`**；
  - `c = 883 / 0 / 2629`（`c44 == 0`，ch 149 / ch 6 精确 `2.98×`，`slot 0/2/8/10` 全部命中），MacBook `shouldRemovePeerFromNDP = 0`，发包成功率 **`95.7%`**（`txNoAck = 0`），`en0` 零卡顿；
  - 双向 `awdl0` TLS 1.3 + `PairVerify` M1–M4 全通（平板 → Mac `2.72 s`、Mac → 平板 `1.047 s`），息屏唤醒后 `awdl0` 自动恢复 `active`。
- **关闭代理后仍显示“未找到用户”的完整排查（非驱动 IDS 拒注死锁 + 根因十）**：
  - **苹果服务端拒绝 UniXNU IDS 注册导致的同账号三路死锁**：关闭本地代理（`127.0.0.1:7897`）后 `https://profile.ess.apple.com/.../authenticateDS` HTTP `200` 可直连并取得 `Auth Cert`，但 `identityservicesd` 因缺少硬件 BAA 证明（`AuthKit BAA Headers? => NO`）被苹果服务端拒绝设备注册（`genericError: 6001`、`registrationError: 33`、`ServerRegistrationUnsupported`、`[Reg Cert: 0x0]`），`sharingd` `SDAppleIDAgent` 报 `SFAppleIDErrorDomain Code=-6712 / responseCode=-22421`。当平板与 Mac 登录同一 Apple ID 时触发 macOS 27 三路死锁：
    1. 传统 Bonjour `_airdrop._tcp`：平板 `wifip2pd` 已收到 MacBook 与 iPhone，但 `AirDropNW.Discovery.Bonjour` 主动丢弃（`Dropping legacy endpoint since the device supports PIN pair, so it should be discovered over Rapport`）；
    2. 陌生人 6 位 AirDrop Code（`RPPairing`）：因 `cd88aq` 修好了 `292–576 B` RX，平板 `PairVerify` 在 `2.72 s` 内成功并用 iCloud 钥匙串同步的 35 条 `SameAccountDevice` `RPIdentity` 认出 Mac 属同一账号，主动抑制陌生人 `DiscoveredPairable`（6 位码）入口；
    3. 同账号 `RPNWDiscoverySession` + BLE Type 16 `NearbyInfo`：因 `com.apple.private.alloy.nearby` `Registered: NO` / `devices: ()` / `IDSIDQueryControllerErrorDomain Code=-3000`，`CLinkD` 无法关联对端导致 `RPNWDiscoverySession[com.apple.sharingd.AirDrop]` 返回 0 端点，且 `SDNearbyAgentCore` 因 `IsSignedIn: no` / 账号设备数全 0 而停发 BLE Type 16（Mac `CBDiscovery` 实测仅见 `0x09` / `0x16` / `0x05`，无 `0x10`）。
  - 另观察到平板 Wi-Fi 仍开启 `Auto Proxy Discovery`（WPAD `http://wpad/wpad.dat`），产生 `kCFNetworkAgentXPCMessageTypePACQuery` 报错，须在系统设置关闭。
- **根因十（驱动侧 — `WifiAwdlCore.h:1065-1067` `0x02` `ServiceResponse` 白名单漏放行 macOS 27 Rapport 配对服务）**：
  - 实机平板 `wifip2pd` 日志显示持续注册 `_appsvcprepair._tcp.local`（TXT 103 B，约 265 B `0x02`）与 `_applicationservicepairing._tcp.local`（TXT 87 B，约 285 B `0x02`），但 `WifiAwdlCore.h` 此前仅允许 `airplay` / `raop` / `airdrop` 写入 `0x02` TLV，两项配对服务仅落入 `0x06` SSTH 哈希，拖慢 Mac 侧即时缓存与解析。合入后与 `_airdrop._tcp`（~124 B）及基础 MIF TLV（~287 B）合计 ~985 B < 1500 B，单帧 MIF 可完整容纳（超长时 `nw_awdl_proto.c` 亦支持 2048 B 轮转）。

## 修复（cd88ar，已上机，结果见下一节）

- `UniXNU-sheng @ cdc323d`：
  - `package/WifiAwdlCore.h`：新增 `sheng_awdl_svc_allowed()`，采用 `__DATA_CONST` 常量表（`kAllow[][28] SHENG_AWDL_DC`）配合大小写无关 `sheng_awdl_contains_ci()` 匹配 `"airplay"`、`"raop"`、`"airdrop"`、`"appsvcprepair"`、`"applicationservicepairing"`（同步移出 3 个 `__TEXT,__cstring` 字面量，净节省 21 B `__TEXT`）；
  - `scripts/check-wifi-awdl-host.py`：更新 `d2` 用例断言 `_appsvcprepair` PTR 上空口，并新增 `cd88ar` 回归测试验证大小写混合 `_applicationServicePairing` 与小写 `_appsvcprepair` 完整 PTR+SRV+TXT 集合、严格 `PTR,PTR,SRV,SRV,TXT,TXT` 顺序、`0xc00a` 压缩，以及无关 `_other._tcp` 仅入 `0x06` SSTH、不进 `0x02`（TDD 先红后绿）。
- `Ath12kWifi` 保持 `f86f525` 不变。
- 查重（2026-12-06）：`UniXNU-sheng` 与 `Ath12kWifi` `git log --all -S` 查 `appsvcprepair`、`applicationservicepairing`（仅本地 `d25457d`）；`gh search prs` 查 `UniXNU`（`appsvcprepair`、`service_tlvs`）、`CrossDarwin`（`awdl`）、`rponeawa`（`awdl`），无重复。查过，没有。
- 宿主机验证（当回合）：8 套测试全量 PASS（`check-wifi-awdl-host` 1657 项 `sleep-ack=0 ms` + 静态不变式、`test-awdl-proto` 882 项 + cd88q 不变式、`test-p2p-awdl` 742 项、`test-mainline-runtime` `allocations=1893 frees=1893`、`test-buffers` `live DMA: 0`、`test-cfg80211-control`、`check-ath12k-exports` 35/35、`check-log-formats` 119/119）。
- 镜像：`UniXNU/out/flash/boot-v4-payload.bigwin-cd88ar-awdl-svc-on.img`（`210,915,328` B，SHA-256 `059163afead8b9edf7941f862e8831c808f2924954892b8ab490cc39760a0904`）；payload `payload.cd88ar-awdl-svc-on.img`（`209,715,200` B，SHA-256 `a8512244c3c12293c8f317a0115bd02a1175cb6732d3ebf66cbd01e9947151e0`）；内核 `kernel.macho`（`143,917,056` B，SHA-256 `08fa541d4631254922416f727a6fe7c24b9799501c8a1e5d446b8b99335c93b9`）；0 警告 0 错误，`__TEXT` 余量 `9,631 B`（较 `cd88aq` 节省 21 B），原生 `__DATA = 0x284000`，UEFI 内核 `472370e2…`（12 GiB）不变，启动参数与 `scripts/baselines/awdl-on.args` 逐字一致，NativeMetal CDHash `ab6399…` 在 trustcache 内；来源 `UniXNU/out/provenance/cd88ar-awdl-svc-on.json`；系统 DMG 已卸载。

## cd88ar 上机结果（2026-12-06，启动会话 `A9F3BA49…`）

- **根因十 100% 实机根治**：MacBook `dns-sd -i awdl0 -L` 直接解析出平板 `_applicationservicepairing._tcp` 与 `_appsvcprepair._tcp` 精确端口（`54140`/`54141`）及完整 TXT；息屏唤醒后 `awdl0` 自动恢复，非同 Apple ID 手机可见平板，**平板首次弹出真正的 macOS 27 AirDrop 6 位验证码通知**。
- **锁定 4 处底层 `awdl0` 驱动缺陷**：
  1. `ShengEthernet::outputPacket()` 将 `output()` 非零错误映射为 `kIOReturnOutputDropped (= 1)`，因未覆写 `createOutputQueue()`，`IONetworkInterface::if_output` 直接把 `1` 当 BSD `EPERM` 返回给 `sendmsg`，导致 10 次 `rapportd: sendmsg(fd, 1749 bytes) [1: Operation not permitted]` 与 6 次 `SSLV3_ALERT_BAD_RECORD_MAC`；
  2. `NW_AWDL_TX_RING_SLOTS = 32` 被 16 路并发配对连接打满（`awdl0 Oerrs = 117 / 1004`）；
  3. `nw_awdl_proto.c` 非 `0x04` 帧覆盖 `last_rx_ts_us`、同 Master 切换 `sync_addr` 触发 `parent_changed` 绕过最小延迟滤波、`delay_us` 允许高达 `100 ms` 且单帧负跳直接将 `aw_epoch_us` 拽早 70–100 ms，导致 `k[-1]=731 > k[0]=430`（提前 1 槽）与 `rs=594/85`、`dr=-70610/-99920/+181824`；
  4. `nw_awdl_proto_note_tx_eth()` 未对持续 TCP 负载（TLS AppData / 动态端口 PAKE）与单播 UDP 负载（QUIC 短头）续期 5 GHz 升级，`NW_STA_ACTIVITY_THRESHOLD = 25`（100 pps）在轻载背景流量下误触发 `high_throughput`。

## 修复（cd88as，已构建打包，Not run on hardware）

- `Ath12kWifi @ e701754`：
  - `include/nw_awdl_proto.h` & `src/nw_awdl_proto.c`：分离 `last_sync_*` 时间戳与单调 `sync_rx_seq`（仅 TLV `0x04` 推进）；同 Master `sync_addr` 切换走最小延迟滤波；`raw_delay_us > 8192 us` 钳位为 `0` 并统计 `last_sync_delay_us`/`max_sync_delay_us`/`sync_delay_clamped`；`diff < -1 AW` 需连续 2 帧确认；`nw_awdl_proto_note_tx_eth()` 对非空 IPv6 TCP 负载与单播 IPv6 UDP 负载续期 `escalate_until_ms`（0 负载 ACK 与非 mDNS 组播 UDP 保持不触发）；
  - `src/nw_awdl_bridge.c`：`NW_AWDL_TX_RING_SLOTS` `32 → 128`、`NW_AWDL_DATA_RING_SLOTS` `32 → 64`、RX drain `16 → 32/step`、`awdl: al` 增加 `dl=%u/%u/%u`；
  - `src/nw_mainline.c`：`NW_STA_ACTIVITY_THRESHOLD` `25 → 100`；
  - `tests/{awdl_proto_test.c,mainline_runtime_test.c}`：新增全部 4 类缺陷的 TDD 回归用例（先红后绿）。
- `UniXNU-sheng @ 6b07125`：`package/ShengEthernet.cpp` `outputPacket()` 透传 Darwin errno（未挂接返回 `ENOBUFS`），绝不返回 `kIOReturnOutputDropped (1 == EPERM)`；`package/tests/wifi_tx_host.cpp` 更新断言（先红后绿）；更新 `Ath12kWifi` 至 `e701754`。
- 查重（2026-12-06）：`gh search prs` 查 `UniXNU` / `CrossDarwin` / `rponeawa` 的 `awdl` 与 `rapportd`，无重复（仅无关 `UniXNU#328`）。查过，没有。
- 宿主机验证（当回合，9 套全 PASS）：`wifi_tx_host`（`SHENG_WIFI_ETHERNET=1` & `0`，ASan/UBSan）、`test-awdl-proto.py`（953 项 + freestanding 编译 + cd88q 不变式）、`test-mainline-runtime.py`（`allocations=1893 frees=1893` 零泄漏）、`test-p2p-awdl.py`（742 项）、`check-wifi-awdl-host.py`（1657 项 `sleep-ack=0 ms` + 静态不变式）、`check-wifi-rx.py`（`eth=1/0`）、`check-ath12k-exports.py`（35/35）、`check-log-formats.py`（119/119）。
- 镜像：`UniXNU/out/flash/boot-v4-payload.bigwin-cd88as-awdl-txsync-on.img`（`210,915,328` B，SHA-256 `ad2be8508957d9e5766065cf4ca7b123104a7b630c3321e21d81cdacbb1202d6`）；payload `payload.cd88as-awdl-txsync-on.img`（`209,715,200` B，SHA-256 `e75d5d18c85d947549cd26d8ec9d1bacf3ed36f8e3ed2faee3d6618f20fbe8da`）；内核 `kernel.macho`（`143,982,592` B，SHA-256 `aa56bca470aa9eab09c4f42358090e94c24cb7eae98c155e07315dfbc81834ae`）；0 警告 0 错误，`__TEXT` 余量 `10,163 B`，UEFI 内核 `472370e2…`（12 GiB）不变，启动参数与 `scripts/baselines/awdl-on.args` 逐字一致，NativeMetal CDHash `ab6399124fcfa57a8cebd5c60967ceee3f78eea0` 在 trustcache 内；来源 `UniXNU/out/provenance/cd88as-awdl-txsync-on.json`；系统 DMG 已卸载。

## 核对用的命令（Mac）

zsh 有一个内建的 `log`，要写全路径 `/usr/bin/log`。

```sh
# 平板相关的内核与 wifip2pd 日志
/usr/bin/log show --start "<开始时间>" --predicate '(process == "kernel" OR process == "wifip2pd") AND (eventMessage CONTAINS[c] "72:5f:11" OR eventMessage CONTAINS[c] "725f11")' --style compact
# wifip2pd 的事件解码失败，按事件号和长度计数
/usr/bin/log show --start "<开始时间>" --predicate 'process == "wifip2pd" AND eventMessage CONTAINS "Failed to parse event"' --style compact
```
