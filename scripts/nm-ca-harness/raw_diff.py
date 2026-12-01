#!/usr/bin/env python3
"""Compare two directories of <name>_<w>x<h>.rgba dumps (ci_render_compare.js) pixel by pixel.

Usage: raw_diff.py REF_DIR TEST_DIR [--thresh 24] [--map OUT_DIR]
Per file: max channel difference, pixels over the threshold, and the columns/rows where those pixels cluster
(a vertical or horizontal line shows up as one column/row holding most of them). --map writes a PGM per file
marking bad pixels in white.
"""
import argparse
import os
import re
import sys


def load(path):
    with open(path, 'rb') as fh:
        return fh.read()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ref')
    ap.add_argument('test')
    ap.add_argument('--thresh', type=int, default=24)
    ap.add_argument('--map', default='')
    a = ap.parse_args()
    names = sorted(n for n in os.listdir(a.ref) if n.endswith('.rgba'))
    if not names:
        sys.exit('no .rgba files in ' + a.ref)
    bad_total = 0
    for n in names:
        m = re.search(r'_(\d+)x(\d+)\.rgba$', n)
        w, h = int(m.group(1)), int(m.group(2))
        tp = os.path.join(a.test, n)
        if not os.path.exists(tp):
            print(f'{n}: missing in test')
            bad_total += 1
            continue
        r, t = load(os.path.join(a.ref, n)), load(tp)
        if len(r) != len(t):
            print(f'{n}: size differs {len(r)} vs {len(t)}')
            bad_total += 1
            continue
        maxd = 0
        bad = 0
        cols = [0] * w
        rows = [0] * h
        mask = bytearray(w * h)
        for i in range(w * h):
            o = i * 4
            d = max(abs(r[o] - t[o]), abs(r[o + 1] - t[o + 1]), abs(r[o + 2] - t[o + 2]), abs(r[o + 3] - t[o + 3]))
            if d > maxd:
                maxd = d
            if d > a.thresh:
                bad += 1
                cols[i % w] += 1
                rows[i // w] += 1
                mask[i] = 255
        topc = sorted(range(w), key=lambda c: -cols[c])[:4]
        topr = sorted(range(h), key=lambda q: -rows[q])[:4]
        line = f'{n}: max {maxd}, >{a.thresh}: {bad}/{w * h}'
        if bad:
            line += ' cols ' + ' '.join(f'{c}:{cols[c]}' for c in topc if cols[c]) + ' rows ' + ' '.join(f'{q}:{rows[q]}' for q in topr if rows[q])
        print(line)
        bad_total += 1 if bad else 0
        if a.map and bad:
            os.makedirs(a.map, exist_ok=True)
            with open(os.path.join(a.map, n.replace('.rgba', '.pgm')), 'wb') as fh:
                fh.write(f'P5 {w} {h} 255\n'.encode() + bytes(mask))
    print(f'files with differences: {bad_total}/{len(names)}')


if __name__ == '__main__':
    main()
