// Probe NativeMetal's -newLibraryWithStitchedDescriptor:error: with a CoreImage-style graph (run on the tablet via
// osascript -l JavaScript). Mirrors the DAG CoreImage logs on macOS 27:
//   NODE(node_0) : FUNCTION(_ci_early_out), BUILTIN(THREAD_POSITION_IN_GRID), *BUFFER_ADDR(BUFFER(CONSTANT, 0), 16)
// using the private node classes MTLFunctionStitchingBuiltinThreadPositionInGrid and
// MTLFunctionStitchingInputBufferAddress (bindIndex/byteOffset/dereference), over CoreImage's own
// ci_stdlib_stitchable.metallib function obtained three ways.
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void*', ['char*', 'int']]);
$.dlopen('/System/Library/Frameworks/Metal.framework/Metal', 1);
ObjC.bindFunction('MTLCreateSystemDefaultDevice', ['id', []]);
function set(o, k, v) { o.setValueForKey(v, k); }
function cls(n) { return $.NSClassFromString(n); }
var dev = $.MTLCreateSystemDefaultDevice();
var url = $.NSURL.fileURLWithPath('/System/Library/Frameworks/CoreImage.framework/Versions/A/Resources/ci_stdlib_stitchable.metallib');
var e0 = $();
var lib = dev.newLibraryWithURLError(url, e0);
console.log('library: ' + (lib.isNil() ? 'nil ' + ObjC.unwrap(e0.localizedDescription) : ObjC.unwrap(lib.functionNames.count) + ' names'));

function makeGraph(fnName) {
  var builtin = cls('MTLFunctionStitchingBuiltinThreadPositionInGrid').alloc.init;
  var addr = cls('MTLFunctionStitchingInputBufferAddress').alloc.init;
  set(addr, 'bindIndex', $(0)); set(addr, 'byteOffset', $(16)); set(addr, 'dereference', $(true));
  var node = cls('MTLFunctionStitchingFunctionNode').alloc.initWithNameArgumentsControlDependencies(
    $(fnName), $([builtin, addr]), $([]));
  // CoreImage's graphs are kernels (its DAG text starts with KERNEL;): attach the private kernel attribute.
  var attrs = (ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('KERNEL_ATTR')) === '0')
    ? [] : [cls('MTLFunctionStitchingAttributeKernel').alloc.init];
  return cls('MTLFunctionStitchingGraph').alloc.initWithFunctionNameNodesOutputNodeAttributes(
    $('nm_probe_kernel'), $([node]), attrs.length ? $() : node, $(attrs));  // kernel DAGs have no OUTPUT node
}
function tryStitch(label, fn) {
  if (!fn || fn.isNil()) { console.log(label + ': function lookup returned nil'); return; }
  var d = cls('MTLStitchedLibraryDescriptor').alloc.init;
  set(d, 'functionGraphs', $([makeGraph('_ci_early_out')]));
  set(d, 'functions', $([fn]));
  var e = $();
  var out = dev.newLibraryWithStitchedDescriptorError(d, e);
  if (out.isNil()) { console.log(label + ' (functionType=' + fn.functionType + '): FAIL ' + ObjC.unwrap(e.localizedDescription)); return; }
  var names = ObjC.deepUnwrap(out.functionNames);
  var kf = out.newFunctionWithName(names[0]);
  var pe = $();
  var cps = dev.newComputePipelineStateWithFunctionError(kf, pe);
  console.log(label + ' (functionType=' + fn.functionType + '): ok -> ' + names.join(',') + ' type=' + kf.functionType +
    ' computePSO=' + (cps.isNil() ? 'FAIL ' + ObjC.unwrap(pe.localizedDescription) : 'ok'));
}
tryStitch('newFunctionWithName', lib.newFunctionWithName('_ci_early_out'));
tryStitch('newFunctionWithName:constantValues:(empty)',
  lib.newFunctionWithNameConstantValuesError('_ci_early_out', cls('MTLFunctionConstantValues').alloc.init, $()));
var fd = cls('MTLFunctionDescriptor').functionDescriptor; set(fd, 'name', $('_ci_early_out'));
tryStitch('newFunctionWithDescriptor', lib.newFunctionWithDescriptorError(fd, $()));
