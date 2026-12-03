# iMessage / Messages in iCloud Fix, Software FairPlay (`libCoreFP.so`), and Continuity Roadmap (`sheng` / macOS 27.3)

**Date**: 2026-12-03  
**Target**: Xiaomi Pad 6S Pro (`sheng`, SM8550, 12 GiB), macOS 27.3 (`26C5035r`), `NativeMetal` default backend  
**Baseline**: `cd86b-lockscreen` (`6fca0740…`, `AppleKeyStoreState @ 9de5dbd`)

---

## 1. Prior-Art Check (Per `CLAUDE.md`)

Checked before design:
- `gh search prs --owner UniXNU` for `imessage`, `identityservicesd`, `awdl`, `airdrop`, `continuity`, `mirroring`, `rapportd` and `CrossDarwin`: only `UniXNU/UniXNU#328` (merged: `macos: deny wifip2pd to fix 30s sleep timeout`) and unrelated `#90`. **No upstream UniXNU PRs exist** for iMessage `MessageProtection`, `IOPlatformSerialNumber`, `awdl0`, AirDrop, or Continuity.
- Local read-only mirror `../ios-on-switch-lmao` fetched to `origin/main @ fdf962b83` (`2026-12-02 19:13 UTC`): confirmed `libCoreFP.so` is not yet pushed upstream; reviewed architecture ideas in `9f681c335` (generalized `compat_inject` + Apple ID keychain/SEP fallback + `SwitchLocation`) and software `awdl0` feasibility. **License boundary**: `ios-on-switch-lmao` is `GPL-2.0-only`; zero code is copied — all implementations in this workspace are independent clean-room MIT / BSD-2-Clause-Patent.

---

## 2. Verified Live Diagnosis (`cd86b-lockscreen`)

### 2.1 iCloud Keychain & Messages in iCloud Baseline
- **iCloud Keychain already works** on hardware (Passwords.app syncs the main Apple Account password database).
- **`imagent` CloudKit sync is already E2E-eligible**:
  - `IMCloudKitAccountStatusKey = 4` (`IMCloudKitAccountStatusLoggedInWithD2DEncryptionSupport`)
  - `CloudKitIsEligibleForTruthZone = 1`
  - `CloudKitEligibleToToggleMiCSwitch = 1`
  - `CloudKitSyncingEnabled = 0` (`MiC is not enabled`)
- Messages.app opens cleanly, attempts iMessage sign-in, and fails with a generic unknown error because two deterministic platform blockers prevent push token issuance and NGM identity creation.

### 2.2 Confirmed iMessage Root Causes
1. **Blocker 1 — Missing `IOPlatformSerialNumber` breaks APNS (`apsd`)**:
   - Live `apsd` log: `Hardware SerialNumber "unknown" looks incorrect and caused albert.apple.com to reject the request, push is now disabled` → `No identity, can't connect` → `Cached token: (null)`.
   - Live `identityservicesd`: `com.apple.madrid` (iMessage) and `com.apple.private.alloy.*` remain stuck at `[Status: Waiting for Push Token] (Mine: (null) APSD: (null) Env: prod)`.
   - Live `rapportd`: `IDS send frame failed: FamilyIdentityRequest, IDSErrorTypeSendingAccountDisabled`.
   - Root cause in kernel: `IOPlatformExpertDevice::configureDefaults()` (`xnu/iokit/Kernel/IOPlatformExpert.cpp:2177`, called from `pexpert/arm/pe_init.c:414` via `ConfigureIOKit()`) reads `getProperty("serial-number")` to publish `kIOPlatformSerialNumberKey` (`IOPlatformSerialNumber`, `OSString`). Currently `UniXNU-sheng/package/FairPlayIdentity.cpp` restricts `"serial-number"` solely to callers inside `com.apple.driver.FairPlayIOKit` via `OSKextGetLoadedKextSummaryForAddress`, which rejects core kernel callers. Live `ioreg -d2 -c IOPlatformExpertDevice` confirms `IOPlatformUUID` is present while `IOPlatformSerialNumber` is absent.
   - **Safety invariant**: `/product/product-id` (20-byte K114cAP constant) **MUST remain strictly `FairPlayIOKit`-only** — exposing `product-id` globally causes MobileGestalt to detect an XDR display and makes `Photos.app` enable full HDR and crash (`CAMetalLayerInvalid`, `cd42`). Exposing only the randomized 10-character `serial-number` (Apple's post-2021 model-opaque format `[0-9A-HJ-NP-Z]{10}`) does not leak display capabilities.

2. **Blocker 2 — Missing Apple SEP breaks `MessageProtection` (`SecKeyP256Private`)**:
   - Live `identityservicesd` log:
     - `SecKeyCreateRandomKey_ios failed: Code=-26275 "Failed to generate keypair" (CryptoTokenKit Code=-3 "<sepk:* kid=0000000000000000>: unable to generate key", AKSError=-536870201)`
     - `[com.apple.messageprotection:MessageProtection] Failed to generate a P-256 Key with access control cku.`
     - `[com.apple.IDS:Registration] Failed to generate ngmIdentity -- returning container with nil ngm identity {error: com.apple.messageprotection Code=4}`
   - Live probe on `sheng` macOS 27.3 `MessageProtection.framework`:
     - `SigningKey` and `DHKey` both inherit from `FullKey`, which delegates SEP P-256 keys to `SecKeyP256Private` (`_privateKey`, `_privateKeyBlob`, `_publicKey`).
     - Although `FullKey` has `+generateNewKeyWithAccess:forceNoSEP:error:` (which creates `CoreCryptoP256Private`), live testing on the tablet proved `CoreCryptoP256Private.keychainData` is `0` bytes (in-memory only, fails round-trip `initWithProtobufferData:error:` because deserialization routes through `SecKeyP256Private`), and `NGMFullPrekey +newCompactPrivateKey` / `-initWithPrekeySignedBy:error:` also calls `SecKeyP256Private` directly (`Code=7`).
     - Therefore swizzling `SecKeyP256Private` directly inside `identityservicesd` covers `SigningKey`, `DHKey`, `NGMFullPrekey`, `NGMFullDeviceIdentity`, and Keychain protobuf serialization/deserialization in one minimal seam.

3. **Potential Blocker 3 (Observe after Phase A on hardware) — Userland `Absinthe` / `NAC` Validation Data**:
   - Kernel `FairPlayIOKit` already returns `10/10 rc=0x0` on `sheng`. Adding `apsd`, `identityservicesd`, and `imagent` to `vmm-hide=` directs them to physical-Mac paths. If `identityservicesd` later fails userland `NAC` / `CoreFP` signing due to missing SEP hardware attestation, **Phase B** (`libCoreFP.so` pure-`arm64` helper) addresses it directly alongside Music/TV/AirPlay 2.

---

## 3. Phase A — Immediate Implementation (`cd87-ids-airplay`)

### A1. Expose Deterministic `IOPlatformSerialNumber` (`UniXNU-sheng`)
- Files:
  - `UniXNU-sheng/package/FairPlayIdentity.h`
  - `UniXNU-sheng/package/FairPlayIdentity.cpp`
  - `UniXNU-sheng/scripts/check-fairplay-identity-host.py`
- Design:
  - Add pure helper `sheng_fp_public_serial(const char *key, int entry_is_root, int platform_serial_enabled)` in `FairPlayIdentity.h`.
  - Add boot-arg `platform-serial` (default `1` on macOS, `platform-serial=0` restores strict `FairPlayIOKit`-only behavior; `fp-identity=0` still disables all synthetic identity).
  - In `unixnu_dt_property_fallback`: after checking `key`, `preemption_enabled()`, and `enabled()`, check `sheng_fp_public_serial(key, isRoot, platformSerialEnabled())` **before** `OSKextGetLoadedKextSummaryForAddress` so core-kernel `IOPlatformExpertDevice::configureDefaults()` receives the 32-byte NUL-padded 10-char `OSData` and publishes `IOPlatformSerialNumber` (`OSString`) in the IORegistry before `IOPlatformExpert::publishPlatformUUIDAndSerial()` runs.
  - Keep `unique-device-id` and `product-id` strictly behind `OSKextGetLoadedKextSummaryForAddress` + `com.apple.driver.FairPlayIOKit`.
- Verification: extend `check-fairplay-identity-host.py` (ASan/UBSan) to assert `platform-serial` on/off, root-only gating, and strict `product-id` / `unique-device-id` isolation.

### A2. Expand `vmm-hide=` for Push, iMessage, AirPlay & Continuity Daemons (`UniXNU-sheng`)
- File: `UniXNU-sheng/package/BootWatchdogPolicy.c`
- Change `PE_builtin_boot_args` (`XNU_TARGET_OS_OSX`) `vmm-hide=` from:
  `adid,fairplayd,fairplaydeviceidentityd,akd,corebrightnessd`
  to:
  `adid,fairplayd,fairplaydeviceidentityd,akd,corebrightnessd,apsd,identityservicesd,imagent,AirPlayXPCHelper,AirPlayUIAgent,sharingd,rapportd`
  (139 bytes, well below `vmm_hide[256]`).
- Keeps `WindowServer`, `AMFI`, and `watchdogd` untouched; instant override via command-line `vmm-hide=...`.

### A3. Generalize Controlled Dylib Injection (`UniXNU`)
- File: `UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-music-bridge-inject.patch`
- Replace single hardcoded rule with a 2-entry `static const` table in `__DATA_CONST,__const`:
  1. `music-bridge` (default `1`): `/System/Applications/Music.app/Contents/MacOS/Music` (`com.apple.Music`) → `DYLD_INSERT_LIBRARIES=/usr/lib/libunixnu_music_bridge.dylib`
  2. `ids-compat` (default `1`): `/System/Library/PrivateFrameworks/IDS.framework/identityservicesd.app/Contents/MacOS/identityservicesd` (`com.apple.identityservicesd`) → `DYLD_INSERT_LIBRARIES=/usr/lib/libunixnu_ids_compat.dylib`
- `exec_extract_strings` injects only when the rule's boot-arg is non-zero, the exact executable path matches, `DYLD_INSERT_LIBRARIES=` is absent, and the target `.dylib` exists as a regular file.
- `__mac_syscall('AMFI', 90)` grants `0xbf` policy bits only when `csblob_get_platform_binary(blob)` is true AND `csblob_get_identity(blob)` matches an enabled rule's exact signing ID.

### A4. Clean-Room `libunixnu_ids_compat.dylib` (`UniXNU`)
- Files:
  - `UniXNU/scripts/ids-compat/IdsCompat.mm` (BSD-2-Clause-Patent)
  - `UniXNU/scripts/ids-compat/build.py` (compiles `arm64e-apple-macos27.0`, `-Wl,-no_inits`, `-Wall -Wextra -Werror`, 4K `codesign`, CDHash report)
  - `UniXNU/scripts/build-boot-runtime.py` (packages `lib/libunixnu_ids_compat.dylib` into addon & owner trustcache)
  - `UniXNU/tests/macos/test_ids_compat.py` (arm64e packaging test + ASan/UBSan host tests against real `MessageProtection.framework`)
- Design of `IdsCompat.mm`:
  - `+load` bootstrap (no static C++ constructors; `-Wl,-no_inits`), immediately `unsetenv("DYLD_INSERT_LIBRARIES")` so child processes never inherit injection.
  - Guards on exact bundle ID `com.apple.identityservicesd` or executable path ending in `/identityservicesd` (or test env `UNIXNU_IDS_COMPAT_FORCE=1`; disabled by `UNIXNU_IDS_COMPAT_DISABLE=1`).
  - Swizzles `SecKeyP256Private`:
    - `+generate`, `+generateWithAccessControl:`, `+compactPrivateKeyWithAccessControl:`: calls original first (unless `UNIXNU_IDS_COMPAT_FORCE_SW=1` in host tests on real-SEP Macs); if original returns `nil`, generates a genuine Security.framework software P-256 `SecKeyRef` (`kSecAttrKeyTypeECSECPrimeRandom`, 256-bit, no `kSecAttrTokenIDSecureEnclave`), exports its 97-byte ANSI X9.63 representation, wraps it with an 8-byte magic header `"UXSWP256"` (`105` bytes total — cannot collide with ASN.1 `0x04 0x82 ...` SEP token blobs), constructs `SecKeyP256Public` from `SecKeyCopyPublicKey(privRef)`, populates `_privateKey`, `_privateKeyBlob`, and `_publicKey`, and returns the instance.
    - `-initWithData:error:`: if `data` is 105 bytes prefixed with `"UXSWP256"`, imports the 97-byte X9.63 private key via `SecKeyCreateWithData` (`kSecAttrKeyTypeECSECPrimeRandom`, `kSecAttrKeyClassPrivate`, 256-bit), builds `SecKeyP256Public`, populates ivars, and returns `self`; otherwise delegates to original.
    - `-getPrivateKeyRefWithError:`: if `_privateKeyBlob` carries `"UXSWP256"`, returns `_privateKey` (lazily reconstructing from `_privateKeyBlob` if needed) without touching CryptoTokenKit/SEP; otherwise delegates to original.
- Host test coverage (`test_ids_compat.py`, ASan/UBSan):
  - Direct `SecKeyP256Private` generation, `"UXSWP256"` blob format, `initWithData:error:` round-trip, `signData:error:` + `SecKeyP256Public -verifySignature:data:`, `keyAgreement:error:` symmetry between two software keys, and rejection of corrupted/truncated blobs.
  - Full `NGMFullDeviceIdentity`: `+identityWithAccess:error:` → `-publicDeviceIdentityWithError:` → `-sign:forType:error:` → `-dataRepresentationWithError:` → `+identityWithDataRepresentation:error:` → re-sign & verify (exercises `SigningKey`, `DHKey`, `NGMFullPrekey`, `Kyber1024`, and protobuf serialization end-to-end).

### A5. Preserve `cd86b-lockscreen` `AppleKeyStoreState` Fix (`UniXNU`)
- Align `UniXNU/drivers/AppleKeyStoreState` to `9de5dbd` (`feat(keystore): latch macOS soft screen-lock across sleep/wake`) and update `UniXNU/components.toml` so `cd87-ids-airplay` preserves the Lock Screen fix and passes `test_apple_key_store_state_catalog_and_submodule_alignment`.

---

## 4. Phase B — Software FairPlay via `libCoreFP.so` (Design & Trigger Conditions)

### 4.1 Goals & Trigger Conditions
- **Trigger 1 (iMessage / IDS)**: If `cd87-ids-airplay` live testing shows `apsd` gets a push token and `NGMFullDeviceIdentity` succeeds, **but** `identityservicesd` subsequently rejects registration at userland `Absinthe`/`NAC` (`CoreFP` validation data).
- **Trigger 2 (Apple Music / TV / AirPlay 2)**: Replace `Music.app`'s headless Chrome Widevine sidecar (`MusicEmeController.mm`) with native FairPlay Streaming decryption (unlocking Lossless/ALAC, Dolby Atmos, `TV.app`, and AirPlay 2 SAP).

### 4.2 Clean-Room Architecture on `sheng`
- **Proprietary binary hygiene**: `libCoreFP.so` (from a user-provided local Apple Music for Android ARM64 APK) is **never committed** to any repository. A local staging script reads it from an ignored `.cache/` path or user-specified APK path and places it into `/private/var/ngpu/lib/corefp/` on persistent Data or local build addon.
- **Process isolation (pure `arm64` helper, NOT injected into `arm64e` Apple daemons)**:
  - Linux Android `libCoreFP.so` is compiled for plain AArch64 (`arm64`, 4 KiB page assumptions, Bionic libc/TLS, no Apple PAC `arm64e` ABI).
  - Build a dedicated pure-`arm64` Mach-O daemon `/private/var/ngpu/bin/unixnu-corefp-helper` (launched on demand via LaunchDaemon / Unix domain socket). Plain `arm64` binaries execute natively on SM8550/macOS 27 without Rosetta and avoid `arm64e` PAC pointer-signing mismatches inside foreign ELF code.
- **Minimal AArch64 ELF Loader & Bionic Shim**:
  - Maps `PT_LOAD` segments with 4 KiB alignment (`vm_allocate`/`mmap` + `mprotect` respecting W^X: RX text, RW data).
  - Applies `R_AARCH64_RELATIVE`, `R_AARCH64_GLOB_DAT`, `R_AARCH64_JUMP_SLOT`, `R_AARCH64_ABS64` relocations and runs `DT_INIT_ARRAY`.
  - Resolves imported Bionic symbols (`libc.so`, `libm.so`, `libdl.so`, `liblog.so`, `libstdc++`/`libc++`) to Darwin `libSystem` wrappers with ABI translation:
    - `errno` / `__errno` pointer translation
    - `pthread_*` / `futex` / `clock_gettime` / `stat` struct layout translation (Linux `struct stat` vs Darwin `struct stat`)
    - Platform register `x18` save/restore trampoline around every call into ELF code (Darwin reserves `x18`, Linux AArch64 treats `x18` as scratch/caller-saved)
    - Synthetic Bionic TLS block (`__stack_chk_guard`, `pthread` TLS slots) if accessed via `tpidr_el0`
    - Deterministic ADI/machine-ID storage backed by `/private/var/db/unixnu-corefp/` derived from `/chosen/unique-chip-id`.
- **Thin `arm64e` Consumers**:
  - `libunixnu_ids_compat.dylib` (for `NAC` if needed), `Music.app` / `fairplayd` (for FPS/SAP), and `AirPlayReceiver` (for AirPlay 2 SAP) talk to `unixnu-corefp-helper` over a local IPC socket using simple request/response envelopes (opaque FairPlay session create, SPC/CKC/SAP exchange, NAC validation blob).

---

## 5. Phase C — Continuity Feasibility Matrix & Roadmap

| Feature | Feasibility | Current Verified State on `sheng` (`cd86b`) | Remaining Gaps & Path |
|---|---|---|---|
| **Screen Mirroring (AirPlay over LAN `en0`)** | **High** (outbound testable in `cd87-ids-airplay`) | `dns-sd -B _airplay._tcp local.` already discovers LAN Macs; `AirPlayXPCHelper`, `AirPlayUIAgent`, and `AirPlay Receiver.app` are running; `AirPlayReceiver.framework` loads. Only blocker seen in logs: `AirPlayXPCHelper` skipped network profile monitoring because `hv_vmm_present == 1`. | **Phase A (`cd87`)**: `vmm-hide` covers `AirPlayXPCHelper` & `AirPlayUIAgent` → test outbound mirroring to LAN Mac/Apple TV over `en0`. Inbound `AirPlay Receiver` requires enabling AirPlay Receiver in System Settings; if AirPlay 2 auth requests FairPlay SAP, Phase B supplies it. |
| **AirDrop** | **Medium** (multi-milestone Wi-Fi driver project) | **BLE side is ~80% working**: `QcaBluetooth` already scans AND advertises rotating BLE RPA; `sharingd` already runs `com.apple.sharingd.AirDrop` QUIC listener and decodes nearby same-account Apple devices (`AirDrop`, `WiFiP2P`). **Wi-Fi side missing**: no `awdl0`/`llw0` interface (`en0` single-STA only), and `/usr/libexec/wifip2pd` is in `deny-exec` (`UniXNU#328` fixed 30s sleep timeout when `awdl0` was absent). | **M-C1**: Extend `Ath12kWifi` (`WCN7850`) with multi-VDEV (`ath12k_wmi_vdev_create`), off-channel / ROC scheduling on social channels (6/44/149), and raw 802.11 Action-frame TX/RX (`ath12k_mac_mgmt_tx`).<br>**M-C2**: Implement software `awdl0` (`IO80211P2PInterface` + AWDL PSF/MIF sync + peer table), fix `wifip2pd` sleep-ack cleanly and remove from `deny-exec`, tune WCN7850 BT/Wi-Fi coex.<br>**M-C3**: End-to-end AirDrop transfer verification. |
| **iPhone Mirroring** | **Medium-Low** (strictly gated on Phase A + Phase C) | `/System/Applications/iPhone Mirroring.app` and `ScreenContinuityServices.framework` exist on OS volume. Blocked by (1) `rapportd` `IDSErrorTypeSendingAccountDisabled`, (2) `hv_vmm_present == 1`, (3) mandatory `awdl0` P2P link for live H.264/HEVC video & HID stream, (4) likely SEP/remote-pairing attestation in `ScreenContinuityServices`. | **M-C4** (only after Phase A IDS/Rapport + M-C2 `awdl0` are proven on hardware): trace `iPhone Mirroring` / `ScreenContinuityServices` pairing handshake; apply software Keychain/SEP shim if required. |

---

## 6. Verification & Rollback Plan (`cd87-ids-airplay`)

1. **Host verification (must all pass before build)**:
   - `UniXNU-sheng`: `check-fairplay-identity-host.py`, `check-boot-watchdog-policy.py`, `check-log-formats.py`, `check-aks-diag-export-host.py`, `check-fingerprint-host.py`, `check-fingerprint-db-host.py`, `check-sheng-sleep-host.py`.
   - `UniXNU`: `test_ids_compat.py` (ASan/UBSan real `MessageProtection` round-trip + `arm64e` packaging), `test_music_bridge.py`, `test_macos27_fairplay.py`, `test_macos27_system_integration.py`, `tests/build`, `local-tools/tests`, `check-unixnu.py`, `drivers/AppleKeyStoreState/test_closed_boundary.py`.
2. **Offline image audit (`Not run on hardware`)**:
   - Build kernel + payload (`--os macos-27`, default `NativeMetal @ 20258a0`) with OS DMG mounted read-only, then detach OS DMG cleanly.
   - Pack v4 boot image `UniXNU/out/flash/boot-v4-payload.bigwin-cd87-ids-airplay.img` reusing verified `10.32 GiB` UEFI (`ede749b4…`).
   - Verify: `bootimg-contents.py --payload`, `unixnu.toml` boot-args `<= 1000 B`, `native_aks_soft_screen_lock` present in `kernel.macho`, `libunixnu_ids_compat.dylib` + `libunixnu_music_bridge.dylib` + all addon Mach-O CDHashes present in `kernel.macho.trustcache`.
3. **Kill switches (single boot-arg rollback without rebuild)**:
   - `platform-serial=0` disables public `IOPlatformSerialNumber` (keeps `FairPlayIOKit` working).
   - `ids-compat=0` disables `libunixnu_ids_compat.dylib` injection and AMFI policy grant.
   - `vmm-hide=adid,fairplayd,fairplaydeviceidentityd,akd,corebrightnessd` restores `cd86b` VMM filter.
4. **Hardware test checklist (ONLY after explicit user consent to `fastboot boot`)**:
   - `ioreg -d2 -c IOPlatformExpertDevice` reports 10-char `IOPlatformSerialNumber` (and `Photos.app` still opens without XDR crash).
   - `apsd` obtains a non-null APNS push token (no `Hardware SerialNumber "unknown"` rejection).
   - `identityservicesd` loads `libunixnu_ids_compat.dylib`, generates `ngmIdentity`, and signs into iMessage (`com.apple.madrid`).
   - Messages.app signs in cleanly and Messages in iCloud toggle pulls historical conversations.
   - Control Center → Screen Mirroring lists and mirrors to LAN Mac over `en0`.
   - Regression check: Lock Screen (`cd86b`) still prompts for unlock after sleep/wake; `Music.app` bridge unaffected.
