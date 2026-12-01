// Ask IconServices (iconservicesagent renders with Metal) for app icons and sample a 24x24 grid of a 128 pt
// rendering of each. A healthy icon is mostly opaque; the blank tiles seen on the tablet are fully transparent
// or a flat light square. APPS=/path/A.app,/path/B.app overrides the list; SAVE_DIR=<dir> also writes each icon as PNG;
// SIZE=<pt> renders at another size (sizes IconServices has not cached force a fresh render).
ObjC.import('AppKit');
function env(k, d) { var v = $.NSProcessInfo.processInfo.environment.objectForKey(k); return v.isNil() ? d : ObjC.unwrap(v); }
var apps = env('APPS', ['/System/Applications/Music.app', '/System/Applications/Utilities/Activity Monitor.app',
  '/System/Applications/Calendar.app', '/System/Applications/Notes.app', '/System/Applications/Photos.app',
  '/System/Applications/System Settings.app', '/System/Library/CoreServices/Finder.app',
  '/Applications/Safari.app'].join(',')).split(',');
var S = Number(env('SIZE', '128'));
apps.forEach(function (path) {
  var icon = $.NSWorkspace.sharedWorkspace.iconForFile($(path));
  var img = $.NSImage.alloc.initWithSize($.NSMakeSize(S, S));
  img.lockFocus;
  icon.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, S, S), $.NSZeroRect, $.NSCompositingOperationCopy, 1.0);
  var rep = $.NSBitmapImageRep.alloc.initWithFocusedViewRect($.NSMakeRect(0, 0, S, S));
  img.unlockFocus;
  var saveDir = env('SAVE_DIR', '');
  if (saveDir) {
    var png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
    png.writeToFileAtomically($(saveDir + '/' + path.split('/').pop().replace('.app', '') + '.png'), true);
  }
  var W = Number(rep.pixelsWide), H = Number(rep.pixelsHigh), G = 24, opaque = 0, colours = {};
  for (var gy = 0; gy < G; ++gy) for (var gx = 0; gx < G; ++gx) {
    var c = rep.colorAtXY(Math.floor((gx + 0.5) * W / G), Math.floor((gy + 0.5) * H / G));
    if (c.isNil()) continue;
    c = c.colorUsingColorSpace($.NSColorSpace.sRGBColorSpace);
    if (c.isNil() || c.alphaComponent < 0.8) continue;
    opaque++;
    colours[Math.floor(c.redComponent * 7.99) + ',' + Math.floor(c.greenComponent * 7.99) + ',' + Math.floor(c.blueComponent * 7.99)] = 1;
  }
  var nc = Object.keys(colours).length;
  console.log(path.replace(/.*\//, '') + ': opaque ' + Math.round(opaque * 100 / (G * G)) + '%, colour buckets ' + nc +
    (opaque < G * G / 10 ? '  <- BLANK (transparent)' : nc <= 2 ? '  <- BLANK (flat)' : ''));
});
