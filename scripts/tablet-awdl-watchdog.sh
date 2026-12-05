#!/bin/sh
# tablet-awdl-watchdog.sh — run ON the tablet (awdl=1 build with kern.unixnu_awdl_rxcfg), detached from SSH:
#   ssh <tablet> 'cat > /private/var/tmp/awdl-wd.sh' < scripts/tablet-awdl-watchdog.sh
#   ssh <tablet> 'nohup sh /private/var/tmp/awdl-wd.sh > /dev/null 2>&1 &'
# Every 10 s it pings the default gateway. Every 30 s it appends the newest "awdl:"/"wifi: rx" lines to
# /private/var/tmp/awdl-wd.log. After two failed pings in a row it saves the whole WiFi log to
# /private/var/tmp/awdl-wd-fail-<n>.txt, turns the standalone monitor vdev off and keeps it off
# (kern.unixnu_awdl_rxcfg = 4 | 8), and logs whether en0 comes back. Survives SSH loss; the files are on the
# persistent Data volume, so they can be read after a reboot as well.
LOG=/private/var/tmp/awdl-wd.log
GW=$(route -n get default 2>/dev/null | awk '/gateway/ {print $2}')
fails=0; n=0; tick=0; tripped=0
stamp() { date "+%H:%M:%S"; }
echo "start $(stamp) gw=${GW:-none} rxcfg=$(sysctl -n kern.unixnu_awdl_rxcfg 2>&1)" >> "$LOG"
while :; do
  if [ -n "$GW" ] && ping -c 1 -t 3 "$GW" > /dev/null 2>&1; then
    if [ "$fails" -ge 2 ]; then echo "$(stamp) en0 back after $fails failed pings (tripped=$tripped)" >> "$LOG"; fi
    fails=0
  else
    fails=$((fails + 1))
    echo "$(stamp) ping fail $fails" >> "$LOG"
    if [ "$fails" -eq 2 ]; then
      n=$((n + 1))
      sysctl -n kern.unixnu_wifi_log > "/private/var/tmp/awdl-wd-fail-$n.txt" 2>&1
      ifconfig en0 >> "/private/var/tmp/awdl-wd-fail-$n.txt" 2>&1
      if [ "$tripped" -eq 0 ]; then
        sysctl -w kern.unixnu_awdl_rxcfg=12 >> "$LOG" 2>&1
        tripped=1
        echo "$(stamp) saved awdl-wd-fail-$n.txt, monitor vdev off (rxcfg=12)" >> "$LOG"
      else
        echo "$(stamp) saved awdl-wd-fail-$n.txt (monitor vdev already off)" >> "$LOG"
      fi
    fi
  fi
  tick=$((tick + 1))
  if [ $((tick % 3)) -eq 0 ]; then
    echo "== $(stamp)" >> "$LOG"
    sysctl -n kern.unixnu_wifi_log 2>/dev/null | grep -E "awdl: (st|sp|md2|monvdev|rxcfg)|wifi-awdl: state|wifi: rx" | tail -6 >> "$LOG"
  fi
  sleep 10
done
