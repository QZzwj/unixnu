// Decode a raw BC7 level-0 dump (as written by the diagnostic NM_TRACE_BC driver build) on this Mac's GPU.
//   osascript -l JavaScript bc7_dump_to_rgba.js <dump.bin> <width> <height> <pitch> <out.rgba>
// Writes width x height RGBA8 pixels; convert with
//   ffmpeg -f rawvideo -pix_fmt rgba -s <w>x<h> -i out.rgba out.png
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
function bytesOf(dv) { var s = ''; for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i)); return $(s).dataUsingEncoding(5); }
function region(x, y, w, h) { var dv = new DataView(new ArrayBuffer(48)); [x, y, 0, w, h, 1].forEach(function (v, i) { dv.setUint32(i * 8, v, true); }); return bytesOf(dv); }
function run(argv) {
  var path = argv[0], w = parseInt(argv[1], 10), h = parseInt(argv[2], 10), pitch = parseInt(argv[3], 10), outPath = argv[4];
  var data = $.NSData.dataWithContentsOfFile($(path));
  if (!data || data.isNil()) return 'cannot read ' + path;
  var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue;
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(152, w, h, false);
  set(td, 'usage', $(1)); set(td, 'storageMode', $(0));
  var tex = dev.newTextureWithDescriptor(td);
  var r = region(0, 0, w, h);
  msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(tex, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'), r.bytes, 0, data.bytes, pitch);
  var lib = dev.newLibraryWithSourceOptionsError($(['#include <metal_stdlib>', 'using namespace metal;',
    'kernel void k(texture2d<float> s [[texture(0)]], texture2d<float, access::write> d [[texture(1)]], uint2 g [[thread_position_in_grid]]) {',
    '  if (g.x < s.get_width() && g.y < s.get_height()) d.write(s.read(g), g); }'].join('\n')), $(), $());
  var cps = dev.newComputePipelineStateWithFunctionError(lib.newFunctionWithName('k'), $());
  var rowBytes = Math.ceil(w * 4 / 256) * 256;
  var od = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, w, h, false);
  set(od, 'usage', $(2)); set(od, 'storageMode', $(0));
  var ob = dev.newBufferWithLengthOptions(rowBytes * h, 0), ot = ob.newTextureWithDescriptorOffsetBytesPerRow(od, 0, rowBytes);
  var cb = q.commandBuffer, enc = cb.computeCommandEncoder;
  enc.setComputePipelineState(cps); enc.setTextureAtIndex(tex, 0); enc.setTextureAtIndex(ot, 1);
  var grid = new DataView(new ArrayBuffer(24)); [w, h, 1].forEach(function (v, i) { grid.setUint32(i * 8, v, true); });
  var tg = new DataView(new ArrayBuffer(24)); [16, 16, 1].forEach(function (v, i) { tg.setUint32(i * 8, v, true); });
  msg(['void', ['id', 'SEL', 'void*', 'void*']])(enc, $.sel_registerName('dispatchThreads:threadsPerThreadgroup:'), bytesOf(grid).bytes, bytesOf(tg).bytes);
  enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  // Copy row by row out of the padded buffer.
  var all = $.NSData.dataWithBytesLength(ob.contents, rowBytes * h);
  var packed = $.NSMutableData.dataWithCapacity(w * 4 * h);
  for (var y = 0; y < h; ++y) packed.appendData(all.subdataWithRange($.NSMakeRange(y * rowBytes, w * 4)));
  packed.writeToFileAtomically($(outPath), false);
  return 'status=' + cb.status + ' wrote ' + w + 'x' + h + ' to ' + outPath;
}
