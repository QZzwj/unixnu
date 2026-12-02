// Vertex fetch and wide varying linkage (osascript -l JavaScript; compare tablet vs Apple GPU Mac).
//   fetch   [[stage_in]] attributes from an MTLVertexDescriptor: per-vertex float2 + per-instance float4, half4,
//           uchar4normalized, ushort2, short2normalized, float (stride 40), and a per-vertex float2 from a buffer
//           bound at a non-zero offset; 8 instances with baseInstance 3, one point per instance, values printed.
//   wide    a quad whose vertex stage writes 20 user varyings (float/half, 1-4 components, flat, no_perspective)
//           and whose fragment stage reads 6 of them in a different order; values sampled in both triangles.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
function bytesOf(dv) { var s = ''; for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i)); return $(s).dataUsingEncoding(5); }
function atobLite(s) { var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) { var c = t.indexOf(s.charAt(i)); if (c < 0) continue; b = (b << 6) | c; n += 6; if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); } } return o; }
function f32(px, o) { var d = new DataView(new ArrayBuffer(4)); for (var j = 0; j < 4; ++j) d.setUint8(j, px.charCodeAt(o + j)); return d.getFloat32(0, true); }
function half(v) { // float -> IEEE half bits (normal range only)
  if (v === 0) return 0; var s = v < 0 ? 0x8000 : 0; v = Math.abs(v); var e = Math.floor(Math.log2(v)); var m = Math.round((v / Math.pow(2, e) - 1) * 1024);
  if (m === 1024) { m = 0; e++; } return s | ((e + 15) << 10) | m; }
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue, out = { device: ObjC.unwrap(dev.name) };
var lib = dev.newLibraryWithSourceOptionsError($(['#include <metal_stdlib>', 'using namespace metal;',
  'struct VI { float2 p [[attribute(0)]]; float4 a [[attribute(1)]]; half4 h [[attribute(2)]]; float4 n [[attribute(3)]];',
  '  uint2 u [[attribute(4)]]; float2 sn [[attribute(5)]]; float f [[attribute(6)]]; float2 q [[attribute(7)]]; };',
  'struct FO { float4 pos [[position]]; float ps [[point_size]]; float4 c0 [[flat]]; float4 c1 [[flat]]; float4 c2 [[flat]]; float4 c3 [[flat]]; };',
  'vertex FO vsF(VI in [[stage_in]], uint iid [[instance_id]], uint bi [[base_instance]]) { FO o;',
  '  o.pos = float4(-1 + (2 * (iid - bi) + 1) / 8.0, 0, 0, 1); o.ps = 1;',
  '  o.c0 = in.a; o.c1 = float4(in.h); o.c2 = float4(in.n.xy, float2(in.u)); o.c3 = float4(in.sn, in.f, in.q.x + 10 * in.q.y + 1000 * float(iid)); return o; }',
  'struct FOut { float4 c0 [[color(0)]]; float4 c1 [[color(1)]]; float4 c2 [[color(2)]]; float4 c3 [[color(3)]]; };',
  'fragment FOut fsF(FO in [[stage_in]]) { FOut o; o.c0 = in.c0; o.c1 = in.c1; o.c2 = in.c2; o.c3 = in.c3; return o; }',
  // wide varyings
  'struct W { float4 pos [[position]]; float v0; half4 v1; float2 v2 [[center_no_perspective]]; half v3; float3 v4; uint v5 [[flat]];',
  '  half2 v6; float4 v7; half3 v8; float v9 [[flat]]; float2 v10; half4 v11; float v12; half2 v13 [[flat]]; float4 v14;',
  '  half v15; float3 v16; half4 v17; float2 v18; float v19; };',
  'constant float2 kP[6] = { float2(-1, 1), float2(1, 1), float2(-1, -1), float2(1, 1), float2(1, -1), float2(-1, -1) };',
  'constant float2 kU[6] = { float2(0, 0), float2(1, 0), float2(0, 1), float2(1, 0), float2(1, 1), float2(0, 1) };',
  'vertex W vsW(uint vid [[vertex_id]]) { W o; float2 uv = kU[vid]; float s = uv.x + 2 * uv.y; o.pos = float4(kP[vid], 0, 1);',
  '  o.v0 = s; o.v1 = half4(uv.x, uv.y, 0.25h, 0.5h); o.v2 = uv * 3; o.v3 = half(uv.y); o.v4 = float3(s, -s, 7); o.v5 = 40 + vid;',
  '  o.v6 = half2(uv.yx); o.v7 = float4(1, 2, 3, s); o.v8 = half3(uv.x * 0.5h, 0.125h, uv.y); o.v9 = 55; o.v10 = uv * 10; o.v11 = half4(0.75h, uv.y, uv.x, 1);',
  '  o.v12 = -s; o.v13 = half2(0.5h, 0.25h); o.v14 = float4(uv, s, 9); o.v15 = half(0.375); o.v16 = float3(uv * 100, 3); o.v17 = half4(uv.y, 0, uv.x, 0.5h);',
  '  o.v18 = float2(s * 4, 1); o.v19 = 123 + s; return o; }',
  'struct WF { float4 pos [[position]]; half4 v17; float v19; float2 v2 [[center_no_perspective]]; half2 v13 [[flat]]; float3 v16; half4 v11; };',
  'struct WO { float4 a [[color(0)]]; float4 b [[color(1)]]; float4 c [[color(2)]]; };',
  'fragment WO fsW(WF in [[stage_in]]) { WO o; o.a = float4(in.v17); o.b = float4(in.v19, in.v2, float(in.v13.x) + float(in.v13.y) * 10); o.c = float4(in.v16.xy, float(in.v11.y), float(in.v11.x)); return o; }'
].join('\n')), $(), $());
function target(w, h) {
  var rtd = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(125, w, h, false);
  set(rtd, 'usage', $(5)); set(rtd, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(256 * h, 0); return { rb: rb, rt: rb.newTextureWithDescriptorOffsetBytesPerRow(rtd, 0, 256) };
}
function vec(px, o) { return [0, 4, 8, 12].map(function (k) { return +f32(px, o + k).toFixed(4); }).join(','); }

// ---- fetch ----
var vd = $.NSClassFromString('MTLVertexDescriptor').vertexDescriptor;
function attr(i, fmt, off, buf) { var a = vd.attributes.objectAtIndexedSubscript(i); set(a, 'format', $(fmt)); set(a, 'offset', $(off)); set(a, 'bufferIndex', $(buf)); }
// MTLVertexFormat: float2 29, float4 31, half4 26, uchar4Normalized 9, ushort2 13, short2Normalized 19, float 28
attr(0, 29, 0, 0); attr(1, 31, 0, 1); attr(2, 26, 16, 1); attr(3, 9, 24, 1); attr(4, 13, 28, 1); attr(5, 19, 32, 1); attr(6, 28, 36, 1); attr(7, 29, 0, 2);
var l0 = vd.layouts.objectAtIndexedSubscript(0); set(l0, 'stride', $(8));
var l1 = vd.layouts.objectAtIndexedSubscript(1); set(l1, 'stride', $(40)); set(l1, 'stepFunction', $(2)); set(l1, 'stepRate', $(1));
var l2 = vd.layouts.objectAtIndexedSubscript(2); set(l2, 'stride', $(8));
var pd = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
set(pd, 'vertexFunction', lib.newFunctionWithName('vsF')); set(pd, 'fragmentFunction', lib.newFunctionWithName('fsF')); set(pd, 'vertexDescriptor', vd);
set(pd, 'inputPrimitiveTopology', $(1));
for (var c = 0; c < 4; ++c) pd.colorAttachments.objectAtIndexedSubscript(c).setValueForKey($(125), 'pixelFormat');
var err = $(), psoF = dev.newRenderPipelineStateWithDescriptorError(pd, err);
if (!psoF || psoF.isNil()) out.fetchError = ObjC.unwrap(err.localizedDescription);
else {
  var NI = 12, inst = new DataView(new ArrayBuffer(40 * NI));
  for (var i = 0; i < NI; ++i) { var o = i * 40;
    inst.setFloat32(o, i, true); inst.setFloat32(o + 4, i * 0.5, true); inst.setFloat32(o + 8, -i, true); inst.setFloat32(o + 12, 100 + i, true);
    inst.setUint16(o + 16, half(0.25 * i + 0.125), true); inst.setUint16(o + 18, half(-1 - i), true); inst.setUint16(o + 20, half(8 + i), true); inst.setUint16(o + 22, half(0.5), true);
    inst.setUint8(o + 24, 17 * i); inst.setUint8(o + 25, 255 - 17 * i); inst.setUint8(o + 26, 0); inst.setUint8(o + 27, 255);
    inst.setUint16(o + 28, 1000 + i, true); inst.setUint16(o + 30, 65535 - i, true);
    inst.setInt16(o + 32, 16384 * (i % 2 ? 1 : -1), true); inst.setInt16(o + 34, -32767, true); inst.setFloat32(o + 36, 3.5 * i, true); }
  var pos = new DataView(new ArrayBuffer(8)); pos.setFloat32(0, 0, true); pos.setFloat32(4, 0, true);
  var qd = new DataView(new ArrayBuffer(64)); for (var i = 0; i < 8; ++i) { qd.setFloat32(i * 8, 7 + i, true); qd.setFloat32(i * 8 + 4, 0.25 * i, true); }
  var b0 = dev.newBufferWithBytesLengthOptions(bytesOf(pos).bytes, 8, 0), b1 = dev.newBufferWithBytesLengthOptions(bytesOf(inst).bytes, 40 * NI, 0), b2 = dev.newBufferWithBytesLengthOptions(bytesOf(qd).bytes, 64, 0);
  var ts = [target(8, 1), target(8, 1), target(8, 1), target(8, 1)];
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  for (var c = 0; c < 4; ++c) { var a = rp.colorAttachments.objectAtIndexedSubscript(c); set(a, 'texture', ts[c].rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1)); }
  var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(psoF);
  var setVB = msg(['void', ['id', 'SEL', 'id', 'long', 'long']]), selVB = $.sel_registerName('setVertexBuffer:offset:atIndex:');
  setVB(enc, selVB, b0, 0, 0); setVB(enc, selVB, b1, 0, 1); setVB(enc, selVB, b2, 0, 2);
  msg(['void', ['id', 'SEL', 'long', 'long']])(enc, $.sel_registerName('setVertexBufferOffset:atIndex:'), 16, 2);
  msg(['void', ['id', 'SEL', 'long', 'long', 'long', 'long', 'long']])(enc, $.sel_registerName('drawPrimitives:vertexStart:vertexCount:instanceCount:baseInstance:'), 0, 0, 1, 8, 3);
  enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  out.fetchStatus = Number(cb.status);
  var rows = ts.map(function (tt) { return atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(tt.rb.contents, 128).base64EncodedStringWithOptions(0))); });
  out.fetch = [];
  for (var i = 0; i < 8; ++i) out.fetch.push('i' + i + ' a=' + vec(rows[0], i * 16) + ' h=' + vec(rows[1], i * 16) + ' n,u=' + vec(rows[2], i * 16) + ' sn,f,q=' + vec(rows[3], i * 16));
}
// ---- wide ----
var pdw = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
set(pdw, 'vertexFunction', lib.newFunctionWithName('vsW')); set(pdw, 'fragmentFunction', lib.newFunctionWithName('fsW'));
for (var c = 0; c < 3; ++c) pdw.colorAttachments.objectAtIndexedSubscript(c).setValueForKey($(125), 'pixelFormat');
var err2 = $(), psoW = dev.newRenderPipelineStateWithDescriptorError(pdw, err2);
if (!psoW || psoW.isNil()) out.wideError = ObjC.unwrap(err2.localizedDescription);
else {
  var N = 16, tw = [target(N, N), target(N, N), target(N, N)];
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  for (var c = 0; c < 3; ++c) { var a = rp.colorAttachments.objectAtIndexedSubscript(c); set(a, 'texture', tw[c].rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1)); }
  var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(psoW); enc.drawPrimitivesVertexStartVertexCount(3, 0, 6); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  out.wideStatus = Number(cb.status);
  var rows = tw.map(function (tt) { return atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(tt.rb.contents, 256 * N).base64EncodedStringWithOptions(0))); });
  out.wide = [[2, 2], [5, 3], [13, 12], [12, 14], [7, 8], [8, 7]].map(function (p) { var o = p[1] * 256 + p[0] * 16;
    return '(' + p + ') v17=' + vec(rows[0], o) + ' v19,v2,v13=' + vec(rows[1], o) + ' v16,v11=' + vec(rows[2], o); });
}
JSON.stringify(out, null, 1);
