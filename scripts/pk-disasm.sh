#!/bin/sh
# Disassembles one routine of this Mac's PackageKit framework and names the targets of its calls.
# Usage: scripts/pk-disasm.sh '-[PKInstallDaemon _evaluateSecurityOfRequest:]'
# The framework lives in the dyld shared cache, so lldb shows calls into the stub islands as bare addresses;
# dsc-stubs.c resolves them. Addresses differ between macOS builds; nothing here is stored.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=${TMPDIR:-/tmp}/pk-disasm.$$
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
cc -arch arm64 -O0 -o "$work/dsc-stubs" "$here/dsc-stubs.c"
daemon=/System/Library/PrivateFrameworks/PackageKit.framework/Versions/A/Resources/system_installd
(cd "$work" && lldb -b -o "target create $daemon" -o "disassemble -n \"$1\"" 2>/dev/null) \
    | grep -E '^PackageKit\[' | sed -E 's/^PackageKit\[0x[0-9a-f]+\] //' > "$work/listing"
[ -s "$work/listing" ] || { echo "pk-disasm: lldb found no routine named $1" >&2; exit 1; }
grep -o -E '\bbl? +0x[0-9a-f]+' "$work/listing" | awk '{print substr($2, 3)}' | sort -u > "$work/targets"
# shellcheck disable=SC2046
"$work/dsc-stubs" $(cat "$work/targets") > "$work/names" 2>/dev/null || true
awk -v names="$work/names" '
    BEGIN { while ((getline line < names) > 0) { split(line, part, ": "); key = part[1]; sub(/^[^:]*: */, "", line)
                                                 gsub(/ -> objc_msgSend/, "", line); if (line != "") name["0x" key] = line } }
    { text = $0; if (match(text, /0x[0-9a-f]+/)) { target = substr(text, RSTART, RLENGTH); if (target in name) text = text "   ; " name[target] }
      print text }' "$work/listing"
