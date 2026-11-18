#!/bin/sh
# Turn /Library/Apple on the running tablet from one link into a real directory, so that PackageKit
# can create its install sandbox there.
#
# The macOS Data seed (UniXNU scripts/make-macos-data-seed.py, READONLY) replaces Library/Apple with
# one link to /System/Library/Templates/Data/Library/Apple on the sealed, read-only system volume.
# For Apple-signed packages system_installd keeps its sandboxes in
# /Library/Apple/System/Library/InstallerSandboxes. It cannot write there, falls back to the root of
# the destination volume, which is read-only as well, and ends every such install with
# PKInstallErrorDomain code 100, "Authorization is required to install the packages."
#
# After this script /Library/Apple, System and System/Library are real directories on the Data
# volume. InstallerSandboxes and Receipts, the two directories the installer writes, are real too.
# Every other entry stays one link to its template directory, so signed bundles stay whole.
# The old link is kept as /Library/Apple.template-link. To undo:
#     cd /Library && mv Apple Apple.real && mv Apple.template-link Apple
#
# Run it as root on the tablet. HANDOFF.md has the command line: it passes this whole file to sh -c
# between single quotes, so the file must not contain a single quote, not even in a comment.
# FIX_LIBRARY_APPLE_ROOT points the script at a copy of the tree, for a rehearsal on the Mac.
set -eu
umask 022
root=${FIX_LIBRARY_APPLE_ROOT:-}
template=$root/System/Library/Templates/Data/Library/Apple
library=$root/Library
new=$library/Apple.new

[ -L "$library/Apple" ] || { echo "$library/Apple is not a link: nothing to do"; exit 1; }
[ -d "$template/System/Library" ] || { echo "no template at $template"; exit 1; }
[ ! -e "$library/Apple.template-link" ] || { echo "$library/Apple.template-link exists already"; exit 1; }

rm -rf "$new"
mkdir -p "$new/System/Library"
for entry in "$template"/*; do
    name=$(basename "$entry")
    [ "$name" = System ] || ln -s "$entry" "$new/$name"
done
for entry in "$template"/System/*; do
    name=$(basename "$entry")
    [ "$name" = Library ] || ln -s "$entry" "$new/System/$name"
done
for entry in "$template"/System/Library/*; do
    name=$(basename "$entry")
    case $name in
    InstallerSandboxes|Receipts)
        mkdir "$new/System/Library/$name"
        for item in "$entry"/*; do
            if [ -e "$item" ]; then ln -s "$item" "$new/System/Library/$name/$(basename "$item")"; fi
        done
        ;;
    *)
        ln -s "$entry" "$new/System/Library/$name"
        ;;
    esac
done
[ -d "$new/System/Library/InstallerSandboxes" ] || mkdir "$new/System/Library/InstallerSandboxes"
[ -d "$new/System/Library/Receipts" ] || mkdir "$new/System/Library/Receipts"

mv "$library/Apple" "$library/Apple.template-link"
mv "$new" "$library/Apple"
echo "converted $library/Apple:"
ls -la "$library/Apple" "$library/Apple/System/Library"
