// Stencil-then-cover path rendering (RenderBox) uses a pipeline with colour attachments but NO fragment function
// to write a triangle fan into the stencil buffer only. Metal accepts that pipeline and leaves colour untouched.
//  P1 pipeline creation with fragmentFunction nil + BGRA8 colour attachment + stencil format -> must succeed.
//  P2 draw a full-target triangle with it into a target cleared to red -> colour must stay red, and a second pass
//     drawing green where stencil == 1 must turn the target green (the stencil write happened).
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
function set(o, k, v) { o.setValueForKey(v, k); }
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue;
var src = [
  '#include <metal_stdlib>', 'using namespace metal;',
  'struct VOut { float4 pos [[position]]; };',
  'vertex VOut vs_full(uint vid [[vertex_id]]) { VOut o; o.pos = float4(vid == 1 ? 3.0 : -1.0, vid == 2 ? 3.0 : -1.0, 0, 1); return o; }',
  'fragment float4 fs_green() { return float4(0, 1, 0, 1); }',
].join('\n');
var lib = dev.newLibraryWithSourceOptionsError($(src), $(), $());
var W = 32;
function desc(fs) {
  var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(d, 'vertexFunction', lib.newFunctionWithName('vs_full'));
  if (fs) set(d, 'fragmentFunction', lib.newFunctionWithName(fs));
  d.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(80), 'pixelFormat');
  set(d, 'stencilAttachmentPixelFormat', $(253 /*Stencil8*/));
  return d;
}
var e1 = $(), pStencil = dev.newRenderPipelineStateWithDescriptorError(desc(null), e1);
console.log('P1 no-fragment pipeline with colour attachment: ' + (pStencil.isNil() ? 'nil (' + ObjC.unwrap(e1.localizedDescription) + ')' : 'created'));
if (!pStencil.isNil()) {
  var pGreen = dev.newRenderPipelineStateWithDescriptorError(desc('fs_green'), $());
  function dss(compare, passOp) {
    var sd = $.NSClassFromString('MTLStencilDescriptor').alloc.init;
    set(sd, 'stencilCompareFunction', $(compare)); set(sd, 'depthStencilPassOperation', $(passOp));
    var dd = $.NSClassFromString('MTLDepthStencilDescriptor').alloc.init;
    set(dd, 'frontFaceStencil', sd); set(dd, 'backFaceStencil', sd);
    return dev.newDepthStencilStateWithDescriptor(dd);
  }
  var writeOne = dss(7 /*always*/, 2 /*replace*/), equalOne = dss(3 /*equal*/, 0 /*keep*/);
  var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, W, W, false);
  set(td, 'usage', $(5)); set(td, 'storageMode', $(0));
  var buf = dev.newBufferWithLengthOptions(W * W * 4, 0), rt = buf.newTextureWithDescriptorOffsetBytesPerRow(td, 0, W * 4);
  var sdsc = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(253, W, W, false);
  set(sdsc, 'usage', $(4)); set(sdsc, 'storageMode', $(2));
  var st = dev.newTextureWithDescriptor(sdsc);
  function px() { return ObjC.unwrap($.NSData.dataWithBytesLength(buf.contents, W * W * 4).subdataWithRange($.NSMakeRange((16 * W + 16) * 4, 4)).base64EncodedStringWithOptions(0)); }
  function name(p) { return p === 'AAD//w==' ? 'red' : p === 'AP8A/w==' ? 'green' : p; }
  [1, 2].forEach(function (passes) {
    var cb = q.commandBuffer, rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
    var a = rp.colorAttachments.objectAtIndexedSubscript(0);
    set(a, 'texture', rt); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
    ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'double', 'double', 'double', 'double']]);
    $.objc_msgSend(a, $.sel_registerName('setClearColor:'), 1, 0, 0, 1);
    var s = rp.stencilAttachment;
    set(s, 'texture', st); set(s, 'loadAction', $(2)); set(s, 'storeAction', $(0)); set(s, 'clearStencil', $(0));
    var enc = cb.renderCommandEncoderWithDescriptor(rp);
    enc.setStencilReferenceValue(1);
    enc.setRenderPipelineState(pStencil); enc.setDepthStencilState(writeOne);
    enc.drawPrimitivesVertexStartVertexCount(3, 0, 3);
    if (passes === 2) { enc.setRenderPipelineState(pGreen); enc.setDepthStencilState(equalOne); enc.drawPrimitivesVertexStartVertexCount(3, 0, 3); }
    enc.endEncoding; cb.commit; cb.waitUntilCompleted;
    console.log('P2 ' + (passes === 1 ? 'stencil-only pass (colour must stay red): ' : 'then cover where stencil==1 (must be green): ') +
      name(px()) + (cb.status == 4 ? '' : ' status=' + cb.status));
  });
}
