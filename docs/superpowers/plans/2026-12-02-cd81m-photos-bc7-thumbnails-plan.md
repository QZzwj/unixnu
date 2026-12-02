# `cd81l` Hardware Results & `Photos.app` Thumbnail Root-Cause Forensics (`cd81m-perf-w24` Plan)

Date: 2026-12-02  
Status: **Implemented in `NativeMetal-integration` (`3df5b7c`, `97eb073`, `16c84c0`, 2026-12-02, Claude); host gates green; `cd81m-perf-w24` image built, Not run on hardware** (see §4)  
Current hardware baseline: `cd81l-perf-w24` (`UniXNU/out/flash/boot-v4-payload.bigwin-cd81l-perf-w24.img`, SHA-256 `3ed542650b7d45bad4f9e85dca1c69662446a56e43827ad5fc52e2c990c24efa`, `NativeMetal-integration` `f7736e2`, `CDHash=8122065ecf5f658bba8a5a2ae558806b5b5ddcf4`, `bootsessionuuid=252BAC0B-32A2-4E42-A091-A27CBEDA8BAF`, **On hardware**)  
Target next branch / image: `NativeMetal-integration` (`local/integration-20261201`) -> `cd81m-perf-w24`

---

## 1. `cd81l-perf-w24` On-Hardware Verification Summary (2026-12-02)

RAM-booted `cd81l-perf-w24` after user fastboot confirmation (`current-slot: a`, `slot-retry-count:a = 5`, `slot-unbootable:a = no`):

1. **Confirmed fixed on hardware**:
   - **`Photos.app` 1-up original image view (`双击点开原图正常显示`)**: Double-clicking any photo to decode and render the full-resolution original HEIF/JPEG via GPU `VTMTSComputeFunction` + `Neutrino` / `CoreImage` (`03952fbcc26f.nmir3`, `6e6d67d8622c.nmir3`, `f8bb1e2e7e39.nmir3`) displays cleanly on hardware.
   - **Live GPU `VTPixelTransferSession` (`VTMTSComputeFunction`, `v19-a750r3` with `0` `r<a0.x + K>` instructions + IB1 cache clean)**:
     - **1:1 transfers** (`512×360`, `360×360`, `260×348` across `420f`, `420v`, `422f`, `422v`, `2vuy`, `yuvs` -> `BGRA`, 30 fresh runs): **`0` bad pixels** (`cd81b`–`cd81j` had `13k–39k` unwritten/corrupted pixels per run).
     - **Scaled resampling** (`480×640 -> 260×348`, `500×500 -> 360×360`, `4032×3024 -> 348×260`, `640×480 -> 366×360` across `420f`, `422f`, `BGRA` into destination `IOSurface`s pre-poisoned with alternating `[255,0,255,255]` / `[0,255,0,255]`): **`0` bad pixels**.
2. **Remaining issue reported by user on `cd81l-perf-w24`**:
   - **`相册中缩略图的问题仍然存在，双击点开原图正常显示`**: Album / library grid thumbnails in `Photos.app` still exhibit rendering failure, whereas double-clicking to open the original photo displays cleanly.

---

## 2. Root-Cause Localization & Evidence Chain (`Photos.app` Grid vs 1-Up View)

### 2.1 Why 1-Up Original View Works While Album Grid Thumbnails Fail

`Photos.app` uses two completely separate rendering stacks:

```mermaid
flowchart TD
    A["Photos.app"] --> B["Double-Click 1-Up Viewer (Clean on cd81l)"]
    A --> C["Album / Library Thumbnail Grid (Tungsten.framework / PXGView)"]
    B --> B1["Original HEIF / JPEG -> VideoToolbox GPU VTMTSComputeFunction"]
    B1 --> B2["Neutrino / CoreImage Render (03952fbcc26f / 6e6d67d8622c / f8bb1e2e7e39.nmir3)"]
    C --> C1["Zoomed-Out / Fast Scroll Derivatives: 4532.ithmb / 4133 / 3356 (BC7, mtlFmt=152)"]
    C --> C2["360px Derivative: 5005_c.jpeg -> PHFigDecoder (sForceBGRA=1) -> PXGMetalTextureConverter"]
    C1 --> D["PXGMetalTextureAtlas (4080x240, pixelFormat=152 BC7_RGBAUnorm)"]
    D --> E["NativeMetal-integration lacks BC1-BC7 -> newTextureWithDescriptor: returns nil"]
    E --> F["Atlas still returns non-nil PXGMetalTextureAtlas with _texture == nil & isOpaque == YES"]
    F --> G["addSprite drops fastCopyBytes & sets texSize=(0,0); PXGMetalRenderer draws nil texture -> broken/black cells"]
```

### 2.2 Unified Log Forensics (`16:09..16:29 PST` across Full `cd81l` Boot)

Queried `/usr/bin/log show` across `org.unixnu.nativemetal`, `com.apple.photos*`, `com.apple.Tungsten*`, `photolibraryd`, `mediaanalysisd`, and `VTDecoderXPCService`:

1. **Zero PM4 emit errors, zero `MTLCommandBuffer` execution errors (`status=5`), and zero errors in `photolibraryd` / `mediaanalysisd` / `VTDecoderXPCService`**.
2. In **both** `Photos[969]` (`16:11:33.817`) and `Photos[1163]` (`16:27:10.879`), the **only** `NativeMetal` driver error is:
   ```text
   Photos[1163:448d] [org.unixnu.nativemetal:driver] nmv2-err #0: newTextureWithDescriptor: -> nil (unmapped_fmt rc=0 mtlFmt=152 nmFmt=0 type=2 4080x240 mips=1 arr=1 samp=1 storage=1 usage=0x1)
   ```
   - `mtlFmt=152` is `MTLPixelFormatBC7_RGBAUnorm`.
   - `nm_v2_note_error_once` deduplicates per callsite, so `#0` represents every `BC7` atlas allocation attempt in the process.
3. `0.831 s` later (`16:27:11.710`):
   ```text
   Photos[1163:43f3] [com.apple.photos.backend:ImageManager] [RM] PHFigDecoder - Forcing BGRA for applicable image requests.
   ```
   - Disassembly of `___figDecodeOptionsFromContext_block_invoke` in `Photos.framework` shows it probes a `128×128` `MTLPixelFormatRG8Unorm (30)` descriptor across `MTLCopyAllDevices()` and sets `sForceBGRA = 1` when linear row-bytes alignment is non-zero, steering `PHFigDecoder` JPEG/HEIF decodes (`5005_c.jpeg`) to `BGRA8Unorm` `IOSurface`s.

### 2.3 Privacy-Preserving Library & Disk Cache Audit (Ruling Out Cached Bad Thumbnails)

Without reading any personal image pixels, filenames, or asset UUIDs:

1. **`thumbnailConfiguration` (`499` B plist) & `PLImageFormat` table**:
   - `PLThumbnailManagerVersionKey = 31`
   - `PLThumbnailManagerThumbnailFormatKey = 5005`
   - `PLThumbnailManagerThumbnailFormatsKey = [5005, 4532, 4133, 3356]`:
     | `PLImageFormat` ID | Name | `metalPixelFormat` | `thumbnailKind` | Backing Storage |
     |---|---|---|---|---|
     | `5005` | `5005-AspectShort360` | `0` (JPEG) | `2` | `9,735` `5005_c.jpeg` files |
     | `4532` | `4532-AspectLong120_BC7` | `152` (`BC7_RGBAUnorm`) | `4` | `resources/derivatives/thumbs/4532.ithmb` (`144,049,152` B) |
     | `4133` | `4133-AspectLong64_BC7` | `152` (`BC7_RGBAUnorm`) | `4` | `.ithmb` (`BC7`) |
     | `3356` | `3356-Square32_BC7` | `152` (`BC7_RGBAUnorm`) | `4` | `.ithmb` (`BC7`) |
2. **Active open file descriptor in `Photos[1163]`**:
   - `lsof -p 1163` confirmed `Photos` holds `resources/derivatives/thumbs/4532.ithmb` (`144,049,152` B) open at `fd 20r`, and `Photos.sqlite` (`19,533` non-trashed assets) has valid `ZTHUMBNAILINDEX` rows indexing directly into `4532.ithmb`.
3. **48-hour `mtime` & header magic audit (rules out `cd81i`–`cd81k` disk cache poisoning)**:
   - `11,543 / 11,543` (`100%`) non-`.ithmb` files under `resources/derivatives/` have valid JPEG magic (`\xff\xd8\xff`).
   - `4532.ithmb` (`mtime = 2026-11-30 03:00:28 PST`) and `11,538 / 11,543` derivative JPEGs (`Nov 25–30`) predate `cd81`, and **rendered cleanly on `cd80c`/`cd80d` without modification** (only `1` derivative JPEG was written during `cd81i` and `4` during `cd81l` 1-up viewing). No thumbnail cache corruption occurred on disk.

### 2.4 `Tungsten.framework` Disassembly & Live Hardware Proof of Silent `nil` `BC7` Atlas Bug

Disassembled `Tungsten.framework` (`PXGMetalRenderer`, `PXGMetalTextureConverter`, `PXGMetalTextureAtlas`, `PXGPrivateMetalRenderContext`) and verified behavior in-process on `cd81l`:

1. **`-[PXGMetalRenderer _setupMetalIfNeeded]`**: instantiates `PXGPrivateMetalRenderContext` (`+[PXGMetalRenderContext privateContextWithDevice:commandQueue:]`).
2. **`-[PXGMetalTextureConverter createAtlasForTextureAtlasManager:]` -> `-[PXGMetalTextureAtlas initWithThumbnailSize:{240,240} pixelFormat:152 capacity:17 mipmapped:NO ...]`**:
   - On arm64 macOS, `Photos` / `Tungsten` **unconditionally** creates `4080×240` (`17 × 240×240`) `MTLPixelFormatBC7_RGBAUnorm (152)` atlases **without** checking `[device supportsBCTextureCompression]`.
   - When `[context newTextureWithDescriptor:]` returns `nil`, **`initWithThumbnailSize:...` does NOT fail or fall back**: it still returns a non-`nil` `PXGMetalTextureAtlas` instance with `atlas->_texture == nil` and `atlas.isOpaque == YES` (verified live on `cd81l`: `BC7 atlas: [id PXGMetalTextureAtlas] atlas.texture: [id nil] isOpaque: true`).
3. **`-[PXGMetalTextureAtlas addSpriteWithTextureRequestID:thumbnailData:size:bytesPerRow:contentsRect:]`**:
   - Queries `[nil width] = 0`, `[nil height] = 0`, writing `spriteTextureInfo.texSize = float2(0.0f, 0.0f)` (`1.0f / texSize = +Inf` -> `NaN` UVs in `PXG` `vertex_main`) and calling `fastCopyBytes:toTexture:nil` (silently dropping every `4532.ithmb` BC7 thumbnail upload).
4. **`-[PXGMetalRenderer _drawRenderTexture:forRenderPass:withCommandEncoder:]`**:
   - Keeps the `PXGMetalTextureAtlas` in the opaque render texture pass, binds `[commandEncoder setFragmentTexture:nil atIndex:0]` with `opaque = 1.0f`, and issues `drawPrimitives:3 vertexStart:0 vertexCount:54 instanceCount:N`, drawing opaque solid black `[0, 0, 0, 255]` (`bad=0` verified on `cd81l` hardware) / broken sprites for every `BC7`-backed thumbnail cell.
5. **Why `cd80c` / `cd80d` was clean vs `cd81b`–`cd81l`**:
   - Downstream `NativeMetal` (`cd80d` `d9c4841`) implemented full desktop `BC1–BC7` (`edda7c9`, `6623774`, and BC hunks of `7a50ab2`), whereas `NativeMetal-integration` held `BC1–BC7` back (`docs/superpowers/plans/2026-12-01-nm-upstream-local-progress.md:111`) solely to coordinate enum names with upstream `UniXNU/NativeMetal#19`.

### 2.5 Ruled-Out Secondary Paths in `Tungsten` (`5005_c.jpeg` BGRA, `IOSurface` Shadow, Mipmaps, `ir3` Shaders)

1. **`Tungsten` (`PXG`) `.nmir3` shader cache parity**:
   - Audited all 8 `Tungsten` VS/FS `.nmir3` entries in `~/Library/Containers/com.apple.Photos/Data/tmp/NativeAdrenoMetalV2-air-cache/`: every `cd81l` (`v19-a750r3`) binary differs from `cd80d` solely by the exact header metadata delta (`+7` B `"-a750r2"` + `+4` B `max_waves`), confirming identical `ir3` codegen.
2. **Live hardware `MTLRenderCommandEncoder` fragment sampling into `1808×1230` (`h % 4 == 2`) `BGRA` `IOSurface` target**:
   - Tested sampling from `360×360` `bpr=1440` (`NMV2IoSurfaceShadowRoot`), `260×348` `bpr=1088` (direct `import-ro`), and `194×348` `bpr=832` on `cd81l`: **`status=4`, `bad=0` across all three**.
3. **`PXGMetalTextureConverter` mipmap generation & multi-plane `IOSurface` import**:
   - Disassembled `PXGCreateMetalTexturesFromIOSurface`, `PXGCreateMetalTextureFromIOSurface`, `_createMetalTextureFromIOSurface`, `-[PXGMetalTextureConverter _generateMipmapsForMetalTexture:]`, and `-[PXGMetalRenderContext newMipmappedTextureFromTexture:]`, and audited `NativeMetal-integration` `NM_CMD_BLIT_GENERATE_MIPMAPS` (`emitter.cpp:4102-4230`) + `#510` per-plane `newTextureWithDescriptor:iosurface:plane:` (`NativeAdrenoMetalV2.mm:22198-22560`): linear A2D mipmap generation and per-plane 64B shadow backing are intact and logged zero errors.

---

## 3. Upstream Deduplication & Proposed Fix Plan (`cd81m-perf-w24` — Not Implemented Yet)

### 3.1 Upstream Deduplication (`CLAUDE.md`)

- Checked `UniXNU/NativeMetal` (`upstream/feat/a740-bringup` `87877ed`, `upstream/main` `77b135c`, and open PR `#19` `upstream/pr/19` + PRs `#20`–`#60`), `UniXNU/LLM-Docs` (`7c08b71`), and local downstream `NativeMetal/` (`d9c4841`: `edda7c9`, `6623774`, `7a50ab2`):
  - Upstream PR `#19` (`breezeczz`) defines the 14 desktop BC enum values (`130..135`, `140..143`, `150..153`) with Metal-matching names (`NM_FMT_BC1_RGBA = 130` .. `NM_FMT_BC7_RGBA_UNORM_SRGB = 153`, Rust `Bc1Rgba` .. `Bc7RgbaUnormSrgb`, `supportsBCTextureCompression = YES`), while local `edda7c9` + `6623774` + `7a50ab2` additionally carry hardware-verified Adreno 740 details (alpha-one swizzle on `BC1_RGB*`/`BC4*`/`BC6H*`, `compressed_raw_copy_format` 8B `RG32_UINT` / 16B `RGBA32_UINT` block-coordinate A2D & M2M blits, `TILED_6_3` + linear mip block layout in `ubwc_a740.cpp` & `metal-plan`, ObjC block `replaceRegion:`/`getBytes:`/`newLinearTextureWithDescriptor:`/`newTextureViewWithPixelFormat:`, and `resource_contract.schema` sync).
  - Combining PR `#19`'s exact enum names with local `edda7c9` + `6623774` + `7a50ab2` BC hunks avoids any merge conflict when `#19` lands upstream while restoring 100% of `cd80d`'s hardware-tested `BC1–BC7` pipeline.

### 3.2 File-by-File Implementation Plan in `NativeMetal-integration`

1. **`schema/` (`resource_contract.schema`, `schema/include/native_metal/resource_contract.h`, `schema/rust/src/resource.rs`, `schema/tests/schema_layout_test.cpp`)**:
   - Add all 14 desktop BC formats using PR `#19`'s canonical names and Metal raw values (`130..135`, `140..143`, `150..153`):
     - `NM_FMT_BC1_RGBA = 130`, `NM_FMT_BC1_RGBA_SRGB = 131`, `NM_FMT_BC2_RGBA = 132`, `NM_FMT_BC2_RGBA_SRGB = 133`, `NM_FMT_BC3_RGBA = 134`, `NM_FMT_BC3_RGBA_SRGB = 135`
     - `NM_FMT_BC4_R_UNORM = 140`, `NM_FMT_BC4_R_SNORM = 141`, `NM_FMT_BC5_RG_UNORM = 142`, `NM_FMT_BC5_RG_SNORM = 143`
     - `NM_FMT_BC6H_RGB_FLOAT = 150`, `NM_FMT_BC6H_RGBU_FLOAT = 151`, `NM_FMT_BC7_RGBA_UNORM = 152`, `NM_FMT_BC7_RGBA_UNORM_SRGB = 153`
   - Keep `resource_contract.schema`, C header, and Rust `PixelFormat` 100% synchronized (`verify_schemas.py` clean).
2. **`rust/` (`metal-plan/src/{lib.rs,layout.rs,batch_builder.rs}`, `backend-xnu-adreno/src/lib.rs`, `native-metal-v2-ffi/src/lib.rs`)**:
   - Map `MTLPixelFormat` `130..135`, `140..143`, `150..153` in `nm_v2_map_mtl_pixel_format`.
   - Implement 4×4 block geometry (`8 B` per block for `BC1*`/`BC4*`, `16 B` per block for `BC2*`/`BC3*`/`BC5*`/`BC6H*`/`BC7*`), `div_ceil(width, 4)` / `div_ceil(height, 4)` row pitch & slice size validation, `TILED_6_3` / linear selection (never `UBWC_4` on BC formats), and block-coordinate validation in `batch_builder.rs` (`copyFromBuffer:toTexture:`, `copyFromTexture:toBuffer:`, `copyFromTexture:toTexture:`).
3. **`cpp/pm4-a740/` (`src/{descriptors_a740.cpp,ubwc_a740.cpp,emitter.cpp}`, `tests/pm4_a740_test.cpp`)**:
   - `descriptors_a740.cpp`: map `BC1..BC7` to `FMT6_DXT1`, `FMT6_DXT3`, `FMT6_DXT5`, `FMT6_RGTC1_UNORM`/`SNORM`, `FMT6_RGTC2_UNORM`/`SNORM`, `FMT6_BC6H_SFLOAT`/`UFLOAT`, `FMT6_BC7_UNORM` (+ `A6XX_TEX_MEMOBJ_0_SRGB` on `*_SRGB`), block byte pitch (`8` / `16`), `SWIZ_W = A6XX_TEX_ONE` on non-alpha `BC4*` / `BC5*` / `BC6H*`, and texel `WIDTH`/`HEIGHT` with block-row `PITCH` matching Mesa `fd6_view.cc` / `fdl6_layout`.
   - `ubwc_a740.cpp`: compute 4×4 block `TILED_6_3` (`TILE6_3`) and linear mip layouts (`div_ceil(w, 4)`, `div_ceil(h, 4)`), rejecting `UBWC_4` on BC formats.
   - `emitter.cpp`: port `compressed_raw_copy_format` (Mesa `tu_clear_blit.cc:2273-2285` `copy_format`: reinterpret 8B blocks as `NM_FMT_RG32_UINT` and 16B blocks as `NM_FMT_RGBA32_UINT` in block coordinates `ceil(x/4), ceil(y/4)`) across buffer<->texture and texture<->texture blits; keep render-target / `BLIT_GENERATE_MIPMAPS` / clear honestly rejected on BC formats.
4. **`objc/NativeAdrenoMetalV2/` (`NativeMetalV2FFI.h`, `NativeAdrenoMetalV2.mm`, `tests/nmv2_objc_runtime_test.mm`)**:
   - Report `supportsBCTextureCompression = YES` / `isBCTextureCompressionSupported = YES` and `MTLTextureUsageShaderRead | MTLTextureUsagePixelFormatView` default usage on BC formats (`isCompressed = YES`, `compressionType = MTLTextureCompressionTypeLossy` or Metal desktop match).
   - Port `NMV2FormatBlockInfo` (`4×4`, `8B`/`16B`) across `newTextureWithDescriptor:` (supporting `storageMode = Managed (1)` used by `PXGMetalTextureAtlas` `4080×240` `BC7` + `replaceRegion:mipmapLevel:slice:withBytes:bytesPerRow:bytesPerImage:` + `synchronizeResource:`/`synchronizeTexture:slice:level:`), `getBytes:...`, `newLinearTextureWithDescriptor:...`, and sRGB <-> UNORM `newTextureViewWithPixelFormat:` (`130<->131`, `132<->133`, `134<->135`, `152<->153`).

### 3.3 Verification Gates (When Executed)

1. **Host gates**:
   - `python3 schema/tools/verify_schemas.py`
   - `CARGO_TARGET_DIR=<isolated> cargo test --workspace --exclude runner-tablet --exclude backend-linux-msm`
   - `pm4_a740_test` + `compiler_shim_test` (ASan/UBSan, adding `4080×240` `BC7_RGBA_UNORM` descriptor, `TILED_6_3`/linear layout, and `240×240` sprite slot A2D/M2M copy tests)
   - Real-Mesa `run_objc_tests.py` (adding `4080×240` `MTLPixelFormatBC7_RGBAUnorm (152)` `storageMode = MTLStorageModeManaged` creation + `17`-slot `240×240` `replaceRegion:` upload + fragment-shader sampling pixel check)
   - `arm64e-apple-macos27.0` `-O3 -fno-exceptions -Werror` check across modified C++/ObjC++ TU
2. **Hardware verification (`cd81m-perf-w24`, only after explicit user fastboot consent)**:
   - `/usr/bin/log show` on `org.unixnu.nativemetal` while opening and scrolling/zooming `Photos.app`: **`0` `mtlFmt=152` (`unmapped_fmt`) errors** and **`0` command buffer errors**.
   - User visual check in `Photos.app`: album/library thumbnail grid at all zoom levels (`4532.ithmb` `BC7` + `5005_c.jpeg` `BGRA`) and double-click 1-up original photo view both display cleanly; if any residual visual artifact were still observed at a specific zoom level, capture an explicit user-authorized `screencapture` crop to distinguish UI/layer paths immediately.

---

## 4. 实施记录（2026-12-02，Claude，用户指示“按照方案进行落地实施”）

### 4.1 核对方案中的事实（实施前）

- 集成分支 `local/integration-20261201` 干净，头部 `f7736e2`（agy 的 `11a1455`/`5aae69c`/`f7736e2` 叠在 `39f82ad` 之上）。
- 下游提交 `edda7c9`、`6623774`、`7a50ab2` 存在。重新拉取上游 PR #19（仍 open，`516d1c0`）核对枚举名：
  - 与方案一致：`NM_FMT_BC1_RGBA`…`NM_FMT_BC7_RGBA_UNORM_SRGB`，Rust `Bc1Rgba`…`Bc7RgbaUnormSrgb`，`supportsBCTextureCompression = YES`。
  - **一处更正**：151 在 #19 里叫 `NM_FMT_BC6H_RGB_UFLOAT`，不是方案里写的 `BC6H_RGBU_FLOAT`。
  - #19 **没有改** `schema/resource_contract.schema`，所以那里的键按头文件名去掉 `NM_FMT_` 前缀（`verify_schemas.py` 要求三处一致）。
- 下游 cd80d（相册网格正常）的 `supportsBCTextureCompression` 其实仍是 `NO`，只是允许创建 BC 纹理。这次按方案和 #19 报 `YES`。若上机发现别的应用因此改走 BC 路径出问题，退回 `NO` 不影响相册（相册不检查这个值）。

### 4.2 三个提交

1. `3df5b7c` **`feat(schema,rust)`**（移植 `edda7c9`）：
   - schema/C/Rust 的 BC 块与 #19 逐字节相同。
   - Rust 部分的冲突（下游无关代码混入）按集成分支保留，只手工打 BC 相关块：
     - backend 不给 BC 资源 GMEM/UBWC/scanout 标志；
     - FFI 映射 130–153，导出 `nm_v2_format_block_info`。
   - `resolve_atts` 在集成分支是 `Vec`，相应改写。
   - `cargo test`（`-D warnings`，独立 target 目录）全过，含两个 BC 新测试。
2. `97eb073` **`feat(pm4-a740)`**（移植 `6623774`）：
   - 描述符、块布局，以及 A2D/M2M 按块的原样拷贝（Turnip `copy_format`）。
   - `emitter.cpp` 的补丁按区间手工合入。git 自动按偏移打的几块落到了清屏 case 里，已作废重做。
   - 保留 4:2:2 的 `map_copy_pixel_format`。
   - 冲突合并里修了两处会出错的地方：`BGRG422` 丢了 `return true` 会落到 BC1；`main()` 混入 5 个不存在的下游测试调用和一个多余的 `}`。
   - `pm4_a740_test` ASan/UBSan 全过；arm64e `-O3 -fno-exceptions -Werror` 编译 `emitter`/`descriptors`/`ubwc` 通过。
3. `16c84c0` **`feat(objc)`**（`7a50ab2` 的 BC 部分）：
   - 下游的 ObjC 块依赖集成分支没有的分配池、锁和日志函数，3-way 合并会带进整段下游函数，**所以没有照搬**，而是在集成分支自己的代码上按同样的块几何改写。
   - 改动点：
     - `replaceRegion:`/`getBytes:`；
     - 线性、buffer 背衬和 heap 纹理的块行分配（heap 尺寸查询与放置保持一致）；
     - buffer↔texture 与线性 texture↔texture 拷贝的块对齐校验和字节计算（GPU blit 仍传像素坐标，由 batch builder 和 emitter 换算）；
     - 视图格式要求块几何一致；压缩格式不生成 mipmap；`supportsBCTextureCompression = YES`。
   - 走 IOSurface 影子或分块暂存的拷贝路径对 BC 如实拒绝。
   - 新主机测试 `test_bc1_to_bc7_textures_uploads_and_blits` 覆盖：
     - 14 种格式创建；
     - 相册的 4080×240 BC7 图集在 Shared/Managed 两种存储下整幅与 240×240 槽位往返；
     - BC7 sRGB 视图、BC1 非 4 倍数 mip 链、非块边界写入被忽略；
     - GPU 与非对齐 CPU 的 B2T/T2T/T2B（含子矩形）；
     - heap 尺寸。
   - 在旧 `.mm` 上它失败（只把能力改成 YES 后，失败点正是图集往返 `memcmp`），新代码通过。
   - `run_objc_tests.py` 29 项全过。

### 4.3 镜像

- `cd81m-perf-w24`：集成分支 `16c84c0`，内核、种子、五项参数同 cd81l。构建结果见 HANDOFF。
- 构建脚本移进工作区：`scripts/build-nm-image.sh`（原在会话临时目录）。
- 上机验收按 §3.3 第 2 条：统一日志 `mtlFmt=152` 拒绝为 0；用户目视相册网格各缩放级别与双击原图。

### 4.4 上机结果与追加修复（2026-12-02）

- cd81m 上机：BC 能力、创建、图集往返、采样、行距都与 Apple GPU 一致，`mtlFmt=152` 拒绝为 0。但相册网格只部分恢复。
- 原因：从下游原样移植的块对齐规则要求区域尺寸是 4 的倍数，或者到达纹理边缘。Apple 驱动只要求原点在块边界，尺寸按覆盖到的块向上取整。相册 4532（`AspectLong120_BC7`）的缩略图尺寸随照片比例变化，所以大多数被拒。
  - 对照：`scripts/nm-ca-harness/bc_partial_region.js`，本机 11040/11040，平板 0/11040，blit 的命令缓冲出错。
- 修复：集成分支 `900c1a7`；镜像 `cd81n-perf-w24`。
