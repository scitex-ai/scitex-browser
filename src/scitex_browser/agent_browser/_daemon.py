#!/usr/bin/env python3
"""The process that lives exactly as long as one job.

It checks the profile, starts the browser with DevTools on 127.0.0.1, keeps
the guard (``_job.Job``) attached, answers commands on a Unix socket in the
state directory (mode 0600; not a network listener), and closes the browser
when the job is stopped, refused or out of time. The DevTools endpoint exists
only between those two points.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import os
import secrets
import signal
import socket
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from ..flows._dedicated_profile import (
    DedicatedProfileError,
    StartedChrome,
    _local_path,
    _probe,
    _start_process,
    attach_dedicated_chrome,
    launch_dedicated_chrome,
)
from ._audit import Audit
from ._job import Cdp, Job
from ._policy import PolicyError, load_bridge_denylist
from ._profile import (
    AGENT_ARGS,
    LOOPBACK,
    AgentBrowserError,
    check_argv,
    check_profile_dir,
    check_profile_path,
    exposed_on,
    require_loopback,
)

__all__ = [
    "Settings",
    "load_settings",
    "run_job",
    "call",
    "close_endpoint",
    "MAX_MINUTES",
]

ENV = "SCITEX_BROWSER_AGENT_"
DEFAULT_DIR = "~/.scitex/browser/agent"
DEFAULT_MINUTES = 30
MAX_MINUTES = 120


@dataclass
class Settings:
    dir: Path
    profile: str
    agents: tuple
    bind: str = LOOPBACK
    chrome: str = ""

    @property
    def sock(self) -> Path:
        return self.dir / "job.sock"

    @property
    def audit(self) -> Path:
        return self.dir / "audit.jsonl"


def load_settings(env=None) -> Settings:
    """Settings from ``<dir>/config.json``, overridden by the environment."""
    env = os.environ if env is None else env
    base = Path(env.get(ENV + "DIR") or DEFAULT_DIR).expanduser()
    cfg = {}
    with contextlib.suppress(OSError, ValueError):
        cfg = json.loads((base / "config.json").read_text(encoding="utf-8"))
    if not isinstance(cfg, dict):
        cfg = {}
    agents = env.get(ENV + "AGENTS")
    names = agents.split(",") if agents else list(cfg.get("agents") or [])
    return Settings(
        dir=base,
        profile=str(env.get(ENV + "PROFILE") or cfg.get("profile") or ""),
        agents=tuple(a.strip() for a in names if str(a).strip()),
        bind=str(env.get(ENV + "BIND") or cfg.get("bind") or LOOPBACK),
        chrome=str(env.get(ENV + "CHROME") or cfg.get("chrome") or ""),
    )


def check_agent(settings: Settings, agent: str) -> None:
    if not agent:
        raise AgentBrowserError("SCITEX_CARDS_AGENT_ID is not set")
    if agent not in settings.agents:
        raise AgentBrowserError(f"agent {agent!r} is not named in the configuration")


def check_start(settings: Settings, agent: str) -> None:
    """Everything that can be refused before a browser process exists."""
    check_agent(settings, agent)
    require_loopback(settings.bind)
    check_profile_path(settings.profile)
    try:
        load_bridge_denylist()
    except PolicyError as exc:
        raise AgentBrowserError(str(exc)) from exc
    if len(str(settings.sock)) > 100:
        raise AgentBrowserError("state directory path is too long for a socket")


def _browser_ws(version: dict, port: int) -> str:
    """The browser's DevTools socket, accepted only on 127.0.0.1:<port>."""
    url = urlsplit(str((version or {}).get("webSocketDebuggerUrl") or ""))
    if url.scheme != "ws" or url.hostname != LOOPBACK or url.port != port:
        raise AgentBrowserError("DevTools did not report a loopback endpoint")
    return url.geturl()


async def close_endpoint(port: int, timeout: float = 10.0) -> bool:
    """Close the browser behind a loopback endpoint; True once nothing answers."""
    from websockets.asyncio.client import connect

    loop = asyncio.get_running_loop()
    version = await loop.run_in_executor(None, _probe, port)
    if version is None:
        return True
    with contextlib.suppress(Exception):
        url = _browser_ws(version, port)
        async with connect(url, max_size=None, proxy=None, open_timeout=5) as ws:
            await ws.send(json.dumps({"id": 1, "method": "Browser.close"}))
            with contextlib.suppress(Exception):
                await asyncio.wait_for(ws.recv(), 3)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if await loop.run_in_executor(None, _probe, port, 1.0) is None:
            return True
        await asyncio.sleep(0.3)
    return False


def _write_private(path: Path, data: dict) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(json.dumps(data, ensure_ascii=False))


async def _serve(reader, writer, job: Job) -> None:
    try:
        line = await asyncio.wait_for(reader.readline(), 10)
        try:
            req = json.loads(line)
        except ValueError:
            req = None
        res = await job.handle(req)
        writer.write((json.dumps(res, ensure_ascii=False) + "\n").encode())
        await writer.drain()
    except (asyncio.TimeoutError, OSError):
        pass
    finally:
        writer.close()


async def run_job(
    settings: Settings,
    agent: str,
    *,
    minutes: float = DEFAULT_MINUTES,
    headed: bool = False,
    extra_args: tuple = (),
    nav_timeout: float = 30.0,
) -> str:
    """Run one job to its end. Returns why it stopped.

    ``extra_args`` exists for the tests (a throwaway browser needs a flag or
    two); no setting and no command-line option reaches it.
    """
    from websockets.asyncio.client import connect

    check_start(settings, agent)
    if not 0 < minutes <= MAX_MINUTES:
        raise AgentBrowserError(f"a job lasts at most {MAX_MINUTES} minutes")
    settings.dir.mkdir(parents=True, exist_ok=True)
    os.chmod(settings.dir, 0o700)
    local = _local_path(settings.profile, None)
    if local.parent.is_dir():
        local.mkdir(exist_ok=True)
    check_profile_dir(local)
    if attach_dedicated_chrome(settings.profile) is not None:
        raise AgentBrowserError(
            "a DevTools endpoint of this profile is already listening; "
            "run `job stop` first"
        )

    def start(argv: list) -> StartedChrome | None:
        check_argv(argv)
        return _start_process(argv)

    loop = asyncio.get_running_loop()
    job_id = time.strftime("%Y%m%dT%H%M%S") + "-" + secrets.token_hex(3)
    audit = Audit(settings.audit, agent, job_id)
    try:
        chrome = await loop.run_in_executor(
            None,
            lambda: launch_dedicated_chrome(
                settings.profile,
                chrome_path=settings.chrome or None,
                headless=not headed,
                port=0,
                reuse=False,
                start_process=start,
                extra_args=(*AGENT_ARGS, *extra_args),
            ),
        )
    except DedicatedProfileError as exc:
        raise AgentBrowserError(str(exc)) from exc
    except OSError as exc:
        raise AgentBrowserError("the browser could not be started") from exc

    reason = "the browser went away"
    server = None
    try:
        hits = await loop.run_in_executor(None, exposed_on, chrome.port)
        if hits:
            raise AgentBrowserError(
                "DevTools answers on a network address of this machine "
                f"({', '.join(hits)}); the browser was closed"
            )
        url = _browser_ws(chrome.version, chrome.port)
        async with connect(url, max_size=None, proxy=None, open_timeout=10) as ws:
            cdp = Cdp(ws)
            pump = asyncio.create_task(cdp.pump())
            deadline = time.time() + minutes * 60
            job = Job(
                cdp,
                audit,
                agent=agent,
                job_id=job_id,
                deadline=deadline,
                nav_timeout=nav_timeout,
            )
            await job.start()
            with contextlib.suppress(OSError):
                settings.sock.unlink()
            server = await asyncio.start_unix_server(
                lambda r, w: _serve(r, w, job), path=str(settings.sock)
            )
            os.chmod(settings.sock, 0o600)
            _write_private(
                settings.dir / "job.json",
                {
                    "job": job_id,
                    "agent": agent,
                    "pid": os.getpid(),
                    "port": chrome.port,
                    "until": deadline,
                },
            )
            for sig in (signal.SIGTERM, signal.SIGINT):
                with contextlib.suppress(NotImplementedError, RuntimeError, ValueError):
                    loop.add_signal_handler(
                        sig,
                        lambda: asyncio.ensure_future(job.shutdown("signal")),
                    )
            waiters = [asyncio.create_task(job.stopped.wait()), pump]
            done, _ = await asyncio.wait(
                waiters, timeout=minutes * 60, return_when=asyncio.FIRST_COMPLETED
            )
            if not done:
                await job.shutdown("time limit reached")
            elif not job.stop_reason:
                await job.shutdown("the browser went away")
            reason = job.stop_reason
            waiters[0].cancel()
    finally:
        if server is not None:
            server.close()
            await asyncio.sleep(0.6)  # let a command in flight send its answer
        closed = await close_endpoint(chrome.port)
        audit.write(
            "endpoint-closed" if closed else "endpoint-still-open", reason=reason
        )
        for name in ("job.sock", "job.json"):
            with contextlib.suppress(OSError):
                (settings.dir / name).unlink()
        _write_private(
            settings.dir / "last.json",
            {"job": job_id, "stopped": reason, "endpoint_closed": closed},
        )
    return reason


def call(settings: Settings, req: dict, timeout: float = 90.0) -> dict | None:
    """Send one command to the running job; None when no job is running."""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(timeout)
            s.connect(str(settings.sock))
            s.sendall((json.dumps(req, ensure_ascii=False) + "\n").encode())
            chunks = []
            while True:
                chunk = s.recv(65536)
                if not chunk:
                    break
                chunks.append(chunk)
        return json.loads(b"".join(chunks).decode() or "null")
    except (OSError, ValueError):
        return None


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="scitex_browser.agent_browser._daemon")
    p.add_argument("--minutes", type=float, default=DEFAULT_MINUTES)
    p.add_argument("--headed", action="store_true")
    a = p.parse_args(argv)
    settings = load_settings()
    agent = os.environ.get("SCITEX_CARDS_AGENT_ID", "")
    try:
        asyncio.run(run_job(settings, agent, minutes=a.minutes, headed=a.headed))
    except AgentBrowserError as exc:
        with contextlib.suppress(OSError):
            Audit(settings.audit, agent).write("job-refused", reason=str(exc))
            _write_private(settings.dir / "last.json", {"job": "", "stopped": str(exc)})
        sys.stderr.write(f"refused: {exc}\n")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
