# 问题记录：相册网格缩略图花屏（BC7 图集精灵）

- 建立：2026-12-02 14:xx；更新：2026-12-02 15:0x
- 状态：**已解决，实机验收全项通过（`cd81q-perf-w24`，On hardware）**。
- 平板当前：**`cd81q-perf-w24`**（`f74939f5…`，`CDHash=ae6fa9ba…`，`bootsessionuuid=07BF4658-46EF-4998-AD1D-2048C1F7A6BD`，On hardware）。用户实机目视确认 **Photos 相册网格缩略图与原图、活动监视器小图标及 App Store 图片全部恢复正常**；`Photos` 临时目录遗留的 14 份 `cd81o-diag` 转储文件已清理完毕。
- 相关记录：
  - [`HANDOFF.md`](../../HANDOFF.md) 顶部摘要、第 0 条 `cd81l`–`cd81q` 逐次记录及第 15 条“待解决的新增实机问题记录”（细节冲突时以 `HANDOFF.md` 为准）。
  - 早期方案 [`docs/superpowers/plans/2026-12-02-cd81m-photos-bc7-thumbnails-plan.md`](../superpowers/plans/2026-12-02-cd81m-photos-bc7-thumbnails-plan.md)：它定位的根因（集成驱动没有 BC7）`cd81m` 已修，之后暴露了不整块上传（`cd81n` 已修）以及本轮定位并修复的 PM4 FS 预取缓存未失效缺陷（`cd81q`）。
- 驱动代码：`NativeMetal-integration` 的 `local/integration-20261201`（已提交修复 **`5abe866`**）；诊断分支 `diag/bc-trace`（`d5c202e`）原样保留，不推送、不合并。

## 现象

### 各版本的用户目视和截图

| 镜像 | 驱动 | 相册网格 | 来源 |
|---|---|---|---|
| cd80c / cd80d | 下游 `NativeMetal`（有 BC 格式，`supportsBCTextureCompression` 报 `NO`） | agy 说正常；**未核实** | agy 方案 |
| cd81b–cd81k | 上游基线 / 集成 | 有成行的品红/绿点线条（第 15 条，与 VideoToolbox 计算核有关） | 用户 |
| cd81l | 集成 `f7736e2` | 双击原图正常；网格异常。BC7 图集 `newTextureWithDescriptor:` 返回 `nil` | 用户 + 日志 |
| cd81m | 集成 + BC1–BC7 `16c84c0` | “部分恢复”：随机几张正常，多数是品红/青色块状花屏 | 用户 |
| cd81n | + 接受不整块的上传 `900c1a7` | “情况比上一版更差了”：全部花屏 | 用户 + 截图 |
| cd81o-diag | `900c1a7` + 上传跟踪 `2f0868a` | 全部花屏，只有一张（手机截图）正常 | 截图 |

### 截图特征（cd81n、cd81o-diag，SSH 里 `screencapture`）

- **外形正确**：每张缩略图的位置、大小、圆角外形，以及心形角标都正确。
- **颜色是越界值**：网格区域非白像素 97.4% 是纯饱和色，每个通道只取 0 或 255。
  - 其中品红 (255,0,255) 约 85%，其余是青、蓝、绿、黄、黑、红、白。
  - 图集里的真实缩略图采样不出这种颜色，所以片元输出的是越界的大数或 NaN，不是图集里的颜色。
- **按三角形分半**：多数缩略图被一条从左下到右上、贯穿整张的锐利对角线分成两半，两半花样不同。
  - 有的一半能看出原图轮廓，像被阈值化了（原图亮的地方 255、暗的地方 0）。
  - 另一半是粗色块，像放大的纹素。
  - 判断（推断）：精灵四边形两个三角形拿到的顶点输出（UV 或颜色系数）不一致，而且数值越界。
- 画面逐帧不变（录屏 4 秒），退出重开 Photos 照旧。

## 已确认的事实

1. **图集创建和上传都正常（cd81o-diag 跟踪）**：
   - Photos 创建两个 4080×240、`BC7_RGBAUnorm`（152）、Managed、单级 mip 的图集。绑定记录（只记前 40 次）里，绑到片元纹理槽 0 的是其中一个。
   - 对图集做了 112 次 `replaceRegion:`，全部被驱动接受并写入，没有 blit。
   - 每次写入落在一个 120×120 的格子里（图集共 34×2 格），原点对齐块边界，尺寸如 68×120、56×120、120×76、120×96、120×68。
2. **图集内容正确**：
   - 6 份图集转储在本机 Apple GPU 上解码，是正确的缩略图。
   - 同一份转储在平板 GPU 上解码，与本机逐块比对：61200 块中 0 块不同。
3. **重新解读 cd81m 的“随机几张正常”**：cd81m 拒收尺寸不是整块的上传。正常的那几张，很可能是上传被拒后 Photos 改走别的路径画的；凡是从 BC7 图集画出来的都坏了。cd81n 接受了全部上传，于是全部变坏。

## 根因的演进

| 阶段 | 根因 | 状态 |
|---|---|---|
| cd81l | 集成驱动没有 BC1–BC7，图集创建返回 `nil`（agy 定位） | 已修（`16c84c0`，cd81m 上 `mtlFmt=152` 拒绝为 0） |
| cd81m | 尺寸不是整块的 BC 上传被拒（`replaceRegion:` 丢弃，blit 让命令缓冲失败），与 Apple 不一致 | 已修（`900c1a7`，cd81n 上 `bc_partial_region.js` 与本机一致） |
| cd81n 起 | 同一渲染通道切换管线时 PM4 `NM_CMD_BIND_RENDER_PIPELINE` 内联重置 `SP_PS_INITIAL_TEX_LOAD_CNTL(.count=0)` 却漏清 `pstate.last_pf_valid`，致后续同预取描述的 `NM_CMD_SET_FS_PREFETCH` 被静默省略、片元读未初始化 SP 寄存器垃圾 | **已解决**（`5abe866`，`cd81q-perf-w24` 实机验收通过） |

## 已排除

### 实机 A/B（cd81o-diag，`open --env … -a Photos` 重开，饱和像素仍占 83–98%）

- 驱动开关，逐个打开：`NM_DISABLE_SDS`、`NM_V2_DISABLE_GMEM_IB2`、`NM_V2_DISABLE_PM4_RING`、`NM_V2_DISABLE_CPU_TAG`、`NM_V2_DISABLE_INLINE_COMMIT`。
- 移走 Photos 容器里的 `NativeAdrenoMetalV2-air-cache` 后重开（备份名 `NativeAdrenoMetalV2-air-cache.bak-cd81o`，还在平板上）。
- `NATIVE_METAL_DISABLE_DISK_CACHE=1`（同时关掉随包的预热缓存）加 Mesa `IR3_SHADER_DEBUG=nocache,…`，重新编译所有着色器：
  - 分别加 `fullsync`、`fullnop`、`nofp16`、`nopreamble,noearlypreamble`、`nodescprefetch`、`noaliastex,noaliasrt`、`expandrpt`；
  - 以及这些全部一起开。
  - 结论：基本排除 ir3 后端的调度、同步、preamble、alias、rpt 问题。前提是 Photos 在进程内编译着色器，所以这些环境变量生效（按代码推断，没单独证实）。

### 合成检查（`scripts/nm-ca-harness/`，平板与本机 Apple M5 一致）

| 脚本 | 覆盖 |
|---|---|
| `bc_texture_check.js` | 14 种 BC 格式创建，4080×240 BC7 往返，sRGB 视图，四色块采样，4080 宽的行距 |
| `bc_partial_region.js` | 不整块的 `replaceRegion:` 和 buffer→texture blit |
| `bc_partial_gpu.js` | 先涂黑，逐格写 240×150 / 150×240 精灵，每写一次就 GPU 采样 |
| `bc_sample_quad.js` | 两三角形四边形按逐顶点 UV `sample()`：归一化和像素坐标，最近点和线性，half + repeat + mip 采样器 |
| `bc_sampler_variants.js` | clamp-to-zero、三种边界色、mirror、repeat、各向异性 16、LOD 钳制、mip 过滤、gather、bias/level/gradient/offset/min_lod_clamp（RGBA32F 输出，能看出 NaN/Inf） |
| `bc7_invalid_block.js` | 全零、全 0xFF 的 BC7 块 |
| `bc_size_query.js` | VS/FS/CS 里的 `get_width/height/num_mip_levels` |
| `varying_linkage.js` | 片元读乱序的顶点输出子集，`[[flat]]` 激发顶点，no_perspective 与透视插值 |
| `vertex_fetch_varyings.js` | 顶点描述符按实例步进取属性（float4/half3/uchar4n/ushort2/ushort2n/float），`baseInstance=3`，非零偏移的缓冲区；20 个 float/half、flat、no_perspective 混合变量，片元乱序读 6 个 |
| `coherency_paths.js` | 经 `contents` 改写的逐实例数据；`newBufferWithBytesNoCopy`（匿名内存、映射文件）blit 进 BC7 |

`bc7_dump_to_rgba.js` 是解码工具：把驱动转储的 BC7 原始数据在本机（或平板）GPU 上解成 RGBA。

## 最终根因与实机闭环证明（2026-12-02 14:3x）

### 精确根因（上游既有缺陷，下游未中招）

- `cpp/pm4-a740/src/sysmem_3d.cpp` 的 `emit_render_pipeline_state` 与 `emit_render_pipeline_state_dynamic` 在 **SDS 与非 SDS、GMEM 与 SYSMEM** 所有路径下都会内联发射 `A6XX_SP_PS_INITIAL_TEX_LOAD_CNTL(.count = 0u, ...)`。
- 但 `cpp/pm4-a740/src/emitter.cpp:901-906` 在 `NM_CMD_BIND_RENDER_PIPELINE` 发射完管线状态后只置了 `pstate.last_dbias_valid = false;`，**漏置 `pstate.last_pf_valid = false;`**。
- 紧接着的 `NM_CMD_SET_FS_PREFETCH`（`emitter.cpp:1114-1119`）在 `pstate.last_pf_valid == true` 且新旧 `NmFsPrefetchPayload` 逐字节相等（`memcmp == 0`）时直接跳过发射，使硬件寄存器 `SP_PS_INITIAL_TEX_LOAD_CNTL.count` 停留在 `0`。
- 对照历史与上游查重：
  - 上游 `UniXNU/NativeMetal`（`feat/a740-bringup` @ `87877ed` 及全部公开 PR：`gh search prs --owner UniXNU "prefetch"`）**查过，没有修复**——该缺陷由上游 `7d113aa`（`nm03`）引入 `last_pf_valid` 缓存时遗漏导致。
  - 本地旧下游 `NativeMetal`（`ed76ad2`，`cd80c`/`cd80d`）在 `emitter.cpp:1085` 有 `pstate.last_pf_valid = false;`，所以旧下游不触发。

### 与全部已知现象 100% 吻合

1. **为什么单 PSO 合成测试全绿，Photos 却全坏**：此前全部单 PSO 合成测试只绑过一条管线；而 Photos 在同一渲染通道内连续切换多条 `Tungsten` 精灵管线，其中 5 条启用了初始纹理预取（`PREFETCH[0]`）的片元管线经实测具有**逐字节完全相同的 32 字节 `_fsPrefetch` 载荷**（`count=1, end_of_quad=1, samp_bindless_id=160, tex_bindless_id=32, dst=2, wrmask=0xf, bindless=1, cmd=1`）。第二条起所有同预取管线都命中 `memcmp == 0` 跳过恢复 `.count = 1`，片元直接读入未初始化的 SP 寄存器（`r0.z..r1.y`）并经 `sRGB -> Display P3` 色彩矩阵放大溢出为 `{0, 255}` 饱和品红/青/黄/黑，且相邻三角形落入不同寄存器波/布局呈现锐利对角分半。
2. **为什么所有 A/B 开关都无效**：`NM_DISABLE_SDS`、`NM_V2_DISABLE_GMEM_IB2`、`NATIVE_METAL_FORCE_SYSMEM=1` 全都经过 `NM_CMD_BIND_RENDER_PIPELINE` 内联写 `.count = 0`；`IR3_SHADER_DEBUG=nodescprefetch` 控制的是描述符预取而非 FS 初始纹理加载预取。
3. **为什么偶尔有一张缩略图正常**：同一渲染通道里首个绑定该预取载荷的管线绘制（`last_pf_valid` 尚为 `false`），或不走同预取描述的管线，都会正确发射 `.count = 1`。

### 实机（`cd81o-diag` Adreno 740 vs 本机 Apple M5）直接证明

1. 单 PSO 精确还原 `Tungsten` 精灵绘制（54 顶点几何、`Depth32Float`、`2048×1536`、`legacyColorP` `sRGB->P3` + 真实转储 BC7 图集）：平板与 Apple M5 **0/34 差异（位级一致）**。
2. 同一渲染通道内先后执行 `Draw 0 (pso_plain) -> Draw 1 (pso_bc7)`：平板 **100% 确定复现 34/34 饱和 `{0, 255}` 坏精灵**（Apple M5 `0/34`）；即使 `Draw 1` 改用普通 `BGRA8` 纹理同样 `17/17` 坏；开 `NATIVE_METAL_FORCE_SYSMEM=1`、`NM_DISABLE_SDS=1` 同样复现。
3. 最小自定义 MSL 双绘制二分：`fsPref4 (wrmask=0xf) -> fsPref4_b (wrmask=0xf)` **必坏**；`fsPref4 -> fsPref3 (wrmask=0x7)`、`fsPref4 -> fsNoPref`、`fsSolid -> fsPref4_b` 全部 `0` 错。
4. 实机直接干预验证：在 `pso_plain` 与 `pso_bc7` 之间插入 `count=0` 无预取绘制**仍 `17/17` 坏**（因无预取管线不改 `last_pf_valid`）；插入 `count=2` 桥接绘制（强制打断 `memcmp == 0`）后 `plain->p3_rnd`、`plain->round`、`p3_rnd->plain` 全部从 **`17/17` 坏 -> `0/17` 与 Apple M5 逐像素一致**。

## 修复与验证（2026-12-02 14:4x–14:5x）

- **代码修复**（`NativeMetal-integration` 分支 `local/integration-20261201` @ **`5abe866`**）：
  - `cpp/pm4-a740/src/emitter.cpp:904-908`：在 `NM_CMD_BIND_RENDER_PIPELINE` 实际发射管线状态后（位于同管线早退省略之后，保留同 PSO + 同预取的 elision），紧随 `pstate.last_dbias_valid = false;` 增加 **`pstate.last_pf_valid = false;`**。同时修复管线切换、`A(pf=X) -> B(no-pf) -> A(pf=X)` 以及 `setCullMode:`/`setFrontFacingWinding:`/`setTriangleFillMode:`/`setDepthBias:` 重发管线状态后的预取丢失。
  - `cpp/pm4-a740/tests/pm4_a740_test.cpp`：新增 `test_fs_prefetch_reemitted_after_pipeline_bind()`，覆盖 7 组 `{GMEM 多 tile/单 tile, SYSMEM} × {非 SDS, SDS} × {IB2, inline}` 下的 7 个绘制序列（含 `A->A` 保持 elision、`A->B(同 pf)`、`A->no-pf->A`、`cull_mode` 切换、`SET_DEPTH_BIAS` 后重绑），先红（`live_cnt == expected_cnt[draws]` 断言失败）后绿。
- **主机验证（当回合全部通过）**：
  - `pm4_a740_test` + `compiler_shim_test` + C11 CABI（ASan/UBSan + `-Wall -Wextra -Werror`）：PASS；
  - `verify_schemas.py`（4 schemas / 34 structs）：PASS；
  - `RUSTFLAGS="-D warnings" cargo test --workspace --exclude runner-tablet --exclude backend-linux-msm`：92/92 PASS；
  - `run_objc_tests.py`：ALL PASS；
  - `xcrun clang++ -std=c++20 -O3 -fno-exceptions -Wall -Wextra -Werror -arch arm64e` 单独编译 `emitter.cpp`：PASS；
  - 新增合成回归脚本 `scripts/nm-ca-harness/fs_prefetch_pso_switch.js`（5 组多 PSO / 动态状态切换场景）：本机 Apple M5 5/5 PASS（`0/4096` 误差）。
- **验证镜像 `cd81q-perf-w24` 上机实测结果（2026-12-02 15:00–15:08，On hardware）**：
  - 驱动 `5abe86688f6dc78e1e68142d130eeacd358eafe8`，实机核对在用 CDHash **`ae6fa9bac9a2142e54edf3693783630754fd530e`**（`driver cdhash in trustcache: True`，`objc_sync_imports=0`，`air_cache_entries=308`，构建日志 0 警告 0 错误，`/tmp/unixnu-os-26C5035r` 已卸载），`bootsessionuuid = 07BF4658-46EF-4998-AD1D-2048C1F7A6BD`。
  - 启动镜像 `UniXNU/out/flash/boot-v4-payload.bigwin-cd81q-perf-w24.img`（`210,907,136` B，SHA-256 **`f74939f5c5e4433e943e3839e0ac59925ec6069632ffcfd25bb67b35dabd2d1a`**，`bootimg-contents.py --payload` 通过）；载荷 `payload.cd81q-perf-w24.img`（`85c9c8f2…`）；溯源 `UniXNU/out/provenance/cd81q-perf-w24{,-images}.json`。
  - **实机探针全绿**：`fs_prefetch_pso_switch.js` **5/5 `allPass: true`**（全 `status=4, bad=0/4096`）、`bc_partial_region.js` 3/3 满写 `status=4`、`bc_sample_quad.js` 5/5 `0/2280`、`icon_render.js` **8/8 正常**（`Music 7`/`Activity Monitor 16`/`Photos 32`/`Safari 13`）。
  - **用户目视确认**：Photos 相册网格缩略图与原图、活动监视器小图标及 App Store 图片全部恢复；`Photos` 驱动统一日志 0 错误，0 GPU/`WindowServer`/`Photos` `.ips` 崩溃；已清理平板 `Photos` 临时目录残留的 14 份 `cd81o-diag` 转储文件。

## 上游提交（已完成）

- 已将本轮全部修复（含 BC1–BC7 + 非整块上传与 `last_pf_valid` 清零）连同此前 40 个分散 PR 精简整合为 3 个子系统 PR：
  - [UniXNU/NativeMetal#61](https://github.com/UniXNU/NativeMetal/pull/61)（`air-to-nir` 编译器）
  - [UniXNU/NativeMetal#62](https://github.com/UniXNU/NativeMetal/pull/62)（`schema` + `pm4-a740` + `rust` + `nm-emit-replay`，含 `last_pf_valid` 清零与 BC1–BC7 底层）
  - [UniXNU/NativeMetal#63](https://github.com/UniXNU/NativeMetal/pull/63)（`objc` 运行时 + 主机测试 + `nm-gpubench`，树与 `cd81q-perf-w24` 零字节差异）
- 原 `#20`–`#29`、`#31`–`#60` 已全部标注替代 PR 并关闭；[UniXNU/LLM-Docs#8](https://github.com/UniXNU/LLM-Docs/pull/8)（`db0e0b5`）已同步更新中英文进度表。

## 相关但没查的

- **活动监视器小图标**仍异常（cd81m 上用户确认），没有单独查。图标在 `iconservicesagent` 里渲染，环境变量进不去；IconServices 缓存跨开机保留，判断时要用没渲染过的尺寸。见 `HANDOFF.md` 第 15 条。
- **App Store 商品图线条**：cd81l 之后没有复查。

## 取证规矩

- 截图、录屏、图集转储、缓冲区转储、平板日志只放会话临时目录，不进任何仓库，不发到外部服务。图集转储里是用户照片的缩略图。
- 本轮没有读取或反汇编苹果的系统文件和着色器；诊断只记录 Photos 调驱动 API 时传进来的参数，以及驱动自己算出的状态。
- 平板地址、芯片号等不写进本文档。
