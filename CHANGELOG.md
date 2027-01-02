# Changelog

All notable changes to `scitex-browser` are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [0.3.1] - 2027-01-02

### Added

- Compare two saved versions of a web page with `scitex-browser-compare-saved`.
  Open the report offline to see the dated PDF pages side by side, with boxes
  around added and removed text. Keep the capture record beside each PDF.
- Before deploying a website update, compare pages at two live addresses with
  the desktop and phone views. The report shows layout, status, console errors,
  page height, and requests to other hosts.

## [0.3.0] - 2027-01-02

### Added

- Save a web page as a PDF with its final address, UTC capture time and SHA-256.
  Put a box around a quotation on a separate copy. Capture stops when the quote
  is missing or appears more than once. Quotation boxes require optional PyMuPDF.
- Record the original PDF and its capture details in Clew. Compare two saved
  versions of the same page to see lines added or removed in HTML and JSON.
- Bridge can open tabs in **SciTeX Agents** and save supported PDFs to Downloads.
  The agent gets the saved filename. The print command opens print preview.
- `status` lists shared sites with a temporary permission and its expiry.
  `watch` reports when a matching permission appears.
- The side panel shows the agent name and task. The operator can choose to
  receive requests from agents outside the allowlist. This option starts off.
  The launcher supplies the agent name as a label. The operator can delegate
  selected sites for 30 minutes. During that time, sending and publishing on
  those sites can proceed without another prompt. Purchases require a supported
  store and both per-order and 24-hour limits in the side panel.
  Purchases are blocked by default and when any setting is missing or invalid.
- Relay `restart` respects the operator's stop.
- Bridge 0.4.29 can place a one-time order at a store selected from the shared
  tabs when it can verify the total in yen and the same-site checkout. The
  24-hour limit covers all stores. A repeated order stops until the operator
  checks the outcome of the first attempt.

### Fixed

- Ordinary fields work on pages that also contain a password box. Bridge
  checks that the change took effect and reports when it stops form submission.
- Row menus that open on pointer down work. Pages with SVG links can be read.

## [0.2.0] - 2026-12-31

### Added

- Browser Bridge pairs a Chrome extension with an agent. It is for people who
  want help in their own browser while choosing which tabs to share. Put tabs
  in the **SciTeX Agents** group to let an agent read and work in them. The
  side panel shows requests for sensitive actions, lets you pause access, and
  supports messages, images, and documents.
- The Bridge limits automation to the shared group, protects recognized
  password, verification and payment fields, and asks before supported sign-in
  and purchase actions. The agent can read ordinary content in shared tabs.
  Keep confidential pages in personal tabs. The checks cannot recognize every
  sensitive site, field, or action, or protect against someone who already
  controls your browser or agent account.
- `scitex-browser-agent` runs time-limited jobs in a dedicated Chrome profile
  with site rules and an audit log.

### Fixed

- Bridge checks open and closed Shadow DOM for password inputs before treating
  a username field as ordinary. If Chromium cannot inspect the page, Bridge
  keeps that field protected. Login controls that a site does not expose as
  recognizable fields can still go undetected.
- Click and PDF download helpers work when Chrome has no fixed viewport.
  The JavaScript fill fallback works, and console capture stays bounded.
- `TestMonitor` saves screenshots and GIFs by session with
  `pip install 'scitex-browser[capture]'`.
- Dedicated Chrome startup reports failures and stops its local process when
  it times out.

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
