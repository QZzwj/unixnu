#!/bin/sh
# Install official Google Chrome (with built-in arm64 Widevine L3 CDM) on the tablet,
# build/configure a standalone Apple Music WebApp bundle with the stock Music icon,
# and replace the stock /System/Applications/Music.app entry in the Dock in place.

set -eu

CHROME_APP="/Applications/Google Chrome.app"
CHROME_BIN="$CHROME_APP/Contents/MacOS/Google Chrome"
DMG_URL="https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg"
WORK_DMG="/tmp/googlechrome-install.dmg"
MOUNT_DIR="/tmp/googlechrome-mnt"
STANDALONE_APP="$HOME/Applications/Apple Music.app"
DATA_DIR="$HOME/Library/Application Support/AppleMusicWebApp"

echo "[1/4] Checking Google Chrome installation..."
if [ ! -x "$CHROME_BIN" ]; then
    echo "Downloading official Google Chrome DMG (resumable)..."
    curl -fL -C - --retry 8 --retry-delay 2 --speed-time 10 --speed-limit 10240 -o "$WORK_DMG" "$DMG_URL"
    rm -rf "$MOUNT_DIR"
    mkdir -p "$MOUNT_DIR"
    if ! hdiutil attach "$WORK_DMG" -mountpoint "$MOUNT_DIR" -nobrowse -quiet; then
        echo "Cached DMG incomplete or corrupt, re-downloading fresh..."
        rm -f "$WORK_DMG"
        curl -fL --retry 8 --retry-delay 2 --speed-time 10 --speed-limit 10240 -o "$WORK_DMG" "$DMG_URL"
        hdiutil attach "$WORK_DMG" -mountpoint "$MOUNT_DIR" -nobrowse -quiet
    fi
    echo "Copying Google Chrome.app to /Applications..."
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
echo "Verified Google Chrome + arm64 Widevine L3 CDM: $WIDEVINE_DYLIB"

echo "[2/4] Quitting stock /System/Applications/Music.app if running..."
osascript -e 'tell application id "com.apple.Music" to quit' 2>/dev/null || killall Music 2>/dev/null || true

find_chrome_pwa() {
    for candidate in \
        "$HOME/Applications/Chrome Apps.localized/Apple Music.app" \
        "$HOME/Applications/Chrome Apps.localized/Music.app"
    do
        if [ -d "$candidate" ]; then
            echo "$candidate"
            return 0
        fi
    done
    if [ -d "$HOME/Applications/Chrome Apps.localized" ]; then
        found=$(grep -rl "music.apple.com" "$HOME/Applications/Chrome Apps.localized"/*.app/Contents/Info.plist 2>/dev/null | head -n 1 || true)
        if [ -n "$found" ]; then
            dirname "$(dirname "$found")"
            return 0
        fi
    fi
    return 1
}

build_standalone_app() {
    mkdir -p "$HOME/Applications" "$DATA_DIR"
    rm -rf "$STANDALONE_APP"
    mkdir -p "$STANDALONE_APP/Contents/MacOS" "$STANDALONE_APP/Contents/Resources"

    cat > "$STANDALONE_APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>en</string>
    <key>CFBundleDisplayName</key>
    <string>Music</string>
    <key>CFBundleExecutable</key>
    <string>AppleMusicLauncher</string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>CFBundleIconName</key>
    <string>AppIcon</string>
    <key>CFBundleIdentifier</key>
    <string>org.unixnu.apple-music-webapp</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>Music</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>1.0</string>
    <key>CFBundleVersion</key>
    <string>1</string>
    <key>LSMinimumSystemVersion</key>
    <string>14.0</string>
    <key>LSUIElement</key>
    <true/>
    <key>NSHighResolutionCapable</key>
    <true/>
</dict>
</plist>
PLIST

    cat > "$STANDALONE_APP/Contents/MacOS/AppleMusicLauncher" <<'LAUNCHER'
#!/bin/sh
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
DATA_DIR="$HOME/Library/Application Support/AppleMusicWebApp"
APP_URL="${APPLE_MUSIC_WEB_URL:-https://beta.music.apple.com/}"
for pwa in \
    "$HOME/Applications/Chrome Apps.localized/Apple Music.app" \
    "$HOME/Applications/Chrome Apps.localized/Music.app"
do
    if [ -d "$pwa" ]; then
        exec /usr/bin/open -a "$pwa" --args --ignore-gpu-blocklist --use-angle=metal
    fi
done
mkdir -p "$DATA_DIR"
nohup "$CHROME_BIN" \
    --user-data-dir="$DATA_DIR" \
    --app="$APP_URL" \
    --ignore-gpu-blocklist \
    --use-angle=metal \
    --enable-gpu-rasterization \
    --no-first-run \
    --no-default-browser-check \
    --window-size=1280,820 \
    >/dev/null 2>&1 &
exit 0
LAUNCHER
    chmod 755 "$STANDALONE_APP/Contents/MacOS/AppleMusicLauncher"

    if [ -f "/System/Applications/Music.app/Contents/Resources/AppIcon.icns" ]; then
        cp -f "/System/Applications/Music.app/Contents/Resources/AppIcon.icns" "$STANDALONE_APP/Contents/Resources/AppIcon.icns"
    fi
    if [ -f "/System/Applications/Music.app/Contents/Resources/Assets.car" ]; then
        cp -f "/System/Applications/Music.app/Contents/Resources/Assets.car" "$STANDALONE_APP/Contents/Resources/Assets.car"
    fi
    codesign --force --sign - --pagesize 4096 "$STANDALONE_APP" >&2 2>/dev/null || codesign --force --sign - "$STANDALONE_APP" >&2 2>/dev/null || true
    echo "$STANDALONE_APP"
}

echo "[3/4] Setting up standalone Apple Music app & replacing Dock entry..."
if TARGET_APP=$(find_chrome_pwa); then
    echo "Found native Chrome PWA shim: $TARGET_APP"
    if [ -f "/System/Applications/Music.app/Contents/Resources/AppIcon.icns" ]; then
        cp -f "/System/Applications/Music.app/Contents/Resources/AppIcon.icns" "$TARGET_APP/Contents/Resources/app.icns"
        touch "$TARGET_APP"
    fi
else
    TARGET_APP=$(build_standalone_app)
    echo "Built standalone Apple Music launcher: $TARGET_APP"
fi

/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$TARGET_APP" 2>/dev/null || true

TARGET_PATH="$TARGET_APP" python3 - <<'PY'
import os, plistlib, subprocess, tempfile, urllib.parse

pwa_path = os.path.abspath(os.environ["TARGET_PATH"])
pwa_url = "file://" + urllib.parse.quote(pwa_path.rstrip("/")) + "/"

info_plist = os.path.join(pwa_path, "Contents", "Info.plist")
bundle_id = "org.unixnu.apple-music-webapp"
if os.path.isfile(info_plist):
    with open(info_plist, "rb") as f:
        info = plistlib.load(f)
    bundle_id = info.get("CFBundleIdentifier", bundle_id)

dock_plist = os.path.expanduser("~/Library/Preferences/com.apple.dock.plist")
raw_export = subprocess.run(["defaults", "export", "com.apple.dock", "-"], capture_output=True)
if raw_export.returncode == 0 and raw_export.stdout:
    dock = plistlib.loads(raw_export.stdout)
else:
    with open(dock_plist, "rb") as f:
        dock = plistlib.load(f)

apps = dock.get("persistent-apps", [])
replaced = False
new_tile_data = {
    "bundle-identifier": bundle_id,
    "dock-extra": False,
    "file-data": {
        "_CFURLString": pwa_url,
        "_CFURLStringType": 15,
    },
    "file-label": "Music",
    "file-type": 41,
}

for item in apps:
    td = item.get("tile-data", {})
    b_id = td.get("bundle-identifier", "")
    url = td.get("file-data", {}).get("_CFURLString", "")
    label = td.get("file-label", "")
    if b_id in ("com.apple.Music", "org.unixnu.apple-music-webapp") or "/System/Applications/Music.app" in url or (b_id.startswith("com.google.Chrome.app.") and label in ("Music", "Apple Music")):
        item["tile-data"] = new_tile_data
        replaced = True
        break

if not replaced:
    apps.append({"tile-data": new_tile_data, "tile-type": "file-tile"})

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
print(f"Dock updated: replaced={replaced}, bundle_id={bundle_id}, url={pwa_url}")
PY

killall Dock 2>/dev/null || true
sleep 2
echo "[4/4] Launching standalone Apple Music window..."
open -a "$TARGET_APP"
echo "DONE: Apple Music WebApp is ready and launched."
