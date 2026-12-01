// NativeMetal on-device checks for features ported to upstream feat/a740-bringup (run with osascript -l JavaScript).
// Prints one JSON object; compare a tablet run against the same script on an Apple GPU Mac.
//   shared   : newSharedTextureWithDescriptor -> newSharedTextureHandle -> newSharedTextureWithHandle round trip
// (Pipeline reflection is covered by the host ObjC tests: JXA cannot bridge Metal's reflection: out-parameter.)
// Usage: osascript -l JavaScript upstream_feature_checks.js [shared] [packed16]   (default: all)
//   packed16 : clear B5G6R5 / A1BGR5 / ABGR4 / BGR5A1 render targets (render pass Clear+Store) and read texels
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
ObjC.bindFunction('sel_registerName', ['SEL', ['char*']]);
ObjC.bindFunction('labs', ['long', ['void*']]);
ObjC.bindFunction('memcpy', ['long', ['long', 'void*', 'long']]);
function cls(n) { return $.NSClassFromString(n); }
function set(o, k, v) { o.setValueForKey(v, k); }
var keep = [];
// A struct of NSUInteger words in heap memory, passed by address (arm64 passes >16-byte structs by reference).
function words(arr) {
  var d = $.NSMutableData.dataWithLength(arr.length * 8); keep.push(d);
  var dv = new DataView(new ArrayBuffer(arr.length * 8)), s = '';
  for (var i = 0; i < arr.length; ++i) { dv.setUint32(i * 8, arr[i], true); dv.setUint32(i * 8 + 4, 0, true); }
  for (var j = 0; j < arr.length * 8; ++j) s += String.fromCharCode(dv.getUint8(j));
  var a = Number($.labs(d.mutableBytes));
  $.memcpy(a, $(s).dataUsingEncoding(5).bytes, arr.length * 8);
  return a;
}
function hex16(rb, off) {
  var b64 = ObjC.unwrap($.NSData.dataWithBytesLength(rb.contents, off + 2).base64EncodedStringWithOptions(0));
  var raw = atobLite(b64);
  return ((raw.charCodeAt(off + 1) << 8) | raw.charCodeAt(off)).toString(16);
}
function atobLite(s) {
  var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', o = '', b = 0, n = 0;
  for (var i = 0; i < s.length; ++i) {
    var c = t.indexOf(s.charAt(i)); if (c < 0) continue;
    b = (b << 6) | c; n += 6;
    if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 0xFF); }
  }
  return o;
}

function run(argv) {
  var want = (argv && argv.length) ? argv : ['shared', 'packed16'];
  var out = {};
  var dev = $.MTLCreateSystemDefaultDevice();
  out.device = ObjC.unwrap(dev.name);
  var q = dev.newCommandQueue;

  // --- shared texture handle round trip ---
  if (want.indexOf('shared') >= 0) try {
    var sd = cls('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, 64, 32, false);
    set(sd, 'usage', $(5)); set(sd, 'storageMode', $(2));
    var r = { supports: !!dev.supportsSharedTextureHandles };
    var st = dev.newSharedTextureWithDescriptor(sd);
    r.created = !!(st && !st.isNil());
    if (r.created) {
      var h = st.newSharedTextureHandle;
      r.handle = !!(h && !h.isNil());
      if (r.handle) {
        var imp = dev.newSharedTextureWithHandle(h);
        r.imported = !!(imp && !imp.isNil());
        if (r.imported) r.size = [ObjC.unwrap(imp.width), ObjC.unwrap(imp.height), ObjC.unwrap(imp.pixelFormat)];
      }
    }
    out.shared = r;
  } catch (e) { out.shared = { error: String(e) }; }

  // --- packed 16-bit formats: clear and read texels ---
  var fmts = { B5G6R5Unorm: 40, A1BGR5Unorm: 41, ABGR4Unorm: 42, BGR5A1Unorm: 43 };
  if (want.indexOf('packed16') >= 0) out.packed16 = {};
  if (want.indexOf('packed16') >= 0) Object.keys(fmts).forEach(function (name) {
    try {
      var td = cls('MTLTextureDescriptor').texture2DDescriptorWithPixelFormatWidthHeightMipmapped(fmts[name], 64, 64, false);
      set(td, 'usage', $(5)); set(td, 'storageMode', $(2));
      var t = dev.newTextureWithDescriptor(td);
      if (!t || t.isNil()) { out.packed16[name] = 'no texture'; return; }
      var rb = dev.newBufferWithLengthOptions(128 * 64, 0);
      var cmd = q.commandBuffer;
      var rp = cls('MTLRenderPassDescriptor').renderPassDescriptor;
      var a = rp.colorAttachments.objectAtIndexedSubscript(0);
      set(a, 'texture', t); set(a, 'loadAction', $(2)); set(a, 'storeAction', $(1));
      ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'double', 'double', 'double', 'double']]);
      $.objc_msgSend(a, $.sel_registerName('setClearColor:'), 1.0, 0.5, 0.25, 1.0);
      var enc = cmd.renderCommandEncoderWithDescriptor(rp);
      enc.endEncoding;
      var bl = cmd.blitCommandEncoder;
      ObjC.bindFunction('objc_msgSend', ['void', ['id', 'SEL', 'id', 'long', 'long', 'long', 'long', 'id', 'long', 'long', 'long']]);
      $.objc_msgSend(bl, $.sel_registerName('copyFromTexture:sourceSlice:sourceLevel:sourceOrigin:sourceSize:toBuffer:destinationOffset:destinationBytesPerRow:destinationBytesPerImage:'),
        t, 0, 0, words([0, 0, 0]), words([64, 64, 1]), rb, 0, 128, 128 * 64);
      bl.endEncoding;
      cmd.commit;
      cmd.waitUntilCompleted;
      out.packed16[name] = { status: ObjC.unwrap(cmd.status), texel00: hex16(rb, 0), texel_40_33: hex16(rb, 128 * 33 + 2 * 40) };
    } catch (e) { out.packed16[name] = { error: String(e) }; }
  });
  return JSON.stringify(out);
}
