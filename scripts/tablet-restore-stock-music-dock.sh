#!/bin/sh
# Ensure official Google Chrome (with built-in arm64 Widevine L3 CDM) is installed
# for the background Music sidecar, and restore stock /System/Applications/Music.app
# in the Dock (keeping ~/Applications/Apple Music.app as Option 1 fallback).

set -eu

CHROME_APP="/Applications/Google Chrome.app"
CHROME_BIN="$CHROME_APP/Contents/MacOS/Google Chrome"
DMG_URL="https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg"
WORK_DMG="/tmp/googlechrome-install.dmg"
MOUNT_DIR="/tmp/googlechrome-mnt"

if [ ! -x "$CHROME_BIN" ]; then
    echo "[1/2] Installing official Google Chrome for Widevine L3 sidecar..."
    curl -fL -C - --retry 8 --retry-delay 2 --speed-time 10 --speed-limit 10240 -o "$WORK_DMG" "$DMG_URL"
    rm -rf "$MOUNT_DIR"
    mkdir -p "$MOUNT_DIR"
    if ! hdiutil attach "$WORK_DMG" -mountpoint "$MOUNT_DIR" -nobrowse -quiet; then
        echo "Cached DMG incomplete or corrupt, re-downloading fresh..."
        rm -f "$WORK_DMG"
        curl -fL --retry 8 --retry-delay 2 --speed-time 10 --speed-limit 10240 -o "$WORK_DMG" "$DMG_URL"
        hdiutil attach "$WORK_DMG" -mountpoint "$MOUNT_DIR" -nobrowse -quiet
    fi
    rm -rf "$CHROME_APP"
    cp -R "$MOUNT_DIR/Google Chrome.app" "/Applications/"
    hdiutil detach "$MOUNT_DIR" -quiet || hdiutil detach "$MOUNT_DIR" -force -quiet
    rm -rf "$WORK_DMG" "$MOUNT_DIR"
    xattr -dr com.apple.quarantine "$CHROME_APP" 2>/dev/null || true
fi

WIDEVINE_DYLIB=$(find "$CHROME_APP/Contents/Frameworks" -name "libwidevinecdm.dylib" -path "*mac_arm64*" | head -n 1)
if [ -z "$WIDEVINE_DYLIB" ]; then
    echo "ERROR: arm64 libwidevinecdm.dylib not found inside Google Chrome.app" >&2
    exit 1
fi

echo "[2/2] Restoring stock /System/Applications/Music.app in Dock..."
python3 - <<'PY'
import os, plistlib, subprocess, tempfile

dock_plist = os.path.expanduser("~/Library/Preferences/com.apple.dock.plist")
raw_export = subprocess.run(["defaults", "export", "com.apple.dock", "-"], capture_output=True)
if raw_export.returncode == 0 and raw_export.stdout:
    dock = plistlib.loads(raw_export.stdout)
else:
    with open(dock_plist, "rb") as f:
        dock = plistlib.load(f)

apps = dock.get("persistent-apps", [])
stock_tile = {
    "bundle-identifier": "com.apple.Music",
    "dock-extra": False,
    "file-data": {
        "_CFURLString": "file:///System/Applications/Music.app/",
        "_CFURLStringType": 15,
    },
    "file-label": "Music",
    "file-type": 41,
}

replaced = False
for item in apps:
    td = item.get("tile-data", {})
    b_id = td.get("bundle-identifier", "")
    url = td.get("file-data", {}).get("_CFURLString", "")
    label = td.get("file-label", "")
    if (
        b_id in ("com.apple.Music", "org.unixnu.apple-music-webapp")
        or "/System/Applications/Music.app" in url
        or (b_id.startswith("com.google.Chrome.app.") and label in ("Music", "Apple Music"))
    ):
        item["tile-data"] = stock_tile
        replaced = True
        break

if not replaced:
    apps.append({"tile-data": stock_tile, "tile-type": "file-tile"})

dock["persistent-apps"] = apps
with tempfile.NamedTemporaryFile(suffix=".plist", delete=False) as tf:
    plistlib.dump(dock, tf, fmt=plistlib.FMT_BINARY)
    tmp_path = tf.name
try:
    if subprocess.run(["defaults", "import", "com.apple.dock", tmp_path]).returncode != 0:
        with open(dock_plist, "wb") as f:
            plistlib.dump(dock, f, fmt=plistlib.FMT_BINARY)
finally:
    if os.path.exists(tmp_path):
        os.unlink(tmp_path)
print(f"Dock restored to /System/Applications/Music.app (replaced={replaced})")
PY

killall Dock 2>/dev/null || true
echo "DONE: Stock Music.app is pinned in Dock; fallback WebApp remains in ~/Applications if needed."
