// get_width()/get_height()/get_num_mip_levels() on a 4080x240 BC7 texture (and an RGBA8 one for reference)
// from the vertex, fragment and compute stages (osascript -l JavaScript; compare tablet vs Apple GPU Mac).
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
function bytesOf(dv) { var s = ''; for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i)); return $(s).dataUsingEncoding(5); }
function atobLite(s) { var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) { var c = t.indexOf(s.charAt(i)); if (c < 0) continue; b = (b << 6) | c; n += 6; if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); } } return o; }
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue, out = { device: ObjC.unwrap(dev.name) };
function tex(fmt, w, h, mipped) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, w, h, mipped);
  set(td, 'usage', $(1)); set(td, 'storageMode', $(1)); return dev.newTextureWithDescriptor(td);
}
var lib = dev.newLibraryWithSourceOptionsError($(['#include <metal_stdlib>', 'using namespace metal;',
  'struct VO { float4 pos [[position]]; float4 q [[flat]]; float ps [[point_size]]; };',
  'vertex VO vsq(texture2d<float> t [[texture(0)]]) { VO o; o.pos = float4(0, 0, 0, 1); o.ps = 1; o.q = float4(t.get_width(), t.get_height(), t.get_num_mip_levels(), 0); return o; }',
  'fragment float4 fsv(VO in [[stage_in]]) { return in.q; }',
  'fragment float4 fsq(VO in [[stage_in]], texture2d<float> t [[texture(0)]]) { return float4(t.get_width(), t.get_height(), t.get_num_mip_levels(), 1); }',
  'kernel void ksq(texture2d<float> t [[texture(0)]], device float4 *o [[buffer(0)]]) { o[0] = float4(t.get_width(), t.get_height(), t.get_num_mip_levels(), 2); }'].join('\n')), $(), $());
function pso(vs, fs) {
  var pd = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(pd, 'vertexFunction', lib.newFunctionWithName(vs)); set(pd, 'fragmentFunction', lib.newFunctionWithName(fs));
  pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(125), 'pixelFormat');   // RGBA32Float
  return dev.newRenderPipelineStateWithDescriptorError(pd, $());
}
function f4(px, o) { return [0, 4, 8, 12].map(function (k) { var d = new DataView(new ArrayBuffer(4)); for (var j = 0; j < 4; ++j) d.setUint8(j, px.charCodeAt(o + k + j)); return d.getFloat32(0, true); }).join(','); }
function render(t, vs, fs, vsTex) {
  var rtd = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(125, 1, 1, false);
  set(rtd, 'usage', $(5)); set(rtd, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(256, 0), rt = rb.newTextureWithDescriptorOffsetBytesPerRow(rtd, 0, 256);
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0); set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(pso(vs, fs));
  if (vsTex) enc.setVertexTextureAtIndex(t, 0); else enc.setFragmentTextureAtIndex(t, 0);
  enc.drawPrimitivesVertexStartVertexCount(0, 0, 1); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  return 'st=' + cb.status + ' ' + f4(atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, 16).base64EncodedStringWithOptions(0))), 0);
}
function compute(t) {
  var cps = dev.newComputePipelineStateWithFunctionError(lib.newFunctionWithName('ksq'), $());
  var ob = dev.newBufferWithLengthOptions(16, 0), cb = q.commandBuffer, enc = cb.computeCommandEncoder;
  enc.setComputePipelineState(cps); enc.setTextureAtIndex(t, 0);
  msg(['void', ['id', 'SEL', 'id', 'long', 'long']])(enc, $.sel_registerName('setBuffer:offset:atIndex:'), ob, 0, 0);
  var g = new DataView(new ArrayBuffer(24)); [1, 1, 1].forEach(function (v, i) { g.setUint32(i * 8, v, true); });
  msg(['void', ['id', 'SEL', 'void*', 'void*']])(enc, $.sel_registerName('dispatchThreads:threadsPerThreadgroup:'), bytesOf(g).bytes, bytesOf(g).bytes);
  enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  return 'st=' + cb.status + ' ' + f4(atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(ob.contents, 16).base64EncodedStringWithOptions(0))), 0);
}
[['bc7_4080x240', tex(152, 4080, 240, false)], ['rgba8_4080x240', tex(70, 4080, 240, false)], ['bc7_120x76_mips', tex(152, 120, 76, true)]].forEach(function (c) {
  out[c[0]] = { fragment: render(c[1], 'vsq', 'fsq', false), vertex: render(c[1], 'vsq', 'fsv', true), compute: compute(c[1]) };
});
JSON.stringify(out, null, 1);
