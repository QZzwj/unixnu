// Replay a failed in-process emit dumped by the driver (cd80, NativeMetal 1d0f0ee+) on the host.
//
//   build: scripts/nm-diag/build_replay.sh            (compiles NativeMetal pm4-a740 + this file)
//   run:   out/replay_emit_dump <emit-fail-PID-N.bin> [more.bin ...]
//
// Dump layout (little endian): "NMEMITF1", u64 address-space generation, u32 status seen on the
// device, u32 max_dwords_per_ib, u32 max_bo_refs_per_ib, u32 max_relocs_per_ib, u32 max_segments,
// u32 flags, then the raw CommandBatch bytes. NM_OFF=<mask> in the environment applies the kill
// switch exactly as on the device.
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

#include "pm4_a740/pm4_a740_cabi.h"

static bool read_file(const char *path, std::vector<uint8_t> &out) {
    FILE *f = std::fopen(path, "rb");
    if (!f) return false;
    uint8_t buf[65536];
    size_t n;
    while ((n = std::fread(buf, 1, sizeof(buf), f)) > 0) out.insert(out.end(), buf, buf + n);
    std::fclose(f);
    return true;
}

static uint32_t rd32(const uint8_t *p) { uint32_t v; std::memcpy(&v, p, 4); return v; }
static uint64_t rd64(const uint8_t *p) { uint64_t v; std::memcpy(&v, p, 8); return v; }

int main(int argc, char **argv) {
    if (argc < 2) {
        std::fprintf(stderr, "usage: %s emit-fail-PID-N.bin ...\n", argv[0]);
        return 2;
    }
    int failures = 0;
    for (int a = 1; a < argc; ++a) {
        std::vector<uint8_t> d;
        if (!read_file(argv[a], d) || d.size() < 40 || std::memcmp(d.data(), "NMEMITF1", 8) != 0) {
            std::printf("%s: not an NMEMITF1 dump\n", argv[a]);
            ++failures;
            continue;
        }
        const uint64_t as_gen = rd64(d.data() + 8);
        const int32_t device_status = static_cast<int32_t>(rd32(d.data() + 16));
        NmPm4EmitConfig cfg{};
        cfg.max_dwords_per_ib = rd32(d.data() + 20);
        cfg.max_bo_refs_per_ib = rd32(d.data() + 24);
        cfg.max_relocs_per_ib = rd32(d.data() + 28);
        cfg.max_segments = rd32(d.data() + 32);
        cfg.flags = rd32(d.data() + 36);
        const uint8_t *batch = d.data() + 40;
        const size_t batch_len = d.size() - 40;
        NmPm4SegmentedResult res{};
        const NmEmitStatus st = nm_pm4_a740_emit_batch_inprocess(batch, batch_len, as_gen, &cfg, &res);
        char site[96] = "-";
        uint32_t ci = UINT32_MAX, op = 0;
        const int got = nm_pm4_a740_take_last_failure(site, sizeof(site), &ci, &op);
        std::printf("%s: device_status=%d host_status=%d site=%s ci=%ld op=%u words=%u segs=%u "
                    "cfg={dw=%u bo=%u rel=%u seg=%u flags=0x%x} batch_bytes=%zu\n",
                    argv[a], device_status, static_cast<int>(st), got ? site : "-",
                    got ? static_cast<long>(ci) : -1L, op, res.word_count, res.segment_count,
                    cfg.max_dwords_per_ib, cfg.max_bo_refs_per_ib, cfg.max_relocs_per_ib, cfg.max_segments,
                    cfg.flags, batch_len);
        if (st != NM_EMIT_OK) ++failures;
        nm_pm4_a740_result_free(&res);
    }
    return failures == 0 ? 0 : 1;
}
