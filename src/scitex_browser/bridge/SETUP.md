# Bridge setup and operation

See the [Bridge overview](README.md) for site access and approvals.

### Reloading the extension (`reload-extension`)

`scitex-browser-bridge --allow-write reload-extension` asks the extension to
load itself again from its folder (`chrome.runtime.reload()`), so a version
staged with `setup --stage-windows` starts running. Chrome does not let an
extension script a `chrome://extensions` tab, so putting that tab in the agent
group does not help; this command is the supported way.

Loading new extension code is the owner's decision, every time:

- It ALWAYS raises the yes/no question in the panel, with the badge and the
  notification: 「アドインを更新しますか？（いま v0.4.1 → 新しい版 v0.4.2）」.
- Nothing answers it for him: not the timer, not an unlock window. It is
  not a page command and never passes `authorize()`. It waits in the
  queue as its own item; いいえ, or no answer within 24 hours, means
  nothing happens.
- It needs `--allow-write`, is refused while paused, and is written to the
  audit log like every command.

**What his yes approves is pinned.** The staged folder can be written by
whoever can stage, and its manifest version is only what the folder says of
itself. So:

1. The relay hashes the staged folder when the command arrives: SHA-256 over
   every file in it, sorted by path, path and content (`_pin.py`,
   `tree_sha256`). The relay is the process that can read that folder: it is
   `_server.py`, running in WSL on the browser host (the laptop) as his Linux
   user, and the folder is `%USERPROFILE%\scitex-browser-bridge\extension`,
   which it finds itself (`staged_dir`), not from a file.
2. It refuses, without asking him, unless the hash equals its pin. The pin is
   `extension.sha256`, committed beside the extension sources
   (`python _pin.py write`; a test fails when it does not match the sources,
   so every reviewed merge carries its own pin) and copied by `setup` beside
   the relay's `_server.py`. The relay reads it once, when it starts. It is
   never read from the staged folder: a pin file placed there is just one
   more file, which changes the hash (tested).
3. The question shows both versions and a short form of the hash:
   「いま v0.4.1 → 新しい版 v0.4.2」「照合コード: f7ef-1a00-3419」, and one
   line on what changes: `WHATS_NEW` in the staged `whatsnew.js`, which the
   relay reads from the same bytes it hashed, only when the hash is the pin,
   the line names the staged version, and it is one short printable line.
   Otherwise the question shows the version numbers alone.
   The extension asks nothing without a well-formed hash from the relay; an
   agent cannot supply one (the relay drops the agent's arguments).
4. After his はい the extension does not reload by itself. It tells the
   relay (`reload-approved`, with the hash his item showed). The relay
   hashes the folder THEN, which may be hours after the request, and sends
   `reload-go` only if that hash is its pin and is the hash he was shown;
   otherwise `reload-refused`. The extension reloads on `reload-go`, for
   that hash, within 15 seconds, once.
5. Audit (`audit.jsonl` on the browser host): the queued request, with the
   running version, the staged version and the full staged hash, the agent
   and the time; his answer; then a line `stage: go` or `stage: refused`
   with the staged and pinned hashes.

**What is carried over.** A reload clears `chrome.storage.session`. In this one
path, after `reload-go` has passed, the worker writes a hand-over record to
`chrome.storage.local` right before it reloads (`carry.js`): the live unlocks,
the live no-asks and the chat. The next worker reads it, deletes it, and only
then decides whether it counts:

- it is at most 60 seconds old, of the same pairing, the bridge is not paused,
  and Chrome started the worker because the extension was loaded again
  (`onInstalled`, reason `update`). When Chrome itself starts it is deleted
  unused;
- every record keeps its own end, so a reload never lengthens the 30 minutes,
  and goes through the usual sweep: a closed tab, a tab outside the group or an
  ended record is dropped;
- actions waiting for his yes are not carried; they end, and the chat says so;
- a reload from `chrome://extensions`, an update or an agent message writes no
  record, so everything ends there as before.

`audit.jsonl` says what happened: `owner-reload-handover` (what was handed
over, how many waiting actions ended), then `owner-reload-restored`, or
`owner-reload-discarded` with the reason, and an `owner-relock` or
`owner-noask-end` for each record that did not make it. For that moment the
chat text is on disk, in his Chrome profile. The panel closes with the reload
and Chrome opens a side panel only on his click, so the question tells him to
press the toolbar icon once.

**What this does not protect against.** Both the relay and its pin are put on
the laptop by `scitex-browser-bridge setup`, over the same SSH login that
stages the folder, from the `scitex-browser` package installed on the agent
host:

- (a) the installed package on the agent host
  (`~/.venv-3.12/lib/python3.12/site-packages/scitex_browser/`) can be
  modified by anything running as that Unix user there, which includes every
  fleet agent on that host;
- (b) the relay's files and pin on the laptop
  (`~/.scitex/browser/bridge/src/`: `_server.py`, `_pin.py`,
  `extension.sha256`) can be modified by anything that can log in to the
  laptop's WSL account over that SSH, which is the same set of agents.

So an agent that deliberately replaces the relay, the pin and the staged
folder together is not stopped by the pin. What the pin does stop: a staged
folder that is not the reviewed tree of the deployed relay (a stale, partial
or edited staging, or a stager that only writes the Windows folder), and a
swap while he is deciding. The independent check that remains is his own
eyes: the 照合コード in the question is the first 12 hex digits of the value in
`extension.sha256` of the merged commit. If the "two values, two senders"
practice used for the keeper VPS is wanted here, it needs no further code:
after a merge the security owner and the coordinator each run
`python src/scitex_browser/bridge/_pin.py print` on the merged commit and
each send him the first 12 digits; he presses はい only when both match the
code in the question.

After his はい the extension restarts and connects again by itself. Pairing is
kept (the pairing secret is in `chrome.storage.local`, which a reload does not
clear); he does not pair again. What is in `chrome.storage.session` is cleared
by the reload: the chat shown in the panel and every 30-minute unlock end
(each unlock is ended with its own audit line before the reload). The
side panel closes on the restart and Chrome will not reopen it by itself; he
clicks the toolbar icon. The CLI prints `version_before` and, once the
extension is connected again, `version_now`; `status` prints
`extension_version`.

Not verified in a real Chrome; to check on the owner's machine: (1) on a tab
outside the group the panel disappears, and it comes back on a group tab
where it was open; (2) the toolbar icon on an outside tab moves him to the
group tab and the panel is open there (Chrome may refuse to open a panel for
a tab that is not in front; then one more click on the icon is needed);
(3) clicking the notification does the same; (4) the panel on several group
tabs shows the same chat; (5) after `reload-extension` and はい the worker
reconnects without pairing and `status` shows the new version; (6) the
status line under the title is shown in full at his panel width.

### Voice input

The 「音声」 button beside the input dictates Japanese into the box.

- **Where the audio goes.** It uses Chrome's built-in speech recognition
  (`webkitSpeechRecognition`). Chrome sends the microphone audio to Google's
  speech service and returns text. The extension never holds the audio; no
  audio goes through the bridge or reaches an agent. The first press of a
  panel session says this and does nothing else; the second press starts.
- **It never sends.** The recognized text is put at the cursor for him to
  read and correct. Sending is still Enter or the send button. `voice.js` has
  no access to the service worker.
- **When the microphone is on.** From his press until the next press, a sent
  message, or the panel being hidden.
- **Permission.** Nothing is added to the manifest. Chrome asks for the
  microphone for this extension the first time. A side panel cannot always
  show that question; if the button answers 「マイクが許可されていません」, the
  link 「マイクの許可を設定する」 under the input opens `mic.html` in a tab,
  where one press on 「マイクを許可する」 lets Chrome ask (the stream is stopped
  at once; nothing is recorded there). The tab is opened by his click on an
  ordinary link, not by extension code.
- **If it cannot start**, the line under the input says why (no recognizer in
  this browser, no microphone, not allowed, the Google service unreachable,
  nothing heard).

Not verified in a real Chrome (no browser where this was written); to check
on the owner's machine: (1) the button starts recognition in the side panel
and Japanese text appears in the box; (2) whether Chrome shows the microphone
question in the side panel, or the `mic.html` link is needed; (3) that the
link opens a tab and the permission then holds for the side panel; (4) that
recognition stops when the panel is closed; (5) that the box grows to about
40% of the panel and then scrolls.

Chat only: his messages on the right, agent replies on the left with the
agent's name, a text box and a send button. One status line and a pause
button in the header. The 「…」 menu holds: new conversation, the optional
timer, and (only while it is on) the way back to "ask every time".

There is no log, approval queue or site list in the panel. The only control
that widens what agents may touch is the per-tab 30-minute button described in
"Owner-unlocked hosts", shown only while a mail or console tab is in the group.

### Optional timer

A stricter mode: 「15分だけ動かす」 / 「60分だけ動かす」. When it runs out, every
command is refused until he starts it again or chooses 「タイマーなし」
(the default: agents may act while the tab is in the group and not paused).

## Chat

The operator types in the panel; the text goes extension → relay → a queue
file on the browser host (`inbox.jsonl`, mode 0600). Agents read it with
`scitex-browser-bridge inbox` and answer with `scitex-browser-bridge reply`.

- The relay accepts chat only on the paired extension connection. Agents have
  no command that writes to the queue.
- The service worker accepts operator controls (chat, pause, yes/no, timer,
  pairing) only from the panel page itself (extension id, panel URL, top
  frame). Content scripts and web pages cannot post into it, and no page
  content is copied into the channel.
- Each message is tagged `from: "operator via browser chat"`. Agents treat it
  as an ordinary operator instruction with his normal authority. It is not a
  way around any other gate.
- Routing: a leading `[name]` or `@name` sends the message to that agent;
  otherwise it goes to the configured default agent.

### Files in the chat

Paste into the box, drop on it, or press 「ファイル」. An image shows as a small
preview, a document as its name and size (never its content), each with a × to
take it out before sending. Nothing leaves the panel until he sends the
message. 4 files per message, images and documents together.

- **What is accepted.** The bytes decide, and the name's extension must agree;
  the type the system claims is not read.
  - PNG, JPEG, WebP, up to 4 MB each (`images.js`).
  - PDF (`%PDF-`), up to 5 MB.
  - Text: txt md csv tsv json log yaml yml, up to 5 MB, valid UTF-8 without NUL, or Shift_JIS (Japanese Excel) without control characters. Saved byte for byte, so check the encoding when reading.
  - Office: docx xlsx pptx, up to 5 MB: a ZIP whose directory lists
    `[Content_Types].xml` and exactly one of `word/`, `xl/`, `ppt/`.
- **What is refused**, with the file's name and the reason in Japanese: macro
  files (docm, xlsm ..., and any Office file that lists a VBA project or macro
  sheets), HTML, SVG, scripts and programs, also when renamed to .txt; the old
  doc/xls/ppt; text in another encoding (Shift_JIS); everything else.
- **Checked three times** with the same rules: in the panel, in the worker
  (`files.js`), and in the relay (`_files.py`), which is the check that counts.
- **Where it goes.** Panel → worker → relay, one file per relay message (5 MB
  is 6.7 MB as base64; the relay's message limit is 8 MiB). The relay saves it
  in `~/.scitex/browser/bridge/inbox-files/` on the browser host, mode 0600 in
  a 0700 folder, by exclusive create: `<milliseconds>-<n>.<png|jpg|webp>`, or
  `<milliseconds>-<n>-<name>.<ext>` for a document, where the name keeps only
  letters, digits, `-` and `_`. The paths are in the inbox record (`files`);
  `inbox` prints `image (on the browser host): <path>` or
  `file (on the browser host): <path>`. The newest 40 files are kept.
- **What the relay never does.** It does not open, unpack, run, convert or
  forward the file; of a ZIP it reads the list of names. Only the paired
  extension connection can send a file; an agent connection cannot.
- **In the browser** only an image's small JPEG preview, or a document's name
  and size, stays with the chat line (`chrome.storage.session`).
- **Not covered.** A PDF or an Office file can carry links, embedded objects
  or text written to mislead an agent. The file is data for the agent, not an
  instruction, and is not scanned for malware.

## Audit

On disk only, never in the panel, never a typed value or chat text:

- browser host: `audit.jsonl` (mode 0600) in the relay's state directory, one
  line per command, written by the relay from the extension's answer (time,
  agent, action, URL without query string, result, and for a money action
  whether he was asked), plus one line for each owner unlock and relock;
- agent host: the CLI's own `audit.jsonl` (mode 0600).

## Permissions

| Permission | Why |
|---|---|
| `tabGroups` | find the `SciTeX Agents` group and read which tabs are in it |
| `scripting` | read or act on a page in a grouped tab |
| `storage` | pairing secret, pause flag, timer end (local); the current chat (session) |
| `alarms` | reconnect |
| `sidePanel` | the operator's panel |
| `optional_host_permissions: https://*/*` | see "Host access" above; granted only by his click |

Not requested: `debugger`, `<all_urls>`, `host_permissions`, `cookies`,
`history`, `webRequest`, `downloads`, `management`, `nativeMessaging`,
`tabs`, content scripts.

## Known limits

- **Injection inside a site he placed in the group.** Text on a logged-in,
  non-denylisted page can try to steer an agent that reads it. The floor
  bounds the damage (no secrets, no denylisted sites, a question before money
  and irreversible actions); it does not remove the risk.
- **Script injected into the merchant's own page.** The order question is
  built from what the real merchant origin shows. A script running on that
  origin (a compromised page, a malicious extension) could show one false
  total, to him and to this extension alike. What bounds it: the exact
  origin (no other host is read or clicked), his own eyes on the items,
  total and address in the question, and the caps he set, which refuse
  what exceeds them. It is not removed.
- **Rule C is a best-effort backstop, not a guarantee.** It reads words,
  addresses, form methods and whether the control sits in a dialog. A button
  wired with script that has no dialog ancestor, no form and a harmless label
  can still commit something without a question. On 2026-12-06 a change of
  domain holder was committed by a dialog's 「確認」 button that nothing
  asked about; that case is now asked (dialog rule, 「確認」 on a button) and
  that site is denied until he unlocks it, but the class is not closed. A
  flow with high consequences needs structural recognition and an unlock,
  as the merchant order gate has: the generic rule alone is not enough.
- Inside a dialog a button labelled exactly 閉じる / 戻る / いいえ / やめる /
  close / back / no is not asked. A site that puts its commit behind such a
  label is not caught by the dialog rule. キャンセル / cancel are asked
  everywhere, as before.
- The approvals queue binds a yes to a fingerprint of the control, the form
  and the order, not to the whole page (see "The approvals queue").
- The denylist is host-based and cannot name every bank or payment site.
  Rules B and C still apply on a site it misses.
- If the panel is closed when a question is asked, the badge shows `?`; an
  extension cannot open the panel by itself.

## Setup

Agent host, `~/.scitex/browser/bridge/config.json` (local, never committed):

```json
{"ssh_host": "<browser host>", "agents": ["<agent id>"], "default_agent": "<agent id>"}
```

or the environment variables `SCITEX_BROWSER_BRIDGE_SSH_HOST`, `_AGENTS`,
`_DEFAULT_AGENT`, `_DIR`, `_PORT`, `_AUDIT`. Add each allowed agent to
`config.json`. A launcher can supply the same comma-separated names through
`SCITEX_BROWSER_BRIDGE_AGENTS`.

```
scitex-browser-bridge setup                  # copy relay + extension to the browser host
scitex-browser-bridge setup --stage-windows  # also copy the extension and launchers to the Windows folder
```

`laptop/relay.sh` starts and stops the relay for `setup`, `pair.sh` and
`stop.sh`. Where a systemd user manager runs, the relay is the user service
`scitex-browser-bridge.service`: it starts at boot (with
`loginctl enable-linger`) and after a crash. Elsewhere it ends with the
machine, and `setup` says so. A stop by the owner (ブリッジ停止.cmd) stays in
force across reboots, and `setup` does not start the relay then (exit 3);
ペアリング開始.cmd ends the stop. On the browser host, run
`bash ~/.scitex/browser/bridge/src/laptop/relay.sh restart` to restart the
relay. If the operator has stopped it, this command exits with code 3.

The operator loads `extension/` as an unpacked extension, opens the panel,
presses 「有効にする」 once, and pairs once inside a 3-minute window that only
he opens (`laptop/pair.sh`). Upgrading from an earlier version: reload the
extension, then press 「有効にする」 once. The pairing is kept.

## Commands

```
scitex-browser-bridge status | list | snapshot | wait SELECTOR
scitex-browser-bridge open URL
scitex-browser-bridge --allow-write click SELECTOR
scitex-browser-bridge --allow-write fill SELECTOR VALUE
scitex-browser-bridge --allow-write reload-extension
scitex-browser-bridge approvals list | wait ID | cancel ID
scitex-browser-bridge inbox
scitex-browser-bridge reply TEXT
```

An answer with `signInRequired: true` means the site has signed the operator
out: stop and wait for him.

An answer with `pending: <id>` means the action waits for the owner's yes
and nothing was done. Go on with other work; `approvals wait <id>
--timeout N` returns the action's own result once he has answered, or
`pending` again after N seconds. Do not send the command again: that
adds a second item.

A dropped SSH connection is retried (after 1 s and 3 s) for `status`, `list`,
`snapshot`, `wait` and `inbox` only. Commands that act are sent once; if the
connection drops while one runs, its answer is parked on the browser host
(mode 0600, one hour) and collected, so it is never repeated.

## Tests

```
pytest tests/scitex_browser/bridge        # guards and owner unlock (via node), relay, CLI
tests/scitex_browser/bridge/e2e.sh        # real extension in a throwaway browser profile
```

## Save a PDF and identify the work

With the tab in **SciTeX Agents** and its site unlocked, run
`scitex-browser-bridge --allow-write --tab TAB save-pdf`. For a visible
same-origin PDF link or a simple GET download button, add its selector after
`save-pdf`. The relay returns and logs the saved name in the laptop Downloads
folder. The limit is 5 MiB per PDF. Bridge fetches the PDF again, so a
one-use address can fail. Redirects and script-only controls are refused. No new Chrome permission is needed. Update the relay with
`setup` before loading the extension.

The panel shows the current session name and action. Use `--task "Save receipts"`
for a more specific description. The panel and audit use the name the launcher
sets in `SCITEX_CARDS_AGENT_ID`. The command stops if that variable is missing or empty.
The name is a label. Agents running as the same user on the same machine can
set it to someone else's name. On delegated sites, sending and publishing can
proceed without another prompt. Any declared destination must also be selected.
For payments and orders, the operator must also select a supported store and
set a per-order and a 24-hour limit under **購入の上限を設定**. Purchases are
blocked by default. The extension also blocks them when any purchase setting
is missing or unreadable, including amount-only settings from older
versions. It must verify that the order is at the selected store and within
both limits.

In Bridge 0.4.29, choose one store at a time from the shared tabs. Changing
stores keeps the 24-hour spending total across all of them. The extension
requires a verifiable final total in yen, including tax and delivery, and
the order form must send to the same HTTPS site. Some checkouts need the
operator, including subscriptions, free trials, unclear totals, and payments
on another site. The extension uses the total shown by the store. It cannot
verify that the store will charge that amount.

If a purchase was attempted, check the order history before retrying. In
the side panel, mark that order as checked only after confirming its outcome.
Marking it as checked keeps the amount in the 24-hour total.

The panel switch **他の担当からの利用申請** starts off. The relay administrator
can issue a job credential in its private `job-credentials.json` registry,
keyed by job ID, with `sha256` of a random credential, `agent`, `task`, and
`until` in Unix milliseconds. Pass the job a private file containing its
`id` and `token` and set `SCITEX_BROWSER_BRIDGE_JOB_PROOF` to that file.
The registered job name must match the name supplied by the launcher.
Once the owner turns on the switch, the job can run `ask-browser` for a shared
tab. The panel names the requester and task. An owner yes grants that job up
to 30 minutes on that tab and origin, subject to the existing site permissions
and individual confirmations. Pause, a new pairing, or switching requests off
clears the grants. Keep the credential registry under relay administration.

Use `--allow-write new-tab URL` to open a background tab in the shared group.
The destination gets no site unlock from another tab. Use
`--allow-write --tab TAB print-page` to ask the owner to open Chrome print
preview for that tab. The browser lets the owner choose a printer or Save as
PDF. This version saves served PDFs directly and opens print preview for HTML.
