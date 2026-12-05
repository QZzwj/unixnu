# Mac 丢弃平板 AWDL 帧（`AWDL AF parse error … reason=1`）的逆向记录

2026-12-05。对象：macOS 26C5035r 内核缓存里的 `com.apple.iokit.IO80211Family`（带符号）。
提取方法：用 `ipsw kernel extract` 从 26C5035r 的 kernelcache 里取出 kext，再整体反汇编。
苹果的二进制和反汇编只放在会话的临时目录里，不进任何仓库；本文只记结论。

## 结论

- **根因：同步后，我们发出的信道序列 slot 0 是 0。**
  - `IO80211AWDLPeer::updateAwdlChanSeq` 在对端序列第一项的信道号为 0 时返回 -3。
  - 返回值非零时，`doMinimalAFProcessing` 返回 2。0x12 TLV 和 sync params（0x04）里内嵌的序列各有一条这样的路径，日志分别是 `updating ch sequence` 和 `updating sync param ch sequence`，都是 debug 级，默认不记。
  - 返回 2 后，`actionFrameReport` 把这一帧记成 reason=1。
- **Mac 一方的条件**：Mac 连着 Wi-Fi 时，低功耗序列的 slot 0 是它的基础设施信道。wifip2pd 记录过 `[4 0 149 0 0 0 0 0 6 0 149 0 0 0 0 0]`，也记录过 `[4 0 149 0 0 149 4 4 6 0 149 0 0 149 4 4]`。Mac 打开隔空投送时会短暂切到全 149 的序列，几秒后切回来。
- **平板一方的条件**：采用 master 序列的代码只保留社交信道（6/44/149），信道 4 被丢掉，slot 0 成了 0。
- **Mac 日志的时间线（cd88ad）**：
  - 19:34:36 起 Mac 处在 `[4 0 149 …]`，19:41:20 开始连续报 reason=1。
  - 19:42:20.074 Mac 切到全 149；160 ms 后出现 `AF parse RECOVERED … after 134 consecutive errors`。
  - 19:42:23 Mac 切回 `[4 0 149 …]`，19:42:28 错误重新出现。
- **修复**：`Ath12kWifi @ bd54d81`。slot 0 不是社交信道时，用我们实际使用的社交信道填上，active 和 idle 两套序列都处理。
- **还没验证的**：其它 slot 为 0 是允许的（Mac 自己的序列里就有 0）。不过只有 entry 0 的检查读过汇编确认。

## `updateAwdlChanSeq` 的检查（参数是 `awdl_chan_seq_info2`）

- 结构：byte 0 是项数（大于 0x20 返回 -1），byte 1/2/3 存进 peer 的序列状态（按 TLV 头推断是 encoding/duplicate/step），+4 是一个 u16，+8 起每项 12 字节，与 `apple80211_channel` 一致（version、channel、flags 各 u32）。
- 项数（最多 16）×(step+1)×(duplicate+1) 超过 512 时返回 -2。我们的是 16×4×1=64。
- 复制完成后，peer ivars `+0x39c`（第 0 项的 channel）为 0 时返回 -3。

## reason=1 的其它来源（`actionFrameReport` / `actionFrameProcessInput`）

- `isValidChanSeqTlv` 失败（我们的 38 B 0x12 能通过）；chanseq ext（0x20）或 preferred channel（0x21）解析失败；`extractVersionTlvForLegacyPeerProcessing` 失败。
- `doMinimalAFProcessing` 返回 2：上面两条序列路径；`wrong ht cap len`（0x07，我们不发）；`Invalid length`。
- `shouldStopAFProcessing` 置 stop：`didAFPayloadChange` 找到 0x0C 后调用 `parseAwdlDataPathTLVAndTakeAction`，返回非零就记 `Error in Data Path TLV parsing` 并停止。payload 不变时连续累计错误，日志里就表现为一阵一阵的错误。
- 重复的 0x0c / 0x04 / 0x14 / version TLV，或 0x02 TLV 达到 101 个及以上。
- service params 的 bitmask 里某一位置了却没有对应的值字节。我们发的 bitmask 是 0。
- `tlvCheckBounds` 返回 1（太短）。各类型的 (min, max)：
  - 1 (6,1024)、2 (9,4096)、5 (21,37)、6 (9,41)、0x0c (3,50)、0x10 (5,260)、0x12 (6,70)、0x14 (0,60)、0x15 (2,2)
  - 0x18 及其它类型 (0,1024)，类型 4 有单独检查。
  - 我们发的 TLV 都在范围内。
- 0x02 前面没有 0x06 时记 reason 10（`ServiceResp-no-ServiceParam`），不是 reason 1。

## 0x0C Data Path TLV 解析（`parseAwdlDataPathTLVAndTakeAction`，只追了一部分）

- 长度 ≥ 0x30 直接报错。头部：u16 flags（value+0）、3 B country（value+2）、u16 social map（value+5），剩余长度 = len − 7。
- 按 flags 逐个读字段，每次读之前检查剩余长度，不够就记 `DataPathTlv cannot be parsed; index:N` 并返回 -1：
  - bit 0：6 B，之后再 2 B。
  - bit 1：6 B。
  - bit 2：6 B。
  - bit 12：2 B 加 4 B。
  - bit 15：扩展 flags u16；扩展 bit 0 时再读 u16。扩展 bit 2：4 B；扩展 bit 5：4+4+4 B。
- bit 5 存到 peer `+0x30`，bit 0x800 或进 peer `+0x228`，都不占字节。bit 7 和 bit 14 有分支，没看到对应的长度检查，没有逐条读完。
- 我们的 0x0C 是 13 B，flags 0x0b22（bit 1/5/8/9/11）。按已追到的检查，只有 bit 1 占 6 B，7+6=13，刚好够。所以它暂时不是嫌疑。如果 cd88ae 上机后还有 reason=1，先把 bit 7/14 读完。

## 上机核对用的 Mac 日志命令

```bash
/usr/bin/log show --start "<开始>" --end "<结束>" --style compact --info --debug --predicate \
 '(process == "wifip2pd" AND eventMessage CONTAINS "Updated AWDL channel sequence") OR (process == "kernel" AND (eventMessage CONTAINS "AF parse RECOVERED" OR eventMessage CONTAINS "Posted Peer" OR (eventMessage CONTAINS "parse error" AND eventMessage CONTAINS "72:5F:11")))'
```

修好以后应该看到：Mac 处在 `[4 0 149 …]` 时也不再出现平板的 reason=1，并出现 `Posted Peer Presence for 72:5F:11…`。
