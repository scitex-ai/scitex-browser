"""Run CLI commands against a loopback relay and a synthetic Chromium profile."""

import asyncio
import json
import os
import shlex
import subprocess
import sys
import threading
import time
from concurrent.futures import Future

import pytest
from websockets.asyncio.server import serve

from scitex_browser.bridge._pairing import read_or_create_token
from scitex_browser.bridge._server import make_handler

from .test_bridge_delegated_purchases import shared_page  # noqa: F401
from .test_bridge_login_context import browser_engine, job_browser, launch_job_browser  # noqa: F401


def group_tabs(worker, urls):
    worker.evaluate(
        """async (urls) => {
            const tabs = await chrome.tabs.query({});
            const tabIds = tabs.filter(tab => urls.includes(tab.url)).map(tab => tab.id);
            const groupId = await chrome.tabs.group({tabIds});
            await chrome.tabGroups.update(groupId, {title: "SciTeX Agents"});
        }""",
        urls,
    )


def test_cli_commands_work_without_a_target_tab(tmp_path, browser_engine):
    # Arrange
    relay = tmp_path / "relay"
    relay.mkdir()
    agent_credential = read_or_create_token(relay / "agent.token")
    (relay / "pair-until").write_text(str(time.time() + 60))
    port = Future()
    stop = threading.Event()

    async def run_relay():
        async with serve(
            make_handler(relay, agent_credential), "127.0.0.1", 0
        ) as server:
            port.set_result(server.sockets[0].getsockname()[1])
            await asyncio.to_thread(stop.wait)

    thread = threading.Thread(target=asyncio.run, args=(run_relay(),), daemon=True)
    thread.start()
    relay_port = port.result(timeout=5)
    ssh = tmp_path / "ssh"
    ssh.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} -\n")
    ssh.chmod(0o700)
    environment = {
        **os.environ,
        "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
        "SCITEX_CARDS_AGENT_ID": "synthetic-agent",
        "SCITEX_BROWSER_BRIDGE_SSH_HOST": "loopback-test",
        "SCITEX_BROWSER_BRIDGE_DIR": str(relay),
        "SCITEX_BROWSER_BRIDGE_PORT": str(relay_port),
        "SCITEX_BROWSER_BRIDGE_AUDIT": str(relay / "agent-audit.jsonl"),
        "SCITEX_BROWSER_BRIDGE_AGENTS": "synthetic-agent",
    }
    environment.pop("SCITEX_BROWSER_BRIDGE_JOB_PROOF", None)

    def cli(panel, *arguments):
        with subprocess.Popen(
            [
                sys.executable,
                "-m",
                "scitex_browser.bridge._cli",
                "--json",
                "--timeout",
                "8",
                *arguments,
            ],
            env=environment,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ) as command:
            deadline = time.monotonic() + 15
            try:
                while command.poll() is None and time.monotonic() < deadline:
                    # Keep Playwright's synthetic route handlers running.
                    panel.wait_for_timeout(20)
                stdout, stderr = command.communicate(timeout=1)
                if not stdout:
                    raise RuntimeError(stderr)
                return json.loads(stdout)
            finally:
                if command.poll() is None:
                    command.kill()

    try:
        with launch_job_browser(tmp_path, browser_engine, relay_port) as browser:
            context, worker, first = browser
            context.set_default_timeout(8000)
            second = first + "second"
            third = first + "third"
            context.route(first + "**", lambda route: route.fulfill(body="Synthetic"))
            context.new_page().goto(first)
            context.new_page().goto(second)
            group_tabs(worker, [first, second])
            panel = context.new_page()
            panel.goto(worker.url.rsplit("/", 1)[0] + "/panel.html")
            panel.evaluate('() => chrome.runtime.sendMessage({type: "pair"})')
            panel.wait_for_function(
                'async () => (await chrome.storage.local.get("pairedAt")).pairedAt'
            )

            # Act
            status = cli(panel, "status")
            listed = cli(panel, "list")
            opened = cli(panel, "--allow-write", "new-tab", third)
            expanded = cli(panel, "list")

            # Assert
            assert (
                status.get("extension_connected"),
                {tab["url"] for tab in listed.get("tabs", [])},
                opened.get("url"),
                {tab["url"] for tab in expanded.get("tabs", [])},
            ) == (True, {first, second}, third, {first, second, third}), (
                status,
                listed,
                opened,
                expanded,
            )
    finally:
        stop.set()
        thread.join(timeout=5)


def test_enter_and_cross_site_back_on_ordinary_pages(shared_page):  # noqa: F811
    # Arrange
    context, _, tab, _, state, run = shared_page
    context.set_default_timeout(8000)
    home = tab.url
    other = "https://forms.example/"
    state(["forms.example"])
    checkout = other + "checkout"
    context.route(
        other + "**",
        lambda route: route.fulfill(
            content_type="text/html",
            body="<script>onkeydown=e=>{if(e.key==='Enter')window.entered=1}</script>",
        ),
    )

    # Act
    opened = run("open", url=other)
    ordinary = run("key", value="Enter")
    entered = tab.evaluate("window.entered")
    back = run("back", timeoutMs=3000)
    tab.goto(checkout)
    paying_enter = run("key", value="Enter")
    paying_back = run("back", timeoutMs=3000)

    # Assert
    assert (
        opened.get("url"),
        ordinary.get("ok"),
        entered,
        back.get("url"),
        paying_enter.get("ok"),
        paying_back.get("ok"),
        tab.url,
    ) == (other, True, 1, home, False, False, checkout), (
        opened,
        ordinary,
        back,
        paying_enter,
        paying_back,
    )


def test_file_refusals_name_the_delegation_button(shared_page):  # noqa: F811
    # Arrange
    _, _, _, _, _, run = shared_page

    # Act
    failures = [run(command) for command in ("capture-page", "save-pdf")]

    # Assert
    assert [
        (reply["ok"], "全部任せる" in reply.get("error", "")) for reply in failures
    ] == [(False, True), (False, True)]


@pytest.mark.parametrize(
    ("selected", "body"),
    [
        (True, "<p>980円</p><div id=t role=button tabindex=0>今すぐ買う</div>"),
        (True, "<div id=t role=button tabindex=0>今すぐ買う</div>"),
        (True, "<p>980円</p><input id=t>"),
        (False, "<textarea id=t>こんにちは</textarea>"),
    ],
    ids=["buy-button", "button-without-price", "field-beside-a-price", "site-not-selected"],
)
def test_enter_never_replaces_a_guarded_click(shared_page, selected, body):  # noqa: F811
    # Arrange
    context, _, tab, _, state, run = shared_page
    site = "https://shop.example/"
    script = "<script>window.entered=0;onkeydown=e=>{if(e.key==='Enter')window.entered++}</script>"
    context.route(
        site + "**",
        lambda route: route.fulfill(
            content_type="text/html; charset=utf-8", body=body + script
        ),
    )
    state([site.split("/")[2]] if selected else [])
    tab.goto(site + "item")
    tab.evaluate("document.querySelector('#t').focus()")

    # Act
    reply = run("key", value="Enter")

    # Assert
    assert (reply["ok"], tab.evaluate("window.entered")) == (False, 0), reply


@pytest.mark.parametrize(("path", "allowed"), [("send", False), ("plain", True)])
def test_back_asks_no_less_than_open(shared_page, path, allowed):  # noqa: F811
    # Arrange
    context, _, tab, _, state, run = shared_page
    site = "https://forms.example/"
    context.route(site + "**", lambda route: route.fulfill(body="Synthetic"))
    state([])
    tab.goto(site + path)
    tab.goto(site + "next")

    # Act
    reply = run("back", timeoutMs=3000)

    # Assert
    assert (reply["ok"], tab.url) == (allowed, site + (path if allowed else "next")), reply
