# scitex_browser.bridge

Lets named agents on another machine read (and, with the operator's approval,
operate) web pages in the operator's **own Chrome**, limited to the tabs he
has put into the tab group **`SciTeX Agents`**.

```
agent host                         browser host (loopback only)            Chrome
scitex-browser-bridge  --ssh-->    _server.py  127.0.0.1:9344  <--ws--     extension (side panel)
```

Three parts:

| Part | File | Runs on |
|---|---|---|
| Agent command `scitex-browser-bridge` | `_cli.py` | agent host |
| Relay (stdlib + `websockets`) | `_server.py` | browser host, 127.0.0.1 only |
| Chrome extension (MV3, unpacked) | `extension/` | the operator's Chrome |

Nothing listens on a network interface. The agent host reaches the relay by
running a short client over SSH on the browser host.

## What the operator sees

Clicking the toolbar icon opens the **side panel**. Everything he controls is
there: pairing, pause, the list of sites, the time-boxed grant, the approval
cards, and the chat. No pop-up window is ever opened, so the pointer and the
keyboard stay where they are.

## Rules that hold in every state (the floor)

1. Every click and every fill is shown to the operator and runs only after he
   approves it. A grant does not change this.
2. Every URL that matches the sensitive keyword list (payment, renewal,
   transfer, cancel, delete, whois, settings, …; Japanese and romanised verbs
   included) is shown to him first. A grant does not change this.
3. Password, card, one-time-code and similar fields are never read and never
   filled. Their values are absent from snapshots and from every log.

An unanswered approval is refused after 120 seconds.

## Sites

The extension is installed with access to **no site**. The operator adds one
site at a time in the panel (type the host, press 追加, accept Chrome's own
permission dialog). The list is shown in the panel and each entry has a 削除
button. Access is per exact `https://host/` origin; subdomains are separate
entries.

### Sites that can never be added

`extension/denylist.js` holds a fixed list. The service worker checks it on
**every command**, for both the tab's current URL and the navigation target,
before the allowlist is consulted. A normal grant cannot switch it off;
changing it means editing reviewed code.

| Category | Examples |
|---|---|
| banking | online banking of Japanese and international banks; any host label containing `bank` |
| payments | Stripe, PayPal, Square, card company portals; labels such as `pay`, `checkout`, `card` |
| password manager | 1Password, Bitwarden, LastPass, Dashlane, Keeper, browser password pages |
| webmail | Gmail, Outlook, Yahoo Mail, Proton, Fastmail, registrar webmail; labels `mail`, `webmail` |
| cloud or developer console | AWS, Google Cloud, Azure, GitHub, GitLab, Cloudflare; label `console` |
| sign-in provider | Google, Microsoft and Apple account sign-in pages |

## Time-boxed grant

Started only by the operator's click in the panel. There is no agent command
for it, and the service worker accepts the request only from the panel page.

- Covers: navigation (GET) to a non-sensitive URL **inside one origin**, in
  the one tab the grant was started on. Reads were already unprompted.
- Choices: 10 minutes, 1 hour, "until I pause or Chrome restarts". The last
  one also ends after 2 hours; nothing lasts longer.
- Ends on: pause, pairing change, the tab leaving the origin, the tab leaving
  the group or closing, the site being removed, expiry, Chrome restart
  (it lives in `chrome.storage.session`).
- Shown as: minutes left on the toolbar badge, an orange tab group, and a
  countdown in the panel.

## Chat

The operator types in the panel; the text goes extension → relay → a queue
file on the browser host (`inbox.jsonl`, mode 0600). Agents read it with
`scitex-browser-bridge inbox` and answer with `scitex-browser-bridge reply`.

- The relay accepts chat only on the paired extension connection (the one
  authenticated with the extension secret). Agents have no command that
  writes to the queue.
- The service worker accepts a chat message only from the panel page itself
  (extension id, panel URL, top frame). Content scripts and web pages cannot
  post into it, and no page content is copied into the channel.
- Each message is tagged `from: "operator via browser chat"`. Agents treat it
  as an ordinary operator instruction with his normal authority. It is not a
  way around any other gate.
- Routing: a leading `[name]` or `@name` sends the message to that agent;
  otherwise it goes to the configured default agent.

## Permissions

| Permission | Why |
|---|---|
| `tabGroups` | find the `SciTeX Agents` group and read which tabs are in it |
| `scripting` | read or act on a page in an approved tab |
| `storage` | pairing secret, pause flag, grant, short activity log |
| `alarms` | reconnect and expiry timers |
| `sidePanel` | the operator's panel |
| `optional_host_permissions: https://*/*` | lets the panel **ask** Chrome for one origin at a time; grants nothing by itself |

Not requested: `debugger`, `<all_urls>`, `host_permissions`, `cookies`,
`history`, `webRequest`, `downloads`, `management`, `nativeMessaging`,
`tabs`, content scripts.

## Known limits

- A state-changing GET whose URL contains no sensitive keyword can run without
  a prompt while a grant is active. The operator accepts this by starting the
  grant; the keyword list is kept broad to narrow it.
- `optional_host_permissions` must be `https://*/*` for per-site requests to
  work. Access exists only after the operator accepts Chrome's dialog.
- If the panel is closed when an approval is needed, the badge shows `?` and
  he has to click the icon; an extension cannot open the panel by itself.
- The denylist is host-based. It cannot name every bank or payment site in
  the world; rules 1–3 above still apply on any site it misses.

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

The operator loads `extension/` as an unpacked extension, opens the panel and
pairs once, inside a 3-minute window that only he opens (`laptop/pair.sh`).

## Commands

```
scitex-browser-bridge status | list | snapshot | wait SELECTOR
scitex-browser-bridge open URL
scitex-browser-bridge --allow-write click SELECTOR
scitex-browser-bridge --allow-write fill SELECTOR VALUE
scitex-browser-bridge inbox
scitex-browser-bridge reply TEXT
```

A dropped SSH connection is retried (after 1 s and 3 s) for `status`, `list`,
`snapshot`, `wait` and `inbox` only. Commands that act or prompt are never
repeated automatically.

Every call is appended to an audit log (mode 0600): time, agent, action, URL
without query string, result. Typed values and chat text are not logged.

## Tests

```
pytest tests/scitex_browser/bridge        # guards (via node), relay, CLI
tests/scitex_browser/bridge/e2e.sh        # real extension in a throwaway browser profile
```
