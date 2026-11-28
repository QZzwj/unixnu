// For each CoreAnimation glass/SDF fragment function, try every QuartzCore vertex function and list which
// VS/FS pairs NativeMetal can link into a render pipeline (run on the tablet via osascript -l JavaScript).
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
var dev = $.MTLCreateSystemDefaultDevice();
var lib = dev.newLibraryWithURLError($.NSURL.fileURLWithPath(
  '/System/Library/Frameworks/QuartzCore.framework/Versions/A/Resources/default.metallib'), $());
var names = ObjC.deepUnwrap(lib.functionNames);
var vss = [], frags = ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('FRAGS')).split(',');
names.forEach(function (n) { var f = lib.newFunctionWithName(n); if (f.functionType == 1) vss.push(n); });
console.log('vertex functions: ' + vss.length);
frags.forEach(function (fn) {
  var ok = [], errs = {};
  var ff = lib.newFunctionWithName(fn);
  vss.forEach(function (vn) {
    var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
    d.setValueForKey(lib.newFunctionWithName(vn), 'vertexFunction'); d.setValueForKey(ff, 'fragmentFunction');
    d.colorAttachments.objectAtIndexedSubscript(0).setValueForKey($(80), 'pixelFormat');
    var e = $();
    var p = dev.newRenderPipelineStateWithDescriptorError(d, e);
    if (!p.isNil()) ok.push(vn); else { var m = ObjC.unwrap(e.localizedDescription).replace(/vs=[^,)]*/, 'vs=*'); errs[m] = (errs[m] || 0) + 1; }
  });
  console.log(fn + ' links with: [' + ok.join(' ') + ']');
  Object.keys(errs).forEach(function (k) { console.log('    ' + errs[k] + 'x ' + k); });
});
