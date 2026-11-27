"""Drive the sidecar's own load_play path and watch it (runs on the tablet, from stdin).

argv: mode (warm|cold) adam_id seconds
cold: SIGTERM the sidecar's current Chrome first, so load_play goes through a fresh launch like the first click after login.

This plays the song aloud on the tablet and sends `stop` at the end. Ask the user before running it.
Run from UniXNU/ (outside the sandbox):
  python3 -I local-tools/tablet-ssh.py '/Library/Developer/CommandLineTools/usr/bin/python3 - warm 1536128950 40' \
      < ../scripts/tablet-music-sidecar-probe.py
"""
import importlib.machinery
import json
import os
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

mod = importlib.machinery.SourceFileLoader("sc", "/private/var/ngpu/bin/unixnu-music-sidecar").load_module()
mode, adam, seconds = sys.argv[1], sys.argv[2], float(sys.argv[3])
D = Path.home() / "Library/Application Support/UniXNUMusicSidecar"
TOKEN = (D / "ipc.token").read_text().strip()
PORT = int((D / "ipc.port").read_text().strip())
T0 = time.monotonic()
out = []


def ts():
    return f"{time.monotonic() - T0:6.2f}"


def say(s):
    out.append(f"{ts()} {s}")


def sidecar(method, path, body=None):
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"X-UniXNU-Token": TOKEN, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=5) as r:
        return json.loads(r.read())


def chrome_main():
    ps = subprocess.run(["/bin/ps", "-axo", "pid,command"], capture_output=True, text=True).stdout
    for m in re.finditer(r"^\s*(\d+)\s+/Applications/Google Chrome.app/Contents/MacOS/Google Chrome (.*)$", ps, re.M):
        if str(D / "chrome-profile") in m.group(2):
            p = re.search(r"--remote-debugging-port=(\d+)", m.group(2))
            return int(m.group(1)), (int(p.group(1)) if p else None), ("--app=" in m.group(2))
    return None, None, None


INTEREST = re.compile(r"(license|webPlayback|widevine|\.m3u8|aod-ssl)", re.I)


def observe(pid, cport):
    """Attach to the Chrome page and report console errors, exceptions, interesting network events."""
    ws = None
    for _ in range(60):
        try:
            targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{cport}/json", timeout=1).read())
            pages = [t for t in targets if t.get("type") == "page" and t.get("webSocketDebuggerUrl")]
            if pages:
                page = next((p for p in pages if "music.apple.com" in p.get("url", "")), pages[0])
                ws = mod.CDPWebSocket(page["webSocketDebuggerUrl"], timeout=6.0)
                break
        except Exception:
            pass
        time.sleep(0.25)
    if ws is None:
        say(f"OBS[{pid}] could not attach")
        return
    say(f"OBS[{pid}] attached to {page.get('url','')[:80]}")
    for i, m in enumerate(("Runtime.enable", "Log.enable", "Network.enable", "Page.enable")):
        ws._send_frame(0x1, json.dumps({"id": 9000 + i, "method": m, "params": {}}).encode())
    urls = {}
    seen_mp4 = [0]
    while True:
        ws._sock.settimeout(1.0)
        try:
            raw = ws._recv_message()
        except (socket.timeout, TimeoutError):
            if done[0]:
                return
            continue
        except Exception as e:  # noqa: BLE001
            say(f"OBS[{pid}] websocket closed: {e!r}")
            return
        msg = json.loads(raw)
        m, p = msg.get("method"), msg.get("params", {})
        if m == "Runtime.consoleAPICalled" and p.get("type") in ("error", "warning", "assert"):
            text = " | ".join(str(a.get("value", a.get("description", "")))[:240] for a in p.get("args", []))
            if "eventQueue overflow" not in text and "debugSource" not in text:
                say(f"OBS[{pid}] console.{p['type']} {text[:500]}")
        elif m == "Runtime.exceptionThrown":
            d = p.get("exceptionDetails", {})
            say(f"OBS[{pid}] EXC {d.get('text','')} {str(d.get('exception',{}).get('description',''))[:400]}")
        elif m == "Log.entryAdded":
            e = p.get("entry", {})
            if e.get("level") in ("error", "warning"):
                say(f"OBS[{pid}] log.{e.get('level')}.{e.get('source')} {e.get('text','')[:300]} {re.sub(r'[?#].*','',e.get('url',''))[:120]}")
        elif m == "Page.frameNavigated" and not p.get("frame", {}).get("parentId"):
            say(f"OBS[{pid}] NAVIGATED {re.sub(r'[?#].*','',p['frame'].get('url',''))[:120]}")
        elif m == "Inspector.targetCrashed":
            say(f"OBS[{pid}] TARGET CRASHED")
        elif m == "Inspector.detached":
            say(f"OBS[{pid}] detached: {p.get('reason')}")
        elif m == "Network.requestWillBeSent":
            u = p.get("request", {}).get("url", "")
            if INTEREST.search(u):
                urls[p.get("requestId")] = u
                if ".mp4" in u:
                    seen_mp4[0] += 1
                    if seen_mp4[0] > 2:
                        continue
                say(f"OBS[{pid}] REQ {p['request'].get('method')} {re.sub(r'[?#].*','',u)[-90:]}")
        elif m == "Network.responseReceived" and p.get("requestId") in urls:
            u = urls[p["requestId"]]
            if ".mp4" in u and seen_mp4[0] > 2:
                continue
            say(f"OBS[{pid}] RESP {p['response'].get('status')} {re.sub(r'[?#].*','',u)[-90:]}")
        elif m == "Network.loadingFailed" and p.get("requestId") in urls:
            say(f"OBS[{pid}] NETFAIL {p.get('errorText')} {re.sub(r'[?#].*','',urls[p['requestId']])[-90:]}")


done = [False]
pid0, port0, _ = chrome_main()
say(f"before: chrome pid={pid0} port={port0}; state={json.dumps(sidecar('GET', '/v1/state'))[:400]}")
if mode == "cold" and pid0:
    os.kill(pid0, signal.SIGTERM)
    for _ in range(60):
        st = sidecar("GET", "/v1/state")
        if not st.get("chrome_ready") and chrome_main()[0] is None:
            break
        time.sleep(0.25)
    say(f"cold: chrome {pid0} gone; state={json.dumps(st)[:300]}")

r = sidecar("POST", "/v1/command", {"cmd": "load_play", "adam_id": adam, "start_time": 0.0, "play": True, "volume": 1.0})
say(f"POST load_play -> {r}")

watched = set()
if pid0 and mode == "warm":
    watched.add(pid0)
    threading.Thread(target=observe, args=(pid0, port0), daemon=True).start()
last = None
deadline = time.monotonic() + seconds
while time.monotonic() < deadline:
    pid, cport, app = chrome_main()
    if pid and pid not in watched and cport:
        watched.add(pid)
        say(f"new chrome pid={pid} port={cport} login_window={app}")
        threading.Thread(target=observe, args=(pid, cport), daemon=True).start()
    try:
        st = sidecar("GET", "/v1/state")
    except Exception as e:  # noqa: BLE001
        say(f"state GET failed {e!r}")
        time.sleep(0.5)
        continue
    brief = {k: st.get(k) for k in ("chrome_ready", "authorized", "login_window_open", "storefront", "preview_only", "adam_id", "now_playing_id", "playback_state", "error")}
    brief["t"] = int(st.get("current_time", 0))
    brief["chrome"] = pid
    s = json.dumps(brief, ensure_ascii=False)
    if s != last:
        say(f"STATE {s}")
        last = s
    time.sleep(0.3)

r = sidecar("POST", "/v1/command", {"cmd": "stop"})
say(f"POST stop -> {r}")
time.sleep(1.5)
done[0] = True
time.sleep(1.2)
for line in out:
    print(line)
