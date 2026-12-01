// vt_transfer <out.raw> [W H] [runs] [delay_ms]
// Convert a synthetic 4:2:0 full-range biplanar ('420f') pixel buffer to BGRA with VTPixelTransferSession, the
// VideoToolbox path that HEIF/HEVC image decoding uses (its Metal kernel is VTMTSComputeFunction), and write the BGRA
// result (rows top-down, W*4 bytes each). Luma Y(x,y) = (x * 3 + y * 5) & 255; chroma at (cx,cy):
// Cb = (cx * 7 + 40) & 255, Cr = (cy * 11 + 200) & 255. With runs > 1, also reports how many pixels differ between runs.
// delay_ms waits that long after the transfer returns before the CPU locks and reads the result (a pixel buffer the
// GPU has not finished writing shows up as black pixels, counted as "unwritten").
// Build: scripts/nm-ca-harness/build_vt_transfer.sh (arm64e, 4 KiB code pages, runs on the tablet).
#import <CoreVideo/CoreVideo.h>
#include <unistd.h>
#import <Foundation/Foundation.h>
#import <VideoToolbox/VideoToolbox.h>

static CVPixelBufferRef make_src(size_t W, size_t H) {
    NSDictionary *attrs = @{(id)kCVPixelBufferIOSurfacePropertiesKey: @{}};
    CVPixelBufferRef pb = NULL;
    if (CVPixelBufferCreate(NULL, W, H, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, (__bridge CFDictionaryRef)attrs, &pb))
        return NULL;
    CVPixelBufferLockBaseAddress(pb, 0);
    uint8_t *y = CVPixelBufferGetBaseAddressOfPlane(pb, 0);
    size_t ys = CVPixelBufferGetBytesPerRowOfPlane(pb, 0);
    for (size_t r = 0; r < H; r++)
        for (size_t c = 0; c < W; c++) y[r * ys + c] = (uint8_t)((c * 3 + r * 5) & 255);
    uint8_t *uv = CVPixelBufferGetBaseAddressOfPlane(pb, 1);
    size_t us = CVPixelBufferGetBytesPerRowOfPlane(pb, 1);
    for (size_t r = 0; r < (H + 1) / 2; r++)
        for (size_t c = 0; c < (W + 1) / 2; c++) {
            uv[r * us + c * 2] = (uint8_t)((c * 7 + 40) & 255);
            uv[r * us + c * 2 + 1] = (uint8_t)((r * 11 + 200) & 255);
        }
    CVPixelBufferUnlockBaseAddress(pb, 0);
    return pb;
}

static int g_delay_ms;
static NSData *convert(VTPixelTransferSessionRef s, CVPixelBufferRef src, size_t W, size_t H) {
    NSDictionary *attrs = @{(id)kCVPixelBufferIOSurfacePropertiesKey: @{}};
    CVPixelBufferRef dst = NULL;
    if (CVPixelBufferCreate(NULL, W, H, kCVPixelFormatType_32BGRA, (__bridge CFDictionaryRef)attrs, &dst)) return nil;
    OSStatus st = VTPixelTransferSessionTransferImage(s, src, dst);
    if (st) { fprintf(stderr, "transfer failed %d\n", (int)st); CVPixelBufferRelease(dst); return nil; }
    if (g_delay_ms > 0) usleep((useconds_t)g_delay_ms * 1000u);
    CVPixelBufferLockBaseAddress(dst, kCVPixelBufferLock_ReadOnly);
    const uint8_t *p = CVPixelBufferGetBaseAddress(dst);
    size_t bpr = CVPixelBufferGetBytesPerRow(dst);
    NSMutableData *out = [NSMutableData dataWithLength:W * H * 4];
    for (size_t r = 0; r < H; r++) memcpy((uint8_t *)out.mutableBytes + r * W * 4, p + r * bpr, W * 4);
    CVPixelBufferUnlockBaseAddress(dst, kCVPixelBufferLock_ReadOnly);
    CVPixelBufferRelease(dst);
    return out;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc < 2) { fprintf(stderr, "usage: vt_transfer <out.raw> [W H] [runs]\n"); return 2; }
        size_t W = argc > 3 ? (size_t)atoi(argv[2]) : 640, H = argc > 3 ? (size_t)atoi(argv[3]) : 360;
        int runs = argc > 4 ? atoi(argv[4]) : 1;
        g_delay_ms = argc > 5 ? atoi(argv[5]) : 0;
        CVPixelBufferRef src = make_src(W, H);
        if (!src) { fprintf(stderr, "source buffer failed\n"); return 1; }
        VTPixelTransferSessionRef s = NULL;
        if (VTPixelTransferSessionCreate(NULL, &s)) { fprintf(stderr, "session failed\n"); return 1; }
        NSData *first = nil;
        for (int i = 0; i < runs; i++) {
            NSData *d = convert(s, src, W, H);
            if (!d) return 1;
            size_t black = 0;
            for (size_t k = 0; k < W * H; k++) {
                const uint8_t *px = (const uint8_t *)d.bytes + k * 4;
                if (!px[0] && !px[1] && !px[2]) black++;
            }
            printf("run %d: unwritten (black) %zu/%zu\n", i, black, W * H);
            if (!first) { first = d; [d writeToFile:@(argv[1]) atomically:YES]; continue; }
            size_t diff = 0;
            const uint8_t *a = first.bytes, *b = d.bytes;
            for (size_t k = 0; k < W * H; k++) if (memcmp(a + k * 4, b + k * 4, 4)) diff++;
            printf("run %d: %zu/%zu pixels differ from run 0\n", i, diff, W * H);
        }
        printf("wrote %s (%zux%zu BGRA)\n", argv[1], W, H);
        VTPixelTransferSessionInvalidate(s);
        CFRelease(s);
        CVPixelBufferRelease(src);
    }
    return 0;
}
