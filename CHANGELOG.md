# Changelog

All notable changes to `scitex-browser` are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Extra `capture` (`scitex-capture`), also part of `dev` and `all`.

### Fixed

- `TestMonitor` takes screenshots again: it imported a name `scitex_capture` does not
  have and skipped the error, so every session stayed empty.
- `TestMonitor.take_snapshot()` and `create_gif()` work with the files of the session.
- `TestMonitor` without `scitex-capture` raises `ImportError` with the install command;
  a session without any screenshot logs a warning.
- `CookieAutoAcceptor`, `BrowserMixin` and `ChromeProfileManager` are no longer `None`
  when an import fails; the import error is shown.
- `fill_with_fallbacks_async`: the JavaScript method never worked. It gave
  Playwright's `evaluate` two arguments, the error was swallowed, and the fill
  was reported as failed.
- `click_center_async` and `click_download_for_chrome_pdf_viewer_async` work on a
  page without a fixed viewport (`no_viewport=True`, or a browser attached over
  DevTools); both failed there.
- The console interceptor keeps at most 2000 entries also for script errors,
  resource errors and unhandled rejections, which grew without limit.
- README and skills: the examples for click, fill, popups, PDF and failure capture
  used arguments and methods that do not exist.
- Dedicated-profile launcher and agent browser (#66): a Chrome that is not ready
  in time is stopped instead of left behind, where it would have opened its
  DevTools endpoint later with no job guarding it. The error now says whether
  Chrome ended (with its exit code, at once), was still starting, or handed over
  to an open window, and quotes the end of what Chrome printed.
- Tests of the agent browser read Chromium from the disk once before the first
  timed start; on a fresh CI machine that first read alone is what timed out.

### Changed

- Bridge (extension 0.4.18), the operator's order of 2026-12-24: when the group
  `SciTeX Agents` is missing, an agent's `open` makes it again with one new
  background tab. Only for a page `open` may load without a question, never
  while paused, and never when a group with the title exists. His own tabs are
  not read, moved or grouped.
- Bridge (extension 0.4.17), the operator's request of 2026-12-24.
  - An agent's message in the panel is also a desktop notification (one per
    agent, the newer replaces the older; none while he looks at an agent tab
    with the panel open). A click opens the agent tab and the panel.
  - A page that blocks while its tab is behind another one: after 3 seconds of
    silence the worker shows that tab, after 6 its window; only a tab of the
    agent group, and the waiting call is never sent twice. If the page stays
    silent for 12 seconds the agent gets the reason and he a notification.
  - Postal and country code fields are ordinary fields, not secret codes.
- Bridge (extension 0.4.16), three requests of the operator, 2026-12-22.
  - Relay: a systemd user service on the browser host (`laptop/relay.sh`), so it
    comes back after a reboot or a crash. A stop by the owner stays in force, and
    `setup` does not override it. Only a process that is the relay is ever killed.
  - Files: the panel chat takes PDF, UTF-8 or Shift_JIS text (txt md csv tsv json log yaml)
    and docx/xlsx/pptx besides PNG/JPEG/WebP, by drop, paste or the 「ファイル」
    button; 5 MB per document, 4 files per message. The bytes decide the type
    and the extension must agree, in the extension and again in the relay;
    macro files, HTML, SVG, scripts and programs are refused with the file's
    name and the reason. `inbox` prints `file (on the browser host): <path>`.
    `setup` must be run again: an older relay refuses documents.
  - Reload: a reload he approved in the panel keeps his 30-minute unlocks, his
    no-asks and the chat (`carry.js`), with their original end. Nothing is
    carried over a reload from chrome://extensions, an update, a Chrome
    restart, a pause or a new pairing; waiting approvals still end. Audited as
    `owner-reload-handover` / `-restored` / `-discarded`.
  - Wording: the reload question states both versions, one line on what the
    staged version changes (`whatsnew.js`, read by the relay from the bytes it
    hashed) and that one click on the toolbar icon opens the panel again. The
    status line always begins with 接続済み or 未接続, says which tabs agents
    may use, and follows the panel's language instead of Chrome's.
- Bridge (0.4.15): a chat line may be 20000 characters (was 2000; long console
  pastes were cut at 2000 with no sign). The panel folds long lines.
- Bridge panel (0.4.14): an agent's fenced code (```) is shown monospace with
  a コピー button; long lines (over 8 lines or 600 characters), his and the
  agents', fold into an expandable block showing the first line and the size.
  Rendering stays textContent-only.

- Bridge (extension 0.4.14): owner-only no-ask. A side-panel button
  「確認なしで任せる（30 分）」 per agent-group tab lets agents go on there for
  30 minutes without his yes for form submissions, dialog buttons and action
  words (submit, generate, confirm, 送信, 確定); money is still asked (money
  words, money addresses, the purchase flow), as are the sign-in press and the
  extension reload. Made only from the panel page, kept in session storage,
  ended by 「やめる」, time, closing the tab, leaving the group, pause, a new
  pairing or a Chrome restart. The denylist, secret fields, sign-in pages and
  per-run `--allow-write` are unchanged. Commands run under it carry
  `noAsk: true` in their audit line. Operator, 2026-12-22.
- Bridge (extension 0.4.13): ticking a checkbox or radio is never asked (the
  submit is); a date picker named like `expires_at` is a date, not a card
  expiry (text/month expiry fields stay secret).
- Bridge (extension 0.4.12): on a site the owner unlocked from the side panel,
  his unlock is the grant. Ordinary typing and clicking (checkboxes, plain
  buttons) are no longer asked one by one; money, irreversible actions, form
  submissions and dialog buttons are still asked, each by itself. Operator,
  2026-12-22: a question per checkbox is a broken tool.
- Bridge: a free-text note field (name/id description, note, comment, memo) is
  judged by its own name and id only, and `oauth` no longer reads as `auth`; a
  token page's "Note — What's this token for?" was refused as a secret field.
  Secret types, autocomplete hints and real auth/token fields stay refused.
  Field rules moved from guard.js to fields.js (re-exported).

- Bridge chat: a line the operator types without `@name` is no longer stored
  with an empty addressee. The relay gives it to the default agent and
  records it in the inbox entry (`"to": "<agent>", "routed": "default"`).
  `scitex-browser-bridge setup` writes that agent, taken from `default_agent`
  in the agent host's config, to `default-agent` on the browser host. The
  relay now answers every chat line with `chat-saved`, which says who it was
  stored for, and the panel shows a line under his message:
  「affairs に届きました」 at once, then 「…まだ読まれていません」 after 5 minutes
  without an answer, and 「affairs が読みました」 once that agent answers with
  `scitex-browser-bridge reply`. Older lines with `"to": ""` still reach the
  agent that reads with the default flag.
- Bridge internals (no behaviour change): the service worker is split into
  `background.js`, `link.js` (the connection to the relay), `owner.js` (the
  owner's panel controls) and `queue.js` (the approvals queue and the
  indicator). The relay's chat inbox moved to `_inbox.py`, which `setup`
  now ships. The SSH transport and `setup` moved from `_cli.py` to
  `_host.py`. All names stay importable from their old modules.

- Bridge (extension 0.4.11): the side panel says where things stand in plain
  words, as one status line and one next action, numbered — 「① ペアリングする」
  with the folder and three steps, then 「② 操作させたいタブを『SciTeX Agents』
  グループに入れる」 with how (right-click the tab), then 「接続済み：AI が…
  操作できます」. 「再開」「グループにタブなし」「未ペアリング」「時間切れ」 and the
  other short labels are gone; the pause button reads 「AI を一時停止」 /
  「AI の操作を再開」. The words live in `steps.js`, in Japanese and English
  (chosen by Chrome's UI language). Fix: the pairing steps no longer vanish
  while the bridge restarts (the launcher restarts it) or before it is up;
  they stay until this Chrome is connected or he presses 「やめる」. The first
  press of 「ペアリングする」 also asks Chrome for the site access, so there is
  no separate 「有効にする」 step. The launcher's black window names the same
  button.

- Bridge: `cp.onamae.ne.jp` and the other `onamae.ne.jp` hosts are classed as
  "mail/account console" instead of "webmail" (hosts with a `webmail`/`mail`
  label keep "webmail"). A tier-1 refusal now reads
  `denied: <category> — the owner can allow it for 30 min from the side panel`
  and `list` shows the same words for such a tab. Hosts with a `signin` label
  are classed as "sign-in provider" (tier 2) instead of "cloud or developer
  console", and so is `entra.microsoft.com` (identity administration).

### Added

- `scitex_browser.agent_browser` and the `scitex-browser-agent` command: a
  dedicated research profile (`scitex-browser/agent-research-profile`) that
  named agents drive over DevTools bound to 127.0.0.1, per job, closed after.
  Isolation, not concealment: whatever the profile is signed in to is
  readable by an agent, so nothing that must hold lives there. Every
  navigation (first address, redirect hops, new tabs and popups, a top-level
  change from a frame) is checked before it loads against the bridge's
  denylist, read in place from `bridge/extension/denylist.js`, both tiers,
  plus domain/DNS management, merchant checkout, literal addresses and
  non-http(s) addresses; a refused top address is blocked, the job stops and
  the browser is closed. One-time-code and 2FA fields are never read or
  filled; passkey and order buttons are not pressed. Audit line per
  navigation, click and fill with origin only. Commands: `job start|stop|status`,
  `page open|list|snapshot|click|fill`. `launch_dedicated_chrome` gained an
  `extra_args` parameter.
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
- Bridge (extension 0.4.9), fix: a user-name field on a form with nothing
  to sign in to is no longer treated as a credential. Only a text input
  whose names match the user-name words and nothing else in the secret
  list, without a credential `autocomplete`, on a page with no password
  input at all (hidden ones counted) and no sign-in address. Everything
  else is refused and `[HIDDEN]` as before.
- Bridge (extension 0.4.8), **approvals queue**: a command that needs the
  owner's yes no longer blocks for 120 s and dies; it returns `pending: <id>`
  and waits in the side panel (who, origin, kind, question, since when, the
  item's hash), each item with its own はい / いいえ. New CLI:
  `approvals list | wait ID | cancel ID`. On his yes the stored command runs
  again from the top and must arrive at the same question (fingerprint of
  control, form, order or staged hash) in the same tab, else nothing is done.
  Items end after 24 h, on tab close, on leaving the page, on pause, new
  conversation and new pairing. Badge = count; one notification for the
  queue. `reload-extension`: the relay hashes the staged folder when the yes
  arrives (`reload-approved`) and only then sends `reload-go`.
- Bridge (0.4.8), **removed**: 「この会話中は聞かない」 and its memory
  (`skipApplies`, the `ask-always` message, the menu item). The audit value
  `confirmed: "not asked this conversation"` can no longer occur. There is no
  "approve all".
- Bridge (0.4.8), **asked more often**: any button inside a dialog
  (role=dialog / alertdialog, aria-modal, open `<dialog>`) unless it is
  labelled exactly as a way out; 「確認」 on a button.
- Bridge (0.4.8): `navi.onamae.com` is denied by default as
  "domain management" (tier 1: the owner's 30-minute unlock per tab).
- Bridge (extension 0.4.7): owner-confirmed purchases on a merchant site
  (`www.amazon.co.jp`, a reviewed list in `purchase.js`). The final order
  button is asked every time with items, quantities, total and address
  read from the page; per-order and 24-hour caps are set by the owner in
  the panel and an order over a cap, or with no cap, is refused; card and
  bank fields stay secret; the audit line has origin, item hash and total.
  `amazon.co.jp` becomes denied-by-default (owner unlock, 30 min). Order
  buttons on any other site are refused. Page selectors are unverified:
  an unreadable order refuses.
- Bridge (extension 0.4.6): images in the panel chat, following the agent chat
  of scitex-hub: paste, drag-and-drop or the 「画像」 button; previews with a
  remove button before sending. PNG / JPEG / WebP by content, 4 MB each, 4 per
  message. The relay saves each under `inbox-files/` on the browser host
  (0600, its own file name) and `inbox` prints the path. Nothing is run or
  forwarded.
- Bridge (extension 0.4.5), fix: the extension no longer names any site by a
  brand. The signed-out line is 「このサイト（<host>）のログインが切れています」;
  a test refuses brand or host names in extension sources outside the
  denylist data.
- Bridge, docs: the 0.4.4 sign-in press was measured in real Chrome and does
  not sign in: Chrome did not release the autofilled ID and password to the
  scripted click (the form submitted empty). README says so; the feature is
  kept as is and not extended.
- Bridge (extension 0.4.4): on a sign-in page an agent may press the page's
  own sign-in button (or passkey button), and nothing else. The owner is
  asked in the side panel every time; no skip, timer or unlock answers it;
  it is audited. No field of a sign-in page is filled or read: `snapshot`
  now returns no field value at all there, the login id included. Hard-denied
  hosts stay refused. A scripted click is not a user gesture, so Chrome may
  hold back a saved password; the answer says so when the page is still a
  sign-in page. No permission is added.
- Bridge (extension 0.4.3), fix: pressing 「ペアリング」 no longer throws away a
  working pairing. Until now each press stored a new secret at once, so a
  press while the bridge was only restarting left the extension refused
  until a full re-pairing. The new secret is now stored only after the
  bridge accepts it; if refused, the existing pairing is used again. The
  panel says why it is not connected and what to do, a dropped connection
  is retried after 3 s, and the bridge writes one line to `bridge.log` for
  each extension it accepts or refuses.
- Bridge (extension 0.4.2): the chat input is about four lines high, grows
  with the text up to 40% of the panel height and then scrolls. Enter still
  sends and Shift+Enter breaks the line; an Enter that confirms a Japanese
  conversion never sends. New 「音声」 button: Japanese voice input through
  Chrome's speech recognition. Chrome sends the microphone audio to Google's
  speech service; no audio goes through the bridge or reaches an agent. The
  recognized text is put into the input box and is never sent automatically.
  No new permission in the manifest; `mic.html` is a page he opens once to
  allow the microphone when the side panel cannot show Chrome's question.
- Bridge (extension 0.4.2): the side panel is shown on tabs in the agent
  group only; on any other tab it is hidden, and the toolbar icon (or a click
  on the pending-question notification) takes the owner to the group tab he
  used last with the panel. With no agent group the panel stays available
  everywhere for setup. The status line has its own row under the title, so
  「接続中」 is no longer cut short.
- Bridge (extension 0.4.2): new command `--allow-write reload-extension`.
  It asks the extension to load itself again from its folder
  (`chrome.runtime.reload()`). It always raises the owner's yes/no question
  in the side panel and nothing answers it for him (no skip, timer or unlock
  window); it is audited. The relay hashes the staged folder (SHA-256) and
  refuses unless it equals its pinned `extension.sha256`; the question shows
  both versions and a short form of the hash, and the extension reloads only
  after the relay has hashed the folder again. Every unlock ends with the
  reload. Pairing is kept. `status` now prints
  `extension_version`, and the command prints the version before and after.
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
