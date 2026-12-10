<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img alt="unixnu-huanmeng" src="assets/logo-light.svg" width="340">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/UniXNU/UniXNU"><img alt="Upstream UniXNU" src="https://img.shields.io/badge/upstream-UniXNU-111111?logo=github&logoColor=white"></a>
  <a href="https://unixnu.com"><img alt="Documentation" src="https://img.shields.io/badge/docs-unixnu.com-2A5BD7?logo=readthedocs&logoColor=white"></a>
  <a href="#status"><img alt="Device" src="https://img.shields.io/badge/device-Xiaomi%20Pad%206S%20Pro%20(sheng)-FF6900"></a>
  <a href="HANDOFF.md"><img alt="OS" src="https://img.shields.io/badge/OS-macOS%2027.3%20(26C5035r)-0A84FF"></a>
  <a href="#support"><img alt="Sponsor" src="https://img.shields.io/badge/sponsor-WeChat-07C160?logo=wechat&logoColor=white"></a>
</p>

<p align="center">
  English | <a href="README.zh-CN.md">简体中文</a>
</p>

# unixnu-huanmeng

> **Workspace note:** This repository is the workspace-level orchestration layer (handoff logs, design plans, build/diagnostic scripts, and the multi-repo pin manifest [`manifest/repos-sync.json`](manifest/repos-sync.json)). Every kernel, firmware, driver, and GPU checkout keeps its own independent git history and submits clean topic-branch PRs upstream to [UniXNU](https://github.com/UniXNU).

A personal development workspace for building, booting, and bringing up daily-usable **macOS 27.3 (`26C5035r`)** on the **Xiaomi Pad 6S Pro** (`sheng`, Qualcomm Snapdragon 8 Gen 2 / **SM8550**, **12 GiB DRAM**) using [UniXNU](https://github.com/UniXNU/UniXNU) and [NativeMetal](https://github.com/UniXNU/NativeMetal).

The workspace keeps local 12 GiB hardware integration strictly separated from upstream-ready work: reusable improvements are upstreamed as self-contained pull requests, while this repository tracks hardware verification evidence in [`HANDOFF.md`](HANDOFF.md) and pins reproducible fork snapshots in [`manifest/repos-sync.json`](manifest/repos-sync.json).

**🎉 Latest:** **NativeMetal** Adreno 740 acceleration now reaches **`19.06 Avg FPS`** (`Min/Max 12.90/28.92`) in Cyberpunk 2077 (`1024×768`, FSR2 Performance) on hardware via SM8550 GPU LLCC, SYSMEM+LRZ routing, lock-free submit splitting, B2T A2D blits, and FastSync UCHE optimizations; bidirectional same-Apple-ID **AirDrop** (`awdl0` + `en0` coexistence), **528 Mbps** peak / **443 Mbps** single-stream WCN7850 Wi-Fi (`39.7 GB` zero-error soak), native Apple **`MTCompactV7` multi-touch trackpad**, and wallpaper-first ordered session restore are also working on hardware.

Upstream documentation: [unixnu.com](https://unixnu.com). Current hardware milestone and open TODOs: [`HANDOFF.md`](HANDOFF.md).

## Status

Verified hardware behavior is kept strictly separate from host-only verification (`Not run on hardware`).

| Subsystem | Status | Highlights |
| --- | --- | --- |
| **Boot & Memory** | Hardware verified | 12 GiB dynamic ABL memory map (`uefi-sheng`) + 9 GiB `DarwinBoot` window reclaim → **10.32 GiB** usable RAM |
| **GPU (`NativeMetal` / A740)** | Hardware verified | Default `gpu_backend = "native"` on Adreno 740 + SM8550 GPU LLCC; desktop + Cyberpunk 2077 (`1024×768` FSR2 Performance **`19.06 Avg FPS`**, `Min/Max 12.90/28.92`) |
| **CPU & Thermal** | Hardware verified | SM8550 ACV BCM + LMh CPUFreq + `VDD_APC1` anti-LMh soft cap + thermal charging bypass, P-core SPI routing, display-wait GPU DCVS, multi-source `ThermalLevel` ([#171](https://github.com/UniXNU/UniXNU-sheng/pull/171) merged) |
| **Wi-Fi / AirDrop / AirPlay** | Hardware verified | WCN7850 `528.3 Mbps` smoke / `443.0 Mbps` single-stream TCP (`39.7 GB` zero-error soak), bidirectional AirDrop over `awdl0` alongside live `en0`, AirPlay 4:2:0 / SW H.264 defaults |
| **Input & Audio** | Hardware verified | Native built-in Apple `MTCompactV7` multi-touch trackpad, Novatek touch, Focus Pen & Smart Pen Gen 2 (magnetic charge + BLE pressure), ADSP / CS35L43 audio + mic, Bluetooth |
| **Power & Sleep** | Hardware verified | `platform-sleep=1` WFI suspend & power-key wake with Wi-Fi / BT / SSH survival; AC sync & SM8550 `smart_chg` bypass ([#174](https://github.com/UniXNU/UniXNU-sheng/pull/174)) |
| **macOS Services & UX** | Hardware verified (FairPlay Phase B host-only) | Apple ID sign-in ([#324](https://github.com/UniXNU/UniXNU/pull/324) merged), App Store, wallpaper-first lightweight-first session restorer ([#352](https://github.com/UniXNU/UniXNU/pull/352)), Music.app Widevine bridge ([#334](https://github.com/UniXNU/UniXNU/pull/334)); native FairPlay Phase B host-verified |
| **Fingerprint & Lock Screen** | Partial (hardware bring-up / host tests) | FPC1020 + QSEE TA + shared UFS RPMB listener verified on hardware; macOS soft screen-lock latch (`AppleKeyStoreState`) host-verified |

## Repositories

Top-level repositories managed alongside this workspace (all 19 repositories synced to branch `huanmeng/sync-20261210` and pinned in [`manifest/repos-sync.json`](manifest/repos-sync.json)):

| Repository | Upstream | Fork (`zus12873`) | Contents |
| --- | --- | --- | --- |
| `UniXNU` | [UniXNU/UniXNU](https://github.com/UniXNU/UniXNU) | [zus12873/UniXNU](https://github.com/zus12873/UniXNU) | Build system, macOS 27.3 profile, prelink closure, session restorer, AirDrop/Music compatibility addons |
| `UniXNU-sheng` | [UniXNU/UniXNU-sheng](https://github.com/UniXNU/UniXNU-sheng) | [zus12873/UniXNU-sheng](https://github.com/zus12873/UniXNU-sheng) | Xiaomi Pad 6S Pro (`sheng`) board drivers: Wi-Fi/`awdl0`, `MTCompactV7` trackpad, stylus, fingerprint, audio, thermal, sleep |
| `UniXNU-sm8550-common` | [UniXNU/UniXNU-sm8550-common](https://github.com/UniXNU/UniXNU-sm8550-common) | [zus12873/UniXNU-sm8550-common](https://github.com/zus12873/UniXNU-sm8550-common) | Shared SM8550 SoC definitions (tracks `upstream/main`) |
| `uefi-sheng` | [UniXNU/uefi-sheng](https://github.com/UniXNU/uefi-sheng) | [zus12873/uefi-sheng](https://github.com/zus12873/uefi-sheng) | Mu-Silicium UEFI firmware with 12 GiB dynamic ABL memory map and 9 GiB window reclaim |
| `NativeMetal` | [UniXNU/NativeMetal](https://github.com/UniXNU/NativeMetal) | [zus12873/NativeMetal](https://github.com/zus12873/NativeMetal) | Native Adreno 740 Metal driver stack (`upstream/2077` + A740 fixes) |
| `LLM-Docs` | [UniXNU/LLM-Docs](https://github.com/UniXNU/LLM-Docs) | [zus12873/LLM-Docs](https://github.com/zus12873/LLM-Docs) | Cross-session UniXNU technical documentation mirror |

<details>
<summary>Driver &amp; kit submodules pinned in <code>manifest/repos-sync.json</code> (13 repositories, branch <code>huanmeng/sync-20261210</code>)</summary>

| Submodule Path | Fork (`zus12873`) | Scope |
| --- | --- | --- |
| `UniXNU/drivers/Adreno740` | [zus12873/Adreno740](https://github.com/zus12873/Adreno740) | Bounded `snapshot()` IB scan, Method 21 `SubmitManifestFlex`, display fence wake |
| `UniXNU/drivers/AdrenoMetal` | [zus12873/AdrenoMetal](https://github.com/zus12873/AdrenoMetal) | Fallback `m2v` Metal frontend optimizations, HDR argument encoder |
| `UniXNU/drivers/AppleKeyStoreState` | [zus12873/AppleKeyStoreState](https://github.com/zus12873/AppleKeyStoreState) | macOS soft screen-lock latch (`sel 8/32` → `sel 9`) |
| `UniXNU/drivers/ArmCpu` | [zus12873/ArmCpu](https://github.com/zus12873/ArmCpu) | Post-SMP round-robin peripheral SPI IRQ routing to P-cores |
| `UniXNU/drivers/DarwinBoot` | [zus12873/DarwinBoot](https://github.com/zus12873/DarwinBoot) | 9 GiB memory window, `/chosen/darwinboot-memory-floor`, HOB recovery |
| `UniXNU/drivers/GopFramebuffer` | [zus12873/GopFramebuffer](https://github.com/zus12873/GopFramebuffer) | Display-wait GPU DCVS wakeup hint, lock-free ring fence fallback |
| `UniXNU/drivers/SoftwareAES` | [zus12873/SoftwareAES](https://github.com/zus12873/SoftwareAES) | Per-device FairPlay key derivation & refusal telemetry |
| `UniXNU/kits/XnuPrelink` | [zus12873/XnuPrelink](https://github.com/zus12873/XnuPrelink) | Prune `IOKitPersonalities` targeting bundles outside prelink closure |
| `UniXNU-sheng/drivers/Ath12kWifi` | [zus12873/Ath12kWifi](https://github.com/zus12873/Ath12kWifi) | WCN7850 AWDL/AirDrop engine, nonblocking ROC, HE MCS 12/13 clamp, high-throughput datapath |
| `UniXNU-sheng/drivers/QcaBluetooth` | [zus12873/QcaBluetooth](https://github.com/zus12873/QcaBluetooth) | 2.4 GHz Wi-Fi/AWDL LE scan window & duty-cycle coexistence cap |
| `UniXNU-sheng/drivers/ShengHidInput` | [zus12873/ShengHidInput](https://github.com/zus12873/ShengHidInput) | Focus Pen & Xiaomi Smart Pen Gen 2 BLE/digitizer support |
| `UniXNU-sheng/drivers/ShengNovatekTouch` | [zus12873/ShengNovatekTouch](https://github.com/zus12873/ShengNovatekTouch) | Common-mode noise isolation, lid/hover reference rebuild |
| `UniXNU-sheng/drivers/ShengUfs` | [zus12873/ShengUfs](https://github.com/zus12873/ShengUfs) | Cached coherent CPU mapping for WCN7850 DMA window; shared RPMB pass-through |

</details>

## Upstream Pull Requests

### Open

- **AirDrop, AirPlay & WCN7850 Wi-Fi stack (5-repo series)**:
  [UniXNU#354](https://github.com/UniXNU/UniXNU/pull/354) ·
  [ShengUfs#15](https://github.com/UniXNU/ShengUfs/pull/15) ·
  [Ath12kWifi#18](https://github.com/UniXNU/Ath12kWifi/pull/18) ·
  [QcaBluetooth#7](https://github.com/UniXNU/QcaBluetooth/pull/7) ·
  [UniXNU-sheng#178](https://github.com/UniXNU/UniXNU-sheng/pull/178)
- **Native built-in Apple multitouch trackpad (3-repo series)**:
  [XnuPrelink#10](https://github.com/UniXNU/XnuPrelink/pull/10) ·
  [UniXNU#355](https://github.com/UniXNU/UniXNU/pull/355) ·
  [UniXNU-sheng#179](https://github.com/UniXNU/UniXNU-sheng/pull/179)
- **Desktop UX, Power & GPU**:
  [UniXNU#352](https://github.com/UniXNU/UniXNU/pull/352) (ordered session restorer) ·
  [UniXNU-sheng#174](https://github.com/UniXNU/UniXNU-sheng/pull/174) (battery & `smart_chg` bypass) ·
  [UniXNU#334](https://github.com/UniXNU/UniXNU/pull/334) (Music.app Widevine EME+MSE bridge) ·
  [Adreno740#33](https://github.com/UniXNU/Adreno740/pull/33) / [#34](https://github.com/UniXNU/Adreno740/pull/34)

<details>
<summary>Selected merged upstream PRs</summary>

- **NativeMetal & GPU Docs**: [NativeMetal#61](https://github.com/UniXNU/NativeMetal/pull/61)–[#64](https://github.com/UniXNU/NativeMetal/pull/64), [#1](https://github.com/UniXNU/NativeMetal/pull/1)–[#9](https://github.com/UniXNU/NativeMetal/pull/9), [#12](https://github.com/UniXNU/NativeMetal/pull/12)–[#18](https://github.com/UniXNU/NativeMetal/pull/18), [LLM-Docs#2](https://github.com/UniXNU/LLM-Docs/pull/2), [#8](https://github.com/UniXNU/LLM-Docs/pull/8)
- **Apple ID / FairPlay**: [XnuPrelink#8](https://github.com/UniXNU/XnuPrelink/pull/8), [SoftwareAES#3](https://github.com/UniXNU/SoftwareAES/pull/3), [UniXNU#324](https://github.com/UniXNU/UniXNU/pull/324), [UniXNU-sheng#150](https://github.com/UniXNU/UniXNU-sheng/pull/150)
- **Board, Thermal, Wi-Fi & Display**: [UniXNU-sheng#171](https://github.com/UniXNU/UniXNU-sheng/pull/171), [#149](https://github.com/UniXNU/UniXNU-sheng/pull/149), [Ath12kWifi#13](https://github.com/UniXNU/Ath12kWifi/pull/13), [GopFramebuffer#11](https://github.com/UniXNU/GopFramebuffer/pull/11), [UniXNU#307](https://github.com/UniXNU/UniXNU/pull/307)

</details>

## Quick Start

```sh
git clone https://github.com/zus12873/unixnu-huanmeng.git
cd unixnu-huanmeng

# Restore the pinned multi-repo snapshot (pass --skip-edk2-submodules if not rebuilding UEFI)
python3 scripts/sync-workspace.py --restore
python3 scripts/sync-workspace.py --verify --check-remote

# Check host toolchain and build macOS 27.3 kernel + payload (always pass --os macos-27)
./scripts/check-env.sh
cd UniXNU
NATIVE_METAL_DIR="$PWD/../NativeMetal" ./unixnu build kernel payload \
  --os macos-27 \
  --data-ramdisk <output>/runtime/data.dbr
```

See [`scripts/bootstrap.sh`](scripts/bootstrap.sh) for bootstrapping clean upstream checkouts, and [unixnu.com/building](https://unixnu.com/building) for full build prerequisites.

## Documentation & Compliance

| Path | Contents |
| --- | --- |
| [`HANDOFF.md`](HANDOFF.md) | Live milestone log, hardware test data, retained boot images, and open TODOs |
| [`CLAUDE.md`](CLAUDE.md) | Workspace rules, branching & upstream PR checklist (`porting-record`, `LLM-Docs`), safety boundaries |
| [`manifest/repos-sync.json`](manifest/repos-sync.json) | Pinned commit manifest across workspace repositories and submodules |
| [`docs/`](docs/) | Design specs, implementation plans (`docs/superpowers/`), issue analyses, benchmarks, and history archive |

**Free, open-source, and compliant:** This repository never distributes Apple OS files (IPSW/DMG), vendor proprietary firmware (`WCN7850`, `devauth.mbn`, `fpcsheng.mbn`, UEFI blobs), prebuilt boot images (`*.img` / `*.dbr`), device-specific root policies, `unique_chip_id`, SSH keys, or private network identifiers.

## Acknowledgements

Built on top of and inspired by:

- [UniXNU](https://github.com/UniXNU/UniXNU) and [UniXNU/NativeMetal](https://github.com/UniXNU/NativeMetal)
- [macOS-DroidVM](https://github.com/Droid-VM/macOS-DroidVM) for the foundational macOS 27 kernel patch set and Data seed setup
- [CrossDarwin](https://github.com/CrossDarwin) and community contributors exploring SM8550 / Adreno 740 graphics and scheduling

## Support

If this project or its upstream contributions helped you, feel free to buy me a coffee via WeChat.

<img src="assets/sponsor-wechat.jpg" alt="WeChat Sponsor QR Code — huanmeng" width="260">
