# cd88l AirPlay Active-Sender Freeze & AirDrop Discovery Fix Plan

Date: 2026-12-04  
Target: Xiaomi Pad 6S Pro (`sheng`, SM8550, 12 GiB) — macOS 27.3 (`26C5035r`)  
Baseline: `UniXNU @ ada8cd4` (`GopFramebuffer @ 5fbe9d1`), `UniXNU-sheng @ 2ac1a6b` (preserving `cd89c` power/charge fixes `cb7cb1b` + `2ac1a6b`), `Ath12kWifi @ 17e0ae8`, Mode B Dolby DAP audio (`SHENG_STOCK_AUDIO_MANIFEST`).

## Upstream Check
- Searched `UniXNU/*` (`gh search prs --owner UniXNU` for `swap_end`, `mirror`, `awdl`, `airdrop`), `UniXNU/drivers/GopFramebuffer` (`5fbe9d1`), `UniXNU-sheng/drivers/Ath12kWifi` (`17e0ae8`), `CrossDarwin/*`, and `rponeawa/*`: **checked, none** (`UniXNU#328` only denies `wifip2pd` for sleep; no upstream scaled-mirror `validateSwap` fix, AWDL 60 Hz event-storm fix, `NW_AWDL_TLV_CHANSEQ` `0x12` fix, or `wifip2pd` AF RX/TX service bridge).

## Proven Root Causes (From `cd88k-on` Live Logs + `26C5035r` Disassembly)

### 1. AirPlay Active Sender Host Screen Freeze (`GopFramebuffer`)
- `cd88e`'s `colorRemapMode=0` + `QuartzCore` `5dfde50` unblocked `MetalContext::copy_surface()`, so WindowServer now submits mirrored frames to Display 1 (`3048x2032` native panel switched to `Mode 37 [1920x1080]` while cloning `Display 2` AirPlay virtual display `1920x1080 @ 30 Hz`).
- Disassembly of `26C5035r` `IOMobileFramebufferLegacy::swap_submit` (`0xfffffe000ac2ad48` → `0xfffffe000ac2af28`) proves that returning `false` from `NativeLegacyDisplay::validateSwap()` logs `verify_swap failed for swap id: %d` and returns `kIOReturnBadArgument (0xe00002c2)`.
- `NativeLegacyDisplay::publishDisplayAttributes()` advertises `IOMFBScalingLimits = {RGBLayer_MinScaleFraction: 4, RGBLayer_MaxScale: 4}` (enabling scaled modes like `Mode 37 [1920x1080]`), while `NativeLegacyDisplay::validateSwap()` (`NativeLegacyDisplay.cpp:1975-1996`) hard-rejects any swap whose `srcRect`/`dstRect` is not `(0, 0, 3048, 2032)` or whose surface is smaller than `3048x2032`, causing 949/949 consecutive `display 1 swap_end returned error e00002c2` errors and freezing the tablet screen solid for the entire mirroring session.

### 2. AirPlay Receiver Freeze After 4 Frames & `en0` Wi-Fi Stall (`Ath12kWifi` + `UniXNU-sheng`)
- **Bug 2A (`WifiAwdlCore.h:555-572`)**: `AWDL_PEER_TRAFFIC_REGISTRATION (164)` blindly incremented `peer_traffic_active++` for every `active=1` call, including infrastructure-only coexistence transactions (`Active AirPlay over Infrastructure`, `Media Playing`, `AirPlay Sink Mode`). When `Fast AWDL Discovery` expired 1 s into mirroring (`23:39:32.993`), `peer_traffic_active` remained `> 0` and immediately re-enabled `awdl0` mid-AirPlay (`23:39:32.996`).
- **Bug 2B (`nw_awdl_bridge.c:815-825`)**: `nw_awdl_bridge_step()` fired `g_awdl_events.state_changed()` → `SHENG_A80211_EV_AWDL_SYNC_STATE` whenever `slot_freq != rt->last_slot_freq` (every 16 ms AW slot = ~60 Hz), triggering a 1,318 req/s `airportd`/`wifip2pd`/`WiFiAgent` storm (67,932 `airportd` lines in 2 minutes).
- **Bug 2C (Single-radio WCN7850 ROC vs `en0` streaming)**: Re-enabling `awdl0` mid-AirPlay triggered continuous off-channel ROC hops to 5 GHz while `en0` streamed AirPlay TCP on 2.4 GHz, causing `APVirtualDisplaySink` overflow within 240 ms, `APTransportConnectionHTTP` stall at +2 s, and eventual `en0 link_off`.

### 3. AirDrop Bidirectional Discovery Failure (`Ath12kWifi` + `UniXNU-sheng`)
- `IFEF_AWDL`, BLE Type 5 beacon RX, `mDNSResponder` `D2DAWDLTransport`, and `wifip2pd` `AWDLAdvertise _airdrop._tcp.local` all functioned on `cd88k-on`, blocked by 5 bugs:
  - **Bug 3A (`nw_awdl_proto.h:40`)**: `NW_AWDL_TLV_CHANSEQ` was `0x02` (`AWDL_SERVICE_RESPONSE_TLV` in `26C5035r` `IO80211AWDLPeer::printTlv`!) instead of **`0x12` (18 = `AWDL_CHAN_SEQ_TLV`)**, corrupting both outbound PSF/MIF frames and inbound Apple peer parsing.
  - **Bug 3B (`nw_awdl_bridge.c:344-373`)**: `awdl_hw_start_roc_cb()` recorded `hw_roc_start_ms` before blocking in `rdev_remain_on_channel()`, and `awdl_hw_on_roc_ready()` never refreshed it, shrinking the remaining TX dwell below `NW_AWDL_TX_MIN_REMAIN_MS (20 ms)` and suppressing PSF/MIF transmission.
  - **Bug 3C (`WifiAwdlCore.h` IOCTL numbering & wakeups)**: Verified against `26C5035r` `IO80211Family`: `149` (`0x95`) = `AWDL_OOB_REQUEST` (was misnumbered `157`), `151` (`0x97`) = `AWDL_SYNC_FRAME_TEMPLATE` (was misnumbered `120`), `225` (`0xe1`) = `AWDL_OOB_AUTO_REQUEST`, `229` (`0xe5`) = `AWDL_AWDL_ADVERTISERS`, `342` (`0x156`) = `AWDL_OOB_SEC_PAYLOAD_REQUEST`, `432` (`0x1b0`) = `AWDL_CONFIG`, `496` (`0x1f0`) = `AWDL_MAC_ADDRESS_IN_USE`, `503` (`0x1f7`) = `VIRTUAL_IF_STATE` (on `en0`). Because AirDrop advertise/browse did not wake `awdl0`, `awdl0` stayed `status: inactive`, which also caused XNU `ip6_output` to return `EPERM (1)` for `mDNSPlatformSendUDP` (proven: `mDNSPlatformSendUDP` succeeded with 0 errors as soon as `awdl0` link came up).
  - **Bug 3D (Missing `wifip2pd` Action-Frame RX/TX service bridge)**: Disassembly of `26C5035r` `IO80211AWDLPeerManager::postAFToP2pd` (`0xfffffe000a564804`) and `/usr/libexec/wifip2pd` (`0x1007318e8`) proves macOS 27 `wifip2pd` receives peer AWDL Action Frames (carrying `0x01`/`0x02`/`0x06` DNS-SD service TLVs) via IOUC event **`0x30` (48)** prefixed with the 0x48-byte `apple80211_act_frm_hdr`, and sends AWDL service/action traffic via the corrected Apple80211 IOCTLs.
  - **Bug 3E (`WifiNet.cpp` `kEvAssocDone (9)` / `VIRTUAL_IF_STATE (503)`)**: `en0` returned `EOPNOTSUPP` for `503` (`VIRTUAL_IF_STATE`) and posted zero-filled 44-byte `event[9]` payloads that `wifip2pd` failed to parse on Wi-Fi reconnect.

## Locked Cross-Repo ABI Contract (`nw_abi.h`)
In `UniXNU-sheng/drivers/Ath12kWifi/include/nw_abi.h` (with `_nw_wifi_awdl_tx_action` and `_nw_wifi_awdl_set_service_tlvs` added to `keep` in `UniXNU-sheng/scripts/build-ath12k-wifi.py`):
- Add `struct nw_wifi_awdl_action_meta` (`src_mac[6]`, `dst_mac[6]`, `bssid[6]`, `rssi_dbm`, `subtype`, `freq_mhz`, `rx_ts_us`).
- Append `void (*action_rx)(const struct nw_wifi_awdl_action_meta *meta, const uint8_t *action_body, size_t len);` to `struct nw_wifi_awdl_events`.
- Add `int nw_wifi_awdl_tx_action(const uint8_t *dst_mac, uint32_t freq_mhz, const uint8_t *action_body, size_t len);` and `int nw_wifi_awdl_set_service_tlvs(const uint8_t *tlvs, size_t len);`.

## Parallel Swarm Execution Tracks

1. **`display-fixer` (`UniXNU/drivers/GopFramebuffer/`)**
   - Verify exact `validateSwap` fields for mirror/scaled swaps (`srcRect`, `dstRect`, `options`, `dims`, `masks`, `surface` bounds).
   - Keep native 1:1 DPU direct-scanout fast path 100% untouched; add validated scaled/letterboxed single-layer scanout path (black bars outside `dstRect` + aligned 32-bit scaled blit into `bootMapping`, supporting BGRA/`&BGA`/`RGhA`, compact `__TEXT`, strings/consts in `__DATA_CONST,__const`).
   - Add ASan/UBSan host tests in `GopFramebuffer/Test/` (native 1:1, 1920x1080 → 3048x2032 letterbox, pillarbox, RGhA scaled, OOB/overflow rejections), run all `GopFramebuffer/Test/` suites + `arm64e` compile check, commit cleanly.

2. **`ath12k-fixer` (`UniXNU-sheng/drivers/Ath12kWifi/`)**
   - Remove `slot_freq != rt->last_slot_freq` from `state_changed` trigger in `nw_awdl_bridge.c` (eliminates 60 Hz event storm).
   - Refresh `rt->hw_roc_start_ms = lx_now_ms()` in `awdl_hw_on_roc_ready()` and add STA-throughput-aware ROC fairness.
   - Fix `NW_AWDL_TLV_CHANSEQ` (`0x02` → `0x12`), verify/align `NW_AWDL_TLV_SERVICE_PARAMS (0x06)` 44-byte Apple wire format, implement `action_rx` delivery, `nw_wifi_awdl_tx_action`, and `nw_wifi_awdl_set_service_tlvs` (zero static `.bss` growth).
   - Update and run all `Ath12kWifi` host test suites (`test-awdl-proto.py`, `test-p2p-awdl.py`, `test-cfg80211-control.py`, `test-mainline-runtime.py`, `test-buffers.py`), commit cleanly.

3. **`awdl-bridge-fixer` (`UniXNU-sheng/package/` & `UniXNU-sheng/scripts/`)**
   - Disassemble `wifip2pd` / `IO80211Family` for exact `0x48`-byte `apple80211_act_frm_hdr`, `setAwdlPeerTrafficRegistration` service names, and AWDL service/OOB IOCTL layouts (`149`, `151`, `225`, `229`, `342`, `432`, `496`, `503`, `USERSPACE_P2P_OPTIONS`).
   - Fix `WifiAwdlCore.h` to track `PEER_TRAFFIC (164)` by service name/peer (never wake `awdl0` for infra-only transactions like `Active AirPlay over Infrastructure` / `Media Playing` / `AirPlay Sink Mode`; wake `awdl0` on real AWDL service advertise/browse/discovery).
   - Bridge inbound `action_rx` → `postAwdlEvent(..., 0x30, [0x48-byte hdr + body])` and outbound `wifip2pd` action/service TLVs → `nw_wifi_awdl_tx_action` / `nw_wifi_awdl_set_service_tlvs`.
   - Handle `en0` `VIRTUAL_IF_STATE (503)` cleanly and fix `kEvAssocDone (9)` payload in `WifiNet.cpp`.
   - Keep all new format strings/const tables in `__DATA_CONST,__const` (`__PRELINK_TEXT < 0x1db000`), update `build-ath12k-wifi.py` `keep` set, preserve `cd89c` (`2ac1a6b`) and all 9 local policy files, run all `UniXNU-sheng` host tests, commit cleanly.

4. **`audit-verifier` + Coordinator Integration (`cd88l` Dual Build & Offline Audit)**
   - Review all 3 tracks' diffs (ABI, `__PRELINK_TEXT`, zero AI attribution, zero PII, `cd89c` intact).
   - Bump submodule pointers (`UniXNU-sheng/drivers/Ath12kWifi`, `UniXNU/drivers/GopFramebuffer`), run `check-mainline-link.py`, build `cd88l-airplay-awdl-airdrop` (`awdl=0`) + `cd88l-airplay-awdl-airdrop-on` (`awdl=1`) with `SHENG_STOCK_AUDIO_MANIFEST=/Volumes/UniXNUBuild/stock-audio-sheng/manifest.json`.
   - Run full host tests (`UniXNU/tests/build`, `UniXNU/tests/macos`, `GopFramebuffer/Test`, `Ath12kWifi`, `UniXNU-sheng`) + full offline audit (`bootimg-contents.py`, `__PRELINK_TEXT < 0x1db000`, trustcache CDHash `missing=0`, 0 non-firmware ELF, `boot-args < 1000 B`, OS DMG detached).
   - Update `HANDOFF.md`, clean temporary `/tmp/cd88*` files and `UniXNU-sheng/build/sheng-logs/untagged-160fd1fd5/`, and present the verified build for user consent before `fastboot boot`.
