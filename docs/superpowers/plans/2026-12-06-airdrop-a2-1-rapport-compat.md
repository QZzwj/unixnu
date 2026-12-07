# Plan: Path A2-1 — Same-Apple-ID AirDrop Compatibility Layer (`libunixnu_airdrop_compat.dylib`)

Date: 2026-12-06
Target: macOS 27.3 (`26C5035r`) on Xiaomi Pad 6S Pro (`sheng`, SM8550, 12 GiB)
Scope: `UniXNU/` owner compatibility dylib injected into `/usr/libexec/rapportd` (`com.apple.rapportd`)
License: `BSD-2-Clause-Patent` (strictly clean-room; zero Apple binary disassembly)

---

## 1. Problem Statement & Observed Root Cause

On macOS 27.3 running on boards without Apple SEP / BAA hardware (`sheng`), primary iCloud sign-in and iCloud Keychain sync work, so `rapportd` syncs `SameAccountDevice` (`RPIdentity` type `2`) Ed25519 public keys across the user's Tablet, MacBook, and iPhone. However, Apple's IDS servers reject device registration without hardware BAA attestation (`genericError: 6001` / `registrationError: 33` / `ServerRegistrationUnsupported`), leaving `com.apple.private.alloy.nearby` unregistered (`Registered: NO`, `devices: ()`, `IDSIDQueryControllerErrorDomain Code=-3000`).

When the Tablet and a MacBook/iPhone are signed into the **same Apple ID**, macOS 27 AirDrop enters a 3-way deadlock ("No People Found"):

1. **Legacy Bonjour dropped**: `AirDropNW.Discovery.Bonjour` receives `_airdrop._tcp` over `awdl0` but intentionally drops it (`Dropping legacy endpoint since the device supports PIN pair, so it should be discovered over Rapport`).
2. **Same-account IDS discovery empty**: `RPNWDiscoverySession[com.apple.sharingd.AirDrop]` and BLE Type 16 `NearbyInfo` depend on `com.apple.private.alloy.nearby` being registered, so they return 0 endpoints.
3. **Pre-pairing `RPPairing` suppresses AirDrop Code fallback**: Over `_appsvcprepair._tcp`, both devices run `CUPairingSession` `PairVerify` (`RPPairingClient` / `RPPairingDistributedActor-*`). Because both devices hold each other's iCloud-synced `SameAccountDevice` `RPIdentity`, `PairVerify` M2 succeeds as `Type SameAccountDevice`, which causes `RPPairing` to suppress creating a pairable `< PairingMode AirDropUsable >` endpoint (expecting the peer to be discovered via same-account IDS/CLink instead).

Observed runtime logs on macOS 27 (`rapportd` + `CoreUtils:CUPairingSession`) confirm the exact opposite outcome for non-same-account peers:
- When `RPPairingClient` fails M2 signature verification with `kNotFoundErr (-6727)`, `rapportd` creates `RPNWEndpoint[com.apple.sharingd.AirDrop:...]` with `SF 0x8080000000 < PairingMode AirDropUsable >` within ~1 ms, immediately displaying the peer in Finder / iOS AirDrop for 6-digit AirDrop Code pairing and transfer.
- Meanwhile, AirPlay, CompanionLink (`CLinkCnx-*`), HomePod, and iCloud Keychain continue to operate independently on their own `CUPairingSession` labels (`CLinkCnx-<n>`).

### Prior Art Check (2026-12-06)
- Checked `UniXNU` git history (`git log --all -S "rapportd"`, `"CUPairingSession"`) and GitHub PRs (`gh search prs --owner UniXNU "rapportd"` / `"airdrop"`).
- Result: checked, none exist.

---

## 2. Clean-Room Methodology & Verified Runtime Contracts

No Apple binaries were disassembled (`otool -tV`, `nm`, `lldb` disassembly are strictly prohibited). All contracts below were verified exclusively through documented Objective-C runtime APIs (`objc_getClass`, `class_copyMethodList`, `class_copyPropertyList`, `[[RPIdentity alloc] initWithType:]`, live in-memory `CUPairingSession` loopback on host macOS 27.2.1), `codesign -dv /usr/libexec/rapportd`, and observed `rapportd` unified logs:

1. **Code-signing identity**: `/usr/libexec/rapportd` -> `Identifier=com.apple.rapportd`, runs as the logged-in user agent (`com.apple.rapportd-user.plist`, UID 501).
2. **`CUPairingSession` (`CoreUtils.framework`)**:
   - `sessionType`: `1` = PairSetupClient, `2` = PairSetupServer, `3` = `PairVerifyClient`, `4` = `PairVerifyServer`.
   - `label` (`NSString *`): `"RPPairingClient"` (client pre-pairing verify), `"RPPairingDistributedActor-<hex>"` (server pre-pairing verify), `"CLinkCnx-<n>"` (CompanionLink / AirPlay / etc.).
   - `signDataHandler`: `NSData * _Nullable (^)(uint32_t flags, NSData *data, NSError * _Nullable __autoreleasing *outError)`.
   - `verifySignatureHandler`: `BOOL (^)(uint32_t flags, NSData *data, NSData *signature, NSError * _Nullable __autoreleasing *outError)`. Returning `NO` with `*outError = [NSError errorWithDomain:NSOSStatusErrorDomain code:-6727 userInfo:nil]` propagates `kNotFoundErr (-6727)` to `CUPairingSession` completion.
   - Observed thread affinity: `RPPairingClient` and `RPPairingDistributedActor-*` invoke `verifySignatureHandler` -> `RPIdentityDaemon` resolution synchronously on the same thread (e.g. `TID 21330bb` in host logs), while concurrent `CLinkCnx-*` sessions execute on separate threads/queues.
3. **`RPIdentity` (`Rapport.framework`) & `CUPairingIdentity` (`CoreUtils.framework`)**:
   - `type` (`int`) enum values verified via `[[RPIdentity alloc] initWithType:t]`:
     - `1` = `Self`
     - `2` = `SameAccountDevice` (the **sole** type causing the same-Apple-ID deadlock)
     - `6` = `FriendDevice`, `8` = `PairedDevice`, `10` = `Temporary`, `13` = `SessionPaired`, `15` = `AdHocPairedDevice` (all **must pass through** untouched so 6-digit AirDrop Code temporary/ad-hoc pairing and Contacts work normally)
     - `14` = `TemporarySelf`
   - Verification & key methods: `-verifySignature:data:error:`, `-verifySignaturePtr:signatureLen:dataPtr:dataLen:error:`, `-edPKData`.
   - Software Ed25519 keygen & signing: `CUPairingIdentity` `-setRandomKeyPair` produces 32-byte `publicKey` + 32-byte `secretKey`; `RPIdentity` `-signData:error:` produces a 64-byte Ed25519 signature (`+[_sepBackedIdentityEnabled]` is `NO` on macOS).
4. **`IDSService` (`IDS.framework`)**:
   - `/usr/libexec/rapportd` is entitled for `com.apple.private.alloy.nearby` and instantiates `IDSService` for that service identifier; unentitled processes observe empty accounts/devices. Observing `rapportd`'s own `IDSService` instance via swizzled initializers avoids extra XPC connections and accurately tracks live registration state (`canSend`, `devices`, `accounts`).

---

## 3. Detailed Design

### 3.1 Kernel Injection (`UniXNU/profiles/os/macos-27.3-26C5035r/patches/xnu-12377/macos-music-bridge-inject.patch`)

Extend the existing controlled macOS platform compatibility injection patch (`music-bridge`, `ids-compat`) with a third entry:

- **Boot-arg**: `airdrop-compat=1` (default on macOS; `airdrop-compat=0` completely disables kernel injection and AMFI policy relaxation).
- **`bsd/kern/kern_exec.c` (`kCompatRules[]`)**:
  - `kAirdropArg` = `"airdrop-compat"`
  - `kAirdropPath` = `"/usr/libexec/rapportd"`
  - `kAirdropInsert` = `"DYLD_INSERT_LIBRARIES=/usr/lib/libunixnu_airdrop_compat.dylib"`
  - `compat_enabled[3] = { -1, -1, -1 };`
- **`security/mac_base.c` (`kAmfiRules[]`)**:
  - `kAirdropArg` = `"airdrop-compat"`
  - `kAirdropId` = `"com.apple.rapportd"`
  - `amfi_enabled[3] = { -1, -1, -1 };`
- **`com.apple.kernel` `__TEXT` budget discipline**:
  - All new string literals carry `__attribute__((section("__DATA_CONST,__const")))`, matching `kMusic*` and `kIds*`, adding **0 bytes** to non-code `__TEXT,__cstring`.
  - Injection still requires `vnode_lookup()` to confirm `/usr/lib/libunixnu_airdrop_compat.dylib` is a regular file and `DYLD_INSERT_LIBRARIES` is not already present; AMFI syscall 90 still requires `csblob_get_platform_binary(blob)` and exact CSID match.

### 3.2 Dylib Runtime (`UniXNU/scripts/airdrop-compat/AirdropCompat.mm`)

#### Layer 1: Process Isolation & Kill-Switches
- Bootstrap via ObjC `+load` (`UniXNUAirdropCompatBootstrap`) with `-Wl,-no_inits` (zero `__mod_init_func`, zero blocking XPC inside `+load`).
- Immediately `unsetenv("DYLD_INSERT_LIBRARIES")` unless `UNIXNU_AIRDROP_COMPAT_KEEP_ENV=1`.
- Exit without installing any hooks if:
  - `UNIXNU_AIRDROP_COMPAT_DISABLE=1`, or
  - process is not `/usr/libexec/rapportd` (checked via `CFBundleGetMainBundle()` == `"com.apple.rapportd"` or `_NSGetExecutablePath()` suffix `"/rapportd"`, unless `UNIXNU_AIRDROP_COMPAT_FORCE=1` for host tests).
- Live runtime disable preference (checked dynamically, no reboot needed, sandbox-compatible):
  - `CFPreferencesCopyAppValue(CFSTR("UnixnuAirdropCompatDisabled"), CFSTR("com.apple.rapport"))` == `YES` -> all hooks pass through 100% natively (`com.apple.rapport` is explicitly permitted by `/System/Library/Sandbox/Profiles/com.apple.rapportd.sb:123`; `UNIXNU_AIRDROP_COMPAT_PREF_DOMAIN` overrides the domain in tests).

#### Layer 2: Live IDS `com.apple.private.alloy.nearby` Registration Gate
- Swizzle all 5 `IDSService` initializers (`initWithService:`, `initWithService:commands:`, `initWithService:manuallyAckMessages:`, `initWithService:commands:manuallyAckMessages:`, `initWithService:serviceDomain:`) with a thread-local init-depth guard (`t_idsInitDepth`) so chained initializers observe `rapportd`'s `IDSService` instance once when fully constructed when `[serviceIdentifier isEqualToString:@"com.apple.private.alloy.nearby"]`.
- Maintain `std::atomic<int> g_nearbyIdsState{-1}` (`-1` uninitialized, `0` unregistered, `1` registered) — **zero synchronous or eager XPC inside `+load`**:
  - Lazily initialized post-`main()` on first `isAirdropCompatActive()` from `isSepUnavailable() ? 0 : 1` (unregistered on SEP-absent UniXNU boards; registered/stand-down on genuine SEP Macs until live probe says otherwise).
  - Refreshed asynchronously on a dedicated background serial queue (rate-limited to >=15 s intervals, never blocking `CUPairingSession`'s queue):
    - Registered if `svc.canSend == YES`, or `svc.devices.count > 0`, or any account in `svc.accounts` has `isActive == YES` and (`canSend == YES` or `registrationStatus == 5`).
  - If no `IDSService` instance has been observed within `rapportd` yet (and not in forced-test mode), schedule one background fallback creation calling `g_origIdsInit1` inside `ScopedIdsInitDepth` so `fallbackNearbyIdsService` retains the instance cleanly; any replaced fallback object is released outside `g_idsLock`.
- `isAirdropCompatActive()` returns `true` iff:
  - not disabled by env or live preference, AND
  - `g_nearbyIdsState == 0` (or `UNIXNU_AIRDROP_COMPAT_FORCE_ACTIVE=1`).
- If IDS registration ever succeeds in the future, `g_nearbyIdsState` flips to `1` and the dylib automatically stands down with zero behavior change.

#### Layer 3: Strict `CUPairingSession` Scoping
- Swizzle `-[CUPairingSession activate]`.
- At `activate` time (after all properties and handlers have been assigned in any order):
  - Require `isAirdropCompatActive() == true`.
  - Require `session.label` to be a non-nil `NSString` starting with `"RPPairing"` (`"RPPairingClient"`, `"RPPairingDistributedActor-..."`).
  - Require `session.sessionType == 3` (`PairVerifyClient`) or `session.sessionType == 4` (`PairVerifyServer`).
  - **All other sessions** (`"CLinkCnx-*"`, AirPlay, HomePod, CompanionLink, `PairSetup` `sessionType 1/2`, nil label) **bypass wrapping completely** and invoke the original `activate` IMP untouched.
- Mark wrapped sessions via `objc_setAssociatedObject` so handlers are never double-wrapped.

#### Layer 4: Verification-Side `SameAccountDevice` Suppression (`RPPairingClient` & `RPPairingDistributedActor-*`)
- Wrap `verifySignatureHandler` on scoped sessions with an RAII thread-local depth counter (`thread_local uint32_t t_rpPairingVerifyDepth`).
- Swizzle on `RPIdentity`:
  - `-[RPIdentity verifySignature:data:error:]`
  - `-[RPIdentity verifySignaturePtr:signatureLen:dataPtr:dataLen:error:]`
  - `-[RPIdentity edPKData]`
- When `t_rpPairingVerifyDepth == 0` (every non-`RPPairing` call, including all `CLinkCnx-*` / AirPlay / HomePod / Keychain activity): immediately forward to original IMP.
- When `t_rpPairingVerifyDepth > 0` AND `isAirdropCompatActive()` AND `[self type] == 2` (`SameAccountDevice`):
  - `verifySignature:data:error:` / `verifySignaturePtr:...`: populate `*error` with `NSOSStatusErrorDomain` `-6727` (`kNotFoundErr`) if requested, increment suppressed counter, return `NO`.
  - `edPKData`: return `nil` (covers callers that verify Ed25519 directly from `edPKData` instead of calling `-verifySignature:*`).
- All non-`SameAccountDevice` types (`Temporary (10)`, `AdHocPairedDevice (15)`, `SessionPaired (13)`, `FriendDevice (6)`, `PairedDevice (8)`, etc.) pass straight through to the original IMP so 6-digit AirDrop Code 30-day temporary pairings and Contacts work normally.

#### Layer 5: Consistent Local-Only Ed25519 Keypair Across `RPClient` & `RPPairing*` `PairVerify` (Preserving `TemporarySelf`)
- Live `cd88at` hardware verification proved that `RPPairing` retrieves Tablet's `Self (type 1)` identity via an intra-process `RPClient` loopback XPC call (`getIdentitiesWithFlags:completion:` / `getIdentitiesWithCompletion:`) for startup pairing server advertisement (`returns temporary self identities` during 6-digit AirDrop Code), incoming `PairVerifyServer` (M2), and outgoing `PairVerifyClient` (M3), whereas `CLinkD` (`CLinkCnx-*` / AirPlay / CompanionLink) reads `RPIdentityDaemon` directly in-process without calling `RPClient`.
- Swizzle `-[RPClient getIdentitiesWithFlags:completion:]` and `-[RPClient getIdentitiesWithCompletion:]` (guarded by `t_rpClientGetDepth` against double wrapping):
  - When `isAirdropCompatActive()` is true, rewrite `edPKData` (and `edSKData` only when already non-nil, so public-only queries never leak private key material) on the fresh XPC-decoded `RPIdentity` objects with `type == 1 (Self)` to our **persistent local-only Ed25519 keypair** (`~/Library/Caches/org.unixnu.airdrop-compat/ed25519-key.bin`, `0700`/`0600`, atomic temp-file + `rename`, overridable via `UNIXNU_AIRDROP_COMPAT_KEY_PATH`; never in iCloud Keychain).
  - Passively record `edPKData` on any `type == 14 (TemporarySelf)` identity without modifying it; leave all other identity types untouched.
  - Because `returns temporary self identities` now sends our local-only public key during 6-digit AirDrop Code pairing, peers save that exact public key as `AdHocPairedDevice`, so all subsequent sends (2nd, 3rd, Nth — even across reboots) verify immediately without re-entering a code or stalling on "Waiting...".
- On scoped **`PairVerifyServer` (`sessionType == 4`, M2) AND `PairVerifyClient` (`sessionType == 3`, M3)** sessions (`RPPairingDistributedActor-*` / `RPPairingClient`), wrap `signDataHandler` symmetrically with an RAII thread-local sign scope (`t_rpPairingServerSignDepth`, `t_serverSignOutcome`):
  - Swizzle `-[RPIdentity signData:error:]`, `-[RPIdentity signDataPtr:dataLen:signatureBytes:error:]`, and `-[RPIdentity edSKData]`:
    - When `t_rpPairingServerSignDepth == 0` (all `CLinkCnx-*`, AirPlay, HomePod, etc.): immediately forward to original IMP.
    - When `t_rpPairingServerSignDepth > 0`:
      - If `[self type] == 1` (`Self`): substitute with our persistent local-only Ed25519 keypair.
      - If `[self type] == 14` (`TemporarySelf`) or any type `!= 1`: pass straight through untouched.
  - Fallback if `origSign` returns a valid 64-byte signature without invoking `RPIdentity` directly: preserve any signature matching an observed `TemporarySelf (14)` public key; otherwise substitute our persistent local-only Ed25519 signature (never synthesizing a signature if `origSign` returned `nil`/error).
- Because MacBook / iPhone do NOT have this local-only public key in their iCloud Keychain `SameAccountDevice` list prior to pairing, their pre-pairing `RPPairingClient` M2 check returns `-6727 kNotFoundErr` and immediately displays the Tablet as `< PairingMode AirDropUsable >`; once paired via 6-digit AirDrop Code, both directions match the saved `AdHocPairedDevice` key cleanly on every subsequent transfer.

#### Coordination Verdict from `@net-diag` (`#11`, `C24`/`C31` `pairAndReceiveTemporaryIdentities`)
- Live `cd88as` logs confirmed **zero** `securityd` / `secd` / `RPIdentityDaemon` errors during `C24` and `C31` (`pairAndReceiveTemporaryIdentities` built `clientPublicKey` and transmitted the encrypted protobuf cleanly, TCP-ACKed by iPhone).
- Per `#11`, we intentionally do **NOT** add speculative hooks to `pairAndReceiveTemporaryIdentities`. Layers 1–5 remain strictly scoped to `RPPairing*` `PairVerify`, plus lightweight non-PII `os_log_info` telemetry when `TemporarySelf (14)` / `Temporary (10)` / `SessionPaired (13)` / `AdHocPairedDevice (15)` passes through. Once booted alongside the `Ath12kWifi` Bug 2/3 fix, Tablet -> MacBook 6-digit AirDrop Code testing will give plain-text receiver logs on MacBook.

### 3.3 Build & Runtime Staging

- **`UniXNU/scripts/airdrop-compat/build.py`** (modeled directly on `UniXNU/scripts/ids-compat/build.py`):
  - Target `arm64e-apple-macos27.0`, `-install_name /usr/lib/libunixnu_airdrop_compat.dylib`, `-Os -fobjc-arc -fvisibility=hidden -fstack-protector-strong -Wall -Wextra -Werror -Wl,-no_inits -Wl,-fatal_warnings`.
  - Ad-hoc codesign with `--pagesize 4096 --identifier org.unixnu.airdrop-compat`, `codesign --verify --strict`, emit `report.json` with 40-hex `CDHash` and SHA-256.
- **`UniXNU/scripts/build-boot-runtime.py`**:
  - Build `airdrop-compat/build.py` alongside `ids-compat/build.py` for `macos27`.
  - Stage `lib/libunixnu_airdrop_compat.dylib` into `NGPUADD2` via `addon-add-dir.py` (automatically exposed at `/usr/lib/libunixnu_airdrop_compat.dylib` by `macos-addon-sbin.patch`).
  - Include `airdrop_report is not None` in the trustcache append gate so `addon_hashes()` verifies the signature and appends its CDHash to `owner-trust.bundle` / `kernel.macho.trustcache`.

---

## 4. Host & Hardware Verification Plan

### 4.1 Host ASan/UBSan & Packaging Tests (`UniXNU/tests/macos/test_airdrop_compat.py`)
1. **`RPPairingClient` SameAccountDevice suppression vs paired-device passthrough**:
   - Real `CUPairingSession` `PairVerifyClient` (`label="RPPairingClient"`, `sessionType=3`) <-> `PairVerifyServer`:
     - Server signs with `SameAccountDevice (2)` -> client fails with `NSOSStatusErrorDomain -6727`.
     - Direct `edPKData` read on `SameAccountDevice (2)` inside `RPPairingClient` verify returns `nil`, while returning 32-byte key outside and for non-`SameAccountDevice` types.
     - Server signs with `Temporary (10)`, `AdHocPairedDevice (15)`, `SessionPaired (13)`, or `FriendDevice (6)` (with `SameAccountDevice (2)` also present in the candidate list) -> full M1–M4 completes with `err == nil`.
2. **`RPPairingDistributedActor-*` local Ed25519 signing & key persistence**:
   - Real `CUPairingSession` `PairVerifyServer` (`label="RPPairingDistributedActor-81208C95"`, `sessionType=4`):
     - Client holding only Tablet's `SameAccountDevice` key fails M2 with `-6727`.
     - Client holding the persisted local-only Ed25519 public key verifies M2 and completes M1–M4 (`err == nil`).
     - Key file created at `0600`, exact 72 bytes (`8B magic + 32B PK + 32B SK`), persists identically across reload; unwritable path falls back to ephemeral in-memory keypair without crashing.
     - `RPPairingClient` (`sessionType=3`) M3 `signDataHandler` remains unwrapped.
     - Failure & edge regressions: `origSign` returning `nil` + error never synthesizes a signature; `edPKData`-only read on `Self (1)` + cached raw `Self` sign still substitutes; `TemporarySelf (14)` sign + `edPKData` read preserves `TempSelfPassthrough`; ObjC `@throw` inside `verifySignatureHandler`/`signDataHandler` cleanly unwinds C++ RAII TLS guards.
3. **`CLinkCnx-*` / AirPlay / PairSetup zero-regression & concurrency**:
   - Real `CUPairingSession` (`label="CLinkCnx-2830"`, `sessionType=3` and `4`) with `SameAccountDevice (2)` completes M1–M4 with `err == nil` and original handler blocks untouched.
   - Concurrent `RPPairingClient` + `CLinkCnx-*` sessions on parallel queues under ASan/UBSan: zero cross-talk, zero races, zero leaks.
   - `PairSetup` (`sessionType=1/2`) with `RPPairing*` label untouched.
4. **Kill-switches, IDS-registered stand-down, and non-`rapportd` isolation**:
   - `UNIXNU_AIRDROP_COMPAT_DISABLE=1` -> zero hooks, `SameAccountDevice` passes.
   - Live preference `com.apple.rapport` / `UnixnuAirdropCompatDisabled=true` -> passthrough.
   - Live `IDSService` registered state (`canSend=YES` or `devices.count > 0`) -> automatic stand-down / passthrough.
   - Non-`rapportd` process without `UNIXNU_AIRDROP_COMPAT_FORCE=1` -> `+load` unsets `DYLD_INSERT_LIBRARIES` and installs zero hooks.
5. **Patch & arm64e packaging checks**:
   - Unified diff hunk validation on `macos-music-bridge-inject.patch`, `__DATA_CONST,__const` verification, `airdrop-compat` + `music-bridge` + `ids-compat` markers.
   - `build.py` produces `arm64e` dylib, no `__mod_init_func`, install name `/usr/lib/libunixnu_airdrop_compat.dylib`, `codesign --verify --strict`, `Page size=4096`, 40-hex `CDHash`.
   - Re-run `UniXNU/tests/macos/test_ids_compat.py` to confirm zero regression.

### 4.2 Hardware Verification Checklist (Not Run on Hardware Until User Approves `fastboot boot`)
- Confirm `/usr/lib/libunixnu_airdrop_compat.dylib` is loaded in `/usr/libexec/rapportd` (and NOT in any other process), with `org.unixnu.airdrop-compat` startup log.
- Confirm same-Apple-ID MacBook and iPhone appear in Tablet Finder AirDrop AND Tablet appears in MacBook/iPhone AirDrop while primary iCloud remains signed in.
- Complete bidirectional 6-digit AirDrop Code pairing and file transfers (verify SHA-256 both ways), plus verify post-pairing 30-day reconnect.
- Confirm AirPlay (both Tablet -> MacBook active mirroring and MacBook -> Tablet receiver) and `CLinkCnx-*` have zero regression.
- Confirm `airdrop-compat=0` boot-arg and `defaults write com.apple.rapport UnixnuAirdropCompatDisabled -bool true` cleanly disable all hooks.
