# 计划：自写 Obs5Bench 风格 GPU 基准（nm-gpubench），在 NativeMetal 与最新 m2v 上对比测分

Date: 2026-12-01
用户要求（原话要点）：按 LLM-Docs `M2V_REFERENCE_BASELINE.md` 的场景定义自己重写一个基准（1K 4-pass 融合、720p×64 帧缓冲混合、3K 7-pass×60 模糊链、8 组 64×64 融合矩阵、越界哨兵、混合顺序），原生 ObjC++ + Metal，管线提前建好，配合驱动新加的 GPU 时间戳计时；再构建一个 m2v 最新进度的镜像，两套 GPU 各跑一遍出分。m2v 版本：用户选“上游 main + 全部开放 PR”。

## 已确认的前提（2026-12-01）

- Obs5Bench 未开源（见 HANDOFF 当日记录），只能按文档描述重写；数字只能接近上游，不会完全一致。
- **平板能直接跑本地编译、ad-hoc 签名（`codesign --pagesize 4096`）的 arm64e / arm64 程序**，并能加载 NativeMetal 驱动（`/private/tmp/nmprobe` 实测 `device=Qualcomm Adreno 740 (NativeMetal V2)`）。基准不用进镜像 trustcache，两套镜像跑同一个二进制。
- m2v 的 `GPUStartTime/GPUEndTime` 是真实 GPU 时间：metal2vulkan 在命令缓冲首尾各写一个 Vulkan 时间戳（`vkCmdWriteTimestamp2`），Turnip 底层读 `CP_ALWAYS_ON_COUNTER`（19.2 MHz，`tu_device.cc:1146`）。
- NativeMetal 的 `GPUStartTime/GPUEndTime` 目前是 CPU 提交/观察到完成的时刻；PM4 层已有 `NM_CMD_WRITE_TIMESTAMP`（`CP_REG_TO_MEM` 读 `CP_ALWAYS_ON_COUNTER`），planner 有 `write_timestamp`，缺 FFI 与运行时接入。

## 任务

### T1 NativeMetal：可选的真实 GPU 时间戳（`NM_GPU_TIMESTAMPS=1`）
- 只在设置了环境变量的进程里启用，WindowServer 等系统进程不受影响。
- FFI 新增 `nm_v2_batch_write_timestamp(batch, tok…, offset)`。
- 运行时：设备级一块共享时间戳 BO（槽位环）；命令缓冲创建时在首个 batch 开头写起始时间戳，`commit` 时在最后一个 batch 末尾先等 GPU 空闲再写结束时间戳；完成时读两值，`GPUEndTime` = 观察到完成的主机时刻，`GPUStartTime` = `GPUEndTime − (end−start)/19.2 MHz`（与 m2v 一样保证跨度是 GPU 自己的跨度）。
- 主机测试：开关打开时 batch 里出现两条时间戳命令与等待；关闭时与现在完全一致。
- 产出镜像 `cd80d`（= cd80c + T1），内核/种子不变。

### T2 基准程序 `scripts/nm-gpubench/`（ObjC++，arm64e，ad-hoc 4K 签名）
- 场景（按文档 §2.2 定义）：`pass_fusion_plain_1k`、`fetch_blend_heavy`（1280×720×64 draw，帧缓冲读取）、`blur_chain_offscreen`（3048×2032，7 pass，迭代 60 次）、`pass_fusion_matrix`（8 组 64×64，逐像素比对）、`optc_boundary_sentinel` / `optc_rt_sentinel`（越界哨兵与金丝雀字节）、`fetch_blend_order`（单 draw 自重叠的混合顺序错像素数）。
- 每场景：预热后 N 次，每次一个命令缓冲；记 GPU 时间（`GPUEndTime − GPUStartTime`）与墙钟（提交→完成）P50/P95/P99；正确性项给错像素数。输出 JSON。
- 先在本机（Apple GPU）跑通作参照，再上平板。

### T3 m2v 最新进度镜像 `cd80-m2v`
- AdrenoMetal：从上游 main（`a4f768f6`）合入开放 PR #79–#84，放在本地分支 `local/m2v-latest-prs-20261201`。
- UniXNU：在独立工作树里从本地 `main` 合入 #338（含 #335–#337）与 #346，`drivers/AdrenoMetal` 指向上面的合并结果。
- `--gpu-backend m2v` 构建，复用 cd78 内核与同一 Data 种子，保证两套镜像只差 GPU 用户态。

### T4 上机对比（每次 `fastboot boot` 先得到用户当次同意）
- 两套镜像各启动一次，后台清干净后跑 `nm-gpubench`（每项多轮取中位数），并复跑既有 JXA 微基准与静止遥测作补充。
- 结果按“主机测试 / 单独编译 / 上机”分开写进 HANDOFF，对比表另存 `docs/`。

## 进度

- [x] T1 `NativeMetal` `d9c4841`：`NM_GPU_TIMESTAMPS=1` 时命令缓冲首尾采样 `CP_ALWAYS_ON_COUNTER`；主机测试 pm4/ObjC 3/3/Rust 104/0 全过（主机后端不执行 GPU 工作，只验证命令与状态）；Not run on hardware。
- [x] T2 `scripts/nm-gpubench/`（`b4c26fb`）：7 个场景，arm64/arm64e `-Werror` 编译通过，arm64e 4 KiB 页 ad-hoc 签名；本机 Apple M5 `--iters 20` 7/7 PASS（max_err 0），GPU p50：1K 融合 ~0.40 ms、720p×64 fb-fetch ~1.7 ms、3K 模糊链 2.3–3.1 ms（本机忙，跨次抖动）；六个故意出错的变体均报 FAIL。与文档的差异：fb-fetch 改为逐 draw 仿射映射（0.875 衰减 64 次后起始图低于 1 LSB，跳 draw 看不出）；fusion_matrix 的 31×29 渲染区在 Apple GPU 上按 32×32 tile 清/存，halo 允许清色；模糊链多查右下角裁块；boundary 多一个 11×11 blit。Not run on hardware。
- [x] T3 m2v：`AdrenoMetal` 工作树 `AdrenoMetal-m2v-latest` 分支 `local/m2v-latest-prs-20261201` = `53f8319`（`origin/main` `a4f768f` + #80–#83 + #79 + #84，#84 与 #83 在 `bridge/NativeMetalObjects.rs` 测试模块处冲突，保留两边）；`UniXNU` 工作树 `UniXNU-m2v-cd80` 分支 `local/m2v-cd80` = `20a8891`（本地 main `2dcc8f2` + `upstream/main` `4765758` + #338（含 #335–#337）+ #346；`Adreno740`/`GopFramebuffer`/`DarwinBoot` 保留本地版本（前两者已包含上游 #32/#13），桥接脚本与 `adreno-compiler-inputs.json` 取上游，补丁列表 0001–0014 + 0090–0096 共 21 个均存在）。输出目录用隔离的 `/Volumes/UniXNUBuild/unixnu-out-m2v`，其中内核换成 cd78 `8c69e89f…`（原 cd70 内核改名 `.cd70-f1f4139e`），Data 种子与固件和主线相同。
  - 第一次构建失败：#84 的 `0096-consumer-worker-start.patch` 与 #83 的 0093/0095 都改 `metal2vulkan-runtime/src/device.rs` 的 `Core` 结构体，按顺序 `git apply` 不上（两个 PR 各自基于 main）。在 0001–0095 应用后的树上 `git apply -3` 无冲突，据此重新生成 0096（AdrenoMetal `b389546`），21 个补丁按序 `git apply --cached` 全过；UniXNU 分支 `9889090` 改指向它。重新构建中。
  - 第二次失败：Mesa 校验 `Recorded Mesa patch sequence differs: turnip-darwin-fence-watcher-qos.patch`。不是冲突：`.cache/mesa-work` 与 cd70-m2v 同一 Mesa 提交，不算 fresh，还停在旧的 35 个补丁。备份其 diff 后复位，36 个补丁从干净源码按序全过。
  - 第三次失败：插件编译 `cannot use '@try' with Objective-C exceptions disabled`。本地 main 的 `837be21` 给插件加了 `-fno-objc-exceptions`，只适用于 NativeMetal 侧；cd70-m2v 当时把 `build-adreno-metal-plugin.py`、`check-turnip-darwin-host.py`、`turnip-darwin-timeline-wait-many.patch` 换回上游版本，这次照做（`fdfda0d`），Mesa 复位重打。
  - **构建通过**（2026-12-01 16:13）。payload 基础启动参数与 cd80c 逐项相同，密封内核 `25faab1f…`、Data 种子 `39f9ad3f…` 相同；ADT 只差 `chosen/random-seed`。变体参数同 cd80c（`enable-jobs=com.openssh.sshd gpu-owned-coherent=1 vsync-fixed=1 gpu-dcvs-min=8 phase1-obs=1`）。镜像 `UniXNU/out/flash/boot-v4-payload.bigwin-cd80-m2v.img`（210,907,136 B），SHA-256 **`30f083bb91e04c4f7be6f69bb90292991e681f101fe4bce043c257c3f602c78c`**，`bootimg-contents.py --payload` 一致；溯源 `cd80-m2v.json`、`cd80-m2v-images.json`。Not run on hardware。
- [x] T4 上机对比。
  - **cd80d（2026-12-01 16:47 经用户同意 RAM 启动，On hardware）**：预检 slot a、retry 5、unbootable no、4024 mV；`boot-sheng.py` 45 s 通过。用户登录并退干净后台（load 1.5）后，`/private/var/tmp/nmgb-cd80d` 跑 `NM_GPU_TIMESTAMPS=1` 与不设各 5 轮 × 60 次（数据 `UniXNU/out/nm-perf/cd80d-gpubench/`，不入库）。
    - 正确性：10 轮全部 7/7 PASS，错像素 0，哨兵 0/15788 字节被改（A740 线性对齐 256 B，每行比 Apple 宽）。
    - 每轮 p50 的中位数（括号内为 5 轮最小..最大）：

      | 场景 | GPU 时间戳 GPU ms | GPU 时间戳 墙钟 ms | 不设 “GPU” ms（CPU 观察） | 不设 墙钟 ms |
      |---|---|---|---|---|
      | `pass_fusion_plain_1k` | 0.150 (0.150..0.150) | 0.319 | 0.194 | 0.308 |
      | `fetch_blend_heavy` | 11.013 (10.818..11.034) | 11.441 | 11.142 | 11.368 |
      | `blur_chain_offscreen` | 5.941 (5.938..5.944) | 6.405 | 6.163 | 6.483 |

    - 轮间差 < 2%，抖动远小于原 JXA 微基准（那套主要测 CPU 侧）。时间戳开关本身对墙钟影响在噪声内（+0.01..−0.08 ms）。1K 融合的 GPU 样本 0.1495–0.1507 ms 之间有 10–12 个不同值，不是卡住的常数。
    - 注意：`/private/tmp` 在开机时钟跳变（11-26 → 12-01）后会被系统清理掉“旧”文件，基准输出改放 `/private/var/tmp`。
  - **cd80-m2v（2026-12-01 17:17 经用户同意 RAM 启动，On hardware）**：预检 slot a、retry 5、unbootable no、3922 mV；`boot-sheng.py` 45 s 通过。平板这次换了网段地址（用户告知，不入库）。等 1 分钟负载降到 2.47 后跑 5 轮 × 60 次（数据 `UniXNU/out/nm-perf/cd80-m2v-gpubench/`）。设备名 `Turnip Adreno (TM) 740`。
    - 6/7 场景 5/5 PASS；`fetch_blend_order` 0/5，每轮错 261,575/261,968 覆盖像素（只被一个三角形覆盖的像素才对），与上游记的 m2v 既有基线差异同类。
  - 对比报告：[`docs/reports/2026-12-01-nm-gpubench-nativemetal-vs-m2v.md`](../../reports/2026-12-01-nm-gpubench-nativemetal-vs-m2v.md)。
