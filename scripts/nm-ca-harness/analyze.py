#!/usr/bin/env python3
"""Analyze raw BGRA8 dumps from ca_scenes.js: write PNGs and report shape metrics (stdlib only)."""
import math
import struct
import sys
import zlib
from pathlib import Path

W = H = 256


def write_png(path: Path, bgra: bytes) -> None:
    rows = []
    for y in range(H):
        row = bytearray(b"\x00")
        for x in range(W):
            b, g, r, a = bgra[(y * W + x) * 4:(y * W + x) * 4 + 4]
            row += bytes((r, g, b, a))
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", raw) + chunk(b"IEND", b"")
    path.write_bytes(png)


def lum(bgra, x, y):
    b, g, r, _ = bgra[(y * W + x) * 4:(y * W + x) * 4 + 4]
    return (r + g + b) / 3.0


def dark_count(bgra):
    return sum(1 for y in range(H) for x in range(W) if lum(bgra, x, y) < 128)


def main():
    d = Path(sys.argv[1])
    for raw in sorted(d.glob("*.raw")):
        bgra = raw.read_bytes()
        if len(bgra) != W * H * 4:
            print(f"{raw.name}: bad size {len(bgra)}")
            continue
        write_png(raw.with_suffix(".png"), bgra)
        n = dark_count(bgra)
        name = raw.stem
        if name == "circle":
            exp_c, exp_d = math.pi * 100 ** 2, 2 * 100 ** 2
            probe = lum(bgra, 128 + 64, 128 + 64)  # inside circle, outside inscribed diamond
            print(f"circle: dark={n} circle~{exp_c:.0f} diamond~{exp_d:.0f} probe45={probe:.0f} "
                  f"-> {'CIRCLE' if probe < 128 and abs(n - exp_c) < 1500 else 'WRONG'}")
        elif name in ("rrect", "rrect_mask", "rrect_path"):
            exp_r = 200 ** 2 - (4 - math.pi) * 60 ** 2
            exp_ch = 200 ** 2 - 4 * (60 ** 2) / 2
            probe = lum(bgra, 53, 53)  # inside the corner arc, outside a 45-degree chamfer
            print(f"{name}: dark={n} rounded~{exp_r:.0f} chamfer~{exp_ch:.0f} probe={probe:.0f} "
                  f"-> {'ROUNDED' if probe < 128 and abs(n - exp_r) < 1500 else 'WRONG'}")
        elif name == "shadow":
            ramp = [round(lum(bgra, 178 + k, 128)) for k in (1, 4, 8, 12, 16, 24)]
            soft = len(set(ramp)) >= 4 and ramp[0] < ramp[-1]
            print(f"shadow: luminance right of edge at +1,+4,+8,+12,+16,+24px = {ramp} "
                  f"-> {'SOFT' if soft else 'WRONG'}")
        elif name == "text":
            print(f"text: dark pixels={n} -> {'TEXT DRAWN' if n > 300 else 'WRONG (no text)'}")
        else:
            print(f"{name}: dark={n}")


if __name__ == "__main__":
    main()
