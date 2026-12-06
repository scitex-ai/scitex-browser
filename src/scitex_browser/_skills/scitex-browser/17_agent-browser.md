---
description: |
  [TOPIC] Dedicated agent browser (separate research profile)
  [DETAILS] `scitex-browser-agent` drives a separate browser profile over loopback DevTools for public sites, research, read-only work and sign-ins to low-consequence sites; covers what it is for, what it never loads, the job lifetime, the owner's steps and the commands.
tags: [scitex-browser-agent-browser]
---

# Dedicated agent browser

Use this for public sites, research, scraping, read-only work and sign-ins to
low-consequence sites, when no part of the task needs the operator's own
browser. For anything behind money, mail, identity or domains, use the
[bridge](16_bridge.md) instead.

Full description and the residual risks:
`src/scitex_browser/agent_browser/README.md`.

## Rules an agent must know

- **Isolation, not concealment.** Whatever this profile is signed in to can be
  read by an agent. Never sign in here to anything that must hold.
- **Never loaded:** banks, payment and card sites, password managers, sign-in
  providers, webmail and mail consoles, cloud and developer consoles, domain
  and DNS management, merchant checkout pages, literal network addresses,
  anything that is not http(s). The check runs on every load, redirect, new
  tab and popup.
- **A refused address stops the job.** The load is blocked, the browser is
  closed and the event is audited. Do not retry it; that site belongs to the
  bridge or to the operator. Start a new job for the rest of the work.
- **One-time codes, 2FA and passkeys are the operator's.** Such fields are not
  read or filled and a passkey button is not pressed. Stop and ask him.
- **No purchases.** Order and pay buttons are not pressed; card fields are not
  filled.
- A job lasts 30 minutes by default (120 at most). Always end with `job stop`:
  the DevTools endpoint must not stay open.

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

Run it on the machine that has the browser. `SELECTOR` is CSS (the `sel` from
`snapshot`) or `text=Visible label`. Every answer is one JSON object with
`ok`; `job stopped: …` in `error` means the job is over.
