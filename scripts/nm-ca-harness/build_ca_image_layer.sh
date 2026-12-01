#!/bin/sh
# Build ca_image_layer and ad-hoc sign it with 4 KiB code pages (needed on the tablet).
#   ARCH=arm64e (default; runs on the tablet and on Apple silicon Macs)
# Output: scripts/nm-ca-harness/out/ca_image_layer (git-ignored build product).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ARCH=${ARCH:-arm64e}
OUT="$HERE/out"
mkdir -p "$OUT"
clang -fobjc-arc -O2 -Wall -Wextra -Werror -arch "$ARCH" -mmacosx-version-min=15.0 \
  -framework Foundation -framework Metal -framework QuartzCore -framework ImageIO -framework CoreGraphics \
  "$HERE/ca_image_layer.m" -o "$OUT/ca_image_layer"
codesign --force --sign - --pagesize 4096 --identifier org.unixnu.caimagelayer "$OUT/ca_image_layer"
echo "built $OUT/ca_image_layer ($ARCH)"
