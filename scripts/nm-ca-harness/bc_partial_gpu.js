// What the GPU samples after BC7 sprite writes that are not whole blocks, interleaved with draws, the way
// Photos fills its 4080x240 BC7 thumbnail atlas (osascript -l JavaScript; compare tablet vs Apple GPU Mac).
// The atlas starts solid black. Slot k (x = 240 k) then gets a solid-colour sprite of 240x150 (even k) or
// 150x240 (odd k) via replaceRegion:, and after each write the GPU samples: inside the sprite, its last
// covered block, the first block past it (must still be black), and slot 1 (written first, must keep its
// colour). Storage is Managed, as in Photos.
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
// BC7 mode 6 solid block (see bc_texture_check.js): channel value 2*(c>>1)+1.
function bc7Block(r, g, b) {
  var bits = [], push = function (v, n) { for (var i = 0; i < n; ++i) bits.push((v >> i) & 1); };
  push(0x40, 7); [r, r, g, g, b, b, 255, 255].forEach(function (c) { push(c >> 1, 7); }); push(1, 1); push(1, 1);
  while (bits.length < 128) bits.push(0);
  var out = []; for (var k = 0; k < 16; ++k) { var v = 0; for (var j = 0; j < 8; ++j) v |= bits[k * 8 + j] << j; out.push(v); } return out;
}
// bw x bh blocks of one colour, rows of bw*16 bytes, as an NSData.
function solid(bw, bh, rgb) {
  var blk = bc7Block(rgb[0], rgb[1], rgb[2]), row = new DataView(new ArrayBuffer(bw * 16));
  for (var x = 0; x < bw; ++x) for (var j = 0; j < 16; ++j) row.setUint8(x * 16 + j, blk[j]);
  var rowData = bytesOf(row), d = $.NSMutableData.dataWithCapacity(bw * 16 * bh);
  for (var y = 0; y < bh; ++y) d.appendData(rowData);
  keep.push(d); return d;
}
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue, out = { device: ObjC.unwrap(dev.name) };
var replace = msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']]), selReplace = $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:');
var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(152, 4080, 240, false);
set(td, 'usage', $(1)); set(td, 'storageMode', $(1));
var atlas = dev.newTextureWithDescriptor(td);
var black = solid(1020, 60, [0, 0, 0]);
replace(atlas, selReplace, words([0, 0, 0, 4080, 240, 1]), 0, black.mutableBytes, 1020 * 16);

var srcMsl = ['#include <metal_stdlib>', 'using namespace metal;', 'struct VOut { float4 pos [[position]]; };',
  'vertex VOut vs(uint vid [[vertex_id]]) { float2 p = float2((vid << 1) & 2, vid & 2); VOut o; o.pos = float4(p * 2 - 1, 0, 1); return o; }',
  'struct Pts { uint2 p[8]; };',
  'fragment float4 fs(VOut in [[stage_in]], texture2d<float> t [[texture(0)]], constant Pts &pts [[buffer(0)]]) { return t.read(pts.p[uint(in.pos.x)]); }'].join('\n');
var lib = dev.newLibraryWithSourceOptionsError($(srcMsl), $(), $());
var pd = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
set(pd, 'vertexFunction', lib.newFunctionWithName('vs')); set(pd, 'fragmentFunction', lib.newFunctionWithName('fs'));
pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70), 'pixelFormat');
var pso = dev.newRenderPipelineStateWithDescriptorError(pd, $());
// Sample up to 8 texels (x, y) of the atlas in one draw into an 8x1 RGBA8 target.
function sample(pts) {
  var rtd = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, 8, 1, false);
  set(rtd, 'usage', $(5)); set(rtd, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(256, 0), rt = rb.newTextureWithDescriptorOffsetBytesPerRow(rtd, 0, 256);
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0); set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(pso); enc.setFragmentTextureAtIndex(atlas, 0);
  var dv = new DataView(new ArrayBuffer(64)); pts.forEach(function (p, i) { dv.setUint32(i * 8, p[0], true); dv.setUint32(i * 8 + 4, p[1], true); });
  msg(['void', ['id', 'SEL', 'void*', 'long', 'long']])(enc, $.sel_registerName('setFragmentBytes:length:atIndex:'), bytesOf(dv).bytes, 64, 0);
  enc.drawPrimitivesVertexStartVertexCount(3, 0, 3); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var px = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, 32).base64EncodedStringWithOptions(0)));
  return { status: Number(cb.status), px: pts.map(function (p, i) { return [0, 1, 2].map(function (k) { return px.charCodeAt(i * 4 + k); }).join(','); }) };
}
var colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255]];
var steps = [];
for (var k = 1; k <= 6; ++k) {
  var x0 = 240 * k, wide = (k % 2) === 0, w = wide ? 240 : 150, h = wide ? 150 : 240;
  var bw = Math.ceil(w / 4), bh = Math.ceil(h / 4), c = colours[k - 1];
  replace(atlas, selReplace, words([x0, 0, 0, w, h, 1]), 0, solid(bw, bh, c).mutableBytes, bw * 16);
  var lastX = x0 + bw * 4 - 2, lastY = bh * 4 - 2;             // inside the last covered block
  var pastX = wide ? x0 + 120 : x0 + bw * 4 + 1, pastY = wide ? bh * 4 + 1 : 120;   // first block past the sprite
  var r = sample([[x0 + 60, 60], [lastX, lastY], [pastX, pastY], [240 + 60, 60]]);
  steps.push('slot' + k + ' ' + w + 'x' + h + ' rgb(' + c + ') status=' + r.status + ' in=' + r.px[0] + ' lastBlock=' + r.px[1] + ' past=' + r.px[2] + ' slot1=' + r.px[3]);
}
out.steps = steps;
JSON.stringify(out, null, 1);
