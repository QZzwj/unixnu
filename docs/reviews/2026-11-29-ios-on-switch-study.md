# What NativeMetal can learn from ios-on-switch-lmao (2026-11-29)

The user named [brunostjohn/ios-on-switch-lmao](https://github.com/brunostjohn/ios-on-switch-lmao) as a reference for NativeMetal. It ports iPadOS to the Nintendo Switch, and it has its own native Metal driver for the Maxwell GM20B GPU.

- **Local clone:** `../ios-on-switch-lmao`, next to this workspace and not inside it, at `e3f17fb2a`.
- **Where the driver is:** `drivers/TegraGM20BMetal`, with `drivers/TegraGM20B` on the kernel side. Together they are about 500k lines, with 2,655 commits since 2026-11-05.
- **Stale doc:** `docs/how-it-works.mdx` still describes the older metal2vulkan + NVK path.
- **Searching it:** each commit subject states one behaviour, so `git log -i --grep '<topic>'` is the quickest way in.

**Licence.** The project's own code is GPL-2.0-only. Its `NOTICE` says so, even though individual driver files carry MIT SPDX headers. NativeMetal declares MIT.
- We take ideas only and reimplement them.
- No code goes into NativeMetal or into upstream PRs.
- Each commit message names the source of the idea.

Two read-only studies were done by subagents. In the summaries below, ioS paths are relative to the ios-on-switch repo, and NM line numbers are for `NativeAdrenoMetalV2.mm` at `23e05ec`. The studies' claims have not all been re-checked one by one; check each item against the code and on the tablet before acting on it.

## A. Metal semantics and resources

### 1. No-copy buffers and textures made from buffers

**What ioS does**
- No-copy buffers: the kernel imports whole pages around the pointer, and the buffer's GPU address is the caller's first byte (`memory.cpp:1204-1236`, `952840e0b`). This is the same as NM `f2ba281`.
- Textures over a buffer: an offset or pitch that is not a multiple of 16 gives nil. One that is a multiple of 16 but not of the hardware's alignment gets a shadow texture.
  - The copy engine refreshes the shadow before every pass that samples it.
  - Writes are copied back after the pass.
  - Evidence: `surface_textures.cpp:224-262`, `TegraGM20BMetalRangeStep.mm:23-55`, `0ddec4662`.

**What they found about clients (iOS 27 builds)**
- IconRendering's no-copy pointers sat at page offsets 0x0 and 0xa00, both 64-byte aligned.
- `iosurfaceReadOnlyTextureAlignmentBytes` must stay at 16: QuartzCore uses it as the server's row alignment, and a wrong value blanked Safari's images and widgets.

**For NM**
- NM returns nil for anything not 64-byte aligned (`:5563`).
- Suggestion: add a 64-byte-pitched shadow for the 16-but-not-64 case, built on the staging path from `034c34b`.

### 2. Cross-process shared events

**What ioS does**
- Every `MTLEvent` and `MTLSharedEvent` wraps Apple's private `IOSurfaceSharedEvent`, which is backed by a Mach port (`SwitchSharedEvent.mm:31-140`, `94bff89f3`). That makes these work:
  - `newSharedEventHandle`
  - `newSharedEventWithHandle:`
  - `-IOSurfaceSharedEvent`
  - listeners
- Options other than zero return nil. QuartzCore 27 calls `newSharedEventWithOptions:2` and `CA::shared_event_submit`, and treats nil as "feature absent" (`ba8c1d1bc`).

**Behaviour they measured on Apple hardware**
- An untimed wait that blocks its queue for 5 s fails its command buffer with `MTLCommandBufferErrorTimeout` (`30d344d7d`).
- A timed wait carries on once its limit passes.
- A failed signal still raises the event's value.

**For NM**
- NM returns nil for handles and for `IOSurfaceSharedEvent` (`:9232`, `:21498`).
- NM ignores `timeout:` (`:11163`).
- NM's CPU wait gives up after 10 s.

### 3. Tiled textures

- ioS keeps IOSurfaces block-linear (Maxwell's tiled layout). A CPU lock remaps them to an untiled scratch copy, and an XNU VM-fault hook catches readers that don't take the lock (`59017bfa5`). This is Maxwell-specific; NM keeps IOSurfaces linear.
- Blits skip shapes that only Metal's validation layer would reject, writing one log line. A command buffer fails only where Apple's own driver fails it (`TegraGM20BMetalBlitRules.h:33-37`).

### 4. Render-pass semantics

- **Deferred store actions:** `setColorStoreAction:` and `setDepthStoreAction:` overwrite the pass's store action before it is encoded. Unknown plus a resolve texture is planned as a possible resolve (`TegraGM20BMetalRenderEncoder.mm:23-73`).
- **MSAA resolve:** colour, depth and stencil resolve were wired up for WebGL/ANGLE (`23194b1ae`).
- **NM:** the store-action setters are no-ops, and depth/stencil `resolveTexture` fails the command buffer (`:12445`, `:12516`).
- **Constant buffers:**
  - ioS binds at the offset rounded down to the hardware alignment and passes the remainder in a root word that the shader adds (`residual.h`).
  - There is no staging copy and no size cap.
  - The NM equivalent would add a per-binding offset in NIR before ir3 lowers the load. This would replace `4070f79`'s staging and its 256 KiB cap; check how it affects ir3's promotion of UBO ranges.
- **LOD clamps and dynamic stride:** equivalent to NM `18a3ba5` and `2641892`.

### 5. Client-specific findings

- **Refusal logging:** every nil names its reason, one log line per process per reason (`TegraGM20BMetalSurfaceRefusals.mm`).
- **Core Animation's catch-all shader:** `CA_DISABLE_GENERIC_SHADERS=1` stops Core Animation from drawing its roughly 44k-instruction catch-all shader while a specialised one builds (`d74e70f0e`, `c2286b420`).
  - ioS sets it for backboardd and then for every process.
  - Whether macOS QuartzCore honours it is unverified.
  - It is a cheap A/B test for the menu and Music streaks.
- **RenderBox:**
  - Samples icons with `MTLSamplerMinMagFilterCubic`. NM maps every filter other than linear to nearest (`:21170`), while the A740 has `A6XX_TEX_CUBIC`.
  - Pipeline libraries refused with file-not-found send callers to the metallib; NM does the same.
- **IconServices:** ioS keeps one icon cache per GPU build (`62606a506`, `be0961e89`).
- **WebKit's GPU process:**
  - Its shader cache lives in the container's `Library/Caches`, with `sandbox_check` before each path (`TegraGM20BMetalPlugin.mm:190-230`).
  - Shared textures are wrapped over IOSurfaces with `MTLSharedTextureHandle`. NM returns nil here.

**Study ranking for NM**
1. Deferred store actions plus depth/stencil resolve.
2. Shared events over `IOSurfaceSharedEvent`, with the 5 s and timeout semantics.
3. A/B test of `CA_DISABLE_GENERIC_SHADERS=1` against the streaks.
4. Shadow textures for 16-byte-aligned buffer textures.
5. Constant-buffer remainder binding, and cubic filtering.

## B. Performance and CPU overhead

**Measured gains in ioS**
- **Cached GPU memory for shared buffers** (`806f8d304`): an atomic test went from 437 ms to 1.6 ms, and a Core Animation state from 753 µs to 451 µs.
- **One kernel-built shader image shared by all processes** (`904016931`): 8.62 s less memory wiring at boot.
- **Smaller encoders** (`59017bfa5`): from about 4.8 KB to 240 B, 75% fewer retains, and 73% fewer instructions to rebuild a pass.
- **CPU budgets per frame and per draw:** limits of 1 µs to record a draw, 1.5 µs to encode it, 0 allocations per encode, and 1.2 ms per frame (`apps/hwtest/tests/FrameRecordCostTest.swift:25`). The tests count calls, locks, allocations and retains rather than timing them (`drivers/TegraGM20BMetal/test/record_cost_test.cpp`).

**Where NM stands, by area**
- **Recording:**
  - Any single bind sets one shared dirty flag. The next draw then walks every slot of both stages, rebuilds texture descriptors, allocates 5 vectors and runs `_recordCommandAccesses` under a lock with a linear dedup scan (`:15838`, `:16059`, `:16182`, `:10538`).
  - `nm_v2_state()` is a weak load plus `objc_getAssociatedObject` on hot paths (`:3834`).
- **Locks:** `nm_v2_batch_commit` holds the device-wide mutex while it plans, generates PM4, uploads and submits (`rust/native-metal-v2-ffi/src/lib.rs:4640-4890`). Allocation holds it across the kernel calls (`lib.rs:705`). ioS drops its locks across kernel calls (`808a16c7c`).
- **Completion:** two kernel calls per command buffer, wait-fence then status, with no shortcut when the fence has already been reached (`lib.rs:4920-4995`).
- **Memory:** one kernel allocation per `MTLBuffer` and per pipeline stage. ioS carves buffers from chunks and zeroes freed ranges with the copy engine (`29adcb22b`, `57237bad9`).
- **Shaders:**
  - NM's seed covers 5 frameworks and only the no-constant variant (`UniXNU/scripts/build-native-metal-plugin.py:48-56`).
  - The writable cache is per process, in its temp directory (`:86`).
  - Each lookup re-parses the library and computes a SHA-256 (`cpp/air-to-nir/src/air_cache.cpp:402-442, 829-885`).
  - There is one global compiler mutex (`:8113`).
  - ioS seeds from every metallib in the OS image plus the pipeline keys actually used on the device (`gpu/seed/README.md`), and runs a compiler pool with priority lanes (`f78e9807d`).
- **Barriers:** NM's framebuffer-fetch reads do a full flush and wait-for-idle on every draw after the first (`:16349`). LRZ is off (`cpp/pm4-a740/src/sysmem_3d.cpp:2195`).
- **Kernel:** UniXNU's Adreno740 driver serialises all clients on one dispatch lock (`NativeAdrenoPublish.cpp:987`), and its ring-idle wait polls every 10 µs.

**Study ranking for NM**
1. Per-stage, per-slot dirty tracking, with texture descriptors cached on the texture.
2. Shorter lock hold in commit and allocation.
3. Cheaper completion.
4. Shader cache: use the hash the library already stores, one system-wide cache directory, start the compiler lazily, and log on-device misses to grow the seed.
5. A shader heap.

**How to measure**
- **Host:** a benchmark shaped like a Core Animation frame, with counted calls, locks and allocations as the pass/fail criteria.
- **Device:** a fixed scripted scene, recording WindowServer CPU per frame, missed 120 Hz frames from the kernel trace, and kernel calls per command buffer.
- **A/B arms:** fastest of 5 runs after a warm-up; prove each setting took effect; restore the defaults afterwards.

## Observed on cd60-oc (2026-11-29), relevant to the above

- RenderBox in iconservicesagent logs "building pipeline … took ~1 s" for `path_exterior`, `filter_blur`, `primitive_image` and `filter_distance`. These pipelines are compiled at first use rather than seeded.
- "Safari Graphics and Media" (WebKit's GPU process) used 87% CPU shortly after boot; the cause has not been looked into.
