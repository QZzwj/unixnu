// Metal 3 MTLResidencySet + MTLParallelRenderCommandEncoder check (osascript -l JavaScript).
// Compare tablet (NativeMetal PR #30) against Host Apple GPU Mac.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);

function cls(n) { return $.NSClassFromString(n); }
function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
var keep = [];
function bytesOf(dv) {
  var s = '';
  for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i));
  return $(s).dataUsingEncoding(5);
}
function words(arr) {
  var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d);
  var dv = new DataView(new ArrayBuffer(arr.length * 8));
  arr.forEach(function (v, i) { dv.setUint32(i * 8, v, true); });
  $.memcpy(Number($.labs(d.mutableBytes)), bytesOf(dv).bytes, arr.length * 8);
  return d.mutableBytes;
}
function atobLite(s) {
  var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) {
    var c = t.indexOf(s.charAt(i)); if (c < 0) continue;
    b = (b << 6) | c; n += 6;
    if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); }
  }
  return o;
}

var dev = $.MTLCreateSystemDefaultDevice();
var q = dev.newCommandQueue;
var out = { device: ObjC.unwrap(dev.name) };

var msl = [
  '#include <metal_stdlib>',
  'using namespace metal;',
  'struct V { float2 pos; float4 col; };',
  'struct VOut { float4 pos [[position]]; float4 col; };',
  'vertex VOut vs(uint vid [[vertex_id]], constant V *v [[buffer(0)]]) {',
  '  VOut o; o.pos = float4(v[vid].pos, 0, 1); o.col = v[vid].col; return o;',
  '}',
  'fragment float4 fs(VOut in [[stage_in]]) { return in.col; }'
].join('\n');
var lib = dev.newLibraryWithSourceOptionsError($(msl), $(), $());
var pd = cls('MTLRenderPipelineDescriptor').alloc.init;
set(pd, 'vertexFunction', lib.newFunctionWithName('vs'));
set(pd, 'fragmentFunction', lib.newFunctionWithName('fs'));
pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(80), 'pixelFormat'); // BGRA8Unorm
var pso = dev.newRenderPipelineStateWithDescriptorError(pd, $());

function makeVertBuf(x0, x1, r, g, b) {
  var verts = [
    [x0,  1, r, g, b, 1], [x1,  1, r, g, b, 1], [x0, -1, r, g, b, 1],
    [x1,  1, r, g, b, 1], [x1, -1, r, g, b, 1], [x0, -1, r, g, b, 1]
  ];
  var buf = dev.newBufferWithLengthOptions(verts.length * 32, 0);
  var dv = new DataView(new ArrayBuffer(verts.length * 32));
  verts.forEach(function (v, i) {
    dv.setFloat32(i * 32 + 0, v[0], true);
    dv.setFloat32(i * 32 + 4, v[1], true);
    dv.setFloat32(i * 32 + 16, v[2], true);
    dv.setFloat32(i * 32 + 20, v[3], true);
    dv.setFloat32(i * 32 + 24, v[4], true);
    dv.setFloat32(i * 32 + 28, v[5], true);
  });
  $.memcpy(Number($.labs(buf.contents)), bytesOf(dv).bytes, verts.length * 32);
  return buf;
}

var leftVB = makeVertBuf(-1, 0, 1, 0, 0);
var rightVB = makeVertBuf(0, 1, 0, 1, 0);

var td = cls('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, 64, 64, false);
set(td, 'usage', $(5)); set(td, 'storageMode', $(2));
var rt = dev.newTextureWithDescriptor(td);
var rb = dev.newBufferWithLengthOptions(256 * 64, 0);

// Residency set check
var rsd = cls('MTLResidencySetDescriptor').alloc.init;
set(rsd, 'initialCapacity', $(4));
var rset = dev.newResidencySetWithDescriptorError(rsd, $());
rset.addAllocation(leftVB);
rset.addAllocation(rightVB);
rset.addAllocation(rt);
rset.commit;
q.addResidencySet(rset);

var rp = cls('MTLRenderPassDescriptor').renderPassDescriptor;
var a = rp.colorAttachments.objectAtIndexedSubscript(0);
set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
msg(['void', ['id', 'SEL', 'double', 'double', 'double', 'double']])(
  a, $.sel_registerName('setClearColor:'), 0.0, 0.0, 1.0, 1.0);

var cb = q.commandBuffer;
cb.useResidencySet(rset);
var penc = cb.parallelRenderCommandEncoderWithDescriptor(rp);
if (!penc || penc.isNil()) {
  out.error = 'parallelRenderCommandEncoderWithDescriptor returned nil';
} else {
  var setVBuf3 = msg(['void', ['id', 'SEL', 'id', 'long', 'long']]);
  var selSetVBuf = $.sel_registerName('setVertexBuffer:offset:atIndex:');
  var sub1 = penc.renderCommandEncoder;
  var sub2 = penc.renderCommandEncoder;
  // Encode sub2 BEFORE sub1 to verify deferred parallel ordering
  sub2.setRenderPipelineState(pso);
  setVBuf3(sub2, selSetVBuf, rightVB, 0, 0);
  sub2.drawPrimitivesVertexStartVertexCount(3, 0, 6);
  sub2.endEncoding;

  sub1.setRenderPipelineState(pso);
  setVBuf3(sub1, selSetVBuf, leftVB, 0, 0);
  sub1.drawPrimitivesVertexStartVertexCount(3, 0, 6);
  sub1.endEncoding;

  penc.endEncoding;

  var bl = cb.blitCommandEncoder;
  msg(['void', ['id', 'SEL', 'id', 'long', 'long', 'void*', 'void*', 'id', 'long', 'long', 'long']])(
    bl, $.sel_registerName('copyFromTexture:sourceSlice:sourceLevel:sourceOrigin:sourceSize:toBuffer:destinationOffset:destinationBytesPerRow:destinationBytesPerImage:'),
    rt, 0, 0, words([0, 0, 0]), words([64, 64, 1]), rb, 0, 256, 256 * 64);
  bl.endEncoding;

  cb.commit;
  cb.waitUntilCompleted;

  var px = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, 256 * 64).base64EncodedStringWithOptions(0)));
  var bad = 0, first = [];
  for (var y = 0; y < 64; ++y) for (var x = 0; x < 64; ++x) {
    var o = y * 256 + x * 4;
    // BGRA8
    var b = px.charCodeAt(o), g = px.charCodeAt(o + 1), r = px.charCodeAt(o + 2);
    var wr = (x < 32) ? 255 : 0, wg = (x < 32) ? 0 : 255, wb = 0;
    if (r !== wr || g !== wg || b !== wb) {
      bad++;
      if (first.length < 4) first.push('(' + x + ',' + y + ') got=' + [r, g, b] + ' want=' + [wr, wg, wb]);
    }
  }
  out.residencyAndParallel = {
    status: Number(cb.status),
    residencyCount: Number(rset.allocationCount),
    allocatedSize: Number(rset.allocatedSize),
    bad: bad,
    of: 64 * 64,
    first: first
  };
}
q.removeResidencySet(rset);
JSON.stringify(out, null, 1);
