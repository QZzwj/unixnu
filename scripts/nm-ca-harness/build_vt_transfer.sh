#!/bin/sh
# Build vt_transfer and ad-hoc sign it with 4 KiB code pages (needed on the tablet).
# Output: scripts/nm-ca-harness/out/vt_transfer (git-ignored build product).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ARCH=${ARCH:-arm64e}
mkdir -p "$HERE/out"
clang -fobjc-arc -O2 -Wall -Wextra -Werror -arch "$ARCH" -mmacosx-version-min=15.0 \
  -framework Foundation -framework CoreVideo -framework VideoToolbox \
  "$HERE/vt_transfer.m" -o "$HERE/out/vt_transfer"
codesign --force --sign - --pagesize 4096 --identifier org.unixnu.vttransfer "$HERE/out/vt_transfer"
echo "built $HERE/out/vt_transfer ($ARCH)"
