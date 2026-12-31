---
description: |
  [TOPIC] Env Vars
  [DETAILS] Environment variables read by scitex-browser at import / runtime. Follow SCITEX_<MODULE>_* convention — see general/10_arch-environment-variables.md.
tags: [scitex-browser-env-vars]
---

# scitex-browser — Environment Variables

| Variable | Purpose | Default | Type |
|---|---|---|---|
| `SCITEX_BROWSER_CHROME_CACHE_DIR` | Override for the Chromium user-data dir used by Playwright sessions. | `$SCITEX_DIR/browser/runtime/chrome` | path |
| `SCITEX_BROWSER_BRIDGE_SSH_HOST` | Bridge: SSH name of the browser host. | none (required) | string |
| `SCITEX_BROWSER_BRIDGE_AGENTS` | Bridge: comma list of agent ids allowed to use it. | none (nobody) | list |
| `SCITEX_BROWSER_BRIDGE_DEFAULT_AGENT` | Bridge: agent that receives untagged chat messages. | none | string |
| `SCITEX_BROWSER_BRIDGE_AGENT_ID` | Bridge: caller id when `SCITEX_CARDS_AGENT_ID` is unset. | none | string |
| `SCITEX_BROWSER_BRIDGE_DIR` | Bridge: state directory on the browser host. | `~/.scitex/browser/bridge` | path |
| `SCITEX_BROWSER_BRIDGE_PORT` | Bridge: loopback port of the relay. | `9344` | int |
| `SCITEX_BROWSER_BRIDGE_AUDIT` | Bridge: audit log on the agent host. | `~/.scitex/browser/bridge/audit.jsonl` | path |

## Cross-package vars (read by scitex-browser but owned elsewhere)

scitex-browser also consumes credentials/config owned by other packages for
authenticated sessions (scholar paywall access, cloud login). These must be
set by the respective upstream package; scitex-browser reads them read-only:

| Variable | Owner | Purpose |
|---|---|---|
| `SCITEX_CLOUD_USERNAME` | scitex-cloud | SSO login for cloud sessions |
| `SCITEX_CLOUD_PASSWORD` | scitex-cloud | SSO password for cloud sessions |
| `SCITEX_SCHOLAR_OPENURL_RESOLVER_URL` | scitex-scholar | Institutional OpenURL resolver |
| `SCITEX_SCHOLAR_2CAPTCHA_API_KEY` | scitex-scholar | CAPTCHA-solving API key for paywall traversal |
| `SCITEX_SCHOLAR_ZENROWS_API_KEY` | scitex-scholar | ZenRows anti-bot proxy API key |
| `SCITEX_SCHOLAR_ZENROWS_PROXY_COUNTRY` | scitex-scholar | ZenRows geo override |
| `SCITEX_DIR` | ecosystem | Base SciTeX data directory |
| `SCITEX_CARDS_AGENT_ID` | scitex-cards | Identity of the calling agent (bridge) |

## Feature flags

None. All vars are configuration values, not flags.

## Audit

```bash
grep -rhoE 'SCITEX_[A-Z0-9_]+' $HOME/proj/scitex-browser/src/ | sort -u
```
