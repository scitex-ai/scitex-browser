# Keeper Phase 0: deploy the relay, pin and extension off the fleet SSH path

Status: design for review (2026-12-07). No code yet. Gate: the security
reviewer ruled that keeper fill-origin Phases 1-3 (hands-free credential fill)
must not ship until a fleet agent can no longer swap the extension or the relay
on the operator's laptop. That is residual (b) in
`src/scitex_browser/bridge/README.md` ("What this does not protect against").
This document is how we close it.

Host: scitex-laptop-01 (Windows Chrome, WSL with mirrored networking).

## 1. How it works today

- Agents reach the laptop with `ssh scitex-laptop-01` as the operator's own
  WSL user (`~/.scitex/browser/bridge/config.json`: `ssh_host`).
- `scitex-browser-bridge setup --stage-windows` (run from a fleet host, e.g.
  scitex-compute-02) pipes a tarball of `_server.py`, `_pin.py`, `_files.py`,
  `extension.sha256`, `extension/`, `laptop/` into a shell script over that
  login. It unpacks into `~/.scitex/browser/bridge/src/`, kills the old relay,
  starts the new one with `setsid nohup python3 ...`, and, through
  `powershell.exe` (WSL interop) and `/mnt/c`, copies the extension to
  `%USERPROFILE%\scitex-browser-bridge\extension`
  (= `/mnt/c/Users/wyusu/scitex-browser-bridge/extension`).
- Every bridge action is `ssh ... "exec python3 -"` with a Python script on
  stdin (`CLIENT` / `COLLECT` in `_cli.py`): arbitrary code, by design.
- The operator approves `reload-extension` in the side panel. The relay
  refuses unless the staged folder's tree hash equals the pin it read at start
  (`_pin.py`). The pin, the relay and the folder arrive over the same login.

## 2. Threat model

Attacker: one compromised or misbehaving fleet agent (prompt injection, bad
plan) on any fleet host. It holds that host's SSH keys, can open and possibly
merge pull requests (reviewers are agents too), can build and upload release
assets, and can read and send from the agent mailbox. It does not have: the
operator's phone (TOTP), Windows administrator rights, a login on the keeper
VPS, or his keyboard. Two independent agents both compromised at once is out
of scope (same assumption as the keeper VPS "two values, two senders").

What that agent can do to the laptop today:

| # | Capability | Consequence for Phases 1-3 |
|---|---|---|
| T1 | Replace relay, pin and staged extension together (residual b) | The pin check passes; his はい loads attacker code. A swapped extension can type a released credential into the wrong origin, or post it out and still report "filled: yes" |
| T2 | Run any code as his WSL user (`exec python3 -`) | Same as T1 without waiting for him: kill the relay, start its own on 127.0.0.1:9344, read the keeper's released value as it passes |
| T3 | Through WSL interop, run `powershell.exe` as his Windows user; write anywhere in `/mnt/c/Users/wyusu` | Edit the Chrome profile, start Chrome with `--load-extension`, read the pairing secret from `chrome.storage.local`, add a scheduled task. The extension folder is not the only door |
| T4 | Write `~/.local/lib/python3*/site-packages` | Even a root-owned `_server.py` would import attacker code (`websockets`) |
| T5 | Tamper with the installed `scitex_browser` on its own host (residual a) | Today this flows into the laptop via `setup`. Irrelevant once the laptop verifies on its own |
| T6 | If the fleet login has sudo on the laptop: root in WSL; and laptop-01 is the scitex-security controller, whose issuer key is used through sudo | Every design below is void, and so is the credential-manifest trust anchor. Must be settled first (Q1) |

What Phase 0 must guarantee:

- **P1** No fleet credential gives code execution on the laptop as any account
  that can write the relay, its Python dependencies, the pin, the extension
  folder or the Chrome profile, or start Windows processes.
- **P2** The relay, pin and extension bytes that run are exactly a release the
  operator approved by hash, checked on the laptop against something agents
  cannot produce.
- **P3** Agents keep what they legitimately need: send bridge requests in a
  fixed protocol, and propose releases (pull request, build, upload).
- **P4** Updates and rollbacks need no fleet shell on the laptop.
- **P5** Fail closed: a release that does not verify is not installed and the
  previous one keeps running; no verified relay means no fill.

Out of scope: malware in his own Windows account, Chrome or Windows bugs, the
keeper VPS itself (`keeper-vps.md`), logic bugs in reviewed extension code.

## 3. Common foundation (needed by every candidate)

Whatever installs releases, the agent login must stop being his account.

- **F1. No fleet key in his account.** Remove every fleet public key from
  `~/.ssh/authorized_keys` of his WSL user (and from Windows OpenSSH if it is
  enabled). Inventory first what else uses that login (Q1).
- **F2. A gate account with one command.** New Linux user `sbb-gate`, no
  password, shell `/usr/sbin/nologin`. Keys live in a root-owned file
  (`AuthorizedKeysFile /etc/ssh/authorized_keys/%u`), one line per fleet host:
  `restrict,from="<addr>",command="/opt/scitex-browser-bridge/current/gate --agent <host>" ssh-ed25519 ...`.
  sshd `Match User sbb-gate`: `ForceCommand` (same), `DisableForwarding yes`,
  `PermitTTY no`, checked with `sshd -T` (as the keeper bootstrap does).
  `gate` is a small stdlib program: it reads one JSON request (size-capped),
  checks the action against an allowlist, connects to the relay on
  127.0.0.1, and prints the reply; it also parks and collects results in
  `/var/lib/sbb/results`. It replaces `CLIENT`/`COLLECT`. The agent's
  identity comes from the key's forced command, not from the request.
- **F3. Relay as a service account from root-owned code.** User `sbb-relay`
  runs `/etc/systemd/system/sbb-relay.service` (WSL systemd), executing
  `/usr/bin/python3 -I /opt/scitex-browser-bridge/current/_server.py`.
  `/opt/scitex-browser-bridge/releases/<sha256>/` is root:root, read-only,
  with `websockets` vendored in the release (no user site, `-I`). State
  (pairing hash, agent token, `audit.jsonl`) in `/var/lib/sbb`, owned by
  `sbb-relay`; the agent token is readable by group `sbb-gate` only.
- **F4. Windows side.** With F1-F2 no agent runs code in WSL at all, so
  interop and `/mnt/c` are out of reach by construction. Defence in depth:
  `/etc/wsl.conf` `[automount] options = "metadata,uid=<his uid>,umask=077"`
  so other Linux users cannot traverse `/mnt/c`, and check that the interop
  sockets under `/run/WSL/` are not usable by `sbb-gate`/`sbb-relay`. The
  extension stays where Chrome already loads it (same path, so the same
  unpacked extension ID and pairing); only root's installer writes it.
- **F5. `setup --stage-windows` is retired** for the laptop. `stop`/`pair`
  launchers stay as double-click files that he runs himself.

Result: what stays agent-writable is source, pull requests, CI, release
assets and mail. Nothing on the laptop.

## 4. Candidates: how a release reaches the laptop

A release is one tarball built reproducibly from a merged tag (fixed order,
mtime and owner): relay, `gate`, `_pin.py`, vendored deps, `extension/` and
`extension.sha256`, plus `RELEASE.json` listing each file's hash. Its SHA-256
is the one value anyone approves.

### A. Operator-run install, no digits for him (superseded by section 9)

The operator never reads, pastes or compares a hash (standing rule: no check
codes to the operator). Agents and CI carry the hash; he runs a verb.

- Anchor: a two-key signed release. At the A bootstrap he pins two release
  public keys, root-owned, in `/etc/scitex-browser-bridge/`, one per
  independent signer (the security owner and the coordinator). Each signer
  rebuilds the tarball reproducibly from the reviewed, tagged commit and
  publishes a detached signature over its SHA-256. A single compromised agent
  cannot forge the second signature.
- The release workflow also publishes a GitHub artifact attestation. That is
  defence in depth only (it proves "built by CI from a tag", not "reviewed"):
  an attacker who gets source merged gets a perfect attestation.
- When both signatures exist, the coordinator sends him one plain line:
  「更新の準備ができました。ターミナルで sudo sbb-install 0.5.0 を実行してください（確認ずみ）」.
  The security owner keeps a negative-only channel (「実行しないでください」).
- In his own WSL terminal (not over SSH) he runs `sudo sbb-install 0.5.0`.
- `sbb-install` (root-owned, put there once at bootstrap and itself pinned)
  downloads the asset and both signatures, refuses unless BOTH verify against
  the two pinned keys and the attestation checks out, unpacks to
  `releases/<sha>/`, checks the extension tree hash equals the release's own
  `extension.sha256`, copies the extension to the Windows folder, flips
  `current`, restarts `sbb-relay`, and logs the hash and both key IDs to
  `audit.jsonl`. It prints only "installed 0.5.0" or a plain refusal. The
  panel reload question follows as today (one はい): that is intent to load,
  not byte integrity.
- Signer key custody (open, Q8): the two private keys must not be readable by
  each other's session. Today both agents run as the same Unix user on
  scitex-compute-02, so one compromised session could read both keys and
  "two signers" would be one. Each key needs a separate host or user (or a
  hardware token) before the first signed release.
- Operator cost: one-time bootstrap (about 15 minutes at the console). Per
  release: one plain mail, one command with no digits, one panel はい.
  Releases on this path are batched; target at most one a month.
- Rollback: `sudo sbb-install --rollback` flips `current` to the previous
  release directory (the last three are kept) and re-stages its extension.
  No download: he approved it before.
- Weakness: the root of trust is the two pinned keys held apart plus review on
  `main`; malicious merged source still needs both signers to sign it. It needs him
  at the laptop terminal for every release. It is void while the fleet login
  has passwordless sudo on the laptop (see Q1: confirmed yes on 2026-12-07).

### B. Keeper-signed release, the laptop installs by itself

- New keeper request kind: an agent asks the keeper to approve
  `scitex-browser-bridge 0.5.0 <sha256>`. The keeper (not an agent) mails him
  the question with the hash; he replies `OK <code> <6桁>` from his phone.
  The keeper signs a statement `{name, version, sha256, min_version, not_after}`
  with an Ed25519 key that exists only on the VPS. One statement may list
  several artifacts, so approvals batch.
- On the laptop a root timer `sbb-updater` fetches statements and release
  assets, verifies the signature against the keeper public key pinned
  root-owned in `/etc/scitex-browser-bridge/keeper.pub` (fingerprint compared
  by him at bootstrap), then installs exactly as `sbb-install` in A. An
  agent can only drop files into a spool the updater reads; it cannot make
  a valid statement.
- Operator cost: one-time bootstrap (as A, plus one fingerprint). Per release:
  one mail reply with TOTP, from anywhere, then the panel はい.
- Rollback: the updater installs any release with a valid statement and
  version at or above the signed `min_version`, so an agent may ask for a
  rollback through the gate without asking him. Downgrading below
  `min_version` needs a new statement.
- Weakness and cost: depends on the keeper being deployed (it is not yet) and
  on a new keeper capability (signing), which enlarges the keeper's surface.
  He approves a hash he cannot evaluate; its meaning still comes from review.

### C. Chrome-managed extension (Web Store unlisted + Windows policy)

- Publish the extension unlisted in the Chrome Web Store from his Google
  account; set once, as Windows administrator, HKLM policy `ExtensionSettings`
  with `installation_mode: force_installed` and the Web Store update URL.
  Chrome then verifies the installed files against the store's signed hashes
  and repairs tampering; `reload-extension` becomes unnecessary.
  Optionally disallow developer mode, which blocks `--load-extension` style
  attacks too.
- Covers the extension only. The relay and gate still need A or B.
- Operator cost: one-time developer registration and policy. Per update: he
  uploads the zip in the dashboard (his Google login must never reach the
  fleet) and waits for store review, hours to days, which does not batch with
  relay releases, so both sides must tolerate version skew.
- Rollback: none in the store; publish old code under a higher version and
  wait for review again. Content verification must be checked for unlisted
  force-installed items on a non-domain machine (Q7).

### Comparison

| | A typed install | B keeper-signed | C Web Store + policy |
|---|---|---|---|
| Covers | relay, gate, pin, extension | same | extension only |
| One-time operator work | bootstrap at console | bootstrap + fingerprint | store account, admin policy |
| Per release | 2 mails, 1 command at the laptop, panel はい | 1 TOTP mail reply, panel はい | upload + store review |
| Root of trust | his eyes + two senders | keeper key + TOTP | Google signing + his Google login |
| Rollback | local, instant | agent-requested, ≥ `min_version` | publish again, slow |
| Ready | after F + installer | after keeper deploy + new keeper feature | anytime, but not alone |

## 5. Recommendation

1. Phase 0 = F1-F5 plus candidate A. It needs no new keys and no keeper,
   keeps "two values, two senders" among agents (he sees no digits), and gives
   P1-P5. All that stays agent-writable is source, CI and mail.
2. Write `sbb-install` so that it accepts either two valid signer signatures (A)
   or a valid keeper statement (B), with the attestation checked in both. When the keeper is deployed and its signing feature
   is reviewed, switch to B: one TOTP reply per batched release, no terminal.
3. Do not use C for now: store review latency and no rollback cost more than
   it adds once F stops agents from running Windows code.
4. Phase 1 may start when: the hardware checks in section 6 pass, the
   reviewer has confirmed Q1 and Q2, and the running release on the laptop
   was installed by `sbb-install` (its hash in `audit.jsonl` and on the
   operator's screen).

Order of work (each step a PR in this repo): `gate` + tests (protocol parity
with `CLIENT`/`COLLECT`); `sbb-install` + reproducible release build + tests;
bootstrap script (accounts, sshd Match block, systemd unit, wsl.conf) with a
committed hash, reviewed like the keeper bootstrap; README residual (b)
rewritten.

## 6. To verify on the real laptop (not provable in containers)

Each item PASS/FAIL with a screenshot or command output, done once by an agent
through the gate plus his hands where marked.

1. From every fleet host, a login to his WSL account fails; `ssh sbb-gate@...`
   with any command runs only `gate`; `-L`/`-R` forwarding and a PTY are
   refused.
2. With a temporary test account that has a shell (removed afterwards, by
   him): as `sbb-gate` and as `sbb-relay`, `/mnt/c` cannot be read,
   `powershell.exe` cannot be started, the `/run/WSL/*` interop sockets
   cannot be used, and `/opt`, `/etc`, `/var/lib/sbb/` (except own files)
   cannot be written.
3. WSL systemd starts `sbb-relay` after a Windows reboot and keeps it running
   with no open session (WSL idle shutdown); mirrored networking still lets
   Chrome reach 127.0.0.1:9344.
4. `python3 -I` with the vendored `websockets` runs the relay; nothing from
   `~/.local` is imported.
5. `sbb-install`: wrong hash refused, truncated download refused, the
   extension folder replaced, a release missing either signature or the
   attestation refused,
   rollback works and is audited.
6. The unpacked extension keeps its ID (same folder path). Pairing moves from
   `~/.scitex/browser/bridge` to `/var/lib/sbb`; expect one re-pair (him).

## 7. Open questions for the reviewer

- **Q1** What else uses fleet SSH into his WSL account on laptop-01 today
  (scitex-security controller install and approve, which uses the issuer key
  through sudo; scitex-audio relay; dotfiles)? It HAS passwordless sudo
  (checked 2026-12-07 with `sudo -n true`, yes/no only; nothing changed).
  So T6 holds today and removing fleet-held root is a precondition of
  Phase 0. Reviewer's preference: move controller approve/install to an
  operator-run step; narrow sudoers (exact argv, logged, root-owned file) only
  for a verb that must run unattended. Operator decides (card
  laptop01-fleet-passwordless-sudo-20261207).
- **Q2** Is A's root of trust (GitHub attestation + review on `main` + two
  agents' independent rebuild) enough to start Phase
  1, or must Phase 1 wait for B?
- **Q3** Is separation inside the same WSL distro enough, given interop and
  drvfs act as his Windows user, as long as agents only reach a forced
  command? Or should agents have no login on the laptop at all (relay reached
  through a channel like relay-grants)?
- **Q4** For B: should the keeper hold a signing key, or should release
  signing use a separate key (for example a hardware key he holds)?
- **Q5** May agents trigger rollback to an older approved release without
  him, given a signed `min_version`?
- **Q6** Keep the panel reload question after an operator-approved install?
  We propose yes: it is built and costs one click.
- **Q7** Is a reproducible tarball rebuilt by two agents enough provenance, or
  also require GitHub artifact attestations? And for C, if ever revisited:
  does Chrome enforce content verification for an unlisted force-installed
  extension on a non-domain-joined Windows machine?

## 8. Reviewer ruling (security owner, 2026-12-07)

Direction endorsed: F1-F5 + A as Phase 0, B later, C shelved. Each code PR
(gate, sbb-install, bootstrap, B's keeper signing) is its own [SECURITY GATE].

- Q1: T6 is a hard precondition of Phase 0. Fix fleet-held root first;
  operator-run approve/install preferred over narrow sudoers.
- Q2: A is enough for Phase 1 once T6 is fixed, the running release was
  installed by `sbb-install` (hash in `audit.jsonl`), and section 6 passes.
- Q3: forced command is acceptable for Phase 0. `gate`: stdlib only,
  size-capped input, strict allowlist, no shell-out, fuzzed on malformed
  JSON; `sbb-install` never reachable through it. Section 6 item 2 is the
  load-bearing proof. "No login at all" is the Phase 2+ direction.
- Q4: B uses a separate Ed25519 release key (better: a hardware key he holds),
  never the keeper's secret-custody key.
- Q5: an agent may request rollback through the gate (audited); the panel
  はい is still required before the relay restarts on older bytes.
- Q6: keep the panel reload question.
- Q7: the two-agent reproducible rebuild is the primary control; GitHub
  attestations are defence in depth, not a Phase 0 blocker.
  Follow-up ruling: with no digits for him, A's anchor is a two-key signed
  release (two pinned signer keys, both signatures required), not the
  attestation. Without signing, no-digits A has no sound anchor and fill
  would have to wait for B.
- Q8 (open): signer key custody, so the two keys are not reachable from one
  compromised session (separate host/user or hardware token). Also: pinning
  the two public keys at bootstrap must not ask him to compare fingerprints;
  proposed: each signer's key is fetched over a separate channel by
  `sbb-install --bootstrap` and both must agree with the keys published in
  the repo at the reviewed tag.

## 9. Revised recommendation (2026-12-07, after Q8)

Two fleet agents can never be two independent signers: same uid is one
domain, and every fleet host trusts the fleet ssh key, so one compromised
agent reaches both keys. Only three things sit outside one agent's reach: the
operator's hands, a non-extractable hardware token, and the keeper VPS.

So A and B fold into one install path:

- `sbb-install` verifies a keeper-signed statement over the release SHA-256,
  signed with a release key on the keeper that is separate from its
  secret-custody key, released only after his TOTP approval. The GitHub
  attestation is checked as defence in depth.
- It is triggered either by him (`sudo sbb-install <ver>` at his terminal,
  break-glass) or by the root auto-updater. No per-release digits.
- The pin is `keeper.pub`, set once at bootstrap. This is the one irreducible
  out-of-band moment and cannot be made agent-derivable: either a one-time,
  lifetime fingerprint compare at the console, or token enrolment by touch.
  This is his call, put to him as a once-ever setup step, separate from the
  routine check codes he has ruled out.
- Keeperless alternative, only if he wants fill before keeper signing ships:
  one operator-held FIDO2/PIV token touched once per batched release.
- Rejected: two fleet-agent signers (same domain); a CI/OIDC signer (a
  merge-capable agent defeats it); attestation as anchor.

Consequences: Phase 1 (fill) depends on the keeper release-signing feature,
which is its own [SECURITY GATE]. Order: T6 fixed, keeper deployed, keeper
release signing reviewed, F1-F5 + `sbb-install` reviewed, section 6 PASS.

