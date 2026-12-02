// CPU writes the driver is not told about, read by the GPU (osascript -l JavaScript; compare tablet vs Mac):
//   inst   per-instance data in a Shared buffer, rewritten through -contents before each of 6 draws and
//          read by the vertex shader (8 instances, each writing its own value into one pixel)
//   nocopyAnon / nocopyFile   BC7 sprite bytes written into page-aligned anonymous memory (valloc) or into a mapped
//          temp file, wrapped with newBufferWithBytesNoCopy:, blitted into a 4080x240 BC7 atlas and sampled;
//          rewritten with a new colour and blitted again 3 times
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
ObjC.bindFunction('valloc', ['long', ['long']]);
ObjC.bindFunction('mmap', ['void*', ['void*', 'long', 'int', 'int', 'int', 'long']]);
ObjC.bindFunction('open', ['int', ['char*', 'int', 'int']]);
ObjC.bindFunction('ftruncate', ['int', ['int', 'long']]);
ObjC.bindFunction('close', ['int', ['int']]);
ObjC.bindFunction('unlink', ['int', ['char*']]);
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
function target(w, h) {
  var rtd = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, w, h, false);
  set(rtd, 'usage', $(5)); set(rtd, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(256 * h, 0); return { rb: rb, rt: rb.newTextureWithDescriptorOffsetBytesPerRow(rtd, 0, 256) };
}
function readPx(rb, n) { return atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, n).base64EncodedStringWithOptions(0))); }
function pso(lib, vs, fs) {
  var pd = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(pd, 'vertexFunction', lib.newFunctionWithName(vs)); set(pd, 'fragmentFunction', lib.newFunctionWithName(fs));
  pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70), 'pixelFormat');
  return dev.newRenderPipelineStateWithDescriptorError(pd, $());
}
var lib = dev.newLibraryWithSourceOptionsError($([
  '#include <metal_stdlib>', 'using namespace metal;',
  'struct VO { float4 pos [[position]]; float4 col; float ps [[point_size]]; };',
  'vertex VO vsInst(uint iid [[instance_id]], constant float4 *d [[buffer(0)]]) { VO o; o.pos = float4(-1 + (2 * iid + 1) / 8.0, 0, 0, 1); o.col = d[iid]; o.ps = 1; return o; }',
  'fragment float4 fsCol(VO in [[stage_in]]) { return in.col; }',
  'struct VT { float4 pos [[position]]; };',
  'vertex VT vsFull(uint vid [[vertex_id]]) { float2 p = float2((vid << 1) & 2, vid & 2); VT o; o.pos = float4(p * 2 - 1, 0, 1); return o; }',
  'fragment float4 fsAtlas(VT in [[stage_in]], texture2d<float> t [[texture(0)]]) { return t.read(uint2(480 + 4 * uint(in.pos.x) + 1, 4 * uint(in.pos.y) + 1)); }'
].join('\n')), $(), $());

// inst: 8 instances x float4 colour, rewritten through contents between draws.
var instPso = pso(lib, 'vsInst', 'fsCol'), ib = dev.newBufferWithLengthOptions(8 * 16, 0), instRes = [];
for (var it = 0; it < 6; ++it) {
  var dv = new DataView(new ArrayBuffer(128));
  for (var i = 0; i < 8; ++i) { dv.setFloat32(i * 16, ((it * 37 + i * 29) % 251) / 255, true); dv.setFloat32(i * 16 + 4, it / 8, true); dv.setFloat32(i * 16 + 8, i / 8, true); dv.setFloat32(i * 16 + 12, 1, true); }
  $.memcpy(Number($.labs(ib.contents)), bytesOf(dv).bytes, 128);
  var t = target(8, 1), cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0); set(a, 'texture', t.rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(instPso); msg(["void", ["id", "SEL", "id", "long", "long"]])(enc, $.sel_registerName("setVertexBuffer:offset:atIndex:"), ib, 0, 0);
  msg(["void", ["id", "SEL", "long", "long", "long", "long"]])(enc, $.sel_registerName("drawPrimitives:vertexStart:vertexCount:instanceCount:"), 0, 0, 1, 8); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var px = readPx(t.rb, 32), bad = 0;
  for (var i = 0; i < 8; ++i) { var want = Math.round(((it * 37 + i * 29) % 251)), got = px.charCodeAt(i * 4); if (Math.abs(got - want) > 1) bad++; }
  instRes.push('it' + it + ' status=' + cb.status + ' bad=' + bad + '/8');
}
out.inst = instRes.join('; ');

// nocopy: page-aligned memory -> newBufferWithBytesNoCopy -> blit into BC7 atlas -> sample 60x38 sprite.
var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(152, 4080, 240, false);
set(td, 'usage', $(1)); set(td, 'storageMode', $(0));
var atlasPso = pso(lib, 'vsFull', 'fsAtlas');
var BW = 60, BH = 38, LEN = 16384 * 3;   // 36,480 B of sprite data in a 48 KiB mapping
function nocopyCase(base) {
  var nb = msg(['id', ['id', 'SEL', 'long', 'long', 'long', 'long']])(dev, $.sel_registerName('newBufferWithBytesNoCopy:length:options:deallocator:'), base, LEN, 0, 0);
  if (!nb || nb.isNil()) return 'newBufferWithBytesNoCopy -> nil';
  var atlas = dev.newTextureWithDescriptor(td), res = [];
  var colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
  for (var it = 0; it < 3; ++it) {
    var c = colours[it], blk = bc7Block(c[0], c[1], c[2]), row = new DataView(new ArrayBuffer(BW * 16));
    for (var x = 0; x < BW; ++x) for (var j = 0; j < 16; ++j) row.setUint8(x * 16 + j, blk[j]);
    var rowData = bytesOf(row), all = $.NSMutableData.dataWithCapacity(BW * 16 * BH);
    for (var y = 0; y < BH; ++y) all.appendData(rowData);
    keep.push(all); $.memcpy(base, all.bytes, BW * 16 * BH);
    var t = target(BW, BH), cb = q.commandBuffer, bl = cb.blitCommandEncoder;
    msg(['void', ['id', 'SEL', 'id', 'long', 'long', 'long', 'void*', 'id', 'long', 'long', 'void*']])(bl,
      $.sel_registerName('copyFromBuffer:sourceOffset:sourceBytesPerRow:sourceBytesPerImage:sourceSize:toTexture:destinationSlice:destinationLevel:destinationOrigin:'),
      nb, 0, BW * 16, BW * 16 * BH, words([240, 150, 1]), atlas, 0, 0, words([480, 0, 0]));
    bl.endEncoding;
    var rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
    var a = rp.colorAttachments.objectAtIndexedSubscript(0); set(a, 'texture', t.rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
    var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.setRenderPipelineState(atlasPso); enc.setFragmentTextureAtIndex(atlas, 0);
    enc.drawPrimitivesVertexStartVertexCount(3, 0, 3); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
    var px = readPx(t.rb, 256 * BH), bad = 0, want = c.map(function (v) { return (v >> 1) * 2 + 1; });
    for (var y = 0; y < BH; ++y) for (var x = 0; x < BW; ++x) { var o = y * 256 + x * 4; for (var k = 0; k < 3; ++k) if (Math.abs(px.charCodeAt(o + k) - want[k]) > 1) { bad++; break; } }
    res.push('rgb(' + c + ') status=' + cb.status + ' bad=' + bad + '/' + (BW * BH));
  }
  return res.join('; ');
}
var anon = $.valloc(LEN);   // page-aligned anonymous memory
out.nocopyAnon = nocopyCase(anon);
var path = '/private/var/tmp/nm-coherency-' + $.NSProcessInfo.processInfo.processIdentifier + '.bin';
var fd = $.open(path, 0x0202 /*O_RDWR|O_CREAT*/, 420); $.ftruncate(fd, LEN);
var fmapPtr = $.mmap(null, LEN, 3, 0x0001 /*MAP_SHARED*/, fd, 0), fmap = Number($.labs(fmapPtr));
out.nocopyFile = (fmap > 0 && fmap !== 0xFFFFFFFFFFFFFFFF && (fmap % 16384) === 0) ? nocopyCase(fmap) : 'mmap failed ' + fmap;
$.close(fd); $.unlink(path);
JSON.stringify(out, null, 1);
