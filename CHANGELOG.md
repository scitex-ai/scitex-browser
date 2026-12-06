# Changelog

All notable changes to `scitex-browser` are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Bridge: `cp.onamae.ne.jp` and the other `onamae.ne.jp` hosts are classed as
  "mail/account console" instead of "webmail" (hosts with a `webmail`/`mail`
  label keep "webmail"). A tier-1 refusal now reads
  `denied: <category> — the owner can allow it for 30 min from the side panel`
  and `list` shows the same words for such a tab. Hosts with a `signin` label
  are classed as "sign-in provider" (tier 2) instead of "cloud or developer
  console", and so is `entra.microsoft.com` (identity administration).

### Added

- `scitex_browser.bridge` and the `scitex-browser-bridge` command: named
  agents operate pages in the tab group "SciTeX Agents" of the operator's own
  Chrome. The group is the grant: a tab he places in it is read, navigated,
  clicked and filled without a question per action. Fixed floor: a denylist
  for banking, payment, password-manager, webmail, cloud-console and sign-in
  sites (see the owner-unlock entry below for the mail and console tier); password, one-time-code and card fields never read or filled; one
  yes/no line in the chat before money and irreversible actions. MV3
  extension (0.3.0) with a chat-only side panel, a loopback-only relay that
  writes the audit log, and an SSH-based CLI with retry for read-only calls.
  See `src/scitex_browser/bridge/README.md`.
- Bridge (extension 0.4.1): the side panel's header shows the version of the
  loaded extension, `SciTeX Agents (v0.4.1)`, read from its manifest. The
  desktop notification for a pending question now has a fixed body
  (「サイドパネルで内容を確認して「はい／いいえ」を押してください」); the field names and
  values of what would be sent are shown in the side panel only.
- Bridge: owner-unlocked hosts (extension 0.4.0). The denylist now has two
  tiers. Tier 1 (webmail, mail/account consoles, cloud and developer
  consoles) stays denied by default, and the owner can allow one exact host
  on one tab for 30 minutes with the side-panel button
  「このサイトをエージェントに操作させる（30分）」; the request is accepted from
  the panel page only. It ends on 「やめる」, tab close, the tab leaving the
  group, pause, a new pairing and a Chrome restart (session storage only). On
  an unlocked host every fill and every click that is not a plain link is
  asked each time, with the form's visible fields and values, and
  「この会話中は聞かない」 does not apply; secret fields stay unread and
  unfilled. Tier 2 (banking, payments, password managers, sign-in providers)
  stays denied for everybody. Unlock and relock are audited; `list` and
  `status` print `unlocked: <host> until HH:MM`.
- Bridge: a pending yes/no question cannot be missed. Red 「確認」 badge, a
  desktop notification that names the question (new `notifications`
  permission; no buttons, it cannot answer, clicking it opens the side
  panel), the question pinned at the top of the panel with the seconds left,
  and a CLI line on stderr when a click, fill or open has waited 5 seconds:
  `waiting for the owner's yes/no in the side panel (up to 120 s); no answer means no`.
- New dependency `websockets` (the bridge relay).
- `python -m scitex_browser` runs the bridge command.

## [0.1.17] - 2026-12-03

0.1.16 was tagged but never reached PyPI: every test leg of its release run
failed with `mkdir: cannot create directory '/data': Permission denied`. The
vendored `.github/ci/exec-in-sif.sh` put its scratch under `/data/gpfs`, which
exists only on Spartan, and the jobs ran on a compute node. 0.1.17 ships the
0.1.16 changes listed below, plus the fix.

### Fixed
- Release CI: test, build and publish run through the shared
  `scitex-ai/.github` sif-exec action. Job scratch goes under `RUNNER_TEMP`, and
  the CI SIF is pinned by path and SHA256 (#35).

## [0.1.16] - 2026-11-27

### Fixed
- Configure subprocess coverage via coverage.py `patch = ["subprocess"]` instead of installing a `.pth` hook into site-packages or overwriting `COVERAGE_PROCESS_START` / `COVERAGE_FILE` at test collection time.

### Added
- `scitex_browser.flows`: `launch_dedicated_chrome` / `attach_dedicated_chrome` /
  `attached_page` for a dedicated signed-in profile with loopback DevTools
  (native and WSL to Windows Chrome), tab-safe and close-only-what-we-launched.
- `github_create_fine_grained_token` (+ async form): fills, reads back and
  submits GitHub's fine-grained PAT form, hands the value only to a callback,
  and raises on any sign-in, sudo or 2FA prompt. Also
  `github_approve_token_request_async` and `github_delete_fine_grained_token_async`.
- Rendered HTML/text capture through `fetch_content`, `get_text`, `get_html`,
  `save_as_html`, and `save_as_text`, with matching async functions.
- Chat thread extraction through an existing CDP browser session, with
  transcript formatting and explicit extraction errors.

## [0.1.15]

### Added
- `scitex_browser.debugging.capture_debug_artifacts_async(page, label=...)` —
  always-on screenshot + HTML capture at any interaction so post-mortem of
  selector regressions is mechanical. This is the helper consumers import to
  satisfy the PA-305 browser-automation-debugging rule.

### Changed
- Route all package runtime writes under `~/.scitex/browser/runtime/`.

### Tests
- Drop playwright/`unittest.mock` mocks in favor of hand-rolled fakes and
  real-collaborator tests; satisfy PA-306 (no-mocks) and PA-307 (test-quality).

## [0.1.14]

- Initial CHANGELOG entry — see git log for prior history.
