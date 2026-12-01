// ca_image_layer <image file> <out dir> [WxH ...]
// Composite an image file as CALayer contents with CARenderer into a Metal texture in this process (the Core Animation
// path the render server uses for image layers) and write each result as raw BGRA8 (<out>/<name>_<w>x<h>.rgba, rows
// top-down) for comparison with an Apple GPU run via raw_diff.py. Default sizes: 860x560 431x281 1720x1120.
// Build: scripts/nm-ca-harness/build_ca_image_layer.sh (arm64e, 4 KiB code pages, runs on the tablet).
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>

static int render_one(id<MTLDevice> dev, id<MTLCommandQueue> q, CGImageRef img, NSString *name, NSString *out,
                      NSUInteger W, NSUInteger H) {
    MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                  width:W height:H mipmapped:NO];
    td.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    td.storageMode = MTLStorageModePrivate;
    id<MTLTexture> tex = [dev newTextureWithDescriptor:td];
    if (!tex) { fprintf(stderr, "%s %lux%lu: newTexture failed\n", name.UTF8String, W, H); return 1; }
    CARenderer *r = [CARenderer rendererWithMTLTexture:tex options:@{kCARendererMetalCommandQueue: q}];
    CALayer *layer = [CALayer layer];
    layer.frame = CGRectMake(0, 0, W, H);
    layer.contents = (__bridge id)img;
    layer.contentsGravity = kCAGravityResizeAspectFill;
    layer.masksToBounds = YES;
    CGColorRef black = CGColorCreateSRGB(0, 0, 0, 1);
    layer.backgroundColor = black;
    CGColorRelease(black);
    r.layer = layer;
    r.bounds = CGRectMake(0, 0, W, H);
    [CATransaction flush];
    [r beginFrameAtTime:CACurrentMediaTime() timeStamp:NULL];
    [r addUpdateRect:r.bounds];
    [r render];
    [r endFrame];
    id<MTLBuffer> rb = [dev newBufferWithLength:W * H * 4 options:MTLResourceStorageModeShared];
    id<MTLCommandBuffer> cb = [q commandBuffer];
    id<MTLBlitCommandEncoder> bl = [cb blitCommandEncoder];
    [bl copyFromTexture:tex sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:MTLSizeMake(W, H, 1)
               toBuffer:rb destinationOffset:0 destinationBytesPerRow:W * 4 destinationBytesPerImage:W * H * 4];
    [bl endEncoding];
    [cb commit];
    [cb waitUntilCompleted];
    NSString *path = [out stringByAppendingPathComponent:[NSString stringWithFormat:@"%@_%lux%lu.rgba", name, W, H]];
    [[NSData dataWithBytes:rb.contents length:W * H * 4] writeToFile:path atomically:YES];
    printf("%s %lux%lu status=%ld\n", name.UTF8String, W, H, (long)cb.status);
    return cb.status == MTLCommandBufferStatusCompleted ? 0 : 1;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc < 3) { fprintf(stderr, "usage: ca_image_layer <image> <out dir> [WxH ...]\n"); return 2; }
        NSString *imgPath = @(argv[1]), *out = @(argv[2]);
        [[NSFileManager defaultManager] createDirectoryAtPath:out withIntermediateDirectories:YES attributes:nil error:nil];
        CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:imgPath], NULL);
        CGImageRef img = src ? CGImageSourceCreateImageAtIndex(src, 0, NULL) : NULL;
        if (!img) { fprintf(stderr, "cannot read %s\n", argv[1]); return 1; }
        id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
        id<MTLCommandQueue> q = [dev newCommandQueue];
        NSString *name = imgPath.lastPathComponent.stringByDeletingPathExtension;
        NSMutableArray<NSString *> *sizes = [NSMutableArray array];
        for (int i = 3; i < argc; i++) [sizes addObject:@(argv[i])];
        if (!sizes.count) [sizes addObjectsFromArray:@[@"860x560", @"431x281", @"1720x1120"]];
        int rc = 0;
        for (NSString *s in sizes) {
            NSArray<NSString *> *wh = [s componentsSeparatedByString:@"x"];
            rc |= render_one(dev, q, img, name, out, (NSUInteger)wh[0].integerValue, (NSUInteger)wh[1].integerValue);
        }
        CGImageRelease(img);
        CFRelease(src);
        return rc;
    }
}
