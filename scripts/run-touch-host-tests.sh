#!/bin/sh
# Run UniXNU-sheng's scripts/check-touch-host.py from the checkouts. The script expects the assembled build tree's layout:
# drivers/QcomGeniSpi (core repository), drivers/ShengNovatekTouch and kits/sheng (the device repository's package/). This builds that
# layout from symbolic links in a temporary directory and runs the script there. Arguments pass through to the script.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
tree=$(mktemp -d "${TMPDIR:-/tmp}/touch-host.XXXXXX")
trap 'rm -rf "$tree"' EXIT
mkdir -p "$tree/scripts" "$tree/drivers" "$tree/kits" "$tree/.cache"
cp "$here/UniXNU-sheng/scripts/check-touch-host.py" "$tree/scripts/"
ln -s "$here/UniXNU/drivers/QcomGeniSpi" "$tree/drivers/QcomGeniSpi"
ln -s "$here/UniXNU-sheng/drivers/ShengNovatekTouch" "$tree/drivers/ShengNovatekTouch"
ln -s "$here/UniXNU-sheng/package" "$tree/kits/sheng"
[ -d "$here/UniXNU-sheng/.cache/firmware" ] && ln -s "$here/UniXNU-sheng/.cache/firmware" "$tree/.cache/firmware"
python3 "$tree/scripts/check-touch-host.py" "$@"
