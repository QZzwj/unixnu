#!/bin/sh
# Tablet-side benchmark runner, started detached (nohup) so a dropped SSH session cannot kill it.
# Expects nm_microbench.js, window_drag_bench.js and icon_render.js next to it in $W, writes the same
# capture files as run_nm_120hz_bench.sh (parse_nm_120hz.py --run-dir) plus drag_* and icon_render.txt,
# and finally done.txt. Usage: sh remote_bench_runner.sh <workdir> [micro_iters=20] [idle_s=15]
W=$1; ITERS=${2:-20}; IDLE=${3:-15}
cd "$W" || exit 1
/usr/sbin/sysctl -n kern.bootsessionuuid > bootsessionuuid.txt 2>/dev/null
/usr/sbin/sysctl -n kern.bootargs > bootargs.txt 2>/dev/null
/usr/bin/osascript -l JavaScript nm_microbench.js "$ITERS" > microbench.json 2> microbench.err
/bin/sleep 2
/usr/sbin/sysctl -n kern.unixnu_disp_diag > t0_disp_diag.txt 2>/dev/null
/bin/ps -axo pid,pcpu,rss,time,comm > t0_ps.txt
/usr/bin/vm_stat > t0_vm_stat.txt
/bin/sleep "$IDLE"
/usr/sbin/sysctl -n kern.unixnu_disp_diag > t1_disp_diag.txt 2>/dev/null
/usr/sbin/sysctl -b kern.unixnu_p1disp01 > p1disp01.bin 2>/dev/null
/bin/ps -axo pid,pcpu,rss,time,comm > t1_ps.txt
/usr/bin/vm_stat > t1_vm_stat.txt
/usr/sbin/sysctl vm.swapusage > swapusage.txt 2>/dev/null
/bin/sleep 1
/usr/sbin/sysctl -n kern.unixnu_disp_diag > drag_t0_disp_diag.txt 2>/dev/null
/usr/bin/osascript -l JavaScript window_drag_bench.js 180 > drag.txt 2>&1
/usr/sbin/sysctl -n kern.unixnu_disp_diag > drag_t1_disp_diag.txt 2>/dev/null
/usr/bin/osascript -l JavaScript icon_render.js > icon_render.txt 2>&1
date '+%s' > done.txt
