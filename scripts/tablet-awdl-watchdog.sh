#!/bin/sh
# tablet-awdl-watchdog.sh — run ON the tablet (awdl=1 build with kern.unixnu_awdl_rxcfg), detached from SSH:
#   ssh <tablet> 'cat > /private/var/tmp/awdl-wd.sh' < scripts/tablet-awdl-watchdog.sh
#   ssh <tablet> 'nohup sh /private/var/tmp/awdl-wd.sh > /dev/null 2>&1 &'
# Every 30 s it appends the newest "awdl:"/"wifi:" state lines and the result of a gateway ping to
# /private/var/tmp/awdl-wd.log, and every 2 minutes it saves the whole WiFi log to
# /private/var/tmp/awdl-wd-snap-<0|1>.txt (two alternating files), so the state before a WiFi loss can be read later.
# It changes nothing on the tablet: a failed gateway ping alone did not mean en0 was down (cd88v). The files are on
# the persistent Data volume and survive a reboot.
LOG=/private/var/tmp/awdl-wd.log
GW=$(route -n get default 2>/dev/null | awk '/gateway/ {print $2}')
tick=0
stamp() { date "+%H:%M:%S"; }
echo "start $(stamp) gw=${GW:-none} rxcfg=$(sysctl -n kern.unixnu_awdl_rxcfg 2>&1)" >> "$LOG"
while :; do
  if [ -n "$GW" ] && ping -c 2 -t 4 "$GW" > /dev/null 2>&1; then p=ok; else p=FAIL; fi
  echo "== $(stamp) gw $p" >> "$LOG"
  sysctl -n kern.unixnu_wifi_log 2>/dev/null | grep -E "awdl: (st|sp|md2|monvdev|rxcfg|roc)|wifi-awdl: state|wifi: (link|rx )|wlan0: " | tail -8 >> "$LOG"
  tick=$((tick + 1))
  if [ $((tick % 4)) -eq 0 ]; then
    sysctl -n kern.unixnu_wifi_log > "/private/var/tmp/awdl-wd-snap-$(( (tick / 4) % 2 )).txt" 2>&1
  fi
  sleep 30
done
