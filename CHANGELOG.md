# Changelog

All notable changes to `scitex-browser` are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `scitex_browser.bridge` and the `scitex-browser-bridge` command: named
  agents operate pages in the tab group "SciTeX Agents" of the operator's own
  Chrome. The group is the grant: a tab he places in it is read, navigated,
  clicked and filled without a question per action. Fixed floor: a denylist
  for banking, payment, password-manager, webmail, cloud-console and sign-in
  sites; password, one-time-code and card fields never read or filled; one
  yes/no line in the chat before money and irreversible actions. MV3
  extension "SciTeX Agents" (0.3.1) with a chat-only side panel that exists on
  group tabs only and reloads itself from its own folder on 「更新」, a loopback-only relay that
  writes the audit log, and an SSH-based CLI with retry for read-only calls.
  See `src/scitex_browser/bridge/README.md`.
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
