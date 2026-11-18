// Names the functions and Objective-C selectors behind call stubs in this Mac's dyld shared cache.
// lldb cannot read the stub islands of a framework without a live process; this program reads them from its own
// address space, where the same cache is mapped. Arguments: unslid addresses in hex, as lldb prints them.
// Used by pk-disasm.sh. Build: cc -arch arm64 -o dsc-stubs dsc-stubs.c
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <dlfcn.h>
#include <mach-o/dyld.h>
static int64_t sx(uint64_t v, int bits) { return (int64_t)(v << (64 - bits)) >> (64 - bits); }
int main(int argc, char **argv) {
    dlopen("/System/Library/PrivateFrameworks/PackageKit.framework/PackageKit", RTLD_LAZY);
    intptr_t slide = 0;
    for (uint32_t i = 0; i < _dyld_image_count(); ++i)
        if (strstr(_dyld_get_image_name(i), "libSystem.B.dylib")) slide = _dyld_get_image_vmaddr_slide(i);
    for (int a = 1; a < argc; ++a) {
        uint64_t unslid = strtoull(argv[a], NULL, 16), pc = unslid + slide;
        const uint32_t *in = (const uint32_t *)pc;
        printf("%s:", argv[a]);
        uint64_t reg[32] = {0};
        for (int k = 0; k < 4; ++k) {
            uint32_t w = in[k]; uint64_t at = pc + 4 * k;
            if ((w & 0x9f000000) == 0x90000000) {            /* adrp */
                uint64_t imm = ((uint64_t)((w >> 5) & 0x7ffff) << 2) | ((w >> 29) & 3);
                reg[w & 31] = (at & ~0xfffULL) + (sx(imm, 21) << 12);
            } else if ((w & 0xffc00000) == 0x91000000) {     /* add xd, xn, #imm */
                reg[w & 31] = reg[(w >> 5) & 31] + ((w >> 10) & 0xfff);
                int d = w & 31;
                if (d == 1) printf(" selector \"%s\"", (const char *)reg[1]);
                else { Dl_info info; if (dladdr((void *)reg[d], &info) && info.dli_sname) printf(" function %s", info.dli_sname); }
            } else if ((w & 0xffc00000) == 0xf9400000) {     /* ldr xt, [xn, #imm] */
                uint64_t p = reg[(w >> 5) & 31] + (((w >> 10) & 0xfff) << 3);
                uint64_t v = *(const uint64_t *)p; int t = w & 31;
                if (t == 1) printf(" selector \"%s\"", (const char *)(v & 0x7fffffffffffULL));
                else { Dl_info info; void *f = (void *)(v & 0x7fffffffffffULL); if (dladdr(f, &info) && info.dli_sname) printf(" function %s", info.dli_sname); }
            } else if ((w & 0xfc000000) == 0x14000000) {     /* b */
                uint64_t t = at + (sx(w & 0x3ffffff, 26) << 2); Dl_info info;
                if (dladdr((void *)t, &info) && info.dli_sname) printf(" -> %s", info.dli_sname);
            }
        }
        printf("\n");
    }
    return 0;
}
