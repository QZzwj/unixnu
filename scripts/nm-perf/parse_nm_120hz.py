#!/usr/bin/env python3
"""Parse live SSH or boot-log NativeMetal 120 Hz benchmark captures and emit A/B reports.

Pure Python 3 standard library only. Decodes:
  - GopFramebuffer P1DISP01 binary latch ring (32 B Phase1DisplayHeader + 48 B Phase1DisplayLatchRecord)
  - kern.unixnu_disp_diag / BootLog rows: [disp clock], [mfb lag], [mfb scan], [mfb e1],
    [direct scanout], [swap stats], [direct obs] v3 (40 u64), [adreno methods], [submit us],
    [bo memory], [obs3 all/ws], [gpu dcvs]
  - WindowServer cumulative CPU time delta across [t0, t1] from `ps`
  - vm_stat (4 KiB or 16 KiB page size) + vm.swapusage
  - Offscreen Metal/CoreImage microbenchmark JSON (3048x2032 7-pass blur, 720p x 64 blend,
    3048x2032 Private vs Linear fillrate)
"""
from __future__ import annotations

import argparse
import json
import math
import re
import struct
import sys
import tempfile
from pathlib import Path
from typing import Any

P1DISP_HDR = struct.Struct("<8sIIQII")
P1DISP_REC = struct.Struct("<QQQQIIIHBB")
assert P1DISP_HDR.size == 32
assert P1DISP_REC.size == 48


def percentile_sorted(sorted_vals: list[float], q: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    pos = max(0.0, min(1.0, q)) * (len(sorted_vals) - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return float(sorted_vals[lo])
    frac = pos - lo
    return float(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)


def parse_ps_time_seconds(token: str) -> float:
    """Parse `ps` cumulative CPU time `[[dd-]hh:]mm:ss.xx` into seconds."""
    days = 0
    if "-" in token:
        d_part, token = token.split("-", 1)
        days = int(d_part)
    parts = token.split(":")
    if len(parts) == 3:
        hours, mins, secs = int(parts[0]), int(parts[1]), float(parts[2])
    elif len(parts) == 2:
        hours, mins, secs = 0, int(parts[0]), float(parts[1])
    else:
        hours, mins, secs = 0, 0, float(parts[0])
    return days * 86400.0 + hours * 3600.0 + mins * 60.0 + secs


def parse_windowserver_ps(text: str) -> dict[str, Any]:
    """Extract WindowServer PID, snapshot %CPU, RSS MiB, and cumulative CPU seconds."""
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("PID "):
            continue
        if "WindowServer" not in line:
            continue
        parts = line.split(None, 4)
        if len(parts) < 5:
            continue
        pid_s, pcpu_s, rss_s, time_s, comm = parts
        if "WindowServer" not in comm:
            continue
        try:
            return {
                "pid": int(pid_s),
                "snapshot_pcpu": float(pcpu_s),
                "rss_mib": round(int(rss_s) / 1024.0, 2),
                "cpu_time_s": parse_ps_time_seconds(time_s),
            }
        except ValueError:
            continue
    return {}


def parse_vm_stat(vm_text: str, swap_text: str = "") -> dict[str, Any]:
    page_bytes = 4096
    m_pg = re.search(r"page size of (\d+) bytes", vm_text)
    if m_pg:
        page_bytes = int(m_pg.group(1))

    kv: dict[str, int] = {}
    for line in vm_text.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        v_clean = v.strip().rstrip(".")
        if v_clean.isdigit():
            kv[k.strip()] = int(v_clean)

    def to_mib(pages: int) -> float:
        return round((pages * page_bytes) / (1024.0 * 1024.0), 2)

    swap_used_mib = 0.0
    m_sw = re.search(r"used\s*=\s*([0-9.]+)([MGK])", swap_text)
    if m_sw:
        val = float(m_sw.group(1))
        unit = m_sw.group(2)
        if unit == "G":
            swap_used_mib = round(val * 1024.0, 2)
        elif unit == "K":
            swap_used_mib = round(val / 1024.0, 2)
        else:
            swap_used_mib = round(val, 2)

    return {
        "page_bytes": page_bytes,
        "wired_mib": to_mib(kv.get("Pages wired down", 0)),
        "active_mib": to_mib(kv.get("Pages active", 0)),
        "inactive_mib": to_mib(kv.get("Pages inactive", 0)),
        "free_mib": to_mib(kv.get("Pages free", 0)),
        "compressed_occupied_mib": to_mib(kv.get("Pages occupied by compressor", 0)),
        "swapins": kv.get("Swapins", 0),
        "swapouts": kv.get("Swapouts", 0),
        "swap_used_mib": swap_used_mib,
    }


def parse_disp_diag(text: str) -> dict[str, Any]:
    out: dict[str, Any] = {
        "uptime_us": 0,
        "mach_abs": 0,
        "mfb_lag": {},
        "mfb_scan": {},
        "mfb_e1": {},
        "direct_scanout": {},
        "swap_stats": {},
        "direct_obs": [0] * 40,
        "has_direct_obs": False,
        "adreno_methods": {},
        "submit_us": {},
        "bo_memory": {},
        "obs3": {},
        "gpu_dcvs": {},
    }
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("[disp clock]"):
            for k, v in re.findall(r"(\w+)=(\d+)", line):
                out[k] = int(v)
        elif line.startswith("[mfb lag]"):
            for k, v in re.findall(r"([+-]?\d+\+?|unk)=(\d+)", line):
                out["mfb_lag"][k] = int(v)
        elif line.startswith("[mfb scan]"):
            for k, v in re.findall(r"(\w+)=(\d+)", line):
                out["mfb_scan"][k] = int(v)
        elif line.startswith("[mfb e1]"):
            for k, v in re.findall(r"(\w+)=([0-9]+)", line):
                out["mfb_e1"][k] = int(v)
            m_cont = re.search(r"cont=(\d+)/(\d+)us/(\d+)us", line)
            if m_cont:
                out["mfb_e1"]["cont_count"] = int(m_cont.group(1))
                out["mfb_e1"]["cont_sum_us"] = int(m_cont.group(2))
                out["mfb_e1"]["cont_max_us"] = int(m_cont.group(3))
        elif line.startswith("[direct scanout]"):
            for k, v in re.findall(r"([A-Za-z0-9_>=-]+?)=(\d+)", line):
                out["direct_scanout"][k] = int(v)
        elif line.startswith("[swap stats]"):
            for k, v in re.findall(r"(\w+)=(\d+)", line):
                out["swap_stats"][k] = int(v)
        elif line.startswith("[direct obs]"):
            parts = line.split()
            if len(parts) >= 7:
                base = int(parts[2], 16)
                for j in range(4):
                    if base + j < 40:
                        out["direct_obs"][base + j] = int(parts[3 + j], 16)
                out["has_direct_obs"] = True
        elif line.startswith("[adreno methods]"):
            for m_s, calls_s, errs_s, tail_s in re.findall(r"(\d+):(\d+)/(\d+)/(\d+)", line):
                out["adreno_methods"][int(m_s)] = {
                    "calls": int(calls_s),
                    "errors": int(errs_s),
                    "aux": int(tail_s),
                }
        elif line.startswith("[submit us]"):
            for k, v in re.findall(r"(\w+)=(\d+)", line):
                out["submit_us"][k] = int(v)
        elif line.startswith("[bo memory]"):
            for k, v in re.findall(r"(\w+)=([0-9a-fA-F]+)", line):
                out["bo_memory"][k] = int(v, 16) if k == "last" else int(v, 10)
        elif line.startswith("[obs3 "):
            m_tag = re.match(r"\[obs3 (\w+)\]\s+(.*)", line)
            if m_tag:
                tag, body = m_tag.group(1), m_tag.group(2)
                entry: dict[str, Any] = {}
                for k, v in re.findall(r"(\w+)=([0-9/]+)", body):
                    entry[k] = [int(x) for x in v.split("/")] if "/" in v else int(v)
                out["obs3"][tag] = entry
        elif line.startswith("[gpu dcvs]"):
            for k, v in re.findall(r"(\w+)=(\d+)", line):
                out["gpu_dcvs"][k] = int(v)
    return out


def parse_p1disp01(
    blob: bytes,
    t0_us: int = 0,
    t1_us: int = 0,
) -> dict[str, Any]:
    if len(blob) < P1DISP_HDR.size:
        return {"present": False, "reason": "short_header"}
    magic, version, rec_size, total_written, rec_count, dropped = P1DISP_HDR.unpack_from(blob, 0)
    if magic != b"P1DISP01" or rec_size != P1DISP_REC.size:
        return {
            "present": False,
            "reason": f"bad_magic_or_rec_size:{magic!r}/{rec_size}",
        }
    avail = min(rec_count, (len(blob) - P1DISP_HDR.size) // P1DISP_REC.size)
    records = []
    offset = P1DISP_HDR.size
    for _ in range(avail):
        (
            latch_confirm_us,
            flip_submit_us,
            validated_us,
            content_hash64,
            content_gen,
            obs5_frame_id,
            fence_wait_us,
            vsync_hz,
            slot,
            flags,
        ) = P1DISP_REC.unpack_from(blob, offset)
        offset += P1DISP_REC.size
        if latch_confirm_us == 0:
            continue
        if t0_us and latch_confirm_us < t0_us:
            continue
        if t1_us and latch_confirm_us > t1_us:
            continue
        records.append(
            {
                "latch_confirm_us": latch_confirm_us,
                "flip_submit_us": flip_submit_us,
                "validated_us": validated_us,
                "content_hash64": content_hash64,
                "content_gen": content_gen,
                "obs5_frame_id": obs5_frame_id,
                "fence_wait_us": fence_wait_us,
                "vsync_hz": vsync_hz,
                "slot": slot,
                "flags": flags,
            }
        )

    records.sort(key=lambda r: r["latch_confirm_us"])
    n = len(records)
    if n < 2:
        return {
            "present": True,
            "version": version,
            "total_written": total_written,
            "ring_dropped": dropped,
            "window_records": n,
            "confirmed_fps": 0.0,
            "distinct_content_fps": 0.0,
            "interval_p50_ms": 0.0,
            "interval_p95_ms": 0.0,
            "interval_p99_ms": 0.0,
            "fps_1pct_low": 0.0,
            "miss_over_12p5ms_pct": 0.0,
            "fence_wait_p95_ms": 0.0,
        }

    # Filter active presentation intervals (< 250 ms; larger gaps are static desktop pauses).
    all_dt_ms = [
        (records[i]["latch_confirm_us"] - records[i - 1]["latch_confirm_us"]) / 1000.0
        for i in range(1, n)
        if records[i]["latch_confirm_us"] > records[i - 1]["latch_confirm_us"]
    ]
    active_dt_ms = [dt for dt in all_dt_ms if dt < 250.0]
    sample_dt = sorted(active_dt_ms if active_dt_ms else all_dt_ms)

    span_s = (
        (t1_us - t0_us) / 1_000_000.0
        if (t0_us and t1_us and t1_us > t0_us)
        else max(1e-6, (records[-1]["latch_confirm_us"] - records[0]["latch_confirm_us"]) / 1_000_000.0)
    )
    active_span_s = sum(active_dt_ms) / 1000.0 if active_dt_ms else span_s

    distinct_latches = 1
    for i in range(1, n):
        prev_r, cur_r = records[i - 1], records[i]
        if cur_r["content_hash64"] != 0 or prev_r["content_hash64"] != 0:
            if cur_r["content_hash64"] != prev_r["content_hash64"]:
                distinct_latches += 1
        elif cur_r["content_gen"] != prev_r["content_gen"]:
            distinct_latches += 1
        else:
            distinct_latches += 1

    # 1% low FPS = 1000 / mean(worst 1% active frame intervals)
    worst_count = max(1, int(math.ceil(len(sample_dt) * 0.01)))
    worst_mean_ms = sum(sample_dt[-worst_count:]) / worst_count
    fps_1pct_low = 1000.0 / worst_mean_ms if worst_mean_ms > 0.0 else 0.0

    misses = sum(1 for dt in (active_dt_ms or all_dt_ms) if dt > 12.5)
    denom_intervals = len(active_dt_ms) if active_dt_ms else len(all_dt_ms)
    fence_waits_ms = sorted(r["fence_wait_us"] / 1000.0 for r in records)

    return {
        "present": True,
        "version": version,
        "total_written": total_written,
        "ring_dropped": dropped,
        "window_records": n,
        "window_span_s": round(span_s, 3),
        "active_span_s": round(active_span_s, 3),
        "confirmed_fps": round(n / span_s, 2),
        "active_confirmed_fps": round((len(active_dt_ms) / active_span_s) if active_span_s > 0 else 0.0, 2),
        "distinct_content_latches": distinct_latches,
        "distinct_content_fps": round(distinct_latches / span_s, 2),
        "interval_p50_ms": round(percentile_sorted(sample_dt, 0.50), 3),
        "interval_p95_ms": round(percentile_sorted(sample_dt, 0.95), 3),
        "interval_p99_ms": round(percentile_sorted(sample_dt, 0.99), 3),
        "fps_1pct_low": round(fps_1pct_low, 2),
        "miss_over_12p5ms_pct": round((100.0 * misses / denom_intervals) if denom_intervals else 0.0, 2),
        "fence_wait_p50_ms": round(percentile_sorted(fence_waits_ms, 0.50), 3),
        "fence_wait_p95_ms": round(percentile_sorted(fence_waits_ms, 0.95), 3),
    }


def compute_deltas(d0: dict[str, Any], d1: dict[str, Any], wall_dt_s: float) -> dict[str, Any]:
    dt_us = d1.get("uptime_us", 0) - d0.get("uptime_us", 0)
    dt_s = (dt_us / 1_000_000.0) if dt_us > 0 else max(1e-6, wall_dt_s)

    # [mfb lag] deltas & bin0%
    lag_keys = ["-2", "-1", "0", "+1", "+2", "+3", "4+", "unk"]
    lag_delta = {
        k: max(0, d1.get("mfb_lag", {}).get(k, 0) - d0.get("mfb_lag", {}).get(k, 0))
        for k in lag_keys
    }
    lag_known = sum(v for k, v in lag_delta.items() if k != "unk")
    lag_total = sum(lag_delta.values())
    bin0_pct = (100.0 * lag_delta["0"] / lag_known) if lag_known > 0 else 0.0

    # [mfb scan] deltas
    scan_delta = {
        k: max(0, d1.get("mfb_scan", {}).get(k, 0) - d0.get("mfb_scan", {}).get(k, 0))
        for k in ("chk", "hand", "ovl")
    }

    # [direct obs] v3 deltas
    obs_delta: dict[str, Any] = {}
    if d0.get("has_direct_obs") and d1.get("has_direct_obs"):
        o0, o1 = d0["direct_obs"], d1["direct_obs"]
        conf_on_time = max(0, o1[2] - o0[2])
        conf_late = max(0, o1[16] - o0[16])
        conf_total = conf_on_time + conf_late
        distinct = max(0, o1[35] - o0[35])
        dup = max(0, o1[38] - o0[38])
        obs_delta = {
            "submitted_flips": max(0, o1[1] - o0[1]),
            "confirmed_latches": conf_total,
            "confirmed_fps": round(conf_total / dt_s, 2),
            "distinct_latches": distinct,
            "distinct_fps": round(distinct / dt_s, 2),
            "duplicate_latches": dup,
            "missed_2plus_periods": max(0, o1[13] - o0[13]),
            "period_bins_0_to_6": [max(0, o1[19 + b] - o0[19 + b]) for b in range(7)],
        }

    # Adreno740 method call deltas (5=Submit, 6=WaitFence, 8=GetStatus, 19=SubmitManifest)
    def m_calls(d: dict[str, Any], m: int) -> int:
        return d.get("adreno_methods", {}).get(m, {}).get("calls", 0)

    sub_m5 = max(0, m_calls(d1, 5) - m_calls(d0, 5))
    sub_m19 = max(0, m_calls(d1, 19) - m_calls(d0, 19))
    sub_total = sub_m5 + sub_m19
    wait_m6 = max(0, m_calls(d1, 6) - m_calls(d0, 6))
    stat_m8 = max(0, m_calls(d1, 8) - m_calls(d0, 8))

    # [submit us] per-submit lock cost
    su0, su1 = d0.get("submit_us", {}), d1.get("submit_us", {})
    su_n = max(0, su1.get("n", 0) - su0.get("n", 0))
    su_tot = max(0, su1.get("total", 0) - su0.get("total", 0))
    su_pub = max(0, su1.get("publish", su1.get("maint", 0)) - su0.get("publish", su0.get("maint", 0)))

    return {
        "window_dt_s": round(dt_s, 3),
        "mfb_lag_delta": lag_delta,
        "mfb_lag_known_frames": lag_known,
        "mfb_lag_total_frames": lag_total,
        "mfb_lag_bin0_pct": round(bin0_pct, 2),
        "mfb_scan_delta": scan_delta,
        "direct_flips_delta": max(
            0,
            d1.get("direct_scanout", {}).get("flips", 0) - d0.get("direct_scanout", {}).get("flips", 0),
        ),
        "direct_flips_fps": round(
            max(0, d1.get("direct_scanout", {}).get("flips", 0) - d0.get("direct_scanout", {}).get("flips", 0))
            / dt_s,
            2,
        ),
        "direct_obs_delta": obs_delta,
        "adreno_submit_calls": sub_total,
        "adreno_submit_m5": sub_m5,
        "adreno_submit_m19": sub_m19,
        "adreno_submits_per_s": round(sub_total / dt_s, 2),
        "adreno_wait_fence_calls": wait_m6,
        "adreno_wait_fence_per_s": round(wait_m6 / dt_s, 2),
        "adreno_get_status_calls": stat_m8,
        "adreno_get_status_per_s": round(stat_m8 / dt_s, 2),
        "adreno_submit_lock_mean_us": round((su_tot / su_n) if su_n > 0 else 0.0, 2),
        "adreno_submit_publish_mean_us": round((su_pub / su_n) if su_n > 0 else 0.0, 2),
        "bo_memory_t1": d1.get("bo_memory", {}),
        "gpu_dcvs_t1": d1.get("gpu_dcvs", {}),
    }


def summarize_run_dir(run_dir: Path) -> dict[str, Any]:
    meta_path = run_dir / "meta.json"
    meta = json.loads(meta_path.read_text()) if meta_path.is_file() else {}
    label = meta.get("label") or run_dir.name
    wall_dt_s = float(meta.get("wall_dt_s") or meta.get("duration_s") or 10.0)

    t0_diag = parse_disp_diag((run_dir / "t0_disp_diag.txt").read_text()) if (run_dir / "t0_disp_diag.txt").is_file() else parse_disp_diag("")
    t1_diag = parse_disp_diag((run_dir / "t1_disp_diag.txt").read_text()) if (run_dir / "t1_disp_diag.txt").is_file() else parse_disp_diag("")
    deltas = compute_deltas(t0_diag, t1_diag, wall_dt_s)

    p1_path = run_dir / "p1disp01.bin"
    if not p1_path.is_file() and (run_dir / "kernel.phase1.display.bin").is_file():
        p1_path = run_dir / "kernel.phase1.display.bin"
    p1 = (
        parse_p1disp01(p1_path.read_bytes(), t0_diag.get("uptime_us", 0), t1_diag.get("uptime_us", 0))
        if p1_path.is_file()
        else {"present": False, "reason": "missing_file"}
    )

    ws0 = parse_windowserver_ps((run_dir / "t0_ps.txt").read_text()) if (run_dir / "t0_ps.txt").is_file() else {}
    ws1 = parse_windowserver_ps((run_dir / "t1_ps.txt").read_text()) if (run_dir / "t1_ps.txt").is_file() else {}
    dt_s = deltas["window_dt_s"]
    ws_cpu_pct = 0.0
    if ws0 and ws1 and ws0.get("pid") == ws1.get("pid") and dt_s > 0:
        ws_cpu_pct = round(100.0 * max(0.0, ws1["cpu_time_s"] - ws0["cpu_time_s"]) / dt_s, 2)
    elif ws1:
        ws_cpu_pct = round(float(ws1.get("snapshot_pcpu", 0.0)), 2)

    swap_txt = (run_dir / "swapusage.txt").read_text() if (run_dir / "swapusage.txt").is_file() else ""
    vm1 = parse_vm_stat((run_dir / "t1_vm_stat.txt").read_text(), swap_txt) if (run_dir / "t1_vm_stat.txt").is_file() else {}

    micro = json.loads((run_dir / "microbench.json").read_text()) if (run_dir / "microbench.json").is_file() else {}

    confirmed_fps = (
        p1["confirmed_fps"]
        if p1.get("present") and p1.get("window_records", 0) >= 2
        else deltas.get("direct_obs_delta", {}).get("confirmed_fps", deltas["direct_flips_fps"])
    )
    distinct_fps = (
        p1["distinct_content_fps"]
        if p1.get("present") and p1.get("window_records", 0) >= 2
        else deltas.get("direct_obs_delta", {}).get("distinct_fps", 0.0)
    )

    return {
        "label": label,
        "meta": meta,
        "headline": {
            "confirmed_ctl_flush_fps": confirmed_fps,
            "distinct_content_fps": distinct_fps,
            "frame_p50_ms": p1.get("interval_p50_ms", 0.0),
            "frame_p95_ms": p1.get("interval_p95_ms", 0.0),
            "frame_p99_ms": p1.get("interval_p99_ms", 0.0),
            "fps_1pct_low": p1.get("fps_1pct_low", 0.0),
            "mfb_lag_bin0_pct": deltas["mfb_lag_bin0_pct"],
            "mfb_scan_ovl": deltas["mfb_scan_delta"]["ovl"],
            "windowserver_cpu_pct": ws_cpu_pct,
            "windowserver_rss_mib": ws1.get("rss_mib", 0.0),
            "adreno_submits_per_s": deltas["adreno_submits_per_s"],
            "adreno_get_status_per_s": deltas["adreno_get_status_per_s"],
            "adreno_wait_fence_per_s": deltas["adreno_wait_fence_per_s"],
            "adreno_submit_lock_mean_us": deltas["adreno_submit_lock_mean_us"],
            "blur3k_7pass_p50_ms": micro.get("blur3k_7pass", {}).get("p50_ms", 0.0),
            "blur3k_7pass_p95_ms": micro.get("blur3k_7pass", {}).get("p95_ms", 0.0),
            "blur3k_7pass_p99_ms": micro.get("blur3k_7pass", {}).get("p99_ms", 0.0),
            "fbfetch_720p_64_p50_ms": micro.get("fbfetch_blend_720p_64", {}).get("p50_ms", 0.0),
            "fbfetch_720p_64_p95_ms": micro.get("fbfetch_blend_720p_64", {}).get("p95_ms", 0.0),
            "fbfetch_720p_64_p99_ms": micro.get("fbfetch_blend_720p_64", {}).get("p99_ms", 0.0),
            "fillrate_3k_private_gpix_s": micro.get("fillrate_3k_private", {}).get("gpix_per_s", 0.0),
            "fillrate_3k_linear_gpix_s": micro.get("fillrate_3k_linear", {}).get("gpix_per_s", 0.0),
            "fillrate_private_vs_linear_x": micro.get("fillrate_private_vs_linear_x", 0.0),
            "vm_wired_mib": vm1.get("wired_mib", 0.0),
            "vm_compressed_mib": vm1.get("compressed_occupied_mib", 0.0),
            "vm_swap_used_mib": vm1.get("swap_used_mib", 0.0),
            "bo_live_mib": deltas.get("bo_memory_t1", {}).get("live_mib", 0),
        },
        "p1disp01": p1,
        "deltas": deltas,
        "windowserver": {"t0": ws0, "t1": ws1, "cpu_pct": ws_cpu_pct},
        "vm_stat": vm1,
        "microbench": micro,
    }


def render_single_markdown(summary: dict[str, Any]) -> str:
    h = summary["headline"]
    lines = [
        f"# NativeMetal 120 Hz Benchmark Summary — `{summary['label']}`",
        "",
        "| Dimension | Metric | Value |",
        "|---|---|---:|",
        f"| 1. Display Throughput | Confirmed `CTL_FLUSH` FPS / Distinct FPS | `{h['confirmed_ctl_flush_fps']:.2f}` / `{h['distinct_content_fps']:.2f}` |",
        f"| 2. Frame Pacing | Interval P50 / P95 / P99 (ms) | `{h['frame_p50_ms']:.3f}` / `{h['frame_p95_ms']:.3f}` / `{h['frame_p99_ms']:.3f}` |",
        f"| 3. Tail Smoothness | 1% Low FPS & `[mfb lag] bin0 %` | `{h['fps_1pct_low']:.2f}` FPS / `{h['mfb_lag_bin0_pct']:.2f}%` (ovl `{h['mfb_scan_ovl']}`) |",
        f"| 4. Compositor CPU | `WindowServer` CPU% / RSS | `{h['windowserver_cpu_pct']:.2f}%` / `{h['windowserver_rss_mib']:.2f}` MiB |",
        f"| 5. Kernel IOConnect | Submit/s, GetStatus/s, WaitFence/s, Lock us | `{h['adreno_submits_per_s']:.1f}` / `{h['adreno_get_status_per_s']:.1f}` / `{h['adreno_wait_fence_per_s']:.1f}` / `{h['adreno_submit_lock_mean_us']:.1f}` us |",
        f"| 6. Offscreen Blur (`3048x2032` x7) | P50 / P95 / P99 (ms) | `{h['blur3k_7pass_p50_ms']:.3f}` / `{h['blur3k_7pass_p95_ms']:.3f}` / `{h['blur3k_7pass_p99_ms']:.3f}` |",
        f"| 7. FB-Fetch Blend (`1280x720` x64) | P50 / P95 / P99 (ms) | `{h['fbfetch_720p_64_p50_ms']:.3f}` / `{h['fbfetch_720p_64_p95_ms']:.3f}` / `{h['fbfetch_720p_64_p99_ms']:.3f}` |",
        f"| 8. 3K Fillrate (Private vs Linear) | GPix/s (`Private` / `Linear` / Ratio) | `{h['fillrate_3k_private_gpix_s']:.2f}` / `{h['fillrate_3k_linear_gpix_s']:.2f}` (`{h['fillrate_private_vs_linear_x']:.2f}x`) |",
        f"| 9. Memory Footprint | Wired / Compressed / Swap / BO Live (MiB) | `{h['vm_wired_mib']:.1f}` / `{h['vm_compressed_mib']:.1f}` / `{h['vm_swap_used_mib']:.1f}` / `{h['bo_live_mib']}` |",
        "",
    ]
    return "\n".join(lines)


def load_summary(path: Path) -> dict[str, Any]:
    if path.is_dir():
        if (path / "summary.json").is_file():
            return json.loads((path / "summary.json").read_text())
        return summarize_run_dir(path)
    return json.loads(path.read_text())


def render_compare_markdown(a: dict[str, Any], b: dict[str, Any]) -> str:
    ha, hb = a["headline"], b["headline"]
    rows = [
        ("Confirmed `CTL_FLUSH` FPS", "confirmed_ctl_flush_fps", "higher"),
        ("Distinct-Content FPS", "distinct_content_fps", "higher"),
        ("Frame Interval P50 (ms)", "frame_p50_ms", "lower"),
        ("Frame Interval P95 (ms)", "frame_p95_ms", "lower"),
        ("Frame Interval P99 (ms)", "frame_p99_ms", "lower"),
        ("1% Low FPS", "fps_1pct_low", "higher"),
        ("`[mfb lag] bin0 %`", "mfb_lag_bin0_pct", "higher"),
        ("`[mfb scan] ovl`", "mfb_scan_ovl", "lower"),
        ("`WindowServer` CPU%", "windowserver_cpu_pct", "lower"),
        ("`Adreno740` Submits/s", "adreno_submits_per_s", "neutral"),
        ("`Adreno740` `GetStatus`/s (Method 8)", "adreno_get_status_per_s", "lower"),
        ("`Adreno740` `WaitFence`/s (Method 6)", "adreno_wait_fence_per_s", "lower"),
        ("`Adreno740` Submit Lock Mean (us)", "adreno_submit_lock_mean_us", "lower"),
        ("3K 7-Pass Gaussian Blur P50 (ms)", "blur3k_7pass_p50_ms", "lower"),
        ("3K 7-Pass Gaussian Blur P95 (ms)", "blur3k_7pass_p95_ms", "lower"),
        ("720p x 64 Blend P50 (ms)", "fbfetch_720p_64_p50_ms", "lower"),
        ("3K Private Fillrate (GPix/s)", "fillrate_3k_private_gpix_s", "higher"),
        ("3K Linear Fillrate (GPix/s)", "fillrate_3k_linear_gpix_s", "higher"),
        ("VM Wired (MiB)", "vm_wired_mib", "lower"),
        ("VM Compressed (MiB)", "vm_compressed_mib", "lower"),
        ("VM Swap Used (MiB)", "vm_swap_used_mib", "lower"),
    ]
    lines = [
        f"# NativeMetal 120 Hz A/B Comparison: `{a['label']}` vs `{b['label']}`",
        "",
        f"| Metric | `{a['label']}` (A) | `{b['label']}` (B) | Delta (B - A) |",
        "|---|---:|---:|---:|",
    ]
    for title, key, _direction in rows:
        va = float(ha.get(key, 0.0))
        vb = float(hb.get(key, 0.0))
        diff = vb - va
        pct = f" ({(100.0 * diff / va):+.1f}%)" if abs(va) > 1e-6 else ""
        lines.append(f"| {title} | `{va:.2f}` | `{vb:.2f}` | `{diff:+.2f}`{pct} |")
    lines.append("")
    return "\n".join(lines)


def run_self_test() -> None:
    with tempfile.TemporaryDirectory(prefix="nm-perf-selftest-") as td:
        base = Path(td)
        dir_a = base / "runA"
        dir_b = base / "runB"
        dir_a.mkdir()
        dir_b.mkdir()

        def write_synthetic(d: Path, label: str, period_us: int, get_status_calls: int, ws_cpu_s_delta: float, blur_ms: float) -> None:
            t0_us = 100_000_000
            t1_us = 101_000_000  # 1.0 s window
            (d / "meta.json").write_text(json.dumps({"label": label, "wall_dt_s": 1.0}))
            (d / "t0_disp_diag.txt").write_text(
                f"[disp clock] uptime_us={t0_us} mach_abs=2400000000\n"
                "[mfb lag] -2=0 -1=2 0=100 +1=10 +2=0 +3=0 4+=0 unk=0\n"
                "[mfb scan] chk=500 hand=500 ovl=0\n"
                "[direct scanout] flips=1000 mapped=12 mapfail=0\n"
                "[adreno methods] 5:1000/0/0 6:200/0/0 8:5000/0/0 19:0/0/0\n"
                "[submit us] n=1000 validate=1000 audit=500 publish=8000 log=200 ring=1300 total=11000\n"
                "[bo memory] system=64 spans=90 refused=0 last=0 live_mib=210 peak_mib=240 kernel=8 import_spans=40 contig=4 contig_refused=0 freed_outside=0\n"
            )
            frames = 1_000_000 // period_us
            bin0_add = frames - 4
            (d / "t1_disp_diag.txt").write_text(
                f"[disp clock] uptime_us={t1_us} mach_abs=2424000000\n"
                f"[mfb lag] -2=0 -1=2 0={100 + bin0_add} +1={10 + 4} +2=0 +3=0 4+=0 unk=0\n"
                f"[mfb scan] chk={500 + frames} hand={500 + frames} ovl=0\n"
                f"[direct scanout] flips={1000 + frames} mapped=12 mapfail=0\n"
                f"[adreno methods] 5:{1000 + frames * 2}/0/0 6:{200 + 20}/0/0 8:{5000 + get_status_calls}/0/0 19:0/0/0\n"
                f"[submit us] n={1000 + frames * 2} validate=1200 audit=600 publish=12000 log=300 ring=1900 total=16000\n"
                "[bo memory] system=64 spans=90 refused=0 last=0 live_mib=212 peak_mib=240 kernel=8 import_spans=40 contig=4 contig_refused=0 freed_outside=0\n"
            )
            # Build P1DISP01 binary
            recs = bytearray()
            cur = t0_us + period_us
            idx = 0
            while cur <= t1_us:
                idx += 1
                recs += P1DISP_REC.pack(
                    cur,
                    cur - 1500,
                    cur - 2500,
                    0xABC00000 + idx,
                    idx,
                    idx,
                    900,
                    120,
                    idx % 3,
                    1,
                )
                cur += period_us
            count = len(recs) // P1DISP_REC.size
            hdr = P1DISP_HDR.pack(b"P1DISP01", 1, P1DISP_REC.size, count, count, 0)
            (d / "p1disp01.bin").write_bytes(hdr + recs)
            (d / "t0_ps.txt").write_text("  PID  %CPU   RSS      TIME COMM\n  188  22.0 98304   0:10.00 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer\n")
            (d / "t1_ps.txt").write_text(f"  PID  %CPU   RSS      TIME COMM\n  188  18.0 98304   0:{10.0 + ws_cpu_s_delta:05.2f} /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer\n")
            (d / "t1_vm_stat.txt").write_text(
                "Mach Virtual Memory Statistics: (page size of 4096 bytes)\n"
                "Pages free:                              950000.\n"
                "Pages active:                            620000.\n"
                "Pages inactive:                          310000.\n"
                "Pages wired down:                        460800.\n"
                "Pages occupied by compressor:            102400.\n"
                "Swapins:                                      0.\n"
                "Swapouts:                                     0.\n"
            )
            (d / "swapusage.txt").write_text("vm.swapusage: total = 1024.00M  used = 0.00M  free = 1024.00M  (encrypted)\n")
            (d / "microbench.json").write_text(
                json.dumps(
                    {
                        "blur3k_7pass": {"p50_ms": blur_ms, "p95_ms": blur_ms * 1.08, "p99_ms": blur_ms * 1.12},
                        "fbfetch_blend_720p_64": {"p50_ms": 4.2, "p95_ms": 4.5, "p99_ms": 4.7},
                        "fillrate_3k_private": {"gpix_per_s": 14.5},
                        "fillrate_3k_linear": {"gpix_per_s": 6.2},
                        "fillrate_private_vs_linear_x": 2.34,
                    }
                )
            )

        write_synthetic(dir_a, "cd66-perf-base", period_us=11111, get_status_calls=4800, ws_cpu_s_delta=0.42, blur_ms=11.4)
        write_synthetic(dir_b, "cd68-perf-w2", period_us=8333, get_status_calls=0, ws_cpu_s_delta=0.21, blur_ms=6.1)

        sa = summarize_run_dir(dir_a)
        sb = summarize_run_dir(dir_b)
        assert 89.0 <= sa["headline"]["confirmed_ctl_flush_fps"] <= 91.0, sa["headline"]
        assert 119.0 <= sb["headline"]["confirmed_ctl_flush_fps"] <= 121.0, sb["headline"]
        assert sb["headline"]["adreno_get_status_per_s"] == 0.0, sb["headline"]
        assert abs(sb["headline"]["windowserver_cpu_pct"] - 21.0) < 0.5, sb["headline"]
        assert abs(sb["headline"]["vm_wired_mib"] - 1800.0) < 0.1, sb["headline"]
        assert sb["headline"]["mfb_scan_ovl"] == 0, sb["headline"]
        md = render_compare_markdown(sa, sb)
        assert "cd66-perf-base" in md and "cd68-perf-w2" in md
    print("SELF_TEST_OK: P1DISP01 + disp_diag + ps + 4K vm_stat + microbench + A/B markdown verified")


def main() -> None:
    ap = argparse.ArgumentParser(description="Parse and compare NativeMetal 120 Hz benchmark runs.")
    ap.add_argument("--run-dir", type=Path, help="Benchmark output directory to summarize")
    ap.add_argument("--compare", nargs=2, type=Path, metavar=("RUN_A", "RUN_B"), help="Compare two run dirs or summary.json files")
    ap.add_argument("--out", type=Path, help="Optional output markdown file path")
    ap.add_argument("--self-test", action="store_true", help="Run built-in parser self-tests")
    args = ap.parse_args()

    if args.self_test:
        run_self_test()
        return

    if args.compare:
        a = load_summary(args.compare[0])
        b = load_summary(args.compare[1])
        md = render_compare_markdown(a, b)
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(md)
        sys.stdout.write(md)
        return

    if args.run_dir:
        summary = summarize_run_dir(args.run_dir)
        (args.run_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
        md = render_single_markdown(summary)
        (args.run_dir / "summary.md").write_text(md)
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(md)
        sys.stdout.write(md)
        return

    ap.error("specify --run-dir, --compare, or --self-test")


if __name__ == "__main__":
    main()
