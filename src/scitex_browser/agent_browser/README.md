# scitex_browser.agent_browser

A **separate browser profile** that named agents drive from start to finish,
for research on public sites and for sign-ins to low-consequence sites. It is
not the owner's everyday browser and never touches it.

```
agent  --ssh-->  scitex-browser-agent  --unix socket-->  job process (the guard)
                                                            |  DevTools, 127.0.0.1 only
                                                         browser, profile "agent-research-profile"
```

| Part | File |
|---|---|
| Command `scitex-browser-agent` | `_agent_cli.py` |
| Job process: starts the browser, holds the guard, closes the browser | `_daemon.py`, `_job.py` |
| Which addresses may load | `_policy.py` (host data: the bridge's `denylist.js`) |
| Which fields and buttons are left alone | `_fields.py`, `_page.py` |
| Profile, bind address and launch-line checks | `_profile.py` |
| Audit log | `_audit.py` |

The browser is started the way the existing dedicated profile is
(`scitex_browser.flows.launch_dedicated_chrome`): headless, its own
user-data directory, DevTools on a port the browser picks on 127.0.0.1. From
WSL a Windows path starts the Windows browser.

## Read this first: isolation, not concealment

This profile keeps the agents' browsing apart from the owner's everyday
browser. It hides nothing from the agents.

- Anything this profile is signed in to can be read by an agent: its cookies,
  and a password that sits in a form on a page. A snapshot shows `[HIDDEN]`
  for a password box, but that is tidiness. An agent that drives the browser
  can reach the value another way.
- Therefore: **Nothing that must hold may live in this profile.** Sign in here
  only to sites where a leaked session or password costs little.
- What must hold (money, mail, identity, domains) stays in the owner's
  everyday browser, behind the bridge (`scitex_browser.bridge`) and its
  yes/no questions.

## What it is for

Public sites, research, scraping, read-only work, and sign-ins to
low-consequence sites (for example a procurement portal account whose loss
would cost a password reset).

## What it never loads

| Class | Source of the host list |
|---|---|
| Banks and brokers; payment and card sites; password managers; sign-in providers and identity administration | the bridge's list, tier 2 |
| Webmail, mail and account consoles; domain management (for example `navi.onamae.com`); cloud and developer consoles; listed shops as a whole | the bridge's list, tier 1 |
| Further domain and DNS management hosts (other registrars, hosts with a `dns` label) | added here |
| Merchant checkout pages (a checkout step in the address, on any host) | added here |
| Literal network addresses (`127.0.0.1`, `192.168.…`), single-word hosts, and anything that is not `http` or `https` (`file:`, `chrome:` …) | added here |

- The host data is the bridge's own file,
  `bridge/extension/denylist.js`. It is read in place, not copied. If that
  file cannot be read exactly, nothing loads. Only the additions in the last
  three rows are kept here (`EXTRA_*` in `_policy.py`).
- The bridge lets the owner open a tier-1 site for 30 minutes with a button.
  There is no owner at this browser and no such button: both tiers are
  refused, always.
- Every load is checked before the request leaves the browser: the address an
  agent asks for, each redirect hop, a tab or popup that a page opens, and a
  change of the top address made from inside a frame. A tab is held by the
  browser until the guard is attached to it.
- When a top address is refused, it is blocked, **the job stops**, the browser
  is closed and the event is written to the audit log. The agent starts a new
  job to go on.
- A refused host inside a frame of an allowed page is not loaded and is
  written to the audit log; the job goes on.
- Buying is not done here: purchases stay on the bridge. Besides the checkout
  addresses, a button that places an order or pays is not pressed, and
  card-number fields are never read or filled.

## The profile

- One directory, named `scitex-browser/agent-research-profile`, for example
  `%LOCALAPPDATA%\scitex-browser\agent-research-profile`. Any other path is
  refused: a browser's default data directory, a folder inside one, the
  calendar automation profile, a path with `..`, a relative path.
- A link is followed first, so a directory with the right name that leads to
  an everyday profile is refused. So is a profile whose cookie or password
  files are links to somewhere else.
- Cookies and saved passwords are files inside the profile directory, sealed
  with a key that is kept in the same directory. A separate directory has its
  own and cannot open another profile's. Nothing is ever copied in.
- **No Sync.** Sync is the one way data from another profile could arrive. The
  browser is started with Sync and browser sign-in switched off, and the job
  refuses to start when the profile's own settings show a browser account or
  Sync. The sign-in page of the browser's account provider is on the refused
  list as well.

## The DevTools endpoint

- It listens on 127.0.0.1 only. Any other bind address in the configuration is
  refused, the launch line is inspected before the process is started, and
  after the start the job checks that the port does not answer on this
  machine's network addresses.
- It exists from `job start` to the end of the job, and is closed when the job
  ends: on `job stop`, on a refused address, when the browser goes away, or at
  the time limit (30 minutes by default, 120 at most). The job checks that
  nothing answers on the port any more and writes the result to the audit log.
- A second job on the same profile is refused while an endpoint is listening.
  `job stop` with no job running closes an endpoint left behind by a process
  that was killed.
- Agents do not get the port. Commands go through a Unix socket in the state
  directory (mode 0600), which is not a network listener.

## Audit

`~/.scitex/browser/agent/audit.jsonl`, mode 0600, one line per event:

```json
{"ts": "2026-12-06T09:00:00+00:00", "agent": "<agent id>", "job": "<job id>", "action": "navigation", "origin": "https://www.example.go.jp", "tab": "1A2B3C4D"}
```

- Written for every navigation (each allowed top-level load and each refused
  one), every click and fill (and each refusal), every snapshot and list, the
  start and stop of a job and the closing of the endpoint.
- A line has the time, the agent, the job, the action and the origin
  (`scheme://host[:port]`). For a click or fill it also names the element
  (its tag and label).
- It holds never a typed value, never a cookie, and no path or query string.
  The code that writes it rejects any other field.

## The owner's steps

One-time codes, 2FA and passkeys are the owner's. The driver never reads and
never fills a one-time-code or 2FA field (its value is not taken out of the
page), and it does not press a passkey or security-key button. When a site
asks for one, the agent stops and asks the owner. He signs in to that site
himself, in an ordinary window of this profile, while no job is running.

## What remains possible (residual)

- The fleet SSH login can start this profile. Any agent that can log in to
  the machine can start the browser on this directory without this driver,
  and then nothing here applies.
- The gate is writable by the agents: the driver's own checks can be edited by
  an agent, because the installed package and the configuration file belong to
  the same account the agents use. The checks stop mistakes and a page that
  talks an agent into something; they do not stop an agent that sets out to
  remove them.
- The refused list is host-based and cannot name every bank, shop or mail
  site. A site it misses is loaded.
- Text on a page can try to steer an agent that reads it.

That is why nothing that must hold may live here.

## Commands

```
scitex-browser-agent job start [--minutes N] [--headed]
scitex-browser-agent job status
scitex-browser-agent job stop
scitex-browser-agent page open URL [--new] [--tab ID]
scitex-browser-agent page list
scitex-browser-agent page snapshot [--tab ID]
scitex-browser-agent page click SELECTOR [--tab ID]
scitex-browser-agent page fill SELECTOR VALUE [--tab ID]
```

`SELECTOR` is CSS (use the `sel` printed by `snapshot`) or `text=Visible
label`. `VALUE` `-` reads standard input. Every answer is one JSON object with
`ok`. There is no command for cookies, storage, script, screenshots or
downloads; downloads are switched off in the browser.

Run it on the machine that has the browser (from the agent host: over SSH).

## Setup

`~/.scitex/browser/agent/config.json` on that machine (local, never
committed):

```json
{"profile": "C:\\Users\\<user>\\AppData\\Local\\scitex-browser\\agent-research-profile",
 "agents": ["<agent id>"]}
```

or the environment variables `SCITEX_BROWSER_AGENT_PROFILE`, `_AGENTS`,
`_DIR`, `_CHROME`. The calling agent is taken from `SCITEX_CARDS_AGENT_ID`;
only agents named in `agents` may use the command, and a job answers only the
agent that started it.

## Not verified on the owner's machine

Written and tested on a Linux host with a throwaway Chromium. Nothing was
started on the owner's laptop. To check there, in this order:

1. **Saved passwords.** The click is real input sent through DevTools
   (`Input.dispatchMouseEvent`; the test page sees `isTrusted: true`), not a
   scripted click. Whether the browser then hands a saved password to the
   page, in a headless window and in a window started with `--headed`, was
   not tested. If it does not, an agent types the password of a
   low-consequence site with `page fill`.
2. That the Windows browser, started from WSL, listens on 127.0.0.1 only
   (the job's own check connects from WSL; confirm once with
   `netstat -ano` on Windows).
3. That the settings file of a real profile shows a browser account the way
   the Sync check expects (`account_info`, `consented_to_sync`).
4. That a folder junction on Windows is seen as a link from WSL.
5. That the browser is really gone after `job stop` (Task Manager).

## Tests

```
pytest tests/scitex_browser/agent_browser
```

The tests use no stand-ins: a real Chromium in a throwaway profile, driven
through the same launch path, against a local web server to which every host
name resolves. They are skipped where no Chromium is installed.
