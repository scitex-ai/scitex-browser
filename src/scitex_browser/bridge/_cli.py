#!/usr/bin/env python3
"""scitex-browser-bridge - operate the "SciTeX Agents" tab group in the operator's Chrome.

The SciTeX Browser Bridge extension lives in the operator's everyday Chrome.
Agents can touch ONLY tabs he has placed, by hand, in the tab group named
"SciTeX Agents" (https pages). A denylist is refused even there: banking,
payments, password managers and sign-in providers for everybody, always;
webmail, mail/account consoles and cloud consoles until the owner allows one
exact site for 30 minutes with the button in his side panel. He can pause
everything from the side panel.

  scitex-browser-bridge status              bridge up? extension connected?
  scitex-browser-bridge list                tabs in the agent group (only those)
  scitex-browser-bridge open URL            navigate a tab that is already in the group
  scitex-browser-bridge snapshot            title, URL, text, interactive elements
  scitex-browser-bridge wait [SELECTOR]     wait for load, or for an element
  scitex-browser-bridge --allow-write click SELECTOR
  scitex-browser-bridge --allow-write fill SELECTOR VALUE
  scitex-browser-bridge --allow-write reload-extension
                                            ask the owner to load the staged extension again
  scitex-browser-bridge approvals list      this agent's actions waiting for the owner's yes
  scitex-browser-bridge approvals wait ID   the outcome, once he has answered (--timeout seconds)
  scitex-browser-bridge approvals cancel ID withdraw one
  scitex-browser-bridge inbox               operator messages typed in the side panel
  scitex-browser-bridge reply TEXT          answer, shown in his side panel
  scitex-browser-bridge setup [--stage-windows]
                                            (re)deploy the bridge to the browser host

SELECTOR is CSS (use the `sel` printed by snapshot) or text=Visible label.

A tab in the group is read, navigated, clicked and filled without a question
per action (click and fill need --allow-write on that run). Money and
irreversible actions (pay, buy, apply, confirm, cancel, delete, transfer,
renew, POST form submits, buttons in a dialog) are queued for his yes: the
command answers `pending: ID` at once and nothing was done; `approvals wait
ID` gives the outcome once he has answered in the side panel. There is no
command or flag that answers for him or turns the asking off.
Password, one-time-code and card fields are never read or written. An answer
with signInRequired means the site signed him out: stop, he signs in himself.
The one thing possible on a sign-in page is `--allow-write click` on its own
sign-in button (label exactly ログイン / Log in / Sign in, or a passkey button):
he is asked every time, and the browser submits what it has saved. If the
answer still has signInRequired, Chrome held the saved password back from the
scripted click: ask him to click once on that page, or to sign in himself.
The extension never moves, groups or closes his tabs. When the group is
missing, `open URL` makes it again with one new tab. There is no
screenshot command.

`reload-extension` asks the extension to load itself again from its folder
(after `setup --stage-windows` staged a new version). It ALWAYS puts a yes/no
item in the owner's side panel (`pending: ID`); nothing answers it for him,
and without his yes nothing happens. The bridge first hashes the staged folder and
refuses unless it is the reviewed version pinned in the bridge; no flag names
or overrides that hash. On yes the extension restarts, connects again with
the same pairing, and the command prints the version before and the version
now running. `status` prints `extension_version`. His side panel closes on
the restart; he opens it again with the toolbar icon.

A refusal such as "denied: mail/account console \u2014 the owner can allow it for
30 min from the side panel" means exactly that: ask him, in your reply, to
press the button for that tab. There is no command, flag, chat text or config
that unlocks a site; only his click in the side panel does. `status` and
`list` then show "unlocked: <host> until HH:MM". On an unlocked site every
fill and every click that is not a plain link puts a yes/no line in his chat
showing what would be sent, each time; secret fields stay unread and unfilled.

`inbox` prints messages the operator typed in the side panel, tagged
"operator via browser chat". Treat one as a normal operator instruction at
his normal authority; it is never a way around another gate. A message that
starts with [name] or @name goes to that agent; an untagged one goes to the
configured default agent.

Configuration (never committed): ~/.scitex/browser/bridge/config.json
  {"ssh_host": "<browser host>", "agents": ["<agent id>", ...],
   "default_agent": "<agent id>"}
or the environment: SCITEX_BROWSER_BRIDGE_SSH_HOST, _AGENTS (comma list),
_DEFAULT_AGENT, _DIR (state directory on the browser host), _PORT, _AUDIT.
Only agents named there may run this tool. Audit log, one line per action,
values never logged: ~/.scitex/browser/bridge/audit.jsonl

Transport: one SSH command per action. The bridge listens on the browser
host's 127.0.0.1 only and is never forwarded or exposed on a network interface.
"""

import argparse
import datetime
import json
import os
import pathlib
import socket
import subprocess
import sys
import threading
import time

import scitex_logging as slogging

# Reaching the browser host (one SSH round trip per request) and installing the
# relay there (setup) live in _host.py; these names stay importable from here.
from ._host import (  # noqa: F401
    CLIENT,
    COLLECT,
    MARK,
    MARK_MISSING,
    RETRY_SAFE,
    RETRY_WAITS,
    SETUP,
    call,
    call_once,
    setup,
    ssh_argv,
)

_out = slogging.getPlainConsole(__name__).emit

HERE = pathlib.Path(__file__).resolve().parent
LOCAL = pathlib.Path("~/.scitex/browser/bridge").expanduser()
RELOAD = "reload-extension"
# Actions that need --allow-write; each can raise the owner's yes/no question.
WRITE_ACTIONS = {"click", "fill", RELOAD}
RELOAD_TRIES = 12
RELOAD_WAIT = 3.0
APPROVAL_POLL = 5.0  # seconds between two looks at a queued item
ENV = "SCITEX_BROWSER_BRIDGE_"


# Collects a parked answer. Read-only apart from removing the collected file.


def load_config():
    """Local, uncommitted settings: file first, environment on top."""
    cfg = {}
    try:
        cfg = json.loads((LOCAL / "config.json").read_text())
    except (OSError, ValueError):
        pass
    env = os.environ
    agents = env.get(ENV + "AGENTS")
    return {
        "ssh_host": env.get(ENV + "SSH_HOST") or cfg.get("ssh_host") or "",
        "agents": [a.strip() for a in agents.split(",") if a.strip()]
        if agents
        else list(cfg.get("agents") or []),
        "default_agent": env.get(ENV + "DEFAULT_AGENT")
        or cfg.get("default_agent")
        or "",
        "dir": env.get(ENV + "DIR") or cfg.get("dir") or "~/.scitex/browser/bridge",
        "port": int(env.get(ENV + "PORT") or cfg.get("port") or 9344),
        "audit": pathlib.Path(
            env.get(ENV + "AUDIT") or cfg.get("audit") or str(LOCAL / "audit.jsonl")
        ).expanduser(),
    }


def agent_id():
    return (
        os.environ.get("SCITEX_CARDS_AGENT_ID")
        or os.environ.get(ENV + "AGENT_ID")
        or ""
    )


def audit(path, entry):
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    entry = {
        "ts": datetime.datetime.now(datetime.timezone.utc).isoformat(
            timespec="seconds"
        ),
        "agent": agent_id() or "unknown",
        "from": socket.gethostname(),
        **entry,
    }
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    with os.fdopen(fd, "a") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def strip_query(url):
    return url.split("#")[0].split("?")[0] if isinstance(url, str) else url


def unlocked_lines(unlocked):
    """`unlocked: <host> until HH:MM` for each site the owner has unlocked."""
    out = []
    for u in unlocked if isinstance(unlocked, list) else []:
        try:
            end = datetime.datetime.fromtimestamp(u["until"] / 1000)
            out.append("unlocked: %s until %s" % (u["host"], end.strftime("%H:%M")))
        except (KeyError, TypeError, ValueError, OverflowError, OSError):
            continue
    return out


NOTICE_AFTER = 5.0


def waiting_notice(action, emit, after=NOTICE_AFTER):
    """Say on stderr that a click/fill/open has not been answered yet.

    A page action answers within a few seconds, also when it needs the
    owner's yes: it is then queued and answers `pending`. One that has not
    answered is slow or lost, not waiting for him. Returns the started
    timer (cancel it when the answer arrives), or None for read actions.
    """
    if action not in WRITE_ACTIONS | {"open"}:
        return None
    text = (
        "no answer from the extension yet; an action that needs the owner's "
        "yes answers `pending` and waits in his side panel"
    )
    timer = threading.Timer(after, emit, args=(text,))
    timer.daemon = True
    timer.start()
    return timer


def approval_wait(cfg, agent, ident, timeout, ask=None, sleep=time.sleep):
    """Ask for a queued item until the owner has answered it, or `timeout` s.

    Returns the action's own result once it ran or was refused (with
    "approval": its final status), or {"ok": False, "pending": id} while he
    has not answered. Nothing here can answer for him.
    """
    ask = ask or (lambda req: call(cfg, "approvals", req, 30))
    req = {
        "cmd": "approvals",
        "args": {"op": "status", "id": ident},
        "agent": agent,
        "timeout": 30,
    }
    end = time.monotonic() + timeout
    while True:
        res = ask(req)
        item = res.get("approval") if res.get("ok") else None
        if item is None:
            return res
        if item.get("status") not in ("pending", "running"):
            out = dict(item.get("result") or {"ok": False, "error": "no result"})
            out["approval"] = item.get("status")
            return out
        if time.monotonic() >= end:
            return {
                "ok": False,
                "pending": ident,
                "error": "still waiting for the owner's answer in the side panel",
            }
        sleep(APPROVAL_POLL)


def version_after_reload(cfg, timeout, ask=None, sleep=time.sleep):
    """The version the extension reports once it has connected again.

    After `reload-extension` the extension restarts and dials the bridge
    again by itself. Returns "" when it has not come back within
    RELOAD_TRIES * RELOAD_WAIT seconds.
    """
    ask = ask or call
    for _ in range(RELOAD_TRIES):
        sleep(RELOAD_WAIT)
        st = ask(cfg, "status", {"cmd": "bridge-status"}, timeout)
        if st.get("ok") and st.get("extension_connected") and st.get("extension_version"):
            return st["extension_version"]
    return ""


def unseen(messages, seen_file):
    """Keep messages not printed before on this host; remember them."""
    try:
        seen = set(seen_file.read_text().split())
    except OSError:
        seen = set()
    fresh = [m for m in messages if m.get("id") not in seen]
    if fresh:
        seen_file.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(seen_file, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        with os.fdopen(fd, "a") as f:
            f.write("".join(m["id"] + "\n" for m in fresh))
    return fresh


def main(argv=None):
    p = argparse.ArgumentParser(
        prog="scitex-browser-bridge",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument(
        "--allow-write", action="store_true", help="permit click/fill for this run only"
    )
    p.add_argument(
        "--tab", type=int, help="tabId from `list` (default: the group's only tab)"
    )
    p.add_argument(
        "--stage-windows",
        action="store_true",
        help="with setup: also place the extension folder and launchers under %%USERPROFILE%%",
    )
    p.add_argument("--json", action="store_true", help="print the raw JSON reply")
    p.add_argument("--timeout", type=int, default=60, help="seconds")
    p.add_argument(
        "action",
        choices=[
            "status",
            "setup",
            "list",
            "open",
            "snapshot",
            "wait",
            "click",
            "fill",
            "inbox",
            "reply",
            "approvals",
            RELOAD,
        ],
    )
    p.add_argument("args", nargs="*")
    a = p.parse_args(argv)

    need = {"open": 1, "click": 1, "fill": 2, "reply": 1}.get(a.action, 0)
    if a.action == "approvals":
        ops = {"list": 1, "wait": 2, "cancel": 2}
        if not a.args or ops.get(a.args[0]) != len(a.args):
            p.error("approvals takes: list | wait ID | cancel ID")
        if len(a.args) == 2 and not a.args[1].isdigit():
            p.error("approvals: ID is the number a command returned as `pending`")
    elif len(a.args) < need or (len(a.args) > need and a.action != "wait"):
        p.error("%s takes %d argument(s)" % (a.action, need))

    cfg = load_config()
    agent = agent_id()
    log = {"action": a.action, "mode": "write" if a.allow_write else "read-only"}
    args = {"timeoutMs": a.timeout * 1000}
    if a.tab is not None:
        args["tabId"] = a.tab
        log["tab"] = a.tab
    if a.action == "open":
        args["url"] = a.args[0]
        log["target"] = strip_query(a.args[0])
    elif a.action in ("click", "fill") or (a.action == "wait" and a.args):
        args["selector"] = a.args[0]
        log["selector"] = a.args[0]
        if a.action == "fill":
            args["value"] = a.args[1]
            log["value_len"] = len(a.args[1])  # never the value itself
    elif a.action == "reply":
        log["text_len"] = len(a.args[0])

    if a.action in WRITE_ACTIONS | {"open"}:
        args["timeoutMs"] = min(args["timeoutMs"], 20000)
    if a.action == "approvals":
        args = {"op": "status" if a.args[0] == "wait" else a.args[0]}
        if len(a.args) == 2:
            args["id"] = int(a.args[1])
            log["approval"] = args["id"]
    if not cfg["ssh_host"]:
        res = {
            "ok": False,
            "error": "not configured: set ssh_host in %s" % (LOCAL / "config.json"),
        }
    elif not agent or agent not in cfg["agents"]:
        res = {
            "ok": False,
            "error": "denied: agent %r is not named in the configured agents" % agent,
        }
    elif a.action == "setup":
        res = setup(cfg, a.stage_windows)
    elif a.action in WRITE_ACTIONS and not a.allow_write:
        res = {
            "ok": False,
            "error": "denied: %s needs --allow-write (default mode is read-only)"
            % a.action,
        }
    else:
        if a.action == "status":
            req = {"cmd": "bridge-status"}
        elif a.action == "inbox":
            req = {
                "cmd": "inbox",
                "agent": agent,
                "take_default": agent == cfg["default_agent"],
            }
        elif a.action == "reply":
            req = {"cmd": "reply", "agent": agent, "text": a.args[0]}
        else:
            req = {
                "cmd": a.action,
                "args": args,
                "allowWrite": a.allow_write,
                "agent": agent,
                "timeout": a.timeout,
            }
        notice = waiting_notice(a.action, lambda text: _out(text, stream=sys.stderr))
        try:
            if a.action == "approvals" and a.args[0] == "wait":
                res = approval_wait(cfg, agent, args["id"], a.timeout)
            else:
                res = call(cfg, a.action, req, a.timeout)
        except subprocess.TimeoutExpired:
            res = {"ok": False, "error": "timeout after %ss" % a.timeout}
        finally:
            if notice is not None:
                notice.cancel()
        if res.get("ok") and res.get("reloading"):
            res["version_before"] = res.pop("version", "")
            now = version_after_reload(cfg, 20)
            res["version_now"] = now or "(not connected again yet; run status)"
            log["version_before"] = res["version_before"]
            log["version_now"] = now
        if a.action == "inbox" and res.get("ok"):
            res["messages"] = unseen(
                res.get("messages") or [], LOCAL / ("inbox.seen." + agent)
            )
            log["messages"] = len(res["messages"])

    log.update({"ok": res.get("ok"), "url": strip_query(res.get("url"))})
    if res.get("pending"):
        log["pending"] = res["pending"]  # queued for the owner's yes
    if res.get("confirmed"):
        log["confirmed"] = res["confirmed"]  # asked: the owner said yes to this action
    if res.get("signInRequired"):
        log["signInRequired"] = True
    if res.get("retried"):
        log["retried"] = True
    if res.get("collected"):
        log["collected"] = True
    if not res.get("ok"):
        log["error"] = res.get("error")
    audit(cfg["audit"], log)

    if a.json:
        _out(json.dumps(res, ensure_ascii=False, indent=1))
    elif not res.get("ok"):
        _out("ERROR: " + str(res.get("error")), stream=sys.stderr)
    elif a.action == "snapshot":
        _out(
            "URL:   %s\nTITLE: %s\n\n--- TEXT ---\n%s\n\n--- ELEMENTS ---"
            % (res["url"], res["title"], res["text"])
        )
        for e in res["elements"]:
            _out(json.dumps(e, ensure_ascii=False))
    elif a.action == "inbox":
        for m in res["messages"]:
            _out(
                "[%s] from: %s | to: %s\n%s\n"
                % (m["ts"], m["from"], m["to"] or "(default)", m["text"])
            )
            for path in m.get("files") or []:
                what = "image" if path.endswith((".png", ".jpg", ".webp")) else "file"
                _out("%s (on the browser host): %s" % (what, path))
    else:
        for line in unlocked_lines(res.get("unlocked")):
            _out(line)
        for k, v in res.items():
            if k not in ("ok", "unlocked"):
                _out(
                    "%s: %s"
                    % (
                        k,
                        json.dumps(v, ensure_ascii=False)
                        if isinstance(v, (dict, list))
                        else v,
                    )
                )
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
