// Render deterministic images through common Core Image chains with a Metal-backed CIContext (in this process, so
// NativeMetal env toggles apply) and dump each result as raw RGBA8 for comparison against an Apple GPU run:
//   osascript -l JavaScript ci_render_compare.js            (OUT=<dir>, default /private/var/tmp/circ)
// Files: <OUT>/<chain>_<w>x<h>.rgba (rows top-down, 4 bytes per pixel). Compare with scripts/nm-ca-harness/raw_diff.py.
ObjC.import('Foundation');
ObjC.import('CoreImage');
ObjC.import('CoreGraphics');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
function env(k, d) { var v = $.NSProcessInfo.processInfo.environment.objectForKey(k); return v.isNil() ? d : ObjC.unwrap(v); }

var OUT = env('OUT', '/private/var/tmp/circ');
$.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError($(OUT), true, $(), $());
var dev = $.MTLCreateSystemDefaultDevice();
var ctx = $.CIContext.contextWithMTLDevice(dev);
var cs = $.CGColorSpaceCreateWithName($.kCGColorSpaceSRGB);

function f(name, params) {
  var flt = $.CIFilter.filterWithName($(name));
  Object.keys(params).forEach(function (k) { flt.setValueForKey(params[k], $(k)); });
  return flt.outputImage;
}
function vec(x, y) { return $.CIVector.vectorWithXY(x, y); }
function col(r, g, b, a) { return $.CIColor.colorWithRedGreenBlueAlpha(r, g, b, a); }
function rect(x, y, w, h) { return $.CGRectMake(x, y, w, h); }

// Base: a sharp checkerboard multiplied by a radial gradient plus thin stripes, 509x509 (odd on purpose).
var W = 509, H = 509;
var checker = f('CICheckerboardGenerator', { inputCenter: vec(3, 5), inputColor0: col(0.95, 0.9, 0.2, 1), inputColor1: col(0.1, 0.2, 0.8, 1), inputWidth: $(13), inputSharpness: $(1) });
var radial = f('CIRadialGradient', { inputCenter: vec(250, 260), inputRadius0: $(20), inputRadius1: $(300), inputColor0: col(1, 1, 1, 1), inputColor1: col(0.2, 0.1, 0.1, 1) });
var stripes = f('CIStripesGenerator', { inputCenter: vec(0, 0), inputColor0: col(1, 1, 1, 0.35), inputColor1: col(0, 0, 0, 0), inputWidth: $(3), inputSharpness: $(1) });
var base = f('CIMultiplyCompositing', { inputImage: checker, inputBackgroundImage: radial });
base = f('CISourceOverCompositing', { inputImage: stripes, inputBackgroundImage: base }).imageByCroppingToRect(rect(0, 0, W, H));

var chains = {
  base: function () { return base; },
  lanczos043: function () { return f('CILanczosScaleTransform', { inputImage: base, inputScale: $(0.43), inputAspectRatio: $(1) }); },
  lanczos017: function () { return f('CILanczosScaleTransform', { inputImage: base, inputScale: $(0.17), inputAspectRatio: $(1) }); },
  affine061: function () { return base.imageByApplyingTransform($.CGAffineTransformMakeScale(0.61, 0.61)); },
  blur5: function () { return base.imageByClampingToExtent.imageByApplyingGaussianBlurWithSigma(5).imageByCroppingToRect(rect(0, 0, W, H)); },
  blur24: function () { return base.imageByClampingToExtent.imageByApplyingGaussianBlurWithSigma(24).imageByCroppingToRect(rect(0, 0, W, H)); },
  bloom: function () { return f('CIBloom', { inputImage: base, inputRadius: $(8), inputIntensity: $(1) }).imageByCroppingToRect(rect(0, 0, W, H)); },
  colorctl: function () { return f('CIExposureAdjust', { inputImage: f('CIColorControls', { inputImage: base, inputSaturation: $(1.3), inputBrightness: $(0.05), inputContrast: $(1.1) }), inputEV: $(0.4) }); },
  lanczos_blur: function () {
    var s = f('CILanczosScaleTransform', { inputImage: base, inputScale: $(0.5), inputAspectRatio: $(1) });
    return s.imageByClampingToExtent.imageByApplyingGaussianBlurWithSigma(3).imageByCroppingToRect(s.extent);
  },
};

var only = env('CHAINS', '');
Object.keys(chains).forEach(function (name) {
  if (only && only.split(',').indexOf(name) < 0) return;
  try {
    var img = chains[name]();
    var ext = img.extent;
    var x = Math.round(ext.origin.x), y = Math.round(ext.origin.y);
    var w = Math.floor(ext.size.width), h = Math.floor(ext.size.height);
    var rb = w * 4;
    var data = $.NSMutableData.dataWithLength(rb * h);
    ctx.renderToBitmapRowBytesBoundsFormatColorSpace(img, data.mutableBytes, rb, rect(x, y, w, h), $.kCIFormatRGBA8, cs);
    data.writeToFileAtomically($(OUT + '/' + name + '_' + w + 'x' + h + '.rgba'), true);
    console.log(name + ': ' + w + 'x' + h);
  } catch (e) { console.log(name + ': error ' + e); }
});
