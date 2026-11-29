// On-device checks for the agy (gemini-4-carbon-high) streak-artifact hypotheses (run via osascript -l JavaScript).
// Every case draws a full-target triangle (-1,-1) (-1,3) (3,-1) in green; "OK" means the probe pixel is green.
//  V1 dynamic vertex stride: layout stride = MTLBufferLayoutStrideDynamic + setVertexBuffer:offset:attributeStride:8.
//     (H1: driver drops the runtime stride and programs the truncated 0xFFFFFFFF -> 12-bit 4095.)
//  V2 bytesNoCopy reuse: CPU rewrites the vertices through the raw pointer between command buffers.
//     (H2: host imports are cache-cleaned only on their first submit, so the GPU reads stale DRAM.)
//  V3 constant-address-space vertices: write after encode / before commit at an unaligned offset, and reads past
//     256 KiB (unaligned) / 512 KiB (aligned). (H3: encode-time snapshot and silent UBO size clamps.)
// CHECKS=V1,V2,V3 selects cases.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('valloc', ['long', ['long']]);
ObjC.bindFunction('labs', ['long', ['void*']]); // pointer -> integer address (same register on arm64)
function set(o, k, v) { o.setValueForKey(v, k); }
function env(k, d) { var v = $.NSProcessInfo.processInfo.environment.objectForKey(k); return v.isNil() ? d : ObjC.unwrap(v); }
var dev = $.MTLCreateSystemDefaultDevice();
var q = dev.newCommandQueue;
var src = [
  '#include <metal_stdlib>',
  'using namespace metal;',
  'struct VOut { float4 pos [[position]]; };',
  'struct VIn { float2 pos [[attribute(0)]]; };',
  'vertex VOut vs_attr(VIn in [[stage_in]]) { VOut o; o.pos = float4(in.pos, 0, 1); return o; }',
  'vertex VOut vs_dev(const device float2 *p [[buffer(0)]], uint vid [[vertex_id]]) { VOut o; o.pos = float4(p[vid], 0, 1); return o; }',
  'vertex VOut vs_const(constant float2 *p [[buffer(0)]], uint vid [[vertex_id]]) { VOut o; o.pos = float4(p[vid], 0, 1); return o; }',
  'struct Far { uint idx; };',
  'vertex VOut vs_const_far(constant float2 *p [[buffer(0)]], constant Far &f [[buffer(1)]], uint vid [[vertex_id]]) {',
  '  VOut o; o.pos = float4(p[vid == 2 ? f.idx : vid], 0, 1); return o; }',
  'fragment float4 fs_green() { return float4(0, 1, 0, 1); }',
].join('\n');
var err = $();
var lib = dev.newLibraryWithSourceOptionsError($(src), $(), err);
if (lib.isNil()) { console.log('compile failed: ' + ObjC.unwrap(err.localizedDescription)); throw 'x'; }
function pso(vsName, vdesc) {
  var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(d, 'vertexFunction', lib.newFunctionWithName(vsName));
  set(d, 'fragmentFunction', lib.newFunctionWithName('fs_green'));
  if (vdesc) set(d, 'vertexDescriptor', vdesc);
  d.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(80), 'pixelFormat');
  var e = $(); var p = dev.newRenderPipelineStateWithDescriptorError(d, e);
  if (p.isNil()) { console.log('pso ' + vsName + ' failed: ' + ObjC.unwrap(e.localizedDescription)); return null; }
  return p;
}
var W = 64;
function readbackTarget() {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, W, W, false);
  set(td, 'usage', $(5)); set(td, 'storageMode', $(0));
  var buf = dev.newBufferWithLengthOptions(W * W * 4, 0);
  return { buf: buf, tex: buf.newTextureWithDescriptorOffsetBytesPerRow(td, 0, W * 4) };
}
function pass(cb, tex) {
  var rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(a, 'texture', tex); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  return cb.renderCommandEncoderWithDescriptor(rp);
}
function green(rt, x, y) {
  var s = ObjC.unwrap($.NSData.dataWithBytesLength(rt.buf.contents, W * W * 4)
    .subdataWithRange($.NSMakeRange((y * W + x) * 4, 4)).base64EncodedStringWithOptions(0));
  return s === 'AP8A/w==' ? 'green' : s;
}
function addr(p) { return Number($.labs(p)); } // bindFunction returns a long as a string
function writeF32(dstAddr, floats) {
  var dv = new DataView(new ArrayBuffer(floats.length * 4)), s = '';
  for (var i = 0; i < floats.length; ++i) dv.setFloat32(i * 4, floats[i], true);
  for (var j = 0; j < floats.length * 4; ++j) s += String.fromCharCode(dv.getUint8(j));
  ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
  $.memcpy(dstAddr, $(s).dataUsingEncoding(5).bytes, floats.length * 4);
}
function writeU32(dstAddr, v) {
  var dv = new DataView(new ArrayBuffer(4)), s = ''; dv.setUint32(0, v, true);
  for (var j = 0; j < 4; ++j) s += String.fromCharCode(dv.getUint8(j));
  ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
  $.memcpy(dstAddr, $(s).dataUsingEncoding(5).bytes, 4);
}
function setVB(enc, buf, off, idx) {
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long', 'long']]);
  $.objc_msgSend(enc, $.sel_registerName('setVertexBuffer:offset:atIndex:'), buf, off, idx);
}
function setVBStride(enc, buf, off, stride, idx) {
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long', 'long', 'long']]);
  $.objc_msgSend(enc, $.sel_registerName('setVertexBuffer:offset:attributeStride:atIndex:'), buf, off, stride, idx);
}
function draw(p, binder, probe) {
  var rt = readbackTarget(), cb = q.commandBuffer, enc = pass(cb, rt.tex);
  enc.setRenderPipelineState(p); binder(enc);
  enc.drawPrimitivesVertexStartVertexCount(3 /*triangle*/, 0, 3); enc.endEncoding;
  return { rt: rt, cb: cb, done: function () { cb.commit; cb.waitUntilCompleted; var pr = probe || [32, 32];
    return green(rt, pr[0], pr[1]) + (cb.status == 4 ? '' : ' status=' + cb.status); } };
}
var FULL = [-1, -1, -1, 3, 3, -1], OFF = [-5, -5, -5, -5, -5, -5];
var which = env('CHECKS', 'V1,V2,V3').split(',');

if (which.indexOf('V1') >= 0) {
  var vb = dev.newBufferWithLengthOptions(8192, 0); writeF32(addr(vb.contents), FULL);
  function vdesc(strideObj) {
    var vd = $.NSClassFromString('MTLVertexDescriptor').vertexDescriptor;
    var a = vd.attributes.objectAtIndexedSubscript(0);
    set(a, 'format', $(29 /*Float2*/)); set(a, 'offset', $(0)); set(a, 'bufferIndex', $(0));
    set(vd.layouts.objectAtIndexedSubscript(0), 'stride', strideObj);
    return vd;
  }
  var pStatic = pso('vs_attr', vdesc($(8)));
  var dynVd = vdesc($.NSDecimalNumber.decimalNumberWithString('18446744073709551615'));
  console.log('V1 layout stride readback (expect 18446744073709551615): ' +
    ObjC.unwrap(dynVd.layouts.objectAtIndexedSubscript(0).valueForKey('stride').description));
  var pDyn = pso('vs_attr', dynVd);
  if (pStatic) console.log('V1 static stride 8 (control): ' + draw(pStatic, function (e) { setVB(e, vb, 0, 0); }).done());
  if (pDyn) console.log('V1 dynamic stride, attributeStride:8: ' + draw(pDyn, function (e) { setVBStride(e, vb, 0, 8, 0); }).done());
}

if (which.indexOf('V2') >= 0) {
  var pd = pso('vs_dev');
  var LEN = 16384, raw = Number($.valloc(LEN));
  writeF32(raw, OFF);
  ObjC.bindFunction('objc_msgSend', ['id', ['id', 'SEL', 'long', 'long', 'long', 'long']]);
  var nb = $.objc_msgSend(dev, $.sel_registerName('newBufferWithBytesNoCopy:length:options:deallocator:'), raw, LEN, 0, 0);
  var sb = dev.newBufferWithLengthOptions(LEN, 0), sAddr = addr(sb.contents);
  if (nb.isNil()) { console.log('V2 bytesNoCopy -> nil'); } else {
    var bad = 0, sbad = 0, log = [];
    for (var r = 0; r < 8; ++r) {
      var on = (r % 2) === 1;
      writeF32(raw, on ? FULL : OFF); writeF32(sAddr, on ? FULL : OFF);
      var got = draw(pd, function (e) { setVB(e, nb, 0, 0); }).done();
      var sgot = draw(pd, function (e) { setVB(e, sb, 0, 0); }).done();
      var exp = on ? 'green' : 'AAAA/w=='; // default clear colour is opaque black
      if (got !== exp) bad++; if (sgot !== exp) sbad++;
      log.push((on ? 'on' : 'off') + ':' + (got === exp ? 'ok' : got) + '/' + (sgot === exp ? 'ok' : sgot));
    }
    console.log('V2 bytesNoCopy rewrite between CBs: wrong ' + bad + '/8; shared-buffer control wrong ' + sbad + '/8  [' + log.join(' ') + ']');
  }
}

if (which.indexOf('V3') >= 0) {
  var pc = pso('vs_const'), pf = pso('vs_const_far');
  var big = dev.newBufferWithLengthOptions(1 << 20, 0), bAddr = addr(big.contents);
  [8, 16].forEach(function (off) {
    writeF32(bAddr + off, FULL);
    console.log('V3 constant ptr, offset ' + off + ', written before encode: ' + draw(pc, function (e) { setVB(e, big, off, 0); }).done());
    writeF32(bAddr + off, OFF);
    var d = draw(pc, function (e) { setVB(e, big, off, 0); });
    writeF32(bAddr + off, FULL); // after encode, before commit: Metal must see it
    console.log('V3 constant ptr, offset ' + off + ', written after encode before commit: ' + d.done());
  });
  [[8, 40000], [16, 40000], [16, 70000]].forEach(function (c) {
    var off = c[0], idx = c[1], fb = dev.newBufferWithLengthOptions(16, 0);
    writeU32(addr(fb.contents), idx);
    writeF32(bAddr + off, [-1, -1, -1, 3]); writeF32(bAddr + off + idx * 8, [3, -1]);
    var res = draw(pf, function (e) { setVB(e, big, off, 0); setVB(e, fb, 0, 1); }, [48, 48]).done();
    console.log('V3 constant ptr, offset ' + off + ', vertex at byte ' + (idx * 8) + ': ' + res);
  });
}
