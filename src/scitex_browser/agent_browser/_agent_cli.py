#!/usr/bin/env python3
"""scitex-browser-agent - drive the dedicated agent browser profile.

A separate browser profile, kept for research on public sites and for
sign-ins to low-consequence sites. It is NOT the owner's everyday browser.

  scitex-browser-agent job start [--minutes N] [--headed]
  scitex-browser-agent job status
  scitex-browser-agent job stop
  scitex-browser-agent page open URL [--new] [--tab ID]
  scitex-browser-agent page list
  scitex-browser-agent page snapshot [--tab ID]
  scitex-browser-agent page click SELECTOR [--tab ID]
  scitex-browser-agent page fill SELECTOR VALUE [--tab ID]

Run it on the machine that has the browser. SELECTOR is CSS (use the `sel`
printed by snapshot) or text=Visible label. VALUE `-` reads standard input.

What to know before using it:

- Isolation, not concealment. Anything this profile is signed in to (its
  cookies, a password in a form) can be read by an agent. Nothing that must
  stay out of an agent's reach may be signed in here.
- Never loaded: banks, payment and card sites, password managers, sign-in
  providers, webmail and mail consoles, cloud and developer consoles, domain
  and DNS management, merchant checkout pages, literal network addresses and
  anything that is not http(s). The address is checked on every load,
  redirect, new tab and popup. A refused address is blocked, THE JOB STOPS and
  the browser is closed; start a new job to go on. Purchases and the sites
  above belong to the guarded bridge (scitex-browser-bridge).
- One-time codes, 2FA and passkeys are the owner's: such fields are never
  read or filled, and a passkey button is not pressed.
- DevTools listens on 127.0.0.1 only, from `job start` to `job stop` (or the
  time limit, at most 120 minutes), and is closed after.
- There is no command for cookies, script, screenshots or downloads.

Configuration: ~/.scitex/browser/agent/config.json
  {"profile": "<...>/scitex-browser/agent-research-profile",
   "agents": ["<agent id>", ...]}
or the environment: SCITEX_BROWSER_AGENT_PROFILE, _AGENTS (comma list), _DIR,
_CHROME. The calling agent is SCITEX_CARDS_AGENT_ID. Audit log, one line per
navigation, click and fill (time, agent, origin, action; never a value):
~/.scitex/browser/agent/audit.jsonl
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import os
import subprocess
import sys
import time

import scitex_logging as slogging

from ..flows._dedicated_profile import attach_dedicated_chrome
from ._audit import Audit
from ._daemon import (
    DEFAULT_MINUTES,
    MAX_MINUTES,
    Settings,
    call,
    check_agent,
    check_start,
    close_endpoint,
    load_settings,
)
from ._profile import AgentBrowserError

_out = slogging.getPlainConsole(__name__).emit

START_WAIT = 60.0


def _show(data: dict) -> None:
    _out(json.dumps(data, ensure_ascii=False, indent=1))


def _last(settings: Settings) -> dict:
    with contextlib.suppress(OSError, ValueError):
        return json.loads((settings.dir / "last.json").read_text(encoding="utf-8"))
    return {}


def job_start(settings: Settings, agent: str, a) -> int:
    check_start(settings, agent)
    if not 0 < a.minutes <= MAX_MINUTES:
        raise AgentBrowserError(f"a job lasts at most {MAX_MINUTES} minutes")
    if call(settings, {"agent": agent, "cmd": "status"}, timeout=5) is not None:
        raise AgentBrowserError("a job is already running; `job stop` ends it")
    settings.dir.mkdir(parents=True, exist_ok=True)
    os.chmod(settings.dir, 0o700)
    cmd = [sys.executable, "-m", "scitex_browser.agent_browser._daemon"]
    cmd += ["--minutes", str(a.minutes)] + (["--headed"] if a.headed else [])
    fd = os.open(
        settings.dir / "daemon.log", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600
    )
    with os.fdopen(fd, "w") as log:
        proc = subprocess.Popen(  # noqa: S603 - fixed argv, no shell
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            start_new_session=True,
        )
    deadline = time.monotonic() + START_WAIT
    while time.monotonic() < deadline:
        status = call(settings, {"agent": agent, "cmd": "status"}, timeout=5)
        if status is not None:
            _show(status)
            return 0 if status.get("ok") else 1
        if proc.poll() is not None:
            why = _last(settings).get("stopped") or "the job process ended"
            raise AgentBrowserError(why)
        time.sleep(0.3)
    proc.terminate()
    raise AgentBrowserError("the job did not come up")


def job_stop(settings: Settings, agent: str) -> int:
    res = call(settings, {"agent": agent, "cmd": "stop"}, timeout=30)
    if res is not None and not res.get("ok"):
        _show(res)
        return 1
    if res is not None:
        deadline = time.monotonic() + 30
        while settings.sock.exists() and time.monotonic() < deadline:
            time.sleep(0.2)
        _show({"ok": True, **_last(settings)})
        return 0
    # No job process: make sure no endpoint of this profile was left behind.
    left = attach_dedicated_chrome(settings.profile) if settings.profile else None
    if left is None:
        _show({"ok": True, "note": "no job was running"})
        return 0
    closed = asyncio.run(close_endpoint(left.port))
    Audit(settings.audit, agent).write(
        "endpoint-closed" if closed else "endpoint-still-open",
        reason="left behind by an earlier job",
    )
    _show({"ok": closed, "note": "an endpoint left behind was closed"})
    return 0 if closed else 1


def page(settings: Settings, agent: str, a) -> int:
    args = {"tab": getattr(a, "tab", "") or ""}
    if a.verb == "open":
        args.update({"url": a.url, "new": a.new})
    if a.verb in ("click", "fill"):
        args["selector"] = a.selector
    if a.verb == "fill":
        args["value"] = sys.stdin.read() if a.value == "-" else a.value
    res = call(settings, {"agent": agent, "cmd": a.verb, "args": args})
    if res is None:
        last = _last(settings).get("stopped")
        res = {"ok": False, "error": "no job is running"}
        if last:
            res["last_job"] = last
    _show(res)
    return 0 if res.get("ok") else 1


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="scitex-browser-agent",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    nouns = p.add_subparsers(dest="noun", required=True)

    job = nouns.add_parser("job", help="start, stop or look at the job")
    verbs = job.add_subparsers(dest="verb", required=True)
    start = verbs.add_parser("start", help="start the browser for one job")
    start.add_argument("--minutes", type=float, default=DEFAULT_MINUTES)
    start.add_argument("--headed", action="store_true", help="show the window")
    verbs.add_parser("stop", help="end the job and close the browser")
    verbs.add_parser("status", help="is a job running?")

    pg = nouns.add_parser("page", help="open, read and operate a page")
    verbs = pg.add_subparsers(dest="verb", required=True)
    opn = verbs.add_parser("open", help="load an address")
    opn.add_argument("url")
    opn.add_argument("--new", action="store_true", help="in a new tab")
    verbs.add_parser("list", help="tabs of this job")
    verbs.add_parser("snapshot", help="title, address, text, controls")
    click = verbs.add_parser("click", help="press an element")
    click.add_argument("selector")
    fill = verbs.add_parser("fill", help="type into a text field")
    fill.add_argument("selector")
    fill.add_argument("value")
    for name in ("open", "snapshot", "click", "fill"):
        verbs.choices[name].add_argument("--tab", default="", help="tab id")
    return p


def main(argv=None) -> int:
    a = build_parser().parse_args(argv)
    settings = load_settings()
    agent = os.environ.get("SCITEX_CARDS_AGENT_ID", "")
    try:
        check_agent(settings, agent)
        if a.noun == "job" and a.verb == "start":
            return job_start(settings, agent, a)
        if a.noun == "job" and a.verb == "stop":
            return job_stop(settings, agent)
        if a.noun == "job":
            res = call(settings, {"agent": agent, "cmd": "status"}, timeout=10)
            _show(res or {"ok": False, "error": "no job is running", **_last(settings)})
            return 0 if res and res.get("ok") else 1
        return page(settings, agent, a)
    except AgentBrowserError as exc:
        _show({"ok": False, "error": f"refused: {exc}"})
        return 2


if __name__ == "__main__":
    sys.exit(main())
