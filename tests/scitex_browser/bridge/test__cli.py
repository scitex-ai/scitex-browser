"""The agent-side command, run as a real process. No doubles.

The SSH transport is exercised against a host name that cannot resolve
(RFC 2606 ``.invalid``), which makes ``ssh`` fail with its transport exit
code 255: the same failure as a dropped connection.
"""

import asyncio
import datetime
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import time

import pytest
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve

from scitex_browser.bridge import _cli as cli
from scitex_browser.bridge import _server as bridge

SRC = pathlib.Path(cli.__file__).resolve().parents[2]
needs_ssh = pytest.mark.skipif(shutil.which("ssh") is None, reason="no ssh client")


def _run(
    home, args, agent="tester", agents="tester", host="bridge-host.invalid", **extra_env
):
    """Run the CLI with HOME pointed at a scratch directory."""
    env = {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(home),
        "PYTHONPATH": str(SRC),
        "SCITEX_CARDS_AGENT_ID": agent,
        "SCITEX_BROWSER_BRIDGE_AGENTS": agents,
        "SCITEX_BROWSER_BRIDGE_SSH_HOST": host,
        **extra_env,
    }
    proc = subprocess.run(
        [sys.executable, "-m", "scitex_browser.bridge._cli", *args],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    log = home / ".scitex" / "browser" / "bridge" / "audit.jsonl"
    lines = log.read_text().splitlines() if log.exists() else []
    return proc, [json.loads(line) for line in lines]


def test_main_refuses_agent_not_named_in_config(tmp_path):
    # Arrange
    args = ["list"]
    # Act
    proc, audit = _run(tmp_path, args, agent="stranger", agents="tester")
    # Assert
    assert proc.returncode == 1 and "denied: agent 'stranger'" in proc.stderr


def test_main_refuses_when_no_agent_is_configured(tmp_path):
    # Arrange
    args = ["list"]
    # Act
    proc, audit = _run(tmp_path, args, agent="tester", agents="")
    # Assert
    assert proc.returncode == 1 and "denied: agent" in proc.stderr


def test_main_has_no_fallback_agent_name(tmp_path):
    # Arrange
    older_variables = {
        "SCITEX_AGENT_CONTAINER_AGENT": "tester",
        "SCITEX_BROWSER_BRIDGE_AGENT_ID": "tester",
        "SCITEX_BROWSER_BRIDGE_DEFAULT_AGENT": "tester",
    }
    # Act
    proc, audit = _run(tmp_path, ["list"], agent="", **older_variables)
    # Assert
    assert (
        proc.returncode,
        "SCITEX_CARDS_AGENT_ID" in proc.stderr,
        audit[-1]["agent"],
    ) == (1, True, None)


def test_main_uses_sac_label_for_configured_finance(tmp_path):
    # Arrange
    cfg = tmp_path / ".scitex" / "browser" / "bridge" / "config.json"
    cfg.parent.mkdir(parents=True)
    cfg.write_text(json.dumps({"agents": ["finance"]}))
    # Act
    proc, audit = _run(
        tmp_path,
        ["click", "#go"],
        agent="finance",
        agents="",
        SCITEX_AGENT_CONTAINER_AGENT="someone-else",
    )
    # Assert
    assert ("needs --allow-write" in proc.stderr, audit[-1]["agent"]) == (
        True,
        "finance",
    )


def test_main_requires_a_configured_host(tmp_path):
    # Arrange
    args = ["list"]
    # Act
    proc, audit = _run(tmp_path, args, host="")
    # Assert
    assert proc.returncode == 1 and "not configured" in proc.stderr


@pytest.mark.parametrize("args", [["click", "#go"], ["fill", "#q", "typed-value-123"]])
def test_main_refuses_writes_without_the_flag(tmp_path, args):
    # Arrange
    argv = args
    # Act
    proc, audit = _run(tmp_path, argv)
    # Assert
    assert proc.returncode == 1 and "needs --allow-write" in proc.stderr


def test_main_has_no_command_for_operator_controls(tmp_path):
    # Arrange
    forbidden = [
        "pair",
        "pause",
        "resume",
        "chat",
        "enable",
        "timer",
        "confirm",
        "answer",
        "yes",
        "skip",
        "never-ask",
        "newtab",
        "group",
    ]
    # Act
    codes = [_run(tmp_path, [word])[0].returncode for word in forbidden]
    # Assert
    assert codes == [2] * len(forbidden)  # argparse: not a known action


def test_audit_records_length_never_the_typed_value(tmp_path):
    # Arrange
    args = ["fill", "#q", "typed-value-123"]
    # Act
    proc, audit = _run(tmp_path, args)
    # Assert
    raw = json.dumps(audit)
    assert audit[-1]["value_len"] == 15 and "typed-value-123" not in raw


def test_audit_file_is_private(tmp_path):
    # Arrange
    log = tmp_path / ".scitex" / "browser" / "bridge" / "audit.jsonl"
    # Act
    _run(tmp_path, ["click", "#go"])
    # Assert
    assert log.stat().st_mode & 0o777 == 0o600


@needs_ssh
@pytest.mark.parametrize("action", ["status", "list", "snapshot", "inbox"])
def test_call_retries_a_dropped_connection_for_harmless_actions(tmp_path, action):
    # Arrange
    args = [action]
    # Act
    proc, audit = _run(tmp_path, args)
    # Assert
    assert audit[-1].get("retried") is True and "ssh rc=255" in proc.stderr


@needs_ssh
@pytest.mark.parametrize(
    "args",
    [
        ["open", "https://example.com/"],
        ["--allow-write", "click", "#go"],
        ["--allow-write", "fill", "#q", "v"],
        ["reply", "hello"],
    ],
)
def test_call_never_repeats_an_action_that_acts_or_prompts(tmp_path, args):
    # Arrange
    argv = args
    # Act
    proc, audit = _run(tmp_path, argv)
    # Assert
    assert "retried" not in audit[-1] and "ssh rc=255" in proc.stderr


def test_unseen_hands_out_each_message_once(tmp_path):
    # Arrange
    seen = tmp_path / "state" / "inbox.seen.tester"
    batch = [{"id": "1-1", "text": "a"}, {"id": "2-2", "text": "b"}]
    # Act
    first = cli.unseen(batch, seen)
    second = cli.unseen(batch + [{"id": "3-3", "text": "c"}], seen)
    # Assert
    assert ([m["id"] for m in first], [m["id"] for m in second]) == (
        ["1-1", "2-2"],
        ["3-3"],
    )


def test_load_config_names_no_host_and_no_agent_by_default():
    # Arrange
    source = pathlib.Path(cli.__file__).read_text()
    # Act
    hard_coded = [
        w for w in ("laptop-01", "compute-0", "ALLOWED_AGENTS") if w in source
    ]
    # Assert
    assert hard_coded == []


# ------------------------------------------- dropped connection, real relay
class _LocalTransport:
    """Runs the client source on this machine instead of over SSH.

    With ``drop_first`` the first round trip really runs, and then its output
    is thrown away and exit code 255 is reported: what the caller sees when
    the SSH connection dies after the request was delivered.
    """

    def __init__(self, drop_first):
        self.drop_first = drop_first
        self.sources = []

    def __call__(self, argv, input=None, capture_output=True, timeout=None):
        self.sources.append(input.decode())
        proc = subprocess.run(
            [sys.executable, "-"], input=input, capture_output=True, timeout=timeout
        )
        if self.drop_first and len(self.sources) == 1:
            return subprocess.CompletedProcess(argv, 255, b"", b"Broken pipe")
        return proc


async def _relay_with_extension(tmp_path):
    """A real relay on loopback with one paired extension connection."""
    token = "agent-token-for-tests-0123456789abcdef"
    (tmp_path / "agent.token").write_text(token)
    (tmp_path / "pair-until").write_text(str(time.time() + 60))
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = await serve(bridge.make_handler(tmp_path, token), "127.0.0.1", port)
    ext = await connect(
        "ws://127.0.0.1:%d/" % port,
        origin="chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        proxy=None,
    )
    await ext.send(json.dumps({"role": "extension", "token": "a" * 64, "pair": True}))
    await ext.recv()  # welcome
    cfg = {"ssh_host": "unused", "dir": str(tmp_path), "port": port}
    return server, ext, cfg


async def _frames(ext, seconds=1.0):
    """Everything the extension receives within ``seconds``."""
    got = []
    try:
        while True:
            got.append(json.loads(await asyncio.wait_for(ext.recv(), timeout=seconds)))
    except asyncio.TimeoutError:
        return got


async def test_call_collects_parked_answer_and_sends_the_action_once(tmp_path):
    # Arrange
    server, ext, cfg = await _relay_with_extension(tmp_path)
    transport = _LocalTransport(drop_first=True)
    req = {"cmd": "reply", "agent": "kkj", "text": "once only"}
    # Act
    reply = await asyncio.to_thread(
        cli.call, cfg, "reply", req, 5, transport, lambda _s: None
    )
    frames = await _frames(ext)
    await ext.close()
    server.close()
    # Assert
    assert (reply.get("ok"), reply.get("collected"), len(frames)) == (True, True, 1)


async def test_call_parks_the_answer_privately_and_without_page_text(tmp_path):
    # Arrange
    server, ext, cfg = await _relay_with_extension(tmp_path)
    transport = _LocalTransport(drop_first=False)
    req = {"cmd": "reply", "agent": "kkj", "text": "hello"}
    # Act
    reply = await asyncio.to_thread(
        cli.call, cfg, "reply", req, 5, transport, lambda _s: None
    )
    await ext.close()
    server.close()
    # Assert
    parked = list((tmp_path / "results").glob("*.json"))
    modes = [f.stat().st_mode & 0o777 for f in parked]
    assert (reply.get("ok"), "collected" in reply, modes) == (True, False, [0o600])


async def test_call_resends_a_harmless_action_and_parks_nothing(tmp_path):
    # Arrange
    server, ext, cfg = await _relay_with_extension(tmp_path)
    transport = _LocalTransport(drop_first=True)
    req = {"cmd": "bridge-status"}
    # Act
    reply = await asyncio.to_thread(
        cli.call, cfg, "status", req, 5, transport, lambda _s: None
    )
    await ext.close()
    server.close()
    # Assert
    parked = (tmp_path / "results").exists()
    assert (reply.get("ok"), reply.get("retried"), parked) == (True, True, False)


# ------------------------------------------------ the extension the CLI ships
@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_guard_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "guard.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


# ------------------------------------------------------- owner-unlocked hosts
@pytest.mark.parametrize(
    "word", ["unlock", "relock", "unlock-host", "allow", "allow-host", "owner-unlock"]
)
def test_main_has_no_command_that_unlocks_a_site(tmp_path, word):
    # Arrange
    argv = [word, "cp.onamae.ne.jp"]
    # Act
    proc, _ = _run(tmp_path, argv)
    # Assert
    assert proc.returncode == 2  # argparse: not a known action


@pytest.mark.parametrize("flag", ["--unlock", "--allow-denied", "--owner", "--force"])
def test_main_has_no_flag_that_unlocks_a_site(tmp_path, flag):
    # Arrange
    argv = [flag, "snapshot"]
    # Act
    proc, _ = _run(tmp_path, argv)
    # Assert
    assert proc.returncode == 2  # argparse: not a known option


def test_unlocked_lines_names_host_and_local_end_time():
    # Arrange
    end = datetime.datetime(2026, 12, 6, 18, 55).timestamp() * 1000
    # Act
    lines = cli.unlocked_lines([{"host": "cp.onamae.ne.jp", "until": end}])
    # Assert
    assert lines == ["unlocked: cp.onamae.ne.jp until 18:55"]


@pytest.mark.parametrize(
    "value", [None, [], "x", [None], [{"host": "a.example"}], [{"until": 5}]]
)
def test_unlocked_lines_prints_nothing_for_no_or_unreadable_unlocks(value):
    # Arrange
    reported = value
    # Act
    lines = cli.unlocked_lines(reported)
    # Assert
    assert lines == []


async def test_call_status_carries_the_unlock_the_cli_prints(tmp_path):
    # Arrange: a real relay with a real extension-side connection that reports one unlock.
    server, ext, cfg = await _relay_with_extension(tmp_path)
    until = int((time.time() + 1500) * 1000)
    told = [{"host": "cp.onamae.ne.jp", "until": until}]
    await ext.send(json.dumps({"type": "unlocks", "unlocks": told}))
    await asyncio.sleep(0.2)
    transport = _LocalTransport(drop_first=False)
    # Act
    reply = await asyncio.to_thread(
        cli.call, cfg, "status", {"cmd": "bridge-status"}, 5, transport, lambda _s: None
    )
    await ext.close()
    server.close()
    # Assert
    assert cli.unlocked_lines(reply["unlocked"]) == [
        "unlocked: cp.onamae.ne.jp until "
        + datetime.datetime.fromtimestamp(until / 1000).strftime("%H:%M")
    ]


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_owner_unlock_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "unlock.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


# ------------------------------------------------ "waiting for the owner" line
@pytest.mark.parametrize("action", ["click", "fill", "open", "reload-extension"])
def test_waiting_notice_tells_the_agent_when_an_action_sits_on_the_question(action):
    # Arrange
    said = []
    # Act
    timer = cli.waiting_notice(action, said.append, after=0.05)
    time.sleep(0.4)
    timer.cancel()
    # Assert
    assert said == [
        "no answer from the extension yet; an action that needs the owner's "
        "yes answers `pending` and waits in his side panel"
    ]


def test_waiting_notice_stays_silent_when_the_answer_comes_quickly():
    # Arrange
    said = []
    # Act
    timer = cli.waiting_notice("click", said.append, after=0.3)
    timer.cancel()
    time.sleep(0.5)
    # Assert
    assert said == []


@pytest.mark.parametrize("action", ["status", "list", "snapshot", "wait", "inbox"])
def test_waiting_notice_is_not_started_for_actions_that_never_ask(action):
    # Arrange
    said = []
    # Act
    timer = cli.waiting_notice(action, said.append, after=0.01)
    # Assert
    assert timer is None


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_attention_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "attention.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


# ---------------------------------------------------------- reload-extension
def test_main_refuses_reload_extension_without_the_flag(tmp_path):
    # Arrange
    argv = ["reload-extension"]
    # Act
    proc, audit = _run(tmp_path, argv)
    # Assert
    assert proc.returncode == 1 and "needs --allow-write" in proc.stderr


def test_reload_is_a_write_action_that_is_sent_once():
    # Arrange
    action = cli.RELOAD
    # Act
    kinds = (action in cli.WRITE_ACTIONS, action in cli.RETRY_SAFE)
    # Assert
    assert (action, kinds) == ("reload-extension", (True, False))


def test_version_after_reload_returns_the_version_once_it_is_back():
    # Arrange
    answers = [
        {"ok": False, "error": "no extension connected"},
        {"ok": True, "extension_connected": False, "extension_version": ""},
        {"ok": True, "extension_connected": True, "extension_version": "0.4.3"},
        {"ok": True, "extension_connected": True, "extension_version": "9.9.9"},
    ]
    asked = []

    def ask(cfg, action, req, timeout):
        asked.append(req)
        return answers[len(asked) - 1]

    # Act
    got = cli.version_after_reload({}, 5, ask, lambda _s: None)
    # Assert
    assert (got, asked) == ("0.4.3", [{"cmd": "bridge-status"}] * 3)


def test_version_after_reload_gives_up_when_it_does_not_come_back():
    # Arrange
    asked = []
    waits = []

    def ask(cfg, action, req, timeout):
        asked.append(req)
        return {"ok": True, "extension_connected": False, "extension_version": ""}

    # Act
    got = cli.version_after_reload({}, 5, ask, waits.append)
    # Assert
    assert (got, len(asked), waits) == (
        "",
        cli.RELOAD_TRIES,
        [cli.RELOAD_WAIT] * cli.RELOAD_TRIES,
    )


async def test_call_status_carries_the_extension_version(tmp_path):
    # Arrange: a real relay; the extension connects again and says its version.
    server, first, cfg = await _relay_with_extension(tmp_path)
    await first.close()
    await asyncio.sleep(0.2)
    ext = await connect(
        "ws://127.0.0.1:%d/" % cfg["port"],
        origin="chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        proxy=None,
    )
    hello = {"role": "extension", "token": "a" * 64, "version": "0.4.2"}
    await ext.send(json.dumps(hello))
    await ext.recv()  # welcome: the pairing was kept
    transport = _LocalTransport(drop_first=False)
    # Act
    reply = await asyncio.to_thread(
        cli.call, cfg, "status", {"cmd": "bridge-status"}, 5, transport, lambda _s: None
    )
    await ext.close()
    server.close()
    # Assert
    assert (reply["extension_connected"], reply["extension_version"]) == (True, "0.4.2")


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_composer_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "composer.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_steps_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "steps.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_panelscope_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "panelscope.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


def test_setup_ships_the_relay_with_its_pin_module_and_pin_file():
    # Arrange
    source = (pathlib.Path(cli.__file__).parent / "_host.py").read_text()
    start = source.index("def setup(cfg, stage):")
    # Act
    shipped = source[start : source.index("capture_output=True", start)]
    # Assert: test__pin.py keeps that pin file equal to the extension sources
    assert all(
        name in shipped
        for name in (
            '"_server.py"',
            '"_pin.py"',
            '"_files.py"',
            '"_inbox.py"',
            '"extension.sha256"',
            '"extension"',
        )
    )


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_signin_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "signin.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_purchase_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "purchase.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_approvals_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "approvals.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_ships_extension_whose_images_suite_passes():
    # Arrange
    suite = pathlib.Path(__file__).resolve().parent / "images.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


# ------------------------------------------------------ approvals wait <id>
def test_approval_wait_returns_the_actions_own_result_once_he_answered():
    # Arrange: pending, then running, then done
    done = {"ok": True, "url": "https://example.com/done", "confirmed": "asked"}
    states = [
        {"ok": True, "approval": {"id": 5, "status": "pending"}},
        {"ok": True, "approval": {"id": 5, "status": "running"}},
        {"ok": True, "approval": {"id": 5, "status": "done", "result": done}},
    ]
    # Act
    out = cli.approval_wait(
        {}, "kkj", 5, 60, ask=lambda req: states.pop(0), sleep=lambda s: None
    )
    # Assert
    assert out == {**done, "approval": "done"}


def test_approval_wait_says_still_waiting_and_never_answers_for_him():
    # Arrange
    asked = []

    def ask(req):
        asked.append(req)
        return {"ok": True, "approval": {"id": 5, "status": "pending"}}

    # Act
    out = cli.approval_wait({}, "kkj", 5, 0, ask=ask, sleep=lambda s: None)
    seen = (out["ok"], out["pending"], [r["args"] for r in asked])
    # Assert: one look, a status read only
    assert seen == (False, 5, [{"op": "status", "id": 5}])


@pytest.mark.parametrize("status", ["denied", "expired", "cancelled"])
def test_approval_wait_reports_an_item_that_ended_without_a_yes(status):
    # Arrange
    result = {"ok": False, "error": "denied: not approved; nothing was done"}
    item = {"id": 5, "status": status, "result": result}
    # Act
    out = cli.approval_wait(
        {}, "kkj", 5, 60, ask=lambda req: {"ok": True, "approval": item}
    )
    # Assert
    assert out == {**result, "approval": status}


def test_approval_wait_passes_on_a_refusal_from_the_bridge():
    # Arrange
    refusal = {"ok": False, "error": "no such approval of yours"}
    # Act
    out = cli.approval_wait({}, "kkj", 5, 60, ask=lambda req: refusal)
    # Assert
    assert out == refusal
