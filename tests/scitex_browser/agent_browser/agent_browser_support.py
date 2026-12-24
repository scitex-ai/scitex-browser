"""A real browser, a real web server and a real job for the agent-browser tests.

Nothing is simulated: a throwaway Chromium is started through the driver's own
launch path, in a throwaway profile directory, and every host name resolves to
a local web server (``--host-resolver-rules``), so a "bank" or a "sign-in
provider" address can be requested without leaving this machine. The server
records every request it receives, which is how a test shows that a refused
address was never loaded.
"""

from __future__ import annotations

import asyncio
import functools
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from scitex_browser.agent_browser import _daemon as daemon
from scitex_browser.agent_browser._profile import PROFILE_NAME, PROFILE_PARENT

AGENT = "agent-x"
PUBLIC = "www.public-site.test"
OTHER = "other.public-site.test"
IDP = "signin.public-site.test"
MAIL = "webmail.public-site.test"
BANK = "netbank.public-site.test"
OTP_VALUE = "918273"
PASSWORD_VALUE = "hunter2-secret"


def find_chrome() -> str:
    named = os.environ.get("SCITEX_BROWSER_AGENT_TEST_CHROME", "")
    if named and Path(named).is_file():
        return named
    try:
        from playwright.sync_api import sync_playwright

        with sync_playwright() as pw:
            path = pw.chromium.executable_path
        if path and Path(path).is_file():
            return path
    except Exception:  # noqa: BLE001 - no browser on this machine
        pass
    for name in ("chromium", "chromium-browser", "google-chrome"):
        found = shutil.which(name)
        if found:
            return found
    return ""


CHROME = find_chrome()
needs_browser = pytest.mark.skipif(not CHROME, reason="no Chromium on this machine")


@functools.cache
def read_browser_from_disk() -> None:
    """Start and end Chromium once, before any test that measures a start.

    A fresh CI machine has never read its Chromium. The first start loads about
    230 MB from a slow disk: 7 to 17 s when measured alone (2026-12-24, six
    hosted runners), over 30 s next to other work; every later start takes under
    1 s. The product's 30 s limit is about a browser, not about that disk, so
    the read happens here and the limit stays as it is.
    """
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
        subprocess.run(
            [
                CHROME,
                "--headless=new",
                "--no-sandbox",
                "--disable-gpu",
                "--no-first-run",
                f"--user-data-dir={profile}",
                "--dump-dom",
                "about:blank",
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=240,
            check=True,
        )


def _pages(port: int) -> dict:
    def to(host, path="/"):
        return f"http://{host}:{port}{path}"

    form = f"""<title>Form</title><h1>Public form</h1>
<a id="next" href="/second">Next page</a>
<label for="q">Keyword</label><input id="q" name="q" type="text" value="">
<input id="pw" name="password" type="password" value="{PASSWORD_VALUE}">
<label for="code">Verification code</label>
<input id="code" name="otp" autocomplete="one-time-code" value="{OTP_VALUE}">
<button id="press" onclick="document.getElementById('out').textContent='trusted:'+event.isTrusted">Press</button>
<button id="passkey">Sign in with a passkey</button>
<button id="buy">注文を確定する</button>
<p id="out"></p>"""
    return {
        "/": form,
        "/second": "<title>Second</title><p>second page</p>",
        "/popup-denied": f"""<button id="open" onclick="window.open('{to(MAIL)}')">Open</button>""",
        "/popup-ok": f"""<button id="open" onclick="window.open('{to(OTHER, "/second")}')">Open</button>""",
        "/frame-top": '<iframe src="/inner"></iframe><p>outer</p>',
        "/inner": f"""<button id="go" style="position:fixed;inset:0;width:100%;height:100%" onclick="top.location.href='{to(BANK)}'">Go</button>""",
        "/frame-denied": f'<p>outer stays</p><iframe src="{to(IDP)}"></iframe>',
        "/js-redirect": f"<script>setTimeout(() => {{ location.href = '{to(IDP)}'; }}, 300);</script><p>wait</p>",
    }


def _redirects(port: int) -> dict:
    return {
        "/redirect-denied": f"http://{IDP}:{port}/",
        "/redirect-chain": "/redirect-denied",
        "/redirect-hsts": f"http://accounts.google.com:{port}/",
        "/redirect-https": "https://accounts.google.com/",
        "/redirect-ok": f"http://{OTHER}:{port}/second",
    }


class Site:
    def __init__(self):
        self.hits: list[tuple[str, str]] = []
        site = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802 - name fixed by http.server
                host = (self.headers.get("Host") or "").split(":")[0]
                site.hits.append((host, self.path))
                target = _redirects(site.port).get(self.path)
                if target:
                    self.send_response(302)
                    self.send_header("Location", target)
                    self.end_headers()
                    return
                body = _pages(site.port).get(self.path, "<p>no such page</p>")
                data = ("<!doctype html><meta charset=utf-8>" + body).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_args):
                return

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def url(self, path="/", host=PUBLIC) -> str:
        return f"http://{host}:{self.port}{path}"

    def hosts(self) -> set:
        return {host for host, _ in self.hits}

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class RunningJob:
    """One job, run by the driver's own ``run_job`` in a background thread."""

    def __init__(self, base: Path, site: Site, minutes: float = 5):
        profile = base / PROFILE_PARENT / PROFILE_NAME
        profile.parent.mkdir(parents=True)
        self.site = site
        self.settings = daemon.Settings(
            dir=base / "s", profile=str(profile), agents=(AGENT,), chrome=CHROME
        )
        self.outcome: dict = {}
        self.minutes = minutes
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.port = 0

    def _run(self):
        try:
            self.outcome["reason"] = asyncio.run(
                daemon.run_job(
                    self.settings,
                    AGENT,
                    minutes=self.minutes,
                    nav_timeout=10.0,
                    extra_args=(
                        "--no-sandbox",
                        "--disable-gpu",
                        "--host-resolver-rules=MAP * 127.0.0.1",
                    ),
                )
            )
        except Exception as exc:  # noqa: BLE001 - shown by the test that fails
            self.outcome["error"] = repr(exc)

    def start(self):
        read_browser_from_disk()
        self.thread.start()
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline and self.thread.is_alive():
            if self.cmd("status") is not None:
                state = json.loads((self.settings.dir / "job.json").read_text())
                self.port = state["port"]
                return self
            time.sleep(0.2)
        raise RuntimeError(f"job did not start: {self.outcome}")

    def cmd(self, name, agent=AGENT, **args):
        return daemon.call(
            self.settings, {"agent": agent, "cmd": name, "args": args}, timeout=60
        )

    def open(self, path="/", host=PUBLIC, **args):
        return self.cmd("open", url=self.site.url(path, host), **args)

    def ended(self, timeout=40) -> bool:
        self.thread.join(timeout)
        return not self.thread.is_alive()

    def audit(self) -> list:
        text = self.settings.audit.read_text(encoding="utf-8")
        return [json.loads(line) for line in text.splitlines()]

    def actions(self) -> list:
        return [line["action"] for line in self.audit()]

    def stop(self):
        if self.thread.is_alive():
            self.cmd("stop")
            self.thread.join(40)


@pytest.fixture
def site():
    server = Site()
    yield server
    server.close()


@pytest.fixture
def job(tmp_path_factory, site):
    running = RunningJob(tmp_path_factory.mktemp("j"), site).start()
    yield running
    running.stop()
