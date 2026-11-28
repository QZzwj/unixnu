// Render 1.0 into a 16x16 mask of several pixel formats and check (a) the mask's own bytes through a
// buffer-backed linear texture and (b) sampling it (clamp_to_edge, nearest) into a BGRA8 readback target.
// Run on the tablet via osascript -l JavaScript; honours NATIVE_METAL_* env switches.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
function set(o, k, v) { o.setValueForKey(v, k); }
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue;
var src = ['#include <metal_stdlib>', 'using namespace metal;',
  'struct VOut { float4 pos [[position]]; };',
  'vertex VOut vs_full(uint vid [[vertex_id]]) { VOut o; o.pos = float4((vid & 1) ? 1.0 : -1.0, (vid & 2) ? 1.0 : -1.0, 0, 1); return o; }',
  'fragment float4 fs_one4() { return float4(1, 1, 1, 1); }',
  'fragment float4 fs_sample(texture2d<float> t [[texture(0)]]) {',
  '  constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::nearest);',
  '  return t.sample(s, float2(0.5, 0.5)); }'].join('\n');
var lib = dev.newLibraryWithSourceOptionsError($(src), $(), $());
function pso(fs, fmt) {
  var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(d, 'vertexFunction', lib.newFunctionWithName('vs_full')); set(d, 'fragmentFunction', lib.newFunctionWithName(fs));
  d.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(fmt), 'pixelFormat');
  var e = $(); var p = dev.newRenderPipelineStateWithDescriptorError(d, e);
  if (p.isNil()) throw 'pso ' + fs + '/' + fmt + ': ' + ObjC.unwrap(e.localizedDescription);
  return p;
}
function tdesc(fmt, w, h, storage) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, w, h, false);
  set(td, 'usage', $(5)); set(td, 'storageMode', $(storage)); return td;
}
function draw(cb, tex, p, t0) {
  var rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(a, 'texture', tex); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var e = cb.renderCommandEncoderWithDescriptor(rp); e.setRenderPipelineState(p);
  if (t0) e.setFragmentTextureAtIndex(t0, 0);
  e.drawPrimitivesVertexStartVertexCount(4, 0, 4); e.endEncoding;
}
function hex(buf, n) {
  var d = $.NSData.dataWithBytesLength(buf.contents, n); var s = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(d, 5)); var o = [];
  for (var i = 0; i < n; ++i) o.push(('0' + s.charCodeAt(i).toString(16)).slice(-2)); return o.join('');
}
var env = $.NSProcessInfo.processInfo.environment;
var fmts = [[10, 'R8Unorm', 1], [25, 'R16Float', 2], [70, 'RGBA8Unorm', 4], [80, 'BGRA8Unorm', 4]];
if (ObjC.unwrap(env.objectForKey('FMTS')) === 'wide')
  fmts = [[1, 'A8Unorm', 1], [10, 'R8Unorm', 1], [12, 'R8Snorm', 1], [30, 'RG8Unorm', 2], [20, 'R16Unorm', 2], [25, 'R16Float', 2], [60, 'RG16Unorm', 4], [65, 'RG16Float', 4]];
var S = parseInt(ObjC.unwrap(env.objectForKey('SIZE')) || '16');
var ONLY = ObjC.unwrap(env.objectForKey('ONLY')) || ''; // 'lin' or 'priv': exercise one mask kind per process
fmts.forEach(function (f) {
  // (a) linear buffer-backed mask (bytesPerRow 256 >= 16*bpp, 64B aligned)
  var mb = dev.newBufferWithLengthOptions(256 * S, 0);
  var linMask = mb.newTextureWithDescriptorOffsetBytesPerRow(tdesc(f[0], S, S, 0), 0, 256);
  // (b) private mask (UBWC-eligible) sampled into a BGRA8 readback target
  var privMask = dev.newTextureWithDescriptor(tdesc(f[0], S, S, 2));
  var rb = dev.newBufferWithLengthOptions(16 * 16 * 4, 0);
  var rbt = rb.newTextureWithDescriptorOffsetBytesPerRow(tdesc(80, 16, 16, 0), 0, 64);
  var rbl = dev.newBufferWithLengthOptions(16 * 16 * 4, 0);
  var rblt = rbl.newTextureWithDescriptorOffsetBytesPerRow(tdesc(80, 16, 16, 0), 0, 64);
  var cb = q.commandBuffer;
  var p1 = pso('fs_one4', f[0]), ps = pso('fs_sample', 80);
  if (ONLY !== 'priv') draw(cb, linMask, p1);
  if (ONLY !== 'lin') draw(cb, privMask, p1);
  if (ONLY !== 'lin') draw(cb, rbt, ps, privMask);
  if (ONLY !== 'priv') draw(cb, rblt, ps, linMask);
  cb.commit; cb.waitUntilCompleted;
  console.log(f[1] + ': linear mask bytes=' + hex(mb, f[2]) + ' | sample(private)->BGRA=' + hex(rb, 4) + ' | sample(linear)->BGRA=' + hex(rbl, 4) + ' status=' + cb.status);
});
