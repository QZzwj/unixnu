"""Replay MusicBridge.mm's clock rule (poll 250 ms, seek local->chrome when |diff|>0.22 s) against an integer MusicKit clock.

Host only: python3 -I scripts/music-clock-sync-sim.py
"""
import random
random.seed(1)
def run(quantize, seconds=60.0):
    true_t = 0.0          # Chrome audio element time (truth)
    local = 0.0           # Music.app silent AVPlayer time (drives lyrics)
    snap_val, snap_t = 0.0, 0.0
    next_snap = 0.0
    t = 0.0
    dt = 0.01
    seeks = back = 0
    back_sizes = []
    next_poll = 0.25
    while t < seconds:
        t += dt; true_t += dt; local += dt
        if t >= next_snap:      # sidecar _poll_once: every 0.2 s + CDP latency (observed snapshot age 0-0.27 s)
            snap_val = round(true_t) if quantize else true_t
            next_snap = t + 0.2 + random.uniform(0.0, 0.08)
        if t >= next_poll:      # bridge pollSidecarAndSyncClock every 250 ms
            next_poll = t + 0.25 + random.uniform(0, 0.04)
            if abs(local - snap_val) > 0.22:
                seeks += 1
                if snap_val < local:
                    back += 1; back_sizes.append(local - snap_val)
                local = snap_val
    return seeks, back, (max(back_sizes) if back_sizes else 0.0), (sum(back_sizes)/len(back_sizes) if back_sizes else 0.0)
for q in (True, False):
    s, b, mx, avg = run(q)
    print(f"{'integer clock (MusicKit currentPlaybackTime)' if q else 'fractional clock (<audio>.currentTime)   '}: {s} seeks/60s, {b} backward, max back {mx:.2f}s, mean back {avg:.2f}s")
