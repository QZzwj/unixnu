// Offscreen CoreAnimation -> CARenderer -> NativeMetal harness (run on the tablet via osascript -l JavaScript).
// Renders small scenes with Apple's own CA Metal renderer and dumps raw BGRA8 pixels to OUT_DIR/<scene>.raw.
// Usage on tablet: env OUT_DIR=/private/tmp/nm-harness [SCENES=a,b] [NATIVE_METAL_*=..] \
//                    /usr/bin/osascript -l JavaScript - < ca_scenes.js
//
// JXA bridging notes (macOS 27.3, all observed on the tablet):
//  - CG objects must come from bindFunction with an 'id' return type: NSColor.CGColor / NSBezierPath.CGPath are
//    bridged as untyped pointers and fault with a PAC failure inside -[CALayer setBackgroundColor:].
//  - +[CATransaction begin|commit|flush] and -[CARenderer render|endFrame] resolve to undefined (silently no-op),
//    and -beginFrameAtTime:timeStamp: cannot be typed (CVTimeStamp nests CVSMPTETime): send them via objc_msgSend.
//  - Plain property assignment on CA objects can silently do nothing: use KVC (setValue:forKey:).
//  - The layer must be attached to the renderer INSIDE an explicit, committed and flushed transaction (no run loop).
//  - Read pixels back through a buffer-backed texture: -getBytes:... receives a temporary copy of mutableBytes.
ObjC.import('Foundation'); ObjC.import('QuartzCore'); ObjC.import('CoreGraphics');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('CACurrentMediaTime', ['double', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('CGColorCreateSRGB', ['id', ['double', 'double', 'double', 'double']]);
ObjC.bindFunction('CGPathCreateWithEllipseInRect', ['id', ['CGRect', 'void*']]);
ObjC.bindFunction('CGPathCreateWithRoundedRect', ['id', ['CGRect', 'double', 'double', 'void*']]);

function msgVoid(o, selName) {
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL']]);
  $.objc_msgSend(o, $.sel_registerName(selName));
}
function msgBeginFrame(r, t) {
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'double', 'void*']]);
  $.objc_msgSend(r, $.sel_registerName('beginFrameAtTime:timeStamp:'), t, null);
}
function msgAddUpdateRect(r, w, h) {
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'CGRect']]);
  $.objc_msgSend(r, $.sel_registerName('addUpdateRect:'), $.CGRectMake(0, 0, w, h));
}
function set(o, k, v) { o.setValueForKey(v, k); }
function rect(x, y, w, h) { return $.NSValue.valueWithRect($.NSMakeRect(x, y, w, h)); }
function cg(r, g, b, a) { return $.CGColorCreateSRGB(r, g, b, a); }

var env = $.NSProcessInfo.processInfo.environment;
var outDir = ObjC.unwrap(env.objectForKey('OUT_DIR')) || '/private/tmp/nm-harness';
var only = ObjC.unwrap(env.objectForKey('SCENES')) || '';
// CA compiles pipelines asynchronously and draws a cheaper fallback until they are ready, so render several frames.
var frames = parseInt(ObjC.unwrap(env.objectForKey('FRAMES')) || '8');
$.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(outDir, true, $(), $());

var W = 256, H = 256;
var dev = $.MTLCreateSystemDefaultDevice();
// FBREAD=1: in this process only, make the live NativeMetal device report framebuffer read / programmable
// blending as supported (the driver answers NO although its FB-fetch path works), to see whether CoreAnimation
// then draws the CAShapeLayer fills / masks it otherwise skips. Reuses the driver's own -supportsSIMDGroup IMP
// (no arguments, returns YES); isa-swizzling to a subclass recursed inside NativeMetal. No driver change.
if (ObjC.unwrap(env.objectForKey('FBREAD')) === '1') {
  ObjC.bindFunction('object_getClass', ['id', ['id']]);
  ObjC.bindFunction('class_getInstanceMethod', ['void*', ['id', 'SEL']]);
  ObjC.bindFunction('method_getImplementation', ['void*', ['void*']]);
  ObjC.bindFunction('class_replaceMethod', ['void*', ['id', 'SEL', 'void*', 'char*']]);
  var devCls = $.object_getClass(dev);
  var yesImp = $.method_getImplementation($.class_getInstanceMethod(devCls, $.sel_registerName('supportsSIMDGroup')));
  ['isFramebufferReadSupported', 'supportsProgrammableBlending'].forEach(function (n) {
    $.class_replaceMethod(devCls, $.sel_registerName(n), yesImp, 'B16@0:8');
  });
  console.log('fbread=' + dev.isFramebufferReadSupported + ' progblend=' + dev.supportsProgrammableBlending);
}

var scenes = {
  circle: function (root) {
    var s = $.CAShapeLayer.layer;
    set(s, 'frame', rect(0, 0, W, H));
    set(s, 'path', $.CGPathCreateWithEllipseInRect($.CGRectMake(28, 28, 200, 200), null));
    set(s, 'fillColor', cg(0, 0, 0, 1));
    root.addSublayer(s);
  },
  rrect_path: function (root) {
    var s = $.CAShapeLayer.layer;
    set(s, 'frame', rect(0, 0, W, H));
    set(s, 'path', $.CGPathCreateWithRoundedRect($.CGRectMake(28, 28, 200, 200), 60, 60, null));
    set(s, 'fillColor', cg(0, 0, 0, 1));
    root.addSublayer(s);
  },
  rrect: function (root) {
    var l = $.CALayer.layer;
    set(l, 'frame', rect(28, 28, 200, 200));
    set(l, 'backgroundColor', cg(0, 0, 0, 1));
    set(l, 'cornerRadius', $(60));
    root.addSublayer(l);
  },
  rrect_mask: function (root) {
    var l = $.CALayer.layer;
    set(l, 'frame', rect(28, 28, 200, 200));
    set(l, 'cornerRadius', $(60));
    set(l, 'masksToBounds', $(true));
    var inner = $.CALayer.layer;
    set(inner, 'frame', rect(0, 0, 200, 200));
    set(inner, 'backgroundColor', cg(0, 0, 0, 1));
    l.addSublayer(inner);
    root.addSublayer(l);
  },
  // CPU-drawn layer contents (CoreText -> backing store -> GPU upload), like Safari's address-bar text.
  // Odd frame sizes make the backing store length a non-page-multiple.
  text: function (root) {
    var t = $.CATextLayer.layer;
    set(t, 'frame', rect(13, 101, 229, 37));
    set(t, 'string', $('NativeMetal 0123456789'));
    set(t, 'fontSize', $(26));
    set(t, 'foregroundColor', cg(0, 0, 0, 1));
    set(t, 'contentsScale', $(1));
    root.addSublayer(t);
  },
  shadow: function (root) {
    var l = $.CALayer.layer;
    set(l, 'frame', rect(78, 78, 100, 100));
    set(l, 'backgroundColor', cg(0, 0, 0, 1));
    set(l, 'shadowOpacity', $(1.0));
    set(l, 'shadowRadius', $(16));
    set(l, 'shadowOffset', $.NSValue.valueWithSize($.NSMakeSize(0, 0)));
    set(l, 'shadowColor', cg(0, 0, 0, 1));
    root.addSublayer(l);
  },
};

for (var name in scenes) {
  if (only && only.split(',').indexOf(name) < 0) continue;
  var buf = dev.newBufferWithLengthOptions(W * H * 4, 0);
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, W, H, false);
  set(td, 'usage', $(5));          // ShaderRead | RenderTarget
  set(td, 'storageMode', $(0));    // Shared
  var tex = buf.newTextureWithDescriptorOffsetBytesPerRow(td, 0, W * 4);
  var rr = $.CARenderer.rendererWithMTLTextureOptions(tex, $.NSDictionary.dictionary);
  msgVoid($.CATransaction, 'begin');
  $.CATransaction.setDisableActions(true);
  var root = $.CALayer.layer;
  set(root, 'frame', rect(0, 0, W, H));
  set(root, 'backgroundColor', cg(1, 1, 1, 1));
  scenes[name](root);
  set(rr, 'layer', root);
  set(rr, 'bounds', rect(0, 0, W, H));
  msgVoid($.CATransaction, 'commit');
  msgVoid($.CATransaction, 'flush');
  for (var f = 0; f < frames; ++f) {
    msgBeginFrame(rr, $.CACurrentMediaTime());
    msgAddUpdateRect(rr, W, H);
    msgVoid(rr, 'render');
    msgVoid(rr, 'endFrame');
    // Spin the run loop and flush so CA can deliver asynchronously prepared content between frames.
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.4));
    msgVoid($.CATransaction, 'flush');
  }
  $.NSData.dataWithBytesLength(buf.contents, W * H * 4).writeToFileAtomically(outDir + '/' + name + '.raw', true);
  console.log('scene ' + name + ' written');
}
