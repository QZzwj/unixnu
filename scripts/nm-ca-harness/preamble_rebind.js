// Same pipeline, eight draws in one render pass, each draw binding a different colour buffer to a read-only
// fragment shader (run with osascript -l JavaScript; compare the tablet against an Apple GPU Mac).
// Checks whether uniform buffer reads that ir3 hoists into the shader preamble see each draw's own binding.
//   M1 device const float4* p, a different MTLBuffer per draw          (fragment shader with no stores)
//   M2 device const float4* p, one buffer, a different offset per draw
//   M3 constant float4* p (unsized constant pointer), a different MTLBuffer per draw
//   M4 device const float4* p[k], one buffer, k from setFragmentBytes per draw
//   M5/M6 one CB: render pass reads a buffer, compute (M5) or blit (M6) rewrites it, a second render pass reads it again
//   M7 the same with a CPU rewrite between two command buffers
// Output per mode: "ok" or the wrong bands as band:gotColourOfBand (or raw bytes).
// For A/B on NativeMetal: NATIVE_METAL_DISABLE_DISK_CACHE=1 IR3_SHADER_DEBUG=noearlypreamble (or nopreamble).
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
function set(o, k, v) { o.setValueForKey(v, k); }
var dev = $.MTLCreateSystemDefaultDevice();
var q = dev.newCommandQueue;
var N = 8, W = 64;
var src = [
  '#include <metal_stdlib>',
  'using namespace metal;',
  'struct VOut { float4 pos [[position]]; };',
  'vertex VOut vs_band(constant float2 &b [[buffer(0)]], uint vid [[vertex_id]]) {',
  '  const float2 c[6] = { float2(-1,0), float2(1,0), float2(-1,1), float2(1,0), float2(1,1), float2(-1,1) };',
  '  float2 p = c[vid]; VOut o; o.pos = float4(p.x, mix(b.x, b.y, p.y), 0, 1); return o; }',
  'fragment float4 fs_dev(device const float4 *p [[buffer(0)]]) { return p[0]; }',
  'fragment float4 fs_const(constant float4 *p [[buffer(0)]]) { return p[0]; }',
  'kernel void k_rev(device float4 *dst [[buffer(0)]], device const float4 *src [[buffer(1)]], uint i [[thread_position_in_grid]]) { dst[i * 16] = src[' + (N - 1) + ' - i]; }',
  'fragment float4 fs_dev_idx(device const float4 *p [[buffer(0)]], constant uint &k [[buffer(1)]]) { return p[k]; }',
].join('\n');
var err = $();
var lib = dev.newLibraryWithSourceOptionsError($(src), $(), err);
if (lib.isNil()) { console.log('compile failed: ' + ObjC.unwrap(err.localizedDescription)); throw 'x'; }
function pso(fsName) {
  var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(d, 'vertexFunction', lib.newFunctionWithName('vs_band'));
  set(d, 'fragmentFunction', lib.newFunctionWithName(fsName));
  d.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70 /*RGBA8Unorm*/), 'pixelFormat');
  var e = $(); var p = dev.newRenderPipelineStateWithDescriptorError(d, e);
  if (p.isNil()) { console.log('pso ' + fsName + ' failed: ' + ObjC.unwrap(e.localizedDescription)); return null; }
  return p;
}
function bytesOf(dv) { var s = ''; for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i)); return $(s).dataUsingEncoding(5); }
function f32(arr) { var dv = new DataView(new ArrayBuffer(arr.length * 4)); arr.forEach(function (v, i) { dv.setFloat32(i * 4, v, true); }); return bytesOf(dv); }
function u32(v) { var dv = new DataView(new ArrayBuffer(4)); dv.setUint32(0, v, true); return bytesOf(dv); }
function put(buf, off, data) { $.memcpy(Number($.labs(buf.contents)) + off, data.bytes, Number(data.length)); }
function colour(i) { return [i * 32, 255 - i * 32, (i % 2) * 255, 255]; }
function colourF(i) { return colour(i).map(function (c) { return c / 255; }); }
var keep = [];
function words3(a, b, c) { var d = $.NSMutableData.dataWithLength(24); keep.push(d); var dv = new DataView(new ArrayBuffer(24)); dv.setUint32(0, a, true); dv.setUint32(8, b, true); dv.setUint32(16, c, true); $.memcpy(Number($.labs(d.mutableBytes)), bytesOf(dv).bytes, 24); return d.mutableBytes; }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }

function newTarget() {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, W, W, false);
  set(td, 'usage', $(5)); set(td, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(W * W * 4, 0);
  return { rb: rb, rt: rb.newTextureWithDescriptorOffsetBytesPerRow(td, 0, W * 4) };
}
// Encode one render pass that draws the N bands with pipeline p into target t.
function encodeBands(cb, p, t, bind) {
  var rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(a, 'texture', t.rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp);
  enc.setRenderPipelineState(p);
  for (var i = 0; i < N; ++i) {
    var band = f32([-1 + i * 2 / N, -1 + (i + 1) * 2 / N]);
    msg(['void', ['id', 'SEL', 'void*', 'long', 'long']])(enc, $.sel_registerName('setVertexBytes:length:atIndex:'), band.bytes, 8, 0);
    bind(enc, i);
    enc.drawPrimitivesVertexStartVertexCount(3 /*triangle*/, 0, 6);
  }
  enc.endEncoding;
}
// Compare each band's centre pixel with expColour(band); returns "ok" or the wrong bands.
function checkBands(t, expColour) {
  var raw = ObjC.unwrap($.NSData.dataWithBytesLength(t.rb.contents, W * W * 4).base64EncodedStringWithOptions(0));
  var bin = atobLite(raw), wrong = [];
  for (var b = 0; b < N; ++b) {
    var yc = -1 + (b + 0.5) * 2 / N, row = Math.floor((1 - yc) / 2 * W), o = (row * W + W / 2) * 4;
    var got = [bin.charCodeAt(o), bin.charCodeAt(o + 1), bin.charCodeAt(o + 2), bin.charCodeAt(o + 3)];
    var close = function (c) { return got.every(function (v, k) { return Math.abs(v - c[k]) <= 2; }); };
    if (!close(expColour(b))) {
      var who = -1; for (var c = 0; c < N; ++c) if (close(colour(c))) who = c;
      wrong.push(b + ':' + (who >= 0 ? 'colour' + who : got.join('/')));
    }
  }
  return wrong.length ? 'WRONG ' + wrong.length + '/' + N + ' [' + wrong.join(' ') + ']' : 'ok';
}
function same(b) { return colour(b); }
function reversed(b) { return colour(N - 1 - b); }
function runMode(mode, fsName, bind) {
  var p = pso(fsName); if (!p) return;
  var t = newTarget(), cb = q.commandBuffer;
  encodeBands(cb, p, t, bind);
  cb.commit; cb.waitUntilCompleted;
  console.log(mode + ' (' + fsName + '): ' + checkBands(t, same) + (cb.status == 4 ? '' : ' status=' + cb.status));
}
function atobLite(s) {
  var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) { var c = t.indexOf(s.charAt(i)); if (c < 0) continue; b = (b << 6) | c; n += 6; if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); } }
  return o;
}

var setFB = function (enc, buf, off, idx) { msg(['void', ['id', 'SEL', 'id', 'long', 'long']])(enc, $.sel_registerName('setFragmentBuffer:offset:atIndex:'), buf, off, idx); };
var bufs = []; for (var i = 0; i < N; ++i) { var b = dev.newBufferWithLengthOptions(4096, 0); put(b, 0, f32(colourF(i))); bufs.push(b); }
var one = dev.newBufferWithLengthOptions(N * 256, 0); for (var j = 0; j < N; ++j) put(one, j * 256, f32(colourF(j)));
var packed = dev.newBufferWithLengthOptions(N * 16, 0); for (var k = 0; k < N; ++k) put(packed, k * 16, f32(colourF(k)));

runMode('M1 buffer per draw', 'fs_dev', function (enc, i) { setFB(enc, bufs[i], 0, 0); });
runMode('M2 offset per draw', 'fs_dev', function (enc, i) { setFB(enc, one, i * 256, 0); });
runMode('M3 constant ptr, buffer per draw', 'fs_const', function (enc, i) { setFB(enc, bufs[i], 0, 0); });
runMode('M4 index per draw', 'fs_dev_idx', function (enc, i) {
  setFB(enc, packed, 0, 0);
  msg(['void', ['id', 'SEL', 'void*', 'long', 'long']])(enc, $.sel_registerName('setFragmentBytes:length:atIndex:'), u32(i).bytes, 4, 1);
});

// Same buffer read by a render pass, rewritten on the GPU, then read again by a second render pass in one command
// buffer. The second pass must see the new contents (reads that went through a cache filled by the first pass and
// not invalidated after the write return the old colours).
var pFs = pso('fs_dev');
var kfn = lib.newFunctionWithName('k_rev'), ke = $();
var kpso = dev.newComputePipelineStateWithFunctionError(kfn, ke);
function resetOne() { for (var j = 0; j < N; ++j) put(one, j * 256, f32(colourF(j))); }
var rev = dev.newBufferWithLengthOptions(N * 16, 0); for (var r = 0; r < N; ++r) put(rev, r * 16, f32(colourF(r)));
var bindOne = function (enc, i) { setFB(enc, one, i * 256, 0); };
if (pFs && !kpso.isNil()) {
  resetOne();
  var tA = newTarget(), tB = newTarget(), cb5 = q.commandBuffer;
  encodeBands(cb5, pFs, tA, bindOne);
  var ce = cb5.computeCommandEncoder;
  ce.setComputePipelineState(kpso);
  msg(['void', ['id', 'SEL', 'id', 'long', 'long']])(ce, $.sel_registerName('setBuffer:offset:atIndex:'), one, 0, 0);
  msg(['void', ['id', 'SEL', 'id', 'long', 'long']])(ce, $.sel_registerName('setBuffer:offset:atIndex:'), rev, 0, 1);
  msg(['void', ['id', 'SEL', 'void*', 'void*']])(ce, $.sel_registerName('dispatchThreads:threadsPerThreadgroup:'), words3(N, 1, 1), words3(N, 1, 1));
  ce.endEncoding;
  encodeBands(cb5, pFs, tB, bindOne);
  cb5.commit; cb5.waitUntilCompleted;
  console.log('M5 render, compute write, render (one CB): first ' + checkBands(tA, same) + '; second ' + checkBands(tB, reversed) +
    (cb5.status == 4 ? '' : ' status=' + cb5.status));
} else console.log('M5 skipped: pipeline failed');
if (pFs) {
  resetOne();
  var tC = newTarget(), tD = newTarget(), cb6 = q.commandBuffer;
  encodeBands(cb6, pFs, tC, bindOne);
  var be = cb6.blitCommandEncoder;
  for (var i6 = 0; i6 < N; ++i6)
    msg(['void', ['id', 'SEL', 'id', 'long', 'id', 'long', 'long']])(be, $.sel_registerName('copyFromBuffer:sourceOffset:toBuffer:destinationOffset:size:'), rev, (N - 1 - i6) * 16, one, i6 * 256, 16);
  be.endEncoding;
  encodeBands(cb6, pFs, tD, bindOne);
  cb6.commit; cb6.waitUntilCompleted;
  console.log('M6 render, blit copy, render (one CB): first ' + checkBands(tC, same) + '; second ' + checkBands(tD, reversed) +
    (cb6.status == 4 ? '' : ' status=' + cb6.status));
  resetOne();
  var tE = newTarget(), tF = newTarget(), cb7 = q.commandBuffer;
  encodeBands(cb7, pFs, tE, bindOne); cb7.commit; cb7.waitUntilCompleted;
  for (var j7 = 0; j7 < N; ++j7) put(one, j7 * 256, f32(colourF(N - 1 - j7)));
  var cb8 = q.commandBuffer; encodeBands(cb8, pFs, tF, bindOne); cb8.commit; cb8.waitUntilCompleted;
  console.log('M7 render, CPU write, render (two CBs): first ' + checkBands(tE, same) + '; second ' + checkBands(tF, reversed));
}

'done';
