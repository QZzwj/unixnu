# nm-gpubench：NativeMetal 与最新 m2v 上机对比（2026-12-01）

## 结论

- **正确性**：NativeMetal 7/7 场景全部通过。m2v 6/7 通过，`fetch_blend_order` 失败：单个 draw 内三角形互相重叠时，帧缓冲读取拿到的是旧值，每轮都错 261,575 / 261,968 个覆盖像素。上游 LLM-Docs `native-metal/M2V_REFERENCE_BASELINE.md` 已把它记为 m2v 的既有基线差异（Obs5Bench 里是 68,869–93,445 px）；我们的场景重叠更深（最多 128 层），所以错得更多。
- **GPU 时间**：
  - 1K 4-pass 融合：NativeMetal 0.150 ms，m2v 0.256 ms，NativeMetal 少 41%。
  - 3K 7-pass 模糊链：5.94 ms 对 6.22 ms，NativeMetal 少 4.4%。
  - 720p×64 帧缓冲混合：11.01 对 11.00 ms，持平。
- **提交到完成的墙钟时间**：三项 NativeMetal 都不慢于 m2v，分别是 0.32 对 0.50、11.44 对 11.60、6.41 对 6.90 ms。
- **CPU 录制时间**：
  - 模糊链和 1K 融合上，NativeMetal 用时约为 m2v 的 1/3。
  - 64 个 draw 的帧缓冲混合反过来：NativeMetal 0.27 ms，m2v 0.14 ms。这一项可以优化。
- 两套栈的混合场景都要约 11 ms，差别不在驱动，而在负载本身：64 次全屏帧缓冲读取，加上逐通道整数仿射运算。

## 测试条件

| | NativeMetal | m2v |
|---|---|---|
| 镜像 | `cd80d-perf-w23`，SHA-256 `756bc048…` | `cd80-m2v`，SHA-256 `30f083bb…` |
| GPU 用户态 | `NativeMetal` `d9c4841`（= cd80c `22076b8` + 可选 GPU 时间戳） | `AdrenoMetal` `b389546`（上游 main `a4f768f` + PR #79–#84）+ `UniXNU` 上游 main + PR #338（含 #335–#337）、#346 |
| 设备名 | `Qualcomm Adreno 740 (NativeMetal V2)` | `Turnip Adreno (TM) 740` |
| GPU 时间来源 | `NM_GPU_TIMESTAMPS=1`：命令缓冲首尾读 `CP_ALWAYS_ON_COUNTER`（19.2 MHz） | metal2vulkan 在命令缓冲首尾写 Vulkan 时间戳，Turnip 同样读 `CP_ALWAYS_ON_COUNTER` |

- **相同的部分**：内核为 cd78 `8c69e89f…`（密封后 `25faab1f…`），Data 种子 `39f9ad3f…`，基础启动参数逐项一致，变体参数相同（`enable-jobs=com.openssh.sshd gpu-owned-coherent=1 vsync-fixed=1 gpu-dcvs-min=8 phase1-obs=1`）。两套镜像只差 GPU 用户态。
- **测试程序**：同一个 `scripts/nm-gpubench` arm64e 二进制（ad-hoc 签名，4 KiB 页），SHA-256 前缀 `01d9b690`。
- **测试过程**：
  - 每次都是用户当次同意后从内存启动，登录并退掉后台程序，等 1 分钟负载降到 3 以下再测。
  - 测试目录放在 `/private/var/tmp`：`/private/tmp` 在开机时钟跳变后会被清理。
  - 每套跑 5 轮，每轮每个计时场景先预热 5 次，再计 60 次。每次计时是一个命令缓冲：创建、录制、提交、等完成。
- **统计方法**：先取每轮的 p50，表里是 5 轮 p50 的中位数，括号内是 5 轮的最小值到最大值。
- **原始数据**：`UniXNU/out/nm-perf/cd80d-gpubench/`、`UniXNU/out/nm-perf/cd80-m2v-gpubench/`，不入库。用 `python3 scripts/nm-gpubench/compare.py nm=<dir> m2v=<dir>` 可以重出这张表。

## 计时结果（On hardware）

| 场景 | 栈 | GPU p50 ms | GPU p95 ms | 墙钟 p50 ms | 墙钟 p95 ms | CPU 录制 p50 ms |
|---|---|---|---|---|---|---|
| `pass_fusion_plain_1k`（1024² 4 pass 同一命令缓冲） | NativeMetal | **0.150** (0.150..0.150) | 0.150 | **0.319** (0.314..0.322) | 0.513 | 0.026 |
| | NativeMetal 不开时间戳 | 0.194（CPU 观察） | 0.346 | 0.308 | 0.491 | 0.025 |
| | m2v | 0.256 (0.255..0.258) | 0.261 | 0.497 (0.489..0.513) | 0.532 | 0.085 |
| `fetch_blend_heavy`（1280×720，64 个全屏帧缓冲读取 draw） | NativeMetal | 11.013 (10.818..11.034) | 11.092 | **11.441** (11.122..11.514) | 11.591 | 0.276 |
| | NativeMetal 不开时间戳 | 11.142 | 11.216 | 11.368 | 11.469 | 0.263 |
| | m2v | **11.001** (10.916..11.066) | 11.057 | 11.601 (11.398..11.747) | 11.879 | 0.139 |
| `blur_chain_offscreen`（3048×2032，7 pass 盒式模糊） | NativeMetal | **5.941** (5.938..5.944) | 5.960 | **6.405** (6.207..6.454) | 6.604 | 0.069 |
| | NativeMetal 不开时间戳 | 6.163 | 6.225 | 6.483 | 6.609 | 0.083 |
| | m2v | 6.215 (6.214..6.221) | 6.228 | 6.899 (6.510..6.918) | 7.088 | 0.221 |

- 两套栈的轮间差都在 2% 以内，GPU 时间每个样本都大于 0。
- NativeMetal 开关时间戳对墙钟的影响在噪声内。不开时间戳时，NativeMetal 报的 GPU 时间是 CPU 观察到的提交和完成时刻，不能和 m2v 的 GPU 时间直接比。

## 正确性结果（On hardware，每套 5 轮）

| 场景 | NativeMetal | m2v |
|---|---|---|
| `pass_fusion_plain_1k` | 5/5，错 0 | 5/5，错 0 |
| `fetch_blend_heavy` | 5/5，错 0 | 5/5，错 0 |
| `blur_chain_offscreen` | 5/5，错 0 | 5/5，错 0 |
| `pass_fusion_matrix`（8 组：深度 × 分命令缓冲 × 线性目标，31×29 渲染区） | 5/5，错 0 | 5/5，错 0 |
| `optc_boundary_sentinel` | 5/5，金丝雀 0/15788 被改 | 5/5，金丝雀 0/15788 被改 |
| `optc_rt_sentinel` | 5/5，金丝雀 0/15788 被改 | 5/5，金丝雀 0/15788 被改 |
| `fetch_blend_order`（单 draw 256 个重叠三角形，帧缓冲读取混合） | 5/5，错 0 | **0/5，每次错 261,575 px**（max_err 116） |

## 与上游 Obs5Bench 数字的关系

- `nm-gpubench` 是按文档里的场景描述重写的，不是 Obs5Bench 源码（Obs5Bench 未公开），着色器和负载都不同，所以绝对值不能和上游比。
- 上游 8 GiB 设备上的 Obs5Bench 数字（LLM-Docs `NATIVE_METAL_BRINGUP_REPORT_2026-11-30.md` §3.1，`nm04a` 对 m2v）：
  - 模糊链：2.373 对 2.256 ms
  - `fetch_blend_heavy`：2.474 对 5.424 ms
  - `pass_fusion_plain_1k`：0.249 对 0.372 ms
- 两边都显示 NativeMetal 在 pass 融合上领先。帧缓冲混合在我们这套负载下两边持平：我们每个 draw 做逐通道整数仿射运算（保证每个 draw 都在结果里留下可检查的痕迹），比 Obs5Bench 的简单混合重，瓶颈落在片元运算上。

## 后续可做

- NativeMetal 录制 64 个 draw 的 CPU 时间是 m2v 的 2 倍（0.27 对 0.14 ms），值得看一下逐 draw 的录制开销。
- 想直接对上 Obs5Bench 的数字，需要另加一个场景，用简单的 `fb*0.875 + c*0.125` 混合。代价是正确性检查较弱：64 次之后起始图已低于 1 个色阶。
