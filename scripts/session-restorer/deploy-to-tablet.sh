#!/bin/sh
# SPDX-License-Identifier: BSD-2-Clause-Patent
# Reversible Phase 1 installer / uninstaller for sheng-session-restorer.
#
# Usage:
#   scripts/session-restorer/deploy-to-tablet.sh --host <ssh-target> [-i <key>] [--known-hosts <file>]
#   scripts/session-restorer/deploy-to-tablet.sh --host <ssh-target> ... --status
#   scripts/session-restorer/deploy-to-tablet.sh --host <ssh-target> ... --uninstall
#
# Environment alternatives: TABLET_SSH, TABLET_SSH_KEY, TABLET_KNOWN_HOSTS, ARCH (default arm64e).
# Zero /System files are touched; --uninstall restores stock macOS TAL behavior.

set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
HOST=${TABLET_SSH:-}
SSH_KEY=${TABLET_SSH_KEY:-}
KNOWN_HOSTS=${TABLET_KNOWN_HOSTS:-}
ARCH=${ARCH:-arm64e}
ACTION="install"

while [ "$#" -gt 0 ]; do
    case "$1" in
        --host)
            shift
            [ "$#" -gt 0 ] || { echo "error: --host requires an argument" >&2; exit 2; }
            HOST="$1"
            ;;
        -i|--identity)
            shift
            [ "$#" -gt 0 ] || { echo "error: --identity requires an argument" >&2; exit 2; }
            SSH_KEY="$1"
            ;;
        --known-hosts)
            shift
            [ "$#" -gt 0 ] || { echo "error: --known-hosts requires an argument" >&2; exit 2; }
            KNOWN_HOSTS="$1"
            ;;
        --arch)
            shift
            [ "$#" -gt 0 ] || { echo "error: --arch requires an argument" >&2; exit 2; }
            ARCH="$1"
            ;;
        --uninstall)
            ACTION="uninstall"
            ;;
        --status)
            ACTION="status"
            ;;
        -h|--help)
            sed -n '1,14p' "$0"
            exit 0
            ;;
        *)
            echo "error: unknown option: $1" >&2
            exit 2
            ;;
    esac
    shift
done

if [ -z "$HOST" ]; then
    echo "error: specify --host <ssh-target> or set TABLET_SSH" >&2
    exit 2
fi

run_ssh() {
    set -- -o ConnectTimeout=8 -o BatchMode=yes
    if [ -n "$SSH_KEY" ]; then
        set -- "$@" -o IdentitiesOnly=yes -i "$SSH_KEY"
    fi
    if [ -n "$KNOWN_HOSTS" ]; then
        set -- "$@" -o "UserKnownHostsFile=$KNOWN_HOSTS"
    fi
    ssh "$@" "$HOST" "$REMOTE_CMD"
}

LABEL="org.unixnu.sheng-session-restorer"
REMOTE_BIN_REL="Library/Application Support/UniXNU/bin/sheng-session-restorer"
REMOTE_PLIST_REL="Library/LaunchAgents/${LABEL}.plist"
REMOTE_BACKUP_REL="Library/Application Support/UniXNU/tal-defaults-backup.txt"

if [ "$ACTION" = "status" ]; then
    REMOTE_CMD="
        if [ -x \"\$HOME/${REMOTE_BIN_REL}\" ]; then
            \"\$HOME/${REMOTE_BIN_REL}\" --status
        else
            echo 'sheng-session-restorer is not installed on target'
        fi
        echo '--- launchctl ---'
        launchctl print \"gui/\$(id -u)/${LABEL}\" 2>&1 | head -n 20 || true
        echo '--- TAL user defaults ---'
        printf 'TALBlockSavingAndLaunch='; defaults read com.apple.loginwindow TALBlockSavingAndLaunch 2>&1 || true
        printf 'TALLogoutSavesState='; defaults read com.apple.loginwindow TALLogoutSavesState 2>&1 || true
        echo '--- recent log ---'
        tail -n 40 /tmp/sheng-session-restore.log 2>/dev/null || echo '(no log yet)'
    "
    run_ssh
    exit 0
fi

if [ "$ACTION" = "uninstall" ]; then
    REMOTE_CMD="
        set -eu
        UID_NUM=\$(id -u)
        launchctl bootout \"gui/\${UID_NUM}/${LABEL}\" 2>/dev/null || true
        rm -f \"\$HOME/${REMOTE_PLIST_REL}\" \"\$HOME/${REMOTE_BIN_REL}\"

        # Restore stock macOS TAL user defaults
        defaults delete com.apple.loginwindow TALBlockSavingAndLaunch 2>/dev/null || true
        defaults delete com.apple.loginwindow TALLogoutSavesState 2>/dev/null || true
        if [ -f \"\$HOME/${REMOTE_BACKUP_REL}\" ]; then
            while IFS='=' read -r k v; do
                case \"\$k\" in
                    TALBlockSavingAndLaunch|TALLogoutSavesState)
                        if [ \"\$v\" = '1' ] || [ \"\$v\" = 'true' ]; then
                            defaults write com.apple.loginwindow \"\$k\" -bool true
                        elif [ \"\$v\" = '0' ] || [ \"\$v\" = 'false' ]; then
                            defaults write com.apple.loginwindow \"\$k\" -bool false
                        fi
                        ;;
                esac
            done < \"\$HOME/${REMOTE_BACKUP_REL}\"
            rm -f \"\$HOME/${REMOTE_BACKUP_REL}\"
        fi
        echo 'Uninstalled ${LABEL} and restored stock macOS TAL preferences.'
    "
    run_ssh
    exit 0
fi

# ACTION == install
TMPDIR_WORK=$(mktemp -d "${TMPDIR:-/tmp}/sheng-session-restorer-deploy.XXXXXX")
trap 'rm -rf "$TMPDIR_WORK"' EXIT

SDK=$(xcrun --sdk macosx --show-sdk-path)
BIN="$TMPDIR_WORK/sheng-session-restorer"
TARGET_TRIPLE="${ARCH}-apple-macos27.0"

echo "==> Building ${ARCH} binary (${TARGET_TRIPLE})..."
xcrun --sdk macosx clang \
    -target "$TARGET_TRIPLE" \
    -isysroot "$SDK" \
    -O2 \
    -fobjc-arc \
    -fstack-protector-strong \
    -Wall -Wextra -Werror \
    -Wl,-fatal_warnings \
    -Wl,-no_inits \
    -framework Foundation \
    -framework AppKit \
    -framework CoreGraphics \
    "$HERE/sheng-session-restorer.m" \
    -o "$BIN"

GOT_ARCH=$(lipo -archs "$BIN")
if [ "$GOT_ARCH" != "$ARCH" ]; then
    echo "error: expected ${ARCH} slice, got ${GOT_ARCH}" >&2
    exit 1
fi
if otool -l "$BIN" | grep -q "__mod_init_func"; then
    echo "error: binary unexpectedly contains __mod_init_func" >&2
    exit 1
fi

codesign --force --sign - --pagesize 4096 --identifier "$LABEL" "$BIN"
codesign --verify --strict "$BIN"

REMOTE_CMD='printf %s "$HOME"'
REMOTE_HOME=$(run_ssh)
REMOTE_BIN="${REMOTE_HOME}/${REMOTE_BIN_REL}"
PLIST_RENDERED="$TMPDIR_WORK/${LABEL}.plist"

python3 - "$HERE/${LABEL}.plist" "$PLIST_RENDERED" "$REMOTE_BIN" <<'PY'
import sys
src, dst, bin_path = sys.argv[1], sys.argv[2], sys.argv[3]
text = open(src, "r", encoding="utf-8").read().replace("__BINARY_PATH__", bin_path)
open(dst, "w", encoding="utf-8").write(text)
PY
plutil -lint "$PLIST_RENDERED"

echo "==> Uploading binary and LaunchAgent plist..."
REMOTE_CMD="mkdir -p \"\$HOME/Library/Application Support/UniXNU/bin\" \"\$HOME/Library/LaunchAgents\""
run_ssh

REMOTE_CMD="cat > \"\$HOME/${REMOTE_BIN_REL}.new\" && chmod 0755 \"\$HOME/${REMOTE_BIN_REL}.new\" && mv -f \"\$HOME/${REMOTE_BIN_REL}.new\" \"\$HOME/${REMOTE_BIN_REL}\""
run_ssh < "$BIN"

REMOTE_CMD="cat > \"\$HOME/${REMOTE_PLIST_REL}\""
run_ssh < "$PLIST_RENDERED"

echo "==> Activating LaunchAgent and switching TAL to ordered Phase 1 handoff..."
REMOTE_CMD="
    set -eu
    UID_NUM=\$(id -u)
    # Stop any prior instance first so its SIGTERM flush does not overwrite --capture-now
    launchctl bootout \"gui/\${UID_NUM}/${LABEL}\" 2>/dev/null || true

    # Verify binary runs cleanly and capture currently open GUI apps BEFORE changing TAL defaults
    \"\$HOME/${REMOTE_BIN_REL}\" --capture-now

    # Back up prior TAL user keys once before overriding
    if [ ! -f \"\$HOME/${REMOTE_BACKUP_REL}\" ]; then
        {
            v1=\$(defaults read com.apple.loginwindow TALBlockSavingAndLaunch 2>/dev/null || echo '__UNSET__')
            v2=\$(defaults read com.apple.loginwindow TALLogoutSavesState 2>/dev/null || echo '__UNSET__')
            printf 'TALBlockSavingAndLaunch=%s\n' \"\$v1\"
            printf 'TALLogoutSavesState=%s\n' \"\$v2\"
        } > \"\$HOME/${REMOTE_BACKUP_REL}\"
    fi

    # Disable concurrent native loginwindow TAL relaunch (keeps per-app saved window state intact)
    defaults write com.apple.loginwindow TALBlockSavingAndLaunch -bool true
    defaults write com.apple.loginwindow TALLogoutSavesState -bool false

    launchctl bootstrap \"gui/\${UID_NUM}\" \"\$HOME/${REMOTE_PLIST_REL}\"

    # Wait briefly for agent startup log and print live status
    sleep 1
    \"\$HOME/${REMOTE_BIN_REL}\" --status
    echo '--- initial log ---'
    tail -n 20 /tmp/sheng-session-restore.log 2>/dev/null || true
"
run_ssh
echo "==> Done. Reboot tablet to verify Wallpaper-first + 1->2->3 ordered restore."
