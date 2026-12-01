#!/bin/sh
# Build the host replay tool for driver emit-failure dumps against the workspace NativeMetal tree.
# Output: scripts/nm-diag/out/replay_emit_dump (git-ignored build product).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
NM=${NATIVE_METAL_DIR:-$HERE/../../NativeMetal}
P=$NM/cpp/pm4-a740
mkdir -p "$HERE/out"
c++ -std=c++20 -O1 -g -Wall -Wextra -Wno-missing-field-initializers \
  -I"$NM/schema/include" -I"$P/include" -I"$P/third_party/mesa-registers/generated" \
  "$P/src/ib_writer.cpp" "$P/src/emitter.cpp" "$P/src/sysmem_3d.cpp" "$P/src/gmem_a740.cpp" \
  "$P/src/ubwc_a740.cpp" "$P/src/descriptors_a740.cpp" "$HERE/replay_emit_dump.cpp" \
  -o "$HERE/out/replay_emit_dump"
echo "built $HERE/out/replay_emit_dump"
