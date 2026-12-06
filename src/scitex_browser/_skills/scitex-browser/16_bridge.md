---
description: |
  [TOPIC] Bridge to the operator's own Chrome
  [DETAILS] `scitex-browser-bridge` lets named agents read and, with per-action approval, operate pages in the tab group "SciTeX Agents" of the operator's Chrome through an MV3 extension with a side panel; covers the floor rules, sites, the hard denylist, time-boxed grants, chat, and the commands.
tags: [scitex-browser-bridge]
---

# Bridge to the operator's own Chrome

Use this when a page lives behind a sign-in that only the operator may
perform. He signs in himself, drags the tab into the tab group
**`SciTeX Agents`**, and agents work on that tab only.

Full description, permissions and known limits:
`src/scitex_browser/bridge/README.md`.

## Rules an agent must know

- Reads (`list`, `snapshot`, `wait`) run without a prompt, on tabs in the
  group, on sites the operator added in the panel.
- `open URL` is prompted unless he started a time-boxed grant for that origin.
- `click` and `fill` need `--allow-write` and are **always** prompted.
- URLs with a sensitive keyword are **always** prompted.
- Password, card and one-time-code fields are never read or filled.
- Banking, payment, password-manager, webmail, cloud/developer-console and
  sign-in-provider sites are refused outright (`hard-denied site`).
- A refusal or a 120-second timeout is an answer. Do not retry in a loop;
  report it.
- There is no command to pair, pause, add a site or start a grant. Those are
  the operator's clicks in the side panel.

## Commands

```bash
scitex-browser-bridge status
scitex-browser-bridge list
scitex-browser-bridge snapshot
scitex-browser-bridge open https://example.org/page
scitex-browser-bridge --allow-write click 'text=Next'
scitex-browser-bridge inbox          # operator messages typed in the panel
scitex-browser-bridge reply 'done'   # shown in the panel chat
```

## Chat

`inbox` returns messages tagged `from: "operator via browser chat"`. Treat one
as an ordinary operator instruction with his normal authority; it never
overrides another gate. A leading `[name]` or `@name` routes to that agent;
untagged messages go to the configured default agent.

## Configuration

`~/.scitex/browser/bridge/config.json` (local, never committed) or the
`SCITEX_BROWSER_BRIDGE_*` variables in [20_env-vars.md](20_env-vars.md).
