#!/usr/bin/env bash
# Report whether this Mac has what the sheng macOS build needs: host tools,
# the four checkouts, and the local inputs that are not in git. Reads only.
# Exits 1 when something required is missing.
#
# The tool list follows UniXNU/docs/guide/requirements.md and the brew line of
# UniXNU-sheng/.github/workflows/macos-lab.yml.
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BREW=${HOMEBREW_PREFIX:-/opt/homebrew}
failed=0

ok()   { printf '  ok       %s\n' "$*"; }
miss() { printf '  MISSING  %s\n' "$*"; failed=1; }
note() { printf '  note     %s\n' "$*"; }

echo "Host tools"
for tool in git make python3 xcodebuild cmake ninja unifdef dtc fdtget fdtput \
            mcopy fastboot glslangValidator glslc ipsw aea compression_tool \
            rustup cargo; do
  if path=$(command -v "$tool" 2>/dev/null); then ok "$tool ($path)"; else miss "$tool"; fi
done

# Keg-only formulae: the build driver looks in the Homebrew prefix itself.
for keg in llvm/bin/clang lld/bin/ld.lld bison/bin/bison; do
  if [ -x "$BREW/opt/$keg" ]; then ok "$BREW/opt/$keg"; else miss "$BREW/opt/$keg"; fi
done
for formula in pkgconf spirv-tools openssl@3 zstd; do
  if [ -d "$BREW/opt/$formula" ]; then ok "brew $formula"; else miss "brew $formula"; fi
done

if python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
  ok "$(python3 --version 2>&1) (3.11 or newer)"
else
  miss "Python 3.11 or newer"
fi

if rustup toolchain list 2>/dev/null | grep -q '^1\.98\.0'; then
  if rustup +1.98.0 component list --installed 2>/dev/null | grep -q '^rust-src'; then
    ok "Rust 1.98.0 with rust-src"
  else
    miss "rust-src for Rust 1.98.0"
  fi
else
  miss "Rust 1.98.0 (rustup toolchain install 1.98.0 --profile minimal --component rust-src)"
fi

if sdk=$(xcrun --sdk iphoneos --show-sdk-version 2>/dev/null); then
  ok "$(xcodebuild -version 2>/dev/null | head -1), iPhoneOS SDK $sdk"
else
  miss "Xcode with the iPhoneOS SDK"
fi

# Optional: the sheng lab builds the COFF firmware with LLVM and LLD 22
# (UniXNU/docs/porting/uefi-firmware.md, clang_bin in unixnu.local.toml).
if [ -d "$BREW/opt/llvm@22" ] && [ -d "$BREW/opt/lld@22" ]; then
  ok "llvm@22 and lld@22 (optional firmware toolchain)"
else
  note "llvm@22 / lld@22 not installed (optional; the firmware builds with the default LLVM)"
fi

echo
echo "Checkouts"
for entry in "UniXNU|main" "UniXNU-sheng|main" "UniXNU-sm8550-common|main" "uefi-sheng|sheng"; do
  name=${entry%%|*}
  branch=${entry##*|}
  dir="$ROOT/$name"
  if [ ! -d "$dir/.git" ]; then
    miss "$name (run scripts/bootstrap.sh)"
    continue
  fi
  head=$(git -C "$dir" symbolic-ref --quiet --short HEAD || echo detached)
  counts=$(git -C "$dir" rev-list --left-right --count "HEAD...upstream/$branch" 2>/dev/null | tr '\t' '/')
  dirty=$(git -C "$dir" status --porcelain --ignore-submodules=dirty | wc -l | tr -d ' ')
  uninit=$(git -C "$dir" submodule status 2>/dev/null | grep -c '^-')
  ok "$name on $head at $(git -C "$dir" rev-parse --short HEAD), ahead/behind upstream/$branch $counts, $dirty changed paths, $uninit submodules not initialized"
done

echo
echo "Local inputs (not in git)"
config="$ROOT/UniXNU/unixnu.local.toml"
if [ -f "$config" ]; then
  ok "UniXNU/unixnu.local.toml"
  # Print the output root and whether a platform seed is set, never its value.
  if summary=$(python3 - "$config" <<'PY'
import pathlib, sys, tomllib
path = pathlib.Path(sys.argv[1])
build = tomllib.loads(path.read_text()).get('build', {})
out = pathlib.Path(build.get('out', 'out'))
out = out if out.is_absolute() else path.parent / out
print(out)
print('set' if build.get('unique_chip_id') else 'unset')
PY
  ); then
    out=$(printf '%s\n' "$summary" | sed -n 1p)
    seed=$(printf '%s\n' "$summary" | sed -n 2p)
    if [ -d "$out" ]; then
      ok "output root $out"
    else
      miss "output root $out (hdiutil attach /Volumes/12873/UniXNU-build.sparsebundle)"
    fi
    if [ "$seed" = set ]; then ok "unique_chip_id is set"; else miss "unique_chip_id in unixnu.local.toml"; fi
  else
    miss "UniXNU/unixnu.local.toml does not parse"
  fi
else
  miss "UniXNU/unixnu.local.toml (copy from the archive's local-settings/)"
fi

sheng="$ROOT/UniXNU-sheng"
for file in amss.bin m3.bin board-2.bin; do
  if [ -f "$sheng/firmware/wcn7850/$file" ]; then ok "firmware/wcn7850/$file"; else miss "UniXNU-sheng/firmware/wcn7850/$file"; fi
done
if [ -d "$sheng/.cache/firmware" ]; then
  ok "UniXNU-sheng/.cache/firmware ($(find "$sheng/.cache/firmware" -type f | wc -l | tr -d ' ') files)"
else
  miss "UniXNU-sheng/.cache/firmware"
fi

# The tablet's system disk was built against root policies generated on this
# Mac. They replace the tracked ones in the working tree and are never committed.
policies=scripts/policies/macos-27.3-26C5035r
changed=$(git -C "$sheng" status --porcelain -- "$policies" 2>/dev/null | wc -l | tr -d ' ')
if [ "$changed" -gt 0 ]; then
  ok "local root policies in place ($changed files differ from the commit; do not commit them)"
else
  note "root policies are upstream's: a kernel built now does not match the system disk on the tablet"
fi

if [ -f "$ROOT/uefi-sheng/Binaries/sheng/manifest.json" ]; then
  ok "uefi-sheng/Binaries/sheng"
else
  miss "uefi-sheng/Binaries/sheng (copy from the archive's build-inputs/uefi-sheng-Binaries-sheng/)"
fi

echo
if [ "$failed" -eq 0 ]; then echo "Environment is complete."; else echo "Something is missing, see above."; fi
exit "$failed"
