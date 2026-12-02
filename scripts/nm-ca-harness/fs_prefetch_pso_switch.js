// Multi-PSO fragment-shader prefetch regression probe (osascript -l JavaScript; compare tablet vs Mac).
// Exercises PM4 emitter SP_PS_INITIAL_TEX_LOAD_CNTL invalidation across render pipeline binds in a single
// render pass:
//   1. single_b             : single draw with fsPref4_b (control)
//   2. same_pf_switch       : fsPref4_a -> fsPref4_b (different PSOs with identical NmFsPrefetchPayload)
//   3. via_nopf_switch      : fsPref4_a -> fsSolid(no-pf) -> fsPref4_b
//   4. diff_pf_switch       : fsPref4_a -> fsPref3(wrmask=0x7) -> fsPref4_b
//   5. cull_change_same_pso : fsPref4_b (cull=none) -> setCullMode(back) -> fsPref4_b
// Without pstate.last_pf_valid = false on NM_CMD_BIND_RENDER_PIPELINE, cases 2, 3, and 5 leave
// SP_PS_INITIAL_TEX_LOAD_CNTL.count = 0 so fsPref4_b reads uninitialized SP registers.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);

function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
var keep = [];
function bytesOf(dv) {
  var s = '';
  for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i));
  var d = $(s).dataUsingEncoding(5);
  keep.push(d);
  return d;
}
function words(arr) {
  var d = $.NSMutableData.dataWithLength(arr.length * 8);
  keep.push(d);
  var dv = new DataView(new ArrayBuffer(arr.length * 8));
  arr.forEach(function (v, i) { dv.setUint32(i * 8, v, true); });
  $.memcpy(Number($.labs(d.mutableBytes)), bytesOf(dv).bytes, arr.length * 8);
  return d.mutableBytes;
}
function atobLite(s) {
  var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) {
    var c = t.indexOf(s.charAt(i));
    if (c < 0) continue;
    b = (b << 6) | c;
    n += 6;
    if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); }
  }
  return o;
}

var W = 64, H = 64, rowBytes = 256;
var dev = $.MTLCreateSystemDefaultDevice();
var q = dev.newCommandQueue;
var out = { device: ObjC.unwrap(dev.name), cases: {} };

// Source RGBA8Unorm texture with smooth, non-saturated coordinates.
var std = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, W, H, false);
set(std, 'usage', $(1));
set(std, 'storageMode', $(0));
var srcTex = dev.newTextureWithDescriptor(std);
var srcBuf = new DataView(new ArrayBuffer(W * H * 4));
for (var y = 0; y < H; ++y) {
  for (var x = 0; x < W; ++x) {
    var o = (y * W + x) * 4;
    srcBuf.setUint8(o + 0, 32 + x * 2);
    srcBuf.setUint8(o + 1, 48 + y * 2);
    srcBuf.setUint8(o + 2, 180 - x);
    srcBuf.setUint8(o + 3, 255);
  }
}
msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(
  srcTex, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'),
  words([0, 0, 0, W, H, 1]), 0, bytesOf(srcBuf).bytes, W * 4
);

var sd = $.NSClassFromString('MTLSamplerDescriptor').alloc.init;
set(sd, 'minFilter', $(0)); // nearest
set(sd, 'magFilter', $(0));
set(sd, 'sAddressMode', $(0));
set(sd, 'tAddressMode', $(0));
var samp = dev.newSamplerStateWithDescriptor(sd);

var srcMsl = [
  '#include <metal_stdlib>',
  'using namespace metal;',
  'struct V { float2 pos; float2 uv; };',
  'struct VOut { float4 pos [[position]]; float2 uv; };',
  'vertex VOut vs(uint vid [[vertex_id]], constant V *v [[buffer(0)]]) {',
  '  VOut o; o.pos = float4(v[vid].pos, 0.0, 1.0); o.uv = v[vid].uv; return o;',
  '}',
  'fragment float4 fsPref4A(VOut in [[stage_in]], texture2d<float> t [[texture(0)]], sampler s [[sampler(0)]]) {',
  '  float4 c = t.sample(s, in.uv);',
  '  return float4(c.r * 0.9f + 0.05f, c.g * 0.9f + 0.05f, c.b * 0.9f + 0.05f, c.a);',
  '}',
  'fragment float4 fsPref4B(VOut in [[stage_in]], texture2d<float> t [[texture(0)]], sampler s [[sampler(0)]]) {',
  '  float4 c = t.sample(s, in.uv);',
  '  return float4(c.b * 0.8f + 0.1f, c.g * 0.8f + 0.1f, c.r * 0.8f + 0.1f, c.a);',
  '}',
  'fragment float4 fsPref3(VOut in [[stage_in]], texture2d<float> t [[texture(0)]], sampler s [[sampler(0)]]) {',
  '  float3 c = t.sample(s, in.uv).rgb;',
  '  return float4(c * 0.8f + 0.1f, 1.0f);',
  '}',
  'fragment float4 fsSolid(VOut in [[stage_in]]) {',
  '  return float4(0.25f, 0.5f, 0.75f, 1.0f);',
  '}'
].join('\n');

var lib = dev.newLibraryWithSourceOptionsError($(srcMsl), $(), $());
function makePso(fsName) {
  var pd = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  set(pd, 'vertexFunction', lib.newFunctionWithName('vs'));
  set(pd, 'fragmentFunction', lib.newFunctionWithName(fsName));
  pd.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(70), 'pixelFormat');
  return dev.newRenderPipelineStateWithDescriptorError(pd, $());
}

var psoA = makePso('fsPref4A');
var psoB = makePso('fsPref4B');
var pso3 = makePso('fsPref3');
var psoSolid = makePso('fsSolid');

// CCW quad covering [-1, 1]^2 (front-facing with default CCW winding so cull=back keeps all pixels).
var verts = [
  [-1,  1, 0, 0], [-1, -1, 0, 1], [ 1, -1, 1, 1],
  [-1,  1, 0, 0], [ 1, -1, 1, 1], [ 1,  1, 1, 0]
];
var vd = new DataView(new ArrayBuffer(verts.length * 16));
verts.forEach(function (v, i) { for (var k = 0; k < 4; ++k) vd.setFloat32(i * 16 + k * 4, v[k], true); });
var vBytes = bytesOf(vd).bytes;
var sendVBytes = msg(['void', ['id', 'SEL', 'void*', 'long', 'long']]);
var selVBytes = $.sel_registerName('setVertexBytes:length:atIndex:');

function runSeq(name, steps) {
  var rtd = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(70, W, H, false);
  set(rtd, 'usage', $(5));
  set(rtd, 'storageMode', $(0));
  var rb = dev.newBufferWithLengthOptions(rowBytes * H, 0);
  var rt = rb.newTextureWithDescriptorOffsetBytesPerRow(rtd, 0, rowBytes);
  var cb = q.commandBuffer;
  var rp = $.NSClassFromString('MTLRenderPassDescriptor').renderPassDescriptor;
  var ca = rp.colorAttachments.objectAtIndexedSubscript(0);
  set(ca, 'texture', rt);
  set(ca, 'loadAction', $(2));
  set(ca, 'storeAction', $(1));
  var enc = cb.renderCommandEncoderWithDescriptor(rp);
  sendVBytes(enc, selVBytes, vBytes, verts.length * 16, 0);
  enc.setFragmentTextureAtIndex(srcTex, 0);
  enc.setFragmentSamplerStateAtIndex(samp, 0);
  steps.forEach(function (st) {
    if (st.cull !== undefined) enc.setCullMode(st.cull);
    if (st.pso) enc.setRenderPipelineState(st.pso);
    enc.drawPrimitivesVertexStartVertexCount(3, 0, 6);
  });
  enc.endEncoding;
  cb.commit;
  cb.waitUntilCompleted;

  var px = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, rowBytes * H).base64EncodedStringWithOptions(0)));
  var bad = 0, first = [];
  for (var y = 0; y < H; ++y) {
    for (var x = 0; x < W; ++x) {
      var o = y * rowBytes + x * 4;
      var got = [px.charCodeAt(o), px.charCodeAt(o + 1), px.charCodeAt(o + 2), px.charCodeAt(o + 3)];
      var sr = (32 + x * 2) / 255.0, sg = (48 + y * 2) / 255.0, sb = (180 - x) / 255.0;
      var want = [
        Math.round((sb * 0.8 + 0.1) * 255),
        Math.round((sg * 0.8 + 0.1) * 255),
        Math.round((sr * 0.8 + 0.1) * 255),
        255
      ];
      if (Math.abs(got[0] - want[0]) > 2 || Math.abs(got[1] - want[1]) > 2 ||
          Math.abs(got[2] - want[2]) > 2 || Math.abs(got[3] - want[3]) > 2) {
        bad++;
        if (first.length < 4) first.push('(' + x + ',' + y + ') got ' + got + ' want ' + want);
      }
    }
  }
  out.cases[name] = { status: Number(cb.status), bad: bad, of: W * H, first: first };
}

runSeq('single_b', [{ pso: psoB }]);
runSeq('same_pf_switch', [{ pso: psoA }, { pso: psoB }]);
runSeq('via_nopf_switch', [{ pso: psoA }, { pso: psoSolid }, { pso: psoB }]);
runSeq('diff_pf_switch', [{ pso: psoA }, { pso: pso3 }, { pso: psoB }]);
runSeq('cull_change_same_pso', [{ pso: psoB, cull: 0 }, { cull: 2 }]);

out.allPass = Object.keys(out.cases).every(function (k) {
  return out.cases[k].status === 4 && out.cases[k].bad === 0;
});
JSON.stringify(out, null, 2);
