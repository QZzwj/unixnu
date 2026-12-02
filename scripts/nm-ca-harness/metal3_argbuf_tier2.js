// Metal 3 Tier 2 Argument Buffer + 64-bit GlobalAddr + bindless gpuResourceID check (osascript -l JavaScript).
// Compare tablet (NativeMetal PR #30) against Host Apple GPU Mac.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);

function cls(n) { return $.NSClassFromString(n); }
function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
var keep = [];
function bytesOf(dv) {
  var s = '';
  for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i));
  return $(s).dataUsingEncoding(5);
}
function words(arr) {
  var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d);
  var dv = new DataView(new ArrayBuffer(arr.length * 8));
  arr.forEach(function (v, i) { dv.setUint32(i * 8, v, true); });
  $.memcpy(Number($.labs(d.mutableBytes)), bytesOf(dv).bytes, arr.length * 8);
  return d.mutableBytes;
}
function atobLite(s) {
  var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) {
    var c = t.indexOf(s.charAt(i)); if (c < 0) continue;
    b = (b << 6) | c; n += 6;
    if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); }
  }
  return o;
}
function readU32(buf, count) {
  var raw = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(buf.contents, count * 4).base64EncodedStringWithOptions(0)));
  var dv = new DataView(new ArrayBuffer(count * 4));
  for (var i = 0; i < count * 4; ++i) dv.setUint8(i, raw.charCodeAt(i));
  var out = [];
  for (var j = 0; j < count; ++j) out.push(dv.getUint32(j * 4, true));
  return out;
}

var dev = $.MTLCreateSystemDefaultDevice();
var q = dev.newCommandQueue;
var out = {
  device: ObjC.unwrap(dev.name),
  argBufTier: Number(dev.argumentBuffersSupport)
};

var msl = [
  '#include <metal_stdlib>',
  'using namespace metal;',
  'struct Tier2Args {',
  '  device uint *srcPtr [[id(0)]];',
  '  device uint *dstPtr [[id(1)]];',
  '  texture2d<float> tex [[id(2)]];',
  '  sampler smp [[id(3)]];',
  '  uint bias [[id(4)]];',
  '};',
  'kernel void tier2_probe(constant Tier2Args &args [[buffer(0)]],',
  '                        uint gid [[thread_position_in_grid]]) {',
  '  if (gid >= 64) return;',
  '  uint v = args.srcPtr[gid] + args.bias;',
  '  float4 c = args.tex.sample(args.smp, float2((float(gid % 8) + 0.5f) / 8.0f, (float(gid / 8) + 0.5f) / 8.0f));',
  '  uint r = uint(c.r * 255.0f + 0.5f);',
  '  uint g = uint(c.g * 255.0f + 0.5f);',
  '  args.dstPtr[gid] = (v & 0xFFFFu) | ((r & 0xFFu) << 16) | ((g & 0xFFu) << 24);',
  '}'
].join('\n');

var lib = dev.newLibraryWithSourceOptionsError($(msl), $(), $());
var fn = lib ? lib.newFunctionWithName('tier2_probe') : null;
if (!fn || fn.isNil()) {
  out.error = 'compile failed';
} else {
  var pso = dev.newComputePipelineStateWithFunctionError(fn, $());
  var argEnc = fn.newArgumentEncoderWithBufferIndex(0);
  var argLen = Number(argEnc.encodedLength);
  var argBuf = dev.newBufferWithLengthOptions(Math.max(argLen, 256), 0);
  argEnc.setArgumentBufferOffset(argBuf, 0);

  var srcBuf = dev.newBufferWithLengthOptions(64 * 4, 0);
  var dstBuf = dev.newBufferWithLengthOptions(64 * 4, 0);
  var sdv = new DataView(new ArrayBuffer(64 * 4));
  for (var i = 0; i < 64; ++i) sdv.setUint32(i * 4, 1000 + i * 3, true);
  $.memcpy(Number($.labs(srcBuf.contents)), bytesOf(sdv).bytes, 64 * 4);

  var td = cls('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, 8, 8, false);
  set(td, 'usage', $(1)); set(td, 'storageMode', $(0));
  var tex = dev.newTextureWithDescriptor(td);
  var tdv = new DataView(new ArrayBuffer(8 * 8 * 4));
  for (var y = 0; y < 8; ++y) for (var x = 0; x < 8; ++x) {
    var o = (y * 8 + x) * 4;
    tdv.setUint8(o + 0, x * 30);
    tdv.setUint8(o + 1, y * 30);
    tdv.setUint8(o + 2, 128);
    tdv.setUint8(o + 3, 255);
  }
  msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(
    tex, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'),
    words([0, 0, 0, 8, 8, 1]), 0, bytesOf(tdv).bytes, 8 * 4);

  var sd = cls('MTLSamplerDescriptor').alloc.init;
  set(sd, 'minFilter', $(0)); set(sd, 'magFilter', $(0));
  set(sd, 'supportArgumentBuffers', $(true));
  var smp = dev.newSamplerStateWithDescriptor(sd);

  var setBuf3 = msg(['void', ['id', 'SEL', 'id', 'long', 'long']]);
  var selSetBuf = $.sel_registerName('setBuffer:offset:atIndex:');
  setBuf3(argEnc, selSetBuf, srcBuf, 0, 0);
  setBuf3(argEnc, selSetBuf, dstBuf, 0, 1);
  argEnc.setTextureAtIndex(tex, 2);
  argEnc.setSamplerStateAtIndex(smp, 3);
  var biasPtr = argEnc.constantDataAtIndex(4);
  var bdv = new DataView(new ArrayBuffer(4)); bdv.setUint32(0, 77, true);
  $.memcpy(Number($.labs(biasPtr)), bytesOf(bdv).bytes, 4);

  var cb = q.commandBuffer;
  var enc = cb.computeCommandEncoder;
  enc.setComputePipelineState(pso);
  setBuf3(enc, selSetBuf, argBuf, 0, 0);
  enc.useResourceUsage(srcBuf, 1);
  enc.useResourceUsage(dstBuf, 3);
  enc.useResourceUsage(tex, 1);
  msg(['void', ['id', 'SEL', 'void*', 'void*']])(
    enc, $.sel_registerName('dispatchThreads:threadsPerThreadgroup:'),
    words([64, 1, 1]), words([32, 1, 1]));
  enc.endEncoding;
  cb.commit;
  cb.waitUntilCompleted;

  var got = readU32(dstBuf, 64);
  var bad = 0, first = [];
  for (var k = 0; k < 64; ++k) {
    var x = k % 8, y = Math.floor(k / 8);
    var want = ((1000 + k * 3 + 77) & 0xFFFF) | ((x * 30) << 16) | ((y * 30) << 24);
    if ((got[k] >>> 0) !== (want >>> 0)) {
      bad++;
      if (first.length < 4) first.push('k=' + k + ' got=0x' + (got[k] >>> 0).toString(16) + ' want=0x' + (want >>> 0).toString(16));
    }
  }
  out.tier2 = {
    status: Number(cb.status),
    argEncodedLength: argLen,
    bad: bad,
    of: 64,
    first: first
  };
}
JSON.stringify(out, null, 1);
