# Phase C Design & Milestone Plan: WCN7850 Multi-VDEV + Software `awdl0` → AirDrop & iPhone Mirroring (`sheng` / macOS 27.3)

**Date**: 2026-12-03  
**Target**: Xiaomi Pad 6S Pro (`sheng`, SM8550, 12 GiB, WCN7850 Wi-Fi 7 via `Ath12kWifi`), macOS 27.3 (`26C5035r`)  
**Scope**: Track 3 (Phase C) — `UniXNU-sheng/drivers/Ath12kWifi` (M-C1), `UniXNU-sheng/package` + `UniXNU` (M-C2), Hardware AirDrop (M-C3), iPhone Mirroring trace & bring-up (M-C4).  
**License**: All new code in `Ath12kWifi` and `UniXNU-sheng` is clean-room `BSD-2-Clause-Patent`. Zero GPL code is copied from any third-party repository.

---

## 1. Prior-Art Audit (Mandatory Pre-Development Check)

Checked before designing or editing code (`git fetch`, `gh search prs`, local inspection):

1. **Upstream `UniXNU/*`**:
   - `gh search prs --owner UniXNU 'awdl'` → only `UniXNU/UniXNU#328` (*"macos: deny wifip2pd to fix 30s sleep timeout"*, merged 2026-11-28, commit `9587d87`).
   - `gh search prs --owner UniXNU 'wifip2pd'` → only `UniXNU/UniXNU#328`.
   - `gh search prs --owner UniXNU 'ath12k'` → 9 PRs (`Ath12kWifi#2, #8, #12, #15, #16`; `UniXNU-sheng#31, #61, #132, #133`) covering mainline STA runtime, held BSS aging, QCA6390, bank-profile null guard, and per-radio regulatory ranges. **None** implement multi-VDEV P2P/AWDL, off-channel ROC scheduling, raw AWDL Action-frame TX/RX, or `awdl0`.
2. **Upstream `CrossDarwin/*` & `rponeawa/*`**:
   - `gh search prs --owner CrossDarwin 'awdl'` → 0 matches.
   - `gh search prs --owner rponeawa 'awdl'` → 0 matches.
3. **Conceptual Architecture Lessons (`../ios-on-switch-lmao` commit log audit only — `GPL-2.0-only`, zero code copied)**:
   - Commit-message study of `SwitchWLAN` (`a841150da`, `d2895be2d`, `fcb9e9c88`, `0b26efb5b`, `61c6b62f8`) highlighted four real-world Apple AWDL failure modes to design against from day one:
     1. **2.4 GHz BLE / AWDL radio starvation**: background BLE scanning (e.g., 75% duty cycle) starves 2.4 GHz ch 6 AWDL windows and AP PM-null ACK windows unless LE scan duty cycle is capped (`<= 10%` passive / `<= 20%` active) while `awdl0` is active.
     2. **Stable single-schedule advertisement & resync hysteresis**: flipping channel sequences mid-TCP handshake or resynchronizing on sub-millisecond jitter drops in-flight AWDL frames; keep a coherent 16-slot schedule and only resync on parent change or phase drift exceeding threshold (~1.5 ms).
     3. **Single-buffer contiguous `mbuf` delivery & RFC 1042 LLC/SNAP unwrap**: macOS `awdl0` expects the link header in the first contiguous `mbuf` and sends full 1500-byte IPv6 AirDrop frames wrapped in LLC/SNAP.
     4. **Per-peer unicast escalation without starving STA**: keep idle discovery lightweight (2/16 social slots) and escalate to active 5 GHz slots on IPv6 TCP SYN / TLS ClientHello / QUIC Initial, returning to idle after quiet periods.

---

## 2. Thorough Audit of `Ath12kWifi`, WCN7850 Firmware, and `wifip2pd`

### 2.1 Current `Ath12kWifi` Architecture (Single-STA `en0` Baseline)

`Ath12kWifi` runs pinned **Linux v7.0.14 `ath12k` + `mac80211` + `cfg80211`** on XNU (`tools/source-lock.json`, `tools/sources.txt`, 125 production objects before M-C1):

| Layer | Files | Current Capability & Limitation |
|---|---|---|
| Public board ABI | `include/nw_abi.h` | Exposes single-STA operations (`nw_wifi_scan*`, `nw_wifi_connect`, `nw_wifi_disconnect`, `nw_wifi_power`, `nw_wifi_tx*`, `nw_wifi_status_get`). No multi-VDEV, ROC, or raw Action-frame interface. |
| Mainline coordinator | `src/nw_mainline.c` | Single `status` (`NW_STA_*`), single TX queue (`256` pkts / `512 KiB`), single `ui_request` slot. No STA-coex guard for secondary VDEV or off-channel ROC. |
| Native cfg80211 broker | `src/nw_cfg80211_control.c` | Tracks a single `static struct net_device *primary` (`NL80211_IFTYPE_STATION` in `nl80211_notify_iface:435`). Supports `NW_CONTROL_SEND_MGMT` (`cfg80211_mlme_mgmt_tx`) on `primary` only, and only registers `WLAN_CATEGORY_SA_QUERY` management RX. |
| Board macOS net stack | `UniXNU-sheng/package/ShengEthernet.cpp`, `WifiNet.cpp` | Publishes a single `IOEthernetController` (`ShengEthernet`) with `IOClassNameOverride = "IO80211Controller"` and `ShengWifiInterface` (`en0`, `IO80211InterfaceRole = "Infrastructure"`, `NativeSandboxGrantProcess = "airportd,sharingd,wifivelocityd"`). No `awdl0` / `IO80211P2PInterface`. |

### 2.2 WCN7850 Firmware & Linux v7.0.14 `ath12k` Capabilities (Verified in Source)

Auditing `out/ath12k-src/` confirms that **WCN7850 hardware and pinned Linux v7.0.14 `ath12k` already possess the low-level WMI & mac80211 primitives needed for concurrent STA + AWDL/P2P**:

1. **Multi-VDEV Capacity (`out/ath12k-src/wifi7/wmi.c:61-110`)**:
   - `ath12k_wifi7_wmi_init_wcn7850()` explicitly configures:
     - **`config->num_vdevs = 4`** (slot 0 = primary STA `en0`; slots 1–3 available for secondary P2P/AWDL VDEVs).
     - `config->num_peers = 16`, `config->num_tids = 32`, `config->num_offload_peers = 3`, `config->beacon_tx_offload_max_vdev = 2`, `config->rx_decap_mode = TARGET_DECAP_MODE_NATIVE_WIFI`.
2. **Hardware Modes & Multi-Channel Concurrency (`out/ath12k-src/wifi7/hw.c:427-505`, `mac.c:14110-14335`)**:
   - `wcn7850 hw2.0` advertises `.max_radios = 1`, `.single_pdev_only = true`, `.vdev_start_delay = true`, `.supports_monitor = true`, and:
     ```c
     .interface_modes = BIT(NL80211_IFTYPE_STATION) |
                        BIT(NL80211_IFTYPE_AP) |
                        BIT(NL80211_IFTYPE_P2P_DEVICE) |
                        BIT(NL80211_IFTYPE_P2P_CLIENT) |
                        BIT(NL80211_IFTYPE_P2P_GO);
     ```
   - `ath12k_mac_setup_iface_combinations()` (`mac.c:14260-14283`) builds **two** combinations for `single_pdev_only`:
     - Combination 0: `1 × STATION` + up to `16 × (AP|P2P_CLIENT|P2P_GO)` + `1 × P2P_DEVICE`, `num_different_channels = 1` (with DFS radar widths).
     - Combination 1: same interface limits with **`num_different_channels = 2`** (`radar_detect_widths = 0`), enabling WCN7850 firmware multi-channel concurrency (MCC/DBS) between `en0` STA and an off-channel P2P/AWDL VDEV.
3. **WMI Commands Verified in `out/ath12k-src/{wmi.h,wmi.c,mac.c}`**:
   - **`WMI_VDEV_CREATE_CMDID`** (`wmi.c:840` `ath12k_wmi_vdev_create`, `mac.c:10174-10398` `ath12k_mac_vdev_create`): maps `NL80211_IFTYPE_P2P_DEVICE` to `WMI_VDEV_TYPE_STA` (`2`) + `WMI_VDEV_SUBTYPE_P2P_DEVICE` (`1`), disables STA PS on the VDEV, and skips 11d offload on non-`SUBTYPE_NONE` VDEVs (`mac.c:10386-10391`).
   - **`WMI_VDEV_START_REQUEST_CMDID` / `WMI_VDEV_STOP_CMDID` / `WMI_VDEV_DOWN_CMDID` / `WMI_VDEV_DELETE_CMDID`** (`wmi.c:938-1160`): full VDEV channel start/restart/stop/delete lifecycle.
   - **`WMI_PDEV_SET_CHANNEL_CMDID`** (`wmi.h:324`): enum defined in firmware header, **unused** by WCN7850 `ath12k`; channel tuning is performed per-VDEV via `WMI_VDEV_START_REQUEST_CMDID` and off-channel dwell via `WMI_START_SCAN_CMDID`.
   - **`WMI_START_SCAN_CMDID` / `WMI_STOP_SCAN_CMDID` for Hardware ROC** (`mac.c:13615-13776` `ath12k_mac_op_remain_on_channel` & `ath12k_mac_op_cancel_remain_on_channel`):
     - Submits a 1-channel passive scan (`num_chan = 1`, `scan_f_passive = 1`, `vdev_id = arvif->vdev_id`, `scan_id = ATH12K_SCAN_ID`, `burst_duration = duration`, `max_scan_time = 2 * max_roc_duration`, max ROC `5000 ms`).
     - Firmware emits `WMI_SCAN_EVENT_STARTED` (`ieee80211_ready_on_channel`) and `WMI_SCAN_EVENT_FOREIGN_CHAN` (completes `ar->scan.on_channel` within 3 s timeout, `wmi.c:6463-6485`); `WMI_SCAN_EVENT_COMPLETED` / `WMI_SCAN_EVENT_BSS_CHANNEL` restores home channel.
   - **`WMI_MGMT_TX_SEND_CMDID`** (`mac.c:9043-9375` `ath12k_mac_mgmt_tx` → `ath12k_wmi_mgmt_send`, `wmi.c:679-790`):
     - On `single_pdev_only` (WCN7850), `ath12k_wmi_mgmt_get_freq()` automatically stamps `cmd->chanfreq = ar->scan.roc_freq` whenever `ar->scan.is_roc && (info->flags & IEEE80211_TX_CTL_TX_OFFCHAN)`.
   - **`WMI_MGMT_RX_EVENTID`** (`wmi.c:7169-7286` `ath12k_mgmt_rx_event`):
     - Delivers all management frames (including Vendor-Specific Action frames) with `status->freq`, `status->band`, and `status->signal` (dBm) into `ieee80211_rx_ni()` → `mac80211/rx.c:3996` (`cfg80211_rx_mgmt_ext`).
4. **AWDL Social Channel Regulatory Readiness**:
   - AWDL uses three social channels: **ch 6 (`2437 MHz`)**, **ch 44 (`5220 MHz`)**, and **ch 149 (`5745 MHz`)**.
   - Local commit `85eeb06` (`ath12k-reg-ranges-per-radio.patch`) already verified that WCN7850 preserves 2.4 GHz (`2437 MHz`) and 5 GHz (`5180–5825 MHz`, including ch 44 & ch 149) in both world (`00`) and `CN` regulatory domains.
5. **Local MAC Derivation Nuance on `sheng`**:
   - Both `ShengEthernet.cpp:68` and `nw_wifi.c:243` already set the IEEE locally-administered bit (`0x02`) on `en0`'s primary MAC when firmware supplies none. Secondary P2P/AWDL MAC derivation therefore **must not** merely set bit `0x02` (which would collide with `en0`); it must deterministically toggle higher unicast bits (`bits 2..3` by slot `1..3`) while keeping `(mac[0] & 0x03) == 0x02`.

### 2.3 `wifip2pd` Audit (`UniXNU#328` & Host Binary Inspection)

Inspected `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-droidvm-k27-parity.patch:142`, PR `UniXNU/UniXNU#328`, and `/usr/libexec/wifip2pd` (`nm -u`, `otool -L`, `strings`):

1. **Why `wifip2pd` Caused the 30-Second Sleep Timeout (`UniXNU#328`)**:
   - `/usr/libexec/wifip2pd` imports `_IORegisterForSystemPower` and `_IOAllowPowerChange` from `IOKit.framework` and registers as a `powerd` sleep notification client.
   - On `kIOMessageSystemWillSleep`, `wifip2pd` attempts to quiesce P2P/AWDL/NAN interfaces and forward a sleep power notification down to `P2Pfamily` / its bound `IO80211` virtual interface (`Apple80211RawSet`, logging `"Failed to send sleep power notification to P2Pfamily"` / `"Waiting interface power on timed out..."`) before invoking `IOAllowPowerChange()`.
   - On `sheng` without `awdl0`:
     - No `IO80211P2PInterface` / `IO80211VirtualInterfaceRole` service exists in IORegistry.
     - `ShengEthernet.cpp:285` only grants `NativeSandboxGrantProcess = "airportd,sharingd,wifivelocityd"` (excluding `wifip2pd`), and `WifiNet.cpp` returns `EOPNOTSUPP` for all P2P/AWDL/NAN Apple80211 IOCTLs.
     - Consequently `wifip2pd` never acknowledges `powerd`'s sleep message, hitting the 30 s kernel client ack timeout (`[wifip2pd timed out(30000 ms)]`).
   - `UniXNU#328` worked around this cleanly by adding `/usr/libexec/wifip2pd` to `native_deny_exec` (`deny-exec=...`), substituting `/private/var/ngpu/bin/unixnu-absentd` which rejects Mach clients cleanly without registering for `powerd` sleep notifications.

2. **What `wifip2pd` Expects for M-C2 Un-Deny**:
   - **IOKit / Sandbox Surface**:
     - Virtual P2P interface (`awdl0`) attached under `ShengEthernet` (`IOClassNameOverride = "IO80211Controller"`) publishing `IOInterfaceName = "awdl0"`, `IOInterfaceNamePrefix = "awdl"`, `IO80211VirtualInterfaceRole = "AWDL"` (and/or `IO80211InterfaceRole = "AWDL"`), `NativeSandboxGrantProcess` including `wifip2pd,sharingd,rapportd,airportd,wifivelocityd`.
     - `ShengWifiUserClient` (selector 0 `Apple80211` struct method + selector 1/5/7) bound on `awdl0` as well as `en0`, plus `KEV_VENDOR_APPLE` IEEE 802.11 / P2P kernel event delivery (`_Apple80211RawP2PEventMonitoringInit`).
   - **Core Apple80211 AWDL IOCTLs & Events observed in `/usr/libexec/wifip2pd`**:
     - Power & availability: `APPLE80211_IOC_POWER`, `APPLE80211_M_DRIVER_AVAILABLE` (must acknowledge sleep/power-off immediately so `wifip2pd` calls `IOAllowPowerChange()` in `< 50 ms`).
     - AWDL state & scheduling: `apple80211_awdl_oper_mode`, `apple80211_awdl_sync_enabled`, `apple80211_awdl_sync_channel_sequence`, `apple80211_awdl_social_time_slots`, `apple80211_awdl_preferred_channels`, `apple80211_awdl_strategy`.
     - Peers & services: `apple80211_awdl_peer_traffic_registration`, `apple80211_awdl_services`, `apple80211_awdl_srv_info`, `STATION_AWDL_*` (`ELECTION_METRIC`, `AWDL_MASTER`, `TOP_MASTER`, `DISTANCE_TOP`, `VERSION`, `PLATFORM`, `SERVICES`).
     - NAN queries (`APPLE80211_IOC_NAN_ENABLED`, `APPLE80211_IOC_NAN_*`): report NAN unsupported / disabled cleanly (`0` / `ENOTSUP` where appropriate) so `wifip2pd` stays on the AWDL path without stalling on NAN WoW sleep teardown.

---

## 3. Phase C Milestone Breakdown

### Milestone M-C1 — WCN7850 Multi-VDEV, Off-Channel ROC, & AWDL Action-Frame Plumbing (`Ath12kWifi`) — **Implemented Now**

**Goal**: Build and thoroughly host-verify the clean-room, default-idle foundation inside `UniXNU-sheng/drivers/Ath12kWifi/` with **zero regression** on default STA `en0` behavior.

1. **Multi-VDEV Table & Secondary P2P/AWDL Lifecycle (`include/nw_p2p_awdl.h`, `src/nw_p2p_awdl.c`)**:
   - Fixed 4-slot table matching WCN7850 `config->num_vdevs = 4` (slot 0 = primary STA `en0`, slots 1–3 = secondary P2P/AWDL).
   - Deterministic locally-administered unicast MAC derivation `nw_p2p_derive_mac()` guaranteed never to collide with `primary_mac` (even when `en0` is already locally administered) or across slots `1..3`.
   - WMI command descriptor builders (`nw_vdev_wmi_create_desc`, `nw_vdev_wmi_start_desc`, `nw_vdev_wmi_stop_desc`, `nw_vdev_wmi_delete_desc`) matching WCN7850 `ath12k` types/subtypes (`WMI_VDEV_TYPE_STA` + `WMI_VDEV_SUBTYPE_P2P_DEVICE` for `AWDL`/`P2P_DEVICE`, single active `P2P_DEVICE`/`AWDL` limit per `ath12k_mac_setup_radio_iface_comb`).
   - Strict state machine (`FREE → CREATED → STARTED → STOPPING → CREATED → FREE`) preventing deletion of primary STA or started/stopping VDEVs.
   - STA-coex guard (`struct nw_sta_coex_state`) rejecting secondary start/ROC during radio-off, sleep, STA scan, or STA auth/assoc/key handshake.
2. **Off-Channel Remain-On-Channel (ROC) State Machine & Dwell Timer (`src/nw_p2p_awdl.c`, wired into `src/nw_mainline.c` & `src/nw_wifi.c`)**:
   - Validates AWDL social channels (`2437`, `5220`, `5745` MHz) and supported non-DFS 2.4/5 GHz data channels; bounds dwell to `[16, 5000] ms` (matching `wiphy->max_remain_on_channel_duration = 5000`).
   - State machine `IDLE → STARTING → ON_CHANNEL → CANCELLING → IDLE` with WMI single-channel passive scan descriptor (`nw_roc_wmi_scan_desc`), 3000 ms start-timeout guard, dwell expiry return to saved `home_freq_mhz`, and immediate preemption on STA scan (`NW_ROC_END_PREEMPT_SCAN`), STA roam/auth/disconnect (`NW_ROC_END_PREEMPT_ROAM`), and radio power-off/sleep (`NW_ROC_END_PREEMPT_SLEEP`).
   - Wired into `nw_mainline.c` (strict no-op when `roc.state == NW_ROC_IDLE`) and `nw_wifi_wait_ms()` (`nw_mainline_next_wait_ms()`).
3. **Apple AWDL Vendor-Specific Action Frame TX Builder & RX Classifier/Ring Hook (`src/nw_p2p_awdl.c`, `tools/patches/ath12k-awdl-mgmt-rx-hook.patch`)**:
   - Builds standards-compliant 802.11 Management Action frames (`FC = 0x00D0`, Category `0x7F`, Apple OUI `00:17:F2`, AWDL Type `0x08`, Version `0x10`, Subtype `PSF = 0x00` / `MIF = 0x03`, `phy_tx_time`, `target_tx_time`, validated TLV stream, default BSSID `00:25:00:FF:94:73`).
   - Prepares WMI `WMI_MGMT_TX_SEND_CMDID` descriptor (`nw_mgmt_tx_desc`) gated on active ROC channel match or started VDEV operating channel (`no_ack` for broadcast, `no_cck = 1`).
   - Strict RX classifier (`nw_awdl_classify_rx_frame`) separating `AWDL_PSF` / `AWDL_MIF` from `OTHER` (STA beacons, SA Query, WFA P2P, non-AWDL Apple frames) and rejecting `MALFORMED` frames (truncated headers, Protected bit set, invalid version/subtype, multicast/zero SA, truncated/overflowing TLVs, oversized > 1500 B).
   - Bounded 32-slot zero-heap-allocation RX ring (`struct nw_awdl_rx_ring`) and O(1) default-off `nw_awdl_mgmt_rx_hook()` patched into `ath12k_mgmt_rx_event()` (`wmi.c`). When unbound/disabled (M-C1 default), `nw_awdl_mgmt_rx_hook()` returns `0` immediately with zero `.bss` bloat and zero effect on `en0`.
4. **Verification Gate (M-C1)**:
   - New ASan/UBSan `-Wall -Wextra -Werror` test suite `tests/p2p_awdl_test.c` + `tools/test-p2p-awdl.py`.
   - All existing `Ath12kWifi` tests (`test-mainline-runtime.py`, `test-cfg80211-control.py`, `test-reg-range.py`, `test-buffers.py`, `test-runtime.py`, `test-locks.py`, `test-wireless-events.py`) and all `UniXNU-sheng/scripts/check-wifi-*host*.py` tests remain 100% PASS.
   - Freestanding kernel compilation check of all `Ath12kWifi` objects via `build-ath12k-wifi.py` into a scratch directory.

---

### Milestone M-C2 — Software `awdl0` Virtual Interface, AWDL Sync Core, BT Coex, & `wifip2pd` Un-Deny (`Ath12kWifi` + `UniXNU-sheng` + `UniXNU`)

**Goal**: Expose a functioning macOS `awdl0` interface driven by the M-C1 WCN7850 multi-VDEV/ROC/Action-frame engine and re-enable `wifip2pd` cleanly without reintroducing the 30 s sleep timeout.

1. **WCN7850 Live WMI Bridge in `Ath12kWifi`**:
   - Wire `nw_vdev_wmi_*` and `nw_roc_ops` into live `ath12k` (`ieee80211_add_iface` `NL80211_IFTYPE_P2P_DEVICE` / `ath12k_mac_op_remain_on_channel` / `ath12k_mac_mgmt_tx`), plus `nw_abi.h` export entries in `UniXNU-sheng/scripts/build-ath12k-wifi.py` `keep` set.
   - Bind `struct nw_awdl_rx_ring` on `awdl0` activation and deliver RX frames to the AWDL engine on the wireless worker.
   - Support AWDL data-frame TX/RX (raw 802.11 Data frames with AWDL BSSID `00:25:00:FF:94:73`, LLC/SNAP `AA:AA:03 00:17:F2 08:00` / IPv6 `0x86DD`, RFC 1042 unwrap for 1500 B AirDrop payloads, contiguous single-`mbuf` delivery).
2. **Clean-Room Software AWDL Protocol Engine (`src/nw_awdl_proto.c` / `UniXNU-sheng/package/WifiAwdl.*`)**:
   - **Master Election**: metric/counter/address/hop-count election tree with hysteresis (only resync on parent change or phase drift `> 1536 us`).
   - **16-Slot Availability Window (AW) Scheduler**: 16 TU slots (`16.384 ms`), default idle social schedule (ch 6 / 44 / 149) with per-peer unicast escalation to 5 GHz data slots on IPv6 TCP SYN / TLS ClientHello / QUIC Initial, reverting to idle after 2 s quiet.
   - **PSF / MIF Synthesis & Parsing**: TLVs for Synchronization Parameters (`0x04`), Election Parameters (`0x05` / `0x18`), Channel Sequence (`0x02`), Service Parameters (`0x06`), Data Path State (`0x0C`), ARPA (`0x10`), Version (`0x15`).
   - **Peer Table & Neighbor Lifecycle**: track discovered peers, IPv6 link-local (`fe80::` EUI-64 from peer AWDL MAC), RSSI filter (`>= -65 dBm` for sync parent), 3 s expiry with clean neighbor cleanup.
3. **macOS `awdl0` Interface & `wifip2pd` Power-Ack Plumbing (`UniXNU-sheng/package/` + `UniXNU/`)**:
   - Add `ShengAwdlInterface` under `ShengEthernet` (`IOInterfaceName = "awdl0"`, `IOInterfaceNamePrefix = "awdl"`, `IO80211VirtualInterfaceRole = "AWDL"`, locally-administered derived MAC, MTU 1484/1500, IPv6 link-local auto-config, `NativeSandboxGrantProcess` updated to include `wifip2pd,rapportd`).
   - Implement the core `Apple80211` AWDL IOCTLs (`oper_mode`, `sync_enabled`, `sync_channel_sequence`, `social_time_slots`, `peer_traffic_registration`, `services`, `preferred_channels`, `election_*`, `statistics`, `power`) and `APPLE80211_M_DRIVER_AVAILABLE` events.
   - Implement synchronous sleep-ack handling on `awdl0` power-down so `wifip2pd` receives `kIOReturnSuccess` immediately on `kIOMessageSystemWillSleep`, cancels any active ROC (`NW_ROC_END_PREEMPT_SLEEP`), and calls `IOAllowPowerChange()` in `< 50 ms`.
   - Remove `/usr/libexec/wifip2pd` from default `native_deny_exec` in `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-droidvm-k27-parity.patch` **only after** host + hardware sleep-ack verification passes; retain boot-arg kill switch (`awdl=0` + `deny-exec=...,/usr/libexec/wifip2pd`).
4. **WCN7850 Bluetooth / Wi-Fi 2.4 GHz Coexistence (`QcaBluetooth` + `Ath12kWifi`)**:
   - While `awdl0` is active on ch 6 (`2437 MHz`), cap `QcaBluetooth` LE scan window to `<= 10 ms` and duty cycle to `<= 10%` passive / `<= 20%` active, restoring raw `bluetoothd` scan parameters when `awdl0` goes idle.

---

### Milestone M-C3 — End-to-End AirDrop Hardware Bring-Up (`sheng` ↔ macOS / iOS)

**Prerequisites**: M-C2 built & offline-audited; explicit user consent before `fastboot boot`.

1. **Step 1 — Sleep/Wake & `en0` Regression Gate**:
   - Boot with `awdl=1` and `wifip2pd` active; verify `ifconfig awdl0` shows `UP,RUNNING` with `fe80::` address and derived LAA MAC distinct from `en0`.
   - Trigger power-button sleep/wake; verify `pmset -g log` shows **zero** `wifip2pd timed out(30000 ms)` and wake completes in `< 1 s`.
   - Verify `en0` 5 GHz throughput and reconnect after wake have zero regression.
2. **Step 2 — Bidirectional Discovery**:
   - Verify BLE AirDrop advertisement (`QcaBluetooth`) wakes `awdl0` social channels (`6/44/149`), `Ath12kWifi` receives peer PSF/MIF Action frames (`rx_psf > 0`, `rx_mif > 0`), and `mDNSResponder` resolves `_airdrop._tcp.local` over `awdl0`.
   - Confirm nearby Mac appears in `sheng` Finder → AirDrop, and `sheng` appears in Mac Finder → AirDrop.
3. **Step 3 — Bidirectional File Transfer**:
   - Transfer a small image (`< 500 KiB`) and a larger file (`>= 20 MiB`) in both directions (`Mac → sheng` and `sheng → Mac`), confirming `sharingd` QUIC/TLS completion, SHA-256 integrity, and clean return to idle 2/16 AW slots after transfer.

---

### Milestone M-C4 — iPhone Mirroring (`ScreenContinuityServices`) Trace & Bring-Up

**Strictly gated on**:
- Phase A (`identityservicesd` / `rapportd` Companion Link + iMessage/IDS registration) + Phase B (`libCoreFP.so` helper if remote pairing / NAC requires FairPlay attestation) verified on hardware.
- M-C3 (`awdl0` bidirectional QUIC/TCP data path) verified on hardware.

**Execution steps**:
1. Launch `/System/Applications/iPhone Mirroring.app` with unified log capture on `com.apple.ScreenContinuityServices`, `com.apple.rapport`, `com.apple.CoreP2P`, and `com.apple.sharing`.
2. Trace the 3-stage bring-up:
   - **Stage 1 (Control / Discovery)**: `rapportd` Companion Link over BLE/IDS advertises iPhone Mirroring capability and triggers `awdl0` P2P peer traffic registration.
   - **Stage 2 (Remote Pairing / Auth)**: Check whether `ScreenContinuityServices` / `RemotePairing` hits missing SEP hardware attestation (`SecKeyCreateRandomKey` / `CryptoTokenKit` / `FairPlay`); if so, extend the clean-room software Keychain/P-256 shim (`IdsCompat` pattern) or route FairPlay calls to `unixnu-corefp-helper`.
   - **Stage 3 (Media & HID Stream)**: Verify H.264/HEVC video decode (`VideoToolbox` / `NativeMetal` texture path) and touch/pointer HID injection over `awdl0` without triggering `WindowServer` / `NativeAdrenoMetalV2` crashes.

---

## 4. Risk Register & Rollback Switches

| Risk | Mitigation | Instant Rollback |
|---|---|---|
| WCN7850 firmware rejects concurrent `P2P_DEVICE` VDEV or MCC ROC during STA 5 GHz link | M-C1 STA-coex guard preempts ROC on scan/roam/sleep; limit secondary VDEVs to 1 `P2P_DEVICE` + 1 STA; validate on hardware before enabling by default | `awdl=0` leaves `Ath12kWifi` in pure single-STA `en0` mode (M-C1 default) |
| `wifip2pd` stalls sleep again on an unhandled IOCTL/event | M-C2 logs every unhandled `awdl0` Apple80211 IOCTL and always acknowledges `APPLE80211_IOC_POWER` off synchronously | Boot-arg `deny-exec=/usr/libexec/mobileactivationd,/usr/libexec/cryptexd,/usr/libexec/wifip2pd` restores `UniXNU#328` behavior without rebuild |
| 2.4 GHz BLE scan starves AWDL ch 6 or AP beacons | M-C2 caps LE scan duty cycle (`<= 10%` passive / `<= 20%` active) while `awdl0` is open; prefer 5 GHz ch 44/149 data slots | Disable 2.4 GHz social fallback or toggle `awdl=0` |
| Static kernel collection `.bss` data gap overflow | M-C1 keeps RX ring dynamically owned/bound via 8-byte pointer (`NULL` when idle), keeping `.bss` footprint `< 512 B` | N/A (enforced at compile/link audit) |
