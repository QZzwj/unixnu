// Render AppKit Liquid Glass (NSGlassEffectView) offscreen through CARenderer + NativeMetal
// (run on the tablet via osascript -l JavaScript). Dumps BGRA8 raw frames to OUT_DIR/glass_<n>.raw.
// Scene (256x256): colourful striped background layer, a 160x80 glass capsule (cornerRadius 40) at (48,40),
// and an 80x80 circular glass button (cornerRadius 40) at (88,150).
ObjC.import('Foundation'); ObjC.import('AppKit'); ObjC.import('QuartzCore'); ObjC.import('CoreGraphics');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('CACurrentMediaTime', ['double', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('CGColorCreateSRGB', ['id', ['double', 'double', 'double', 'double']]);
function msgVoid(o, n) { ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL']]); $.objc_msgSend(o, $.sel_registerName(n)); }
function msgBeginFrame(r, t) {
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'double', 'void*']]);
  $.objc_msgSend(r, $.sel_registerName('beginFrameAtTime:timeStamp:'), t, null);
}
function msgAddUpdateRect(r, w, h) {
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'CGRect']]);
  $.objc_msgSend(r, $.sel_registerName('addUpdateRect:'), $.CGRectMake(0, 0, w, h));
}
function set(o, k, v) { o.setValueForKey(v, k); }
var env = $.NSProcessInfo.processInfo.environment;
var outDir = ObjC.unwrap(env.objectForKey('OUT_DIR')) || '/private/tmp/nm-glass';
var frames = parseInt(ObjC.unwrap(env.objectForKey('FRAMES')) || '10');
$.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(outDir, true, $(), $());
var W = 256, H = 256;
var GlassCls = $.NSClassFromString('NSGlassEffectView');
console.log('NSGlassEffectView class: ' + (GlassCls.isNil() ? 'missing' : 'ok'));

var dev = $.MTLCreateSystemDefaultDevice();
var buf = dev.newBufferWithLengthOptions(W * H * 4, 0);
var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, W, H, false);
set(td, 'usage', $(5)); set(td, 'storageMode', $(0));
var tex = buf.newTextureWithDescriptorOffsetBytesPerRow(td, 0, W * 4);
var rr = $.CARenderer.rendererWithMTLTextureOptions(tex, $.NSDictionary.dictionary);

msgVoid($.CATransaction, 'begin');
var root = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, W, H));
set(root, 'wantsLayer', $(true));
// Striped background so blur/refraction is visible.
for (var i = 0; i < 8; ++i) {
  var stripe = $.CALayer.layer;
  set(stripe, 'frame', $.NSValue.valueWithRect($.NSMakeRect(i * 32, 0, 32, H)));
  set(stripe, 'backgroundColor', $.CGColorCreateSRGB((i % 3) / 2, ((i + 1) % 3) / 2, ((i + 2) % 3) / 2, 1));
  root.layer.addSublayer(stripe);
}
function glass(x, y, w, h, radius) {
  var g = GlassCls.alloc.initWithFrame($.NSMakeRect(x, y, w, h));
  set(g, 'cornerRadius', $(radius));
  root.addSubview(g);
  return g;
}
glass(48, 40, 160, 80, 40);
glass(88, 150, 80, 80, 40);
root.layoutSubtreeIfNeeded; root.displayIfNeeded;
set(rr, 'layer', root.layer);
set(rr, 'bounds', $.NSValue.valueWithRect($.NSMakeRect(0, 0, W, H)));
msgVoid($.CATransaction, 'commit'); msgVoid($.CATransaction, 'flush');
console.log('layer tree: ' + ObjC.unwrap(root.layer.sublayers.count) + ' sublayers');
for (var f = 0; f < frames; ++f) {
  msgBeginFrame(rr, $.CACurrentMediaTime()); msgAddUpdateRect(rr, W, H);
  msgVoid(rr, 'render'); msgVoid(rr, 'endFrame');
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.3));
  msgVoid($.CATransaction, 'flush');
  if (f == 0 || f == frames - 1)
    $.NSData.dataWithBytesLength(buf.contents, W * H * 4).writeToFileAtomically(outDir + '/glass_' + f + '.raw', true);
}
console.log('done');
