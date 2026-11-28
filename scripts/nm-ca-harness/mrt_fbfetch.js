// NativeMetal micro-test of CoreAnimation's path-coverage pattern (run on the tablet via osascript -l JavaScript).
// One render pass: color(0)=BGRA8 output, color(2)=R16Float coverage mask.
//   draws 1+2: two overlapping rects each ADD 0.25 into color(2) (ONE+ONE blend, color(0) masked off)
//   draw 3   : full-screen resolve reads color(2) via framebuffer fetch -> grey in color(0), clears mask
// Expected color(0) luminance: 64 in rect-only areas, 128 in the overlap, 0 elsewhere.
// MULTI=1: two cover->resolve cycles in ONE pass (rect A, resolve, rect B, resolve), resolve ADDs into color(0)
//          (same expectation; a stale mask/texture-cache line after resolve 1 gives A-only=128, overlap=191).
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
var env = $.NSProcessInfo.processInfo.environment;
var outPath = ObjC.unwrap(env.objectForKey('OUT_RAW')) || '/private/tmp/nm-mrt.raw';
var W = 128, H = 128;
var src = [
  '#include <metal_stdlib>',
  'using namespace metal;',
  'struct VOut { float4 pos [[position]]; };',
  'constant float4 kRects[3] = { float4(-0.75, -0.75, 0.25, 0.25), float4(-0.25, -0.25, 0.75, 0.75), float4(-1, -1, 1, 1) };',
  'vertex VOut vs(uint vid [[vertex_id]], uint iid [[instance_id]]) {',
  '  float4 r = kRects[iid];',
  '  VOut o; o.pos = float4((vid & 1) ? r.z : r.x, (vid & 2) ? r.w : r.y, 0, 1); return o; }',
  'vertex VOut vs_full(uint vid [[vertex_id]]) {',
  '  VOut o; o.pos = float4((vid & 1) ? 1.0 : -1.0, (vid & 2) ? 1.0 : -1.0, 0, 1); return o; }',
  'struct CovOut { float cov [[color(2)]]; };',
  'fragment CovOut fs_cov(VOut in [[stage_in]]) { CovOut o; o.cov = 0.25; return o; }',
  'struct BlitOut { float4 c0 [[color(0)]]; float m [[color(2)]]; };',
  'fragment BlitOut fs_blit(VOut in [[stage_in]], float d [[color(2)]]) {',
  '  BlitOut o; o.c0 = float4(d, d, d, 1); o.m = 0; return o; }',
].join('\n');

var dev = $.MTLCreateSystemDefaultDevice();
var err = $();
var lib = dev.newLibraryWithSourceOptionsError($(src), $(), err);
if (!lib || lib.isNil()) { console.log('compile failed: ' + ObjC.unwrap(err.localizedDescription)); throw 'x'; }
function fn(n) { return lib.newFunctionWithName(n); }
function att(d, i) { return d.colorAttachments.objectAtIndexedSubscript(i); }
function pso(vsn, fsn, blend2, mask0, blend0) {
  var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  d.setValueForKey(fn(vsn), 'vertexFunction');
  d.setValueForKey(fn(fsn), 'fragmentFunction');
  att(d, 0).setValueForKey($(80), 'pixelFormat');
  att(d, 2).setValueForKey($(25), 'pixelFormat');   // R16Float
  att(d, 0).setValueForKey($(mask0), 'writeMask');
  if (blend2) {
    var a = att(d, 2);
    a.setValueForKey($(true), 'blendingEnabled');
    ['sourceRGBBlendFactor', 'destinationRGBBlendFactor', 'sourceAlphaBlendFactor', 'destinationAlphaBlendFactor']
      .forEach(function (k) { a.setValueForKey($(1), k); });  // MTLBlendFactorOne
  }
  if (blend0) {
    var b = att(d, 0);
    b.setValueForKey($(true), 'blendingEnabled');
    ['sourceRGBBlendFactor', 'destinationRGBBlendFactor', 'sourceAlphaBlendFactor', 'destinationAlphaBlendFactor']
      .forEach(function (k) { b.setValueForKey($(1), k); });
  }
  var e = $();
  var p = dev.newRenderPipelineStateWithDescriptorError(d, e);
  if (!p || p.isNil()) { console.log('pso failed: ' + ObjC.unwrap(e.localizedDescription)); throw 'x'; }
  return p;
}
var psoCov = pso('vs', 'fs_cov', true, 0);
var multi = ObjC.unwrap(env.objectForKey('MULTI')) === '1';
var psoBlit = pso('vs_full', 'fs_blit', false, 15, multi);

var buf = dev.newBufferWithLengthOptions(W * H * 4, 0);
var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, W, H, false);
td.setValueForKey($(5), 'usage'); td.setValueForKey($(0), 'storageMode');
var out = buf.newTextureWithDescriptorOffsetBytesPerRow(td, 0, W * 4);
var md = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(25, W, H, false);
// MASK_USAGE=4: RenderTarget only, no ShaderRead (what RenderBox does once framebuffer read is reported).
md.setValueForKey($(parseInt(ObjC.unwrap(env.objectForKey('MASK_USAGE')) || '5')), 'usage');
md.setValueForKey($(ObjC.unwrap(env.objectForKey('MASK_STORAGE')) ? parseInt(ObjC.unwrap(env.objectForKey('MASK_STORAGE'))) : 2), 'storageMode');
var mask = dev.newTextureWithDescriptor(md);

var q = dev.newCommandQueue; var cb = q.commandBuffer;
var rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
var a0 = att(rp, 0); a0.setValueForKey(out, 'texture'); a0.setValueForKey($(2), 'loadAction'); a0.setValueForKey($(1), 'storeAction');
var a2 = att(rp, 2); a2.setValueForKey(mask, 'texture'); a2.setValueForKey($(2), 'loadAction'); a2.setValueForKey($(0), 'storeAction');
var enc = cb.renderCommandEncoderWithDescriptor(rp);
if (!multi) {
  enc.setRenderPipelineState(psoCov);
  enc.drawPrimitivesVertexStartVertexCountInstanceCount(4, 0, 4, 2);   // triangle strip, 2 rects
  enc.setRenderPipelineState(psoBlit);
  enc.drawPrimitivesVertexStartVertexCount(4, 0, 4);
} else {
  for (var cyc = 0; cyc < 2; ++cyc) {
    enc.setRenderPipelineState(psoCov);
    enc.drawPrimitivesVertexStartVertexCountInstanceCountBaseInstance(4, 0, 4, 1, cyc);  // rect A, then rect B
    enc.setRenderPipelineState(psoBlit);
    enc.drawPrimitivesVertexStartVertexCount(4, 0, 4);
  }
}
enc.endEncoding;
cb.commit; cb.waitUntilCompleted;
console.log('status=' + cb.status + ' error=' + (cb.error.isNil() ? 'none' : ObjC.unwrap(cb.error.localizedDescription)));
$.NSData.dataWithBytesLength(buf.contents, W * H * 4).writeToFileAtomically(outPath, true);
function px(x, y) { var d = $.NSData.dataWithBytesLength(buf.contents, W * H * 4).subdataWithRange($.NSMakeRange((y * W + x) * 4, 4)); return ObjC.unwrap(d.base64EncodedStringWithOptions(0)); }
console.log('A-only=' + px(24, 104) + ' overlap=' + px(64, 64) + ' B-only=' + px(104, 24) + ' none=' + px(4, 4));
