// What an invalid BC7 block (all zero bytes: no mode bit set) and a block of 0xFF bytes decode to
// (osascript -l JavaScript; compare tablet vs Apple GPU Mac). Helps read garbage colours on screen.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
function set(o, k, v) { o.setValueForKey(v, k); }
function msg(sig) { ObjC.bindFunction('objc_msgSend', sig); return $.objc_msgSend; }
function bytesOf(dv) { var s = ''; for (var i = 0; i < dv.byteLength; ++i) s += String.fromCharCode(dv.getUint8(i)); return $(s).dataUsingEncoding(5); }
function atobLite(s) { var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) { var c = t.indexOf(s.charAt(i)); if (c < 0) continue; b = (b << 6) | c; n += 6; if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); } } return o; }
var dev = $.MTLCreateSystemDefaultDevice(), q = dev.newCommandQueue, out = { device: ObjC.unwrap(dev.name) };
var td = $.NSClassFromString('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(152, 8, 4, false);
set(td, 'usage', $(1)); set(td, 'storageMode', $(0));
var tex = dev.newTextureWithDescriptor(td);
var dv = new DataView(new ArrayBuffer(32)); for (var i = 16; i < 32; ++i) dv.setUint8(i, 0xFF);
var r = new DataView(new ArrayBuffer(48)); [0, 0, 0, 8, 4, 1].forEach(function (v, i) { r.setUint32(i * 8, v, true); });
msg(['void', ['id', 'SEL', 'void*', 'long', 'void*', 'long']])(tex, $.sel_registerName('replaceRegion:mipmapLevel:withBytes:bytesPerRow:'), bytesOf(r).bytes, 0, bytesOf(dv).bytes, 32);
var lib = dev.newLibraryWithSourceOptionsError($(['#include <metal_stdlib>', 'using namespace metal;',
  'kernel void k(texture2d<float> s [[texture(0)]], device float4 *o [[buffer(0)]], uint g [[thread_position_in_grid]]) {',
  '  constexpr sampler sm(filter::nearest); o[g] = (g == 0) ? s.read(uint2(1, 1)) : (g == 1) ? s.read(uint2(5, 1)) : (g == 2) ? s.sample(sm, float2(0.1, 0.3)) : s.sample(sm, float2(0.7, 0.3)); }'].join('\n')), $(), $());
var cps = dev.newComputePipelineStateWithFunctionError(lib.newFunctionWithName('k'), $());
var ob = dev.newBufferWithLengthOptions(64, 0), cb = q.commandBuffer, enc = cb.computeCommandEncoder;
enc.setComputePipelineState(cps); enc.setTextureAtIndex(tex, 0);
msg(['void', ['id', 'SEL', 'id', 'long', 'long']])(enc, $.sel_registerName('setBuffer:offset:atIndex:'), ob, 0, 0);
var g = new DataView(new ArrayBuffer(24)); [4, 1, 1].forEach(function (v, i) { g.setUint32(i * 8, v, true); });
msg(['void', ['id', 'SEL', 'void*', 'void*']])(enc, $.sel_registerName('dispatchThreads:threadsPerThreadgroup:'), bytesOf(g).bytes, bytesOf(g).bytes);
enc.endEncoding; cb.commit; cb.waitUntilCompleted;
var px = atobLite(ObjC.unwrap($.NSData.dataWithBytesLength(ob.contents, 64).base64EncodedStringWithOptions(0)));
function f(i) { var d = new DataView(new ArrayBuffer(4)); for (var k = 0; k < 4; ++k) d.setUint8(k, px.charCodeAt(i + k)); return d.getFloat32(0, true).toFixed(3); }
function v4(o) { return [0, 4, 8, 12].map(function (k) { return f(o + k); }).join(','); }
out.status = Number(cb.status); out.zeroRead = v4(0); out.ffRead = v4(16); out.zeroSample = v4(32); out.ffSample = v4(48);
JSON.stringify(out);
