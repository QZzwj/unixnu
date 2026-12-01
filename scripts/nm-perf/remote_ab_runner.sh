#!/bin/sh
# Tablet-side A/B microbench runner: the same nm_microbench.js under NM_OFF kill-switch masks in ONE boot
# (default, 0x2 RT recycle off, 0x1 legacy segment flush, 0x20 no exact-rect store, default again to
# gauge noise), then a 15 s idle telemetry window and window_drag_bench.js. Start detached (nohup).
# Usage: sh remote_ab_runner.sh <workdir>  (nm_microbench.js and window_drag_bench.js in <workdir>)
W=$1; cd "$W" || exit 1
rm -f done.txt
/bin/ps -axo pid,pcpu,rss,time,comm > pre_ps.txt
for tag in def off2 off1 off20 def2; do
  case $tag in def|def2) M="";; off2) M=0x2;; off1) M=0x1;; off20) M=0x20;; esac
  if [ -n "$M" ]; then NM_OFF=$M /usr/bin/osascript -l JavaScript nm_microbench.js 20 > mb_$tag.json 2>/dev/null
  else /usr/bin/osascript -l JavaScript nm_microbench.js 20 > mb_$tag.json 2>/dev/null; fi
  /bin/sleep 2
done
cp mb_def.json microbench.json
/usr/sbin/sysctl -n kern.unixnu_disp_diag > t0_disp_diag.txt 2>/dev/null
/bin/ps -axo pid,pcpu,rss,time,comm > t0_ps.txt
/usr/bin/vm_stat > t0_vm_stat.txt
/bin/sleep 15
/usr/sbin/sysctl -n kern.unixnu_disp_diag > t1_disp_diag.txt 2>/dev/null
/usr/sbin/sysctl -b kern.unixnu_p1disp01 > p1disp01.bin 2>/dev/null
/bin/ps -axo pid,pcpu,rss,time,comm > t1_ps.txt
/usr/bin/vm_stat > t1_vm_stat.txt
/usr/sbin/sysctl vm.swapusage > swapusage.txt 2>/dev/null
/usr/sbin/sysctl -n kern.unixnu_disp_diag > drag_t0_disp_diag.txt 2>/dev/null
/usr/bin/osascript -l JavaScript window_drag_bench.js 180 > drag.txt 2>&1
/usr/sbin/sysctl -n kern.unixnu_disp_diag > drag_t1_disp_diag.txt 2>/dev/null
date '+%s' > done.txt
