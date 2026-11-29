#!/bin/sh
# Collect NativeMetal driver diagnostics and related system errors on the tablet; prints a report to stdout.
# Run from UniXNU/:  python3 -I local-tools/tablet-ssh.py 'sh -s' < ../scripts/nm-diag/collect.sh > report.txt
# Options come in as leading assignments in the remote command, e.g. 'MINUTES=20 sh -s', or a window in the
# tablet's local time for an earlier boot: 'START="2026-11-28 19:37:00" END="2026-11-28 20:02:00" sh -s'.
# The report is raw tablet output: keep it under UniXNU/out/boot-logs/ (ignored), never in a repository, and run
# scripts/nm-diag/sanitize.py over it before it goes anywhere else.
MINUTES=${MINUTES:-30}
LOG=/usr/bin/log
# log show over the chosen window (an explicit START/END, or the last MINUTES minutes).
logw() {
  if [ -n "$START" ]; then $LOG show --start "$START" --end "${END:-$(date '+%Y-%m-%d %H:%M:%S')}" "$@"
  else $LOG show --last "${MINUTES}m" "$@"; fi
}
# Strip "YYYY-MM-DD hh:mm:ss.fff Ty " and "[pid:tid]" so identical messages collapse.
norm() { sed -E 's/^[0-9-]+ [0-9:.]+ +[A-Za-z]+ +//; s/\[[0-9]+:[0-9a-f]+\]//; s/0x[0-9a-f]{6,}/0x?/g'; }
top() { norm | sort | uniq -c | sort -rn | head -"${1:-40}"; }

echo "# NativeMetal diagnostics report (${START:+$START .. ${END:-now}}${START:-last ${MINUTES} min})"
echo "boot: $(sysctl -n kern.boottime | sed -E 's/.*\} //')  uptime: $(uptime | sed -E 's/.*up ([^,]*),.*/\1/')"
echo "driver: $(grep -o '"driver_rev": "[0-9a-f]*"' /Library/GPUBundles/NativeAdrenoMetal.bundle/Contents/Resources/gpu-build.json 2>/dev/null)"

echo; echo "## 1. Driver messages (subsystem org.unixnu.nativemetal), by process and message"
logw --style compact --predicate 'subsystem == "org.unixnu.nativemetal"' 2>/dev/null \
  | grep -v '^Timestamp\|log run' | grep -v ' submit #[0-9]* rc=0 ' | top 120
echo; echo "## 1b. Driver messages per process"
logw --style compact --predicate 'subsystem == "org.unixnu.nativemetal"' 2>/dev/null \
  | grep -v '^Timestamp\|log run' | norm | sed -E 's/^([^ ]+).*/\1/' | sort | uniq -c | sort -rn | head -40

for p in iconservicesagent com.apple.WebKit.GPU com.apple.WebKit.WebContent Safari WindowServer Music ControlCenter Dock; do
  echo; echo "## 2. Errors and faults: $p"
  logw --style compact --predicate "process == \"$p\" AND (messageType == error OR messageType == fault)" 2>/dev/null \
    | grep -v '^Timestamp\|log run' | grep -v "Couldn't open <private> due to No such file" | top 30
done

echo; echo "## 3. RenderBox / Core Animation / Metal / IconRendering errors (all processes)"
logw --style compact --predicate '(subsystem CONTAINS[c] "renderbox" OR subsystem CONTAINS[c] "coreanimation" OR subsystem CONTAINS[c] "QuartzCore" OR subsystem == "com.apple.Metal" OR subsystem CONTAINS[c] "IconRendering" OR subsystem CONTAINS[c] "iconservices") AND (messageType == error OR messageType == fault)' 2>/dev/null \
  | grep -v '^Timestamp\|log run' | top 60

echo; echo "## 4. Chronology: first driver messages and faults (sequence matters)"
logw --style compact --predicate 'subsystem == "org.unixnu.nativemetal" OR (messageType == fault AND (process == "iconservicesagent" OR process CONTAINS "WebKit" OR process == "WindowServer"))' 2>/dev/null \
  | grep -v '^Timestamp\|log run' | grep -v ' submit #[0-9]* rc=0 ' | sed -E 's/^[0-9-]+ ([0-9:]+)\.[0-9]+ /\1 /; s/0x[0-9a-f]{6,}/0x?/g' | head -150

echo; echo "## 5. Crash, hang and diagnostic reports from the last ${MINUTES} min"
for d in /Library/Logs/DiagnosticReports "$HOME/Library/Logs/DiagnosticReports"; do
  [ -d "$d" ] && find "$d" -type f -mmin "-${MINUTES}" 2>/dev/null | sed "s#^$HOME#~#" | head -30
done
