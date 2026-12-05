#!/usr/bin/env python3
"""Print the non-code __TEXT bytes of com.apple.kernel in a kernel fileset and the margin left under 0x1db000.

Usage: kernel-text-budget.py <kernel.macho>...  The margin must stay positive (cd88 builds keep ~10.7 KB).
"""
import struct, sys
def parse(path):
    d = open(path, 'rb').read()
    def lcs(off):
        magic, cpu, sub, ftype, ncmds, sizeofcmds, flags, res = struct.unpack_from('<IiiIIIII', d, off)
        p = off + 32
        for _ in range(ncmds):
            cmd, size = struct.unpack_from('<II', d, p)
            yield cmd, p, size
            p += size
    # find fileset entry com.apple.kernel
    for cmd, p, size in lcs(0):
        if cmd == 0x80000035:  # LC_FILESET_ENTRY
            vmaddr, fileoff, nameoff = struct.unpack_from('<QQI', d, p + 8)
            name = d[p + nameoff:d.index(b'\0', p + nameoff)].decode()
            if name == 'com.apple.kernel':
                tot = 0; secs = []
                for c2, q, s2 in lcs(fileoff):
                    if c2 == 0x19:
                        segname = d[q+8:q+24].rstrip(b'\0').decode()
                        nsects = struct.unpack_from('<I', d, q + 64)[0]
                        for i in range(nsects):
                            so = q + 72 + i * 80
                            sect = d[so:so+16].rstrip(b'\0').decode(); seg = d[so+16:so+32].rstrip(b'\0').decode()
                            size_ = struct.unpack_from('<Q', d, so + 40)[0]
                            if seg == '__TEXT' and sect != '__text':
                                tot += size_; secs.append((sect, size_))
                return tot, secs
    return None, None
for path in sys.argv[1:]:
    tot, secs = parse(path)
    print(path.split('/')[-1], tot, hex(tot) if tot else None, 'margin', (0x1db000 - tot) if tot else None)
