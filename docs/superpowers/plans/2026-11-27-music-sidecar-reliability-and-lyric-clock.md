# Music 边车可靠性（P13）与歌词时钟（P14）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修好 `cd48-oc` 上"点歌后整首无声"（P13）和"歌词上下横跳"（P14），构建 `cd49`。

**Architecture:**
- 边车（`UniXNU/scripts/music-bridge/unixnu_music_sidecar.py`）：
  - 单次 CDP 失败只断开 WebSocket 再重连，连续失败才重启 Chrome。
  - `setQueue` 改为异步发起，结果放进轮询。
  - Chrome 会话丢了以后，在 `play`/`seek` 时按估算位置重放想播的曲目。
  - 上报媒体元素的小数时钟和取样时刻。
  - 写日志，`last_error` 不被轮询清掉。
- 桥接（`UniXNU/scripts/music-bridge/MusicBridge.mm`）：
  - 按取样时刻外推边车时间，差 0.6 s 以上才校准，校准后给 1 s 宽限。
  - 边车曲目对不上超过 10 s 就重发 `load_play`。

**Tech Stack:**
- Python 3.9 标准库：平板上的 CLT python3.9，主机测试用系统 python3。
- Objective-C++（arm64e，`-Werror`，主机测试开 ASan+UBSan）。
- `unittest`。

**Spec:** [`docs/issues/2026-11-27-issue-tracker.md`](../../issues/2026-11-27-issue-tracker.md) 的 P13、P14（"根因"和"修法"）。用户 2026-11-27 指示"两个一起修，构建 cd49"。

## Global Constraints

- 边车只用标准库，且要能在 Python 3.9 上跑：保留 `from __future__ import annotations`；不用 `match`；超时要同时捕获 `socket.timeout` 和 `TimeoutError`（3.9 里两者不是同一个类）。
- 不新开管道：维持 `test_pipe_free_process_helpers…` 的约束，不调用 `os.pipe`。
- 数值：
  - 桥接校准阈值 `0.6` s，宽限 `1.0` s，取样超过 `1.5` s 视为过期。
  - 重发 `load_play` 的间隔 `10.0` s。
  - 边车连续轮询失败 `5` 次才重启 Chrome，等 MusicKit `45` s，等首个文档提交 `15` s。
  - 日志超过 `512 KiB` 轮转。
- 媒体元素时间和 MusicKit 时间相差 1.5 s 以上时，退回用 MusicKit 时间。
- 提交：在 `UniXNU` 本地 `main` 上，用用户的 git 身份，**不写 AI 署名**；说明格式为 `fix(macos): …`；逐个列文件。
- 主机测试要关沙箱跑：沙箱不允许绑定本地端口。

## Review Focus

1. 加载还没完成（`pending`）时用户又点了别的歌：旧 token 的结果必须被忽略。由 Task 2 的 `test_stale_load_token_is_ignored` 覆盖。
2. 重连后页面其实已经换了（Chrome 被外部重启，队列空了）：会话标记要清掉，下次 `play` 时重放。Task 3 的重放测试从"会话丢失"这一侧覆盖。
3. 暂停状态下会话丢失：重放时 `play=false`，估算位置不能继续往前走。由 Task 3 的 `test_paused_estimate_does_not_advance` 覆盖。
4. 边车快照很旧，例如边车卡住：桥接不能按旧时间往回拉。由 Task 4 的过期取样断言覆盖。
5. 没授权（`authorized=false`）时桥接不能每 10 s 重发一次、反复弹登录窗。由 Task 4 的重发断言 `(0,0,0,1,30)→0` 覆盖。

---

### Task 1: 边车上报精确时钟

**Files:**
- Modify: `UniXNU/scripts/music-bridge/unixnu_music_sidecar.py`（`MUSICKIT_POLL_JS`、`_poll_once`、快照字段）
- Modify: `UniXNU/tests/macos/test_music_sidecar.py`（`MockCDPServer`：轮询回 `mk_time=float(round(current_time))`，`media_time` 默认等于 `current_time`，可设为 `None` 或指定值）

**Interfaces:**
- 新增 `pick_playback_time(mk_time, media_time) -> float`（模块级）：`media_time` 有限且与 `mk_time` 相差不超过 1.5 s 时返回 `media_time`，否则返回 `float(mk_time or 0)`。
- `MUSICKIT_POLL_JS` 改为返回 `mk_time`、`media_time`（取 `audio,video` 里有 `currentSrc` 且 `readyState>0` 的元素，优先没暂停的那个；没有就 `null`），其余字段不变。
- 快照新增 `time_sampled_at`（epoch 秒，取 evaluate 前后两个 `time.time()` 的中点）。

- [ ] 写失败测试 `test_poll_prefers_media_element_clock_and_reports_sample_time`：
  - 假 MusicKit `current_time=40.65`（即 `mk_time=41.0`）：`_ensure_chrome` 后调 `_poll_once()`，断言 `state["current_time"]≈40.65`，且 `before <= state["time_sampled_at"] <= after`。
  - `media_time=None` 时为 `41.0`；`media_time=10.0` 时为 `41.0`。
  - 另断言 `pick_playback_time(41, 40.65)==40.65`、`pick_playback_time(41, None)==41.0`。
- [ ] 跑一遍，确认失败（`KeyError`/`AttributeError`）。
- [ ] 实现。
- [ ] 跑 `tests.macos.test_music_sidecar`、`tests.macos.test_music_bridge`，全部通过。
- [ ] 提交：`fix(macos): report the media element clock from the music sidecar`。

### Task 2: 边车单次失败不再杀 Chrome，加载改为异步，补日志

**Files:**
- Modify: `UniXNU/scripts/music-bridge/unixnu_music_sidecar.py`
- Modify: `UniXNU/tests/macos/test_music_sidecar.py`。`MockCDPServer` 加以下能力：
  - `hang_evals`/`hang_seconds`：让接下来几次 evaluate 晚回。
  - `ws_connections` 计数。
  - `location_script`：依次给出 `location.href` 的值。
  - 发起加载时回 `{"authorized", "started": True, "token"}`。
  - 轮询回 `load=self.load`，其中 `self.load_status` 默认为 `ok`。

**Interfaces:**
- `SidecarController` 新增以下类属性（测试里可以按实例改小）：`POLL_EVAL_TIMEOUT=3.0`、`MAX_POLL_FAILURES=5`、`MUSICKIT_WAIT_SECONDS=45.0`、`DOC_COMMIT_WAIT_SECONDS=15.0`。
- 新增方法：
  - `_log(msg: str) -> None`：写 `state_dir/"sidecar.log"`，超过 512 KiB 改名为 `sidecar.log.1`。
  - `_set_error(msg: str) -> None`：设置 `error`、`last_error`、`last_error_at`，同时写日志。
  - `_drop_ws(reason: str) -> None`：只关 WebSocket，`chrome_ready=False`，不动进程。
  - `_attach_ws(timeout: float) -> bool`：从 `/json` 选 music.apple.com 的页面并连上。
  - `_settle_initial_page(navigate: bool) -> None`：等 `location.href` 变成 music.apple.com，最多 `DOC_COMMIT_WAIT_SECONDS`；没等到、且 `navigate` 为真时，导航到 `_launch_url()`。
- 改动的行为：
  - `_teardown_chrome(reason: str = "")` 写日志；快照新增 `chrome_launches`。
  - `_ensure_chrome`：WebSocket 断了但进程还在（或用的是外部 CDP）时，先 `_attach_ws` 重连并 `_wait_musickit`，成功就返回 True，不重启 Chrome。
  - `_wait_musickit`：容忍 `RuntimeError`、`TimeoutError`、`socket.timeout`、`ConnectionError`、`OSError`；连接类错误先重连再继续等。
  - `_poll_once`：WebSocket 不在时先尝试重连；evaluate 失败时 `_poll_failures+=1` 并 `_drop_ws`；达到 `MAX_POLL_FAILURES` 才 `_teardown_chrome("poll failed N times")`；成功一次就清零。
  - `_handle_command` 和 `stop` 出错时只 `_drop_ws`，然后照旧抛出。
  - `_align_storefront` 出错时只写日志并返回，不抛出，也不标记为已检查。
- `_exec_load_play` 改为发起即返回：
  - 脚本里写 `const loadToken = N;`，把 `window.__unixnuLoad = {token, id, status:'pending', error:''}` 放进页面，再在异步函数里执行 `setQueue`、`play`、`seekToTime`，完成后按 token 写 `ok` 或 `error`。
  - Python 一侧设置 `self._load_token`、`_last_load_*`。
  - 轮询时调 `_handle_load_status(load)`：token 不同就忽略；`ok` 写一行日志；`error` 时 `_set_error`，并清空 `_last_load_adam_id`。

- [ ] 写失败测试：
  - `test_poll_timeout_reattaches_instead_of_relaunching`（`POLL_EVAL_TIMEOUT=0.3`，`hang_evals=1`）：第一次轮询后 `_ws` 为 None；第二次轮询后 `ws_connections==2`、`chrome_ready` 为 True；日志里有 `reattach`，没有 `teardown`。再设 `MAX_POLL_FAILURES=2` 并让 evaluate 一直挂着：两次失败后日志里有 `teardown`。
  - `test_load_play_returns_before_set_queue_settles`（`load_status='pending'`）：`_handle_command(load_play)` 在 1 s 内返回。之后把状态改成 `error`、错误为 `MEDIA_LICENSE`：轮询后 `last_error` 含 `MEDIA_LICENSE`、`_last_load_adam_id==''`。再成功轮询一次：`error` 为 None，`last_error` 还在。
  - `test_stale_load_token_is_ignored`：假页面里放一个 token 更旧的 `error`，轮询后 `last_error` 不变。
  - `test_initial_page_waits_for_document_commit`：`location_script=['about:blank']*3+['https://beta.music.apple.com/us/search']`，`_ensure_chrome` 后没有 `navigate:`；另外直接调 `_settle_initial_page(navigate=True)`，`location` 一直是 `about:blank`，`DOC_COMMIT_WAIT_SECONDS=0.3`，缓存的地区为 `us`：断言导航到 `https://beta.music.apple.com/us/search`。
- [ ] 跑一遍，确认失败。
- [ ] 实现。
- [ ] 跑 `tests.macos.test_music_sidecar`、`tests.macos.test_music_bridge`，全部通过（原有 9 项都不改断言）。
- [ ] 提交：`fix(macos): keep the music sidecar's Chrome across transient CDP failures`。

### Task 3: 会话丢失后重放想播的曲目

**Files:**
- Modify: `UniXNU/scripts/music-bridge/unixnu_music_sidecar.py`（`_handle_command`）
- Modify: `UniXNU/tests/macos/test_music_sidecar.py`

**Interfaces:**
- 新增状态 `_desired_pos`、`_desired_pos_mono`，以及方法 `_estimate_desired_pos() -> float`：播放中为 `pos + (now - mono)`，暂停时为 `pos`。各命令怎么更新：
  - `load_play`：`pos=start_time`、`play=cmd.play`。
  - `seek`：`pos=time`。
  - `pause`：先把估算值写进 `pos`，再 `play=False`。
  - `play`：先把估算值写进 `pos`，再 `play=True`。
  - `stop`：清空。
- `play`/`seek` 的 `_ensure_chrome` 之后：如果 `_desired_adam_id` 存在、且 `_last_load_adam_id != _desired_adam_id`，就 `_exec_load_play(desired, 估算位置, desired_play, volume)`，写日志 `replay`，并跳过原命令。

- [ ] 写失败测试：
  - `test_play_after_session_loss_replays_desired_track`：先 `load_play(start 12.5, play False)`，再 `seek 30.0`，然后 `_teardown_chrome("test")` 并清空假 MusicKit 的队列，接着 `play`：命令里最后一条是 `load:<id>@30.0:playing`，之后没有单独的 `play`。
  - `test_paused_estimate_does_not_advance`：先 `load_play(start 5.0, play True)`，再 `pause`，等 0.3 s 后估算值的变化不超过 0.05。
- [ ] 跑一遍，确认失败。
- [ ] 实现。
- [ ] 跑测试，全部通过。
- [ ] 提交：`fix(macos): replay the wanted track after the music sidecar loses its page`。

### Task 4: 桥接时钟校准与重发 `load_play`

**Files:**
- Modify: `UniXNU/scripts/music-bridge/MusicBridge.mm`（`pollSidecarAndSyncClock`、`activateBridgedPlayerItem`）
- Modify: `UniXNU/tests/macos/test_music_bridge.py`（新 harness `CLOCK_HARNESS_MM`，以及测试 `test_clock_sync_and_load_resend_rules`）

**Interfaces:**
- 常量：`kClockResyncThreshold=0.6`、`kClockResyncGrace=1.0`、`kMaxSampleAge=1.5`、`kLoadResendInterval=10.0`。
- `bool clockSyncTarget(double localTime, double chromeTime, double sampleAgeSec, bool chromePlaying, bool idMatch, double nowMono, double graceUntilMono, double *target)`：
  - 以下情况一律返回 false：没在播、id 对不上、`sampleAgeSec` 不在 `[0, 1.5]` 内、或 `nowMono < graceUntilMono`。
  - 否则 `expected = chromeTime + sampleAgeSec`；`|localTime - expected| > 0.6` 时写入 `*target` 并返回 true。
- `bool shouldResendLoad(bool authorized, bool idMatch, bool sidecarLoading, bool wantPlaying, double secondsSinceLastLoad)`：`authorized && !idMatch && !sidecarLoading && wantPlaying && secondsSinceLastLoad >= 10.0`。
- 测试钩子：
  - `extern "C" int unixnu_music_bridge_clock_sync_target_for_testing(double, double, double, int, int, double, double, double *)`
  - `extern "C" int unixnu_music_bridge_should_resend_load_for_testing(int, int, int, int, double)`
- 调用处的改动：
  - 读取 `time_sampled_at`，在主线程里算 `age`。
  - 校准后设 `g_seekGraceUntilMono = now + 1.0`。
  - `activateBridgedPlayerItem` 记下 `g_lastLoadSentMono`。
  - 重发判断放在 `chromeReady` 那个早返回之前，命中就在主线程调 `activateBridgedPlayerItem(pi, adam, true)`。

- [ ] 写失败测试（harness 里用 `assert`）：
  - 整秒时钟仿真：60 s，步长 0.01，每 0.25 s 判一次；`chrome=round(true)`，`age∈[0,0.3]`。断言校准 0 次。
  - 小数时钟同样 0 次。
  - 本地超前 2 s：第一次返回 true，目标约为 `chrome+age`；宽限内再判一次返回 false。
  - `age=2.0`、`chromePlaying=0`、`idMatch=0` 都返回 false。
  - 重发：`(1,0,0,1,10.5)→1`；`(1,0,1,1,30)→0`；`(1,1,0,1,30)→0`；`(1,0,0,0,30)→0`；`(0,0,0,1,30)→0`；`(1,0,0,1,9.9)→0`。
- [ ] 跑一遍，确认失败（链接时找不到符号）。
- [ ] 实现。
- [ ] 跑 `tests.macos.test_music_bridge`、`tests.macos.test_music_sidecar`，全部通过；`scripts/music-bridge/build.py <tmp> macos27` 能编过。
- [ ] 提交：`fix(macos): resync the Music lyric clock with hysteresis and resend lost loads`。

### Task 5: 构建 `cd49` 并记录

**Files:**
- 构建产物：`<output>`（外置盘 `/Volumes/UniXNUBuild/unixnu-out/sheng/macos-27.3-26C5035r/sheng_macos`）、`UniXNU/out/flash/boot-v4-payload.bigwin-cd49-oc{,-60hz}.img`、`UniXNU/out/provenance/cd49{,-images}.json`。
- Modify：`HANDOFF.md`、`docs/issues/2026-11-27-issue-tracker.md`（P13、P14 改为"已处理待验"，镜像表加 `cd49`）。

- [ ] 跑全套主机测试：`tests/macos`、`tests/build`、`local-tools/tests`、`check-unixnu.py`。
- [ ] OS 映像只读挂到系统盘的目录，然后跑 `./unixnu build kernel payload --os macos-27 --data-ramdisk <output>/runtime/data.dbr`（日志写到 `out/build-logs/cd49-build.log`）。如果要 root，就请用户在自己的终端里跑。
- [ ] 按 `local-tools/README.md` 的构建后步骤：`record-build-provenance.py cd49`、只读备份、核对 `runtime/music-bridge.json` 的 CDHash 与重编结果一致。
- [ ] `make-payload-variant.py` 做两份载荷：`--arg enable-jobs=com.openssh.sshd --arg gpu-owned-coherent=1`，以及加 `--replace-arg vsync=60` 的那份。然后 `make-bootimg-v4.py`、`bootimg-contents.py --payload`、`record-build-provenance.py cd49-images`。
- [ ] 更新文档。所有结论标 **Not run on hardware**。提交工作区仓库。

## 进度（2026-11-27 23:4x）

- Task 1–4 已完成，都在 `UniXNU` 本地 `main` 上：`e45fab8`、`11b213e`、`f05676b`、`6386185`。
- **独立审查第 1 轮**：子代理审查，挑出 2 个阻断问题和 7 个其他问题，逐条核对过，全部属实，已修，提交为 `d0c0d04`（边车）、`f88c76d`（桥接）。
  - 阻断：轮询脚本漏了 `load` 字段（只有假页面有，测试等于在测假页面）；拆毁之后没人重新拉起 Chrome，快照也还报着旧曲目。
  - 其他：
    - 长加载期间桥接可能重复重发。
    - 加载中的暂停、拖动被加载开始时的快照盖掉。
    - Chrome 不可用时命令的意图丢失。
    - 估算位置漂移。
    - 主线程的重发不复核状态。
    - 取样时刻误差最多 ±1.5 s。
    - 工作线程会被异常打死。
  - 假页面改成只回答脚本实际问到的字段，`__unixnuLoad` 用词边界匹配。
- 主机测试：`tests/macos` 77、`tests/build` 46、`local-tools/tests` 110、`check-unixnu.py` 全部通过。边车测试在 CLT Python 3.9.6 上也通过。
- 变异检查：把阈值改回 0.22 s，时钟测试失败（整秒时钟 60 s 内校准 46 次）。
- 第一次 `cd49` 构建（23:17–23:22，审查修复之前的代码）退出码 0，日志改名为 `cd49-build.pre-review.log`，作废。正式构建用 `f88c76d`。
- **独立审查第 2 轮**（审 `d0c0d04`、`f88c76d`）：没有阻断问题，应修 6 项、小问题 3 项，已修，提交为 `3dca595`。边车和桥接测试 32 项，在 3.13 和 3.9.6 上都通过。
- **Task 5 完成**：
  - `cd49` 用 `f88c76d` 构建（23:33–23:38，退出码 0）。
  - 镜像 `cd49-oc`（`39e92727`）、`cd49-oc-60hz`（`3e532391`），`bootimg-contents.py --payload` 核对一致，已记录溯源。
  - `3dca595` 没有编进去：同一工作树里另一个会话有未提交的 GPU 改动，现在重新构建会把它们带进去。详见 `HANDOFF.md` 的 `cd49` 条目。
  - 全部 **Not run on hardware**。
- **`cd49` 上机**（2026-11-28 00:0x）：Chrome 不再被杀；但第一次点歌无声（第 2 轮审查第 1 条），而且有的歌因为"校准 seek 的停顿引出下一次校准"仍然跳歌词。
- **`cd50`**：
  - 提交 `5195b0f`：校准阈值 1 s、宽限 2 s、带学习的提前 seek、最多补一次；播放状态核对；写 os_log。提交 `dc90168`：边车记录收到的命令。
  - 在干净工作树和 APFS 克隆的输出目录里构建，不含另一个会话的改动。镜像 `cd50-oc`（`c32a724c`）、`cd50-oc-60hz`（`841834fa`）。
  - **Not run on hardware**。详见 `HANDOFF.md` 的 `cd50` 条目。
