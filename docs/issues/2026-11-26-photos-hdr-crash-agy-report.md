# 附录：4carbon 对照片崩溃的分析报告原文

> 来源：`agy`（`gemini-4-carbon-high`）2026-11-26，在只含脱敏证据摘要（附在文末）和 `AdrenoMetal`（`9a002b7`）、metal2vulkan（`87a869f`）源码的分析仓库里写成，未改动。路径 `src/AdrenoMetal/...` 对应 `UniXNU/drivers/AdrenoMetal/...`，`src/metal2vulkan/...` 对应构建盘上的翻译器检出。Claude 核对过的结论见 `HANDOFF.md`"待解决的新增实机问题记录"第 13 条。

---

# 照片 App 大部分照片不显示与 `photolibraryd` 反复崩溃根因分析报告

## 0. 核心结论摘要

1. **现象切分（为什么少部分照片能显示、大部分不显示且反复崩溃）**：
   - 从崩溃调用栈 `EVIDENCE.md:11-23` 可知，崩溃发生在 `ImageIO` 读取 HEIF 图像并执行 **HDR 增益图（Gain Map / FlexGTC）合成** 的 GPU 路径：`HEIFReadPlugin::createFlexGTCInfo` -> `HEIFReadPlugin::createSurfaceWithGainMapApplied` -> `IIOApplyHDRGainMap` -> `-[HDRImageConverter_Metal encodeInputImage:transform:toBuffer:offset:withArgumentEncoder:computeEncoder:index:textures:]`。
   - **推断**：现代 iPhone / iPad 默认拍摄的 HEIC 照片普遍附带 HDR Gain Map（自适应 HDR / FlexGTC 元数据），解码或更新色彩空间时会进入 `HDRImageConverter_Metal`；而不带 HDR Gain Map 的普通 SDR 资源（如截图、PNG、普通 JPEG、早期无增益图照片）不会进入 `HDRImageConverter_Metal`，因此 `EVIDENCE.md:5,24` 中出现“619 次无错（少部分能显示）、3446 次失败且 `photolibraryd` 10 分钟崩溃 6 次”的分化现象。
2. **最核心根因（可能性第 1）**：
   - **能力宣称与前端实现失配 + 未实现选择器被静默回答 `nil`**：
     - `metal2vulkan-runtime` 与 `AdrenoMetal` 向系统宣称 `argumentBuffersSupport = MTLArgumentBuffersTier2 (1)`（`src/metal2vulkan/crates/metal2vulkan-runtime/src/device.rs:904-906`、`src/AdrenoMetal/bridge/NativeMetalCapabilities.rs:94`、`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5316`），且計算管线编译能够成功，使 `ImageIO` 选择并完成了 `HDRImageConverter_Metal` 初始化。
     - 然而，`AdrenoMetal` 前端和 `metal2vulkan-runtime` **完全没有实现 `MTLArgumentEncoder` 协议及其全部创建方法**（`src/metal2vulkan/docs/METAL-COVERAGE.md:53,985-1016,1459,1878-1879` 全部标为 `missing`），同时 `NBTexture` / `NBSampler` 也**未桥接实现 `-gpuResourceID`**（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1387-1491,2007-2028`）。
     - 更关键的是，`NBObject`（`NBFunction`、`NBTexture` 等的基类）安装了 `missingSignature` + `answerMissing` 兜底转发（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:942-961,1056-1060`），未实现的选择器**不会抛出异常，而是静默把返回值清零（返回 `nil` / `NULL` / `0`）**。
   - **触发 `0x0000000000000020`（`nil + 0x20`）的机制（推断）**：
     - 在 arm64 Objective-C ABI 下，向 `nil` 发送消息 `objc_msgSend(nil, ...)` 只会返回 `0`，**绝不会**在 `0x20` 处触发 `SIGSEGV`；崩溃在栈顶 `ImageIO -[HDRImageConverter_Metal encodeInputImage:...]` 内部发生 `KERN_INVALID_ADDRESS at 0x0000000000000020`（`EVIDENCE.md:8,12`），必然是对 `NULL` 指针执行了偏移 `+0x20` 的直接内存读写。
     - 当 `-[NBFunction newArgumentEncoderWithBufferIndex:]` 静默返回 `nil` 后，传入 `encodeInputImage:...` 的 `argumentEncoder` 为 `nil`；方法内调用 `[argumentEncoder constantDataAtIndex:...]` 获取参数缓冲区内联常量结构体指针时返回 `NULL (0x0)`，随后代码直接向该常量结构体指针偏移 `+0x20` 写入变换矩阵（`transform`）或色彩参数（或读取为 `nil` 的反射/辅助对象偏移 `+0x20` 处的成员变量），立即触发 `NULL + 0x20` 崩溃。
3. **次要/叠加候选根因（可能性第 2）**：
   - `encodeInputImage:...`（或其上游构造的输入图像包装对象）对 HDR / GainMap `IOSurface` 调用 `-[MTLDevice newTextureWithDescriptor:iosurface:plane:]` 时，若命中未实现的 HDR 像素格式（如 `RGB10A8_2P`、`YCBCR10_420_2P_PQ`/`_HLG`/`_XR`、`RGB10A2Unorm_PQ`/`_HLG`，见 `src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:767-808,883,935-988`）、或 `MTLTextureDescriptor.rotation != 0`（`src/AdrenoMetal/bridge/NativeMetalTexture.rs:73-75`）、或非 `'b3a8'` 平面 `bytesPerRow == 0`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4856-4859`），同样会返回 `nil`；若内部对象未判空而直接读取偏移 `+0x20` 的 C++/ObjC 成员变量，也会触发同类崩溃。但即便所有纹理创建均成功，只要走到 `withArgumentEncoder:` 编码步骤，缺失的 `MTLArgumentEncoder` 仍会 100% 阻断该路径。
   - **已证伪项**：`EVIDENCE.md:3` 提到的“两个 IOSurface 行对齐选择器回答 16 字节（runtime 线性对齐仍为 64）”**不会**导致 `newTextureWithDescriptor:iosurface:plane:` 返回 `nil`——`metal2vulkan-runtime` 对不满足 64 字节线性行距的缓冲纹理会自动降级为 `Form::Copied` 影子拷贝纹理（`src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:1602-1616,1709-1716`）。
4. **修复成本评估**：
   - 底层最复杂的布局计算（`ArgumentBufferLayout::from_descriptors`、`Function::argument_buffer_layout`）和 64 位句柄生成（`Texture::gpu_resource_id`、`SamplerState::gpu_resource_id`）**在 `src/metal2vulkan` 中已经全部实现完毕**（`src/metal2vulkan/crates/metal2vulkan/src/bind/argument_buffer.rs:277,587`、`src/metal2vulkan/crates/metal2vulkan/src/library/function.rs:523`、`src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:4945`、`src/metal2vulkan/crates/metal2vulkan-runtime/src/sampler.rs:525`）。
   - **甚至无需修改 `src/metal2vulkan`**，只需在 `src/AdrenoMetal` 桥接层暴露 C 接口并在 `NativeBridgeMetalFrontend.mm` 补齐一个纯主机内存写入的 `NBArgumentEncoder` 类与 `-gpuResourceID`，即可走通 GPU 路径；若需先行紧急止血，也可在 `ImageIO` 加载 Metal 库或计算管线阶段显式返回 `nil` 让 `HDRImageConverter` 干净退回 CPU 路径。

---

## 1. `HDRImageConverter_Metal` 该步骤涉及的 Metal API（区分“有依据”与“推断”）

### 1.1 有明确事实依据的部分

1. **崩溃栈选择器签名直接揭示的调用契约**（依据：`EVIDENCE.md:12-19`）：
   - 栈顶方法名为：
     `-[HDRImageConverter_Metal encodeInputImage:transform:toBuffer:offset:withArgumentEncoder:computeEncoder:index:textures:]`
   - 上层调用方为：
     `-[HDRImageConverter_Metal convertImage:transform:toImage:transform:]` 或 `-[HDRImageConverter_Metal convertImage:transform:gainMap:transform:toImage:transform:]`
   - 更上层为：
     `HEIFReadPlugin::createFlexGTCInfo` -> `HEIFReadPlugin::copyIOSurfaceImp` -> `HEIFReadPlugin::createSurfaceWithGainMapApplied(CMPhotoDecompressionContainer*, CMPhotoDecompressionSession*, shared_ptr<GlobalHEIFInfo>, __IOSurface*)` -> `IIOApplyHDRGainMap`。
   - 这直接证实：
     - 输入/输出底层载体是 `CMPhoto` 解压得到的 `__IOSurface*`（含主图与可选的 `gainMap` 双输入）；
     - 转换采用 **Metal Compute**（参数含 `computeEncoder:`，即 `id<MTLComputeCommandEncoder>`）；
     - 参数传递采用 **Argument Buffer + `MTLArgumentEncoder`**（参数含 `toBuffer:` 即 `id<MTLBuffer>`、`offset:`、`withArgumentEncoder:` 即 `id<MTLArgumentEncoder>`、`index:`，以及收集间接引用纹理的容器 `textures:`）。

2. **Apple 公开 Metal / IOSurface 头文件与本仓库探针证实的标准 API 组合**（依据：Apple `<Metal/*.h>` 公开协议、`src/metal2vulkan/docs/METAL-COVERAGE.md`、`src/metal2vulkan/docs/RESOURCE-ID.md`、`src/metal2vulkan/crates/metal2vulkan-conformance/probes/argument_descriptor_types.m:1-178`）：
   - **能力判定**：
     - `-[MTLDevice argumentBuffersSupport]`（返回 `MTLArgumentBuffersTier1 = 0` 或 `MTLArgumentBuffersTier2 = 1`，见 `src/metal2vulkan/crates/metal2vulkan/src/metal/generated.rs:7-10`）；
     - `-[MTLDevice supportsFamily:]`（查询 `MTLGPUFamilyApple*` / `MTLGPUFamilyMac2`）。
   - **参数编码器（`MTLArgumentEncoder`）生命周期与编码**：
     - 创建路径 A（从内核函数反射创建）：`-[MTLFunction newArgumentEncoderWithBufferIndex:]` 或 `-[MTLFunction newArgumentEncoderWithBufferIndex:reflection:]`（`src/metal2vulkan/docs/METAL-COVERAGE.md:1878-1879`）；
     - 创建路径 B（从显式描述符数组创建）：`-[MTLDevice newArgumentEncoderWithArguments:]`（元素为 `MTLArgumentDescriptor`，见 `src/metal2vulkan/crates/metal2vulkan-conformance/probes/argument_descriptor_types.m:31-65`、`src/metal2vulkan/docs/METAL-COVERAGE.md:1459`）；
     - 缓冲区分配与绑定：`-[MTLArgumentEncoder encodedLength]`、`-[MTLArgumentEncoder alignment]`、`-[MTLDevice newBufferWithLength:options:]`、`-[MTLArgumentEncoder setArgumentBuffer:offset:]`（或 `setArgumentBuffer:startOffset:arrayElement:`）（`src/metal2vulkan/docs/METAL-COVERAGE.md:985-1016`）；
     - 写入资源与内联常量：`-[MTLArgumentEncoder setTexture:atIndex:]`（或 `setTextures:withRange:`）、`-[MTLArgumentEncoder setBuffer:offset:atIndex:]`、`-[MTLArgumentEncoder setSamplerState:atIndex:]`、`-[MTLArgumentEncoder constantDataAtIndex:]`（返回 `void *` 供 CPU 直接写入标量/向量/矩阵，如签名中的 `transform:`）；
     - Tier 2 直接句柄属性（若框架混用或由系统基类编码器读取）：`-[MTLTexture gpuResourceID]`、`-[MTLSamplerState gpuResourceID]`、`-[MTLBuffer gpuAddress]`（`src/metal2vulkan/docs/RESOURCE-ID.md:13-53`）。
   - **从 `IOSurface` 创建输入/输出纹理**：
     - `-[MTLDevice newTextureWithDescriptor:iosurface:plane:]`（`src/metal2vulkan/docs/METAL-COVERAGE.md:1422`）；
     - 行对齐查询 SPI：`-[MTLDevice iosurfaceTextureAlignmentBytes]` / `-[MTLDevice iosurfaceReadOnlyTextureAlignmentBytes]`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4673-4674`）。
   - **计算管线与间接资源驻留声明**：
     - `newLibraryWithFile:error:` / `newLibraryWithURL:error:` / `newLibraryWithData:error:`、`newFunctionWithName:` / `newFunctionWithName:constantValues:error:`、`newComputePipelineStateWithFunction:error:`（或 `newComputePipelineStateWithDescriptor:options:reflection:error:`）；
     - `-[MTLComputeCommandEncoder setComputePipelineState:]`、`-[MTLComputeCommandEncoder setBuffer:offset:atIndex:]`；
     - **Metal 规范强制要求**：通过 Argument Buffer 间接访问的纹理不会因 `setTexture:atIndex:`（调在 `MTLArgumentEncoder` 上而非 `MTLComputeCommandEncoder` 上）自动驻留，编码器必须调用 `-[MTLComputeCommandEncoder useResource:usage:]` 或 `-[MTLComputeCommandEncoder useResources:count:usage:]`（`MTLResourceUsageRead` / `MTLResourceUsageWrite`）声明驻留——这与方法签名末尾的 `textures:` 收集参数完全吻合（`src/metal2vulkan/docs/METAL-COVERAGE.md:1319,1369`）。

3. **HEIF + HDR Gain Map 在 Apple 图形栈中的常见像素格式**（依据：`<CoreVideo/CVPixelBuffer.h>` 公开定义及本仓库实测文档 `src/metal2vulkan/crates/metal2vulkan/src/bind/ycbcr_convert.rs:3-56`、`src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:301-395,739-809`）：
   - **主图 `IOSurface` FourCC**：
     - 8-bit HEIF：`'420f'`（Full-range 8-bit 4:2:0 双平面）、`'420v'`（Video-range 8-bit 4:2:0 双平面）；
     - 10-bit HEIF / HDR：`'x420'` / `'xf20'`（10-bit 4:2:0 双平面，每分量占 16-bit 高 10 位）、`'p420'` / `'pf20'`（紧凑打包 10-bit 双平面）、`'b3a8'`（10-bit RGB + 8-bit Alpha 双平面，见 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1517-1531`）；
   - **Gain Map（增益图）`IOSurface` FourCC**：通常为单通道 8-bit `'L008'`（单平面亮度）或 8-bit `'420f'`；
   - **合成输出 `IOSurface` FourCC**：HDR 线性/扩展范围半精度浮点 `'RGhA'`（对应 `MTLPixelFormatRGBA16Float = 115`），或 10-bit 扩展范围 `'w30r'` / `'b3a8'` / `'x420'`；
   - **对应的 `MTLPixelFormat` 视图方式**（两种常见模式）：
     - **按平面拆分（Per-plane 视图）**：8-bit 平面 0 用 `R8Unorm (10)`、平面 1 用 `RG8Unorm (30)`；10-bit `'x420'`/`'xf20'` 平面 0 用 `R16Unorm (20)` 或 `R10Unorm_X6 (576)`，平面 1 用 `RG16Unorm (60)` 或 `RG10Unorm_X12 (578)`；然后在 Compute Shader 内用颜色矩阵转为 RGB；
     - **双平面联合 YCbCr 视图（`plane: 0`）**：`MTLPixelFormatYCBCR8_420_2P (500)`、`MTLPixelFormatYCBCR10_420_2P (505)` 或其 `_sRGB` / `_PACKED` / `_PQ` / `_HLG` / `_XR` 变体（`src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:739-809`）；
     - **HDR 中间/输出纹理格式**：`MTLPixelFormatRGBA16Float (115)`、`MTLPixelFormatRGB10A2Unorm (90)` / `BGR10A2Unorm (94)`、`MTLPixelFormatBGR10_XR (554)` / `BGRA10_XR (552)`。

### 1.2 属于“推断”的部分（因 `ImageIO` 闭源且本仓库无其二进制）

- **推断 1**：`HDRImageConverter_Metal` 创建 `MTLArgumentEncoder` 时，究竟调用 `-[MTLFunction newArgumentEncoderWithBufferIndex:]` 还是 `-[MTLDevice newArgumentEncoderWithArguments:]` 属于**推断**（Apple 自家框架在已知内核签名时极常直接调用 `[kernelFunction newArgumentEncoderWithBufferIndex:]`，也有部分框架自建 `NSArray<MTLArgumentDescriptor *> *` 调 `[device newArgumentEncoderWithArguments:]`；第 5 节探针两路都会覆盖）。
- **推断 2**：`encodeInputImage:transform:toBuffer:offset:withArgumentEncoder:computeEncoder:index:textures:` 内部对输入 `IOSurface` 究竟采用“按平面拆分单平面格式（`R8Unorm`/`RG8Unorm`、`R16Unorm`/`RG16Unorm`）”还是“双平面 YCbCr 格式（`500`/`505` 等）”属于**推断**（因为签名里有复数形式的 `textures:` 数组，每次编码一张双平面输入图极可能拆成 Luma / Chroma 两张纹理追加进 `textures:`，并通过 `[argumentEncoder constantDataAtIndex:]` 写入 `transform` 矩阵、通道数和 YCbCr 转换矩阵参数）。
- **推断 3**：偏移 `+0x20` 对应 `ImageIO` 内部哪个具体 C 结构体字段或 ObjC 实例变量（ivar），在未在实机用 `lldb` 反汇编 `ImageIO` 该函数指令前属于**推断**。

---

## 2. `AdrenoMetal` + `metal2vulkan` 中各相关 API 返回 `nil`、拒绝或返回不完整对象的精确条件

在逐项列出前，必须指出 **`AdrenoMetal` 前端的一个全局行为特征**：
- 所有非 Device 的 Metal 前端包装类（`NBBuffer`、`NBTexture`、`NBSampler`、`NBLibrary`、`NBFunction`、`NBEncoder` 等）均继承自 `NBObject`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:963,1077,1086,1617,1625,2007,2523`）。
- `NBObject` 重写了 `-methodSignatureForSelector:` 与 `-forwardInvocation:`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:942-961,1056-1060`）；`NativeBridgeMetalDevice` 同样安装了这对方法（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4715-4719`），且在 macOS 上通过 `IOGPUMetalDeviceShim.h` 将 `IOGPUMetalDevice` 存在但未实现的实例选择器动态解析为空桩 `stub` 返回 `0`（`src/AdrenoMetal/IOGPUMetalDeviceShim.h:64-72,237`）。
- **后果**：调用任何未实现的 Metal 选择器时，**不会抛出 `NSInvalidArgumentException`（`doesNotRecognizeSelector:`）**，而是由 `missingSignature` 伪造 `"@@:@"` / `"@@:"` 签名，再由 `answerMissing` 打一条一次性日志并将返回缓冲区清零——**对象返回 `nil`、指针返回 `NULL`、整数/结构体返回 `0`**（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:945-961`）。

### 2.1 设备能力宣称（诱使上层走 Tier 2 Argument Buffer 路径）

| API / 选择器 | 当前行为与返回值 | 精确位置（`文件:行号`） |
|---|---|---|
| `-[MTLDevice argumentBuffersSupport]` | **始终返回 `1`（`MTLArgumentBuffersTier2`）** | `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5316,5325` -> `src/AdrenoMetal/bridge/NativeMetalObjects.rs:714` -> `src/AdrenoMetal/bridge/NativeMetalCapabilities.rs:94` -> `src/metal2vulkan/crates/metal2vulkan-runtime/src/device.rs:904-906` |
| `-[MTLDevice readWriteTextureSupport]` | **始终返回 `2`（`MTLReadWriteTextureTier2`）** | `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5315` -> `src/metal2vulkan/crates/metal2vulkan-runtime/src/device.rs:895-897` |
| `-[MTLDevice supportsFamily:]` | 对 `Apple1..Apple3`（`1001..1003`）、`Mac1..Mac2`（`3001..3002`）、`Common1..Common3` 返回 `YES` | `src/AdrenoMetal/bridge/NativeMetalCapabilities.rs:28,176-187` |
| `initLimits` / `initFeatureQueries` / `initGPUFamilySupport` | 覆写为空（仅 `fillBaseLimits` 填基础限额），父类 `_MTLDevice` 的 `indirectArgumentBufferCapabilities` 等私有硬件表保持全 0 | `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4699-4708` |

### 2.2 参数编码器 `MTLArgumentEncoder` 与 GPU 资源句柄 API

| API / 选择器 | 返回 `nil` / `NULL` / 不完整对象的条件 | 精确位置（`文件:行号`） |
|---|---|---|
| `-[MTLFunction newArgumentEncoderWithBufferIndex:]` | **100% 无条件返回 `nil`**。`NBFunction` 完全未实现该方法，落入 `NBObject` 的 `missingSignature` + `answerMissing` 清零返回 | `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:945-961,1056-1060,1668-1695`；覆盖表记录见 `src/metal2vulkan/docs/METAL-COVERAGE.md:53,1878` |
| `-[MTLFunction newArgumentEncoderWithBufferIndex:reflection:]` | **100% 无条件返回 `nil`**，且调用方传入的 `MTLAutoreleasedArgument *reflection` 指针不会被写入 | `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:945-961,1668-1695`；`src/metal2vulkan/docs/METAL-COVERAGE.md:1879` |
| `-[MTLDevice newArgumentEncoderWithArguments:]` | `AdrenoMetal` 未实现（`src/metal2vulkan/docs/METAL-COVERAGE.md:1459`）。因 `NativeBridgeMetalDevice` 动态继承自 Apple 的 `_MTLDevice`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5465`），调用落入父类 `_MTLDevice`：**推断**在无 `IOGPU` / 无硬件特性表（`NativeBridgeMetalFrontend.mm:4699-4708`）时 `_MTLDevice` 基类实现返回 `nil`（或即便返回基类半成品对象，其后续 `setTexture:` 等方法也因 `NBTexture` 非 Apple 内部纹理类且无 `gpuResourceID` 而失效） | `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4705-4719,5465`；`src/metal2vulkan/docs/METAL-COVERAGE.md:53,1459` |
| `MTLArgumentEncoder` 全部方法（`setArgumentBuffer:offset:`、`setTexture:atIndex:`、`setBuffer:offset:atIndex:`、`constantDataAtIndex:`、`encodedLength`、`alignment` 等共 19 项） | 整个协议在前端与运行时均**未实现**（无对应类）。当编码器为 `nil` 时，`set*` 消息为空操作，**`[nil constantDataAtIndex:idx]` 返回 `NULL (0x0)`**，`encodedLength` / `alignment` 返回 `0` | `src/metal2vulkan/docs/METAL-COVERAGE.md:53,985-1016` |
| `-[MTLTexture gpuResourceID]` | **100% 无条件返回 `{0}`（空句柄）**。底层 `metal2vulkan-runtime` 虽已实现 `Texture::gpu_resource_id`（`src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:4945-4947`），但 `NativeMetalObjects.h` 与 `NBTexture` 未桥接暴露，调用落入 `answerMissing` 返回 `0` | `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:945-961,1387-1491`；`src/AdrenoMetal/bridge/NativeMetalObjects.h:158-215`；`src/metal2vulkan/docs/RESOURCE-ID.md:45` |
| `-[MTLSamplerState gpuResourceID]` | **100% 无条件返回 `{0}`**。底层 `SamplerState::gpu_resource_id` 已实现（`src/metal2vulkan/crates/metal2vulkan-runtime/src/sampler.rs:525-527`），但 `NBSampler` 未桥接暴露 | `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:2007-2028` |
| `-[MTLBuffer gpuAddress]` | 已正常实现，返回 Vulkan BDA 64 位设备虚拟地址 | `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1129` |

### 2.3 从 `IOSurface` 创建纹理 `-[MTLDevice newTextureWithDescriptor:iosurface:plane:]`

入口位于 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4846-4866`，满足以下**任一条件**即返回 `nil`：

1. **空参数或平面下标越界（`refuseSurface(1, ...)`）**：
   - `surface == NULL`、`d == nil`；或非平面 `IOSurface`（`IOSurfaceGetPlaneCount == 0`）传入 `plane != 0`；或多平面 `IOSurface` 传入 `plane >= planes`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4849-4850`）。
2. **基址或页对齐不合法（`refuseSurface(2, ...)`）**：
   - `IOSurfaceGetBaseAddress(surface)` 为 `NULL` 或未按系统页大小对齐，或 `IOSurfaceGetAllocSize(surface) == 0`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4853-4854`）。
3. **平面 `bytesPerRow == 0`（`refuseSurface(3, ...)`）**：
   - `IOSurfaceGetBytesPerRowOfPlane(surface, plane) == 0`，且表面 FourCC 不是硬编码特判的 `'b3a8'`（`0x62336138`）时，直接拒绝返回 `nil`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1517-1531,4856-4859`）。若 `CMPhoto` 产出了其他带压缩元数据或无显式平面行距的 `IOSurface`，此处会返回 `nil`。
4. **主机外存导入失败（`refuseSurface(4, ...)`）**：
   - `surfaceBuffer` 调用 `nmb_buffer_new_no_copy_releasing` 通过 `VK_EXT_external_memory_host` 导入主机页失败时返回 `nil`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1190-1219,4861`）。
5. **纹理描述符存在非零旋转或非法形状**：
   - `textureDescriptor(d, &descriptor)` 调 `nmb_texture_descriptor_from_fields`：只要 **`d.rotation != 0`**（`MTLTextureDescriptor` 私有的图像旋转属性非 0），立即返回 `false` -> 返回 `nil`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1325-1339,1553,1566`、`src/AdrenoMetal/bridge/NativeMetalTexture.rs:73-75`）。
6. **双平面表面（`planes >= 2`）走 `textureOnSurface` -> `new_on_surface` 时的拒绝条件**（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1565-1578,4862` -> `src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:582-674`）：
   - **当 `d.pixelFormat` 为双平面 YCbCr 格式**（`ycbcr_format(pf).is_some()`）：
     - `plane != 0` 时直接返回 `nil`（`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:589-594`）；
     - 纹理不是 2D、单层、1 mip、1 sample，或 `usage` 含有 `SHADER_READ | RENDER_TARGET` 以外的标志（例如含 `SHADER_WRITE` 或 `PIXEL_FORMAT_VIEW`）时返回 `nil`（`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:595-617`）；
     - 平面行距/偏移越过 `IOSurface` 总分配字节时返回 `nil`（`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:552-579,628-643`）；
     - 双平面格式未建模（如 `_PQ` / `_HLG` / `_XR` / 12-bit，见 2.4 节）时返回 `nil`（`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:607-611,648`）。
   - **当 `d.pixelFormat` 为单平面格式**（如用 `R8Unorm`/`RG8Unorm` 或 `R16Unorm`/`RG16Unorm` 分别绑定 `plane:0` 和 `plane:1`），或单平面 `IOSurface`（`planes < 2`）走 `textureOnBuffer` -> `Buffer::new_texture`（`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:586-588` -> `src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:2193-2246`）：
     - `offset` 或 `bytes_per_row` 不是**单纹素字节数（`texel`）**的整数倍，或末行有效纹素越界时，以 `Refusal::BufferTextureLayout` 返回 `nil`（`src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:2215-2225`）。
7. **关于本机 16 字节 IOSurface 行对齐修改（`EVIDENCE.md:3`）的核查结论**：
   - `iosurfaceTextureAlignmentBytes` 与 `iosurfaceReadOnlyTextureAlignmentBytes` 回答 `16`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4673-4674`、`src/AdrenoMetal/bridge/NativeMetalCapabilities.rs:68-75`），而 Adreno Turnip 线性图像行距对齐为 `64`。
   - 当 `IOSurface` 的 `bytesPerRow` 是 16 的倍数但不是 64 的倍数时，`check_over` 会判定 `Err(OverCause::Pitch)`，但 `Texture::make_from` **不会返回 `nil`**，而是自动回退为 `Form::Copied`（在池化设备内存建立图像，并在每次命令缓冲区提交前后做拷贝同步，见 `src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:1602-1616,1643-1649,1709-1716` 及 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1579-1588`）。
   - 只有调用方显式调用缓冲区方法 `-[MTLBuffer newLinearTextureWithDescriptor:offset:bytesPerRow:bytesPerImage:]` 时，才会强制校验 64 字节线性对齐并在不满足时返回 `nil`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1607-1613`、`src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:2272-2318`）。

### 2.4 HDR 相关像素格式在 `metal2vulkan` 中的支持与拒绝边界

| 格式类别 | 具体 `MTLPixelFormat` | 当前行为（是否返回 `nil`） | 精确位置（`文件:行号`） |
|---|---|---|---|
| 标准浮点 / 归一化单平面格式 | `RGBA16Float (115)`、`R8Unorm (10)`、`RG8Unorm (30)`、`R16Unorm (20)`、`RG16Unorm (60)`、`RGB10A2Unorm (90)`、`BGR10A2Unorm (94)` | **正常支持**（含采样、存储写入及 Argument Buffer set-1 堆访问） | `src/metal2vulkan/crates/metal2vulkan/src/bind/heap.rs:95-142` |
| 10-bit 扩展范围 / 高位对齐单平面格式 | `BGR10_XR`、`BGRA10_XR`、`R10Unorm_X6 (576)`、`RG10Unorm_X12 (578)` | **支持创建与 Argument Buffer 采样**（列入 `ExtendedRange::HEAP_READ`，由整数纹理堆读取并在 shader 解码） | `src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:390-393,485-493`；`src/metal2vulkan/crates/metal2vulkan/src/bind/heap.rs:133-137,223-237` |
| 上述扩展范围格式的 `_sRGB` 变体 | `BGR10_XR_sRGB`、`BGRA10_XR_sRGB`、`R10Unorm_X6_sRGB (577)`、`RG10Unorm_X12_sRGB (579)` | 普通绑定可用，但**未列入 `ExtendedRange::HEAP_READ`**，在 Argument Buffer 浮点采样类中仅落入中性占位（读出值不完整） | `src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:480-493` |
| 已建模 8/10-bit 双平面 YCbCr | `YCBCR8_420_2P (500)`、`YCBCR10_420_2P (505)` 及其 `422`/`444`、`_sRGB`、`_PACKED`、`RGB8/10_*_2P` | 仅支持在双平面 `IOSurface` 的 `plane:0` 上创建（CPU 预转换进 `RGBA16Float` / `RGBA32Float` 纹理）；直接 `newTextureWithDescriptor:`（无 IOSurface）返回 `nil` | `src/metal2vulkan/crates/metal2vulkan/src/bind/ycbcr_convert.rs:129-149`；`src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:873-900`；`src/AdrenoMetal/bridge/NativeMetalYCbCr.rs:648-673` |
| **未建模 HDR 双平面 YCbCr** | `YCBCR10_420_2P_PQ`、`_HLG`、`_XR`（及其 `422`/`444`/`_PACKED`）和全部 `YCBCR12_*` | **100% 拒绝并返回 `nil`**（`YCbCrCodes::of` 返回 `None` -> `Repr::NotImplemented`） | `src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:767-808,875-884`；`src/metal2vulkan/crates/metal2vulkan/src/bind/ycbcr_convert.rs:131-138` |
| **未实现格式（`formats_named_not_held!`）** | `RGB10A8_2P` / `_sRGB` / `_PQ` / `_HLG`（`'b3a8'` 的双平面联合格式）、`BGRA10_Unorm` / `_sRGB` / `_HLG` / `_PQ`、`RGB16Float`、`RGB32Float` | **100% 拒绝并返回 `nil`** | `src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:918-961` |
| **仅限拷贝格式（`formats_held_for_copies!`）** | `RGB10A2Unorm_PQ` / `_HLG`、`BGR10A2Unorm_sRGB` / `_PQ`、`R10Unorm_X6_PQ` / `_HLG`、`R12Unorm_X4*`、`RG12Unorm_X8`、全部单平面 `YCBCR*_1P*` | 只要 `usage` 含 `ShaderRead` / `ShaderWrite` / `RenderTarget` 即**拒绝并返回 `nil`** | `src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:965-1010` |

### 2.5 计算管线创建与 `useResource:usage:`

1. **`newComputePipelineStateWithFunction:error:` / `newComputePipelineStateWithDescriptor:options:reflection:error:`**：
   - 前端实现位于 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5100-5235`，运行时位于 `src/metal2vulkan/crates/metal2vulkan-runtime/src/pipeline.rs:365-430,1580-1710`。
   - **关键点**：`metal2vulkan` 编译器本身**已经完整支持编译含 Argument Buffer 参数的 Compute Kernel**（将其降低为 Vulkan BDA + `set = 1` 无绑定描述符数组，见 `src/metal2vulkan/crates/metal2vulkan/src/bind/argument_buffer.rs:1-45` 与 `src/metal2vulkan/crates/metal2vulkan-runtime/src/device.rs:899-906`）。因此 `HDRImageConverter_Metal` 在初始化阶段创建 `MTLComputePipelineState` **大概率成功返回非空对象**，不会在此处提前报错退出！
   - 若请求管线反射（`options` 含 `MTLPipelineOptionArgumentInfo` / `BufferTypeInfo`），当着色器参数含未测量的反射形态时可能拒绝，但前端 `NativeBridgeMetalFrontend.mm` 对管线创建有完善处理；二进制管线归档 `newBinaryArchiveWithDescriptor:error:` 固定返回 `nil`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5065-5071`，与 `EVIDENCE.md:27` 日志一致），调用方会自动回退到从 `MTLLibrary` 即时编译。
2. **`-[MTLComputeCommandEncoder useResource:usage:]` / `useResources:count:usage:`**：
   - 实现位于 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:2557-2588` -> `src/metal2vulkan/crates/metal2vulkan-runtime/src/encoder.rs:584-621`。
   - 返回类型为 `void`。若传入 `nil` 资源，`holdIndirectResource:`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:2559-2561`）会调用 `[self.commandBuffer refuse:@"foreign or nil indirect resource"]` 将命令缓冲区标为拒绝（后续提交作废），**不会触发空指针解引用崩溃**。

---

## 3. 导致“取到空对象后读偏移 `0x20`”的根因可能性排序

> **前置硬件/ABI 事实**：在 arm64 macOS 上，Objective-C 消息发送 `objc_msgSend(receiver, selector, ...)` 的入口首先检查 `receiver == nil`（`x0 == 0`），若为空则立即将返回寄存器清零返回，**绝不会访问 `0x0000000000000020`**。崩溃报告显示异常地址精确为 `0x0000000000000020` 且栈顶位于 `ImageIO -[HDRImageConverter_Metal encodeInputImage:transform:toBuffer:offset:withArgumentEncoder:computeEncoder:index:textures:]` 内部（`EVIDENCE.md:8,12`），说明是 **`ImageIO` 自身机器码对某个值为 `0x0` 的指针执行了偏移 `+0x20` 的直接内存加载或存储**（如 C 结构体指针字段访问 `ptr->field_at_0x20`、数组偏移 `base + 0x20`，或直接访问为 `nil` 的 ObjC/C++ 对象实例在 `+0x20` 处的成员变量）。

### 第 1 名（可能性最高）：`MTLArgumentEncoder` 未实现并静默返回 `nil`，导致 `[argumentEncoder constantDataAtIndex:...]` 返回 `NULL (0x0)`（或关联反射/编码对象为空），写入 `transform` 等内联参数时解引用 `NULL + 0x20`

- **事实依据**：
  1. 栈顶方法签名显式包含 `withArgumentEncoder:`、`toBuffer:`、`offset:`、`index:`（`EVIDENCE.md:12`），100% 证明 `HDRImageConverter_Metal` 依赖 `MTLArgumentEncoder` 向 `toBuffer` 编码输入图像参数与 `transform`。
  2. 设备向 `ImageIO` 宣告了 `argumentBuffersSupport = MTLArgumentBuffersTier2`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5316`、`src/metal2vulkan/crates/metal2vulkan-runtime/src/device.rs:904-906`），且 `metal2vulkan` 能正常编译含 Argument Buffer 的 Compute Pipeline，导致 `HDRImageConverter_Metal` 通过了管线初始化检查，不会回退 CPU。
  3. `NBFunction` 未实现 `-newArgumentEncoderWithBufferIndex:` / `-newArgumentEncoderWithBufferIndex:reflection:`（`src/metal2vulkan/docs/METAL-COVERAGE.md:53,1878-1879`），被 `NBObject` 的 `missingSignature` + `answerMissing` **无报错静默返回 `nil`**（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:945-961,1056-1060`）；同时 `NBDeviceMethods` 也未实现 `-newArgumentEncoderWithArguments:`（`src/metal2vulkan/docs/METAL-COVERAGE.md:1459`），`NBTexture` 也未实现 `-gpuResourceID`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1387-1491`）。
  4. 这一缺口是**无条件 100% 必现**的：只要任何一张带 HDR Gain Map / FlexGTC 的 HEIF 照片进入 `HDRImageConverter_Metal`，就必然撞上空编码器，完美吻合 3446 次集中报错与 `photolibraryd` 持续同栈崩溃的现象（`EVIDENCE.md:7-24`）。
- **偏移 `+0x20` 形成的具体链路（推断）**：
  - **链路 1A（`constantDataAtIndex:` 返回 `NULL` 后写结构体字段，推断）**：
    调用方通过 `[kernelFunc newArgumentEncoderWithBufferIndex:...]` 拿到 `argumentEncoder = nil`（按 Metal 规范，只要函数与 buffer index 合法，该方法永不返回 `nil`，因此上层通常只校验带 `NSError **` 的 `newComputePipelineState...`，不校验 `argumentEncoder`）。进入 `encodeInputImage:transform:toBuffer:offset:withArgumentEncoder:...` 后：
    - `[argumentEncoder setArgumentBuffer:toBuffer offset:offset]` -> 对 `nil` 发消息，空操作；
    - `[argumentEncoder setTexture:tex atIndex:...]` -> 对 `nil` 发消息，空操作；
    - `void *constants = [argumentEncoder constantDataAtIndex:...]` -> 对 `nil` 发消息，**返回 `NULL (0x0)`**；
    - 随后方法将输入图像的尺寸/像素格式标志或 `transform`（例如 `simd_float3x3` 占 `0x30` 字节，第 3 列就在 `+0x20`；或结构体前 `0x20` 字节放尺寸/色彩参数、偏移 `+0x20` 放标量/矩阵首列，编译器指令调度先执行 `str ..., [x0, #0x20]`）直接写入 `(uint8_t *)constants + 0x20`，当场触发 `KERN_INVALID_ADDRESS at 0x0000000000000020`。
  - **链路 1B（反射对象或包装编码器对象为 `nil` 后直接读 `+0x20` ivar，推断）**：
    若 `HDRImageConverter_Metal` 调用 `newArgumentEncoderWithBufferIndex:reflection:`（`reflection` 输出指针未被写入而保持 `nil`），或用一个内部 ObjC/C++ 辅助对象持有反射布局，当直接用 `obj->_field` 读取偏移 `+0x20` 的成员变量时（64 位 ObjC 对象 `+0x0` 为 `isa`，第 4 个 8 字节槽位即 `+0x20`），同样触发读 `0x20` 崩溃。

### 第 2 名（次高可能）：`newTextureWithDescriptor:iosurface:plane:` 因不支持的 HDR 格式、`rotation != 0` 或特殊平面属性返回 `nil`，随后内部图像/纹理封装被直接访问 `+0x20`

- **事实依据**：
  1. `encodeInputImage:...` 处理来自 `HEIFReadPlugin::createSurfaceWithGainMapApplied` 的 HDR/HEIF `IOSurface`（`EVIDENCE.md:12,17`）。
  2. 如第 2.3–2.4 节所证，若 `ImageIO` 请求了 `RGB10A8_2P`（`'b3a8'` 双平面格式，`src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:935-938`）、`YCBCR10_420_2P_PQ` / `_HLG` / `_XR`（`src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:767-808,883`）、`RGB10A2Unorm_PQ` / `_HLG`（`src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:977-978`），或者在 `MTLTextureDescriptor` 上设置了非零 `rotation`（`src/AdrenoMetal/bridge/NativeMetalTexture.rs:73-75`），或者遇到非 `'b3a8'` 但 `IOSurfaceGetBytesPerRowOfPlane == 0` 的压缩平面（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4856-4859`），`newTextureWithDescriptor:iosurface:plane:` 都会返回 `nil`。
- **偏移 `+0x20` 形成的具体链路与排位理由（推断）**：
  - **推断**：若输入参数 `inputImage`（例如 `ImageIO` 内部的 `HDRImage` 对象）本身在纹理创建失败时返回了 `nil`，而 `convertImage:...` 未判空就将 `inputImage = nil` 传给 `encodeInputImage:inputImage ...`，后者若直接通过 `inputImage->_ivarAt0x20`（而非 getter 方法）读取图像变换/色彩空间成员，就会精确读 `0x0 + 0x20` 崩溃！（注：若仅仅是 `id<MTLTexture>` 为 `nil` 被塞进 `NSMutableArray *textures`，触发的会是 `-[__NSArrayM insertObject:atIndex:]` 的 `NSInvalidArgumentException` / `SIGABRT`，而非 `SIGSEGV at 0x20`）。
  - **排在第 2 名的原因**：第 2 名仅在命中特定未支持像素格式或 `rotation != 0` 时才发生；而第 1 名（`MTLArgumentEncoder` 完全未实现）对该函数是**无条件必现缺口**。两者也可能同时存在（修好第 1 名后若遇到特定格式还需补第 2 名，故第 5 节探针同时验证两者）。

### 第 3 名（较低可能）：参数缓冲区 `toBuffer` 创建失败为 `nil`，通过 `(uint8_t *)[toBuffer contents] + offset`（`offset == 0x20`）直接写内存

- **事实依据与推导**：
  - `newBufferWithLength:options:` 在 `length == 0` 时返回 `nil`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4808-4812`）。例如：若上层先查询 `[argumentEncoder encodedLength]`（因 `argumentEncoder == nil` 返回 `0`！），再用 `newBufferWithLength:0`（或极小长度）分配 `toBuffer` 得到 `nil`！
  - **推断**：当第二个输入图像（如 `gainMap`）以 `offset = 0x20` 调入 `encodeInputImage:... toBuffer:nil offset:0x20 ...` 时，若内部有 `(uint8_t *)[toBuffer contents] + offset` 的写路径，`[nil contents]` 返回 `0x0`，加上 `offset = 0x20` 恰好得到地址 `0x20`！（注：这也本质上是第 1 名 `MTLArgumentEncoder` 为 `nil` 的衍生连锁反应）。
  - 至于本机将 `iosurfaceTextureAlignmentBytes` 改为 `16`（`EVIDENCE.md:3`），如 2.3 节第 7 点核实，运行时会自动走 `Form::Copied` 影子拷贝（`src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:1709-1716`），不是返回 `nil` 的原因。

---

## 4. 修复方案

下面给出两套互补方案：**4.1 最小可行完整实现（根治，让 HDR Gain Map GPU 转换真正工作）** 与 **4.2 快速 CPU 退路方案（紧急止血，几行代码立即消除崩溃）**。

### 4.1 根治方案：在 `AdrenoMetal` 前端与桥接层补齐 `MTLArgumentEncoder` 与 `gpuResourceID`

#### 为什么实现成本极低（关键代码事实）
检查 `src/metal2vulkan` 可确认，最复杂的编译器分析与运行时资源表**已经全部就绪，甚至不需要改动 `src/metal2vulkan` 任何一行代码**：
1. **布局计算已就绪**：
   - 从 `MTLFunction` 提取参数缓冲区布局：`metal2vulkan::library::Function::argument_buffer_layout(index, constants, budget)` 已实现（`src/metal2vulkan/crates/metal2vulkan/src/library/function.rs:523-531`），且 `src/AdrenoMetal/bridge/NativeMetalLibrary.rs:48-52` 中的 `Function` 结构体已经直接持有 `self.descriptor.function` 与 `self.descriptor.constants`！
   - 从 `MTLArgumentDescriptor` 数组计算布局：`metal2vulkan::bind::ArgumentBufferLayout::from_descriptors` 已实现（`src/metal2vulkan/crates/metal2vulkan/src/bind/argument_buffer.rs:277-302`），提供了 `encoded_length()`、`alignment()`、`slot_offset(index)`、`nested_struct(index)`（`src/metal2vulkan/crates/metal2vulkan/src/bind/argument_buffer.rs:587-643`）。
2. **64 位资源句柄已就绪**：
   - `metal2vulkan_runtime::Texture::gpu_resource_id(&self) -> ResourceId` 已公开（`src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:4945-4947`）；
   - `metal2vulkan_runtime::SamplerState::gpu_resource_id(&self) -> ResourceId` 已公开（`src/metal2vulkan/crates/metal2vulkan-runtime/src/sampler.rs:525-527`）；
   - `NBBuffer` 的 `-gpuAddress` 已实现（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1129`）；
   - 且本机所有缓冲区均为 `HOST_CACHED | HOST_COHERENT`（`EVIDENCE.md:3`），`MTLArgumentEncoder` 只需按偏移向 `(uint8_t *)[buffer contents] + offset + slotOffset` 直接写入 8 字节 `uint64_t` 即可，着色器侧 `set = 1` 无绑定描述符堆与 BDA 会按完全一致的格式读取（`src/metal2vulkan/docs/RESOURCE-ID.md:13-53`）。

#### 具体修改位置与步骤

1. **暴露纹理与采样器的 `gpuResourceID`**：
   - **`src/AdrenoMetal/bridge/NativeMetalObjects.h`**：声明：
     ```c
     uint64_t nmb_texture_gpu_resource_id(const NmbTexture *texture);
     uint64_t nmb_sampler_gpu_resource_id(const NmbSampler *sampler);
     ```
   - **`src/AdrenoMetal/bridge/NativeMetalObjects.rs`**：调用 `texture.inner.gpu_resource_id().to_bits()` 与 `sampler.inner.gpu_resource_id().to_bits()` 返回 `u64`（空指针返回 `0`）。
   - **`src/AdrenoMetal/NativeBridgeMetalFrontend.mm`**：
     - 在 `NBTexture`（约 `1485` 行附近）增加：
       `- (MTLResourceID)gpuResourceID { return (MTLResourceID){ nmb_texture_gpu_resource_id(_handle) }; }`
     - 在 `NBSampler`（约 `2025` 行附近）增加：
       `- (MTLResourceID)gpuResourceID { return (MTLResourceID){ nmb_sampler_gpu_resource_id(_handle) }; }`

2. **暴露 `ArgumentBufferLayout` C 桥**：
   - **`src/AdrenoMetal/bridge/NativeMetalLibrary.rs`**：在 `Function` 上新增封装方法，调用 `self.descriptor.function.argument_buffer_layout(index, &self.descriptor.constants, &Budget::standard())` 返回 `ArgumentBufferLayout`。
   - **`src/AdrenoMetal/bridge/NativeMetalObjects.h` & `NativeMetalObjects.rs`**：新增不透明句柄 `NmbArgumentLayout` 及以下 C 函数：
     - `NmbArgumentLayout *nmb_function_argument_layout(const NmbFunction *fn, uint32_t buffer_index);`
     - `NmbArgumentLayout *nmb_argument_layout_from_descriptors(const NmbArgumentDescriptor *descs, size_t count);`（将 ObjC `MTLArgumentDescriptor` 的 `dataType`、`index`、`arrayLength`、`access`、`textureType`、`constantBlockAlignment` 转为 `metal2vulkan::bind::ArgumentDescriptor` 调用 `ArgumentBufferLayout::from_descriptors`）
     - `NmbArgumentLayout *nmb_argument_layout_nested(const NmbArgumentLayout *layout, uint32_t index);`
     - `uint64_t nmb_argument_layout_encoded_length(const NmbArgumentLayout *layout);`
     - `uint64_t nmb_argument_layout_alignment(const NmbArgumentLayout *layout);`
     - `bool nmb_argument_layout_slot_offset(const NmbArgumentLayout *layout, uint32_t index, uint64_t *out_offset);`
     - `void nmb_argument_layout_release(NmbArgumentLayout *layout);`

3. **在 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm` 实现 `NBArgumentEncoder : NBObject`**（遵循 `MTLArgumentEncoder` 协议）：
   - 成员变量：`NmbArgumentLayout *_layout`、`NBBuffer *_buffer`、`NSUInteger _offset`。
   - 核心实例方法：
     - `-encodedLength` / `-alignment`：转发 `nmb_argument_layout_encoded_length` / `alignment`（对齐至少为 `1`）。
     - `-setArgumentBuffer:(id<MTLBuffer>)buf offset:(NSUInteger)offset`：记录 `_buffer = (NBBuffer *)buf; _offset = offset;`。
     - `-setArgumentBuffer:(id<MTLBuffer>)buf startOffset:(NSUInteger)startOffset arrayElement:(NSUInteger)element`：记录 `_buffer = (NBBuffer *)buf; _offset = startOffset + element * [self encodedLength];`。
     - `-constantDataAtIndex:(NSUInteger)index`：查 `slot_offset(index)`；若 `_buffer` 非空且 `[ _buffer contents ]` 非空，返回 `(uint8_t *)[_buffer contents] + _offset + slotOffset`（否则返回 `nullptr`）。
     - `-setBuffer:(id<MTLBuffer>)buf offset:(NSUInteger)off atIndex:(NSUInteger)index`（及批量 `setBuffers:offsets:withRange:`）：计算 `uint64_t v = buf ? ([(NBBuffer *)buf gpuAddress] + off) : 0`，按 `memcpy` 写入 `(uint8_t *)[_buffer contents] + _offset + slotOffset`。
     - `-setTexture:(id<MTLTexture>)tex atIndex:(NSUInteger)index`（及批量 `setTextures:withRange:`）：计算 `uint64_t v = tex ? [(NBTexture *)tex gpuResourceID]._impl : 0`，写入对应槽位。
     - `-setSamplerState:(id<MTLSamplerState>)s atIndex:(NSUInteger)index`（及批量 `setSamplerStates:withRange:`）：计算 `uint64_t v = s ? [(NBSampler *)s gpuResourceID]._impl : 0`，写入对应槽位。
     - `-newArgumentEncoderForBufferAtIndex:(NSUInteger)index`：调 `nmb_argument_layout_nested` 包装子 `NBArgumentEncoder`。
   - 挂载创建入口：
     - 在 `NBFunction`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1668`）实现 `-newArgumentEncoderWithBufferIndex:` 与 `-newArgumentEncoderWithBufferIndex:reflection:`（若调用方传入非空 `reflection` 且暂不构造完整 `MTLBufferArgument` 对象，先置 `*reflection = nil` 并通过探针/日志确认 `ImageIO` 是否读取 `reflection`；若读取则利用 `Function::reflection` 填充）。
     - 在 `NBDeviceMethods`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4720`）实现 `-newArgumentEncoderWithArguments:`。

4. **按实机探针结果同步检查的纹理创建边界**：
   - 若探针或日志显示 `refuseSurface` 或 `texture over surface refused`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:1575,4850-4863`）：
     - 若因 `d.rotation != 0` 被拒（`src/AdrenoMetal/bridge/NativeMetalTexture.rs:73-75`），需确认该旋转是否已由上层 `transform:` 处理或补齐旋转采样；
     - 若因 `YCBCR10_420_2P_PQ` / `_HLG` / `_XR` 或 `'b3a8'` 的 `RGB10A8_2P` 被拒（`src/metal2vulkan/crates/metal2vulkan/src/metal/format/mod.rs:767-808,935-938`），可在 `ycbcr_convert.rs` / `format/mod.rs` 为对应格式增加传递函数转换。

### 4.2 快速止血方案：提供干净退路，让 `ImageIO` 退回 CPU 路径

如果希望在写完 `NBArgumentEncoder` 之前先行验证或紧急恢复照片 App 可用性，可以让 `ImageIO` 的 `HDRImageConverter` 走内置的 CPU 回退路径（注意栈第 13–14 行 `-[HDRImageConverter convertImage:toImage:]` 是抽象/分发层，`HDRImageConverter_Metal` 是其 Metal 加速实现，**推断**当 Metal 库或计算管线初始化返回 `nil` 时，`IIOApplyHDRGainMap` / `HDRImageConverter` 会回退到 CPU / vImage 路径）：

1. **误区警示：修改 `argumentBuffersSupport` 返回 `0` 不能阻止调用 `MTLArgumentEncoder`！**
   - 在 Metal 定义中，`0` 代表 `MTLArgumentBuffersTier1`（而非“不支持参数缓冲区”，见 `src/metal2vulkan/crates/metal2vulkan/src/metal/generated.rs:7-10`），而 `MTLArgumentEncoder` 恰恰就是 Tier 1 的标准 API。因此把 `argumentBuffersSupport` 改成 `0` 仍会让 `HDRImageConverter_Metal` 调用 `withArgumentEncoder:`。
2. **正确的回退拦截点**：
   - 在 `MTLArgumentEncoder` 未就绪期间，让**带错误返回、调用方必定判空的管线/库初始化入口**提前失败，而不是等管线建好后在 `newArgumentEncoder*` 里静默返回 `nil`：
   - **做法 1（通用且最符合运行时契约）**：若某个 `MTLFunction` 的 AIR 签名包含 Argument Buffer（可通过 `Function::argument_buffer_layout` 或 AIR 元数据判断），而前端尚未启用 `NBArgumentEncoder` 时，在 `newComputePipelineState...` 返回 `nil` 并填入 `NSError`；
   - **做法 2（最小局部规避，仅针对 `ImageIO`）**：在 `src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4891` 的 `-newLibraryWithFile:error:` / `-newLibraryWithURL:error:`（以及 `-newDefaultLibraryWithBundle:error:`）中，当路径匹配 `ImageIO.framework` 时暂时返回 `nil` 并填写 `NSError`（可通过环境变量开关控制，便于对比测试）。这样 `HDRImageConverter_Metal` 初始化在第一步即干净失败退出，绝不会进入 `encodeInputImage:...` 触发空指针解引用。

---

## 5. 验证方法

### 5.1 平板实机最小 ObjC 探针程序（`clang` 直接编译运行）

平板已有 Command Line Tools（`EVIDENCE.md:28`）。可在平板临时目录新建单文件 `hdr_metal_probe.m`（不修改仓库文件），一次性验证：**① 设备能力回答、② 两条 `MTLArgumentEncoder` 创建路径与 `constantDataAtIndex:` / `gpuResourceID`、③ 各 HDR / HEIF `IOSurface` 格式与非 64 字节对齐宽度的建纹理结果、④ 真实 HEIC 文件的 `ImageIO` HDR 增益图解码是否复现/修复崩溃**。

#### 探针源码思路（可直接保存为 `/tmp/hdr_metal_probe.m`）

```objc
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <IOSurface/IOSurface.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>

@protocol NBDeviceSPI <MTLDevice>
@optional
- (NSUInteger)iosurfaceTextureAlignmentBytes;
- (NSUInteger)iosurfaceReadOnlyTextureAlignmentBytes;
@end

static IOSurfaceRef makeTwoPlaneSurface(uint32_t fourcc, int w, int h, int bpcBytes) {
    int wChroma = (w + 1) / 2, hChroma = (h + 1) / 2;
    int bpr0 = ((w * bpcBytes) + 15) & ~15;          // 故意按 16 字节对齐（非 64 倍数，如 w=77 -> bpr0=80 或 160）
    int bpr1 = ((wChroma * 2 * bpcBytes) + 15) & ~15;
    int size0 = bpr0 * h, size1 = bpr1 * hChroma;
    int total = ((size0 + size1) + 16383) & ~16383;
    NSArray *planes = @[
        @{ (id)kIOSurfacePlaneWidth: @(w), (id)kIOSurfacePlaneHeight: @(h),
           (id)kIOSurfacePlaneBytesPerElement: @(bpcBytes), (id)kIOSurfacePlaneBytesPerRow: @(bpr0),
           (id)kIOSurfacePlaneOffset: @(0), (id)kIOSurfacePlaneSize: @(size0) },
        @{ (id)kIOSurfacePlaneWidth: @(wChroma), (id)kIOSurfacePlaneHeight: @(hChroma),
           (id)kIOSurfacePlaneBytesPerElement: @(2 * bpcBytes), (id)kIOSurfacePlaneBytesPerRow: @(bpr1),
           (id)kIOSurfacePlaneOffset: @(size0), (id)kIOSurfacePlaneSize: @(size1) },
    ];
    return IOSurfaceCreate((__bridge CFDictionaryRef)@{
        (id)kIOSurfaceWidth: @(w), (id)kIOSurfaceHeight: @(h),
        (id)kIOSurfacePixelFormat: @(fourcc), (id)kIOSurfaceAllocSize: @(total),
        (id)kIOSurfacePlaneInfo: planes,
    });
}

static IOSurfaceRef makeSinglePlaneSurface(uint32_t fourcc, int w, int h, int bpe) {
    int bpr = ((w * bpe) + 15) & ~15;
    int total = ((bpr * h) + 16383) & ~16383;
    return IOSurfaceCreate((__bridge CFDictionaryRef)@{
        (id)kIOSurfaceWidth: @(w), (id)kIOSurfaceHeight: @(h),
        (id)kIOSurfaceBytesPerElement: @(bpe), (id)kIOSurfaceBytesPerRow: @(bpr),
        (id)kIOSurfacePixelFormat: @(fourcc), (id)kIOSurfaceAllocSize: @(total),
    });
}

static void probeIOSurfaceTex(const char *tag, id<MTLDevice> dev, IOSurfaceRef surf,
                              MTLPixelFormat fmt, int w, int h, NSUInteger plane, MTLTextureUsage usage) {
    MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:fmt width:w height:h mipmapped:NO];
    td.usage = usage;
    id<MTLTexture> tex = [dev newTextureWithDescriptor:td iosurface:surf plane:plane];
    uint64_t rid = tex ? tex.gpuResourceID._impl : 0;
    printf("[IOSurface] %-30s -> tex=%p gpuResourceID=0x%llx\n", tag, (__bridge void *)tex, (unsigned long long)rid);
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        id<NBDeviceSPI> dev = (id<NBDeviceSPI>)MTLCreateSystemDefaultDevice();
        printf("[Device] %s | argBuffersTier=%lu | rwTexTier=%lu | iosurfAlign=%lu\n",
               dev.name.UTF8String,
               (unsigned long)dev.argumentBuffersSupport,
               (unsigned long)dev.readWriteTextureSupport,
               [dev respondsToSelector:@selector(iosurfaceTextureAlignmentBytes)]
                   ? (unsigned long)[dev iosurfaceTextureAlignmentBytes] : 9999UL);

        // 1. 测试编译含 Argument Buffer 的 Compute Kernel + MTLFunction 创建 MTLArgumentEncoder
        NSString *msl =
            @"#include <metal_stdlib>\n"
            @"using namespace metal;\n"
            @"struct InputArgs {\n"
            @"    texture2d<float, access::sample> luma  [[id(0)]];\n"
            @"    texture2d<float, access::sample> chroma [[id(1)]];\n"
            @"    float3x3 transform [[id(2)]];\n"
            @"};\n"
            @"kernel void hdr_probe(constant InputArgs &inArgs [[buffer(0)]],\n"
            @"                      texture2d<half, access::write> outTex [[texture(0)]],\n"
            @"                      uint2 gid [[thread_position_in_grid]]) {\n"
            @"    float4 y = inArgs.luma.read(gid);\n"
            @"    float3 rgb = inArgs.transform * float3(y.r, inArgs.chroma.read(gid / 2).rg);\n"
            @"    outTex.write(half4(half3(rgb), 1.0h), gid);\n"
            @"}\n";
        NSError *err = nil;
        id<MTLLibrary> lib = [dev newLibraryWithSource:msl options:nil error:&err];
        id<MTLFunction> fn = [lib newFunctionWithName:@"hdr_probe"];
        id<MTLComputePipelineState> pso = fn ? [dev newComputePipelineStateWithFunction:fn error:&err] : nil;
        printf("[Pipeline] lib=%p fn=%p pso=%p err=%s\n",
               (__bridge void *)lib, (__bridge void *)fn, (__bridge void *)pso,
               err ? err.localizedDescription.UTF8String : "nil");

        MTLAutoreleasedArgument refl = nil;
        id<MTLArgumentEncoder> fnAE = [fn newArgumentEncoderWithBufferIndex:0 reflection:&refl];
        printf("[ArgEnc-Fn] encoder=%p encodedLength=%lu align=%lu refl=%p\n",
               (__bridge void *)fnAE,
               (unsigned long)[fnAE encodedLength],
               (unsigned long)[fnAE alignment],
               (__bridge void *)refl);

        // 2. 测试 MTLDevice newArgumentEncoderWithArguments:
        MTLArgumentDescriptor *d0 = [MTLArgumentDescriptor argumentDescriptor];
        d0.index = 0; d0.dataType = MTLDataTypeTexture; d0.textureType = MTLTextureType2D; d0.access = MTLBindingAccessReadOnly;
        MTLArgumentDescriptor *d1 = [MTLArgumentDescriptor argumentDescriptor];
        d1.index = 1; d1.dataType = MTLDataTypeTexture; d1.textureType = MTLTextureType2D; d1.access = MTLBindingAccessReadOnly;
        MTLArgumentDescriptor *d2 = [MTLArgumentDescriptor argumentDescriptor];
        d2.index = 2; d2.dataType = MTLDataTypeFloat3x3;
        id<MTLArgumentEncoder> devAE = [dev newArgumentEncoderWithArguments:@[d0, d1, d2]];
        printf("[ArgEnc-Dev] encoder=%p encodedLength=%lu align=%lu\n",
               (__bridge void *)devAE,
               (unsigned long)[devAE encodedLength],
               (unsigned long)[devAE alignment]);

        id<MTLArgumentEncoder> activeAE = fnAE ?: devAE;
        id<MTLBuffer> argBuf = [dev newBufferWithLength:256 options:MTLResourceStorageModeShared];
        [activeAE setArgumentBuffer:argBuf offset:0];
        void *constPtr = [activeAE constantDataAtIndex:2];
        printf("[ArgEnc-Ptr] argBuf=%p contents=%p constantDataAtIndex(2)=%p (nil->0x20 crash check!)\n",
               (__bridge void *)argBuf, [argBuf contents], constPtr);

        // 3. 测试 IOSurface -> MTLTexture (涵盖 77x52 非 64B 对齐宽度、420f、x420、L008、RGhA)
        IOSurfaceRef s420f = makeTwoPlaneSurface('420f', 77, 52, 1);
        IOSurfaceRef sx420 = makeTwoPlaneSurface('x420', 77, 52, 2);
        IOSurfaceRef sL008 = makeSinglePlaneSurface('L008', 77, 52, 1);
        IOSurfaceRef sRGhA = makeSinglePlaneSurface('RGhA', 77, 52, 8);

        probeIOSurfaceTex("420f plane0 R8Unorm",        dev, s420f, MTLPixelFormatR8Unorm,    77, 52, 0, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("420f plane1 RG8Unorm",       dev, s420f, MTLPixelFormatRG8Unorm,   39, 26, 1, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("420f YCBCR8_420_2P(500)",    dev, s420f, (MTLPixelFormat)500,      77, 52, 0, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("x420 plane0 R16Unorm",       dev, sx420, MTLPixelFormatR16Unorm,   77, 52, 0, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("x420 plane1 RG16Unorm",      dev, sx420, MTLPixelFormatRG16Unorm,  39, 26, 1, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("x420 plane0 R10Unorm_X6",    dev, sx420, (MTLPixelFormat)576,      77, 52, 0, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("x420 plane1 RG10Unorm_X12",  dev, sx420, (MTLPixelFormat)578,      39, 26, 1, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("x420 YCBCR10_420_2P(505)",   dev, sx420, (MTLPixelFormat)505,      77, 52, 0, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("x420 YCBCR10_420_2P_PQ(528)",dev, sx420, (MTLPixelFormat)528,      77, 52, 0, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("L008 GainMap R8Unorm",       dev, sL008, MTLPixelFormatR8Unorm,    77, 52, 0, MTLTextureUsageShaderRead);
        probeIOSurfaceTex("RGhA Output RGBA16Float",    dev, sRGhA, MTLPixelFormatRGBA16Float,77, 52, 0, MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite);

        CFRelease(s420f); CFRelease(sx420); CFRelease(sL008); CFRelease(sRGhA);

        // 4. 若命令行传入一张实机 HDR .heic 文件路径，直接调用 ImageIO 触发 HDR GainMap 路径复现/验证
        if (argc > 1) {
            NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]]];
            CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
            NSDictionary *opts = @{
                (id)kCGImageSourceShouldCacheImmediately: @YES,
                (id)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
                (id)kCGImageSourceCreateThumbnailWithTransform: @YES,
                (id)kCGImageSourceThumbnailMaxPixelSize: @(2048),
                @"kCGImageSourceDecodeToHDR": @YES,
            };
            CGImageRef img = src ? CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)opts) : NULL;
            printf("[ImageIO] file=%s -> src=%p decodedCGImage=%p (%zux%zu)\n",
                   argv[1], src, img, img ? CGImageGetWidth(img) : 0, img ? CGImageGetHeight(img) : 0);
            if (img) CGImageRelease(img);
            if (src) CFRelease(src);
        }
    }
    return 0;
}
```

#### 编译与运行命令

```sh
clang -fobjc-arc -O1 /tmp/hdr_metal_probe.m \
  -framework Foundation -framework Metal -framework IOSurface \
  -framework CoreVideo -framework ImageIO -framework CoreGraphics \
  -o /tmp/hdr_metal_probe

# 第一步：跑 API 级探针（修复前预期看到 fnAE=0x0、constantDataAtIndex(2)=0x0、gpuResourceID=0x0）
/tmp/hdr_metal_probe

# 第二步：传入照片库中任意一张带 GainMap 的 iPhone HEIC 原图路径，直接单进程复现或验证修复
/tmp/hdr_metal_probe "/path/to/IMG_XXXX.HEIC"
```

同时可在实机执行一条只读日志过滤，直接看到 `AdrenoMetal` 此前在 `photolibraryd` 里记录了哪个未实现选择器或纹理拒绝（因为 `missingSignature` 和 `refuseSurface` 都有日志点，`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:948,1509,1575`）：
```sh
log show --last 30m --predicate 'process == "photolibraryd" AND (eventMessage CONTAINS "native-metal" OR eventMessage CONTAINS "missing " OR eventMessage CONTAINS "refused")'
```

### 5.2 修复后在照片 App 与系统侧的观测指标

1. **探针输出预期**：
   - `fnAE` 与 `devAE` 均非 `0x0`，`encodedLength > 0`，`constantDataAtIndex(2)` 返回指向 `argBuf.contents` 内部的有效非空地址；
   - 各主流平面格式（`R8Unorm`、`RG8Unorm`、`R16Unorm`、`RG16Unorm`、`R10Unorm_X6`、`RG10Unorm_X12`、`RGBA16Float`）的 `tex != 0x0` 且 `gpuResourceID != 0x0`；
   - `/tmp/hdr_metal_probe "/path/to/IMG_XXXX.HEIC"` 不再 `SIGSEGV`，输出非空 `decodedCGImage` 与正确宽高。
2. **后台守护进程与日志预期**：
   - 打开照片 App 同步/浏览 iCloud 图库 15–30 分钟，检查 CrashReporter 目录不再新增 `photolibraryd-*.ips`；
   - `PLCloudPhotoLibraryManager` 日志中 `downloadDidFinishForResourceTransferTask` 的 `CloudPhotoLibraryErrorDomain Code=10` 大幅消失或归零，照片 App 中原本灰块/空白的 iPhone HDR HEIC 照片正常渲染出缩略图与大图，且不再伴随 `NSCocoaErrorDomain 4099` 断连错误。

---

## 6. `EVIDENCE.md` 第 2–4 条错误与本次崩溃的关系研判

| 证据条目 | 与 `HDRImageConverter_Metal` 崩溃是否同因 | 依据与独立问题排查方向 |
|---|---|---|
| **第 2 条**：`downloadDidFinishForResourceTransferTask` 25 分钟内 3446 次 `CloudPhotoLibraryErrorDomain Code=10`，619 次无错（`EVIDENCE.md:24`） | **高度同源 / 直接因果耦合** | **依据**：崩溃栈所在线程队列正是 `CPL library: -[PLCloudPhotoLibraryManager libraryManager:downloadDidFinishForResourceTransferTask...]`（`EVIDENCE.md:9`）。**推断**：iCloud 下载完带 HDR Gain Map 的 HEIC 资源后，调用 `ImageIO` 解析色彩空间/FlexGTC 或生成衍生图时，要么在 `HDRImageConverter_Metal` 崩溃导致任务中断重试记错，要么在部分子步骤因 Metal/解码返回空 `IOSurface` 向上冒泡为 CPL 内部错误 `Code=10`；而 619 次无错对应不走 `HDRImageConverter_Metal` 的普通 SDR 资源。修好 `HDRImageConverter_Metal` 后应首先复测该计数是否随之归零。 |
| **第 3 条前半**：`NSCocoaErrorDomain 4099`（到 `assetsd` / 图库服务的 XPC 连接失效，`EVIDENCE.md:25`） | **同一根因的直接伴随结果** | **依据**：`4099` 即 `NSXPCConnectionInvalid`，`EVIDENCE.md:25` 已观察到它与 `photolibraryd` 崩溃同时发生——服务端进程 `photolibraryd` 因 `SIGSEGV` 死亡时，前台照片 App 持有的 XPC 连接必然立即报 `4099`。 |
| **第 3 条后半**：照片 App 报 `PHPhotosErrorDomain Code=3303`（"failed to decode for asset"）及 `FigFile signalled err=-17913`（`EVIDENCE.md:25`） | **部分耦合 + 存在半独立的媒体容器/硬解分支** | **依据与推断**：`PHPhotosErrorDomain 3303` 是 PhotoKit 通用的“资源解码失败”错误码。对于静态 HEIC HDR 照片，`ImageIO` 增益图合成失败或后台进程崩溃会直接表现为解码失败；但同时出现的 `FigFile err=-17913` 来自 CoreMedia 的 `FigFile` / `CMPhoto` / `MediaToolbox` 层（可能是实况照片 Live Photo 视频轨、HEVC 视频资源，或未完整落盘/字节范围异常的容器读取失败，**不确定**具体对应的内部宏名）。**排查方向**：先修复 `HDRImageConverter_Metal` 消除静态 HEIC 解码失败与进程崩溃；若部分视频或 Live Photo 仍报 `3303` + `-17913`，在实机筛选触发 `-17913` 的具体文件名与 UTI（区分 `.heic`、`.mov`、云端未下载占位文件），检查 `CMPhotoDecompressionSession` 是否调到了第 4 条的硬件解码器。 |
| **第 4 条**：`VTPixelTransferSession BuildChain: Failed for '420f' (77 x 13 ...)` 及内核视频桥 `QcomIris VtHost` 报 `vt: stage 41 failed: -536870206`（`kIOReturnBadArgument`）、`stage 40/42/80 failed`（`EVIDENCE.md:26`） | **独立问题（属于内核视频编解码桥 `QcomIris VtHost` 与 VideoToolbox 像素传输链，不在本仓库 `AdrenoMetal`/`metal2vulkan` 内）** | **依据**：`QcomIris VtHost` 是本仓库之外的高通 Iris（Venus VPU）内核视频解码桥（`EVIDENCE.md:26`），不经过 `MTLArgumentEncoder`。注意报错分辨率为 **`77 x 13` 的 `'420f'`**：<br>1. `77` 和 `13` **宽高均为奇数**，而 `'420f'` 是 4:2:0 色度半采样格式，且 `13` 像素高度远小于高通硬件视频引擎（Venus/Iris VPU）常见的最小编码/缩放块尺寸限制（通常最小 `64x64` 或 `32x32` 且要求偶数对齐，**推断**），因此硬件 stage 41 直接返回 `-536870206`（`kIOReturnBadArgument`），连带 `VTPixelTransferSession` 建立转换链失败。<br>2. **独立排查方向**：在 `QcomIris VtHost` 驱动/桥接层对超小尺寸（如宽或高 `< 64`）或奇数宽高的 `'420f'` 请求提前拒绝硬件加速并回退给 Apple 软件 `VTPixelTransferSession` / CPU 路径，避免向高通固件下发非法分辨率参数。 |

---

## 7. 事实与推断清单汇总

### 7.1 已由仓库源码与证据确认的事实
- 崩溃指令位于 `ImageIO -[HDRImageConverter_Metal encodeInputImage:transform:toBuffer:offset:withArgumentEncoder:computeEncoder:index:textures:]` 内，异常为访问地址 `0x20` 的 `SIGSEGV`（`EVIDENCE.md:8,12`）。
- `AdrenoMetal` + `metal2vulkan-runtime` 回答 `argumentBuffersSupport = 1`（`MTLArgumentBuffersTier2`）（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:5316`、`src/metal2vulkan/crates/metal2vulkan-runtime/src/device.rs:904-906`），而 `MTLArgumentBuffersTier1` 的原始枚举值为 `0`（`src/metal2vulkan/crates/metal2vulkan/src/metal/generated.rs:7-10`）。
- `MTLArgumentEncoder` 的全部 24 项接口在运行时与前端均标为 `missing` 且未实现（`src/metal2vulkan/docs/METAL-COVERAGE.md:53,985-1016,1459,1878-1879`）；`NBFunction` 与 `NBObject` 通过 `missingSignature` + `answerMissing` 对未实现选择器静默返回 `nil`/`0`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:945-961,1056-1060`）。
- `Texture::gpu_resource_id` 与 `SamplerState::gpu_resource_id` 已在 `metal2vulkan-runtime` 实现（`src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:4945`、`src/metal2vulkan/crates/metal2vulkan-runtime/src/sampler.rs:525`），`ArgumentBufferLayout` 与 `Function::argument_buffer_layout` 已在 `metal2vulkan` 实现（`src/metal2vulkan/crates/metal2vulkan/src/bind/argument_buffer.rs:277,587`、`src/metal2vulkan/crates/metal2vulkan/src/library/function.rs:523`），但均尚未通过 `src/AdrenoMetal/bridge/NativeMetalObjects.h` 暴露给 `NativeBridgeMetalFrontend.mm`。
- 本机 `iosurfaceTextureAlignmentBytes = 16`（`src/AdrenoMetal/NativeBridgeMetalFrontend.mm:4673-4674`）在行距非 64 字节对齐时会自动触发 `Form::Copied` 影子拷贝（`src/metal2vulkan/crates/metal2vulkan-runtime/src/texture.rs:1709-1716`），不会返回 `nil`。

### 7.2 明确标注为推断或不确定的事项
- **推断**：`ImageIO` 在 `encodeInputImage:...` 中触发 `0x20` 的那条机器指令，最可能是对 `[argumentEncoder constantDataAtIndex:...]` 返回的 `NULL` 指针写入 `+0x20` 偏移处的常量字段（或读取为 `nil` 的反射/图像包装对象在 `+0x20` 处的成员变量）；因无 `ImageIO` 二进制反汇编，具体寄存器与结构体定义在未跑实机 `lldb` 前保持**不确定**。
- **推断**：`ImageIO` 在创建 `HDRImageConverter_Metal` 时是否还调用了 `newArgumentEncoderWithBufferIndex:reflection:` 并解引用了 `reflection` 输出参数，以及对 10-bit HEIF `IOSurface` 究竟选用单平面拆分格式还是双平面联合格式，在未运行第 5.1 节探针与 `log show` 前属**推断**。
- **不确定**：`FigFile err=-17913` 在 Apple 私有 CoreMedia 错误表中的精确符号名，以及 `QcomIris VtHost`（不在本仓库）内部 `stage 40/41/42/80` 的具体固件状态机定义，在本仓库只读范围内保持**不确定**。

---

## 附：交给它的证据摘要


环境：小米平板 6S Pro（SM8550，Adreno 740），UniXNU 上的 macOS 27.3（26C5035r）。Metal 由插件 `AdrenoMetal`（本目录 `src/AdrenoMetal`，前端 ObjC++ + Rust 桥）提供，Metal API 的实现是 metal2vulkan runtime v2（`src/metal2vulkan`，提交 `87a869f`），底层 Vulkan 是 Mesa Turnip。运行时要求 `HOST_CACHED|HOST_COHERENT` 内存类型（内核参数 `gpu-owned-coherent=1` 打开）。本机对 `AdrenoMetal` 有一处修改：两个 IOSurface 行对齐选择器回答 16 字节（runtime 的线性对齐仍为 64）。

现象：照片 App（开了 iCloud 照片）里少部分照片能显示，大部分不显示。

1. `photolibraryd` 在 10 分钟内崩溃 6 次，三份崩溃报告的出事线程完全相同：
   - `EXC_BAD_ACCESS (SIGSEGV)`，`KERN_INVALID_ADDRESS at 0x0000000000000020`（空指针 + 0x20）。
   - 线程队列：`CPL library: -[PLCloudPhotoLibraryManager libraryManager:downloadDidFinishForResourceTransferTask...]`（iCloud 照片下载完成后的处理）。
   - 栈（从顶往下）：
     ```
     ImageIO -[HDRImageConverter_Metal encodeInputImage:transform:toBuffer:offset:withArgumentEncoder:computeEncoder:index:textures:]
     ImageIO -[HDRImageConverter_Metal convertImage:transform:toImage:transform:]   (另一份是 convertImage:transform:gainMap:transform:toImage:transform:)
     ImageIO -[HDRImageConverter convertImage:toImage:]
     ImageIO IIOApplyHDRGainMap
     ImageIO IIOCallApplyHDRGainmap
     ImageIO HEIFReadPlugin::createSurfaceWithGainMapApplied(CMPhotoDecompressionContainer*, CMPhotoDecompressionSession*, shared_ptr<GlobalHEIFInfo>, __IOSurface*)
     ImageIO HEIFReadPlugin::copyIOSurfaceImp(...)
     ImageIO HEIFReadPlugin::createFlexGTCInfo(...)
     ImageIO IIOReadPlugin::updateColorSpace(InfoRec*)
     ImageIO HEIFReadPlugin::initialize(IIODictionary*)
     ImageIO IIO_Reader_HEIF::initImageAtOffset(...)
     ```
2. 同期 25 分钟内 `photolibraryd` 的 `downloadDidFinishForResourceTransferTask` 有 3446 次带 `CloudPhotoLibraryErrorDomain Code=10`，619 次无错。
3. 照片 App：`PHPhotosErrorDomain Code=3303`（"failed to decode for asset"），同时 `FigFile signalled err=-17913`；还有 `NSCocoaErrorDomain 4099`（到 assetsd 的连接失效，与 photolibraryd 崩溃同时）。
4. 视频解码相关（可能独立）：`VTPixelTransferSession BuildChain: Failed for '420f' (77 x 13 ...)`；内核视频解码桥（QcomIris VtHost，不在本仓库）报 `vt: stage 41 failed: -536870206`（kIOReturnBadArgument）、`stage 40 failed: 0`、`stage 42 failed: 197`、`stage 80 failed: 0`，约 35 次。
5. 之前（同一 GPU 栈）在 iconservicesagent 等处看到过 `heap texture refused: heap has no room for the resource`、二进制管线归档被拒；系统界面整体渲染正常。
6. 平板上现在有 Command Line Tools（clang 可用），可以在设备上编译运行小的 ObjC 探针程序。
