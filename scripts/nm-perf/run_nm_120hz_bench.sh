#!/usr/bin/env bash
# Automated NativeMetal 120 Hz A/B benchmark runner over UniXNU/local-tools/tablet-ssh.py.
#
# Collects:
#   (a) Offscreen Metal/CoreImage microbenchmarks via /usr/bin/osascript JXA (Apple-signed, zero AMFI issues):
#       - 3048x2032 7-pass ping-pong Private texture Gaussian blur chain (P50/P95/P99 ms)
#       - 1280x720 x 64-draw programmable blend / framebuffer-fetch chain (P50/P95/P99 ms)
#       - 3048x2032 MTLStorageModePrivate (GMEM+UBWC) vs MTLStorageModeShared (Linear) fillrate (GPix/s)
#   (b) Clean timed display window (zero SSH polling during window):
#       - GopFramebuffer P1DISP01 binary ring (`kern.unixnu_p1disp01`) + `[direct obs]` v3 + `[mfb lag] bin0`
#   (c) WindowServer CPU% (cumulative CPU time delta across [t0, t1]), Adreno740 userclient counters,
#       and 4K vm_stat Wired / Compressed / Swap footprint
#   (d) Optional `--unlock-safari-120hz` helper configuring Safari's container plist per M2V_REFERENCE_BASELINE.md §6.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKSPACE_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
UNIXNU_DIR="$WORKSPACE_ROOT/UniXNU"
TABLET_SSH="$UNIXNU_DIR/local-tools/tablet-ssh.py"
PARSER="$SCRIPT_DIR/parse_nm_120hz.py"

LABEL="nm-run"
DURATION=15
OUT_DIR=""
MICRO_ITERS=20
SKIP_MICRO=0
UNLOCK_SAFARI=0
DRY_RUN=0
SCENE="current"
COMPARE_A=""
COMPARE_B=""

usage() {
  cat <<'EOF'
Usage:
  scripts/nm-perf/run_nm_120hz_bench.sh [options]
  scripts/nm-perf/run_nm_120hz_bench.sh --compare <runA> <runB> [--out <report.md>]

Options:
  --label <name>            Run label (e.g. cd66-perf-base, cd67-perf-w1, cd68-perf-w2)
  --duration <sec>          Clean timed display observation window in seconds (default: 15)
  --out <dir_or_file>       Output directory (default: UniXNU/out/nm-perf/<label>-<UTC>)
  --scene <name>            Scene tag recorded in meta.json (current|safari-120hz|desktop-drag)
  --microbench-iters <N>    Timed iterations per offscreen Metal microbenchmark (default: 20)
  --skip-microbench         Skip offscreen Metal microbenchmarks and capture live display window only
  --unlock-safari-120hz     Unlock 120 Hz page rendering in Safari's container plist (M2V_REFERENCE_BASELINE §6)
  --compare <A> <B>         Compare two previously captured run dirs or summary.json files (offline)
  --dry-run                 Print planned remote actions without connecting to the tablet
  -h, --help                Show this help text
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --label) LABEL="$2"; shift 2 ;;
    --duration) DURATION="$2"; shift 2 ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --scene) SCENE="$2"; shift 2 ;;
    --microbench-iters) MICRO_ITERS="$2"; shift 2 ;;
    --skip-microbench) SKIP_MICRO=1; shift ;;
    --unlock-safari-120hz) UNLOCK_SAFARI=1; shift ;;
    --compare) COMPARE_A="$2"; COMPARE_B="$3"; shift 3 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "run_nm_120hz_bench.sh: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -n "$COMPARE_A" ]]; then
  if [[ -n "$OUT_DIR" ]]; then
    exec python3 "$PARSER" --compare "$COMPARE_A" "$COMPARE_B" --out "$OUT_DIR"
  else
    exec python3 "$PARSER" --compare "$COMPARE_A" "$COMPARE_B"
  fi
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
if [[ -z "$OUT_DIR" ]]; then
  OUT_DIR="$UNIXNU_DIR/out/nm-perf/${LABEL}-${STAMP}"
fi

tssh() {
  python3 "$TABLET_SSH" "$@"
}

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[dry-run] tablet-ssh helper : $TABLET_SSH"
  echo "[dry-run] output directory  : $OUT_DIR"
  echo "[dry-run] label / scene     : $LABEL / $SCENE"
  echo "[dry-run] unlock Safari 120 : $UNLOCK_SAFARI"
  echo "[dry-run] microbench        : skip=$SKIP_MICRO iters=$MICRO_ITERS"
  echo "[dry-run] clean window (s)  : $DURATION"
  echo "[dry-run] remote steps:"
  [[ "$UNLOCK_SAFARI" -eq 1 ]] && echo "  1. Set SafariVersionForExperimentalFeatures + WebKitExperimentalPreferPageRenderingUpdatesNear60FPSEnabled=false in Safari container plist & refresh cfprefsd"
  [[ "$SKIP_MICRO" -eq 0 ]] && echo "  2. Stream nm_microbench.js via tablet-ssh.py stdin -> /usr/bin/osascript JXA offscreen Metal microbenchmarks (3048x2032x7 blur, 1280x720x64 blend, 3048x2032 Private vs Linear fillrate) -> microbench.json, then settle 2s"
  echo "  3. Single SSH invocation: capture t0 (kern.unixnu_disp_diag, ps, vm_stat) -> sleep $DURATION (zero IPC/SSH activity) -> capture t1 (kern.unixnu_disp_diag, kern.unixnu_p1disp01, ps, vm_stat, vm.swapusage)"
  echo "  4. Pull all capture files in one tar stream over tablet-ssh.py and run parse_nm_120hz.py --run-dir $OUT_DIR"
  exit 0
fi

mkdir -p "$OUT_DIR"

if [[ "$UNLOCK_SAFARI" -eq 1 ]]; then
  echo "== Unlocking Safari 120 Hz page updates in container plist =="
  tssh 'set -eu
    PLIST="$HOME/Library/Containers/com.apple.Safari/Data/Library/Preferences/com.apple.Safari.plist"
    mkdir -p "$(dirname "$PLIST")"
    SAFARI_VER="$(/usr/bin/defaults read /Applications/Safari.app/Contents/Info CFBundleShortVersionString)"
    /usr/bin/defaults write "$HOME/Library/Containers/com.apple.Safari/Data/Library/Preferences/com.apple.Safari" SafariVersionForExperimentalFeatures -string "$SAFARI_VER"
    /usr/bin/defaults write "$HOME/Library/Containers/com.apple.Safari/Data/Library/Preferences/com.apple.Safari" WebKitExperimentalPreferPageRenderingUpdatesNear60FPSEnabled -bool false
    /usr/bin/killall -u "$(/usr/bin/id -u)" cfprefsd 2>/dev/null || true
    /usr/bin/plutil -extract WebKitExperimentalPreferPageRenderingUpdatesNear60FPSEnabled raw -o - "$PLIST"
    /usr/bin/pmset -g | /usr/bin/grep -i lowpowermode || true
  ' | tee "$OUT_DIR/safari_120hz_unlock.txt"
fi

REMOTE_WORK="/private/tmp/nm-perf-${STAMP}"
cleanup_remote() {
  tssh "rm -rf '$REMOTE_WORK'" >/dev/null 2>&1 || true
}
trap cleanup_remote EXIT
tssh "mkdir -p '$REMOTE_WORK'"

if [[ "$SKIP_MICRO" -eq 0 ]]; then
  echo "== Running offscreen Metal/CoreImage microbenchmarks ($MICRO_ITERS iters) =="
  LOCAL_JS="$OUT_DIR/nm_microbench.js"
  cat >"$LOCAL_JS" <<'EOF_JS'
ObjC.import("Foundation");
ObjC.import("Metal");
ObjC.import("CoreImage");
ObjC.import("CoreGraphics");
ObjC.import("QuartzCore");

function stats(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  const pct = (q) => s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
  const mean = s.reduce((a, b) => a + b, 0) / (s.length || 1);
  return {
    n: s.length,
    p50_ms: +pct(0.50).toFixed(3),
    p95_ms: +pct(0.95).toFixed(3),
    p99_ms: +pct(0.99).toFixed(3),
    mean_ms: +mean.toFixed(3)
  };
}

function run(argv) {
  const iters = argv.length > 0 ? Math.max(3, parseInt(argv[0], 10)) : 20;
  const warmup = 3;
  const dev = $.MTLCreateSystemDefaultDevice();
  if (!dev || dev.isNil()) {
    throw new Error("MTLCreateSystemDefaultDevice returned nil");
  }
  const q = dev.performSelector("newCommandQueue");
  const ciCtx = $.CIContext.contextWithMTLDevice(dev);
  const cs = $.CGColorSpaceCreateDeviceRGB();

  function makeTex(w, h, storageMode) {
    const td = $.MTLTextureDescriptor.texture2DDescriptorWithPixelFormatWidthHeightMipmapped(80, w, h, false);
    td.usage = 5; // ShaderRead | RenderTarget
    td.storageMode = storageMode;
    return dev.performSelectorWithObject("newTextureWithDescriptor:", td);
  }

  // (1) 3048x2032 7-pass ping-pong Private texture Gaussian blur chain
  const rect3k = $.NSMakeRect(0, 0, 3048, 2032);
  const texBlurA = makeTex(3048, 2032, 2);
  const texBlurB = makeTex(3048, 2032, 2);
  const chk = $.CIFilter.filterWithName("CICheckerboardGenerator");
  chk.setValueForKey($.NSNumber.numberWithDouble(64.0), "inputWidth");
  const seed3k = chk.valueForKey("outputImage").imageByCroppingToRect(rect3k);
  {
    const cbInit = q.performSelector("commandBuffer");
    ciCtx.renderToMTLTextureCommandBufferBoundsColorSpace(seed3k, texBlurA, cbInit, rect3k, cs);
    cbInit.performSelector("commit");
    cbInit.performSelector("waitUntilCompleted");
  }
  const sigmas = [2.0, 4.0, 6.0, 8.0, 12.0, 16.0, 24.0];
  const blurTimes = [];
  for (let i = 0; i < warmup + iters; i++) {
    const t0 = $.CACurrentMediaTime();
    const cb = q.performSelector("commandBuffer");
    for (let p = 0; p < 7; p++) {
      const srcTex = (p % 2 === 0) ? texBlurA : texBlurB;
      const dstTex = (p % 2 === 0) ? texBlurB : texBlurA;
      const srcImg = $.CIImage.alloc.initWithMTLTextureOptions(srcTex, $()).imageByCroppingToRect(rect3k);
      const blurred = srcImg.imageByApplyingGaussianBlurWithSigma(sigmas[p]).imageByCroppingToRect(rect3k);
      ciCtx.renderToMTLTextureCommandBufferBoundsColorSpace(blurred, dstTex, cb, rect3k, cs);
    }
    cb.performSelector("commit");
    cb.performSelector("waitUntilCompleted");
    const dt = ($.CACurrentMediaTime() - t0) * 1000.0;
    if (i >= warmup) blurTimes.push(dt);
  }

  // (2) 1280x720 x 64-draw programmable overlay blend (framebuffer-fetch path)
  const rect720 = $.NSMakeRect(0, 0, 1280, 720);
  const tex720 = makeTex(1280, 720, 2);
  {
    const cbInit = q.performSelector("commandBuffer");
    ciCtx.renderToMTLTextureCommandBufferBoundsColorSpace(seed3k.imageByCroppingToRect(rect720), tex720, cbInit, rect720, cs);
    cbInit.performSelector("commit");
    cbInit.performSelector("waitUntilCompleted");
  }
  const bg720 = $.CIImage.alloc.initWithMTLTextureOptions(tex720, $()).imageByCroppingToRect(rect720);
  const blendGraphs = [];
  for (let d = 0; d < 64; d++) {
    const c = $.CIColor.colorWithRedGreenBlueAlpha(((d * 37) % 255) / 255.0, ((d * 73) % 255) / 255.0, ((d * 131) % 255) / 255.0, 0.25);
    const fg = $.CIImage.imageWithColor(c).imageByCroppingToRect(rect720);
    const f = $.CIFilter.filterWithName("CIOverlayBlendMode");
    f.setValueForKey(fg, "inputImage");
    f.setValueForKey(bg720, "inputBackgroundImage");
    blendGraphs.push(f.valueForKey("outputImage").imageByCroppingToRect(rect720));
  }
  const blendTimes = [];
  for (let i = 0; i < warmup + iters; i++) {
    const t0 = $.CACurrentMediaTime();
    const cb = q.performSelector("commandBuffer");
    for (let d = 0; d < 64; d++) {
      ciCtx.renderToMTLTextureCommandBufferBoundsColorSpace(blendGraphs[d], tex720, cb, rect720, cs);
    }
    cb.performSelector("commit");
    cb.performSelector("waitUntilCompleted");
    const dt = ($.CACurrentMediaTime() - t0) * 1000.0;
    if (i >= warmup) blendTimes.push(dt);
  }

  // (3) 3048x2032 Private (GMEM+UBWC) vs Shared (Linear SYSMEM) fillrate (8 full-frame passes per CB)
  const texPriv = makeTex(3048, 2032, 2);
  const texLin = makeTex(3048, 2032, 0);
  const fillPasses = 8;
  const pixelsPerIter = 3048.0 * 2032.0 * fillPasses;
  const fillImg = $.CIImage.imageWithColor($.CIColor.colorWithRedGreenBlueAlpha(0.2, 0.5, 0.8, 0.9)).imageByCroppingToRect(rect3k);
  function benchFill(tex) {
    const times = [];
    for (let i = 0; i < warmup + iters; i++) {
      const t0 = $.CACurrentMediaTime();
      const cb = q.performSelector("commandBuffer");
      for (let p = 0; p < fillPasses; p++) {
        ciCtx.renderToMTLTextureCommandBufferBoundsColorSpace(fillImg, tex, cb, rect3k, cs);
      }
      cb.performSelector("commit");
      cb.performSelector("waitUntilCompleted");
      const dt = ($.CACurrentMediaTime() - t0) * 1000.0;
      if (i >= warmup) times.push(dt);
    }
    const st = stats(times);
    st.gpix_per_s = st.p50_ms > 0 ? +((pixelsPerIter / 1e9) / (st.p50_ms / 1000.0)).toFixed(3) : 0.0;
    return st;
  }
  const privSt = benchFill(texPriv);
  const linSt = benchFill(texLin);
  const ratio = linSt.gpix_per_s > 0 ? +(privSt.gpix_per_s / linSt.gpix_per_s).toFixed(3) : 0.0;

  return JSON.stringify({
    device: ObjC.unwrap(dev.name),
    iters: iters,
    blur3k_7pass: stats(blurTimes),
    fbfetch_blend_720p_64: stats(blendTimes),
    fillrate_3k_private: privSt,
    fillrate_3k_linear: linSt,
    fillrate_private_vs_linear_x: ratio
  });
}
EOF_JS
  tssh "cat > '$REMOTE_WORK/nm_microbench.js' && /usr/bin/osascript -l JavaScript '$REMOTE_WORK/nm_microbench.js' '$MICRO_ITERS' > '$REMOTE_WORK/microbench.json' && /bin/sleep 2" < "$LOCAL_JS"
fi

echo "== Capturing clean ${DURATION}s live 120 Hz display & kernel telemetry window =="
tssh "set -eu
  W='$REMOTE_WORK'
  /usr/sbin/sysctl -n kern.bootsessionuuid > \"\$W/bootsessionuuid.txt\" 2>/dev/null || true
  /usr/sbin/sysctl -n kern.bootargs > \"\$W/bootargs.txt\" 2>/dev/null || true
  /usr/sbin/sysctl -n kern.unixnu_disp_diag > \"\$W/t0_disp_diag.txt\" 2>/dev/null || true
  /bin/ps -axo pid,pcpu,rss,time,comm > \"\$W/t0_ps.txt\"
  /usr/bin/vm_stat > \"\$W/t0_vm_stat.txt\"
  /bin/sleep '$DURATION'
  /usr/sbin/sysctl -n kern.unixnu_disp_diag > \"\$W/t1_disp_diag.txt\" 2>/dev/null || true
  /usr/sbin/sysctl -b kern.unixnu_p1disp01 > \"\$W/p1disp01.bin\" 2>/dev/null || true
  /bin/ps -axo pid,pcpu,rss,time,comm > \"\$W/t1_ps.txt\"
  /usr/bin/vm_stat > \"\$W/t1_vm_stat.txt\"
  /usr/sbin/sysctl vm.swapusage > \"\$W/swapusage.txt\" 2>/dev/null || true
"

tssh "/usr/bin/tar -cf - -C '$REMOTE_WORK' --exclude='nm_microbench.js' ." | /usr/bin/tar -xf - -C "$OUT_DIR"

BOOT_UUID="$(tr -d '\r\n' < "$OUT_DIR/bootsessionuuid.txt" 2>/dev/null || true)"
cat >"$OUT_DIR/meta.json" <<EOF_META
{
  "label": "$LABEL",
  "scene": "$SCENE",
  "duration_s": $DURATION,
  "wall_dt_s": $DURATION,
  "captured_utc": "$STAMP",
  "bootsessionuuid": "$BOOT_UUID"
}
EOF_META

python3 "$PARSER" --run-dir "$OUT_DIR"
