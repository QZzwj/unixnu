#!/bin/sh
# tablet-awdl-only-capture.sh — run ON the tablet (awdl=1 build with the AWDL-only bit of kern.unixnu_awdl_rxcfg),
# detached from SSH, because the test itself takes en0 off the network:
#   ssh <tablet> 'cat > /private/var/tmp/awdl-only.sh' < scripts/tablet-awdl-only-capture.sh
#   ssh <tablet> 'nohup sh /private/var/tmp/awdl-only.sh 20 32776 > /dev/null 2>&1 &'
# Arguments: minutes to run (default 20) and an optional kern.unixnu_awdl_rxcfg value to write first
# (32776 = AWDL-only 32768 + keep 8). The AWDL-only mode does nothing while en0 is associated; it starts once en0
# is disconnected (Wi-Fi left on) and ends when Wi-Fi is switched off. This script never changes it back.
# Every 5 s it appends the en0/awdl0 state and the newest "awdl:" lines to /private/var/tmp/awdl-only/capture.log;
# every 30 s it saves the whole 512-line WiFi log to snap-<00..39>.txt (a 20-minute ring) and appends the awdl0
# IPv6 neighbours to ndp.log, and pings ff02::1 and every awdl0 neighbour twice in the background (ping.log), so
# unicast is exercised both ways (echo request out, echo reply back) even when nothing else connects. Read them
# after en0 is back on the network.
# Optional third argument: rxcfg stages "<seconds>:<value>,..." written once each when that many seconds of the
# AWDL-only window (en0 not active, awdl0 active) have passed, e.g. "100:98312,200:229384" to step the ROC scan
# variants (32776 + 65536 no promiscuous filter, + 131072 active scan) inside one window.
MIN=${1:-20}
VAL=${2:-}
STAGES=${3:-}
DIR=/private/var/tmp/awdl-only
mkdir -p "$DIR"
LOG=$DIR/capture.log
stamp() { date "+%H:%M:%S"; }
echo "start $(stamp) minutes=$MIN rxcfg-before=$(sysctl -n kern.unixnu_awdl_rxcfg 2>&1)" >> "$LOG"
if [ -n "$VAL" ]; then
  sysctl -w kern.unixnu_awdl_rxcfg="$VAL" >> "$LOG" 2>&1
fi
end=$(( $(date +%s) + MIN * 60 ))
tick=0
only_start=0
while [ "$(date +%s)" -lt "$end" ]; do
  en0=$(ifconfig en0 2>/dev/null | awk '/status:/ {print $2}')
  ip=$(ipconfig getifaddr en0 2>/dev/null)
  awdl=$(ifconfig awdl0 2>/dev/null | awk '/status:/ {print $2}')
  if [ -n "$STAGES" ] && [ "$en0" != "active" ] && [ "$awdl" = "active" ]; then
    now=$(date +%s)
    [ "$only_start" -eq 0 ] && only_start=$now && echo "stage $(stamp) awdl-only window start" >> "$LOG"
    rest=""
    for st in $(echo "$STAGES" | tr ',' ' '); do
      if [ $((now - only_start)) -ge "${st%%:*}" ]; then
        echo "stage $(stamp) +$((now - only_start))s rxcfg ${st#*:}" >> "$LOG"
        sysctl -n kern.unixnu_wifi_log 2>/dev/null | grep -E "awdl: (ua |ub )" | tail -2 >> "$LOG"
        sysctl -w kern.unixnu_awdl_rxcfg="${st#*:}" >> "$LOG" 2>&1
      else
        rest="$rest${rest:+,}$st"
      fi
    done
    STAGES=$rest
  fi
  echo "== $(stamp) en0 ${en0:-?} ${ip:-noip} awdl0 ${awdl:-?} rxcfg $(sysctl -n kern.unixnu_awdl_rxcfg 2>&1)" >> "$LOG"
  sysctl -n kern.unixnu_wifi_log 2>/dev/null |
    grep -E "awdl: (st |sp |ua |ub |al |md2|md4|monvdev|rxcfg|roc|runtime|awdl-only)|wifi-awdl: (state|node)|wlan0: |wifi: radio|fatal|crash" |
    tail -8 >> "$LOG"
  if [ $((tick % 6)) -eq 0 ]; then
    sysctl -n kern.unixnu_wifi_log > "$DIR/snap-$(printf %02d $(( (tick / 6) % 40 ))).txt" 2>&1
    # IPv6 neighbours on awdl0: the driver posts them (ND6ALT interface), so an entry here means a peer was posted.
    echo "-- $(stamp) ndp awdl0" >> "$DIR/ndp.log"
    ndp -an 2>/dev/null | grep awdl0 >> "$DIR/ndp.log"
    for a in ff02::1%awdl0 $(ndp -an 2>/dev/null | awk '/awdl0/ && $1 ~ /^fe80::/ {print $1}'); do
      ( r=$(ping6 -c 2 "$a" 2>&1 | tail -2 | tr '\n' ' '); echo "$(stamp) $a $r" >> "$DIR/ping.log" ) &
    done
  fi
  tick=$((tick + 1))
  sleep 5
done
echo "done $(stamp) rxcfg=$(sysctl -n kern.unixnu_awdl_rxcfg 2>&1)" >> "$LOG"
