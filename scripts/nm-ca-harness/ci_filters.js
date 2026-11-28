// CoreImage on NativeMetal: render a few built-in CIFilters into a buffer-backed BGRA8 texture and print the
// centre pixel per filter (run on the tablet via osascript -l JavaScript). CI's stitched-kernel failures show up
// in the unified log as "Metal library creation failed: ... MTLFunctionStitching ...".
ObjC.import('Foundation'); ObjC.import('CoreImage'); ObjC.import('CoreGraphics');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('CGColorSpaceCreateWithName', ['id', ['id']]);
function set(o, k, v) { o.setValueForKey(v, k); }
var W = 64, H = 64;
var dev = $.MTLCreateSystemDefaultDevice();
var q = dev.newCommandQueue;
var ctx = $.CIContext.contextWithMTLCommandQueue(q);
var cs = $.CGColorSpaceCreateWithName($('kCGColorSpaceSRGB'));
// Source: red/green checker 64x64 built by CIFilter itself (no CPU pixel upload needed).
var checker = $.CIFilter.filterWithName('CICheckerboardGenerator');
set(checker, 'inputColor0', $.CIColor.colorWithRedGreenBlue(1, 0, 0));
set(checker, 'inputColor1', $.CIColor.colorWithRedGreenBlue(0, 1, 0));
set(checker, 'inputWidth', $(8));
var src = checker.outputImage.imageByCroppingToRect($.CGRectMake(0, 0, W, H));
var filters = (ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('FILTERS')) ||
  'none,CIGaussianBlur,CIColorMatrix,CIColorControls,CISourceOverCompositing,CIExposureAdjust,CIVibrance').split(',');
filters.forEach(function (fname) {
  var img = src;
  if (fname !== 'none') {
    var f = $.CIFilter.filterWithName(fname);
    if (f.isNil()) { console.log(fname + ': no such filter'); return; }
    set(f, 'inputImage', src);
    if (fname === 'CISourceOverCompositing') set(f, 'inputBackgroundImage', src);
    if (fname === 'CIGaussianBlur') set(f, 'inputRadius', $(4));
    img = f.outputImage.imageByCroppingToRect($.CGRectMake(0, 0, W, H));
  }
  var buf = dev.newBufferWithLengthOptions(W * H * 4, 0);
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, W, H, false);
  set(td, 'usage', $(7)); set(td, 'storageMode', $(0));
  var tex = buf.newTextureWithDescriptorOffsetBytesPerRow(td, 0, W * 4);
  var cb = q.commandBuffer;
  ctx.renderToMTLTextureCommandBufferBoundsColorSpace(img, tex, cb, $.CGRectMake(0, 0, W, H), cs);
  cb.commit; cb.waitUntilCompleted;
  var px = $.NSData.dataWithBytesLength(buf.contents, W * H * 4).subdataWithRange($.NSMakeRange(((H / 2) * W + W / 2) * 4, 4));
  console.log(fname + ': status=' + cb.status + ' centreBGRA=' + ObjC.unwrap(px.base64EncodedStringWithOptions(0)));
});
