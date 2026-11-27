"""Read-only: sample MusicKit clock vs the audio element clock vs the sidecar snapshot (runs on the tablet).

Run from UniXNU/ (outside the sandbox) while a song plays:
  python3 -I local-tools/tablet-ssh.py '/Library/Developer/CommandLineTools/usr/bin/python3 - 10' < ../scripts/tablet-music-clock-probe.py
"""
import importlib.machinery
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

mod = importlib.machinery.SourceFileLoader("sc", "/private/var/ngpu/bin/unixnu-music-sidecar").load_module()
D = Path.home() / "Library/Application Support/UniXNUMusicSidecar"
TOKEN = (D / "ipc.token").read_text().strip()
SPORT = int((D / "ipc.port").read_text().strip())
seconds = float(sys.argv[1]) if len(sys.argv) > 1 else 12.0

ps = subprocess.run(["/bin/ps", "-axo", "pid,command"], capture_output=True, text=True).stdout
m = re.search(r"^\s*(\d+)\s+/Applications/Google Chrome.app/Contents/MacOS/Google Chrome .*--remote-debugging-port=(\d+)", ps, re.M)
pid, cport = int(m.group(1)), int(m.group(2))
targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{cport}/json", timeout=3).read())
page = next(t for t in targets if t.get("type") == "page" and "music.apple.com" in t.get("url", ""))
ws = mod.CDPWebSocket(page["webSocketDebuggerUrl"], timeout=6.0)
JS = r"""(() => { const mk = MusicKit.getInstance(); const a = document.querySelector('audio');
  return {mk_t: mk.currentPlaybackTime, ps: mk.playbackState, el_t: a ? a.currentTime : null, np: mk.nowPlayingItem && mk.nowPlayingItem.id}; })()"""
print(f"chrome pid={pid}")
t0 = time.monotonic()
while time.monotonic() - t0 < seconds:
    t_req = time.time()
    v = ws.evaluate(JS, timeout=4.0)
    req = urllib.request.Request(f"http://127.0.0.1:{SPORT}/v1/state", headers={"X-UniXNU-Token": TOKEN})
    st = json.loads(urllib.request.urlopen(req, timeout=3).read())
    stale = time.time() - float(st.get("updated_at", 0))
    print(f"{time.monotonic()-t0:5.2f} mk_t={v['mk_t']!r:>6} el_t={v['el_t']:.3f} diff(el-mk)={v['el_t']-v['mk_t']:+.3f} ps={v['ps']} np={v['np']} | sidecar current_time={st['current_time']!r} state={st['playback_state']} snapshot_age={stale:.2f}s")
    time.sleep(0.25)
ws.close()
