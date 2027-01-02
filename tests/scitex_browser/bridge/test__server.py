"""The relay, tested against a real instance on a loopback port. No doubles."""

import asyncio
import base64
import hashlib
import io
import json
import socket
import stat
import time

import pytest
import pytest_asyncio
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

from scitex_browser.bridge import _server as bridge

EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
SECRET = "a" * 64
OTHER = "b" * 64
AGENT = "agent-token-for-tests-0123456789abcdef"
EXT_HELLO = {"role": "extension", "token": SECRET}


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


async def _hello(port, payload, origin=None):
    """Open, send hello, return (ws, first_message_or_None, close_code_or_None)."""
    ws = await connect("ws://127.0.0.1:%d/" % port, origin=origin, proxy=None)
    await ws.send(json.dumps(payload))
    try:
        first = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        return ws, first, None
    except ConnectionClosed as e:
        return ws, None, e.rcvd.code if e.rcvd else None
    except asyncio.TimeoutError:
        return ws, None, None


async def _agent(port, req, token=AGENT, origin=None):
    ws = await connect("ws://127.0.0.1:%d/" % port, origin=origin, proxy=None)
    await ws.send(json.dumps({"role": "agent", "token": token}))
    try:
        await ws.send(json.dumps({"agent": "test-agent", **req}))
        return json.loads(await asyncio.wait_for(ws.recv(), timeout=5)), None
    except ConnectionClosed as e:
        return None, e.rcvd.code if e.rcvd else None


def _open_window(d, seconds=60):
    (d / "pair-until").write_text(str(time.time() + seconds))


@pytest_asyncio.fixture
async def live(tmp_path):
    """A running bridge: (state_dir, port)."""
    port = _free_port()
    async with serve(
        bridge.make_handler(tmp_path, AGENT, downloads_dir=tmp_path / "Downloads"),
        "127.0.0.1",
        port,
    ):
        yield tmp_path, port


@pytest_asyncio.fixture
async def paired(live):
    """A running bridge with one paired, connected extension: (dir, port, ext)."""
    d, port = live
    _open_window(d)
    ext, first, _ = await _hello(port, {**EXT_HELLO, "pair": True}, EXT_ORIGIN)
    assert first == {"type": "welcome", "savePdf": True}
    yield d, port, ext
    await ext.close()


# ------------------------------------------------------------------- pairing
async def test_make_handler_refuses_extension_before_pairing(live):
    # Arrange
    d, port = live
    # Act
    _, first, code = await _hello(port, EXT_HELLO, EXT_ORIGIN)
    # Assert
    assert (first, code) == (None, bridge.CLOSE_DENIED)


async def test_make_handler_refuses_pair_request_outside_window(live):
    # Arrange
    d, port = live
    # Act
    _, first, code = await _hello(port, {**EXT_HELLO, "pair": True}, EXT_ORIGIN)
    # Assert
    assert code == bridge.CLOSE_DENIED and not (d / "ext.token.sha256").exists()


async def test_make_handler_refuses_pair_request_in_expired_window(live):
    # Arrange
    d, port = live
    (d / "pair-until").write_text(str(time.time() - 1))
    # Act
    _, _, code = await _hello(port, {**EXT_HELLO, "pair": True}, EXT_ORIGIN)
    # Assert
    assert code == bridge.CLOSE_DENIED


@pytest.mark.parametrize("origin", [None, "https://evil.example", "http://127.0.0.1"])
async def test_make_handler_refuses_pairing_without_extension_origin(live, origin):
    # Arrange
    d, port = live
    _open_window(d)
    # Act
    _, _, code = await _hello(port, {**EXT_HELLO, "pair": True}, origin)
    # Assert
    assert code == bridge.CLOSE_DENIED


async def test_make_handler_refuses_short_secret(live):
    # Arrange
    d, port = live
    _open_window(d)
    hello = {"role": "extension", "token": "short", "pair": True}
    # Act
    _, _, code = await _hello(port, hello, EXT_ORIGIN)
    # Assert
    assert code == bridge.CLOSE_DENIED


async def test_extension_accepted_stores_only_a_hash_mode_0600(paired):
    # Arrange
    d, _, _ = paired
    stored = d / "ext.token.sha256"
    # Act
    text = stored.read_text().strip()
    mode = stat.S_IMODE(stored.stat().st_mode)
    # Assert
    assert (text, mode, SECRET in text) == (bridge.digest(SECRET), 0o600, False)


async def test_extension_accepted_closes_window_after_one_pairing(paired):
    # Arrange
    d, _, _ = paired
    # Act
    still_open = bridge.pairing_open(d)
    # Assert
    assert not still_open and not (d / "pair-until").exists()


async def test_make_handler_keeps_live_extension_against_second_one(paired):
    # Arrange
    d, port, _ = paired
    # Act
    _, _, code = await _hello(port, EXT_HELLO, EXT_ORIGIN)
    # Assert
    assert code == bridge.CLOSE_BUSY


async def test_make_handler_repairing_cannot_displace_live_extension(paired):
    # Arrange
    d, port, _ = paired
    _open_window(d)
    hello = {"role": "extension", "token": OTHER, "pair": True}
    # Act
    _, _, code = await _hello(port, hello, EXT_ORIGIN)
    # Assert
    stored = (d / "ext.token.sha256").read_text().strip()
    assert (code, stored) == (bridge.CLOSE_BUSY, bridge.digest(SECRET))


async def test_make_handler_reconnects_paired_secret_and_refuses_another(paired):
    # Arrange
    d, port, ext = paired
    await ext.close()
    await asyncio.sleep(0.3)
    # Act
    _, _, wrong = await _hello(port, {"role": "extension", "token": OTHER}, EXT_ORIGIN)
    ws, first, _ = await _hello(port, EXT_HELLO, EXT_ORIGIN)
    await ws.close()
    # Assert
    assert (wrong, first) == (bridge.CLOSE_DENIED, {"type": "welcome", "savePdf": True})


async def test_make_handler_refuses_unknown_role(live):
    # Arrange
    d, port = live
    # Act
    _, _, code = await _hello(port, {"role": "nobody", "token": SECRET}, EXT_ORIGIN)
    # Assert
    assert code == bridge.CLOSE_DENIED


# -------------------------------------------------------------------- agents
async def test_make_handler_answers_agent_status(paired):
    # Arrange
    d, port, _ = paired
    # Act
    res, _ = await _agent(port, {"cmd": "bridge-status"})
    # Assert
    assert res["ok"] and res["extension_connected"] and res["paired"]


@pytest.mark.parametrize(
    "token,origin",
    [("wrong", None), (AGENT, "https://evil.example"), (SECRET, None)],
)
async def test_make_handler_refuses_bad_agent(paired, token, origin):
    # Arrange
    d, port, _ = paired
    # Act
    res, code = await _agent(port, {"cmd": "bridge-status"}, token=token, origin=origin)
    # Assert
    assert (res, code) == (None, bridge.CLOSE_DENIED)


async def test_make_handler_relays_and_forwards_write_flag_strictly(paired):
    # Arrange
    d, port, ext = paired

    async def answer_one():
        msg = json.loads(await ext.recv())
        await ext.send(json.dumps({"id": msg["id"], "ok": True, "echo": msg}))

    task = asyncio.create_task(answer_one())
    req = {"cmd": "list", "args": {}, "allowWrite": "yes", "agent": "affairs"}
    # Act
    res, _ = await _agent(port, req)
    await task
    # Assert
    echo = res["echo"]
    assert (echo["cmd"], echo["agent"], echo["allowWrite"]) == (
        "list",
        "affairs",
        False,
    )


async def test_make_handler_writes_audit_line_privately_and_keeps_it_from_agent(
    paired,
):
    # Arrange
    d, port, ext = paired
    rec = {"ts": "t", "cmd": "click", "ok": True, "agent": "kkj", "confirmed": "asked"}

    async def answer_one():
        msg = json.loads(await ext.recv())
        await ext.send(json.dumps({"id": msg["id"], "ok": True, "audit": rec}))

    task = asyncio.create_task(answer_one())
    # Act
    res, _ = await _agent(port, {"cmd": "click", "args": {}, "agent": "kkj"})
    await task
    # Assert
    path = d / "audit.jsonl"
    assert (json.loads(path.read_text()), path.stat().st_mode & 0o777, res) == (
        rec,
        0o600,
        {"ok": True},
    )


async def test_make_handler_gives_agents_no_way_to_answer_the_operators_question(
    paired,
):
    # Arrange
    d, port, ext = paired
    req = {"cmd": "confirm-answer", "id": 1, "approve": True, "skip": True}

    async def frames():
        got = []
        try:
            while True:
                got.append(json.loads(await asyncio.wait_for(ext.recv(), 0.6)))
        except TimeoutError:
            return got

    task = asyncio.create_task(frames())
    # Act
    await _agent(port, {**req, "type": "confirm-answer", "timeout": 0.3})
    got = await task
    # Assert
    # It reaches the extension only as an agent command, which the scope guard
    # refuses as unknown; operator controls are taken from the panel page only.
    assert [(m.get("type"), m.get("cmd"), sorted(m)) for m in got] == [
        (None, "confirm-answer", ["agent", "allowWrite", "args", "cmd", "id"])
    ]


async def test_make_handler_tells_agent_when_no_extension(live):
    # Arrange
    d, port = live
    # Act
    res, _ = await _agent(port, {"cmd": "list"})
    # Assert
    assert res["ok"] is False and "not connected" in res["error"]


# ---------------------------------------------------------------------- chat
@pytest.mark.parametrize(
    "text,expected",
    [
        ("please check the renewal date", ("", "please check the renewal date")),
        ("[kkj] look at the new notice", ("kkj", "look at the new notice")),
        ("@kkj look at the new notice", ("kkj", "look at the new notice")),
        ("  [KKJ]: 入札の件", ("kkj", "入札の件")),
        ("@kkj、お願いします", ("kkj", "お願いします")),
        ("mail me @kkj later", ("", "mail me @kkj later")),
        ("[not a tag] hello", ("", "[not a tag] hello")),
        ("[kkj]", ("kkj", "[kkj]")),
    ],
)
def test_route_chat_splits_leading_tag_only(text, expected):
    # Arrange
    line = text
    # Act
    routed = bridge.route_chat(line)
    # Assert
    assert routed == expected


async def test_inbox_put_records_operator_chat_from_paired_extension(paired):
    # Arrange
    d, port, ext = paired
    # Act
    await ext.send(json.dumps({"type": "chat", "text": "[kkj] 入札書を確認して"}))
    await asyncio.sleep(0.3)
    res, _ = await _agent(port, {"cmd": "inbox", "agent": "kkj"})
    # Assert
    msg = res["messages"][0]
    assert (msg["from"], msg["to"], msg["text"]) == (
        "operator via browser chat",
        "kkj",
        "入札書を確認して",
    )


async def test_inbox_put_writes_file_mode_0600(paired):
    # Arrange
    d, port, ext = paired
    # Act
    await ext.send(json.dumps({"type": "chat", "text": "hello"}))
    await asyncio.sleep(0.3)
    # Assert
    assert stat.S_IMODE((d / "inbox.jsonl").stat().st_mode) == 0o600


@pytest.mark.parametrize("text", ["", "   ", None, 5, ["x"], {"a": 1}])
def test_inbox_put_ignores_non_text(tmp_path, text):
    # Arrange
    d = tmp_path
    # Act
    rec = bridge.inbox_put(d, text, 1)
    # Assert
    assert rec is None and not (d / "inbox.jsonl").exists()


def test_inbox_put_caps_length(tmp_path):
    # Arrange
    long = "x" * (bridge.CHAT_MAX + 500)
    # Act
    rec = bridge.inbox_put(tmp_path, long, 1)
    # Assert
    assert len(rec["text"]) == bridge.CHAT_MAX


@pytest.mark.parametrize(
    "req",
    [
        {"type": "chat", "text": "forged by an agent"},
        {"cmd": "chat", "text": "forged by an agent"},
        {"cmd": "inbox-put", "text": "forged by an agent"},
        {"cmd": "inbox", "agent": "kkj", "text": "forged by an agent", "put": True},
    ],
)
async def test_make_handler_gives_agents_no_way_to_write_the_inbox(live, req):
    # Arrange
    d, port = live
    # Act
    await _agent(port, req)
    # Assert
    stored = (d / "inbox.jsonl").read_text() if (d / "inbox.jsonl").exists() else ""
    assert "forged" not in stored


@pytest.mark.parametrize("origin", [None, "https://evil.example", EXT_ORIGIN])
async def test_make_handler_refuses_chat_from_unpaired_connection(paired, origin):
    # Arrange
    d, port, _ = paired
    hello = {"role": "extension", "token": OTHER}
    # Act
    ws, _, _ = await _hello(port, hello, origin)
    try:
        await ws.send(json.dumps({"type": "chat", "text": "forged by a page"}))
    except ConnectionClosed:
        pass
    await asyncio.sleep(0.3)
    # Assert
    assert not (d / "inbox.jsonl").exists()


def test_inbox_take_returns_only_messages_for_that_agent(tmp_path):
    # Arrange
    bridge.inbox_put(tmp_path, "[kkj] one", 1)
    bridge.inbox_put(tmp_path, "two for the default agent", 2)
    bridge.inbox_put(tmp_path, "@other three", 3)
    # Act
    kkj = [m["text"] for m in bridge.inbox_take(tmp_path, "kkj", False)]
    default = [m["text"] for m in bridge.inbox_take(tmp_path, "affairs", True)]
    nobody = bridge.inbox_take(tmp_path, "", True)
    # Assert
    assert (kkj, default, nobody) == (["one"], ["two for the default agent"], [])


def test_inbox_take_is_read_only_so_a_lost_reply_loses_nothing(tmp_path):
    # Arrange
    bridge.inbox_put(tmp_path, "[kkj] one", 1)
    # Act
    first = bridge.inbox_take(tmp_path, "kkj", False)
    second = bridge.inbox_take(tmp_path, "kkj", False)
    # Assert
    assert first == second and len(first) == 1


async def test_make_handler_sends_agent_reply_to_the_panel(paired):
    # Arrange
    d, port, ext = paired
    req = {"cmd": "reply", "agent": "kkj", "text": "確認しました"}
    # Act
    res, _ = await _agent(port, req)
    shown = json.loads(await asyncio.wait_for(ext.recv(), timeout=2))
    # Assert
    assert res["ok"] and shown == {
        "type": "chat-reply",
        "agent": "kkj",
        "text": "確認しました",
    }


async def test_make_handler_reply_without_extension_is_an_error(live):
    # Arrange
    d, port = live
    # Act
    res, _ = await _agent(port, {"cmd": "reply", "agent": "kkj", "text": "hello"})
    # Assert
    assert res["ok"] is False


# ------------------------------------------------- owner-unlocked hosts (status)
UNTIL = int((time.time() + 1800) * 1000)


async def test_make_handler_reports_unlocks_told_by_the_extension_in_status(paired):
    # Arrange
    d, port, ext = paired
    told = [{"host": "cp.onamae.ne.jp", "until": UNTIL, "tabId": 5, "extra": "x"}]
    # Act
    await ext.send(json.dumps({"type": "unlocks", "unlocks": told}))
    await asyncio.sleep(0.2)
    res, _ = await _agent(port, {"cmd": "bridge-status"})
    # Assert
    assert res["unlocked"] == [{"host": "cp.onamae.ne.jp", "until": UNTIL, "tabId": 5}]


async def test_make_handler_status_reports_no_unlock_by_default(paired):
    # Arrange
    d, port, _ = paired
    # Act
    res, _ = await _agent(port, {"cmd": "bridge-status"})
    # Assert
    assert res["unlocked"] == []


@pytest.mark.parametrize(
    "req",
    [
        {"type": "unlocks", "unlocks": [{"host": "www.mufg.jp", "until": UNTIL}]},
        {"cmd": "unlocks", "unlocks": [{"host": "www.mufg.jp", "until": UNTIL}]},
        {"cmd": "unlock", "args": {"host": "www.mufg.jp"}},
        {"cmd": "unlock-host", "args": {"tabId": 1}},
        {"cmd": "bridge-status", "unlocks": [{"host": "www.mufg.jp", "until": UNTIL}]},
    ],
)
async def test_make_handler_gives_agents_no_way_to_report_or_make_an_unlock(live, req):
    # Arrange
    d, port = live
    # Act
    await _agent(port, req)
    res, _ = await _agent(port, {"cmd": "bridge-status"})
    # Assert
    assert res["unlocked"] == []


async def test_make_handler_relays_an_agent_unlock_command_as_a_plain_command(paired):
    # Arrange: the relay adds nothing; the extension answers "unknown command".
    d, port, ext = paired
    task = asyncio.create_task(_agent(port, {"cmd": "unlock", "args": {"tabId": 1}}))
    # Act
    seen = json.loads(await asyncio.wait_for(ext.recv(), timeout=5))
    await ext.send(
        json.dumps({"id": seen["id"], "ok": False, "error": "denied: unknown command"})
    )
    res, _ = await task
    # Assert
    assert (seen["cmd"], sorted(seen), res["ok"]) == (
        "unlock",
        ["agent", "allowWrite", "args", "cmd", "id"],
        False,
    )


async def test_make_handler_forgets_unlocks_when_the_extension_disconnects(paired):
    # Arrange
    d, port, ext = paired
    told = [{"host": "cp.onamae.ne.jp", "until": UNTIL}]
    await ext.send(json.dumps({"type": "unlocks", "unlocks": told}))
    await asyncio.sleep(0.2)
    # Act
    await ext.close()
    await asyncio.sleep(0.2)
    res, _ = await _agent(port, {"cmd": "bridge-status"})
    # Assert
    assert (res["extension_connected"], res["unlocked"]) == (False, [])


async def test_make_handler_writes_owner_unlock_audit_line_from_the_extension(paired):
    # Arrange
    d, port, ext = paired
    rec = {"cmd": "owner-unlock", "host": "cp.onamae.ne.jp", "by": "owner (side panel)"}
    # Act
    await ext.send(json.dumps({"type": "audit", "audit": rec}))
    await asyncio.sleep(0.2)
    # Assert
    lines = (d / "audit.jsonl").read_text().splitlines()
    assert [json.loads(line) for line in lines] == [rec]


@pytest.mark.parametrize(
    "value",
    [
        None,
        "cp.onamae.ne.jp",
        {"host": "cp.onamae.ne.jp"},
        [None, 5, "x", {}],
        [{"host": "cp.onamae.ne.jp"}],
        [{"host": "cp.onamae.ne.jp", "until": "later"}],
        [{"host": "cp.onamae.ne.jp", "until": True}],
        [{"host": "not a host", "until": UNTIL}],
        [{"host": "Evil.Example\nunlocked: x", "until": UNTIL}],
        [{"host": 5, "until": UNTIL}],
    ],
)
def test_clean_unlocks_drops_what_is_not_a_host_and_an_end(value):
    # Arrange
    reported = value
    # Act
    cleaned = bridge.clean_unlocks(reported)
    # Assert
    assert cleaned == []


def test_clean_unlocks_keeps_a_bounded_number():
    # Arrange
    many = [{"host": "h%d.example.com" % i, "until": UNTIL} for i in range(50)]
    # Act
    cleaned = bridge.clean_unlocks(many)
    # Assert
    assert len(cleaned) == bridge.UNLOCKS_KEEP


def test_active_unlocks_leaves_out_the_ended_ones():
    # Arrange
    unlocks = [
        {"host": "old.example.com", "until": 999_000},
        {"host": "cp.onamae.ne.jp", "until": 1_001_000},
    ]
    # Act
    active = bridge.active_unlocks(unlocks, now=1000)
    # Assert
    assert active == [{"host": "cp.onamae.ne.jp", "until": 1_001_000}]


# ------------------------------------------------- the version that is running
async def test_make_handler_reports_the_version_the_extension_said(live):
    # Arrange
    d, port = live
    _open_window(d)
    hello = {**EXT_HELLO, "pair": True, "version": "0.4.2"}
    ext, _, _ = await _hello(port, hello, EXT_ORIGIN)
    # Act
    res, _ = await _agent(port, {"cmd": "bridge-status"})
    await ext.close()
    # Assert
    assert res["extension_version"] == "0.4.2"


@pytest.mark.parametrize(
    "said", ["<b>1.2</b>", "1", 42, None, "1.2.3; rm -rf", "1.2.3.4.5", ["1.2"]]
)
async def test_make_handler_drops_a_version_that_is_not_a_version(live, said):
    # Arrange
    d, port = live
    _open_window(d)
    hello = {**EXT_HELLO, "pair": True, "version": said}
    ext, _, _ = await _hello(port, hello, EXT_ORIGIN)
    # Act
    res, _ = await _agent(port, {"cmd": "bridge-status"})
    await ext.close()
    # Assert
    assert res["extension_version"] == ""


async def test_make_handler_forgets_the_version_when_the_extension_disconnects(live):
    # Arrange
    d, port = live
    _open_window(d)
    hello = {**EXT_HELLO, "pair": True, "version": "0.4.2"}
    ext, _, _ = await _hello(port, hello, EXT_ORIGIN)
    # Act
    await ext.close()
    await asyncio.sleep(0.2)
    res, _ = await _agent(port, {"cmd": "bridge-status"})
    # Assert
    assert (res["extension_connected"], res["extension_version"]) == (False, "")


# ------------------------------------------------- refusals leave a line behind
async def test_note_says_in_the_log_why_an_extension_was_refused(live, capsys):
    # Arrange
    d, port = live
    # Act
    await _hello(port, EXT_HELLO, EXT_ORIGIN)
    await asyncio.sleep(0.1)
    logged = capsys.readouterr().err
    # Assert: the reason, and nothing of the secret it sent
    assert (
        "extension refused: not paired with this bridge" in logged
        and SECRET not in logged
    )


async def test_note_says_in_the_log_when_an_extension_connects(live, capsys):
    # Arrange
    d, port = live
    _open_window(d)
    hello = {**EXT_HELLO, "pair": True, "version": "0.4.3"}
    # Act
    ext, _, _ = await _hello(port, hello, EXT_ORIGIN)
    await ext.close()
    await asyncio.sleep(0.1)
    logged = capsys.readouterr().err
    # Assert
    assert "extension connected (v0.4.3, paired now)" in logged and SECRET not in logged


PNG_B64 = "iVBORw0KGgo" + "A" * 53  # the PNG signature and zero bytes


async def test_inbox_put_lists_the_saved_file_of_an_attached_image(paired):
    # Arrange
    d, port, ext = paired
    await ext.send(json.dumps({"type": "chat-image", "id": "a", "data": PNG_B64}))
    # Act
    await ext.send(
        json.dumps({"type": "chat", "text": "[kkj] これです", "images": ["a"]})
    )
    await asyncio.sleep(0.3)
    res, _ = await _agent(port, {"cmd": "inbox", "agent": "kkj"})
    # Assert
    msg = res["messages"][0]
    saved = sorted(str(p) for p in (d / "inbox-files").iterdir())
    assert (msg["text"], msg["files"], len(saved)) == ("これです", saved, 1)


async def test_inbox_put_leaves_out_an_attachment_that_is_not_an_image(paired):
    # Arrange
    d, port, ext = paired
    await ext.send(
        json.dumps(
            {"type": "chat-image", "id": "a", "data": "IyEvYmluL3NoCmVjaG8gb3duZWQK"}
        )
    )
    # Act
    await ext.send(json.dumps({"type": "chat", "text": "[kkj] x", "images": ["a"]}))
    await asyncio.sleep(0.3)
    res, _ = await _agent(port, {"cmd": "inbox", "agent": "kkj"})
    # Assert
    assert ("files" in res["messages"][0], (d / "inbox-files").exists()) == (
        False,
        False,
    )


@pytest.mark.parametrize(
    "req",
    [
        {"type": "chat-image", "id": "a", "data": PNG_B64},
        {"cmd": "chat-image", "id": "a", "data": PNG_B64},
        {"type": "chat-file", "id": "a", "name": "a.txt", "data": "YQ=="},
        {"cmd": "chat-file", "id": "a", "name": "a.txt", "data": "YQ=="},
    ],
)
async def test_make_handler_gives_agents_no_way_to_save_a_file(live, req):
    # Arrange
    d, port = live
    # Act
    await _agent(port, req)
    # Assert
    assert not (d / "inbox-files").exists()


async def test_relay_forwards_sac_name_and_registered_task(paired):
    # Arrange
    state, port, ext = paired
    proof = {"id": "receipt-job", "token": "s" * 40}
    record = {
        "sha256": hashlib.sha256(proof["token"].encode()).hexdigest(),
        "agent": "receipt-worker",
        "task": "Save receipts",
        "until": int(time.time() * 1000) + 60000,
    }
    (state / "job-credentials.json").write_text(json.dumps({proof["id"]: record}))
    command = {
        "cmd": "ask-browser",
        "agent": "receipt-worker",
        "task": "Other task",
        "jobProof": proof,
    }

    # Act
    request = asyncio.create_task(_agent(port, command))
    incoming = json.loads(await asyncio.wait_for(ext.recv(), timeout=5))
    await ext.send(json.dumps({"id": incoming["id"], "ok": True}))
    reply, _ = await request

    # Assert
    assert (
        incoming["agent"],
        incoming["task"],
        "jobProof" in incoming,
        reply["agent"],
    ) == ("receipt-worker", "Save receipts", False, "receipt-worker")


@pytest.mark.parametrize(
    "command, field, allowed, filename",
    [
        ("save-pdf", "pdf", True, "receipt.pdf"),
        ("download", "download", True, "receipt.pdf"),
        ("capture-page", "capture", True, "page-capture.png"),
        ("capture-page", "capture", False, None),
    ],
)
async def test_download_uses_only_the_reported_live_delegation(
    paired, command, field, allowed, filename
):
    # Arrange
    from PIL import Image

    directory, port, ext = paired
    downloads = directory / "Downloads"
    downloads.mkdir()
    output = io.BytesIO()
    Image.new("RGB", (2, 2)).save(output, "PNG")
    pdf = b"%PDF-1.4\n" + b"a" * 80
    contents = output.getvalue() if field == "capture" else pdf
    until = int((time.time() + 60) * 1000)
    lease = {"host": "receipts.example", "tabId": 7, "until": until}

    # Act
    await ext.send(
        json.dumps(
            {
                "type": "no-asks",
                "noAsks": [lease],
                "delegated": [lease] if allowed else [],
            }
        )
    )
    agent = asyncio.create_task(_agent(port, {"cmd": command, "allowWrite": True}))
    request = json.loads(await asyncio.wait_for(ext.recv(), timeout=2))
    await ext.send(
        json.dumps(
            {
                "id": request["id"],
                "ok": True,
                field: {
                    **lease,
                    "unlockUntil": until,
                    "delegated": True,
                    "name": "receipt.pdf",
                    "data": base64.b64encode(contents).decode(),
                },
            }
        )
    )
    result, _ = await agent

    # Assert
    assert (
        result.get("file"),
        [path.read_bytes() for path in downloads.iterdir()],
    ) == (
        filename,
        [contents] if allowed else [],
    )
