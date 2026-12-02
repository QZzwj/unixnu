// Vertex -> fragment varying linkage on a two-triangle quad (osascript -l JavaScript; compare tablet vs Mac).
// A sprite renderer whose fragment stage picks up the wrong varying shows a seam along the quad diagonal,
// because a non-planar per-vertex value interpolates differently in the two triangles.
//   A  fragment inputs in the vertex output order (baseline)
//   B  fragment inputs are a reordered subset of the vertex outputs, matched by [[user(...)]] names
//   C  [[flat]] uint written as the vertex id (shows each triangle's provoking vertex)
//   D  [[center_no_perspective]] UV with per-vertex w = 1, 2, 3, 4 (x, y pre-multiplied so the quad is unchanged)
//   E  default (perspective) UV with the same w values
// Prints RGBA (0..255) at six points: two in the upper-left triangle, two in the lower-right, two near the seam.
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
var msl = [
  '#include <metal_stdlib>', 'using namespace metal;',
  // Six vertices: TL TR BL / TR BR BL. Corner uv: TL (0,0) TR (1,0) BL (0,1) BR (1,1).
  'constant float2 kPos[6] = { float2(-1, 1), float2(1, 1), float2(-1, -1), float2(1, 1), float2(1, -1), float2(-1, -1) };',
  'constant float2 kUv[6] = { float2(0, 0), float2(1, 0), float2(0, 1), float2(1, 0), float2(1, 1), float2(0, 1) };',
  'constant float kW[6] = { 1, 2, 3, 2, 4, 3 };',
  'struct VOut { float4 pos [[position]]; float2 a [[user(la)]]; float4 b [[user(lb)]]; float2 c [[user(lc)]];',
  '  uint id [[flat]] [[user(lid)]]; float2 np [[center_no_perspective]] [[user(lnp)]]; float2 pp [[user(lpp)]]; };',
  'vertex VOut vs(uint vid [[vertex_id]]) { VOut o; float2 uv = kUv[vid]; float w = kW[vid];',
  '  o.pos = float4(kPos[vid] * w, 0, w); o.a = uv; o.b = float4(0.25, 0.5, 0.75, 1.0) * uv.x;',
  '  o.c = float2(uv.x * uv.y, 0.5); o.id = vid; o.np = uv; o.pp = uv; return o; }',
  'fragment float4 fsA(VOut in [[stage_in]]) { return float4(in.a.x, in.a.y, in.c.x, in.b.w); }',
  'struct FB { float4 pos [[position]]; float2 c [[user(lc)]]; float2 a [[user(la)]]; };',
  'fragment float4 fsB(FB in [[stage_in]]) { return float4(in.a.x, in.a.y, in.c.x, 1); }',
  'struct FC { float4 pos [[position]]; uint id [[flat]] [[user(lid)]]; };',
  'fragment float4 fsC(FC in [[stage_in]]) { return float4(float(in.id) / 8.0, 0, 0, 1); }',
  'struct FD { float4 pos [[position]]; float2 np [[center_no_perspective]] [[user(lnp)]]; };',
  'fragment float4 fsD(FD in [[stage_in]]) { return float4(in.np.x, in.np.y, 0, 1); }',
  'struct FE { float4 pos [[position]]; float2 pp [[user(lpp)]]; };',
  'fragment float4 fsE(FE in [[stage_in]]) { return float4(in.pp.x, in.pp.y, 0, 1); }'].join('\n');
var err = $(), lib = dev.newLibraryWithSourceOptionsError($(msl), $(), err);
if (!lib || lib.isNil()) { out.compileError = ObjC.unwrap(err.localizedDescription); }
var N = 16, rowBytes = 256;
var pts = [[3, 3], [6, 2], [12, 13], [13, 9], [6, 9], [9, 6]];
function drawCase(fs) {
  var pd = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(pd, 'vertexFunction', lib.newFunctionWithName('vs')); set(pd, 'fragmentFunction', lib.newFunctionWithName(fs));
  pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70), 'pixelFormat');
  var e = $(), pso = dev.newRenderPipelineStateWithDescriptorError(pd, e);
  if (!pso || pso.isNil()) return 'pipeline error: ' + ObjC.unwrap(e.localizedDescription);
  var rtd = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, N, N, false);
  set(rtd, 'usage', $(5)); set(rtd, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(rowBytes * N, 0), rt = rb.newTextureWithDescriptorOffsetBytesPerRow(rtd, 0, rowBytes);
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0); set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(pso);
  enc.drawPrimitivesVertexStartVertexCount(3, 0, 6); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var px = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, rowBytes * N).base64EncodedStringWithOptions(0)));
  return 'status=' + cb.status + ' ' + pts.map(function (p) { var o = p[1] * rowBytes + p[0] * 4;
    return '(' + p + ')=' + [0, 1, 2, 3].map(function (k) { return px.charCodeAt(o + k); }).join(','); }).join(' ');
}
['fsA', 'fsB', 'fsC', 'fsD', 'fsE'].forEach(function (f) { out[f] = drawCase(f); });
JSON.stringify(out, null, 1);
