// cs_iosurface [W H] [runs]
// A compute kernel writes every pixel of a BGRA texture (texture.write, 16x16 threadgroups, value derived from (x,y)),
// then the result is checked three ways:
//   A  IOSurface-backed texture, CPU reads through IOSurfaceLock (how VideoToolbox / CoreVideo consumers read results)
//   B  the same IOSurface texture copied by a GPU blit into a shared MTLBuffer, CPU reads the buffer
//   C  a texture backed by a shared MTLBuffer, CPU reads the buffer
// Each line reports pixels that do not hold the expected value. Compare a tablet run with an Apple GPU Mac (all 0).
// Build: scripts/nm-ca-harness/build_cs_iosurface.sh (arm64e, 4 KiB code pages, runs on the tablet).
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>

static NSString *const kSrc =
    @"#include <metal_stdlib>\nusing namespace metal;\n"
    "kernel void fill(texture2d<float, access::write> t [[texture(0)]], uint2 gid [[thread_position_in_grid]]) {\n"
    "  if (gid.x >= t.get_width() || gid.y >= t.get_height()) return;\n"
    "  t.write(float4(float(gid.x & 255u) / 255.0, float(gid.y & 255u) / 255.0, float((gid.x ^ gid.y) & 255u) / 255.0, 1.0), gid);\n"
    "}\n";

static size_t count_bad(const uint8_t *p, size_t bpr, size_t W, size_t H) {
    size_t bad = 0;
    for (size_t y = 0; y < H; y++)
        for (size_t x = 0; x < W; x++) {
            const uint8_t *px = p + y * bpr + x * 4;  // BGRA in memory
            if (px[2] != (x & 255) || px[1] != (y & 255) || px[0] != ((x ^ y) & 255) || px[3] != 255) bad++;
        }
    return bad;
}

static void dispatch_fill(id<MTLCommandBuffer> cb, id<MTLComputePipelineState> pso, id<MTLTexture> t, size_t W, size_t H) {
    id<MTLComputeCommandEncoder> ce = [cb computeCommandEncoder];
    [ce setComputePipelineState:pso];
    [ce setTexture:t atIndex:0];
    [ce dispatchThreadgroups:MTLSizeMake((W + 15) / 16, (H + 15) / 16, 1) threadsPerThreadgroup:MTLSizeMake(16, 16, 1)];
    [ce endEncoding];
}

int main(int argc, char **argv) {
    @autoreleasepool {
        size_t W = argc > 2 ? (size_t)atoi(argv[1]) : 640, H = argc > 2 ? (size_t)atoi(argv[2]) : 360;
        int runs = argc > 3 ? atoi(argv[3]) : 3;
        id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
        id<MTLCommandQueue> q = [dev newCommandQueue];
        NSError *err = nil;
        id<MTLLibrary> lib = [dev newLibraryWithSource:kSrc options:nil error:&err];
        id<MTLComputePipelineState> pso = lib ? [dev newComputePipelineStateWithFunction:[lib newFunctionWithName:@"fill"] error:&err] : nil;
        if (!pso) { fprintf(stderr, "pipeline failed: %s\n", err.localizedDescription.UTF8String); return 1; }
        MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                      width:W height:H mipmapped:NO];
        td.usage = MTLTextureUsageShaderWrite | MTLTextureUsageShaderRead;
        for (int r = 0; r < runs; r++) {
            IOSurfaceRef s = IOSurfaceCreate((__bridge CFDictionaryRef)@{
                (id)kIOSurfaceWidth: @(W), (id)kIOSurfaceHeight: @(H), (id)kIOSurfaceBytesPerElement: @4,
                (id)kIOSurfacePixelFormat: @((uint32_t)'BGRA')});
            id<MTLTexture> st = [dev newTextureWithDescriptor:td iosurface:s plane:0];
            size_t sbpr = IOSurfaceGetBytesPerRow(s);
            id<MTLBuffer> rb = [dev newBufferWithLength:W * H * 4 options:MTLResourceStorageModeShared];
            size_t cbpr = (W * 4 + 255) & ~(size_t)255;
            id<MTLBuffer> cbuf = [dev newBufferWithLength:cbpr * H options:MTLResourceStorageModeShared];
            MTLTextureDescriptor *tdc = [td copy];
            tdc.storageMode = MTLStorageModeShared;
            id<MTLTexture> ct = [cbuf newTextureWithDescriptor:tdc offset:0 bytesPerRow:cbpr];

            id<MTLCommandBuffer> cb = [q commandBuffer];
            dispatch_fill(cb, pso, st, W, H);
            dispatch_fill(cb, pso, ct, W, H);
            [cb commit];
            [cb waitUntilCompleted];
            IOSurfaceLock(s, kIOSurfaceLockReadOnly, NULL);
            size_t a = count_bad(IOSurfaceGetBaseAddress(s), sbpr, W, H);
            IOSurfaceUnlock(s, kIOSurfaceLockReadOnly, NULL);
            size_t c = count_bad(cbuf.contents, cbpr, W, H);

            id<MTLCommandBuffer> cb2 = [q commandBuffer];
            id<MTLBlitCommandEncoder> bl = [cb2 blitCommandEncoder];
            [bl copyFromTexture:st sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:MTLSizeMake(W, H, 1)
                       toBuffer:rb destinationOffset:0 destinationBytesPerRow:W * 4 destinationBytesPerImage:W * H * 4];
            [bl endEncoding];
            [cb2 commit];
            [cb2 waitUntilCompleted];
            size_t b = count_bad(rb.contents, W * 4, W, H);
            printf("run %d: A iosurface+lock bad %zu | B iosurface->blit bad %zu | C shared-buffer texture bad %zu  (of %zu, status %ld/%ld)\n",
                   r, a, b, c, W * H, (long)cb.status, (long)cb2.status);
            CFRelease(s);
        }
    }
    return 0;
}
