"""Who an operator chat line goes to (_inbox.py), and what the relay tells the
panel about it. A real relay on a loopback port; no doubles."""

import asyncio
import base64
import json
import socket
import time

import pytest
import pytest_asyncio
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve

from scitex_browser.bridge import _files as files
from scitex_browser.bridge import _host as host
from scitex_browser.bridge import _inbox as inbox
from scitex_browser.bridge import _server as bridge

EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
AGENT = "agent-token-for-tests-0123456789abcdef"
HELLO = {"role": "extension", "token": "a" * 64, "pair": True}


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest_asyncio.fixture
async def paired(tmp_path):
    """A running relay with a paired extension connection: (dir, port, ext)."""
    port = _free_port()
    (tmp_path / "pair-until").write_text(str(time.time() + 60))
    relay = bridge.make_handler(tmp_path, AGENT)
    async with serve(relay, "127.0.0.1", port, max_size=bridge.MAX_SIZE):  # as main() does
        ext = await connect("ws://127.0.0.1:%d/" % port, origin=EXT_ORIGIN, proxy=None)
        await ext.send(json.dumps(HELLO))
        assert json.loads(await ext.recv()) == {"type": "welcome", "savePdf": True}
        yield tmp_path, port, ext
        await ext.close()


async def _agent(port, req):
    ws = await connect("ws://127.0.0.1:%d/" % port, proxy=None)
    await ws.send(json.dumps({"role": "agent", "token": AGENT}))
    await ws.send(json.dumps(req))
    return json.loads(await asyncio.wait_for(ws.recv(), timeout=5))


def _stored(d):
    return [json.loads(line) for line in (d / "inbox.jsonl").read_text().splitlines()]


# --------------------------------------------------------------- the addressee
def test_inbox_put_gives_a_line_without_name_to_the_default_agent(tmp_path):
    # Arrange
    (tmp_path / "default-agent").write_text("affairs\n")
    # Act
    rec = inbox.inbox_put(tmp_path, "もしもし", 1)
    # Assert
    assert (rec["to"], rec["routed"], _stored(tmp_path)[0]["to"]) == ("affairs", "default", "affairs")


def test_inbox_put_keeps_his_own_addressee(tmp_path):
    # Arrange
    (tmp_path / "default-agent").write_text("affairs\n")
    # Act
    rec = inbox.inbox_put(tmp_path, "@kkj 見て", 1)
    # Assert
    assert (rec["to"], rec["routed"], rec["text"]) == ("kkj", "named", "見て")


def test_inbox_put_without_a_default_agent_file_records_no_addressee(tmp_path):
    # Arrange
    line = "もしもし"
    # Act
    rec = inbox.inbox_put(tmp_path, line, 1)
    # Assert
    assert (rec["to"], rec["routed"]) == ("", "none")


@pytest.mark.parametrize("content", ["", "  \n", "cc affairs", "x" * 41, "../etc", "AFF;rm"])
def test_inbox_put_with_an_unusable_default_records_no_addressee(tmp_path, content):
    # Arrange
    (tmp_path / "default-agent").write_text(content)
    # Act
    rec = inbox.inbox_put(tmp_path, "もしもし", 1)
    # Assert
    assert (rec["to"], rec["routed"]) == ("", "none")


def test_inbox_take_hands_a_defaulted_line_to_that_agent_alone(tmp_path):
    # Arrange
    (tmp_path / "default-agent").write_text("affairs")
    inbox.inbox_put(tmp_path, "もしもし", 1)
    # Act
    named = [m["text"] for m in inbox.inbox_take(tmp_path, "affairs", False)]
    other = inbox.inbox_take(tmp_path, "codex-kkj", True)
    # Assert
    assert (named, other) == (["もしもし"], [])


def test_inbox_take_still_hands_old_unaddressed_lines_to_the_default_taker(tmp_path):
    # Arrange: a line stored before this change, with "to": ""
    (tmp_path / "inbox.jsonl").write_text(json.dumps({"id": "1-1", "to": "", "text": "old"}) + "\n")
    # Act
    got = [m["text"] for m in inbox.inbox_take(tmp_path, "affairs", True)]
    # Assert
    assert got == ["old"]


def test_server_keeps_the_inbox_names_importable():
    # Arrange
    wanted = ("inbox_put", "inbox_take", "route_chat", "default_agent")
    # Act
    names = [getattr(bridge, n) for n in wanted]
    # Assert
    assert names == [inbox.inbox_put, inbox.inbox_take, inbox.route_chat, inbox.default_agent]


# ------------------------------------------------- what the panel is told back
async def test_relay_tells_the_panel_at_once_who_received_the_line(paired):
    # Arrange
    d, port, ext = paired
    (d / "default-agent").write_text("affairs")
    # Act
    await ext.send(json.dumps({"type": "chat", "text": "もしもし", "ref": "c1-2"}))
    said = json.loads(await asyncio.wait_for(ext.recv(), timeout=2))
    got = await _agent(port, {"cmd": "inbox", "agent": "affairs"})
    # Assert
    assert (said, [m["text"] for m in got["messages"]]) == (
        {"type": "chat-saved", "ref": "c1-2", "stored": True, "to": "affairs", "saved": 0, "refused": 0},
        ["もしもし"],
    )


async def test_relay_lists_a_document_beside_an_image_and_counts_the_refused_one(paired):
    # Arrange
    d, port, ext = paired
    png = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32).decode()
    for msg in (
        {"type": "chat-image", "id": "a", "data": png},
        {"type": "chat-file", "id": "b", "name": "メモ.txt", "data": "YQ=="},
        {"type": "chat-file", "id": "c", "name": "x.sh", "data": "YQ=="},
    ):
        await ext.send(json.dumps(msg))
    # Act
    await ext.send(json.dumps({"type": "chat", "text": "[kkj] これ", "images": ["a", "b", "c"]}))
    said = json.loads(await asyncio.wait_for(ext.recv(), timeout=2))
    got = await _agent(port, {"cmd": "inbox", "agent": "kkj"})
    # Assert
    saved = sorted(str(p) for p in (d / "inbox-files").iterdir())
    assert (got["messages"][0]["files"], len(saved), saved[-1][-7:], said["saved"], said["refused"]) == (
        saved,
        2,
        "-メモ.txt",
        2,
        1,
    )


async def test_relay_takes_the_largest_document_in_one_message(paired):
    # Arrange
    d, port, ext = paired
    data = base64.b64encode(b"x" * files.DOC_MAX_BYTES).decode()
    # Act
    await ext.send(json.dumps({"type": "chat-file", "id": "a", "name": "big.txt", "data": data}))
    await ext.send(json.dumps({"type": "chat", "text": "[kkj] x", "images": ["a"]}))
    said = json.loads(await asyncio.wait_for(ext.recv(), timeout=5))
    # Assert
    assert (said["saved"], said["refused"]) == (1, 0)


async def test_relay_says_when_nothing_was_stored(paired):
    # Arrange
    d, port, ext = paired
    # Act
    await ext.send(json.dumps({"type": "chat", "text": "   ", "ref": "c9"}))
    said = json.loads(await asyncio.wait_for(ext.recv(), timeout=2))
    # Assert
    assert (said["ref"], said["stored"], said["to"]) == ("c9", False, "")


async def test_an_agent_reply_reaches_the_panel_with_the_agent_name(paired):
    # Arrange: the panel counts a reply from the addressee as "read"
    d, port, ext = paired
    # Act
    res = await _agent(port, {"cmd": "reply", "agent": "affairs", "text": "届いています"})
    got = json.loads(await asyncio.wait_for(ext.recv(), timeout=2))
    # Assert
    assert (res["ok"], got) == (True, {"type": "chat-reply", "agent": "affairs", "text": "届いています"})


# --------------------------------------------------------- setup writes it
@pytest.mark.parametrize(
    "name, line",
    [
        ("affairs", "echo affairs > $D/default-agent"),
        ("Affairs ", "echo affairs > $D/default-agent"),
        ("", "rm -f $D/default-agent"),
        (None, "rm -f $D/default-agent"),
        ("a; rm -rf /", "rm -f $D/default-agent"),
        ("$(id)", "rm -f $D/default-agent"),
    ],
)
def test_setup_records_only_a_plain_default_agent_name(name, line):
    # Arrange
    configured = name
    # Act
    got = host.default_agent_line(configured)
    # Assert
    assert got == line


def test_setup_script_writes_the_default_agent_before_the_relay_starts():
    # Arrange
    script = host.SETUP % {"dir": "~/d", "port": 9344, "stage": "False", "default": host.default_agent_line("affairs"), "agents": ""}
    # Act
    at = script.index("echo affairs > $D/default-agent")
    # Assert
    assert at < script.index("laptop/relay.sh start")
