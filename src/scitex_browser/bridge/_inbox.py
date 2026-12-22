"""The operator's chat inbox on the browser host (used by _server.py).

A line he types in the extension's side panel is stored in inbox.jsonl (mode
0600) with the provenance "operator via browser chat" and an addressee:
his leading `@name` / `[name]`, else the default agent named in
`default-agent` (written by `scitex-browser-bridge setup` from the agent
host's config). Agents read their messages with the relay's `inbox` request.
"""

import json
import re
import time

try:
    from . import _files
except ImportError:  # run as a script on the browser host, the modules beside it
    import _files

_append_private = _files._append_private

CHAT_MAX = 20000  # long console pastes (operator 2026-12-22); the panel folds them
INBOX_KEEP = 200
PROVENANCE = "operator via browser chat"
ROUTE = re.compile(
    r"^\s*(?:\[([A-Za-z0-9_-]{1,40})\]|@([A-Za-z0-9_-]{1,40}))[\s:：,、]*"
)
AGENT_NAME = re.compile(r"^[a-z0-9_-]{1,40}$")


def route_chat(text):
    """Split a leading `[name]` or `@name` tag off a chat line.

    Returns (to, body). `to` is "" when there is no tag: inbox_put() then
    gives it to the default agent. The tag form is the one used for mail routing.
    """
    m = ROUTE.match(text)
    if not m:
        return "", text.strip()
    body = text[m.end() :].strip()
    return (m.group(1) or m.group(2)).lower(), body or text.strip()


def default_agent(state_dir):
    """The agent that takes a message with no `@name`: `default-agent`, written by setup."""
    try:
        name = (state_dir / "default-agent").read_text().strip().lower()
    except OSError:
        return ""
    return name if AGENT_NAME.match(name) else ""


def inbox_put(state_dir, text, seq, files=()):
    """Store one operator message. Called only from the extension connection.

    ``files``: paths of images and documents he attached, saved by `_files`.
    The addressee is decided here and recorded: his `@name`, else the
    default agent (``"routed": "default"``); "" (``"none"``) only when
    setup named no default agent. Old records with ``"to": ""`` still reach
    the agent that asks with ``take_default``.
    """
    files = [str(p) for p in files][: _files.IMAGES_MAX]
    if not isinstance(text, str):
        return None
    text = text.strip()[:CHAT_MAX]
    if not text and not files:
        return None
    to, body = route_chat(text)
    routed = "named" if to else "default"
    to = to or default_agent(state_dir)
    rec = {
        "id": "%d-%d" % (int(time.time() * 1000), seq),
        "ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "from": PROVENANCE,
        "to": to,
        "routed": routed if to else "none",
        "text": body,
    }
    if files:
        rec["files"] = files
    _append_private(state_dir / "inbox.jsonl", json.dumps(rec, ensure_ascii=False))
    return rec


def inbox_take(state_dir, agent, take_default):
    """The latest messages addressed to `agent` (read-only).

    Reading changes nothing here, so a poll whose answer is lost on the way
    loses no message; the caller remembers which ids it has already seen.
    """
    agent = str(agent or "").lower()
    out = []
    try:
        lines = (state_dir / "inbox.jsonl").read_text().splitlines()
    except OSError:
        lines = []
    for line in lines:
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        mine = rec.get("to") == agent or (rec.get("to") == "" and take_default)
        if agent and mine:
            out.append(rec)
    return out[-INBOX_KEEP:]
