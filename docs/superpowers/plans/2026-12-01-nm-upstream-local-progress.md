# 计划：把本地 NativeMetal 进度逐项提给上游

Date: 2026-12-01

用户要求（原话）：“将本地所有进度一项一项往上合”；同时同意在 `UniXNU/AdrenoMetal#84` 留言说明它与 #83 的补丁冲突。

## 前提

- **分叉情况**：本地 `NativeMetal` `feat/a740-bringup`（`d9c4841`）与上游 `upstream/feat/a740-bringup`（`87877ed`）分叉，合并基点 `ed1ac63`。按 patch-id，本地有 71 个提交不在上游。其中相当一部分已经以别的形式进了上游，不用再提：
  - PR #1–#18 的本地原版（如 `6d9c619`→#1、`26418921`→#9、`28c4589`→#18）；
  - 上游自己的 nm02–nm04a（`7d113aa`/`9cc52ae`，本地以 56–59 号提交移植过来）。
- **做法**：每项从 `upstream/feat/a740-bringup` 开 `fix/…`/`feat/…` 分支，在 `NativeMetal-pr-<主题>` 工作树里移植。
  - 先写或移植测试，确认在上游代码上失败、加上修改后通过。
  - 跑主机门禁：`pm4_a740_test` ASan/UBSan、`verify_schemas.py`、`cargo test --workspace`（排除 `runner-tablet`/`backend-linux-msm`），改到 ObjC 时加 `run_objc_tests.py`。
  - 推到 fork `zus12873/NativeMetal`，再向 `UniXNU/NativeMetal` `feat/a740-bringup` 开 PR。
- **PR 说明的规矩**：
  - 不写本地镜像名、分支名，不写 AI 署名。
  - 实机证据如实写“同一改动在下游分支上机验证；这次移植到 `feat/a740-bringup` 的版本未上机”。
  - `tools/run_cpp_tests.py` 里离线 `cffdump` 交叉检查在 macOS 上跑不了，如实写。
- **LLM-Docs**：按 `UniXNU/LLM-Docs` `CONTRIBUTING.md` §2，开一个文档 PR，中英文同步，列出全部关联代码 PR，状态写“待合并”；代码 PR 说明里互链。

## 进度

- [x] `UniXNU/AdrenoMetal#84` 留言：https://github.com/UniXNU/AdrenoMetal/pull/84#issuecomment-7306935740。核实过：#84 原版 0096 在 0001–0094 之上能打，加上 #83 的 0095 后失败（0095 在 `pub(crate) struct Core` 正上方插入两个类型别名）。
- [x] **PR 1** `fix/a740-single-layer-ubwc-array-pitch`（本地 `22076b8`）→ [UniXNU/NativeMetal#20](https://github.com/UniXNU/NativeMetal/pull/20)，head `549d95a`。
  - 源码改动原样打上，测试改成不依赖本地诊断提交，注释去掉本地镜像名。
  - 先红后绿：上游源码在描述符断言处失败，修改后 `pm4_a740_test` ASan/UBSan 全过。
  - `verify_schemas.py` 通过；`cargo test` 78/0。
  - Not run on hardware（移植版）。
- [x] 其余提交的分类（三个只读子代理按 1–34、35–55、56–71 分段核对，2026-12-01 18:xx 完成；编号是 `git cherry` 列表里的序号）。
  - **共同结论**：71 个全部 `merge-tree` 冲突，都要手工移植。
    - ObjC 测试文件 `nmv2_objc_runtime_test.mm` 和 `run_objc_tests.py` 是本地 #1 新建的，上游没有。ObjC 改动的测试要么先上 #1 的测试框架，要么改写或去掉。
    - 本地 ObjC 用 #3 引入的 `NMV2UnfairLockGuard`，上游用 `NMV2_LOCK`，移植时要改锁。
    - air-to-nir 的测试依赖 #36 的 `cleanroom_sibling_mtlb_fixture.hpp`；上游 `kRevision` 是 `v13-a750r3`，要往后升。
    - 没有 12 GiB / 9 GiB 窗口相关内容；但测试名和注释里普遍有 `cdNN`、`wave`、`Phase5` 之类本地名字，提交前要清掉。
  - **授权核查（2026-12-01 已做）**：#54/#55 的 OwnedWord/ChangeWord 与 ios-on-switch `drivers/TegraGM20BMetal/word_wait.h` 结构一致（本地注释称经 `UniXNU/AdrenoMetal` PR #66 引入）。
    - 该仓库根目录 LICENSE 是 GPL-2.0，但 `word_wait.h` 与 `objc_layout.h` 文件头都声明 `SPDX-License-Identifier: MIT`（同目录也有 GPL 文件，如 `argument_layout.h`、`program_stores.h`）。
    - 结论：只借用这两个 MIT 文件的内容可以，要在代码注释和 PR 说明里注明出处（`brunostjohn/ios-on-switch-lmao` `2f29f78ff`，文件名与 MIT）。不能碰同目录 GPL 文件的代码。

### PR 顺序（小而独立、上游确有同样问题的先做）

A. 小修复：
1. ✅ `single-layer-array-pitch`（70）→ #20
2. ✅ `reinit-recycled-owned-bos`（65 + 61 的 (a) 部分）→ [#21](https://github.com/UniXNU/NativeMetal/pull/21)，head `ddfac71`。Rust 新测试先红后绿；`cargo test` 79/0；`.mm` 语法检查 0 错 0 警告（上游无 ObjC 测试框架）。
3. ✅ `ro-write-declarations-as-reads`（68，不含命令缓冲错误日志那段，留给诊断 PR）→ [#22](https://github.com/UniXNU/NativeMetal/pull/22)，head `9730a7c`。`.mm` 语法检查 0/0；实机证据如实写成图标渲染检查与统一日志 0 错误。
4. ✅ `rebind-vbs-on-raster-state-change`（61 的 (b) 部分）→ [#23](https://github.com/UniXNU/NativeMetal/pull/23)，head `03526a4`。上游核实：`setRenderPipelineState:` 已为同样原因置 VB 脏，三个光栅状态 setter 没有。代码审查发现，无单独实机复现。
5. ✅ `texture-desc-cache-race`（29 里 `_cachedA740DescState` 那一段，不带 plane1/swizzle 键）→ [#24](https://github.com/UniXNU/NativeMetal/pull/24)，head `c2d1e25`。核实上游所有纹理的 `_res` 都在 alloc 后立即赋值，只发布一次不会过期。`.mm` 语法检查 0/0。
6. ✅ `texture-unmapped-fmt-guard`（44 里 `NM_FMT_NONE` 那几行）→ [#25](https://github.com/UniXNU/NativeMetal/pull/25)，head `240078e`。上游堆、IOSurface、buffer 路径本来就拒绝，补齐另外三处。`.mm` 语法检查 0/0。
7. ✅ `gmem-clear-srgb`（43 里 R8/RG8 GMEM 清屏 sRGB 与 `u8_unorm` NaN）→ [#26](https://github.com/UniXNU/NativeMetal/pull/26)，head `b234ca9`。新测试在上游先红（R8 sRGB 断言），只修 sRGB 后 UBSan 报 NaN 转换，两处都修后绿；`cargo test` 78/0。
8. 🟡 `bindless-reflected-slot-bounds` → `fix/bindless-reflected-slot-bounds` `7c07715`（基于 20a 测试框架；新测试在上游上切片只有 4096 B，修复后 ≥12288 B；未带反射的着色器给完整的 16 KiB 表；不带 38 的复用键，因为上游没有切片复用缓存）。原条目：（24 的反射上界部分；本地后来又被 38、59 改过，`reflectedMaxSlot` 进了 bindless 复用键，帧缓冲读取不再扩到 192..199）。上游切片大小只看已绑定资源的掩码（`_vsTexMaskLo` 等在绑定/解绑时增减），着色器引用但未绑定的槽会读到切片之外。移植要改上游整个 `emitStageBindless`，工作量最大，放到 10 之后。
9. ✅ `shared-event-listener-cache`（24 的监听器部分）→ [#27](https://github.com/UniXNU/NativeMetal/pull/27)，head `93e1dec`。改用 `os_unfair_lock`（上游没有 `NMV2UnfairLockGuard`）。`.mm` 语法检查 0/0。说明里如实写下游只有内存压力测试覆盖，没有断言缓存本身。
10. 🟡 `fb-fetch-fs-tex-ordering`（60：`SB6_FS_TEX` 放到 `SP_UPDATE_CNTL` 之后、融合缝处关 SDS；不带 A1BGR5）：本地已提交未推送，分支 `fix/fb-fetch-fs-tex-ordering` `8616728`（工作树 `NativeMetal-pr-fb-fetch-fs-tex-ordering`）。
    - SYSMEM：每次绑定帧缓冲读取管线后立即加载。
    - GMEM：在每次绑定后切开主体，每个 tile 从 IB1 重载，长于 8 dw 的块仍走 IB2。
    - 融合缝：P1 留下 SDS 组时关闭。
    - 新测试按执行顺序展开 IB2，在上游上红、修后绿（我复跑 pm4 ASan/UBSan 通过）；`cargo test` 78/0。
    - 预 VSC 守卫调参未带，需要 nm-gpubench 数据。
    - 硬件敏感，等集成镜像上机。

B. 功能与诊断：
11. ✅ `gpu-cb-timestamps`（71）+ nm-gpubench 工具 → [#28](https://github.com/UniXNU/NativeMetal/pull/28)，head `5eb8133`（两个提交：`491bc9f` 时间戳，`5eb8133` `tools/nm-gpubench`，README 去掉沙箱工具名、加 SPDX）。核实上游 emitter 已把 `NM_CMD_WRITE_TIMESTAMP` 降为 `CP_REG_TO_MEM`。FFI 新测试先编译失败后通过；`cargo test` 79/0；`.mm` 语法检查 0/0；基准在本机 7/7。LLM-Docs #8 已追加 #28 行。
12. ✅ `emit-failure-diagnostics`（69）+ 回放工具 → [#29](https://github.com/UniXNU/NativeMetal/pull/29)，head `5713f75`（`44d4e74` pm4+ffi，上游 57 处返回点全包；`5713f75` `tools/nm-emit-replay`）。转储头改为 `NMEMITF2`（多存 `chip_id`，上游支持 A750），回放工具兼容 `NMEMITF1`。不带本地诊断日志轮转（上游日志设计不同，需 `NATIVE_METAL_DIAG_LOG`）。pm4 测试覆盖 descriptors/sysmem_3d 两处记录与清除；`cargo test` 78/0。下游转储因 CommandBatch 布局不同在上游被校验拒绝（-1），已在 PR 说明。
13. 🟡 `linked-functions-groups` → `fix/linked-functions-groups` `16136bf`（新测试在上游红：`names1.count == 3`）。
14. 🟡 `air-sibling-visible-functions` → 分支 `fix/air-sibling-visible-functions` `0d3c900`（36 兄弟 MTLB 解析与缓存键 + 37 Itanium/特化名；`kRevision` `v14-a750r3`）。实 Mesa `test_air_v6_unit` 19 过 / 1 败（败的是上游既有的过时测试，见 27）。
15. 🟡 `air-sccp-fc-pruning` → `fix/air-sccp-fc-pruning` `69bc240`（叠在 14 上；`v15`）。**收益比计划窄**：上游 `883de8f` 已能在环路区折叠常量分支，39 原有测试在上游就能过。真正的缺口只有“函数常量经环路 PHI 才到达死调用守卫”（新测试 #4，上游 -9）和错误信息字段，代价约 550 行。**提交前请用户定是否要。**
16. ⛔ `air-mesa-init-lock`：不提。Mesa 85fda3b 的 glsl 类型单例、`ir3_compiler_create` 全局初始化、Darwin `simple_mtx` 都已线程安全；上游每设备只建一个编译器。8 线程约 3.1 万次创建/销毁 + 62 次并发真编译，ASan/UBSan 0 失败。
17. 🟡 `air-resource-array-args` → `fix/air-resource-array-args` `c593ebb`（26 原样 + 48 的 `is_opaque_ptr` 保护；`v16`）。上游 a–d 子测试红；没有保护时 opaque 指针测试 ASan 栈溢出。我复跑实 Mesa 19 过 / 1 既有失败。
18. 🟡 `packed16-pixel-formats`（2 的格式部分 + 60 的 A1BGR5）：本地已提交未推送，分支 `feat/packed16-pixel-formats` `d20c9a8`。
    - `384ed96`：B5G6R5/A1BGR5/ABGR4/BGR5A1（schema 40–43），线性 A1BGR5 按 Mesa 采样为 `FMT6_1_5_5_5_UNORM`+WXYZ，GMEM 帧缓冲读取描述符为 `FMT6_5_5_5_1_UNORM`（未在实机验证）。
    - `d20c9a8`：上游已有格式的清屏打包（RGB9E5 按 Mesa `float3_to_rgb9e5`，SNORM16），原来 GMEM 清成 0。
    - 红绿都有；我复跑 pm4 通过；`cargo test` 80/0。
    - 与 #29 在 `descriptors_a740.cpp` 一行冲突（保留 `layout` 参数与 `NM_EMIT_FAIL`）。
19. 🟡 `pipeline-reflection` → `feat/pipeline-reflection` `1b5b056`（基于 20a；`8db1973` 是 air-to-nir 纯元数据检视 C-ABI，`kRevision` 不变）。核实 PR #19 没有反射代码；上游已有 AIRR 反射（CoreImage 用），保留不动。
20. 🟡 `objc-runtime-harness` + `macos27-selector-coverage`（1）：ObjC 一组是一条直线叠加的分支：上游 → 20a → 20b → 21 → 13 → 22 → 23。我在栈顶用独立构建目录复跑 `run_objc_tests.py`，结果 ALL PASSED。
    - 20a `test/objc-runtime-harness` `c70ef8f`：`host-mock` 特性、`nm_v2_create_host_test_device()`、`run_objc_tests.py`（`-Werror`、测试名过滤），9 个对已合并行为的测试。
    - 20b `fix/macos27-selector-coverage` `39c09d2`：上游缺 57 个选择器和 `NMV2ResidencySet`（新测试在上游红）。能力回答改为如实：细分曲面、ICB 报 NO。只对 required 选择器做协议编码回退，避免约 25 个 SPI 变成静默空操作。FP-config SPI 返回 0，没沿用本地的 0x3d。
21. 🟡 `unified-log-diagnostics` → `feat/unified-log-diagnostics` `efd6760`（子系统 `org.unixnu.nativemetal`，每个原因只记一次；“前 64 个命令缓冲错误”那段不带，因为上游完成时已记）。测试用 OSLogStore，沙箱内会 SKIP。
22. 🟡 `linked-functions-preloaded-libs` → `6dc2b11`（`NMV2DynamicLibrary`、`newDynamicLibrary`、预载库和编译选项库参与链接；`insertLibraries` 在 macOS 27 与 `preloadedLibraries` 同一存储，不单独做）。端到端只能上机看。
23. 🟡 `library-spec-cache` → `perf/library-spec-cache` `593c830`（按函数名 + FC 哈希在库内缓存，上限 512；有克隆覆盖全部 ivar 的检查）。未测量。38 的沙箱缓存目录问题在上游不存在，不带。
24. 🟡 改为 `fix/coreimage-imagefilter-spi` `e774054`（基于 20a）。上游把 CoreImage 的三个 image-filter SPI 交给 `_MTLDevice`，会抛 `-[NMV2Function bitCodeOffset]` 让调用进程崩溃；改为驱动自己发 MTLCompiler request 5（布局参考 ios-on-switch `ImageFilterLink.h`，MIT，已注明出处）。另：`run_objc_tests.py` 可选 `--mesa-src/--mesa-build`。`NMV2BinaryArchive` 不带：上游有意拒绝假归档。
25. ⛔ 不提：5 修的检查上游从来没有；6 在上游复现不出真实失败。
26. 🟡 `air-fc-manifest` → `feat/air-fc-manifest` `1412be3`（叠在 14 上，共用夹具）。`--fc-manifest` / `NM_AIR_FC_MANIFEST` 与可选的 `NM_AIR_HARVEST_FC_LOG`（记录只含 slice SHA、函数名、FC 字节，测试断言无 `/`，0600 + CLOEXEC）；去掉了默认自动加载 `fc_seed_manifest.json`。端到端：采集 → 预编译 → 运行时命中 hit=1。

27. 🟡（新增）`air-null-const-load-test` → `test/air-null-const-load-expectation` `af3437c`。上游 `test_air_v6_unit` 本身 17 过 / 1 败：16c 仍期待旧的“invalid pointer”报错，而 `883de8f`/`60f4f9f` 已有意把常量空指针读写当成零/空操作。改测试期望后上游 18/0。
28. 🟡 性能项 30 `air-readonly-ssbo-half2` → `perf/air-readonly-ssbo-half2` `052f9f1`（`v17`）。只带只读缓冲 `ACCESS_CAN_REORDER`：constant 地址空间总是；device 只读缓冲仅在着色器没有任何缓冲/图像写或原子操作时。half2 部分在上游生成的 IR3 与原来相同，未带。主机 IR3 对比：大常量缓冲 2×`ldib` → preamble `stc` + `isam.v`；纯读片元着色器 5×`ldib` → 1×`isam.v`，nop 34 → 12。性能要实机数据。

29. 🟡 `shared-texture-handle` → `feat/shared-texture-handle` `9e8f162`（叠在 20b 上）。实现 `-copyIOSurfaceSharedTextureProperties:`（上游缺它，`newSharedTextureWithDescriptor:` 会抛），返回 Metal 自己的 `MTLSharedTextureHandle`。
30. 性能（2026-12-01 移植完，主机数据见各代理报告）：
    - pm4：
      - `perf/gmem-unpadded-linear-rt` `c0405f3`：奇数高 IOSurface 从 SYSMEM 回到 GMEM；UBWC 非对齐清屏不再预读，每 pass 少约 2.8 MB DDR 读。
      - `perf/onedraw-sysmem-load-store` `f66b2d2`：单 draw Load+Store 走 SYSMEM，3K 线性目标每 pass 少约 24.8 MB 进出。
      - `perf/gmem-scissor-clip` `bd1636b`（叠在 10 上）：3K 目标上 400×300 脏矩形时 tile 9 → 4，搬运像素 6.21M → 125K。
      - `perf/pm4-bo-ref-index` `514a53f`：500 draw 时快 7.5–10 倍。
      - `perf/pm4-packet-fast-path` `ed01b28`（叠在前一项上）：再快 1.12–1.59 倍。
      - 不带：43 的其余零分配改动（占比 ≤8%）；31 的 pass 后屏障去重（上游没有，但需先确认 GMEM 尾声是否已刷 UCHE，作为后续）。
    - Rust：
      - `perf/rust-plan-arena-pool` `0c160d0`：`PlannedOp` 888 B → 112 B `Copy`；32 draw 时每帧分配 523 → 35 次，26.4 → 16.9 µs。
      - Method 21：NativeMetal `feat/submit-manifest-flex` `3a26cbc` + Adreno740 `feat/submit-manifest-flex` `2e63cfe`（附 `124a74f` 修 `NativeAdrenoClient::open` 拒收自家能力位；工作树 `Adreno740-pr-method21`）。线上 ABI 与 cd78 内核里本地的 be4a53a 一致（48 B 头、168 项、160 访问），所以集成镜像能验证用户态这一侧。
      - 不带：53 分桶缓存（上游 Rust 侧没有 owned BO 缓存，O(1) 查找实测不更快）、28 scratch 复用（每次提交最多省约 1 µs）。
    - ObjC（都基于 20a）：
      - `perf/objc-lease-cow` `d7c7ea8`：每次 getBytes 11.7–20.7 → 3.9–7.2 µs。
      - `perf/air-compiler-lock` `7623a07`：编译期间不再占设备状态锁，提交 + 等待 475 ms → <1 ms。
      - `perf/async-compile-qos` `bdaa1d5`：异步编译按调用方 QoS 跑。
      - `perf/ws-rt-sync` `0dab69d`：WindowServer 执行线程沿用合成器的实时策略；`ChangeWord` 改自 MIT 的 `word_wait.h`，已注明出处。p99 180–202 → 55–56 µs。
      - 不带：44 的完成路径（主机上收益 <1%）；MTLCompiler reply 缓存（与 Metal 自身缓存重复）；4 路编译池（需实 Mesa 并发测试）。
    - AIR 性能项见 28。

C. 性能（要对照 nm04a 重新设计，并补实机数据）：`gmem-unpadded-linear-rt`（27+66）、`onedraw-sysmem-fastpath`（31+34）、`gmem-scissor-clip`（52）、`pm4-state-elision`（46）、`pm4-zero-alloc`（43 其余）、Rust（42 其余，先要 Adreno740 Method 21 内核 PR；45；53）、ObjC（47）、`air-readonly-ssbo-half2`（30，去掉 fast-math、保留 fsync）、`ws-rt-sync`（54+55，先过许可审查）。

不单独提：
- 与 PR #19 协调：BC1–BC7（49/50/51 的 BC 部分，与 #19 同值不同名）；63、64（#19 已含同样修复）。
- 已在上游：15、21、56–58。
- 被上游方案取代：22、23、25、28、32、33；38 的 cpu_tag 同步；51 的 WS 异步提交（与 nm02 内联提交相反）；42 的 Rust slab（nm03 已有 ObjC slab）。
- 只属于本地：59、67（宽限缓存）、62（二分开关）、61 的 (c) 部分（本地 RT 池）。
- [x] LLM-Docs 文档 PR → [UniXNU/LLM-Docs#8](https://github.com/UniXNU/LLM-Docs/pull/8)（分支 `docs/native-metal-desktop-fixes-2026-12-01`，工作树 `LLM-Docs-pr-nm-upstreaming`）：`native-metal/TODO_TRACKER.md` 中英文同步，§1 新增根因与 nm-gpubench 对照，§2 表加 `#20`–`#27`（待合并）。`#20`–`#27` 正文都已加“LLM-Docs 进度同步”互链。后续 PR 往这个分支追加提交。

## 第二阶段：剩余各项先做完、验证完再一起提交（用户 2026-12-01 原话：“将剩下的做完验证之后一起提交”）

- 剩余各项都在 `NativeMetal-pr-<主题>` 工作树里移植并在本地提交。验证完之前**不推送、不开 PR**。
- 按代码区域分给子代理，我审查。同一代理里有依赖的项叠在一起（报告里写清 base 分支）。ObjC 改动等测试框架（#1 的 `objc-runtime-harness`）落地后叠在它上面，以便带测试。
  - 第一批：
    - A = pm4 功能：10 `fb-fetch-fs-tex-ordering`、18 `packed16-pixel-formats`
    - B = AIR 编译器：14、15、16、17、26，以及性能项 30
    - C = ObjC 一：20 测试框架 + macOS 27 选择器、21、13、22、23
  - 第二批（C 的测试框架完成后）：
    - D = ObjC 二：8 bindless 反射上界、19 管线反射、24、25、47、54+55（先做许可审查）
    - E = pm4 性能：27+66、31+34、52、46、43
    - F = Rust 性能：42、45、53，以及 Method 21 需要的 Adreno740 内核改动
- **Cargo 构建目录不能跨工作树复用**：不论并发还是先后，换工作树后 cargo 都可能沿用别的工作树编出来的 crate（按 mtime 和相对路径判断新旧）。实际遇到过：并发时测到别人的 `metal-plan`；先后复用时，18 新增的 Rust 测试根本没跑。每个工作树的最终验证都要用它专属的新构建目录，并确认新测试名出现在输出里。复查结果：10 为 78/0，18 为 80/0（两个新测试都 ok）。
- 实 Mesa 的 `test_air_v6_unit` 和镜像构建都要外置盘 `12873`（`/Volumes/UniXNUBuild`）。
- 全部完成后验证：
  1. 集成分支 = `upstream/feat/a740-bringup` + #20–#29 + 新分支；
  2. 用 `NATIVE_METAL_DIR` 指向它构建镜像；
  3. 上机（每次启动先得到用户同意）跑桌面验收、nm-gpubench 和 Metal 小测试；
  4. 通过后一起推送、开 PR，并往 LLM-Docs #8 追加。

## 集成验证（2026-12-01）

- 集成分支 `local/integration-20261201`（工作树 `NativeMetal-integration`，只在本地），head `f163f51`。由上游 `87877ed` 加 32 次 `--no-ff` 合并（#20–#29 和全部新分支）再加 6 个修补提交组成。`kRevision` 统一为 `v18-a750r3`。
- 修补提交及其归属（提交 PR 时由两者中后合并的那个分支带上）：

  | 修补提交 | 内容 | 归属分支 |
  |---|---|---|
  | `d549a85` | 去掉重复的测试计时辅助函数 | ws-rt-sync（与 lease-cow 配对） |
  | `d7ea57b` | 函数克隆时复制 `_maxReflectedBindlessSlot` | bindless-reflected-slot-bounds（与 library-spec-cache 配对） |
  | `7b0de90` | 函数克隆时复制反射参数 | pipeline-reflection（与 library-spec-cache 配对） |
  | `92fb96d` | 去掉统一日志分支里挡住 `_MTLDevice` 的共享纹理桩 | shared-texture-handle |
  | `b5b172d` | 统一日志测试的探针改用 `newMTL4CommandQueue` | shared-texture-handle |
  | `f163f51` | 异步反射和相交处理程序也按调用方 QoS 跑 | async-compile-qos |

- 主机门禁（集成代理跑，我复跑 pm4 和带实 Mesa 的 ObjC 两项，结果一致）：
  - `verify_schemas` PASS；`cargo test` 89/0（新目录，新增的 11 个 Rust 测试都跑了）；pm4 ASan/UBSan PASS。
  - `run_objc_tests.py`：沙箱外不带 Mesa 26/0，带 Mesa 27/0。
  - 实 Mesa `test_air_v6_unit` 26/0；ObjC 语法 0/0；`arm64e` `-O3 -Werror` 编译通过。
  - 注意：共享纹理的两个交叉问题只在沙箱外跑 ObjC 测试才暴露（沙箱内会 SKIP）。
- 构建时发现：本地 UniXNU 的 `build-native-metal-plugin.py`（上游 UniXNU 没有这个脚本）用 `-fno-exceptions`，而上游 `emitter.cpp` 有两处 `try`。本地分支在 `937b69e` 里用 `#if defined(__EXCEPTIONS)` 包过，packed16 移植时没带。
  - 新开分支 `build/pm4-allow-fno-exceptions` `e73e76d`：两处都包上；pm4 照常通过；arm64e `-O3 -fno-exceptions -Werror` 能编过。
  - 已并进集成分支，集成 head 为 `fb3ad88`。
- **验证镜像 `cd81i-perf-w24`**（Not run on hardware）：
  - 驱动 `fb3ad88`，CDHash `b92f0b64e6f258520cad6b26cbdd79751115eeea`（在 trustcache 内）。
  - 内核 cd78 `25faab1f…`，Data 种子 `39f9ad3f…`，变体参数同 cd80c。
  - 镜像 `UniXNU/out/flash/boot-v4-payload.bigwin-cd81i-perf-w24.img`，SHA-256 **`237325eb58312781e9323b9530bb890a5295289084a8e39ece3042aa61ce3ad3`**，`bootimg-contents.py` 一致；溯源 `cd81i-perf-w24{,-images}.json`。
- 上机验证项（每次启动先得到用户同意）：
  1. 台前调度缩回/恢复、玻璃层、30 s 静止 + 拖窗无黑块。
  2. 统一日志：emit 失败、命令缓冲错误、`org.unixnu.nativemetal` 新子系统的拒绝记录。
  3. `icon_render.js`。
  4. nm-gpubench 5 轮 × 60 次（`NM_GPU_TIMESTAMPS=1`），与 cd80d 对比。
  5. `scripts/nm-ca-harness/upstream_feature_checks.js`：共享纹理往返与四种 16 位格式清屏，与 Apple M5 参考值对比（B5G6R5 `fc08`、A1BGR5 `fc11`、ABGR4 `f84f`、BGR5A1 `fe08`）。
  6. WindowServer 实时执行线程是否生效（线程调度策略）、Method 21 使用比例（`native_adreno_method_stats`）。

## cd81i 上机结果（2026-12-01 22:39 经用户同意 RAM 启动，On hardware）

- 预检 slot a、retry 5、unbootable no、3969 mV；`boot-sheng.py` 45 s 通过；SSH 地址同上次 m2v（不入库）。
- 用户退干净后台后跑（数据 `UniXNU/out/nm-perf/cd81i-gpubench/`）：
  - **nm-gpubench 5 轮 × 60 次（`NM_GPU_TIMESTAMPS=1`）**：5/5 PASS，7 个场景全过，错像素 0。GPU p50 与 cd80d 对比：
    - 1K 融合 0.151 ms（cd80d 0.150）；
    - **720p×64 帧缓冲混合 3.85 ms（cd80d 11.01，m2v 11.00）**，推测来自只读缓冲 `CAN_REORDER` 让常量参数缓冲进了 preamble；
    - 3K 模糊链 5.96 ms（cd80d 5.94）；
    - 1K 融合墙钟 p95 0.349 ms（cd80d 0.513）。
  - **新功能检查**：`upstream_feature_checks.js` 共享纹理往返成功；四种 16 位格式清屏的 texel 与 Apple M5 参考值逐个一致（`fc08`/`fc11`/`f84f`/`fe08`）。
  - **Method 21**：`[adreno methods]` 21 号 16834 次、失败 0；19 号、5 号 0 次，即用户态移植版对 cd78 内核全部走 Method 21。6 号有 237 次非零返回（待与旧镜像对比）。
  - **WindowServer**：8 个线程优先级 79R。
  - **驱动日志**：开机至今 emit 失败 0、命令缓冲错误 0（`org.unixnu.nativemetal` 子系统无拒绝记录）。
  - **icon_render.js**：Music 4 / 活动监视器 15 / Safari 12（cd80c 是 7/16/13）。
    - 加了 `SAVE_DIR` 和 `SIZE` 后看图：macOS 27 的 Music 图标是白底黑音符，Mac 参考也只有 9 个色桶。
    - **但用未缓存尺寸（197 pt）新渲染的图标，白底和音符上有散落的白色斑点，Mac 渲染干净**。是移植改动引入还是上游底子本来就有，待比对。
- 用户目视验收（台前调度、玻璃、黑块）：结果尚未报告。

## 提交（2026-12-01 23:xx，用户：“测完后，将最新进度提远端pr”）

- 用户对 cd81i 目视回复“没再出现问题”，未选择用 cd80c 比对图标斑点；斑点作为未二分的已知问题写进 PR 和 LLM-Docs。
- **NativeMetal #31–#60**（从 fork `zus12873/NativeMetal` 同名分支提到 `feat/a740-bringup`）。说明由各分支自己的提交说明、主机验证、集成镜像实机结果、依赖与合并注意事项组成（生成脚本在会话 scratchpad `prs/`，不入库）。

  - #31 `build/pm4-allow-fno-exceptions`
  - #32 `test/air-null-const-load-expectation`
  - #33 `fix/fb-fetch-fs-tex-ordering`
  - #34 `feat/packed16-pixel-formats`
  - #35 `perf/gmem-unpadded-linear-rt`
  - #36 `perf/onedraw-sysmem-load-store`
  - #37 `perf/gmem-scissor-clip`
  - #38 `perf/pm4-bo-ref-index`
  - #39 `perf/pm4-packet-fast-path`
  - #40 `fix/air-sibling-visible-functions`
  - #41 `fix/air-sccp-fc-pruning`
  - #42 `feat/air-fc-manifest`
  - #43 `fix/air-resource-array-args`
  - #44 `perf/air-readonly-ssbo-half2`
  - #45 `test/objc-runtime-harness`
  - #46 `fix/macos27-selector-coverage`
  - #47 `feat/unified-log-diagnostics`
  - #48 `fix/linked-functions-groups`
  - #49 `fix/linked-functions-preloaded-libs`
  - #50 `perf/library-spec-cache`
  - #51 `feat/shared-texture-handle`
  - #52 `fix/bindless-reflected-slot-bounds`
  - #53 `feat/pipeline-reflection`
  - #54 `fix/coreimage-imagefilter-spi`
  - #55 `perf/objc-lease-cow`
  - #56 `perf/air-compiler-lock`
  - #57 `perf/async-compile-qos`
  - #58 `perf/ws-rt-sync`
  - #59 `perf/rust-plan-arena-pool`
  - #60 `feat/submit-manifest-flex`
- **UniXNU/Adreno740 #33**：`feat/submit-manifest-flex`（`124a74f` + `2e63cfe`），对应 NativeMetal #60。内核态 `build-arm-driver.py` 未跑，已在说明里写明。
- #20–#29 说明里补了“集成镜像上机”一节；LLM-Docs #8 加了 #31–#60 和 Adreno740 #33 的行与实机结果（`c1fc438`）。
- 提交前查重：上游新开的 #30（A750 AAA）逐项核对过，没有重复（见 HANDOFF）。
- 构建卷在提交期间自己掉了一次（附件失效，`verifyVolume` 报 superblock invalid）。detach 后重新 attach 就正常挂上了，数据都在。

## 注意

- 外置盘 `12873` 和 `/Volumes/UniXNUBuild` 在用户换平板插口时断开了，构建镜像前要重新接上并 `hdiutil attach`。PR 的 `cargo` 构建目录放在会话 scratchpad。
