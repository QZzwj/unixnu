// cs_gridstride [runs]
// Grid-stride compute loops: a small grid covers a 640x360 texture by stepping each thread with the grid size, read from
// one of the Metal grid built-ins. Several dispatches with different grid sizes run back to back in one encoder, so a
// built-in that is not refreshed per dispatch (stale driver constant) leaves pixels unwritten. Each line reports pixels
// that do not hold the expected value; an Apple GPU reports 0 everywhere.
// Build: scripts/nm-ca-harness/build_cs_gridstride.sh (arm64e, 4 KiB code pages, runs on the tablet).
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

static NSString *const kSrc =
    @"#include <metal_stdlib>\nusing namespace metal;\n"
    "static float4 val(uint2 p) { return float4(float(p.x & 255u), float(p.y & 255u), float((p.x ^ p.y) & 255u), 255.0) / 255.0; }\n"
    "kernel void k_tpg(texture2d<float, access::write> t [[texture(0)]], uint2 gid [[thread_position_in_grid]],\n"
    "                  uint2 tpg [[threads_per_grid]]) {\n"
    "  for (uint y = gid.y; y < t.get_height(); y += tpg.y) for (uint x = gid.x; x < t.get_width(); x += tpg.x) t.write(val(uint2(x, y)), uint2(x, y)); }\n"
    "kernel void k_tgpg(texture2d<float, access::write> t [[texture(0)]], uint2 gid [[thread_position_in_grid]],\n"
    "                   uint2 tgpg [[threadgroups_per_grid]], uint2 tptg [[threads_per_threadgroup]]) {\n"
    "  uint2 s = tgpg * tptg;\n"
    "  for (uint y = gid.y; y < t.get_height(); y += s.y) for (uint x = gid.x; x < t.get_width(); x += s.x) t.write(val(uint2(x, y)), uint2(x, y)); }\n";

static size_t bad_pixels(id<MTLBuffer> b, size_t bpr, size_t W, size_t H) {
    size_t bad = 0;
    const uint8_t *p = b.contents;
    for (size_t y = 0; y < H; y++)
        for (size_t x = 0; x < W; x++) {
            const uint8_t *px = p + y * bpr + x * 4;  // BGRA
            if (px[2] != (x & 255) || px[1] != (y & 255) || px[0] != ((x ^ y) & 255) || px[3] != 255) bad++;
        }
    return bad;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        int runs = argc > 1 ? atoi(argv[1]) : 2;
        const size_t W = 640, H = 360, BPR = 2560;
        id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
        id<MTLCommandQueue> q = [dev newCommandQueue];
        NSError *err = nil;
        id<MTLLibrary> lib = [dev newLibraryWithSource:kSrc options:nil error:&err];
        if (!lib) { fprintf(stderr, "compile failed: %s\n", err.localizedDescription.UTF8String); return 1; }
        id<MTLComputePipelineState> pTpg = [dev newComputePipelineStateWithFunction:[lib newFunctionWithName:@"k_tpg"] error:&err];
        id<MTLComputePipelineState> pTgpg = [dev newComputePipelineStateWithFunction:[lib newFunctionWithName:@"k_tgpg"] error:&err];
        if (!pTpg || !pTgpg) { fprintf(stderr, "pipeline failed\n"); return 1; }
        MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                      width:W height:H mipmapped:NO];
        td.usage = MTLTextureUsageShaderWrite;
        td.storageMode = MTLStorageModeShared;
        // grid shapes: {threadgroups or threads x, y, tg x, tg y, use dispatchThreads}
        const struct { int gx, gy, tx, ty, threads; const char *name; } shapes[] = {
            {4, 2, 16, 8, 0, "threadgroups 4x2 of 16x8"},
            {2, 6, 32, 4, 0, "threadgroups 2x6 of 32x4"},
            {64, 16, 16, 8, 1, "dispatchThreads 64x16, tg 16x8"},
            {60, 15, 16, 8, 1, "dispatchThreads 60x15 (non-uniform), tg 16x8"},
            {40, 90, 8, 8, 0, "threadgroups 40x90 of 8x8 (covers all)"},
        };
        const int n = (int)(sizeof(shapes) / sizeof(shapes[0]));
        for (int r = 0; r < runs; r++) {
            for (int pi = 0; pi < 2; pi++) {
                id<MTLComputePipelineState> pso = pi ? pTgpg : pTpg;
                NSMutableArray *bufs = [NSMutableArray array];
                id<MTLCommandBuffer> cb = [q commandBuffer];
                id<MTLComputeCommandEncoder> ce = [cb computeCommandEncoder];
                [ce setComputePipelineState:pso];
                for (int i = 0; i < n; i++) {
                    id<MTLBuffer> b = [dev newBufferWithLength:BPR * H options:MTLResourceStorageModeShared];
                    [bufs addObject:b];
                    [ce setTexture:[b newTextureWithDescriptor:td offset:0 bytesPerRow:BPR] atIndex:0];
                    if (shapes[i].threads)
                        [ce dispatchThreads:MTLSizeMake(shapes[i].gx, shapes[i].gy, 1)
                            threadsPerThreadgroup:MTLSizeMake(shapes[i].tx, shapes[i].ty, 1)];
                    else
                        [ce dispatchThreadgroups:MTLSizeMake(shapes[i].gx, shapes[i].gy, 1)
                            threadsPerThreadgroup:MTLSizeMake(shapes[i].tx, shapes[i].ty, 1)];
                }
                [ce endEncoding];
                [cb commit];
                [cb waitUntilCompleted];
                for (int i = 0; i < n; i++)
                    printf("run %d %s %-46s bad %zu/%zu%s\n", r, pi ? "tgpg*tptg" : "tpg      ", shapes[i].name,
                           bad_pixels(bufs[i], BPR, W, H), W * H, cb.status == MTLCommandBufferStatusCompleted ? "" : " (CB error)");
            }
        }
    }
    return 0;
}
