#!/bin/zsh
# awdl-tlv-bisect.sh — run on the Mac next to the tablet (awdl=1 build with the TLV omission bits of
# kern.unixnu_awdl_rxcfg, monitor vdev off). For each setting it writes kern.unixnu_awdl_rxcfg over SSH, waits,
# and counts this Mac's kernel "AF parse error"/"RECOVERED after N" lines for the tablet's AWDL MAC in that window.
#   TABLET_ADDR=<ip> scripts/awdl-tlv-bisect.sh [seconds per setting]
# Needs the SSH helper at /tmp/claude-501/tssh.sh (key and account from UniXNU/out/ssh). Settings (bit 3 = keep):
#   8 baseline, 8+32 no ARPA, then 8 + one of 64 chanseq, 128 election v1, 256 election v2, 512 data path,
#   1024 service params, 2048 version, 4096 service request/response TLVs.
set -u
WIN=${1:-45}
SSH=/tmp/claude-501/tssh.sh
MAC=$(TSSH_TIMEOUT=20 $SSH 'ifconfig awdl0 | awk "/ether/ {print \$2}"' 2>/dev/null | tr 'a-f' 'A-F')
[ -n "$MAC" ] || { echo "cannot read the tablet's awdl0 MAC"; exit 1; }
echo "tablet awdl0 $MAC, $WIN s per setting"
for v in 8 40 72 136 264 520 1032 2056 4104 8; do
  TSSH_TIMEOUT=20 $SSH "sysctl -w kern.unixnu_awdl_rxcfg=$v" > /dev/null 2>&1 || echo "set $v failed"
  t0=$(date '+%Y-%m-%d %H:%M:%S'); sleep "$WIN"; t1=$(date '+%Y-%m-%d %H:%M:%S')
  lines=$(/usr/bin/log show --start "$t0" --end "$t1" --style compact --info --debug \
          --predicate "process == \"kernel\" AND eventMessage CONTAINS \"$MAC\" AND eventMessage CONTAINS \"AF parse\"" 2>/dev/null)
  errs=$(print -r -- "$lines" | grep -c "parse error")
  rec=$(print -r -- "$lines" | grep -o "after [0-9]* consecutive" | awk '{s += $2} END {print s + 0}')
  seen=$(/usr/bin/log show --start "$t0" --end "$t1" --style compact --info --debug \
          --predicate "process == \"kernel\" AND eventMessage CONTAINS \"$MAC\"" 2>/dev/null | grep -c "$MAC")
  printf "rxcfg=%-5s %s..%s  error-runs=%s  frames-in-recovered-runs=%s  lines-about-tablet=%s\n" \
         "$v" "${t0#* }" "${t1#* }" "$errs" "$rec" "$seen"
done
TSSH_TIMEOUT=20 $SSH 'sysctl -w kern.unixnu_awdl_rxcfg=0' > /dev/null 2>&1
