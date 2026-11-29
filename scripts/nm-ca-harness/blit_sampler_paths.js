// On-device checks for the agy (gemini-4-carbon-high) Safari hypotheses (run via osascript -l JavaScript).
//  S1 sub-rect copyFromTexture:toTexture: between private RGBA8 64x64 textures (UBWC on NativeMetal), plus a
//     full-size copy as control. (Rank 1: sub-rect copies on UBWC error the whole command buffer.)
//  S2 the same command buffer also encodes signalEvent:1 on a shared event; after completion the event's
//     signaledValue must be 1. (Rank 1: an errored command buffer drops its event signals.)
//  S3 64x64 mipmapped texture, mip 0 green and mips 1..6 red, drawn into an 8x8 target (LOD 3) with
//     setFragmentSamplerState:lodMinClamp:0 lodMaxClamp:0 -> must be green; without the clamp -> red.
//     (Rank 2: per-draw LOD clamps are ignored.)
// Structs larger than 16 bytes (MTLOrigin, MTLSize, MTLRegion) are passed by pointer on arm64.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
function set(o, k, v) { o.setValueForKey(v, k); }
var dev = $.MTLCreateSystemDefaultDevice();
var q = dev.newCommandQueue;
var keep = [];
function words(arr) { // NSUInteger array in native memory; returns its address
  var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d);
  var dv = new DataView(new ArrayBuffer(arr.length * 8)), s = '';
  for (var i = 0; i < arr.length; ++i) { dv.setUint32(i * 8, arr[i], true); dv.setUint32(i * 8 + 4, 0, true); }
  for (var j = 0; j < arr.length * 8; ++j) s += String.fromCharCode(dv.getUint8(j));
  var a = Number($.labs(d.mutableBytes));
  ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
  $.memcpy(a, $(s).dataUsingEncoding(5).bytes, arr.length * 8);
  return a;
}
function solid(w, h, rgba) { // BGRA8/RGBA8 pixel block, returns address
  var px = String.fromCharCode(rgba[0], rgba[1], rgba[2], rgba[3]), s = '';
  for (var i = 0; i < w * h; ++i) s += px;
  var d = $(s).dataUsingEncoding(5); keep.push(d);
  return Number($.labs(d.bytes));
}
function replaceRegion(tex, x, y, w, h, level, bytesAddr, bpr) {
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'long', 'long', 'long', 'long']]);
  $.objc_msgSend(tex, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'),
    words([x, y, 0, w, h, 1]), level, bytesAddr, bpr);
}
function texDesc(fmt, w, h, mip, storage, usage) {
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmt, w, h, mip);
  set(td, 'storageMode', $(storage)); set(td, 'usage', $(usage));
  return td;
}
function readPx(tex, w, x, y) { // blit one pixel of a texture into a shared buffer
  var rb = dev.newBufferWithLengthOptions(256, 0), cb = q.commandBuffer, bl = cb.blitCommandEncoder;
  ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long', 'long', 'long', 'long', 'id', 'long', 'long', 'long']]);
  $.objc_msgSend(bl, $.sel_registerName('copyFromTexture:sourceSlice:sourceLevel:sourceOrigin:sourceSize:toBuffer:destinationOffset:destinationBytesPerRow:destinationBytesPerImage:'),
    tex, 0, 0, words([x, y, 0]), words([1, 1, 1]), rb, 0, 256, 256);
  bl.endEncoding; cb.commit; cb.waitUntilCompleted;
  return ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, 4).base64EncodedStringWithOptions(0));
}
function env(k, d) { var v = $.NSProcessInfo.processInfo.environment.objectForKey(k); return v.isNil() ? d : ObjC.unwrap(v); }
var which = env('CHECKS', 'S1,S3').split(',');
var GREEN = 'AP8A/w==', RED = '/wAA/w=='; // RGBA8 bytes

if (which.indexOf('S1') >= 0) {
  var td = texDesc(70 /*RGBA8Unorm*/, 64, 64, false, 0, 5);
  var stage = dev.newTextureWithDescriptor(td);
  replaceRegion(stage, 0, 0, 64, 64, 0, solid(64, 64, [0, 255, 0, 255]), 256);
  [[64, 64, 0, 0, 'full'], [32, 32, 16, 16, 'sub-rect 32x32 -> (16,16)']].forEach(function (c) {
    var pd = texDesc(70, 64, 64, false, 2 /*private*/, 5);
    var src = dev.newTextureWithDescriptor(pd), dst = dev.newTextureWithDescriptor(pd);
    var ev = dev.newSharedEvent;
    var cb = q.commandBuffer, bl = cb.blitCommandEncoder;
    ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long', 'long', 'long', 'long', 'id', 'long', 'long', 'long']]);
    var sel = $.sel_registerName('copyFromTexture:sourceSlice:sourceLevel:sourceOrigin:sourceSize:toTexture:destinationSlice:destinationLevel:destinationOrigin:');
    $.objc_msgSend(bl, sel, stage, 0, 0, words([0, 0, 0]), words([64, 64, 1]), src, 0, 0, words([0, 0, 0]));
    $.objc_msgSend(bl, sel, src, 0, 0, words([0, 0, 0]), words([c[0], c[1], 1]), dst, 0, 0, words([c[2], c[3], 0]));
    bl.endEncoding;
    ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long']]);
    $.objc_msgSend(cb, $.sel_registerName('encodeSignalEvent:value:'), ev, 1);
    cb.commit; cb.waitUntilCompleted;
    var err = cb.error.isNil() ? '' : ' error=' + ObjC.unwrap(cb.error.localizedDescription);
    var probe = readPx(dst, 64, c[2] + 1, c[3] + 1);
    console.log('S1 private RGBA8 copy ' + c[4] + ': status=' + cb.status + err + ' dst=' + (probe === GREEN ? 'green' : probe) +
      ' | S2 signaledValue=' + ev.signaledValue);
  });
}

if (which.indexOf('S3') >= 0) {
  var src3 = [
    '#include <metal_stdlib>', 'using namespace metal;',
    'struct VOut { float4 pos [[position]]; float2 uv; };',
    'vertex VOut vs3(uint vid [[vertex_id]]) { float2 p = float2(vid == 1 ? 3.0 : -1.0, vid == 2 ? 3.0 : -1.0);',
    '  VOut o; o.pos = float4(p, 0, 1); o.uv = float2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); return o; }',
    'fragment float4 fs3(VOut in [[stage_in]], texture2d<float> t [[texture(0)]], sampler s [[sampler(0)]]) { return t.sample(s, in.uv); }',
  ].join('\n');
  var e3 = $(), lib3 = dev.newLibraryWithSourceOptionsError($(src3), $(), e3);
  var pdesc = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(pdesc, 'vertexFunction', lib3.newFunctionWithName('vs3')); set(pdesc, 'fragmentFunction', lib3.newFunctionWithName('fs3'));
  pdesc.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70), 'pixelFormat');
  var pso3 = dev.newRenderPipelineStateWithDescriptorError(pdesc, $());
  var mip = dev.newTextureWithDescriptor(texDesc(70, 64, 64, true, 0, 1));
  console.log('S3 mip levels=' + mip.mipmapLevelCount);
  for (var lv = 0, sz = 64; lv < mip.mipmapLevelCount; ++lv, sz = Math.max(1, sz >> 1)) {
    replaceRegion(mip, 0, 0, sz, sz, lv, solid(sz, sz, lv === 0 ? [0, 255, 0, 255] : [255, 0, 0, 255]), sz * 4);
  }
  var sd = $.NSClassFromString('MTLSamplerDescriptor').alloc.init;
  set(sd, 'minFilter', $(1)); set(sd, 'magFilter', $(1)); set(sd, 'mipFilter', $(2)); // linear, linear, linear-mip
  var samp = dev.newSamplerStateWithDescriptor(sd);
  [false, true].forEach(function (clamp) {
    var rt = dev.newTextureWithDescriptor(texDesc(70, 8, 8, false, 2, 5));
    var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
    var a = rp.colorAttachments.objectAtIndexedSubscript(0);
    set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
    var enc = cb.renderCommandEncoderWithDescriptor(rp);
    enc.setRenderPipelineState(pso3);
    ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long']]);
    $.objc_msgSend(enc, $.sel_registerName('setFragmentTexture:atIndex:'), mip, 0);
    if (clamp) {
      ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'float', 'float', 'long']]);
      $.objc_msgSend(enc, $.sel_registerName('setFragmentSamplerState:lodMinClamp:lodMaxClamp:atIndex:'), samp, 0, 0, 0);
    } else {
      $.objc_msgSend(enc, $.sel_registerName('setFragmentSamplerState:atIndex:'), samp, 0);
    }
    enc.drawPrimitivesVertexStartVertexCount(3, 0, 3); enc.endEncoding; cb.commit; cb.waitUntilCompleted;
    var p = readPx(rt, 8, 4, 4);
    console.log('S3 64->8 downscale ' + (clamp ? 'with lodMaxClamp 0 (expect green)' : 'no clamp (expect red)') + ': ' +
      (p === GREEN ? 'green' : p === RED ? 'red' : p) + (cb.status == 4 ? '' : ' status=' + cb.status));
  });
}
