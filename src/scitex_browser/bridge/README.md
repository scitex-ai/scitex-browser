# scitex_browser.bridge

Lets named agents on another machine operate web pages in the operator's
**own Chrome**, limited to the tabs he has put into the tab group
**`SciTeX Agents`**.

```
agent host                         browser host (loopback only)            Chrome
scitex-browser-bridge  --ssh-->    _server.py  127.0.0.1:9344  <--ws--     extension "SciTeX Agents" (side panel)
```

| Part | File | Runs on |
|---|---|---|
| Agent command `scitex-browser-bridge` | `_cli.py` | agent host |
| Relay (stdlib + `websockets`) | `_server.py` | browser host, 127.0.0.1 only |
| Chrome extension (MV3, unpacked) | `extension/` | the operator's Chrome |

Nothing listens on a network interface. The agent host reaches the relay by
running a short client over SSH on the browser host.

## The model: the tab group is the grant

A tab the operator has placed, by hand, in the group `SciTeX Agents` may be
read, navigated, clicked and filled by a named agent, with no question per
action and no list of sites. Taking the tab out of the group, or pressing
pause, ends that at once: every command is checked against the browser's own
tab and group data when it arrives and again immediately before it acts.

The extension has no code that creates, moves or groups a tab, a group or a
window, and there is no agent command for it.

## What nothing switches off (the floor)

| | Rule | Where |
|---|---|---|
| A | **Hard denylist.** Banking, payment, password-manager, webmail, cloud/developer-console and sign-in-provider sites are refused on every command, though the tab sits in the group. The chat shows one line with the reason. | `denylist.js`, `authorize()` in `guard.js` |
| B | **Secret fields.** Password, one-time-code and payment-card fields are never read and never filled; their values are `[HIDDEN]` in snapshots. Card-shaped numbers and labelled account numbers are masked in page text. On a page that shows a password box nothing is clicked or filled: the chat says 「（サイト名）にログインし直してください」 and the operator signs in himself. | `FIELD_RULES`, `sensitiveField()`, `page.js` |
| C | **Money and irreversible actions** (pay, buy, apply, confirm, cancel, delete, transfer, renew, change of holder, any POST form submit, …; Japanese and English words on the element, and the address behind a link or a navigation) are asked with **one yes/no line in the chat**. Unanswered for 120 seconds means no. | `confirmReason()` |

There is no setting, storage key, configuration entry or command-line flag
that removes A or B, for anybody.

For C the operator may answer 「この会話中は聞かない」. That is held in the
service worker's memory only, for the current conversation only, and ends on:
closing the panel, a new conversation, pause, the menu item
「確認を毎回きくに戻す」, a restart of Chrome or of the service worker. There is
no lasting "never ask".

## Host access, stated plainly

For the group to be the grant, Chrome has to let the extension see and script
whatever site a grouped tab shows. The extension therefore asks **once**, on
the operator's click on 「有効にする」 in the panel, for the optional host
permission `https://*/*`. Chrome's own dialog words this as reading and
changing data on all websites.

What that means:

- Technically, after that click Chrome lets this extension read the address
  and title of every https tab and inject script into any https page.
- The code does so only for tabs in the pinned group, after the denylist and
  field rules above. The guard tests assert the single decision point and the
  absence of tab-creating, tab-moving, cookie, history, download, debugger and
  network APIs.
- Nothing is granted by installing or updating; the manifest has no
  `host_permissions`. He can take the access back at any time in
  `chrome://extensions` → the extension → site access.
- A compromise of the extension's own files on disk would have that access.
  The folder is written only by `setup --stage-windows`.

## The panel

The extension is named `SciTeX Agents`, the same words as the tab group; the
panel header reads `SciTeX Agents (v0.3.1)`, the version taken from the
manifest.

The panel belongs to the tabs in the group and to no other tab. It is switched
on tab by tab (`chrome.sidePanel.setOptions({tabId, enabled})`) for tabs the
browser reports as members of the pinned group, and off again when a tab
leaves; there is no global panel. On any other tab the toolbar icon shows one
line, 「このタブはグループ外です」.

Chat only, laid out like the SciTeX Hub chat (same sizes, colour values from
the scitex-ui tokens, light and dark by the system setting):

- his messages on the right in a solid brand-colour bubble, with the time;
- agent replies on the left with the SciTeX mark, the agent's name and the
  time, rendered from markdown (paragraphs, headings, lists, code, bold,
  https links). The renderer builds DOM nodes with `createElement` and
  `textContent`; no HTML string is built or inserted (`markdown.js`);
- system lines (a refused site, a sign-in notice) and the yes/no line in a
  third, quiet style.

The text box starts three lines high and grows. Enter sends, Shift+Enter
breaks the line, and an Enter that confirms a Japanese conversion never sends.
A message that could not be sent stays in the box.

One status line and a pause button in the header. The 「…」 menu holds: new
conversation, the optional timer, (only while it is on) the way back to "ask
every time", and 「更新」.

There is no log, approval queue, site list or grant button in the panel.

### Version and update

`scitex-browser-bridge status` prints `extension_version` (what Chrome has
loaded) next to `staged_version` (the copy on the browser host), with a note
when they differ.

The relay tells the extension the staged version (in its welcome and in the
answer to each keep-alive). When it is higher than the running one, the panel
shows 「新しい版 vX.Y.Z があります」 with a 「更新」 button; the menu item does
the same at any time. Both call `chrome.runtime.reload()`: Chrome loads the
already-installed unpacked extension again from its own folder. Nothing is
downloaded, there is no update URL, and the value from the relay is used only
as a version number (digits and dots). The pairing and the https access are
kept; the conversation is not (it lives in session storage), so "don't ask in
this conversation" ends too. Chrome closes the panel on reload; he opens it
again with the toolbar icon.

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

## Audit

On disk only, never in the panel, never a typed value or chat text:

- browser host: `audit.jsonl` (mode 0600) in the relay's state directory, one
  line per command, written by the relay from the extension's answer (time,
  agent, action, URL without query string, result, and for a money action
  whether he was asked);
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
- Rule C is a heuristic over words, addresses and form methods. A control
  whose label, address and form say nothing (an icon-only button wired with
  script) is not asked about.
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
`_DEFAULT_AGENT`, `_DIR`, `_PORT`, `_AUDIT`. The calling agent is taken from
`SCITEX_CARDS_AGENT_ID`.

```
scitex-browser-bridge setup                  # copy relay + extension to the browser host
scitex-browser-bridge setup --stage-windows  # also copy the extension and launchers to the Windows folder
```

The operator loads `extension/` as an unpacked extension, opens the panel,
presses 「有効にする」 once, and pairs once inside a 3-minute window that only
he opens (`laptop/pair.sh`). Upgrading from 0.2.0 or 0.3.0: reload the
extension once in `chrome://extensions`, then press 「有効にする」 once. From
0.3.1 on, the 「更新」 button in the panel does the reload. The pairing is kept.

## Commands

```
scitex-browser-bridge status | list | snapshot | wait SELECTOR
scitex-browser-bridge open URL
scitex-browser-bridge --allow-write click SELECTOR
scitex-browser-bridge --allow-write fill SELECTOR VALUE
scitex-browser-bridge inbox
scitex-browser-bridge reply TEXT
```

An answer with `signInRequired: true` means the site has signed the operator
out: stop and wait for him.

A dropped SSH connection is retried (after 1 s and 3 s) for `status`, `list`,
`snapshot`, `wait` and `inbox` only. Commands that act are sent once; if the
connection drops while one runs, its answer is parked on the browser host
(mode 0600, one hour) and collected, so it is never repeated.

## Tests

```
pytest tests/scitex_browser/bridge        # guards (via node), relay, CLI
tests/scitex_browser/bridge/e2e.sh        # real extension in a throwaway browser profile
```
