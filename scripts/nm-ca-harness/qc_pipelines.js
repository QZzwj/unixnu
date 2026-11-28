// Try to build CoreAnimation's own path/glass render pipelines from QuartzCore's default.metallib through
// NativeMetal (run on the tablet via osascript -l JavaScript). Reports function lookup and PSO creation errors.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
var dev = $.MTLCreateSystemDefaultDevice();
var url = $.NSURL.fileURLWithPath('/System/Library/Frameworks/QuartzCore.framework/Versions/A/Resources/default.metallib');
var e0 = $();
var lib = dev.newLibraryWithURLError(url, e0);
console.log('library: ' + (lib.isNil() ? 'nil ' + ObjC.unwrap(e0.localizedDescription) : 'ok'));
var pairs = [
  ['path_rect_vert_lpf', 'path_rect_frag_lpf'], ['path_cubic_vert_0_lpf', 'path_cubic_frag_lpf'],
  ['path_cubic_vert_1_lpf', 'path_cubic_frag_lpf'], ['path_stroke_curve_vert_lpf', 'path_stroke_curve_frag_lpf'],
  ['path_blit_vert_lpf', 'path_blit_frag_lpf'], ['path_blit_vert_lpf', 'path_blit_frag_eo_lpf'],
  ['path_blit_vert_lpf', 'path_clear_frag_lpf'],
  ['path_rect_vert_lph', 'path_rect_frag_lph'], ['path_cubic_vert_0_lph', 'path_cubic_frag_lph'],
  ['path_blit_vert_lph', 'path_blit_frag_lph'],
  ['sdf_filter_vert_lpf', 'brim_init_lpf'], ['sdf_filter_vert_lpf', 'brim_jump_lpf'],
  ['sdf_filter_vert_lpf', 'sdf_gen_field_lpf'], ['sdf_filter_vert_lpf', 'glass_background_sdf_minimal_lpf'],
  ['std_vert0_lpf', 'glass_background_minimal_lpf'], ['std_vert0_lpf', 'glass_foreground_sdf_lpf'],
];
// color(0..2) formats tried: BGRA8 / BGRA8 / R16Float (path mask); also RG32Uint for brim (seed coords).
function tryPso(vn, fn, fmts) {
  var vf = lib.newFunctionWithName(vn), ff = lib.newFunctionWithName(fn);
  if (vf.isNil() || ff.isNil()) return 'missing function ' + (vf.isNil() ? vn : fn);
  var d = $.NSClassFromString('MTLRenderPipelineDescriptor').alloc.init;
  d.setValueForKey(vf, 'vertexFunction'); d.setValueForKey(ff, 'fragmentFunction');
  for (var i = 0; i < fmts.length; ++i) d.colorAttachments.objectAtIndexedSubscript(i).setValueForKey($(fmts[i]), 'pixelFormat');
  var e = $();
  var p = dev.newRenderPipelineStateWithDescriptorError(d, e);
  return p.isNil() ? ('FAIL: ' + ObjC.unwrap(e.localizedDescription)) : 'ok';
}
pairs.forEach(function (pr) {
  var r1 = tryPso(pr[0], pr[1], [80, 80, 25]);
  var r2 = (r1 === 'ok') ? '' : ' | rg32u: ' + tryPso(pr[0], pr[1], [104]) + ' | bgra-only: ' + tryPso(pr[0], pr[1], [80]);
  console.log(pr[0] + ' + ' + pr[1] + ': ' + r1 + r2);
});
