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
# make-payload-variant.py --sip0 2), and refuses unless the kernel answers csr_check(CSR_ALLOW_UNRESTRICTED_FS) with 0.
# csrutil cannot tell: it reads the local boot policy through libbootpolicy, which the tablet does not have, and printed
# "enabled." in the maintenance boot of 2026-11-26 while csr_check(0x2) was 0 there. The probe calls csr_check from
# libSystem through JavaScript for Automation (osascript), which ships with macOS.
#
# The copy is whole (the template is 53 MB), as on a Mac, where the installer copies this template: the signed bundles
# stay whole without links (UniXNU eed4b37), and CoreServices is writable for the XProtect updates. ditto keeps owners,
# modes, extended attributes and, with the filesystem protection off, the restricted flags.
#
# The old link is kept as /Library/Apple.template-link. To undo, again in a maintenance boot:
#     cd /Library && mv Apple Apple.copy && mv Apple.template-link Apple
# The two renames run with HUP, INT and TERM ignored. If the second fails the link goes back; if the script is cut
# short between them anyway (power), the next run puts the link back before anything else. The script flushes with
# sync before it reports, because leaving the maintenance boot has often been a forced restart.
#
# Run it as root on the tablet. HANDOFF.md has the command line: it passes this whole file to sh -c between single
# quotes, so the file must not contain a single quote, not even in a comment.
# FIX_LIBRARY_APPLE_ROOT points the script at a copy of the tree and FIX_LIBRARY_APPLE_CSR_CHECK at a command that
# prints what csr_check(CSR_ALLOW_UNRESTRICTED_FS) returns, for the host tests (scripts/tests/test_tablet_fix_library_apple.py).
set -eu
umask 022
root=${FIX_LIBRARY_APPLE_ROOT:-}
csr_check=${FIX_LIBRARY_APPLE_CSR_CHECK:-}
template=$root/System/Library/Templates/Data/Library/Apple
library=$root/Library
copy=$library/Apple.copy

refuse() { echo "$*"; exit 1; }
missing() { [ ! -e "$1" ] && [ ! -L "$1" ]; }

# A swap cut short between its two renames leaves no /Library/Apple and the link under its backup name.
if missing "$library/Apple" && [ -L "$library/Apple.template-link" ]; then
    mv "$library/Apple.template-link" "$library/Apple"
    echo "put back the link an interrupted run left as $library/Apple.template-link"
fi
[ -L "$library/Apple" ] || refuse "$library/Apple is not a link: nothing to do"
[ -d "$template/System/Library" ] || refuse "no template at $template"
if [ -e "$library/Apple.template-link" ] || [ -L "$library/Apple.template-link" ]; then
    refuse "$library/Apple.template-link exists already"
fi
if [ -n "$csr_check" ]; then
    allowed=$("$csr_check" 2>/dev/null || true)
else
    allowed=$(/usr/bin/osascript -l JavaScript \
        -e "ObjC.bindFunction(\"csr_check\", [\"int\", [\"unsigned int\"]]); \$.csr_check(2)" 2>/dev/null || true)
fi
[ "$allowed" = 0 ] || refuse "SIP protects the filesystem (csr_check(CSR_ALLOW_UNRESTRICTED_FS) gave ${allowed:-nothing}):" \
    "boot the maintenance image (lp-sip0=2, make-payload-variant.py --sip0 2) first"

# Apple.new is what the earlier version left when SIP refused its rename; Apple.copy what an interrupted run left.
rm -rf "$library/Apple.new" "$copy"
# ditto exits non-zero when it cannot set a flag, and may then leave entries out: the copy is judged by its content.
status=0
ditto "$template" "$copy" || status=$?
expected=$(find "$template" | wc -l | tr -d " ")
copied=$(find "$copy" 2>/dev/null | wc -l | tr -d " ")
complete=1
[ "$copied" -eq "$expected" ] || complete=0
if [ "$complete" -eq 1 ] && [ "$status" -ne 0 ]; then
    diff -r "$template" "$copy" >/dev/null 2>&1 || complete=0
fi
if [ "$complete" -eq 0 ]; then
    rm -rf "$copy"
    refuse "incomplete copy (ditto exited $status): $copied entries for $expected in the template; nothing renamed"
fi
[ "$status" -eq 0 ] || echo "note: ditto exited $status, but the copy has every entry and the same contents"
restricted=$(find "$template" -flags +restricted | wc -l)
kept=$(find "$copy" -flags +restricted | wc -l)
if [ "$kept" -ne "$restricted" ]; then
    echo "note: $kept of $restricted restricted entries kept the flag; the installer does not need it"
fi

trap "" HUP INT TERM
mv "$library/Apple" "$library/Apple.template-link"
if missing "$library/Apple" && mv "$copy" "$library/Apple"; then
    :
else
    if missing "$library/Apple"; then mv "$library/Apple.template-link" "$library/Apple"; fi
    rm -rf "$copy"
    refuse "could not move the copy into place; nothing changed: $library/Apple is the link again"
fi
sync
echo "converted $library/Apple ($copied entries), flushed to disk:"
ls -ldO "$library/Apple" "$library/Apple.template-link" "$library/Apple/System/Library/InstallerSandboxes"
