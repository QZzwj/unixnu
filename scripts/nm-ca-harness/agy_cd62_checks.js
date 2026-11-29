// On-device checks for agy's (gemini-4-carbon-high) cd61/cd62 log hypotheses. Run on this Mac first (reference).
//  T1 triangle-strip provoking vertex: 4-vertex strip, [[flat]] colour per vertex v0 red, v1 green, v2 blue, v3 white;
//     reports the colour of triangle 0 (lower-left) and triangle 1 (upper-right). (agy 2.2: d3d_vertex_ordering)
//  T2 4x MSAA clear + resolve into a 300x150 IOSurface (height not a multiple of 4) and 300x152 as control.
//     (agy 3.1a: unpadded resolve target -> sysmem -> MSAA clear refused)
//  T3 IOSurface texture imported read-write (ShaderRead|RenderTarget) is read by the GPU, rewritten by the CPU under
//     IOSurfaceLock, read again; three rounds; read-only import (ShaderRead) as control. (agy 3.2: stale GPU reads)
ObjC.import('Foundation');
ObjC.import('IOSurface');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('IOSurfaceCreate', ['id', ['id']]);
ObjC.bindFunction('IOSurfaceLock', ['int', ['id', 'int', 'void*']]);
ObjC.bindFunction('IOSurfaceUnlock', ['int', ['id', 'int', 'void*']]);
ObjC.bindFunction('IOSurfaceGetBaseAddress', ['long', ['id']]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
function set(o, k, v) { o.setValueForKey(v, k); }
function env(k, d) { var v = $.NSProcessInfo.processInfo.environment.objectForKey(k); return v.isNil() ? d : ObjC.unwrap(v); }
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue, keep = [];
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
function fill(addr, bytes4, count) { // write a 4-byte pattern count times at addr
  var s = ''; for (var i = 0; i < count; ++i) s += bytes4;
  ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
  $.memcpy(addr, $(s).dataUsingEncoding(5).bytes, count * 4);
}
function tdesc(fmt, w, h, samples, storage, usage) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, w, h, false);
  if (samples > 1) { set(td, 'textureType', $(4)); set(td, 'sampleCount', $(samples)); }
  set(td, 'storageMode', $(storage)); set(td, 'usage', $(usage));
  return td;
}
function ioSurface(w, h) {
  var p = $.NSMutableDictionary.dictionary, bpr = ((w * 4 + 63) >> 6) << 6;
  p.setObjectForKey($(w), 'IOSurfaceWidth'); p.setObjectForKey($(h), 'IOSurfaceHeight');
  p.setObjectForKey($(4), 'IOSurfaceBytesPerElement'); p.setObjectForKey($(bpr), 'IOSurfaceBytesPerRow');
  p.setObjectForKey($(0x42475241), 'IOSurfacePixelFormat');
  var s = $.IOSurfaceCreate(p); keep.push(s); return { surf: s, bpr: bpr };
}
function surfTex(s, w, h, usage) {
  ObjC.bindFunction('objc_msgSend', ['id', ['id', 'SEL', 'id', 'id', 'long']]);
  return $.objc_msgSend(dev, $.sel_registerName('newTextureWithDescriptor:iosurface:plane:'), tdesc(80, w, h, 1, 0, usage), s, 0);
}
function readPx(tex, x, y) {
  var rb = dev.newBufferWithLengthOptions(256, 0), cb = q.commandBuffer, bl = cb.blitCommandEncoder;
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long', 'long', 'long', 'long', 'id', 'long', 'long', 'long']]);
  $.objc_msgSend(bl, $.sel_registerName('copyFromTexture:sourceSlice:sourceLevel:sourceOrigin:sourceSize:toBuffer:destinationOffset:destinationBytesPerRow:destinationBytesPerImage:'),
    tex, 0, 0, words([x, y, 0]), words([1, 1, 1]), rb, 0, 256, 256);
  bl.endEncoding; cb.commit; cb.waitUntilCompleted;
  return ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, 4).base64EncodedStringWithOptions(0));
}
var NAMES = { '/wAA/w==': 'red', 'AP8A/w==': 'green', 'AAD//w==': 'blue', '/////w==': 'white', 'AAAAAA==': 'clear' }; // RGBA8
function nm(p) { return NAMES[p] || p; }
var which = env('CHECKS', 'T1,T2,T3').split(',');

if (which.indexOf('T1') >= 0) {
  var src = ['#include <metal_stdlib>', 'using namespace metal;',
    'struct VOut { float4 pos [[position]]; float4 c [[flat]]; };',
    'vertex VOut vs_strip(uint vid [[vertex_id]]) {',
    '  float2 p[4] = { float2(-1,-1), float2(-1,1), float2(1,-1), float2(1,1) };',
    '  float4 c[4] = { float4(1,0,0,1), float4(0,1,0,1), float4(0,0,1,1), float4(1,1,1,1) };',
    '  VOut o; o.pos = float4(p[vid], 0, 1); o.c = c[vid]; return o; }',
    'fragment float4 fs_flat(VOut in [[stage_in]]) { return in.c; }'].join('\n');
  var lib = dev.newLibraryWithSourceOptionsError($(src), $(), $());
  var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(d, 'vertexFunction', lib.newFunctionWithName('vs_strip')); set(d, 'fragmentFunction', lib.newFunctionWithName('fs_flat'));
  d.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70), 'pixelFormat');
  var p = dev.newRenderPipelineStateWithDescriptorError(d, $());
  var rt = dev.newTextureWithDescriptor(tdesc(70, 64, 64, 1, 2, 5));
  var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var a = rp.colorAttachments.objectAtIndexedSubscript(0); set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp);
  enc.setRenderPipelineState(p); enc.drawPrimitivesVertexStartVertexCount(4 /*triangleStrip*/, 0, 4); enc.endEncoding;
  cb.commit; cb.waitUntilCompleted;
  console.log('T1 strip [[flat]]: triangle 0 (lower-left) = ' + nm(readPx(rt, 8, 56)) + ', triangle 1 (upper-right) = ' + nm(readPx(rt, 56, 8)));
}

if (which.indexOf('T2') >= 0) {
  [[300, 150], [300, 152]].forEach(function (sz) {
    var W = sz[0], H = sz[1], s = ioSurface(W, H), resolve = surfTex(s.surf, W, H, 5);
    var msaa = dev.newTextureWithDescriptor(tdesc(80, W, H, 4, 2, 4));
    var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
    var a = rp.colorAttachments.objectAtIndexedSubscript(0);
    set(a, 'texture', msaa); set(a, 'loadAction', $(2)); set(a, 'resolveTexture', resolve); set(a, 'storeAction', $(2));
    ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'double', 'double', 'double', 'double']]);
    $.objc_msgSend(a, $.sel_registerName('setClearColor:'), 0, 1, 0, 1);
    var enc = cb.renderCommandEncoderWithDescriptor(rp); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
    var err = cb.error.isNil() ? '' : ' error=' + ObjC.unwrap(cb.error.localizedDescription);
    var c = readPx(resolve, W >> 1, H >> 1);
    console.log('T2 4x MSAA clear, resolve into ' + W + 'x' + H + ' IOSurface: status=' + cb.status + err + ' centre=' + (c === 'AP8A/w==' ? 'green' : c));
  });
}

if (which.indexOf('T3') >= 0) {
  [[5, 'read-write (ShaderRead|RenderTarget)'], [1, 'read-only (ShaderRead)']].forEach(function (u) {
    var s = ioSurface(64, 64), tex = surfTex(s.surf, 64, 64, u[0]), wrong = 0, log = [];
    var pats = [['\x00\x00\x00\x00', 'AAAAAA=='], ['\x33\x22\x11\xff', 'MyIR/w=='], ['\x10\x80\xf0\xff', 'EIDw/w=='], ['\x01\x02\x03\x04', 'AQIDBA==']];
    for (var r = 0; r < pats.length; ++r) {
      $.IOSurfaceLock(s.surf, 0, null);
      fill(Number($.IOSurfaceGetBaseAddress(s.surf)), pats[r][0], 64 * 64);
      $.IOSurfaceUnlock(s.surf, 0, null);
      var got = readPx(tex, 33, 33);
      if (got !== pats[r][1]) wrong++;
      log.push(got === pats[r][1] ? 'ok' : got);
    }
    console.log('T3 IOSurface ' + u[1] + ' CPU rewrite between GPU reads: wrong ' + wrong + '/' + pats.length + ' [' + log.join(' ') + ']');
  });
}
