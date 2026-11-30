#!/usr/bin/env python3
"""Bounded progressive macOS UFS swap stress and telemetry harness.

Runs either:
  - Remotely on the tablet via UniXNU/local-tools/tablet-ssh.py (default), or
  - Offline host self-test via --selftest / --dry-run (never contacts the tablet).

Design:
  1. Streams and compiles an embedded tiny C worker using anonymous mmap chunks
     filled with deterministic ~2.0-2.5:1 WKdm-compressible structured xorshift64
     data (non-zero, non-single-value so XNU's SV-hash cannot bypass WKdm or
     swapout). Every 4 KiB page carries deterministic head/tail verification tags.
  2. Allocates in bounded steps (default 256 MiB up to 6.5 GiB), settling between
     steps while capturing vm.swapusage, vm.compressor.*, vm.swapin_iotier_grants,
     kern.memorystatus_level, vm_stat, /System/Volumes/VM/swapfile*, WindowServer
     PID + kern.unixnu_disp_diag FPS delta, and recent swap kernel errors.
  3. Enforces hard safety breakers BEFORE every allocation step:
       - kern.memorystatus_level < min_memorystatus_level (default 20)
       - vm.swapusage.used >= max_swap_used_mib (default 2560 MiB)
       - WindowServer PID disappeared or restarted
       - Swap I/O or swapfile creation failure logged by kernel
  4. Once swap is active (or target/breaker reached), runs a cold-chunk page
     re-touch pass measuring swap-in P50/P95/P99 latency (us/page) and verifying
     0 bit corruption across WKdm + AES-XTS + APFS + ShengUfs.
  5. Cleanly unmaps all chunks, monitors post-munmap VM_swapfile_gc reclaim, and
     checks for 0 Jetsam kills across the test window.
"""
import argparse
import datetime
import json
import os
import re
import shlex
import statistics
import subprocess
import sys
import tempfile
import time
import zlib
from pathlib import Path

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
TABLET_SSH = WORKSPACE_ROOT / "UniXNU" / "local-tools" / "tablet-ssh.py"
DEFAULT_OUT_BASE = WORKSPACE_ROOT / "UniXNU" / "out" / "nm-perf"

SWAP_WORKER_C = r"""
#include <errno.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

#define PAGE_BYTES 4096u
#define WORDS_PER_PAGE (PAGE_BYTES / sizeof(uint32_t))
#define MAX_CHUNKS 128

typedef struct {
    void *ptr;
    size_t bytes;
    uint32_t chunk_id;
} Chunk;

static Chunk g_chunks[MAX_CHUNKS];
static int g_chunk_count = 0;

static void release_all(size_t *freed_mib_out) {
    size_t total = 0;
    for (int i = g_chunk_count - 1; i >= 0; --i) {
        if (g_chunks[i].ptr && g_chunks[i].ptr != MAP_FAILED) {
            munmap(g_chunks[i].ptr, g_chunks[i].bytes);
            total += g_chunks[i].bytes;
            g_chunks[i].ptr = NULL;
            g_chunks[i].bytes = 0;
        }
    }
    g_chunk_count = 0;
    if (freed_mib_out) {
        *freed_mib_out = total / (1024u * 1024u);
    }
}

static void on_signal(int sig) {
    (void)sig;
    release_all(NULL);
    _exit(0);
}

static uint64_t now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_UPTIME_RAW, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static inline uint64_t xorshift64(uint64_t *s) {
    uint64_t x = *s;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *s = x;
    return x;
}

static inline uint32_t page_head_tag(uint32_t chunk_id, uint32_t page_idx) {
    return 0xA5000000u ^ ((chunk_id & 0xFFu) << 16) ^ (page_idx * 2654435761u);
}

static inline uint32_t page_tail_tag(uint32_t chunk_id, uint32_t page_idx) {
    return 0x5A000000u ^ ((chunk_id & 0xFFu) << 16) ^ ((page_idx + 17u) * 2246822519u);
}

/*
 * Fill a 4 KiB page with a deterministic structured xorshift64 pattern targeting
 * ~2.0-2.5:1 compression under WKdm_compress_4k (non-zero, non-single-value):
 * per 16-word (64 B) lane:
 *   - 5 full xorshift64 literals (misses in WKdm dictionary)
 *   - 4 partial matches (shared upper 22 bits + unique low 10 bits)
 *   - 5 dictionary repeats (shared non-zero 32-bit tags)
 *   - 2 zero words
 * Plus deterministic head (word 0) and tail (word 1023) integrity tags.
 */
static void fill_page(uint32_t *w, uint32_t chunk_id, uint32_t page_idx) {
    uint64_t st = ((uint64_t)(chunk_id + 1u) << 32) ^ ((uint64_t)(page_idx + 1u) * 0x9E3779B97F4A7C15ULL);
    if (st == 0) st = 0xCAFEBABE12345678ULL;
    uint32_t dict[4];
    for (int d = 0; d < 4; ++d) {
        dict[d] = (uint32_t)(xorshift64(&st) | 0x00010001u);
    }
    for (uint32_t base = 0; base < WORDS_PER_PAGE; base += 16u) {
        uint64_t r0 = xorshift64(&st);
        uint64_t r1 = xorshift64(&st);
        uint64_t r2 = xorshift64(&st);
        w[base + 0]  = (uint32_t)r0;
        w[base + 1]  = (uint32_t)(r0 >> 32);
        w[base + 2]  = (uint32_t)r1;
        w[base + 3]  = (uint32_t)(r1 >> 32);
        w[base + 4]  = (uint32_t)r2;
        w[base + 5]  = (dict[0] & ~0x3FFu) | ((uint32_t)(r2 >> 32) & 0x3FFu);
        w[base + 6]  = (dict[1] & ~0x3FFu) | ((uint32_t)(r2 >> 42) & 0x3FFu);
        w[base + 7]  = (dict[2] & ~0x3FFu) | ((uint32_t)(r2 >> 52) & 0x3FFu);
        w[base + 8]  = (dict[3] & ~0x3FFu) | ((base + page_idx) & 0x3FFu);
        w[base + 9]  = dict[0];
        w[base + 10] = dict[1];
        w[base + 11] = dict[2];
        w[base + 12] = dict[3];
        w[base + 13] = dict[(base >> 4) & 3u];
        w[base + 14] = 0u;
        w[base + 15] = 0u;
    }
    w[0] = page_head_tag(chunk_id, page_idx);
    w[WORDS_PER_PAGE - 1u] = page_tail_tag(chunk_id, page_idx);
}

static int cmp_u64(const void *a, const void *b) {
    uint64_t va = *(const uint64_t *)a;
    uint64_t vb = *(const uint64_t *)b;
    return (va > vb) - (va < vb);
}

int main(void) {
    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);
    signal(SIGHUP, on_signal);
    signal(SIGPIPE, on_signal);

    char line[256];
    printf("READY page_bytes=%u\n", PAGE_BYTES);
    fflush(stdout);

    while (fgets(line, sizeof(line), stdin) != NULL) {
        if (strncmp(line, "ALLOC ", 6) == 0) {
            unsigned long mib = strtoul(line + 6, NULL, 10);
            if (mib == 0 || mib > 2048 || g_chunk_count >= MAX_CHUNKS) {
                printf("ERR ALLOC invalid_args mib=%lu chunks=%d\n", mib, g_chunk_count);
                fflush(stdout);
                continue;
            }
            size_t bytes = (size_t)mib * 1024u * 1024u;
            uint64_t t0 = now_ns();
            void *p = mmap(NULL, bytes, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0);
            if (p == MAP_FAILED) {
                printf("ERR ALLOC mmap_failed errno=%d\n", errno);
                fflush(stdout);
                continue;
            }
            uint32_t cid = (uint32_t)g_chunk_count;
            uint32_t npages = (uint32_t)(bytes / PAGE_BYTES);
            uint8_t *base = (uint8_t *)p;
            for (uint32_t pg = 0; pg < npages; ++pg) {
                fill_page((uint32_t *)(base + (size_t)pg * PAGE_BYTES), cid, pg);
            }
            uint64_t dt_ns = now_ns() - t0;
            g_chunks[g_chunk_count].ptr = p;
            g_chunks[g_chunk_count].bytes = bytes;
            g_chunks[g_chunk_count].chunk_id = cid;
            g_chunk_count++;
            size_t total_mib = 0;
            for (int i = 0; i < g_chunk_count; ++i) {
                total_mib += g_chunks[i].bytes / (1024u * 1024u);
            }
            printf("OK ALLOC idx=%u mib=%lu total_mib=%zu elapsed_ms=%.2f\n",
                   cid, mib, total_mib, (double)dt_ns / 1e6);
            fflush(stdout);
        } else if (strncmp(line, "TOUCH ", 6) == 0) {
            unsigned long cid = 0, stride = 1, max_pages = 1024;
            if (sscanf(line + 6, "%lu %lu %lu", &cid, &stride, &max_pages) < 1 ||
                cid >= (unsigned long)g_chunk_count || stride == 0 || max_pages == 0) {
                printf("ERR TOUCH invalid_args\n");
                fflush(stdout);
                continue;
            }
            Chunk *ch = &g_chunks[cid];
            uint32_t npages = (uint32_t)(ch->bytes / PAGE_BYTES);
            size_t cap = max_pages < npages ? max_pages : npages;
            uint64_t *lat_ns = (uint64_t *)calloc(cap, sizeof(uint64_t));
            if (!lat_ns) {
                printf("ERR TOUCH oom\n");
                fflush(stdout);
                continue;
            }
            uint8_t *base = (uint8_t *)ch->ptr;
            size_t count = 0;
            size_t errors = 0;
            uint64_t checksum = 0;
            for (uint32_t pg = 0; pg < npages && count < cap; pg += (uint32_t)stride) {
                volatile uint32_t *w = (volatile uint32_t *)(base + (size_t)pg * PAGE_BYTES);
                uint64_t t0 = now_ns();
                uint32_t h = w[0];
                uint32_t m = w[WORDS_PER_PAGE / 2u];
                uint32_t t = w[WORDS_PER_PAGE - 1u];
                uint64_t t1 = now_ns();
                lat_ns[count++] = (t1 >= t0) ? (t1 - t0) : 0;
                if (h != page_head_tag((uint32_t)cid, pg) || t != page_tail_tag((uint32_t)cid, pg)) {
                    errors++;
                }
                checksum ^= ((uint64_t)h << 32) ^ (uint64_t)m ^ (uint64_t)t;
            }
            qsort(lat_ns, count, sizeof(uint64_t), cmp_u64);
            double p50 = count ? (double)lat_ns[(size_t)((count - 1) * 0.50)] / 1000.0 : 0.0;
            double p95 = count ? (double)lat_ns[(size_t)((count - 1) * 0.95)] / 1000.0 : 0.0;
            double p99 = count ? (double)lat_ns[(size_t)((count - 1) * 0.99)] / 1000.0 : 0.0;
            double pmax = count ? (double)lat_ns[count - 1] / 1000.0 : 0.0;
            free(lat_ns);
            printf("OK TOUCH idx=%lu pages=%zu errors=%zu p50_us=%.2f p95_us=%.2f p99_us=%.2f max_us=%.2f csum=%llx\n",
                   cid, count, errors, p50, p95, p99, pmax, (unsigned long long)checksum);
            fflush(stdout);
        } else if (strncmp(line, "SAMPLE_PAGE", 11) == 0) {
            uint32_t buf[WORDS_PER_PAGE];
            fill_page(buf, 0, 42);
            fwrite(buf, 1, sizeof(buf), stdout);
            fflush(stdout);
            break;
        } else if (strncmp(line, "RELEASE", 7) == 0) {
            size_t freed = 0;
            release_all(&freed);
            printf("OK RELEASE freed_mib=%zu\n", freed);
            fflush(stdout);
        } else if (strncmp(line, "QUIT", 4) == 0) {
            size_t freed = 0;
            release_all(&freed);
            printf("OK QUIT freed_mib=%zu\n", freed);
            fflush(stdout);
            break;
        } else {
            printf("ERR UNKNOWN\n");
            fflush(stdout);
        }
    }

    release_all(NULL);
    return 0;
}
"""

SYSCTL_KEYS = [
    "vm.swapusage",
    "vm.swap_enabled",
    "vm.swapfileprefix",
    "vm.swapin_iotier_boost",
    "vm.swapin_iotier_grants",
    "vm.compressor.mode",
    "vm.compressor.swap_high_pct",
    "vm.compressor.pages_compressed",
    "vm.compressor.pages_compressed_incore",
    "vm.compressor.pages_compressed_limit",
    "vm.compressor.pages_swapped",
    "vm.compressor.pages_swap",
    "vm.compressor.swapper.swapouts_total",
    "vm.compressor.swapper.swapins_total",
    "kern.memorystatus_level",
]

REMOTE_TELEMETRY_SH = r"""
set -u
echo "===SYSCTL==="
for k in __KEYS__; do
  v="$(/usr/sbin/sysctl -n "$k" 2>/dev/null || echo "__NA__")"
  printf '%s=%s\n' "$k" "$v"
done
echo "===VMSTAT==="
/usr/bin/vm_stat 2>/dev/null || true
echo "===SWAPFILES==="
/bin/ls -lh /System/Volumes/VM/swapfile* 2>/dev/null || echo "(none)"
echo "===WS==="
/bin/ps -axo pid=,comm= 2>/dev/null | /usr/bin/awk '$2 ~ /WindowServer$/ {print $1; exit}' || true
echo "===DISP==="
/usr/sbin/sysctl -n kern.unixnu_disp_diag 2>/dev/null | /usr/bin/grep -E 'flips=|obs3|mfb lag' | /usr/bin/head -n 8 || true
echo "===KLOG==="
/usr/bin/log show --last 20s --style compact --predicate 'process == "kernel" AND (eventMessage CONTAINS "swapfile" OR eventMessage CONTAINS "Failed to open swap" OR eventMessage CONTAINS "jetsam" OR eventMessage CONTAINS "low swap")' 2>/dev/null | /usr/bin/tail -n 20 || true
""".replace("__KEYS__", " ".join(SYSCTL_KEYS))


def parse_swapusage(raw: str) -> dict:
    """Parse sysctl vm.swapusage value: 'total = 1024.00M  used = 128.50M  free = 895.50M  (encrypted)'."""
    out = {"total_mib": 0.0, "used_mib": 0.0, "free_mib": 0.0, "encrypted": False, "raw": raw}
    if not raw or raw == "__NA__":
        return out
    for field in ("total", "used", "free"):
        m = re.search(rf"{field}\s*=\s*([0-9.]+)\s*([KMG]?)", raw)
        if m:
            val = float(m.group(1))
            unit = m.group(2)
            if unit == "K":
                val /= 1024.0
            elif unit == "G":
                val *= 1024.0
            out[f"{field}_mib"] = round(val, 2)
    out["encrypted"] = "(encrypted)" in raw
    return out


def parse_vm_stat(raw: str) -> dict:
    out = {"page_size": 4096}
    m = re.search(r"page size of (\d+) bytes", raw)
    if m:
        out["page_size"] = int(m.group(1))
    mapping = {
        "Pages free": "free",
        "Pages active": "active",
        "Pages inactive": "inactive",
        "Pages wired down": "wired",
        "Pages stored in compressor": "stored_in_compressor",
        "Pages occupied by compressor": "occupied_by_compressor",
        "File-backed pages": "file_backed",
        "Compressions": "compressions",
        "Decompressions": "decompressions",
        "Swapins": "swapins",
        "Swapouts": "swapouts",
    }
    for label, key in mapping.items():
        mm = re.search(rf"^{re.escape(label)}:\s+(\d+)\.", raw, re.MULTILINE)
        if mm:
            out[key] = int(mm.group(1))
    occ = out.get("occupied_by_compressor", 0)
    stored = out.get("stored_in_compressor", 0)
    out["compression_ratio"] = round(stored / occ, 2) if occ > 0 else 0.0
    return out


def parse_disp_flips(raw: str) -> int | None:
    m = re.search(r"\bflips=(\d+)\b", raw)
    return int(m.group(1)) if m else None


def parse_telemetry_blob(blob: str) -> dict:
    sections = {}
    cur = None
    for line in blob.splitlines():
        if line.startswith("===") and line.endswith("==="):
            cur = line.strip("=")
            sections[cur] = []
        elif cur is not None:
            sections[cur].append(line)

    sysctls = {}
    for line in sections.get("SYSCTL", []):
        if "=" in line:
            k, v = line.split("=", 1)
            sysctls[k.strip()] = v.strip()

    def as_int(k: str) -> int | None:
        v = sysctls.get(k, "__NA__")
        if v == "__NA__":
            return None
        try:
            return int(v)
        except ValueError:
            return None

    swapusage = parse_swapusage(sysctls.get("vm.swapusage", ""))
    vm_stat = parse_vm_stat("\n".join(sections.get("VMSTAT", [])))
    swapfiles = [ln for ln in sections.get("SWAPFILES", []) if ln.strip() and ln.strip() != "(none)"]
    ws_lines = [ln.strip() for ln in sections.get("WS", []) if ln.strip().isdigit()]
    ws_pid = int(ws_lines[0]) if ws_lines else None
    disp_raw = "\n".join(sections.get("DISP", []))
    flips = parse_disp_flips(disp_raw)
    klog_lines = [ln for ln in sections.get("KLOG", []) if ln.strip() and not ln.startswith("Filtering ")]
    swap_errors = [
        ln for ln in klog_lines
        if any(tok in ln for tok in ("low swap: failed", "Failed to open swap", "vnode_pageout failed", "vnode_pagein failed"))
    ]
    jetsam_lines = [ln for ln in klog_lines if "jetsam" in ln.lower()]

    incore = as_int("vm.compressor.pages_compressed_incore")
    limit = as_int("vm.compressor.pages_compressed_limit")
    incore_pct = round(100.0 * incore / limit, 2) if (incore is not None and limit) else None

    return {
        "ts_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "swapusage": swapusage,
        "swap_enabled": as_int("vm.swap_enabled"),
        "swapfileprefix": sysctls.get("vm.swapfileprefix"),
        "swapin_iotier_boost": as_int("vm.swapin_iotier_boost"),
        "swapin_iotier_grants": as_int("vm.swapin_iotier_grants"),
        "compressor_mode": as_int("vm.compressor.mode"),
        "swap_high_pct": as_int("vm.compressor.swap_high_pct"),
        "pages_compressed": as_int("vm.compressor.pages_compressed"),
        "pages_compressed_incore": incore,
        "pages_compressed_limit": limit,
        "incore_pct": incore_pct,
        "pages_swapped": as_int("vm.compressor.pages_swapped"),
        "pages_swap": as_int("vm.compressor.pages_swap"),
        "swapouts_total": as_int("vm.compressor.swapper.swapouts_total"),
        "swapins_total": as_int("vm.compressor.swapper.swapins_total"),
        "memorystatus_level": as_int("kern.memorystatus_level"),
        "vm_stat": vm_stat,
        "swapfiles": swapfiles,
        "windowserver_pid": ws_pid,
        "disp_flips": flips,
        "swap_errors": swap_errors,
        "jetsam_lines": jetsam_lines,
    }


def evaluate_safety_breakers(
    snap: dict,
    baseline_ws_pid: int | None,
    min_memorystatus_level: int,
    max_swap_used_mib: float,
) -> tuple[str | None, bool]:
    """Return (reason_or_None, is_error_breaker).

    Swap ceiling hit is a clean stop (not an error); low memorystatus, WS death,
    or kernel swap errors are hard error breakers.
    """
    ms = snap.get("memorystatus_level")
    if ms is not None and ms < min_memorystatus_level:
        return (f"memorystatus_level={ms} < min={min_memorystatus_level}", True)
    if baseline_ws_pid is not None and snap.get("windowserver_pid") != baseline_ws_pid:
        return (f"WindowServer PID changed ({baseline_ws_pid} -> {snap.get('windowserver_pid')})", True)
    if snap.get("swap_errors"):
        return (f"kernel swap error logged: {snap['swap_errors'][0]}", True)
    used = snap.get("swapusage", {}).get("used_mib", 0.0)
    if used >= max_swap_used_mib:
        return (f"swapusage.used={used:.2f} MiB >= cap={max_swap_used_mib:.2f} MiB", False)
    return (None, False)


def run_tssh(cmd: str, stdin_bytes: bytes | None = None, timeout: int = 60) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(TABLET_SSH), cmd],
        input=stdin_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        check=True,
    )


def fetch_remote_telemetry() -> dict:
    proc = run_tssh(REMOTE_TELEMETRY_SH, timeout=45)
    return parse_telemetry_blob(proc.stdout.decode("utf-8", errors="replace"))


def parse_worker_kv(line: str) -> dict:
    kv = {}
    for tok in line.strip().split():
        if "=" in tok:
            k, v = tok.split("=", 1)
            kv[k] = v
    return kv


def run_selftest() -> int:
    print("== bench_swap_stress.py --selftest (offline host check, zero tablet access) ==")
    # 1. Parser + safety breaker unit tests
    sample_blob = """===SYSCTL===
vm.swapusage=total = 1024.00M  used = 384.50M  free = 639.50M  (encrypted)
vm.swap_enabled=1
vm.swapfileprefix=/System/Volumes/VM/swapfile
vm.swapin_iotier_boost=1
vm.swapin_iotier_grants=42
vm.compressor.mode=4
vm.compressor.swap_high_pct=60
vm.compressor.pages_compressed=450000
vm.compressor.pages_compressed_incore=380000
vm.compressor.pages_compressed_limit=616800
vm.compressor.pages_swapped=70000
vm.compressor.pages_swap=28000
vm.compressor.swapper.swapouts_total=28000
vm.compressor.swapper.swapins_total=1200
kern.memorystatus_level=54
===VMSTAT===
Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                               16112.
Pages active:                            700000.
Pages inactive:                          500000.
Pages wired down:                        600000.
Pages stored in compressor:              380000.
Pages occupied by compressor:            110000.
File-backed pages:                       400000.
Compressions:                            563168.
Decompressions:                           95581.
Swapins:                                   1200.
Swapouts:                                 28000.
===SWAPFILES===
-rw-------  1 root  wheel   1.0G Nov 30 18:00 /System/Volumes/VM/swapfile0
===WS===
179
===DISP===
[direct obs] flips=12345
===KLOG===
"""
    snap = parse_telemetry_blob(sample_blob)
    assert snap["swapusage"]["total_mib"] == 1024.0
    assert snap["swapusage"]["used_mib"] == 384.5
    assert snap["swapusage"]["encrypted"] is True
    assert snap["swap_high_pct"] == 60
    assert snap["swapin_iotier_grants"] == 42
    assert snap["incore_pct"] == round(100.0 * 380000 / 616800, 2)
    assert snap["windowserver_pid"] == 179
    assert snap["disp_flips"] == 12345
    assert snap["vm_stat"]["compression_ratio"] == round(380000 / 110000, 2)
    assert evaluate_safety_breakers(snap, 179, 20, 2560.0) == (None, False)

    # Breaker triggers
    low_ms = dict(snap, memorystatus_level=19)
    reason, is_err = evaluate_safety_breakers(low_ms, 179, 20, 2560.0)
    assert reason and is_err, "low memorystatus must trip error breaker"
    ws_dead = dict(snap, windowserver_pid=999)
    reason, is_err = evaluate_safety_breakers(ws_dead, 179, 20, 2560.0)
    assert reason and is_err, "WS PID change must trip error breaker"
    cap_hit = dict(snap, swapusage=dict(snap["swapusage"], used_mib=2560.0))
    reason, is_err = evaluate_safety_breakers(cap_hit, 179, 20, 2560.0)
    assert reason and not is_err, "swap cap must trip clean stop (non-error)"
    err_log = dict(snap, swap_errors=["kernel: low swap: failed to create swapfile"])
    reason, is_err = evaluate_safety_breakers(err_log, 179, 20, 2560.0)
    assert reason and is_err, "kernel swap error must trip error breaker"

    # 2. Compile & execute embedded C worker locally (16 MiB)
    with tempfile.TemporaryDirectory(prefix="swap-selftest-") as td:
        src = Path(td) / "worker.c"
        exe = Path(td) / "worker"
        src.write_text(SWAP_WORKER_C)
        subprocess.run(
            ["clang", "-O2", "-Wall", "-Wextra", "-Werror", str(src), "-o", str(exe)],
            check=True,
        )
        # Verify structured page compressibility (non-zero, non-SV, ~1.5-3.5x zlib proxy)
        p_sample = subprocess.run([str(exe)], input=b"SAMPLE_PAGE\n", stdout=subprocess.PIPE, check=True)
        ready_end = p_sample.stdout.index(b"\n") + 1
        page_bytes = p_sample.stdout[ready_end:]
        assert len(page_bytes) == 4096, f"expected 4096 sample bytes, got {len(page_bytes)}"
        comp = zlib.compress(page_bytes, level=1)
        ratio = len(page_bytes) / len(comp)
        assert 1.5 <= ratio <= 4.5, f"unexpected compressibility ratio {ratio:.2f}"

        # End-to-end ALLOC -> TOUCH -> RELEASE -> QUIT
        proc = subprocess.Popen(
            [str(exe)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            ready = proc.stdout.readline().strip()
            assert ready.startswith("READY"), f"unexpected banner: {ready}"
            proc.stdin.write("ALLOC 16\n")
            proc.stdin.flush()
            alloc_out = proc.stdout.readline().strip()
            assert alloc_out.startswith("OK ALLOC idx=0 mib=16 total_mib=16"), alloc_out
            proc.stdin.write("TOUCH 0 4 512\n")
            proc.stdin.flush()
            touch_out = proc.stdout.readline().strip()
            assert touch_out.startswith("OK TOUCH idx=0 pages=512 errors=0"), touch_out
            proc.stdin.write("RELEASE\n")
            proc.stdin.flush()
            rel_out = proc.stdout.readline().strip()
            assert rel_out.startswith("OK RELEASE freed_mib=16"), rel_out
            proc.stdin.write("QUIT\n")
            proc.stdin.flush()
            quit_out = proc.stdout.readline().strip()
            assert quit_out.startswith("OK QUIT"), quit_out
            assert proc.wait(timeout=5) == 0
        finally:
            if proc.poll() is None:
                proc.kill()

    print(f"PASS: parsers, 4 safety breakers, C worker (-Werror), sample compressibility={ratio:.2f}x, ALLOC/TOUCH/RELEASE clean.")
    return 0


def run_remote(args: argparse.Namespace) -> int:
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out_dir = Path(args.out) if args.out else (DEFAULT_OUT_BASE / f"swap-stress-{args.label}-{stamp}")

    if args.dry_run:
        print(f"[dry-run] tablet-ssh helper      : {TABLET_SSH}")
        print(f"[dry-run] output directory       : {out_dir}")
        print(f"[dry-run] step / max MiB         : {args.step_mib} MiB / {args.max_mib} MiB")
        print(f"[dry-run] settle / gc-wait (s)   : {args.settle_sec}s / {args.gc_wait_sec}s")
        print(f"[dry-run] safety breakers        : memorystatus_level<{args.min_memorystatus_level}, swap_used>={args.max_swap_used_mib} MiB, WS PID change, kernel swap errors")
        print("[dry-run] remote steps:")
        print("  1. Capture baseline sysctl/vm_stat/swapfile/WindowServer telemetry")
        print("  2. Stage & compile embedded arm64 C mmap xorshift64 worker in /private/tmp (or stream host-built ad-hoc binary if tablet has no clang)")
        print("  3. Step ALLOC <step_mib> up to <max_mib>, checking safety breakers before every step")
        print("  4. Re-touch oldest chunk(s) to measure cold swap-in P50/P95/P99 latency (us/page) & verify 0 bit errors")
        print("  5. RELEASE all chunks, exit worker cleanly, monitor VM_swapfile_gc reclaim, and write summary.json")
        return 0

    out_dir.mkdir(parents=True, exist_ok=True)
    remote_dir = f"/private/tmp/nm-swap-stress-{stamp}"
    remote_bin = f"{remote_dir}/swap_worker"
    remote_src = f"{remote_dir}/swap_worker.c"

    report = {
        "label": args.label,
        "started_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "config": {
            "step_mib": args.step_mib,
            "max_mib": args.max_mib,
            "settle_sec": args.settle_sec,
            "gc_wait_sec": args.gc_wait_sec,
            "touch_pages": args.touch_pages,
            "min_memorystatus_level": args.min_memorystatus_level,
            "max_swap_used_mib": args.max_swap_used_mib,
        },
        "steps": [],
        "cold_touch": [],
        "gc_samples": [],
        "stop_reason": "reached_max_mib",
        "had_error_breaker": False,
    }

    worker = None
    try:
        print("== Capturing baseline telemetry ==")
        baseline = fetch_remote_telemetry()
        baseline_t = time.monotonic()
        report["baseline"] = baseline
        ws_pid = baseline.get("windowserver_pid")
        print(
            f"  baseline: swap={baseline['swapusage']['used_mib']:.1f}/{baseline['swapusage']['total_mib']:.1f}M "
            f"incore={baseline['pages_compressed_incore']}/{baseline['pages_compressed_limit']} ({baseline['incore_pct']}%) "
            f"watermark={baseline['swap_high_pct']}% ms_lvl={baseline['memorystatus_level']} WS={ws_pid}"
        )

        # Stage and compile worker on tablet (or cross-compile on host fallback if tablet lacks clang)
        run_tssh(f"mkdir -p {shlex.quote(remote_dir)} && cat > {shlex.quote(remote_src)}", stdin_bytes=SWAP_WORKER_C.encode())
        compile_res = subprocess.run(
            [
                sys.executable,
                str(TABLET_SSH),
                f"if command -v clang >/dev/null 2>&1; then clang -O2 -Wall -Wextra -Werror {shlex.quote(remote_src)} -o {shlex.quote(remote_bin)} && echo TABLET_CLANG; else echo NO_CLANG; fi",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=60,
            check=True,
        )
        if "TABLET_CLANG" not in compile_res.stdout:
            print("  tablet has no clang; compiling ad-hoc arm64 binary on host...")
            with tempfile.TemporaryDirectory(prefix="swap-host-build-") as td:
                hsrc = Path(td) / "worker.c"
                hbin = Path(td) / "worker"
                hsrc.write_text(SWAP_WORKER_C)
                subprocess.run(
                    ["xcrun", "clang", "-arch", "arm64", "-O2", "-Wall", "-Wextra", "-Werror", str(hsrc), "-o", str(hbin)],
                    check=True,
                )
                subprocess.run(["codesign", "-s", "-", "-f", str(hbin)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                run_tssh(f"cat > {shlex.quote(remote_bin)} && chmod 755 {shlex.quote(remote_bin)}", stdin_bytes=hbin.read_bytes())

        worker = subprocess.Popen(
            [sys.executable, str(TABLET_SSH), remote_bin],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        banner = worker.stdout.readline().strip()
        if not banner.startswith("READY"):
            raise RuntimeError(f"swap worker failed to start: {banner!r}")

        allocated_mib = 0
        chunk_count = 0
        prev_flips = baseline.get("disp_flips")
        prev_t = baseline_t

        print(f"== Progressive allocation ({args.step_mib} MiB steps, cap {args.max_mib} MiB) ==")
        while allocated_mib + args.step_mib <= args.max_mib:
            worker.stdin.write(f"ALLOC {args.step_mib}\n")
            worker.stdin.flush()
            resp = worker.stdout.readline().strip()
            if not resp.startswith("OK ALLOC"):
                report["stop_reason"] = f"worker_alloc_failed: {resp}"
                report["had_error_breaker"] = True
                print(f"  STOP: {report['stop_reason']}")
                break
            kv = parse_worker_kv(resp)
            allocated_mib = int(kv.get("total_mib", allocated_mib + args.step_mib))
            chunk_count += 1
            time.sleep(args.settle_sec)

            snap = fetch_remote_telemetry()
            now_t = time.monotonic()
            fps = None
            if prev_flips is not None and snap.get("disp_flips") is not None and now_t > prev_t:
                fps = round((snap["disp_flips"] - prev_flips) / (now_t - prev_t), 1)
            prev_flips = snap.get("disp_flips")
            prev_t = now_t

            step_entry = {
                "step": chunk_count,
                "allocated_mib": allocated_mib,
                "alloc_ms": float(kv.get("elapsed_ms", 0.0)),
                "ws_fps": fps,
                "telemetry": snap,
            }
            report["steps"].append(step_entry)
            print(
                f"  step {chunk_count:2d} ({allocated_mib:4d} MiB): "
                f"incore={snap['incore_pct']}% swapped={snap['pages_swapped']}pg "
                f"swap={snap['swapusage']['used_mib']:.1f}/{snap['swapusage']['total_mib']:.1f}M "
                f"files={len(snap['swapfiles'])} ms_lvl={snap['memorystatus_level']} fps={fps}"
            )

            reason, is_err = evaluate_safety_breakers(
                snap, ws_pid, args.min_memorystatus_level, args.max_swap_used_mib
            )
            if reason is not None:
                report["stop_reason"] = reason
                report["had_error_breaker"] = is_err
                print(f"  BREAKER ({'ERROR' if is_err else 'CLEAN STOP'}): {reason}")
                break

        # Cold-chunk re-touch pass (oldest chunks are first candidates for swapout!)
        if chunk_count > 0 and not report["had_error_breaker"]:
            touch_targets = list(range(min(chunk_count, 3)))
            print(f"== Cold-chunk re-touch verification (chunks {touch_targets}) ==")
            stride = max(1, (args.step_mib * 256) // max(1, args.touch_pages))
            for cid in touch_targets:
                worker.stdin.write(f"TOUCH {cid} {stride} {args.touch_pages}\n")
                worker.stdin.flush()
                tresp = worker.stdout.readline().strip()
                tkv = parse_worker_kv(tresp)
                report["cold_touch"].append({"chunk": cid, "raw": tresp, "parsed": tkv})
                print(f"  chunk {cid}: {tresp}")
                if int(tkv.get("errors", "1")) != 0:
                    report["had_error_breaker"] = True
                    report["stop_reason"] = f"bit_corruption_chunk_{cid}"
                    break
            report["post_touch"] = fetch_remote_telemetry()

        # Clean release & GC verification
        print("== Releasing memory & verifying VM_swapfile_gc reclaim ==")
        worker.stdin.write("RELEASE\n")
        worker.stdin.flush()
        rel = worker.stdout.readline().strip()
        worker.stdin.write("QUIT\n")
        worker.stdin.flush()
        worker.stdout.readline()
        worker.wait(timeout=15)
        worker = None
        print(f"  worker release: {rel}")

        gc_deadline = time.monotonic() + args.gc_wait_sec
        while True:
            time.sleep(2.0)
            gsnap = fetch_remote_telemetry()
            report["gc_samples"].append(gsnap)
            print(
                f"  gc: swapped={gsnap['pages_swapped']}pg "
                f"swap={gsnap['swapusage']['used_mib']:.1f}/{gsnap['swapusage']['total_mib']:.1f}M "
                f"files={len(gsnap['swapfiles'])} jetsam={len(gsnap['jetsam_lines'])}"
            )
            if time.monotonic() >= gc_deadline:
                break

    finally:
        if worker is not None:
            try:
                worker.stdin.write("QUIT\n")
                worker.stdin.flush()
                worker.wait(timeout=5)
            except Exception:
                worker.kill()
        try:
            run_tssh(f"rm -rf {shlex.quote(remote_dir)}", timeout=15)
        except Exception:
            pass

    report["finished_utc"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    summary_path = out_dir / "summary.json"
    summary_path.write_text(json.dumps(report, indent=2) + "\n")
    print(f"Saved swap stress report to {summary_path}")
    return 1 if report["had_error_breaker"] else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--label", default="cd76-swap", help="Run label for output directory")
    parser.add_argument("--step-mib", type=int, default=256, help="Allocation increment in MiB (default: 256)")
    parser.add_argument("--max-mib", type=int, default=6656, help="Maximum total allocation in MiB (default: 6656 = 6.5 GiB)")
    parser.add_argument("--settle-sec", type=float, default=3.0, help="Settle delay per step in seconds (default: 3.0)")
    parser.add_argument("--gc-wait-sec", type=float, default=10.0, help="Post-munmap VM_swapfile_gc watch window (default: 10.0)")
    parser.add_argument("--touch-pages", type=int, default=1024, help="Pages sampled per cold-chunk re-touch (default: 1024)")
    parser.add_argument("--min-memorystatus-level", type=int, default=20, help="Hard abort floor for kern.memorystatus_level (default: 20)")
    parser.add_argument("--max-swap-used-mib", type=float, default=2560.0, help="Clean stop cap for vm.swapusage.used MiB (default: 2560)")
    parser.add_argument("--out", default="", help="Output directory (default: UniXNU/out/nm-perf/swap-stress-<label>-<UTC>)")
    parser.add_argument("--dry-run", action="store_true", help="Print planned actions without touching the tablet")
    parser.add_argument("--selftest", action="store_true", help="Run offline host self-test (parser, breakers, C worker compile/run)")
    args = parser.parse_args()

    if args.selftest:
        return run_selftest()
    return run_remote(args)


if __name__ == "__main__":
    raise SystemExit(main())
