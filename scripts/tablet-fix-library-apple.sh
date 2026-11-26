#!/bin/sh
# Turn /Library/Apple on the tablet from one link into a full copy of its template, so that PackageKit can install
# Apple-signed packages (Command Line Tools, XProtect and the other configuration data).
#
# The macOS Data seed (UniXNU scripts/make-macos-data-seed.py, READONLY) replaces Library/Apple with one link to
# /System/Library/Templates/Data/Library/Apple on the sealed, read-only system volume. For Apple-signed packages
# system_installd keeps its install sandboxes in /Library/Apple/System/Library/InstallerSandboxes and their receipts in
# /Library/Apple/System/Library/Receipts. It cannot write there, falls back to the root of the destination volume, which
# is read-only as well, and ends every such install with PKInstallErrorDomain code 100, "Authorization is required to
# install the packages." (docs/issues/2026-11-26-command-line-tools-install.md).
#
# SIP protects the path /Library/Apple itself (rootless.conf): in a normal boot even root may not rename it. On
# 2026-11-25 20:55 the earlier version of this script was refused with
#     System Policy: mv(3741) deny(1) file-write-unlink /Library/Apple
# So it runs only in a maintenance boot whose payload has lp-sip0 = 2 in /chosen/asmb (CSR_ALLOW_UNRESTRICTED_FS:
# make-payload-variant.py --sip0 2), and refuses while csrutil reports the filesystem protection on.
#
# The copy is whole (the template is 53 MB), as on a Mac, where the installer copies this template: the signed bundles
# stay whole without links (UniXNU eed4b37), and CoreServices is writable for the XProtect updates. ditto keeps owners,
# modes, extended attributes and, with the filesystem protection off, the restricted flags.
#
# The old link is kept as /Library/Apple.template-link. To undo, again in a maintenance boot:
#     cd /Library && mv Apple Apple.copy && mv Apple.template-link Apple
#
# Run it as root on the tablet. HANDOFF.md has the command line: it passes this whole file to sh -c between single
# quotes, so the file must not contain a single quote, not even in a comment.
# FIX_LIBRARY_APPLE_ROOT points the script at a copy of the tree and FIX_LIBRARY_APPLE_CSRUTIL at a stand-in for
# csrutil, for the host tests (scripts/tests/test_tablet_fix_library_apple.py).
set -eu
umask 022
root=${FIX_LIBRARY_APPLE_ROOT:-}
csrutil=${FIX_LIBRARY_APPLE_CSRUTIL:-/usr/bin/csrutil}
template=$root/System/Library/Templates/Data/Library/Apple
library=$root/Library
copy=$library/Apple.copy

refuse() { echo "$*"; exit 1; }

[ -L "$library/Apple" ] || refuse "$library/Apple is not a link: nothing to do"
[ -d "$template/System/Library" ] || refuse "no template at $template"
if [ -e "$library/Apple.template-link" ] || [ -L "$library/Apple.template-link" ]; then
    refuse "$library/Apple.template-link exists already"
fi
"$csrutil" status | grep -q "Filesystem Protections: disabled" ||
    refuse "SIP protects the filesystem: boot the maintenance image (lp-sip0=2, make-payload-variant.py --sip0 2) first"

# Apple.new is what the earlier version left when SIP refused its rename; Apple.copy what an interrupted run left.
rm -rf "$library/Apple.new" "$copy"
ditto "$template" "$copy"
expected=$(find "$template" | wc -l)
copied=$(find "$copy" | wc -l)
if [ "$copied" -ne "$expected" ]; then
    rm -rf "$copy"
    refuse "incomplete copy: $copied entries for $expected in the template; nothing renamed"
fi
restricted=$(find "$template" -flags +restricted | wc -l)
kept=$(find "$copy" -flags +restricted | wc -l)
if [ "$kept" -ne "$restricted" ]; then
    echo "note: $kept of $restricted restricted entries kept the flag; the installer does not need it"
fi

mv "$library/Apple" "$library/Apple.template-link"
mv "$copy" "$library/Apple"
echo "converted $library/Apple ($copied entries):"
ls -ldO "$library/Apple" "$library/Apple.template-link" "$library/Apple/System/Library/InstallerSandboxes"
