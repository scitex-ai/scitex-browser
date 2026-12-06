---
description: |
  [TOPIC] CLI reference
  [DETAILS] The one command this package installs, `scitex-browser-bridge` (also `python -m scitex_browser`): actions, flags and exit codes.
tags: [scitex-browser-cli-reference]
---

# CLI reference

One command: `scitex-browser-bridge` (same as `python -m scitex_browser`).
What it is for and its rules: [16_bridge](16_bridge.md).

| Action | Effect |
|---|---|
| `status` | Is the relay up, paired, and the extension connected |
| `setup [--stage-windows]` | Copy relay and extension to the browser host and restart the relay |
| `list` | Tabs in the group, sites the operator added, running grant |
| `snapshot` | Text and elements of the tab (secret fields absent) |
| `wait [SELECTOR]` | Wait for load or for an element |
| `open URL` | Navigate the tab (prompted unless a grant covers it) |
| `click SELECTOR` | Needs `--allow-write`; always prompted |
| `fill SELECTOR VALUE` | Needs `--allow-write`; always prompted |
| `inbox` | Operator messages typed in the panel, each shown once |
| `reply TEXT` | Show a message in the panel chat |

Flags: `--allow-write`, `--tab ID`, `--timeout SECONDS`, `--json`.

Exit code: `0` success, `1` refused or failed, `2` usage error.
