// BC1-BC7 on-device check (osascript -l JavaScript); compare a tablet run with an Apple GPU Mac.
//   1. supportsBCTextureCompression and creation of all 14 BC formats (32x16, Shared).
//   2. Photos' thumbnail atlas: 4080x240 BC7 in Managed storage, replaceRegion: then getBytes: round trip,
//      plus a BC7 sRGB view.
//   3. GPU sampling: 8x8 BC1, BC3 and BC7 textures whose four 4x4 blocks are solid red, green, blue and white
//      are drawn into an 8x8 RGBA8 target; the centre texel of each block is printed.
//   4. Row pitch: a 4080x8 BC7 texture (1020 blocks per row, 16,320 bytes) with a different solid colour per
//      block column is sampled at block columns 0, 1, 255, 256, 1019 of both block rows.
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
function words(arr) {
  var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d);
  var dv = new DataView(new ArrayBuffer(arr.length * 8)); arr.forEach(function (v, i) { dv.setUint32(i * 8, v, true); });
  $.memcpy(Number($.labs(d.mutableBytes)), bytesOf(dv).bytes, arr.length * 8); return d.mutableBytes;
}
function bytesOf(dv) { var s = ''; for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i)); return $(s).dataUsingEncoding(5); }
function b64(data) { return ObjC.unwrap(data.base64EncodedStringWithOptions(0)); }
function atobLite(s) { var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) { var c = t.indexOf(s.charAt(i)); if (c < 0) continue; b = (b << 6) | c; n += 6; if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); } } return o; }
function texDesc(fmt, w, h, storage) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, w, h, false);
  set(td, 'usage', $(1)); set(td, 'storageMode', $(storage)); return td;
}
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue, out = { device: ObjC.unwrap(dev.name) };
out.supportsBC = !!dev.supportsBCTextureCompression;

var fmts = [130, 131, 132, 133, 134, 135, 140, 141, 142, 143, 150, 151, 152, 153], created = 0;
fmts.forEach(function (f) { var t = dev.newTextureWithDescriptor(texDesc(f, 32, 16, 0)); if (t && !t.isNil()) created++; });
out.created = created + '/14';

// Atlas round trip (16,320 bytes per block row x 60 block rows).
var bpr = 1020 * 16, rows = 60, total = bpr * rows;
var atlas = dev.newTextureWithDescriptor(texDesc(152, 4080, 240, 1 /*Managed*/));
if (!atlas || atlas.isNil()) { out.atlas = 'newTexture -> nil'; } else {
  var src = $.NSMutableData.dataWithLength(total), sp = Number($.labs(src.mutableBytes));
  var chunk = new DataView(new ArrayBuffer(bpr));
  for (var r = 0; r < rows; ++r) {
    for (var i = 0; i < bpr; ++i) chunk.setUint8(i, (r * bpr + i) * 131 + 17 & 255);
    $.memcpy(sp + r * bpr, bytesOf(chunk).bytes, bpr);
  }
  msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(atlas, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'),
    words([0, 0, 0, 4080, 240, 1]), 0, src.mutableBytes, bpr);
  var dst = $.NSMutableData.dataWithLength(total);
  msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(atlas, $.sel_registerName('getBytes:bytesPerRow:fromRegion:mipmapLevel:'),
    dst.mutableBytes, bpr, words([0, 0, 0, 4080, 240, 1]), 0);
  out.atlas = src.isEqualToData(dst) ? 'round trip ok' : 'round trip MISMATCH';
  var view = atlas.newTextureViewWithPixelFormat(153);
  out.srgbView = !!(view && !view.isNil());
}

// Solid-colour blocks. BC1: color0 (RGB565), color1, 32-bit indices all 0 -> color0.
function bc1Block(r, g, b) { var c = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3); return [c & 255, c >> 8, 0, 0, 0, 0, 0, 0]; }
// BC3: alpha block (a0 = a1 = 255, indices 0) then a BC1 colour block.
function bc3Block(r, g, b) { return [255, 255, 0, 0, 0, 0, 0, 0].concat(bc1Block(r, g, b)); }
// BC7 mode 6: mode bits, R0 R1 G0 G1 B0 B1 A0 A1 (7 bits each), P0 P1, then 63 index bits (all 0 -> endpoint 0).
// Endpoint value = (7-bit << 1) | p, so with p = 1 a channel is 2*v+1 (v = 0 -> 1, v = 127 -> 255).
function bc7Block(r, g, b) {
  var bits = [], push = function (v, n) { for (var i = 0; i < n; ++i) bits.push((v >> i) & 1); };
  push(0x40, 7);
  [r, r, g, g, b, b, 255, 255].forEach(function (c) { push(c >> 1, 7); });
  push(1, 1); push(1, 1);
  while (bits.length < 128) bits.push(0);
  var out = []; for (var k = 0; k < 16; ++k) { var v = 0; for (var j = 0; j < 8; ++j) v |= bits[k * 8 + j] << j; out.push(v); }
  return out;
}
var srcMsl = ['#include <metal_stdlib>', 'using namespace metal;', 'struct VOut { float4 pos [[position]]; float2 uv; };',
  'vertex VOut vs(uint vid [[vertex_id]]) { float2 p = float2((vid << 1) & 2, vid & 2); VOut o; o.pos = float4(p * 2 - 1, 0, 1); o.uv = float2(p.x, 1 - p.y); return o; }',
  'struct Off { uint2 o; };',
  'fragment float4 fs(VOut in [[stage_in]], texture2d<float> t [[texture(0)]], constant Off &off [[buffer(0)]]) { return t.read(uint2(in.pos.xy) + off.o); }'].join('\n');
var err = $(), lib = dev.newLibraryWithSourceOptionsError($(srcMsl), $(), err);
var pd = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
set(pd, 'vertexFunction', lib.newFunctionWithName('vs')); set(pd, 'fragmentFunction', lib.newFunctionWithName('fs'));
pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70), 'pixelFormat');
var pso = dev.newRenderPipelineStateWithDescriptorError(pd, $());
// Draw texture t (texel offset ox, oy) into an 8x8 RGBA8 target; returns a texel reader.
function sample(t, ox, oy) {
  var rtd = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, 8, 8, false);
  set(rtd, 'usage', $(5)); set(rtd, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(256 * 8, 0), rt = rb.newTextureWithDescriptorOffsetBytesPerRow(rtd, 0, 256);
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0); set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(pso); enc.setFragmentTextureAtIndex(t, 0);
  var od = new DataView(new ArrayBuffer(8)); od.setUint32(0, ox, true); od.setUint32(4, oy, true);
  msg(['void', ['id', 'SEL', 'void*', 'long', 'long']])(enc, $.sel_registerName('setFragmentBytes:length:atIndex:'), bytesOf(od).bytes, 8, 0);
  enc.drawPrimitivesVertexStartVertexCount(3, 0, 3); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var px = atobLite(b64($.NSData.dataWithBytesLength(rb.contents, 256 * 8)));
  return { status: Number(cb.status), at: function (x, y) { var o = y * 256 + x * 4; return [0, 1, 2, 3].map(function (k) { return px.charCodeAt(o + k); }).join(','); } };
}
function upload(fmt, w, h, blocks, bpr) {
  var t = dev.newTextureWithDescriptor(texDesc(fmt, w, h, 0));
  var flat = [].concat.apply([], blocks), dv = new DataView(new ArrayBuffer(flat.length));
  flat.forEach(function (v, i) { dv.setUint8(i, v); });
  msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(t, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'),
    words([0, 0, 0, w, h, 1]), 0, bytesOf(dv).bytes, bpr);
  return t;
}
var colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
[['bc1', 130, bc1Block, 8], ['bc3', 134, bc3Block, 16], ['bc7', 152, bc7Block, 16]].forEach(function (f) {
  var t = upload(f[1], 8, 8, colours.map(function (c) { return f[2](c[0], c[1], c[2]); }), 2 * f[3]);
  var r = sample(t, 0, 0);
  out[f[0] + 'Sample'] = { status: r.status, red: r.at(2, 2), green: r.at(6, 2), blue: r.at(2, 6), white: r.at(6, 6) };
});
// Wide BC7: block column c in block row r gets colour (c & 255, c >> 2 & 255, r * 128).
var wide = [];
for (var br = 0; br < 2; ++br) for (var bc = 0; bc < 1020; ++bc) wide.push(bc7Block(bc & 255, (bc >> 2) & 255, br * 128));
var wt = upload(152, 4080, 8, wide, 1020 * 16), wr = {};
[0, 1, 255, 256, 1019].forEach(function (c) {
  var r = sample(wt, c * 4 - (c * 4 >= 4 ? 4 : 0), 0);   // read block c (and c-1 / c+1) through an 8x8 window
  var x = (c * 4 >= 4) ? 6 : 2;
  wr['col' + c] = r.at(x, 2) + ' | row1 ' + r.at(x, 6);
});
out.bc7Wide = wr;
JSON.stringify(out);
