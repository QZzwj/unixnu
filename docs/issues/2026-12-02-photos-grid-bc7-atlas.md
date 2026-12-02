# 问题记录：相册网格缩略图花屏（BC7 图集精灵）

- 建立：2026-12-02 14:xx
- 状态：**未定位**。上传侧已排除，问题在 Photos 用 BC7 图集画缩略图这一步。
- 平板当前：`cd81o-diag`（On hardware）。下一个镜像 `cd81p-diag` 已打包，没上过机。
- 相关记录：
  - [`HANDOFF.md`](../../HANDOFF.md) 第 15 条“待解决的新增实机问题记录”，以及第 0 条里 cd81l–cd81p 的逐次记录（细节冲突时以 `HANDOFF.md` 为准）。
  - agy 的方案 [`docs/superpowers/plans/2026-12-02-cd81m-photos-bc7-thumbnails-plan.md`](../superpowers/plans/2026-12-02-cd81m-photos-bc7-thumbnails-plan.md)：它定位的根因（集成驱动没有 BC7）cd81m 已修，但修完后网格换了一种坏法，见下文。
- 驱动代码：`NativeMetal-integration` 的 `local/integration-20261201`（修复在这里做）；诊断代码只在本地分支 `diag/bc-trace`，不推送、不合并。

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
| cd81n 起 | 图集精灵的绘制输出越界值，按三角形分半 | **未定位** |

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

## 还不知道的

- Photos 画图集精灵用的管线（顶点格式、绑定的缓冲区和纹理、采样器、顶点到片元的变量）和上面的合成检查差在哪里。合成检查都猜不中，需要绘制时的实际状态，这就是 `cd81p-diag` 要取的。
- 下游驱动（cd80d）上相册网格到底正不正常。正常的话，问题出在下游与集成驱动的差异上，可以直接对比。
- 为什么偶尔有一张正常（cd81o-diag 上的手机截图）：可能不在图集里，或者走了别的管线。

## 下一步

1. **`cd81p-diag` 上机**（需用户当次同意）：
   - 用 `open --env NM_TRACE_BC=1 -a Photos` 重开，截图。
   - 取 `draw-trace` 日志：绘制参数、顶点属性和布局、VS/FS 缓冲区、FS 纹理（含 swizzle）与采样器、内联采样器、驱动算出的 VS→FS 链接表。
   - 取回顶点阶段缓冲区转储（几何和精灵记录，不含图像），看 UV 矩形、颜色系数这些数值本身对不对。
   - 驱动 CDHash `3619928d3fe700e4ea9d1b111e9953deb7596071`，镜像 `UniXNU/out/flash/boot-v4-payload.bigwin-cd81p-diag.img`，SHA-256 `8138267c3387e3c93f47400db3dedf92ec477a16657c32b40d4a08537c01e4a3`。
2. **核实下游**：经用户同意启动现成的 `cd80d-perf-w23`（`UniXNU/out/flash/boot-v4-payload.bigwin-cd80d-perf-w23.img`，SHA-256 `756bc0481dff4e75f1907ca965b39fb3cb318dfb2d0576fbbabaf3b35da587db`），截图看相册网格。
3. 按跟踪结果写一个能在平板上复现、本机正常的合成检查，再在 `local/integration-20261201` 上先写失败测试、后修。
4. 修好后：删掉平板上 Photos 临时目录里的 `nm-bc-*.bin`、`nm-draw-*.bin` 和着色器缓存备份；集成工作树切回 `local/integration-20261201`。

## 相关但没查的

- **活动监视器小图标**仍异常（cd81m 上用户确认），没有单独查。图标在 `iconservicesagent` 里渲染，环境变量进不去；IconServices 缓存跨开机保留，判断时要用没渲染过的尺寸。见 `HANDOFF.md` 第 15 条。
- **App Store 商品图线条**：cd81l 之后没有复查。

## 取证规矩

- 截图、录屏、图集转储、缓冲区转储、平板日志只放会话临时目录，不进任何仓库，不发到外部服务。图集转储里是用户照片的缩略图。
- 本轮没有读取或反汇编苹果的系统文件和着色器；诊断只记录 Photos 调驱动 API 时传进来的参数，以及驱动自己算出的状态。
- 平板地址、芯片号等不写进本文档。
