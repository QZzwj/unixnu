// BC7 uploads whose size is not a whole number of 4x4 blocks and does not reach the texture edge (e.g. a
// 120x90 thumbnail into a 4080x240 atlas slot). Prints how many bytes of the covered block rectangle were
// written by replaceRegion: and by a buffer -> texture blit (osascript -l JavaScript; compare tablet vs Mac).
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
ObjC.bindFunction('memset', ['long', ['long', 'int', 'long']]);
function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
var keep = [];
function words(arr) { var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d); var dv = new DataView(new ArrayBuffer(arr.length * 8)); arr.forEach(function (v, i) { dv.setUint32(i * 8, v, true); }); var s = ''; for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i)); $.memcpy(Number($.labs(d.mutableBytes)), $(s).dataUsingEncoding(5).bytes, arr.length * 8); return d.mutableBytes; }
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue, out = {};
function atlas() { var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(152, 4080, 240, false); set(td, 'usage', $(1)); set(td, 'storageMode', $(1)); return dev.newTextureWithDescriptor(td); }
function countWritten(t, x, y, w, h) {
  var bw = Math.ceil(w / 4), bh = Math.ceil(h / 4), bpr = bw * 16, n = bpr * bh;
  var d = $.NSMutableData.dataWithLength(n);
  msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(t, $.sel_registerName('getBytes:bytesPerRow:fromRegion:mipmapLevel:'), d.mutableBytes, bpr, words([x, y, 0, bw * 4, bh * 4, 1]), 0);
  var s = ObjC.unwrap(d.base64EncodedStringWithOptions(0));
  var raw = $.NSData.alloc.initWithBase64EncodedStringOptions($(s), 0), b = Number($.labs(raw.bytes));
  var str = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(raw, 1)); // latin1
  var c = 0; for (var i = 0; i < str.length; ++i) if (str.charCodeAt(i) === 0xAB) c++;
  return c + '/' + n;
}
[[120, 90], [90, 120], [121, 61]].forEach(function (sz) {
  var w = sz[0], h = sz[1], bw = Math.ceil(w / 4), bh = Math.ceil(h / 4), bpr = bw * 16;
  var src = $.NSMutableData.dataWithLength(bpr * bh); $.memset(Number($.labs(src.mutableBytes)), 0xAB, bpr * bh);
  var t = atlas();
  msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(t, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'), words([480, 0, 0, w, h, 1]), 0, src.mutableBytes, bpr);
  var r1 = countWritten(t, 480, 0, w, h);
  var t2 = atlas(), buf = dev.newBufferWithBytesLengthOptions(src.mutableBytes, bpr * bh, 0);
  var cb = q.commandBuffer, bl = cb.blitCommandEncoder;
  msg(['void', ['id', 'SEL', 'id', 'long', 'long', 'long', 'void*', 'id', 'long', 'long', 'void*']])(bl,
    $.sel_registerName('copyFromBuffer:sourceOffset:sourceBytesPerRow:sourceBytesPerImage:sourceSize:toTexture:destinationSlice:destinationLevel:destinationOrigin:'),
    buf, 0, bpr, bpr * bh, words([w, h, 1]), t2, 0, 0, words([480, 0, 0]));
  bl.endEncoding; cb.commit; cb.waitUntilCompleted;
  var r2 = countWritten(t2, 480, 0, w, h);
  out[w + 'x' + h] = { replaceRegion: r1, blit: r2 + ' status=' + cb.status };
});
JSON.stringify(out);
