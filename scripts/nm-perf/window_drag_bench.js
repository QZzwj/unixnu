// Controlled window-drag benchmark (reconstructs the cd77/cd78 "180-step HUD window drag": the original
// script was never saved, so absolute numbers are comparable between runs of THIS script only).
// Opens an isolated 900x600 NSWindow whose content is an NSVisualEffectView (behind-window blur), moves it
// N steps along a fixed path pumping the run loop ~1/120 s per step, then closes it. The caller samples
// `kern.unixnu_disp_diag` ([direct scanout] flips) before and after; FPS = flips delta / elapsed_s.
//   osascript -l JavaScript window_drag_bench.js [steps=180]
ObjC.import('Cocoa');
function pump(sec) {
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(sec));
}
function run(argv) {
  var steps = parseInt(argv[0] || '180', 10);
  var app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1); // accessory: no Dock icon
  var W = 900, H = 600;
  var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(200, 300, W, H), 15 /* titled|closable|miniaturizable|resizable */, 2 /* buffered */, false);
  var ve = $.NSVisualEffectView.alloc.initWithFrame($.NSMakeRect(0, 0, W, H));
  ve.setBlendingMode(0); // behind window
  ve.setState(1);        // active
  win.setContentView(ve);
  win.setTitle($('NM window drag bench'));
  win.makeKeyAndOrderFront($());
  app.activateIgnoringOtherApps(true);
  pump(0.6);
  var t0 = $.NSDate.date;
  for (var i = 0; i < steps; ++i) {
    var x = 150 + 1400 * Math.abs(Math.sin(i / 30));
    var y = 250 + 500 * Math.abs(Math.cos(i / 45));
    win.setFrameOrigin($.NSMakePoint(x, y));
    pump(1 / 120);
  }
  var elapsed = -t0.timeIntervalSinceNow;
  win.orderOut($());
  win.close;
  pump(0.2);
  return 'DRAG_TEST_DONE steps=' + steps + ' elapsed_s=' + elapsed.toFixed(3) +
    ' move_hz=' + (steps / elapsed).toFixed(1);
}
