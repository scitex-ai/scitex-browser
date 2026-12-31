"""SciTeX Browser Bridge: agents operate one tab group in the operator's own Chrome.

Three parts, all in this sub-package:

* ``extension/``  an MV3 Chrome extension the operator loads unpacked. It is
  the enforcement point: tab group, granted sites, hard denylist, prompts,
  time-boxed grant, pause, chat. See ``extension/guard.js``.
* ``_server``     a relay that listens on the browser host's 127.0.0.1 only.
* ``_cli``        the agent-side command ``scitex-browser-bridge``.

Read ``README.md`` in this directory before use.
"""

from pathlib import Path

EXTENSION_DIR = Path(__file__).resolve().parent / "extension"

__all__ = ["EXTENSION_DIR"]
