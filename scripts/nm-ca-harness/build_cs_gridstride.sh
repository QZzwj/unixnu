#!/bin/sh
# Build cs_gridstride and ad-hoc sign it with 4 KiB code pages (needed on the tablet).
# Output: scripts/nm-ca-harness/out/cs_gridstride (git-ignored build product).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ARCH=${ARCH:-arm64e}
mkdir -p "$HERE/out"
clang -fobjc-arc -O2 -Wall -Wextra -Werror -arch "$ARCH" -mmacosx-version-min=15.0 \
  -framework Foundation -framework Metal \
  "$HERE/cs_gridstride.m" -o "$HERE/out/cs_gridstride"
codesign --force --sign - --pagesize 4096 --identifier org.unixnu.csgridstride "$HERE/out/cs_gridstride"
echo "built $HERE/out/cs_gridstride ($ARCH)"
