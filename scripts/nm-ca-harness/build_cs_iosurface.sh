#!/bin/sh
# Build cs_iosurface and ad-hoc sign it with 4 KiB code pages (needed on the tablet).
# Output: scripts/nm-ca-harness/out/cs_iosurface (git-ignored build product).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ARCH=${ARCH:-arm64e}
mkdir -p "$HERE/out"
clang -fobjc-arc -O2 -Wall -Wextra -Werror -arch "$ARCH" -mmacosx-version-min=15.0 \
  -framework Foundation -framework Metal -framework IOSurface \
  "$HERE/cs_iosurface.m" -o "$HERE/out/cs_iosurface"
codesign --force --sign - --pagesize 4096 --identifier org.unixnu.csiosurface "$HERE/out/cs_iosurface"
echo "built $HERE/out/cs_iosurface ($ARCH)"
