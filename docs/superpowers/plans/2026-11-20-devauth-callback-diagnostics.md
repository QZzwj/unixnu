# devauth callback diagnostics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A diagnostic image (`cd29`) that says what QTEE called back while it refused the RPMB listener registration on `cd28`, and that tries the one divergence from Linux found so far.

**Architecture:** `qtee_invoke` keeps a record of the session's first 8 callbacks (raw cxt, op and counts words, first IO and OO ids, the answer written back). The probe prints those records after each session phase. The primordial `MAP_REGION` answer returns a mapping object with its own id (`0x80000003`), as Linux `qcomtee_update_msg` gives every object it sends QTEE a fresh id; `cd28` returned the memory object's id (`0x80000002`) again.

**Tech Stack:** C11 (package, host tests), C++ kernel probe (XNU IOLog), Python host-test scripts.

**Spec:** `docs/superpowers/specs/2026-11-19-keyboard-devauth-design.md` (the session it serves); the on-hardware failure is in `HANDOFF.md`, "现在的状态", the `cd28-s2` bullet.

## Global Constraints

- IOLog format strings are literals (`scripts/check-log-formats.py`).
- Kernel-thread stack is 16 KiB: host checks keep `-Wframe-larger-than=1024`.
- No change to the call sequence, the argument layouts or the error mapping that the host tests pin; the only behaviour change is the mapping object id.
- Device repository commits: English `type(scope): subject`, no AI attribution, files staged one by one, `porting.toml` covers every changed area (`porting-record.py check --device ../UniXNU-sheng --base 9232ad3`).

## Review Focus

- A callback whose argument table does not fit the outbound buffer: the record still holds cxt, op, counts and the answer, with io and oo 0, and nothing is read past the buffer.
- More than 8 callbacks (the token phase serves RPMB requests): records stop at 8, no write past the array.
- RELEASE or RETAIN of the new mapping object id is answered 0; any other op on it is refused (UNAVAIL), as on the memory object.
- `MAP_REGION` with the mapping object as its IO argument maps the same memory (Linux maps whatever memory object it is given).

---

### Task 1: callback records in the QTEE loop

**Files:** Modify `UniXNU-sheng/package/QcomTeeMsg.h`, `UniXNU-sheng/package/QcomTeeMsg.c`; Test `UniXNU-sheng/package/tests/qcomtee_host.c`.

**Interfaces:** Produces `#define QTEE_CALLBACK_LOG 8u`, `struct qtee_callback_record {uint32_t cxt, op, counts, io, oo; int32_t answer;}`, and `struct qtee_session.log[QTEE_CALLBACK_LOG]` filled in callback order.

- [ ] Test: the round trip records `{QTEE_OBJ_LOCAL, 0, 0x1110, 0x80000002, <oo written back>, 0}`; the refused callbacks record their raw op (transport bits kept) and `QTEE_ERR_UNAVAIL`; a callback with an argument table that does not fit records io 0 and oo 0; `QTEE_MAX_CALLBACKS` callbacks leave exactly 8 records.
- [ ] Run `python3 scripts/check-qcomtee-host.py`: fails to compile (no `log`).
- [ ] Implement: record after the answer is written, reading the header words and, when the table fits, the first IO and OO slots.
- [ ] Run the script: PASS.

### Task 2: a mapping object of its own

**Files:** Modify `UniXNU-sheng/package/ShengDevauth.h`, `UniXNU-sheng/package/ShengDevauth.c`; Test `UniXNU-sheng/package/tests/devauth_host.c`.

**Interfaces:** Produces `#define SHENG_DEVAUTH_RPMB_MAP 0x80000003u`.

- [ ] Test: `MAP_REGION` answers OO `SHENG_DEVAUTH_RPMB_MAP`; with IO `SHENG_DEVAUTH_RPMB_MAP` it maps the same memory; op 0 and 7 on `SHENG_DEVAUTH_RPMB_MAP` are refused (-22).
- [ ] Run `python3 scripts/check-devauth-host.py`: FAIL on the OO id.
- [ ] Implement.
- [ ] Run: PASS.

### Task 3: print the records, build `cd29`

**Files:** Modify `UniXNU-sheng/package/ShengDevauthProbe.cpp`, `UniXNU-sheng/porting.toml`.

- [ ] After the session opens or fails, after the application loads or fails, and after a token: one line per record not yet printed, `sheng devauth: callback %u: cxt %x op %x counts %x io %x oo %x answer %d`; once at open, `sheng devauth: listener memory at %llx, %u bytes`.
- [ ] `check-log-formats.py`, `kernel-compile-check.py` on the probe, the devauth/qcomtee/keyboard host suites, `porting-record.py check --base 9232ad3`.
- [ ] Commit, build kernel and payload, `payload.cd29-s2.img` with `enable-jobs=com.openssh.sshd`, `boot-v4-payload.bigwin-cd29-s2.img`, provenance `cd29` / `cd29-images`; the two new strings in the kernel's `__cstring`.
