// Metal 3 MTLHeap suballocation + aliasing + useHeap hazard check (osascript -l JavaScript).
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
  'kernel void fill_u32(device uint *dst [[buffer(0)]], constant uint &val [[buffer(1)]], uint gid [[thread_position_in_grid]]) {',
  '  if (gid < 1024) dst[gid] = val + gid;',
  '}',
  'kernel void add_copy(device const uint *src [[buffer(0)]], device uint *dst [[buffer(1)]], uint gid [[thread_position_in_grid]]) {',
  '  if (gid < 1024) dst[gid] = src[gid] * 2u + 1u;',
  '}'
].join('\n');
var lib = dev.newLibraryWithSourceOptionsError($(msl), $(), $());
var pFill = dev.newComputePipelineStateWithFunctionError(lib.newFunctionWithName('fill_u32'), $());
var pCopy = dev.newComputePipelineStateWithFunctionError(lib.newFunctionWithName('add_copy'), $());

var hd = cls('MTLHeapDescriptor').alloc.init;
set(hd, 'size', $(4 * 1024 * 1024));
set(hd, 'storageMode', $(2)); // Private
set(hd, 'hazardTrackingMode', $(2)); // Tracked
var heap = dev.newHeapWithDescriptor(hd);
if (!heap || heap.isNil()) {
  out.error = 'newHeapWithDescriptor returned nil';
} else {
  var hb1 = heap.newBufferWithLengthOptions(4096, 32); // StorageModePrivate
  var hb2 = heap.newBufferWithLengthOptions(4096, 32);
  var td = cls('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, 64, 64, false);
  set(td, 'usage', $(5)); set(td, 'storageMode', $(2));
  var htex = heap.newTextureWithDescriptor(td);
  var outBuf = dev.newBufferWithLengthOptions(4096, 0);
  var outTexBuf = dev.newBufferWithLengthOptions(256 * 64, 0);

  var valBuf = dev.newBufferWithLengthOptions(16, 0);
  var vdv = new DataView(new ArrayBuffer(4)); vdv.setUint32(0, 0x1000, true);
  $.memcpy(Number($.labs(valBuf.contents)), bytesOf(vdv).bytes, 4);

  var setBuf3 = msg(['void', ['id', 'SEL', 'id', 'long', 'long']]);
  var selSetBuf = $.sel_registerName('setBuffer:offset:atIndex:');
  var cb = q.commandBuffer;
  var enc = cb.computeCommandEncoder;
  enc.useHeap(heap);
  enc.setComputePipelineState(pFill);
  setBuf3(enc, selSetBuf, hb1, 0, 0);
  setBuf3(enc, selSetBuf, valBuf, 0, 1);
  msg(['void', ['id', 'SEL', 'void*', 'void*']])(
    enc, $.sel_registerName('dispatchThreads:threadsPerThreadgroup:'),
    words([1024, 1, 1]), words([64, 1, 1]));

  enc.setComputePipelineState(pCopy);
  setBuf3(enc, selSetBuf, hb1, 0, 0);
  setBuf3(enc, selSetBuf, hb2, 0, 1);
  msg(['void', ['id', 'SEL', 'void*', 'void*']])(
    enc, $.sel_registerName('dispatchThreads:threadsPerThreadgroup:'),
    words([1024, 1, 1]), words([64, 1, 1]));
  enc.endEncoding;

  // Render Clear+Store onto heap-placed Private RT texture
  var rp = cls('MTLRenderPassDescriptor').renderPassDescriptor;
  var ca = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(ca, 'texture', htex); set(ca, 'loadAction', $(2)); set(ca, 'storeAction', $(1));
  msg(['void', ['id', 'SEL', 'double', 'double', 'double', 'double']])(
    ca, $.sel_registerName('setClearColor:'), 0.25, 0.5, 0.75, 1.0);
  var renc = cb.renderCommandEncoderWithDescriptor(rp);
  renc.useHeap(heap);
  renc.endEncoding;

  var bl = cb.blitCommandEncoder;
  bl.copyFromBufferSourceOffsetToBufferDestinationOffsetSize(hb2, 0, outBuf, 0, 4096);
  msg(['void', ['id', 'SEL', 'id', 'long', 'long', 'void*', 'void*', 'id', 'long', 'long', 'long']])(
    bl, $.sel_registerName('copyFromTexture:sourceSlice:sourceLevel:sourceOrigin:sourceSize:toBuffer:destinationOffset:destinationBytesPerRow:destinationBytesPerImage:'),
    htex, 0, 0, words([0, 0, 0]), words([64, 64, 1]), outTexBuf, 0, 256, 256 * 64);
  bl.endEncoding;

  cb.commit;
  cb.waitUntilCompleted;

  var raw = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(outBuf.contents, 4096).base64EncodedStringWithOptions(0)));
  var dv = new DataView(new ArrayBuffer(4096));
  for (var i = 0; i < 4096; ++i) dv.setUint8(i, raw.charCodeAt(i));
  var badBuf = 0;
  for (var k = 0; k < 1024; ++k) {
    var got = dv.getUint32(k * 4, true);
    var want = (0x1000 + k) * 2 + 1;
    if (got !== want) badBuf++;
  }

  var px = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(outTexBuf.contents, 256 * 64).base64EncodedStringWithOptions(0)));
  var badTex = 0;
  for (var y = 0; y < 64; ++y) for (var x = 0; x < 64; ++x) {
    var o = y * 256 + x * 4;
    // BGRA8: B=0.75*255=191, G=0.5*255=128, R=0.25*255=64
    if (Math.abs(px.charCodeAt(o) - 191) > 2 || Math.abs(px.charCodeAt(o + 1) - 128) > 2 || Math.abs(px.charCodeAt(o + 2) - 64) > 2) {
      badTex++;
    }
  }
  out.heap = {
    status: Number(cb.status),
    badBuf: badBuf,
    ofBuf: 1024,
    badTex: badTex,
    ofTex: 64 * 64
  };
}
JSON.stringify(out, null, 1);
