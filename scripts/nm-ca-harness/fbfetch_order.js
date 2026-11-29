// Raster order of framebuffer fetch within ONE draw. Core Animation accumulates path coverage by reading [[color(n)]]
// and writing it back; Metal guarantees that overlapping primitives of the same draw see each other's writes in order.
// N overlapping triangles (one draw, each covering the whole target) add 1/255 each: every pixel must end at N/255.
// Lost increments (no per-overlap serialization) leave smaller values, which show up as sliver streaks in path fills.
// N=32 by default; MODE=sysmem|gmem is informational only (the driver picks), STORE=1 stores to a shared buffer.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
function set(o, k, v) { o.setValueForKey(v, k); }
var keep = [];
function words(arr) { // NSUInteger array in native memory (structs > 16 bytes go by pointer on arm64)
  var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d);
  var dv = new DataView(new ArrayBuffer(arr.length * 8)), s = '';
  for (var i = 0; i < arr.length; ++i) { dv.setUint32(i * 8, arr[i], true); dv.setUint32(i * 8 + 4, 0, true); }
  for (var j = 0; j < arr.length * 8; ++j) s += String.fromCharCode(dv.getUint8(j));
  var a = Number($.labs(d.mutableBytes));
  ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
  $.memcpy(a, $(s).dataUsingEncoding(5).bytes, arr.length * 8);
  return a;
}
function env(k, d) { var v = $.NSProcessInfo.processInfo.environment.objectForKey(k); return v.isNil() ? d : ObjC.unwrap(v); }
var N = parseInt(env('N', '32')), W = 64;
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue;
var src = [
  '#include <metal_stdlib>', 'using namespace metal;',
  'struct VOut { float4 pos [[position]]; };',
  // triangle t of the fan: vertices 3t..3t+2 all big enough to cover the target, rotated so edges differ
  'vertex VOut vs_fan(uint vid [[vertex_id]]) {',
  '  uint t = vid / 3, k = vid % 3; float a = 0.37 * float(t) + 2.0944 * float(k);',
  '  VOut o; o.pos = float4(4.0 * cos(a), 4.0 * sin(a), 0, 1); return o; }',
  'fragment float4 fs_add(float4 dst [[color(0)]]) { return float4(dst.r + 1.0 / 255.0, 0, 0, 1); }',
].join('\n');
var e = $(), lib = dev.newLibraryWithSourceOptionsError($(src), $(), e);
if (lib.isNil()) { console.log('compile failed: ' + ObjC.unwrap(e.localizedDescription)); throw 'x'; }
var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
set(d, 'vertexFunction', lib.newFunctionWithName('vs_fan')); set(d, 'fragmentFunction', lib.newFunctionWithName('fs_add'));
d.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(80), 'pixelFormat');
var pe = $(), p = dev.newRenderPipelineStateWithDescriptorError(d, pe);
if (p.isNil()) { console.log('pso failed: ' + ObjC.unwrap(pe.localizedDescription)); throw 'x'; }
[2, 1].forEach(function (storage) { // private (GMEM-eligible) then shared (sysmem-backed)
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, W, W, false);
  set(td, 'usage', $(5)); set(td, 'storageMode', $(storage === 1 ? 0 : 2));
  var rt = dev.newTextureWithDescriptor(td), rb = dev.newBufferWithLengthOptions(W * W * 4, 0);
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1)); // clear to (0,0,0,0)
  var enc = cb.renderCommandEncoderWithDescriptor(rp);
  enc.setRenderPipelineState(p); enc.drawPrimitivesVertexStartVertexCount(3, 0, 3 * N); enc.endEncoding;
  var bl = cb.blitCommandEncoder;
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long', 'long', 'long', 'long', 'id', 'long', 'long', 'long']]);
  $.objc_msgSend(bl, $.sel_registerName('copyFromTexture:sourceSlice:sourceLevel:sourceOrigin:sourceSize:toBuffer:destinationOffset:destinationBytesPerRow:destinationBytesPerImage:'),
    rt, 0, 0, words([0, 0, 0]), words([W, W, 1]), rb, 0, W * 4, W * W * 4);
  bl.endEncoding; cb.commit; cb.waitUntilCompleted;
  var b64 = ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, W * W * 4).base64EncodedStringWithOptions(0));
  var s = ObjC.unwrap($.NSString.alloc.initWithDataEncoding($.NSData.alloc.initWithBase64EncodedStringOptions($(b64), 0), 5));
  var hist = {}, bad = 0;
  for (var i = 0; i < W * W; ++i) { var r = s.charCodeAt(i * 4 + 2); hist[r] = (hist[r] || 0) + 1; if (r !== N) bad++; } // BGRA: R at +2
  var keys = Object.keys(hist).sort(function (x, y) { return hist[y] - hist[x]; }).slice(0, 6);
  console.log((storage === 1 ? 'shared  ' : 'private ') + 'target, ' + N + ' overlapping triangles in one draw: ' +
    (bad === 0 ? 'all pixels = ' + N + ' (ordered)' : bad + '/' + (W * W) + ' pixels wrong') +
    '  [value:count ' + keys.map(function (k) { return k + ':' + hist[k]; }).join(' ') + ']' + (cb.status == 4 ? '' : ' status=' + cb.status));
});
