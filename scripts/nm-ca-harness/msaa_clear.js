// WebGL-style multisampled passes: 4x MSAA colour with loadAction Clear (and optionally MSAA depth Clear), resolved
// into different kinds of 1x targets, no draws (like gl.clear()). Metal runs all of them; the check reports the
// command buffer status/error and the resolved centre pixel (expected the clear colour, green).
// Cases: A resolve -> private, B resolve -> shared (linear), C resolve -> IOSurface texture,
//        D = C plus 4x Depth32Float cleared, E MSAA colour stored, no resolve.
ObjC.import('Foundation');
ObjC.import('IOSurface');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('IOSurfaceCreate', ['id', ['id']]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
function set(o, k, v) { o.setValueForKey(v, k); }
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue, W = 64, keep = [];
function words(arr) {
  var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d);
  var dv = new DataView(new ArrayBuffer(arr.length * 8)), s = '';
  for (var i = 0; i < arr.length; ++i) { dv.setUint32(i * 8, arr[i], true); dv.setUint32(i * 8 + 4, 0, true); }
  for (var j = 0; j < arr.length * 8; ++j) s += String.fromCharCode(dv.getUint8(j));
  var a = Number($.labs(d.mutableBytes));
  ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
  $.memcpy(a, $(s).dataUsingEncoding(5).bytes, arr.length * 8);
  return a;
}
function tdesc(fmt, samples, storage, usage) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, W, W, false);
  if (samples > 1) { set(td, 'textureType', $(4 /*2DMultisample*/)); set(td, 'sampleCount', $(samples)); }
  set(td, 'storageMode', $(storage)); set(td, 'usage', $(usage));
  return td;
}
function ioSurfaceTexture() {
  var props = $.NSMutableDictionary.dictionary;
  props.setObjectForKey($(W), 'IOSurfaceWidth'); props.setObjectForKey($(W), 'IOSurfaceHeight');
  props.setObjectForKey($(4), 'IOSurfaceBytesPerElement'); props.setObjectForKey($(W * 4), 'IOSurfaceBytesPerRow');
  props.setObjectForKey($(0x42475241 /*'BGRA'*/), 'IOSurfacePixelFormat');
  var surf = $.IOSurfaceCreate(props); keep.push(surf);
  ObjC.bindFunction('objc_msgSend', ['id', ['id', 'SEL', 'id', 'id', 'long']]);
  return $.objc_msgSend(dev, $.sel_registerName('newTextureWithDescriptor:iosurface:plane:'), tdesc(80, 1, 0, 5), surf, 0);
}
function centre(tex) {
  var rb = dev.newBufferWithLengthOptions(256, 0), cb = q.commandBuffer, bl = cb.blitCommandEncoder;
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long', 'long', 'long', 'long', 'id', 'long', 'long', 'long']]);
  $.objc_msgSend(bl, $.sel_registerName('copyFromTexture:sourceSlice:sourceLevel:sourceOrigin:sourceSize:toBuffer:destinationOffset:destinationBytesPerRow:destinationBytesPerImage:'),
    tex, 0, 0, words([32, 32, 0]), words([1, 1, 1]), rb, 0, 256, 256);
  bl.endEncoding; cb.commit; cb.waitUntilCompleted;
  var p = ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, 4).base64EncodedStringWithOptions(0));
  return p === 'AP8A/w==' ? 'green' : p;
}
var cases = [['A', 'private'], ['B', 'shared'], ['C', 'iosurface'], ['D', 'iosurface+depth'], ['E', 'none']];
cases.forEach(function (c) {
  var msaa = dev.newTextureWithDescriptor(tdesc(80, 4, 2, 4 /*RT*/));
  var resolve = c[1] === 'private' ? dev.newTextureWithDescriptor(tdesc(80, 1, 2, 5))
              : c[1] === 'shared' ? dev.newTextureWithDescriptor(tdesc(80, 1, 0, 5))
              : c[1] === 'none' ? null : ioSurfaceTexture();
  if (c[1] !== 'none' && (!resolve || resolve.isNil())) { console.log(c[0] + ' resolve target creation failed'); return; }
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(a, 'texture', msaa); set(a, 'loadAction', $(2));
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'double', 'double', 'double', 'double']]);
  $.objc_msgSend(a, $.sel_registerName('setClearColor:'), 0, 1, 0, 1);
  if (resolve) { set(a, 'resolveTexture', resolve); set(a, 'storeAction', $(2 /*MultisampleResolve*/)); }
  else set(a, 'storeAction', $(1));
  if (c[1].indexOf('depth') >= 0) {
    var dt = dev.newTextureWithDescriptor(tdesc(252 /*Depth32Float*/, 4, 2, 4));
    var d = rp.depthAttachment; set(d, 'texture', dt); set(d, 'loadAction', $(2)); set(d, 'storeAction', $(0)); set(d, 'clearDepth', $(1));
  }
  var enc = cb.renderCommandEncoderWithDescriptor(rp);
  enc.endEncoding; cb.commit; cb.waitUntilCompleted;
  var err = cb.error.isNil() ? '' : ' error=' + ObjC.unwrap(cb.error.localizedDescription);
  console.log(c[0] + ' 4x MSAA clear, resolve -> ' + c[1] + ': status=' + cb.status + err + (resolve ? ' resolved centre=' + centre(resolve) : ''));
});
