// Sampler-state variants on a BC7 atlas (osascript -l JavaScript; compare tablet vs Apple GPU Mac).
// The whole 4080x240 BC7 atlas is filled with solid blocks: block (bx, by) = (4 (bx % 64), 4 by, 100).
// One RGBA32Float pixel per case, so NaN/Inf/out-of-range values show up exactly:
// address modes (clamp-to-zero, clamp-to-border with the three border colours, mirror, repeat) sampled
// outside [0,1], anisotropic + mip filters and LOD clamps inside, gather, bias/level/gradient/offset.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
var keep = [];
function bytesOf(dv) { var s = ''; for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i)); return $(s).dataUsingEncoding(5); }
function words(arr) { var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d); var dv = new DataView(new ArrayBuffer(arr.length * 8)); arr.forEach(function (v, i) { dv.setUint32(i * 8, v, true); }); $.memcpy(Number($.labs(d.mutableBytes)), bytesOf(dv).bytes, arr.length * 8); return d.mutableBytes; }
function atobLite(s) { var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) { var c = t.indexOf(s.charAt(i)); if (c < 0) continue; b = (b << 6) | c; n += 6; if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); } } return o; }
function bc7Block(r, g, b) {
  var bits = [], push = function (v, n) { for (var i = 0; i < n; ++i) bits.push((v >> i) & 1); };
  push(0x40, 7); [r, r, g, g, b, b, 255, 255].forEach(function (c) { push(c >> 1, 7); }); push(1, 1); push(1, 1);
  while (bits.length < 128) bits.push(0);
  var out = []; for (var k = 0; k < 16; ++k) { var v = 0; for (var j = 0; j < 8; ++j) v |= bits[k * 8 + j] << j; out.push(v); } return out;
}
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue, out = { device: ObjC.unwrap(dev.name) };
var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(152, 4080, 240, false);
set(td, 'usage', $(1)); set(td, 'storageMode', $(1));
var atlas = dev.newTextureWithDescriptor(td);
// 64 distinct blocks per row pattern, rows built once per by.
var all = $.NSMutableData.dataWithCapacity(1020 * 16 * 60);
for (var by = 0; by < 60; ++by) {
  var row = new DataView(new ArrayBuffer(1020 * 16));
  for (var bx = 0; bx < 1020; ++bx) { var blk = bc7Block(4 * (bx % 64), 4 * by, 100); for (var j = 0; j < 16; ++j) row.setUint8(bx * 16 + j, blk[j]); }
  all.appendData(bytesOf(row));
}
keep.push(all);
msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(atlas, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'), words([0, 0, 0, 4080, 240, 1]), 0, all.bytes, 1020 * 16);

function samp(addr, border, minF, magF, mipF, aniso, lodMax) {
  var sd = $.NSClassFromString('MTLSamplerDescriptor').alloc.init;
  set(sd, 'sAddressMode', $(addr)); set(sd, 'tAddressMode', $(addr)); set(sd, 'borderColor', $(border));
  set(sd, 'minFilter', $(minF)); set(sd, 'magFilter', $(magF)); set(sd, 'mipFilter', $(mipF));
  set(sd, 'maxAnisotropy', $(aniso)); set(sd, 'lodMaxClamp', $(lodMax));
  return dev.newSamplerStateWithDescriptor(sd);
}
// address: 0 clampToEdge 1 mirrorClampToEdge 2 repeat 3 mirrorRepeat 4 clampToZero 5 clampToBorderColor
// border: 0 transparentBlack 1 opaqueBlack 2 opaqueWhite; filter 0 nearest 1 linear; mip 0 notMipmapped 1 nearest 2 linear
var cases = [
  ['edge_in',        samp(0, 0, 0, 0, 0, 1, 1000), [0.3, 0.5]],
  ['zero_out',       samp(4, 0, 0, 0, 0, 1, 1000), [-0.1, 0.5]],
  ['border0_out',    samp(5, 0, 0, 0, 0, 1, 1000), [-0.1, 0.5]],
  ['border1_out',    samp(5, 1, 0, 0, 0, 1, 1000), [1.1, 0.5]],
  ['border2_out',    samp(5, 2, 0, 0, 0, 1, 1000), [0.5, 1.2]],
  ['border2_lin_edge', samp(5, 2, 1, 1, 0, 1, 1000), [0.5, 0.999]],
  ['mirrorRepeat_out', samp(3, 0, 0, 0, 0, 1, 1000), [-0.3, 0.5]],
  ['repeat_out',     samp(2, 0, 0, 0, 0, 1, 1000), [1.3, 0.5]],
  ['mirrorClamp_out', samp(1, 0, 0, 0, 0, 1, 1000), [-0.3, 0.5]],
  ['aniso16_in',     samp(0, 0, 1, 1, 2, 16, 1000), [0.3, 0.5]],
  ['lodmax0_in',     samp(0, 0, 1, 1, 2, 1, 0), [0.3, 0.5]],
  ['mipNearest_in',  samp(0, 0, 1, 1, 1, 1, 1000), [0.3, 0.5]]];
var N = cases.length;
var lib = dev.newLibraryWithSourceOptionsError($(['#include <metal_stdlib>', 'using namespace metal;',
  'struct VO { float4 pos [[position]]; };',
  'vertex VO vs(uint vid [[vertex_id]]) { float2 p = float2((vid << 1) & 2, vid & 2); VO o; o.pos = float4(p * 2 - 1, 0, 1); return o; }',
  'fragment float4 fsS(VO in [[stage_in]], texture2d<float> t [[texture(0)]], sampler s [[sampler(0)]], constant float2 &uv [[buffer(0)]]) { return t.sample(s, uv); }',
  'fragment float4 fsX(VO in [[stage_in]], texture2d<float> t [[texture(0)]], sampler s [[sampler(0)]], constant float2 &uv [[buffer(0)]]) {',
  '  uint k = uint(in.pos.x);',
  '  if (k == 0) return t.gather(s, uv);',
  '  if (k == 1) return t.sample(s, uv, bias(2.0));',
  '  if (k == 2) return t.sample(s, uv, level(0.0));',
  '  if (k == 3) return t.sample(s, uv, gradient2d(float2(0.01, 0), float2(0, 0.05)));',
  '  if (k == 4) return t.sample(s, uv, int2(3, -2));',
  '  if (k == 5) return t.sample(s, uv, min_lod_clamp(0.0));',
  '  return t.read(uint2(uv * float2(4080, 240))); }'].join('\n')), $(), $());
function pso(fs) {
  var pd = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(pd, 'vertexFunction', lib.newFunctionWithName('vs')); set(pd, 'fragmentFunction', lib.newFunctionWithName(fs));
  pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(125), 'pixelFormat');
  return dev.newRenderPipelineStateWithDescriptorError(pd, $());
}
function fmt(px, o) { return [0, 4, 8, 12].map(function (k) { var d = new DataView(new ArrayBuffer(4)); for (var j = 0; j < 4; ++j) d.setUint8(j, px.charCodeAt(o + k + j)); var v = d.getFloat32(0, true); return (v * 255).toFixed(1); }).join(','); }
function drawOne(fs, sampler, uv, w) {
  var rtd = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(125, w, 1, false);
  set(rtd, 'usage', $(5)); set(rtd, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(256, 0), rt = rb.newTextureWithDescriptorOffsetBytesPerRow(rtd, 0, 256);
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0); set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(pso(fs)); enc.setFragmentTextureAtIndex(atlas, 0);
  enc.setFragmentSamplerStateAtIndex(sampler, 0);
  var dv = new DataView(new ArrayBuffer(8)); dv.setFloat32(0, uv[0], true); dv.setFloat32(4, uv[1], true);
  msg(['void', ['id', 'SEL', 'void*', 'long', 'long']])(enc, $.sel_registerName('setFragmentBytes:length:atIndex:'), bytesOf(dv).bytes, 8, 0);
  enc.drawPrimitivesVertexStartVertexCount(3, 0, 3); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var px = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, 256).base64EncodedStringWithOptions(0)));
  var r = []; for (var i = 0; i < w; ++i) r.push(fmt(px, i * 16)); return 'st=' + cb.status + ' ' + r.join(' | ');
}
cases.forEach(function (c) { out[c[0]] = drawOne('fsS', c[1], c[2], 1); });
out.gather_bias_level_grad_offset_minlod_read = drawOne('fsX', samp(0, 0, 1, 1, 2, 1, 1000), [0.3001, 0.5003], 7);
JSON.stringify(out, null, 1);
