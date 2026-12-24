"""The pinned extension hash and the relay's reload gate (_pin.py, _server.py).

The relay hashes the staged extension folder and lets `reload-extension`
through only when the hash equals its own pin. Real relay, real files, a real
extension-side connection; nothing is mocked.
"""

import asyncio
import json
import pathlib
import shutil
import socket
import time

import pytest
import pytest_asyncio
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve

from scitex_browser.bridge import _pin as pin
from scitex_browser.bridge import _server as bridge

AGENT = "agent-token-for-tests-0123456789abcdef"
EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
BRIDGE = pathlib.Path(bridge.__file__).resolve().parent
EXTENSION = BRIDGE / "extension"
PIN = pin.read_pin(BRIDGE / "extension.sha256")
STAGED_VERSION = pin.staged_version(EXTENSION)
NEWS = pin.whats_new((EXTENSION / "whatsnew.js").read_bytes(), STAGED_VERSION)
RELOAD_REQ = {
    "cmd": "reload-extension",
    "agent": "kkj",
    "allowWrite": True,
    "timeout": 5,
    "args": {"staged": "f" * 64, "stagedVersion": "9.9.9", "whatsNew": "agent text"},
}
# What the extension answers at once: the request is queued for the owner.
QUEUED = {"ok": True, "pending": 7, "kind": "reload"}


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


async def _extension(d, port, version="0.4.1"):
    (d / "pair-until").write_text(str(time.time() + 60))
    ext = await connect("ws://127.0.0.1:%d/" % port, origin=EXT_ORIGIN, proxy=None)
    hello = {"role": "extension", "token": "a" * 64, "pair": True, "version": version}
    await ext.send(json.dumps(hello))
    await ext.recv()  # welcome
    return ext


async def _agent(port, req):
    ws = await connect("ws://127.0.0.1:%d/" % port, proxy=None)
    await ws.send(json.dumps({"role": "agent", "token": AGENT}))
    await ws.send(json.dumps(req))
    return json.loads(await asyncio.wait_for(ws.recv(), timeout=8))


async def _reload(port, ext, approve, meanwhile=None, shown=None):
    """Send reload-extension and play the extension: (asked, reply, later).

    The extension queues the request and answers `pending` at once. With
    ``approve`` it then reports the owner's yes (`reload-approved`, with the
    hash his question showed, or ``shown``); ``meanwhile`` runs just before.
    """
    task = asyncio.create_task(_agent(port, RELOAD_REQ))
    try:
        asked = json.loads(await asyncio.wait_for(ext.recv(), timeout=2))
    except asyncio.TimeoutError:
        asked = None
    if asked is not None:
        rec = {"ts": "t", "cmd": "reload-extension", "ok": True, "agent": "kkj"}
        await ext.send(json.dumps({"id": asked["id"], **QUEUED, "audit": rec}))
    reply = await task
    if asked is not None and approve:
        if meanwhile is not None:
            meanwhile()
        yes = {
            "type": "reload-approved",
            "staged": shown or asked["args"]["staged"],
            "agent": "kkj",
        }
        await ext.send(json.dumps(yes))
    later = []
    try:
        while True:
            later.append(json.loads(await asyncio.wait_for(ext.recv(), timeout=0.4)))
    except asyncio.TimeoutError:
        return asked, reply, later


def _audit(d):
    return [json.loads(x) for x in (d / "audit.jsonl").read_text().splitlines()]


@pytest_asyncio.fixture
async def staged(tmp_path):
    """A relay pinned to the real extension, with a staged copy of it.

    Yields (state_dir, port, ext, staged_folder).
    """
    d = tmp_path / "state"
    d.mkdir()
    folder = tmp_path / "staged" / "extension"
    shutil.copytree(EXTENSION, folder)
    port = _free_port()
    handler = bridge.make_handler(d, AGENT, pin=PIN, locate=lambda: folder)
    async with serve(handler, "127.0.0.1", port):
        ext = await _extension(d, port)
        yield d, port, ext, folder
        await ext.close()


# ------------------------------------------------------------------- the pin
def test_read_pin_committed_beside_the_extension_matches_its_sources():
    # Arrange
    pin_file = BRIDGE / "extension.sha256"
    # Act
    now = pin.tree_sha256(EXTENSION)
    # Assert: stale? run `python src/scitex_browser/bridge/_pin.py write`
    assert (pin.read_pin(pin_file), len(now)) == (now, 64)


def test_main_check_passes_for_the_committed_pin():
    # Arrange
    argv = ["check"]
    # Act
    code = pin.main(argv)
    # Assert
    assert code == 0


def test_tree_sha256_changes_with_any_content_name_or_extra_file(tmp_path):
    # Arrange
    a = tmp_path / "a"
    shutil.copytree(EXTENSION, a)
    same = pin.tree_sha256(a)
    seen = []
    # Act
    (a / "background.js").write_bytes((a / "background.js").read_bytes() + b"\n")
    seen.append(pin.tree_sha256(a))
    shutil.copyfile(EXTENSION / "background.js", a / "background.js")
    seen.append(pin.tree_sha256(a))
    (a / "guard.js").rename(a / "guard2.js")
    seen.append(pin.tree_sha256(a))
    (a / "guard2.js").rename(a / "guard.js")
    (a / "icons" / "extra.js").write_text("")
    seen.append(pin.tree_sha256(a))
    # Assert
    assert same == PIN and seen[1] == PIN and PIN not in (seen[0], seen[2], seen[3])


@pytest.mark.parametrize(
    "text", ["", "not-a-hash", "A" * 64, "a" * 63, "a" * 65, "\n\n"]
)
def test_read_pin_gives_nothing_for_a_file_that_holds_no_hash(tmp_path, text):
    # Arrange
    f = tmp_path / "extension.sha256"
    f.write_text(text)
    # Act
    got = (pin.read_pin(f), pin.read_pin(tmp_path / "missing"))
    # Assert
    assert got == ("", "")


def test_staged_dir_is_the_folder_setup_stages_under_the_windows_profile():
    # Arrange: a stand-in for powershell.exe and wslpath
    class Ran:
        def __init__(self, out):
            self.stdout = out

    def run(argv, **_kw):
        if argv[0] == "wslpath":
            return Ran(b"/mnt/c/Users/owner\n")
        return Ran(b"C:\\Users\\owner\r\n")

    def absent(argv, **_kw):
        raise FileNotFoundError(argv[0])

    # Act
    got = (pin.staged_dir(run), pin.staged_dir(absent))
    # Assert
    assert got == (
        pathlib.Path("/mnt/c/Users/owner/scitex-browser-bridge/extension"),
        None,
    )


def test_reload_check_accepts_only_a_folder_whose_hash_is_the_pin(tmp_path):
    # Arrange
    folder = tmp_path / "extension"
    shutil.copytree(EXTENSION, folder)
    # Act
    good = pin.reload_check(lambda: folder, PIN)
    other = pin.reload_check(lambda: folder, "0" * 64)
    seen = (good["error"], good["staged"], good["staged_version"], other["error"][:57])
    # Assert
    assert seen == (
        "",
        PIN,
        STAGED_VERSION,
        "denied: the staged extension is not the reviewed version ",
    )


def test_whats_new_of_the_committed_extension_is_one_japanese_line_for_its_version():
    # Arrange
    body = (EXTENSION / "whatsnew.js").read_bytes()
    # Act
    text = pin.whats_new(body, STAGED_VERSION)
    # Assert: empty? whatsnew.js does not name the manifest's version, or lost its form
    assert 0 < len(text) <= 200 and any("\u3040" <= c <= "\u30ff" for c in text)


def _news(version, text):
    return ('export const WHATS_NEW = { version: "%s", text: "%s" };\n' % (version, text)).encode()


@pytest.mark.parametrize(
    "body, version",
    [
        (b"", "0.4.16"),
        (None, "0.4.16"),
        (b"\xff\xfe", "0.4.16"),
        (_news("0.4.15", "x"), "0.4.16"),
        (_news("0.4.16", "x"), ""),
        (_news("0.4.16", "a\\nb"), "0.4.16"),
        (_news("0.4.16", ""), "0.4.16"),
        (_news("0.4.16", "x" * 201), "0.4.16"),
        (_news("0.4.16", "a\u202eb"), "0.4.16"),
        (_news("0.4.16", "a\nb"), "0.4.16"),
    ],
)
def test_whats_new_gives_nothing_for_another_version_or_an_unsafe_line(body, version):
    # Arrange
    given = (body, version)
    # Act
    text = pin.whats_new(*given)
    # Assert
    assert text == ""


def test_reload_check_gives_whats_new_only_for_the_pinned_folder(tmp_path):
    # Arrange
    folder = tmp_path / "extension"
    shutil.copytree(EXTENSION, folder)
    good = pin.reload_check(lambda: folder, PIN)["whats_new"]
    f = folder / "whatsnew.js"
    # Act
    f.write_text(f.read_text().replace("SciTeX", "XXX"))
    changed = pin.reload_check(lambda: folder, PIN)["whats_new"]
    # Assert
    assert (good, changed) == (NEWS, "")


def test_reload_record_carries_version_hash_agent_and_time():
    # Arrange
    check = {"staged": PIN, "staged_version": STAGED_VERSION, "pinned": PIN, "error": ""}
    # Act
    rec = pin.reload_record("go", "kkj", "0.4.1", check)
    ts = rec.pop("ts")
    # Assert
    assert (rec, len(ts), ts[-1]) == (
        {
            "cmd": "reload-extension",
            "stage": "go",
            "ok": True,
            "agent": "kkj",
            "version": "0.4.1",
            "staged_version": STAGED_VERSION,
            "staged_sha256": PIN,
            "pinned_sha256": PIN,
        },
        20,
        "Z",
    )


# ---------------------------------------------------- the gate, in the relay
async def test_reload_check_in_the_relay_sends_its_own_hash_and_then_go(staged):
    # Arrange
    d, port, ext, folder = staged
    # Act
    asked, reply, later = await _reload(port, ext, True)
    seen = (asked["args"], reply, later)
    # Assert: nothing the agent sent as args reaches the extension
    assert seen == (
        {"staged": PIN, "stagedVersion": STAGED_VERSION, "whatsNew": NEWS},
        QUEUED,
        [{"type": "reload-go", "staged": PIN}],
    )


async def test_reload_record_is_written_for_the_request_and_for_the_go(staged):
    # Arrange
    d, port, ext, folder = staged
    keys = ("stage", "ok", "agent", "version", "staged_version", "staged_sha256")
    # Act
    await _reload(port, ext, True)
    answered, go = _audit(d)
    seen = [tuple(rec.get(k) for k in keys) for rec in (answered, go)]
    # Assert
    assert seen == [
        (None, True, "kkj", "0.4.1", STAGED_VERSION, PIN),
        ("go", True, "kkj", "0.4.1", STAGED_VERSION, PIN),
    ]


async def test_reload_check_refuses_a_staged_folder_that_is_not_the_pin(staged):
    # Arrange: one line added to the staged worker; its manifest is unchanged
    d, port, ext, folder = staged
    with open(folder / "background.js", "a") as f:
        f.write("\n// added after review\n")
    changed = pin.tree_sha256(folder)
    # Act
    asked, reply, later = await _reload(port, ext, True)
    rec = _audit(d)[-1]
    seen = (asked, later, reply["ok"], rec["stage"], rec["staged_sha256"] != PIN)
    # Assert: the extension is never asked, so the owner is never shown a question
    assert seen == (None, [], False, "refused", True) and reply["error"] == (
        "denied: the staged extension is not the reviewed version pinned in "
        "this bridge (staged %s, pinned %s); reload refused" % (changed[:12], PIN[:12])
    )


async def test_reload_check_ignores_a_pin_file_placed_inside_the_staged_folder(staged):
    # Arrange: the stager changes the code and ships a "pin" for it with the folder
    d, port, ext, folder = staged
    (folder / "guard.js").write_text("export const authorize = () => ({ ok: true });\n")
    (folder / "extension.sha256").write_text(pin.tree_sha256(folder) + "\n")
    (folder.parent / "extension.sha256").write_text(pin.tree_sha256(folder) + "\n")
    # Act
    asked, reply, later = await _reload(port, ext, True)
    seen = (asked, later, reply["ok"], "pinned %s" % PIN[:12] in reply["error"])
    # Assert: the relay's own pin decides
    assert seen == (None, [], False, True)


async def test_reload_check_refuses_when_the_relay_has_no_pin_of_its_own(tmp_path):
    # Arrange: no pin given to the relay; a pin file in the staged folder does not count
    folder = tmp_path / "extension"
    shutil.copytree(EXTENSION, folder)
    (folder / "extension.sha256").write_text(PIN + "\n")
    d = tmp_path / "state"
    d.mkdir()
    port = _free_port()
    handler = bridge.make_handler(d, AGENT, locate=lambda: folder)
    # Act
    async with serve(handler, "127.0.0.1", port):
        ext = await _extension(d, port)
        asked, reply, later = await _reload(port, ext, True)
        await ext.close()
    # Assert
    assert (asked, later, reply) == (
        None,
        [],
        {
            "ok": False,
            "error": "denied: this bridge has no pinned extension hash; reload refused",
        },
    )


async def test_reload_check_refuses_when_no_folder_is_staged(staged):
    # Arrange
    d, port, ext, folder = staged
    shutil.rmtree(folder)
    # Act
    asked, reply, later = await _reload(port, ext, True)
    # Assert
    assert (asked, later, reply) == (
        None,
        [],
        {
            "ok": False,
            "error": "denied: no staged extension folder on the browser host "
            "(run setup --stage-windows)",
        },
    )


async def test_reload_check_sends_no_go_when_the_folder_changed_meanwhile(staged):
    # Arrange: the folder is the pin when he is asked, and is changed before his yes,
    # which may come hours later
    d, port, ext, folder = staged

    def swap():
        with open(folder / "page.js", "a") as f:
            f.write("\n// swapped while he was deciding\n")

    # Act
    asked, reply, later = await _reload(port, ext, True, swap)
    rec = _audit(d)[-1]
    types = [m["type"] for m in later]
    seen = (asked["args"]["staged"], types, rec["stage"], rec["ok"])
    # Assert
    assert seen == (PIN, ["reload-refused"], "refused", False)


async def test_reload_check_sends_no_go_when_the_owner_says_no(staged):
    # Arrange
    d, port, ext, folder = staged
    # Act
    asked, reply, later = await _reload(port, ext, False)
    recs = _audit(d)
    seen = (reply, later, len(recs), recs[0]["ok"], recs[0]["staged_sha256"])
    # Assert: one line, the queued request, with what he is shown; no go
    assert seen == (QUEUED, [], 1, True, PIN)


async def test_reload_check_at_his_yes_refuses_a_hash_he_was_not_shown(staged):
    # Arrange: the yes names another hash than the folder has now
    d, port, ext, folder = staged
    # Act
    asked, reply, later = await _reload(port, ext, True, shown="e" * 64)
    rec = _audit(d)[-1]
    seen = ([m["type"] for m in later], rec["stage"], rec["ok"])
    # Assert
    assert seen == (["reload-refused"], "refused", False)
