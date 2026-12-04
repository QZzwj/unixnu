#!/bin/sh
# tablet-awdl-rxcfg-ab.sh — run ON the tablet (awdl=1 build with kern.unixnu_awdl_rxcfg), detached from SSH:
#   ssh <tablet> 'cat > /private/var/tmp/awdl-ab.sh' < scripts/tablet-awdl-rxcfg-ab.sh
#   ssh <tablet> 'nohup sh /private/var/tmp/awdl-ab.sh "0 1 3 2" > /dev/null 2>&1 &'
#   ...about 70 s per variant later: ssh <tablet> 'cat /private/var/tmp/awdl-ab.out'
# For each variant it selects the AWDL RX ring variant (the driver reverts a non-zero variant to 0 after 60 s),
# then samples the "awdl:" lines of kern.unixnu_wifi_log and en0 reachability of the default gateway.
# Variant 2 rewrites the shared RXDMA buffer ring the way upstream monitor mode does and may stall en0 until it
# reverts; that is why the results go to a file instead of the SSH session.
OUT=/private/var/tmp/awdl-ab.out
VARIANTS=${1:-"0 1 3 2"}
GW=$(route -n get default 2>/dev/null | awk '/gateway/ {print $2}')
: > "$OUT"
stamp() { date "+%H:%M:%S"; }
sample() {
  echo "== $(stamp) $1" >> "$OUT"
  sysctl -n kern.unixnu_wifi_log 2>/dev/null | grep -E "awdl: (st|md|rxcfg)" | tail -5 >> "$OUT"
  if [ -n "$GW" ]; then
    ping -c 2 -t 3 "$GW" > /dev/null 2>&1 && echo "en0 gw ok" >> "$OUT" || echo "en0 gw FAIL" >> "$OUT"
  fi
}
echo "start $(stamp) variants=$VARIANTS rxcfg=$(sysctl -n kern.unixnu_awdl_rxcfg 2>&1)" >> "$OUT"
for v in $VARIANTS; do
  sysctl -w kern.unixnu_awdl_rxcfg="$v" >> "$OUT" 2>&1
  sleep 5; sample "v=$v +5s"
  sleep 25; sample "v=$v +30s"
  sleep 28; sample "v=$v +58s"
  # let a non-zero variant revert (60 s hold) before the next one
  sleep 8; sample "v=$v after-revert"
done
echo "done $(stamp) rxcfg=$(sysctl -n kern.unixnu_awdl_rxcfg 2>&1)" >> "$OUT"
