#!/bin/sh
# Disassembles one routine of this Mac's PackageKit framework and names the targets of its calls.
# Usage: scripts/pk-disasm.sh '-[PKInstallDaemon _evaluateSecurityOfRequest:]' [executable]
# The executable only selects which frameworks lldb loads; the default is system_installd. For a routine of
# SoftwareUpdate.framework pass softwareupdated's path.
# The framework lives in the dyld shared cache, so lldb shows calls into the stub islands as bare addresses;
# dsc-stubs.c resolves them. Addresses differ between macOS builds; nothing here is stored.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=${TMPDIR:-/tmp}/pk-disasm.$$
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
cc -arch arm64 -O0 -o "$work/dsc-stubs" "$here/dsc-stubs.c"
daemon=${2:-/System/Library/PrivateFrameworks/PackageKit.framework/Versions/A/Resources/system_installd}
(cd "$work" && lldb -b -o "target create \"$daemon\"" -o "disassemble -n \"$1\"" 2>/dev/null) \
    | grep -E '^[A-Za-z_]+\[0x' | sed -E 's/^[A-Za-z_]+\[0x[0-9a-f]+\] //' > "$work/listing"
[ -s "$work/listing" ] || { echo "pk-disasm: lldb found no routine named $1" >&2; exit 1; }
grep -o -E '\bbl? +0x[0-9a-f]+' "$work/listing" | awk '{print substr($2, 3)}' | sort -u > "$work/targets"
# One address per run: a target outside the cache is not readable, and that run must not take the others with it.
while read -r target; do "$work/dsc-stubs" "$target" 2>/dev/null || true; done < "$work/targets" > "$work/names"
awk -v names="$work/names" '
    BEGIN { while ((getline line < names) > 0) { split(line, part, ": "); key = part[1]; sub(/^[^:]*: */, "", line)
                                                 gsub(/ -> objc_msgSend/, "", line); if (line != "") name["0x" key] = line } }
    { text = $0; if (match(text, /0x[0-9a-f]+/)) { target = substr(text, RSTART, RLENGTH); if (target in name) text = text "   ; " name[target] }
      print text }' "$work/listing"
