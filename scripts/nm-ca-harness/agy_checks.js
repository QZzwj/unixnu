// On-device checks for the agy (gemini-4-carbon-high) hypotheses on NativeMetal rendering
// (run on the tablet via osascript -l JavaScript; honours NATIVE_METAL_* env switches).
//  E1 deferred store: pass starts with storeAction DontCare, draws white, then setColorStoreAction:Store.
//     Metal: the white must be stored. (Hypothesis 2: driver ignores the deferred store -> stays black in GMEM.)
//  E2 clamp_to_zero: R8Unorm mask filled with 1.0, sampled at (-0.5,-0.5) with address::clamp_to_zero.
//     Metal: (0,0,0,0). (Hypothesis 3: alpha comes back 1.)
//  E3 cross-CB coherency: CB k renders colour k into private texture T, CB k+1 samples T into a readback
//     target; 20 rounds, waits only at the end. (Hypothesis 1B: stale/missing data across command buffers.)
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
function set(o, k, v) { o.setValueForKey(v, k); }
var dev = $.MTLCreateSystemDefaultDevice();
var q = dev.newCommandQueue;
var src = [
  '#include <metal_stdlib>',
  'using namespace metal;',
  'struct VOut { float4 pos [[position]]; float2 uv; };',
  'vertex VOut vs_full(uint vid [[vertex_id]]) {',
  '  float2 p = float2((vid & 1) ? 1.0 : -1.0, (vid & 2) ? 1.0 : -1.0);',
  '  VOut o; o.pos = float4(p, 0, 1); o.uv = float2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); return o; }',
  'fragment float4 fs_white() { return float4(1, 1, 1, 1); }',
  'fragment float fs_one() { return 1.0; }',
  'struct Col { float4 c; };',
  'fragment float4 fs_const(constant Col &u [[buffer(0)]]) { return u.c; }',
  'fragment float4 fs_clamp0(VOut in [[stage_in]], texture2d<float> t [[texture(0)]]) {',
  '  constexpr sampler s(coord::normalized, address::clamp_to_zero, filter::linear);',
  '  return t.sample(s, in.uv.x < 0.5 ? float2(-0.5, -0.5) : float2(0.5, 0.5)); }',
  'fragment float4 fs_copy(VOut in [[stage_in]], texture2d<float> t [[texture(0)]]) {',
  '  constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::nearest);',
  '  return t.sample(s, in.uv); }',
].join('\n');
var err = $();
var lib = dev.newLibraryWithSourceOptionsError($(src), $(), err);
if (lib.isNil()) { console.log('compile failed: ' + ObjC.unwrap(err.localizedDescription)); throw 'x'; }
function pso(fsName, fmt) {
  var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(d, 'vertexFunction', lib.newFunctionWithName('vs_full'));
  set(d, 'fragmentFunction', lib.newFunctionWithName(fsName));
  d.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(fmt), 'pixelFormat');
  var e = $(); var p = dev.newRenderPipelineStateWithDescriptorError(d, e);
  if (p.isNil()) { console.log('pso ' + fsName + ' failed: ' + ObjC.unwrap(e.localizedDescription)); throw 'x'; }
  return p;
}
function texDesc(fmt, w, h, storage) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, w, h, false);
  set(td, 'usage', $(5)); set(td, 'storageMode', $(storage));
  return td;
}
function readbackTarget(w, h) {
  var buf = dev.newBufferWithLengthOptions(w * h * 4, 0);
  return { buf: buf, tex: buf.newTextureWithDescriptorOffsetBytesPerRow(texDesc(80, w, h, 0), 0, w * 4) };
}
function pass(cb, tex, load, store) {
  var rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(a, 'texture', tex); set(a, 'loadAction', $(load)); set(a, 'storeAction', $(store));
  return cb.renderCommandEncoderWithDescriptor(rp);
}
function px(buf, w, x, y) {
  return ObjC.unwrap($.NSData.dataWithBytesLength(buf.contents, w * w * 4)
    .subdataWithRange($.NSMakeRange((y * w + x) * 4, 4)).base64EncodedStringWithOptions(0));
}
var which = (ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('CHECKS')) || 'E1,E2,E3').split(',');

if (which.indexOf('E1') >= 0) {
  var W = 64, rt = readbackTarget(W, W), p = pso('fs_white', 80);
  var cb = q.commandBuffer;
  // Metal only allows the deferred setColorStoreAction: when the descriptor said MTLStoreActionUnknown (4);
  // E1_INITIAL overrides it (0 = DontCare is API misuse, kept only to show the driver ignores the call).
  var initial = parseInt(ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('E1_INITIAL')) || '4');
  var enc = pass(cb, rt.tex, 2 /*clear*/, initial);
  enc.setRenderPipelineState(p); enc.drawPrimitivesVertexStartVertexCount(4, 0, 4);
  enc.setColorStoreActionAtIndex(1 /*Store*/, 0);
  enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var v = px(rt.buf, W, 32, 32);
  console.log('E1 (initial storeAction ' + initial + ') deferred setColorStoreAction:Store -> centre=' + v + (v === '/////w==' ? ' OK(white)' : ' WRONG(expected white /////w==)'));
}
if (which.indexOf('E2') >= 0) {
  var mask = dev.newTextureWithDescriptor(texDesc(10 /*R8Unorm*/, 16, 16, 2));
  var cb2 = q.commandBuffer;
  var e1 = pass(cb2, mask, 2, 1); e1.setRenderPipelineState(pso('fs_one', 10)); e1.drawPrimitivesVertexStartVertexCount(4, 0, 4); e1.endEncoding;
  var W2 = 16, rt2 = readbackTarget(W2, W2);
  var e2 = pass(cb2, rt2.tex, 2, 1); e2.setRenderPipelineState(pso('fs_clamp0', 80));
  e2.setFragmentTextureAtIndex(mask, 0); e2.drawPrimitivesVertexStartVertexCount(4, 0, 4); e2.endEncoding;
  cb2.commit; cb2.waitUntilCompleted;
  var out2 = px(rt2.buf, W2, 2, 8), in2 = px(rt2.buf, W2, 13, 8);
  console.log('E2 clamp_to_zero R8: outside BGRA=' + out2 + (out2 === 'AAAAAA==' ? ' OK(0,0,0,0)' : ' WRONG(expected AAAAAA==)') +
              ' | inside control BGRA=' + in2 + (in2 === 'AAD//w==' ? ' OK(1,0,0,1)' : ' WRONG(expected AAD//w==)'));
}
if (which.indexOf('E3') >= 0) {
  var W3 = 64, T = dev.newTextureWithDescriptor(texDesc(80, W3, W3, 2)), pc = pso('fs_const', 80), pcopy = pso('fs_copy', 80);
  var targets = [], rounds = 20, bad = 0, firstBad = '';
  for (var k = 0; k < rounds; ++k) {
    var colBuf = dev.newBufferWithLengthOptions(16, 0);
    // colour k: r = k/20, g = 1 - k/20, b = (k % 2), a = 1, written via NSData -> memcpy-free path: setFragmentBytes is a pointer API,
    // so use a tiny MSL-side constant buffer filled through a Shared buffer's contents.
    var fl = [k / rounds, 1 - k / rounds, k % 2, 1];
    var bytes = ''; var dv = new DataView(new ArrayBuffer(16));
    for (var i = 0; i < 4; ++i) dv.setFloat32(i * 4, fl[i], true);
    for (var j = 0; j < 16; ++j) bytes += String.fromCharCode(dv.getUint8(j));
    ObjC.bindFunction('memcpy', ['void*', ['void*', 'void*', 'long']]);
    $.memcpy(colBuf.contents, $(bytes).dataUsingEncoding(5).bytes, 16);
    var cbA = q.commandBuffer;
    var ea = pass(cbA, T, 2, 1); ea.setRenderPipelineState(pc);
    ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
    ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long', 'long']]);
    $.objc_msgSend(ea, $.sel_registerName('setFragmentBuffer:offset:atIndex:'), colBuf, 0, 0);
    ea.drawPrimitivesVertexStartVertexCount(4, 0, 4); ea.endEncoding; cbA.commit;
    var rt3 = readbackTarget(W3, W3); targets.push({ rt: rt3, fl: fl });
    var cbB = q.commandBuffer;
    var eb = pass(cbB, rt3.tex, 2, 1); eb.setRenderPipelineState(pcopy); eb.setFragmentTextureAtIndex(T, 0);
    eb.drawPrimitivesVertexStartVertexCount(4, 0, 4); eb.endEncoding; cbB.commit;
    if (k === rounds - 1) cbB.waitUntilCompleted;
  }
  for (var r = 0; r < rounds; ++r) {
    var d = $.NSData.dataWithBytesLength(targets[r].rt.buf.contents, 4);
    var s = ObjC.unwrap(d.base64EncodedStringWithOptions(0));
    // expected BGRA bytes from float colour
    var fl2 = targets[r].fl, ex = [fl2[2], fl2[1], fl2[0], fl2[3]].map(function (f) { return Math.round(f * 255); });
    var got = []; var raw = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(d, 5));
    for (var c = 0; c < 4; ++c) got.push(raw.charCodeAt(c));
    var ok = got.every(function (g, ii) { return Math.abs(g - ex[ii]) <= 1; });
    if (!ok) { bad++; if (!firstBad) firstBad = 'round ' + r + ' got ' + got.join(',') + ' expected ' + ex.join(','); }
  }
  console.log('E3 cross-CB render->sample: ' + (rounds - bad) + '/' + rounds + ' correct' + (bad ? ' first bad: ' + firstBad : ''));
}
