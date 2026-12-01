// Sample packed 4:2:2 textures (MTLPixelFormatGBGR422 = 240, MTLPixelFormatBGRG422 = 241) in a fragment shader and
// print the RGBA8 results, to compare a tablet run against an Apple GPU Mac (osascript -l JavaScript).
// Source: 16x4 texels; pixel pair p (x = 2p, 2p+1) has Y0 = 16 + 24p, Y1 = Y0 + 12, Cb = 40 + 20p, Cr = 220 - 20p.
// Each texel is drawn into a 4x4 block of a 64x16 target (nearest, no scaling) and the block centre is read.
// Also draws the texture minified to 7x3 with linear filtering (like a downscaled image), printing all pixels.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue;
var keep = [];
function words(arr) {
  var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d);
  var dv = new DataView(new ArrayBuffer(arr.length * 8)); arr.forEach(function (v, i) { dv.setUint32(i * 8, v, true); });
  $.memcpy(Number($.labs(d.mutableBytes)), bytesOf(dv).bytes, arr.length * 8); return d.mutableBytes;
}
function bytesOf(dv) { var s = ''; for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i)); return $(s).dataUsingEncoding(5); }
function atobLite(s) { var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) { var c = t.indexOf(s.charAt(i)); if (c < 0) continue; b = (b << 6) | c; n += 6; if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); } } return o; }
var src = [
  '#include <metal_stdlib>', 'using namespace metal;',
  'struct VOut { float4 pos [[position]]; float2 uv; };',
  'vertex VOut vs(uint vid [[vertex_id]]) { float2 p = float2((vid << 1) & 2, vid & 2); VOut o; o.pos = float4(p * 2 - 1, 0, 1); o.uv = float2(p.x, 1 - p.y); return o; }',
  'fragment float4 fs_nearest(VOut in [[stage_in]], texture2d<float> t [[texture(0)]]) { constexpr sampler s(filter::nearest); return t.sample(s, in.uv); }',
  'fragment float4 fs_linear(VOut in [[stage_in]], texture2d<float> t [[texture(0)]]) { constexpr sampler s(filter::linear); return t.sample(s, in.uv); }',
  'fragment float4 fs_read(VOut in [[stage_in]], texture2d<float> t [[texture(0)]]) { return t.read(uint2(in.pos.xy) / 4); }',
].join('\n');
var err = $(), lib = dev.newLibraryWithSourceOptionsError($(src), $(), err);
if (lib.isNil()) { console.log('compile failed: ' + ObjC.unwrap(err.localizedDescription)); throw 'x'; }
function pso(fs) {
  var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(d, 'vertexFunction', lib.newFunctionWithName('vs')); set(d, 'fragmentFunction', lib.newFunctionWithName(fs));
  d.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70), 'pixelFormat');
  var e = $(), p = dev.newRenderPipelineStateWithDescriptorError(d, e);
  if (p.isNil()) console.log('pso ' + fs + ' failed: ' + ObjC.unwrap(e.localizedDescription));
  return p;
}
var TW = 16, TH = 4;
function makeTex(fmt) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, TW, TH, false);
  set(td, 'usage', $(1)); set(td, 'storageMode', $(0));
  var t = dev.newTextureWithDescriptor(td);
  if (t.isNil()) return null;
  var dv = new DataView(new ArrayBuffer(TW * 2 * TH));
  for (var y = 0; y < TH; ++y) for (var p = 0; p < TW / 2; ++p) {
    var Y0 = 16 + 24 * p + 2 * y, Y1 = Y0 + 12, Cb = 40 + 20 * p, Cr = 220 - 20 * p, o = y * TW * 2 + p * 4;
    var bytes = fmt === 240 ? [Y0, Cb, Y1, Cr] : [Cb, Y0, Cr, Y1];   // GBGR = Y0 Cb Y1 Cr ; BGRG = Cb Y0 Cr Y1
    bytes.forEach(function (v, k) { dv.setUint8(o + k, v); });
  }
  var data = bytesOf(dv);
  msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(t, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'),
    words([0, 0, 0, TW, TH, 1]), 0, data.bytes, TW * 2);
  return t;
}
function render(p, tex, W, H) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, W, H, false);
  set(td, 'usage', $(5)); set(td, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(256 * H, 0), rt = rb.newTextureWithDescriptorOffsetBytesPerRow(td, 0, 256);
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp);
  enc.setRenderPipelineState(p); enc.setFragmentTextureAtIndex(tex, 0);
  enc.drawPrimitivesVertexStartVertexCount(3, 0, 3); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var bin = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, 256 * H).base64EncodedStringWithOptions(0)));
  return { px: function (x, y) { var o = y * 256 + x * 4; return [0, 1, 2].map(function (k) { return bin.charCodeAt(o + k); }).join(','); }, status: Number(cb.status) };
}
var pRead = pso('fs_read'), pNear = pso('fs_nearest'), pLin = pso('fs_linear');
[240, 241].forEach(function (fmt) {
  var name = fmt === 240 ? 'GBGR422' : 'BGRG422';
  var t = makeTex(fmt);
  if (!t) { console.log(name + ': newTexture -> nil'); return; }
  var r = render(pRead, t, 64, 16), row = [];
  for (var x = 0; x < TW; ++x) row.push(r.px(x * 4 + 2, 2));
  console.log(name + ' read  row0: ' + row.join(' | ') + (r.status === 4 ? '' : ' status=' + r.status));
  var r2 = render(pNear, t, 64, 16), row2 = [];
  for (var x2 = 0; x2 < TW; ++x2) row2.push(r2.px(x2 * 4 + 2, 6));
  console.log(name + ' near  row1: ' + row2.join(' | '));
  var r3 = render(pLin, t, 7, 3), rows3 = [];
  for (var y3 = 0; y3 < 3; ++y3) { var rr = []; for (var x3 = 0; x3 < 7; ++x3) rr.push(r3.px(x3, y3)); rows3.push(rr.join(' ')); }
  console.log(name + ' linear 7x3: ' + rows3.join(' / '));
});
// Strip upload: the same 4:2:2 data uploaded into a 64x64 texture by GPU blits of STRIP rows each
// (copyFromBuffer:...toTexture:), compared texel by texel (fs_read) with a replaceRegion upload of the same data.
function bigData(fmt, W, H) {
  var dv = new DataView(new ArrayBuffer(W * 2 * H));
  for (var y = 0; y < H; ++y) for (var p = 0; p < W / 2; ++p) {
    var Y0 = (7 * p + 3 * y) & 255, Y1 = (Y0 + 40) & 255, Cb = (30 + 11 * p + 5 * y) & 255, Cr = (200 - 9 * p + 7 * y) & 255, o = y * W * 2 + p * 4;
    (fmt === 240 ? [Y0, Cb, Y1, Cr] : [Cb, Y0, Cr, Y1]).forEach(function (v, k) { dv.setUint8(o + k, v); });
  }
  return bytesOf(dv);
}
function readAll(tex, W, H) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, W * 4, H * 4, false);
  set(td, 'usage', $(5)); set(td, 'storageMode', $(0));
  var bpr = W * 16, rb = dev.newBufferWithLengthOptions(bpr * H * 4, 0), rt = rb.newTextureWithDescriptorOffsetBytesPerRow(td, 0, bpr);
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp);
  enc.setRenderPipelineState(pRead); enc.setFragmentTextureAtIndex(tex, 0);
  enc.drawPrimitivesVertexStartVertexCount(3, 0, 3); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var bin = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, bpr * H * 4).base64EncodedStringWithOptions(0)));
  var out = []; for (var y = 0; y < H; ++y) { var r = []; for (var x = 0; x < W; ++x) { var o = (y * 4 + 2) * bpr + (x * 4 + 2) * 4; r.push(bin.substr(o, 3)); } out.push(r); }
  return out;
}
[240, 241].forEach(function (fmt) {
  var name = fmt === 240 ? 'GBGR422' : 'BGRG422', W = 64, H = 64;
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, W, H, false);
  set(td, 'usage', $(1)); set(td, 'storageMode', $(2 /*private*/));
  var tdS = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, W, H, false);
  set(tdS, 'usage', $(1)); set(tdS, 'storageMode', $(0));
  var ref = dev.newTextureWithDescriptor(tdS), data = bigData(fmt, W, H);
  if (ref.isNil()) { console.log(name + ' strip: newTexture -> nil'); return; }
  msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(ref, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'), words([0, 0, 0, W, H, 1]), 0, data.bytes, W * 2);
  var refPx = readAll(ref, W, H);
  [16, 8, 5].forEach(function (STRIP) {
    var tex = dev.newTextureWithDescriptor(td);
    var buf = dev.newBufferWithBytesLengthOptions(data.bytes, W * 2 * H, 0);
    var cb = q.commandBuffer, bl = cb.blitCommandEncoder;
    for (var y0 = 0; y0 < H; y0 += STRIP) {
      var h = Math.min(STRIP, H - y0);
      msg(['void', ['id', 'SEL', 'id', 'long', 'long', 'long', 'void*', 'id', 'long', 'long', 'void*']])(bl,
        $.sel_registerName('copyFromBuffer:sourceOffset:sourceBytesPerRow:sourceBytesPerImage:sourceSize:toTexture:destinationSlice:destinationLevel:destinationOrigin:'),
        buf, y0 * W * 2, W * 2, W * 2 * h, words([W, h, 1]), tex, 0, 0, words([0, y0, 0]));
    }
    bl.endEncoding; cb.commit; cb.waitUntilCompleted;
    var got = readAll(tex, W, H), bad = 0, rows = {};
    for (var y = 0; y < H; ++y) for (var x = 0; x < W; ++x) if (got[y][x] !== refPx[y][x]) { bad++; rows[y] = (rows[y] || 0) + 1; }
    console.log(name + ' strip ' + STRIP + ' rows (private, blit): ' + (bad ? 'WRONG ' + bad + '/' + (W * H) + ' rows ' + Object.keys(rows).slice(0, 12).join(',') : 'ok') +
      (cb.status == 4 ? '' : ' status=' + cb.status));
  });
});

'done';
