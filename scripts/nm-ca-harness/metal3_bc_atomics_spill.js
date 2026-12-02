// Metal 3 Atomic RMW (FN_INST_ATOMICRMW=59), heavy spill/local array compute, and multi-draw Depth/LRZ check.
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
function readU32(buf, count) {
  var raw = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(buf.contents, count * 4).base64EncodedStringWithOptions(0)));
  var dv = new DataView(new ArrayBuffer(count * 4));
  for (var i = 0; i < count * 4; ++i) dv.setUint8(i, raw.charCodeAt(i));
  var out = [];
  for (var j = 0; j < count; ++j) out.push(dv.getUint32(j * 4, true));
  return out;
}

var dev = $.MTLCreateSystemDefaultDevice();
var q = dev.newCommandQueue;
var out = { device: ObjC.unwrap(dev.name) };

var msl = [
  '#include <metal_stdlib>',
  'using namespace metal;',
  'kernel void atomic_rmw_probe(device atomic_uint *outBuf [[buffer(0)]],',
  '                             uint gid [[thread_position_in_grid]]) {',
  '  if (gid >= 256) return;',
  '  atomic_fetch_add_explicit(&outBuf[0], gid, memory_order_relaxed);',
  '  atomic_fetch_max_explicit(&outBuf[1], gid * 3u + 5u, memory_order_relaxed);',
  '  atomic_fetch_or_explicit(&outBuf[2], 1u << (gid & 31u), memory_order_relaxed);',
  '}',
  'kernel void spill_probe(device const uint *inBuf [[buffer(0)]],',
  '                        device uint *outBuf [[buffer(1)]],',
  '                        uint gid [[thread_position_in_grid]]) {',
  '  if (gid >= 64) return;',
  '  uint arr[192];',
  '  uint seed = inBuf[gid];',
  '  for (uint i = 0; i < 192; ++i) arr[i] = (seed ^ (i * 2654435761u)) + i;',
  '  uint acc = 0;',
  '  for (uint k = 0; k < 32; ++k) {',
  '    uint idx = (seed + k * 7u) % 192u;',
  '    acc ^= arr[idx];',
  '  }',
  '  outBuf[gid] = acc;',
  '}',
  'struct DepthPush { float z; float4 col; };',
  'struct VOut { float4 pos [[position]]; float4 col; };',
  'vertex VOut vs_depth(uint vid [[vertex_id]], constant DepthPush &p [[buffer(0)]]) {',
  '  float2 pts[6] = { float2(-1,1), float2(1,1), float2(-1,-1), float2(1,1), float2(1,-1), float2(-1,-1) };',
  '  VOut o; o.pos = float4(pts[vid], p.z, 1.0f); o.col = p.col; return o;',
  '}',
  'fragment float4 fs_depth(VOut in [[stage_in]]) { return in.col; }'
].join('\n');

var lib = dev.newLibraryWithSourceOptionsError($(msl), $(), $());

// 1. Atomic RMW test
{
  var pso = dev.newComputePipelineStateWithFunctionError(lib.newFunctionWithName('atomic_rmw_probe'), $());
  var buf = dev.newBufferWithLengthOptions(64, 0);
  var z = new DataView(new ArrayBuffer(64));
  $.memcpy(Number($.labs(buf.contents)), bytesOf(z).bytes, 64);
  var setBuf3 = msg(['void', ['id', 'SEL', 'id', 'long', 'long']]);
  var selSetBuf = $.sel_registerName('setBuffer:offset:atIndex:');
  var cb = q.commandBuffer;
  var enc = cb.computeCommandEncoder;
  enc.setComputePipelineState(pso);
  setBuf3(enc, selSetBuf, buf, 0, 0);
  msg(['void', ['id', 'SEL', 'void*', 'void*']])(
    enc, $.sel_registerName('dispatchThreads:threadsPerThreadgroup:'),
    words([256, 1, 1]), words([64, 1, 1]));
  enc.endEncoding;
  cb.commit;
  cb.waitUntilCompleted;
  var got = readU32(buf, 3);
  out.atomicRmw = {
    status: Number(cb.status),
    sum: got[0], wantSum: 32640,
    max: got[1], wantMax: 770,
    orMask: '0x' + (got[2] >>> 0).toString(16), wantOr: '0xffffffff',
    pass: (got[0] === 32640 && got[1] === 770 && (got[2] >>> 0) === 0xffffffff)
  };
}

// 2. Heavy local-array spill test (192 uints > 128 SSA threshold -> exercises PVT_MEM spill)
{
  var pso = dev.newComputePipelineStateWithFunctionError(lib.newFunctionWithName('spill_probe'), $());
  var inBuf = dev.newBufferWithLengthOptions(64 * 4, 0);
  var outBuf = dev.newBufferWithLengthOptions(64 * 4, 0);
  var idv = new DataView(new ArrayBuffer(64 * 4));
  for (var i = 0; i < 64; ++i) idv.setUint32(i * 4, 13 + i * 17, true);
  $.memcpy(Number($.labs(inBuf.contents)), bytesOf(idv).bytes, 64 * 4);
  var setBuf3 = msg(['void', ['id', 'SEL', 'id', 'long', 'long']]);
  var selSetBuf = $.sel_registerName('setBuffer:offset:atIndex:');
  var cb = q.commandBuffer;
  var enc = cb.computeCommandEncoder;
  enc.setComputePipelineState(pso);
  setBuf3(enc, selSetBuf, inBuf, 0, 0);
  setBuf3(enc, selSetBuf, outBuf, 0, 1);
  msg(['void', ['id', 'SEL', 'void*', 'void*']])(
    enc, $.sel_registerName('dispatchThreads:threadsPerThreadgroup:'),
    words([64, 1, 1]), words([32, 1, 1]));
  enc.endEncoding;
  cb.commit;
  cb.waitUntilCompleted;
  var got = readU32(outBuf, 64);
  var bad = 0;
  for (var g = 0; g < 64; ++g) {
    var seed = (13 + g * 17) >>> 0;
    var acc = 0;
    for (var k = 0; k < 32; ++k) {
      var idx = (seed + k * 7) % 192;
      var v = ((seed ^ Math.imul(idx, 2654435761)) + idx) >>> 0;
      acc = (acc ^ v) >>> 0;
    }
    if ((got[g] >>> 0) !== (acc >>> 0)) bad++;
  }
  out.spillCompute = { status: Number(cb.status), bad: bad, of: 64 };
}

// 3. Multi-draw (>16 draws) Depth32F + LRZ test (20 draws at descending then ascending Z)
{
  var pd = cls('MTLRenderPipelineDescriptor').alloc.init;
  set(pd, 'vertexFunction', lib.newFunctionWithName('vs_depth'));
  set(pd, 'fragmentFunction', lib.newFunctionWithName('fs_depth'));
  pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(80), 'pixelFormat');
  set(pd, 'depthAttachmentPixelFormat', $(252)); // Depth32Float
  var pso = dev.newRenderPipelineStateWithDescriptorError(pd, $());

  var dsd = cls('MTLDepthStencilDescriptor').alloc.init;
  set(dsd, 'depthCompareFunction', $(1)); // Less
  set(dsd, 'depthWriteEnabled', $(true));
  var dss = dev.newDepthStencilStateWithDescriptor(dsd);

  // 256x256 RT + Depth32F to exercise multi-tile + >=16 draws Sysmem LRZ path on A740!
  var ctd = cls('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, 256, 256, false);
  set(ctd, 'usage', $(5)); set(ctd, 'storageMode', $(2));
  var colorTex = dev.newTextureWithDescriptor(ctd);
  var dtd = cls('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(252, 256, 256, false);
  set(dtd, 'usage', $(4)); set(dtd, 'storageMode', $(2));
  var depthTex = dev.newTextureWithDescriptor(dtd);
  var rb = dev.newBufferWithLengthOptions(1024 * 256, 0);

  var rp = cls('MTLRenderPassDescriptor').renderPassDescriptor;
  var ca = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(ca, 'texture', colorTex); set(ca, 'loadAction', $(2)); set(ca, 'storeAction', $(1));
  var da = rp.depthAttachment;
  set(da, 'texture', depthTex); set(da, 'loadAction', $(2)); set(da, 'storeAction', $(1));
  set(da, 'clearDepth', $(1.0));

  var cb = q.commandBuffer;
  var enc = cb.renderCommandEncoderWithDescriptor(rp);
  enc.setRenderPipelineState(pso);
  enc.setDepthStencilState(dss);
  var setVBytes = msg(['void', ['id', 'SEL', 'void*', 'long', 'long']]);
  var selVBytes = $.sel_registerName('setVertexBytes:length:atIndex:');
  // 20 draws: draw #7 has closest Z=0.20 (color: R=200, G=100, B=50); all others have Z >= 0.30
  for (var di = 0; di < 20; ++di) {
    var zVal = (di === 7) ? 0.20 : (0.90 - di * 0.025);
    var dv = new DataView(new ArrayBuffer(32));
    dv.setFloat32(0, zVal, true);
    dv.setFloat32(16, (di === 7) ? (200 / 255) : (di / 20), true);
    dv.setFloat32(20, (di === 7) ? (100 / 255) : 0.0, true);
    dv.setFloat32(24, (di === 7) ? (50 / 255) : 1.0, true);
    dv.setFloat32(28, 1.0, true);
    setVBytes(enc, selVBytes, bytesOf(dv).bytes, 32, 0);
    enc.drawPrimitivesVertexStartVertexCount(3, 0, 6);
  }
  enc.endEncoding;
  var bl = cb.blitCommandEncoder;
  msg(['void', ['id', 'SEL', 'id', 'long', 'long', 'void*', 'void*', 'id', 'long', 'long', 'long']])(
    bl, $.sel_registerName('copyFromTexture:sourceSlice:sourceLevel:sourceOrigin:sourceSize:toBuffer:destinationOffset:destinationBytesPerRow:destinationBytesPerImage:'),
    colorTex, 0, 0, words([0, 0, 0]), words([256, 256, 1]), rb, 0, 1024, 1024 * 256);
  bl.endEncoding;
  cb.commit;
  cb.waitUntilCompleted;

  var px = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, 1024 * 256).base64EncodedStringWithOptions(0)));
  var bad = 0;
  for (var y = 0; y < 256; y += 8) for (var x = 0; x < 256; x += 8) {
    var o = y * 1024 + x * 4;
    if (Math.abs(px.charCodeAt(o) - 50) > 2 || Math.abs(px.charCodeAt(o + 1) - 100) > 2 || Math.abs(px.charCodeAt(o + 2) - 200) > 2) {
      bad++;
    }
  }
  out.depthLrz20Draws = { status: Number(cb.status), bad: bad, sampled: 32 * 32 };
}
JSON.stringify(out, null, 1);
