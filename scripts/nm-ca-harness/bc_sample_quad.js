// Sampling a BC7 atlas sprite the way a sprite renderer does (osascript -l JavaScript; compare tablet vs Mac):
// a two-triangle quad with per-vertex UVs and sample() through a sampler (normalized and pixel coordinates,
// nearest/linear, a half-precision repeat + mip-filter variant), rather than read().
// The 4080x240 BC7 atlas (Managed) gets a 240x150 sprite at x = 480 (60x38 blocks) where block (bx, by) is a
// solid colour (4 bx, 6 by, 200). The quad covers a 60x38 target, one pixel per block centre, so every output
// pixel has a known colour. Mismatches are counted per triangle (upper-left / lower-right of the diagonal).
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
var replace = msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']]), selReplace = $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:');
var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(152, 4080, 240, false);
set(td, 'usage', $(1)); set(td, 'storageMode', $(1));
var atlas = dev.newTextureWithDescriptor(td);
var BW = 60, BH = 38, sx = 480;
var sprite = new DataView(new ArrayBuffer(BW * 16 * BH));
for (var by = 0; by < BH; ++by) for (var bx = 0; bx < BW; ++bx) {
  var blk = bc7Block(bx * 4, by * 6, 200); for (var j = 0; j < 16; ++j) sprite.setUint8((by * BW + bx) * 16 + j, blk[j]);
}
replace(atlas, selReplace, words([sx, 0, 0, 240, 150, 1]), 0, bytesOf(sprite).bytes, BW * 16);

var srcMsl = ['#include <metal_stdlib>', 'using namespace metal;',
  'struct V { float2 pos; float2 uv; };', 'struct VOut { float4 pos [[position]]; float2 uv; };',
  'vertex VOut vs(uint vid [[vertex_id]], constant V *v [[buffer(0)]]) { VOut o; o.pos = float4(v[vid].pos, 0, 1); o.uv = v[vid].uv; return o; }',
  'fragment float4 fsNearest(VOut in [[stage_in]], texture2d<float> t [[texture(0)]]) { constexpr sampler s(filter::nearest, address::clamp_to_edge); return t.sample(s, in.uv); }',
  'fragment float4 fsLinear(VOut in [[stage_in]], texture2d<float> t [[texture(0)]]) { constexpr sampler s(filter::linear, address::clamp_to_edge); return t.sample(s, in.uv); }',
  // Pixel-coordinate samplers: uv scaled to texels of the 4080x240 atlas.
  'fragment float4 fsPixNearest(VOut in [[stage_in]], texture2d<float> t [[texture(0)]]) { constexpr sampler s(coord::pixel, filter::nearest, address::clamp_to_edge); return t.sample(s, in.uv * float2(4080, 240)); }',
  'fragment float4 fsPixLinear(VOut in [[stage_in]], texture2d<float> t [[texture(0)]]) { constexpr sampler s(coord::pixel, filter::linear, address::clamp_to_edge); return t.sample(s, in.uv * float2(4080, 240)); }',
  'fragment half4 fsHalfRepeatMip(VOut in [[stage_in]], texture2d<half> t [[texture(0)]]) { constexpr sampler s(filter::linear, mip_filter::linear, address::repeat); return t.sample(s, in.uv); }'].join('\n');
var lib = dev.newLibraryWithSourceOptionsError($(srcMsl), $(), $());
function pso(fs) {
  var pd = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(pd, 'vertexFunction', lib.newFunctionWithName('vs')); set(pd, 'fragmentFunction', lib.newFunctionWithName(fs));
  pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70), 'pixelFormat');
  return dev.newRenderPipelineStateWithDescriptorError(pd, $());
}
// Quad over the whole target; UVs map target pixel centres onto block centres of the sprite.
var u0 = sx / 4080, u1 = (sx + 240) / 4080, v0 = 0, v1 = 152 / 240;
var verts = [[-1, 1, u0, v0], [1, 1, u1, v0], [-1, -1, u0, v1], [1, 1, u1, v0], [1, -1, u1, v1], [-1, -1, u0, v1]];
var vd = new DataView(new ArrayBuffer(verts.length * 16)); verts.forEach(function (v, i) { for (var k = 0; k < 4; ++k) vd.setFloat32(i * 16 + k * 4, v[k], true); });
var rowBytes = 256;
function draw(fsName) {
  var rtd = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, BW, BH, false);
  set(rtd, 'usage', $(5)); set(rtd, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(rowBytes * BH, 0), rt = rb.newTextureWithDescriptorOffsetBytesPerRow(rtd, 0, rowBytes);
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0); set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(pso(fsName)); enc.setFragmentTextureAtIndex(atlas, 0);
  msg(['void', ['id', 'SEL', 'void*', 'long', 'long']])(enc, $.sel_registerName('setVertexBytes:length:atIndex:'), bytesOf(vd).bytes, verts.length * 16, 0);
  enc.drawPrimitivesVertexStartVertexCount(3, 0, 6); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var px = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, rowBytes * BH).base64EncodedStringWithOptions(0)));
  var bad = { upperLeft: 0, lowerRight: 0 }, first = [];
  for (var y = 0; y < BH; ++y) for (var x = 0; x < BW; ++x) {
    var o = y * rowBytes + x * 4, got = [px.charCodeAt(o), px.charCodeAt(o + 1), px.charCodeAt(o + 2)];
    var want = [((x * 4) >> 1) * 2 + 1, ((y * 6) >> 1) * 2 + 1, 201];
    if (Math.abs(got[0] - want[0]) > 2 || Math.abs(got[1] - want[1]) > 2 || Math.abs(got[2] - want[2]) > 2) {
      if ((x + 0.5) / BW + (y + 0.5) / BH < 1) bad.upperLeft++; else bad.lowerRight++;
      if (first.length < 4) first.push('(' + x + ',' + y + ') got ' + got + ' want ' + want);
    }
  }
  return { status: Number(cb.status), badUpperLeft: bad.upperLeft, badLowerRight: bad.lowerRight, of: BW * BH, first: first };
}
out.nearest = draw('fsNearest');
out.linear = draw('fsLinear');
out.pixNearest = draw('fsPixNearest');
out.pixLinear = draw('fsPixLinear');
out.halfRepeatMip = draw('fsHalfRepeatMip');
JSON.stringify(out, null, 1);
