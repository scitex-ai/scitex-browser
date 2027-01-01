#!/usr/bin/env python3
"""Local bridge between the SciTeX Browser Bridge extension and fleet agents.

Runs on the laptop (WSL, mirrored networking, so 127.0.0.1 is shared with
Windows Chrome). Listens on 127.0.0.1 ONLY. Two kinds of client:

  extension  the MV3 service worker; connects out to us and stays connected.
             It proves itself with the pairing secret it generated itself.
  agent      one request per connection, made over SSH from the agent host.

Pairing: the extension's secret is never written to a file on the Windows
side. The operator clicks "pair" in the extension's side panel while a short
pairing window is open (he opens it himself with the pairing launcher); the
bridge then stores only a SHA-256 of the secret (ext.token.sha256, mode 0600).
While one extension is connected, no other connection can take its place.

The bridge only relays. Scope (tab group, denylist and the owner's 30-minute
unlock of a mail or console site, secret fields, the yes/no question for money
and irreversible actions, pause) is enforced inside the extension. The bridge
has no request that unlocks a site; it only reports the unlocks the extension
tells it about, in `status`. Each command's audit line (url, action, time, agent; never a
typed value) is appended to audit.jsonl (mode 0600) in the state directory.

Chat: the operator types in the extension's side panel. Such a message is
accepted ONLY on the paired extension connection, is stored in inbox.jsonl
(mode 0600) with the provenance "operator via browser chat", and is handed to
agents through the `inbox` request. An agent connection can read its inbox and
send a reply to the panel; it has no request that writes into the inbox.
"""

import argparse
import asyncio
import hmac
import itertools
import json
import mimetypes
import os
import pathlib
import re
import sys
import time

from websockets.asyncio.server import serve

try:
    from . import _access, _downloads, _files, _inbox, _pin
    from ._pairing import digest as digest
    from ._pairing import extension_accepted, pairing_open, read_or_create_token
except ImportError:  # run as a script on the browser host, the modules beside it
    import _access
    import _downloads
    import _files
    import _inbox
    import _pin
    from _pairing import digest as digest
    from _pairing import extension_accepted, pairing_open, read_or_create_token

# The chat inbox lives in _inbox.py; these names stay importable from here.
CHAT_MAX = _inbox.CHAT_MAX
INBOX_KEEP = _inbox.INBOX_KEEP
PROVENANCE = _inbox.PROVENANCE
ROUTE = _inbox.ROUTE
route_chat = _inbox.route_chat
default_agent = _inbox.default_agent
inbox_put = _inbox.inbox_put
inbox_take = _inbox.inbox_take
_write_private = _files._write_private
_append_private = _files._append_private

MAX_SIZE = 8 * 1024 * 1024
VERSION = re.compile(r"^\d+(\.\d+){1,3}$")
RELOAD = _pin.RELOAD
HOST = re.compile(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$")
UNLOCKS_KEEP = 8
CLOSE_DENIED = 4001
CLOSE_BUSY = 4003


def note(text):
    """One line in bridge.log (stderr). Never a token, never page content."""
    sys.stderr.write("%s %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%S"), text))
    sys.stderr.flush()


def clean_unlocks(value):
    """The owner's unlocks as the extension reported them, reduced to host and end.

    Only the extension, on the owner's click in its side panel, makes an
    unlock. The bridge keeps this copy for `status` and decides nothing with
    it: an agent connection has no request that writes it.
    """
    out = []
    for item in value if isinstance(value, list) else []:
        if not isinstance(item, dict):
            continue
        host, until = item.get("host"), item.get("until")
        if not isinstance(host, str) or not HOST.match(host):
            continue
        if isinstance(until, bool) or not isinstance(until, (int, float)):
            continue
        record = {"host": host, "until": int(until)}
        if type(item.get("tabId")) is int:
            record["tabId"] = item["tabId"]
        out.append(record)
    return out[:UNLOCKS_KEEP]


def active_unlocks(unlocks, now=None):
    """Those of `unlocks` whose end (epoch milliseconds) is still ahead."""
    now_ms = (time.time() if now is None else now) * 1000
    return [u for u in unlocks if u["until"] > now_ms]


def reload_audit(state_dir, stage, agent, version, check):
    """One audit line for a reload decision made here, on the browser host."""
    rec = _pin.reload_record(stage, agent, version, check)
    _append_private(state_dir / "audit.jsonl", json.dumps(rec, ensure_ascii=False))


def reload_approved(state_dir, state, msg, locate, pin):
    """The owner's yes to a queued reload has arrived: decide go or not, now.

    ``msg``: {"staged": the hash his question showed, "agent"} from the
    extension. Returns the message for the extension: `reload-go` with the
    hash, or `reload-refused` with the reason. One audit line either way.
    """
    agent = str(msg.get("agent", "unknown"))[:60]
    check = _pin.reload_check(locate, pin)
    shown = str(msg.get("staged", ""))
    if not check["error"] and not hmac.compare_digest(check["staged"], shown):
        check["error"] = (
            "denied: the staged extension changed after the owner was asked; "
            "nothing was reloaded"
        )
    if check["error"]:
        reload_audit(state_dir, "refused", agent, state["version"], check)
        return {"type": "reload-refused", "error": check["error"]}
    reload_audit(state_dir, "go", agent, state["version"], check)
    return {"type": "reload-go", "staged": check["staged"]}


def make_handler(
    state_dir,
    agent_token,
    state=None,
    pin="",
    locate=_pin.staged_dir,
    *,
    downloads_dir=None,
):
    """The relay. ``pin``: the extension hash `reload-extension` requires
    (the relay's own, see _pin.py); ``locate``: finds the staged folder."""
    state = state if state is not None else {}
    state.setdefault("ext", None)
    state.setdefault("unlocks", [])
    state.setdefault("no_ask", [])
    state.setdefault("delegated", [])
    state.setdefault("version", "")
    state.setdefault("reloads", {})
    state.setdefault("pending", {})
    state.setdefault("files", {})
    state.setdefault("images", {})
    state.setdefault("ids", itertools.count(1))

    async def handler(ws):
        origin = ws.request.headers.get("Origin", "")
        try:
            hello = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
        except Exception:
            await ws.close(4000, "no hello")
            return
        role = hello.get("role") if isinstance(hello, dict) else None

        if role == "extension":
            if not origin.startswith("chrome-extension://"):
                note("extension refused: not an extension origin")
                await ws.close(CLOSE_DENIED, "denied")
                return
            if state["ext"] is not None:
                # First one wins: a live receiver is never replaced.
                note("extension refused: another one is connected")
                await ws.close(CLOSE_BUSY, "busy")
                return
            pairing = hello.get("pair") is True and pairing_open(state_dir)
            if not extension_accepted(state_dir, hello):
                asked = " (it asked to pair; no pairing window is open)"
                note(
                    "extension refused: not paired with this bridge"
                    + (asked if hello.get("pair") is True else "")
                )
                await ws.close(CLOSE_DENIED, "denied")
                return
            state["ext"] = ws
            told = hello.get("version")
            state["version"] = (
                told if isinstance(told, str) and VERSION.match(told) else ""
            )
            note(
                "extension connected (v%s%s)"
                % (state["version"] or "?", ", paired now" if pairing else "")
            )
            try:
                await ws.send(json.dumps({"type": "welcome", "savePdf": True}))
                async for raw in ws:
                    try:
                        msg = json.loads(raw)
                    except ValueError:
                        continue
                    if not isinstance(msg, dict):
                        continue
                    if msg.get("type") == "chat-image":
                        # An image he attached in the panel: saved as a file, named here.
                        saved = ""
                        if len(state["images"]) < _files.IMAGES_MAX:
                            saved = _files.save_image(
                                state_dir, msg.get("data"), next(state["ids"])
                            )
                        if saved:
                            state["images"][str(msg.get("id"))[:40]] = saved
                        else:
                            note("chat image refused (type, size or count)")
                        continue
                    if msg.get("type") == "chat-file":
                        # A document: the same way, checked by name and content.
                        saved = ""
                        if len(state["images"]) < _files.IMAGES_MAX:
                            saved = _files.save_document(
                                state_dir,
                                msg.get("name"),
                                msg.get("data"),
                                next(state["ids"]),
                            )
                        if saved:
                            state["images"][str(msg.get("id"))[:40]] = saved
                        else:
                            note("chat file refused (type, size or count)")
                        continue
                    if msg.get("type") == "chat":
                        asked = msg.get("images")
                        files = _files.claim_files(state["images"], asked)
                        rec = inbox_put(
                            state_dir, msg.get("text") or "", next(state["ids"]), files
                        )
                        # Said back at once: stored, for whom (the panel shows it
                        # under his line), and how many of his files were kept.
                        asked = asked if isinstance(asked, list) else []
                        await ws.send(
                            json.dumps(
                                {
                                    "type": "chat-saved",
                                    "ref": str(msg.get("ref") or "")[:40],
                                    "stored": rec is not None,
                                    "to": rec["to"] if rec else "",
                                    "saved": len(files),
                                    "refused": max(0, len(asked) - len(files)),
                                }
                            )
                        )
                        continue
                    if msg.get("type") == "reload-approved":
                        # He said yes in the panel, perhaps hours after the
                        # request. The staged folder is hashed NOW, here; the
                        # extension is told to go only if that is the pin and
                        # is the hash his question showed.
                        await ws.send(
                            json.dumps(
                                await asyncio.to_thread(
                                    reload_approved, state_dir, state, msg, locate, pin
                                )
                            )
                        )
                        continue
                    if msg.get("type") == "unlocks":
                        # Shown by `status`. Nothing is decided with it here.
                        state["unlocks"] = clean_unlocks(msg.get("unlocks"))
                        continue
                    if msg.get("type") == "no-asks":
                        state["no_ask"] = clean_unlocks(msg.get("noAsks"))
                        state["delegated"] = clean_unlocks(msg.get("delegated"))
                        continue
                    # The audit line is written here, on the browser host, where
                    # no agent command can reach it. It is not sent on.
                    rec = msg.pop("audit", None)
                    rid = msg.get("id")
                    pdf = msg.pop("pdf", None)
                    png = msg.pop("capture", None)
                    document = msg.pop("download", None)
                    download = pdf if png is None else png
                    if document is not None:
                        download = document
                    if download is not None:
                        pending = state["pending"].get(rid)
                        filename = ""
                        if (
                            state["files"].get(rid)
                            == (
                                "download"
                                if document is not None
                                else "capture-page"
                                if png is not None
                                else "save-pdf"
                            )
                            and pending is not None
                            and isinstance(download, dict)
                        ):
                            lease_key = (
                                "delegated"
                                if download.get("delegated") is True
                                else "unlocks"
                            )

                            def allowed():
                                return (
                                    state["ext"] is ws
                                    and not pending.done()
                                    and any(
                                        u["host"] == download.get("host")
                                        and u.get("tabId") == download.get("tabId")
                                        and u["until"] == download.get("unlockUntil")
                                        and time.time() * 1000
                                        < download["until"]
                                        <= u["until"]
                                        for u in state[lease_key]
                                    )
                                )

                            if type(download.get("until")) is int and allowed():
                                filename = await asyncio.to_thread(
                                    _downloads.save_document_download
                                    if document is not None
                                    else _downloads.save_capture_download
                                    if png is not None
                                    else _downloads.save_pdf_download,
                                    download,
                                    allowed,
                                    downloads_dir,
                                )
                        if filename:
                            msg["file"] = filename
                            if isinstance(rec, dict):
                                rec["file"] = filename
                        else:
                            msg.update(
                                ok=False,
                                error=("PDF" if png is None else "PNG")
                                + " was not saved in Downloads",
                            )
                            if isinstance(rec, dict):
                                rec.update(ok=False, error=msg["error"])
                    if isinstance(rec, dict):
                        # The owner's answer to a reload: with what he was shown.
                        rec.update(state["reloads"].get(msg.get("id"), {}))
                        _append_private(
                            state_dir / "audit.jsonl",
                            json.dumps(rec, ensure_ascii=False)[:2000],
                        )
                    fut = state["pending"].pop(msg.get("id"), None)
                    if fut is not None and not fut.done():
                        fut.set_result(msg)
            finally:
                if state["ext"] is ws:
                    state["ext"] = None
                    state["unlocks"] = []
                    state["no_ask"] = []
                    state["delegated"] = []
                    state["version"] = ""
            return

        if role == "agent":
            # Browsers always send Origin; a web page must never act as an agent.
            if origin or not hmac.compare_digest(
                str(hello.get("token", "")), agent_token
            ):
                await ws.close(CLOSE_DENIED, "denied")
                return
            try:
                req = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
            except Exception:
                await ws.close(4000, "no request")
                return
            if not isinstance(req, dict):
                return
            agent = req.get("agent")
            proof = req.pop("jobProof", None)
            cmd = req.get("cmd")
            permitted, job = _access.agent_access(state_dir, cmd, agent, proof)
            if not permitted:
                await ws.send(
                    json.dumps(
                        {"ok": False, "error": "browser identity or command refused"}
                    )
                )
                return
            task = job["task"] if job else _access.task_text(req.get("task"))
            ext = state["ext"]
            if req.get("cmd") == "bridge-status":
                await ws.send(
                    json.dumps(
                        {
                            "ok": True,
                            "extension_connected": ext is not None,
                            "extension_version": state["version"],
                            "paired": (state_dir / "ext.token.sha256").exists(),
                            "pairing_window_open": pairing_open(state_dir),
                            "unlocked": active_unlocks(state["unlocks"]),
                            "no_ask": active_unlocks(state["no_ask"]),
                        }
                    )
                )
                return
            if req.get("cmd") == "inbox":
                msgs = inbox_take(
                    state_dir, req.get("agent"), req.get("take_default") is True
                )
                await ws.send(json.dumps({"ok": True, "messages": msgs}))
                return
            if req.get("cmd") == "reply":
                text = str(req.get("text") or "").strip()[:CHAT_MAX]
                if ext is None or not text:
                    err = (
                        "nothing to send"
                        if ext is not None
                        else "extension is not connected to the bridge"
                    )
                    await ws.send(json.dumps({"ok": False, "error": err}))
                    return
                await ext.send(
                    json.dumps(
                        {
                            "type": "chat-reply",
                            "agent": agent,
                            "text": text,
                        }
                    )
                )
                await ws.send(json.dumps({"ok": True, "sent": len(text)}))
                return
            if ext is None:
                await ws.send(
                    json.dumps(
                        {
                            "ok": False,
                            "error": "extension is not connected to the bridge",
                        }
                    )
                )
                return
            args = req.get("args") or {}
            if cmd == "upload":
                name = args.get("name")
                encoded = args.get("data")
                stem, suffix = _files.document_name(name)
                mime, _ = mimetypes.guess_type(str(name or ""))
                if suffix:
                    _, data = _files.decode_document(name, encoded)
                else:
                    kind, data = _files.decode_image(encoded)
                    suffix = _files.SUFFIX.get(kind, "")
                    mime = "image/" + kind
                if not suffix or not data or len(data) > 2 * 1024 * 1024:
                    await ws.send(
                        json.dumps(
                            {
                                "ok": False,
                                "error": "choose a supported document or image under 2 MiB",
                            }
                        )
                    )
                    return
                args = {
                    **args,
                    "name": stem + suffix,
                    "type": mime or "application/octet-stream",
                }
            reloading = req.get("cmd") == RELOAD
            if reloading:
                # Whatever the agent sent as args is dropped: the hash is ours.
                check = await asyncio.to_thread(_pin.reload_check, locate, pin)
                if check["error"]:
                    reload_audit(state_dir, "refused", agent, state["version"], check)
                    await ws.send(json.dumps({"ok": False, "error": check["error"]}))
                    return
                args = {
                    "staged": check["staged"],
                    "stagedVersion": check["staged_version"],
                }
                if check["whats_new"]:
                    args["whatsNew"] = check["whats_new"]
            rid = next(state["ids"])
            fut = asyncio.get_running_loop().create_future()
            state["pending"][rid] = fut
            if cmd in {"save-pdf", "capture-page", "download"}:
                state["files"][rid] = cmd
            if reloading:
                state["reloads"][rid] = {
                    "version": state["version"],
                    "staged_version": check["staged_version"],
                    "staged_sha256": check["staged"],
                }
            try:
                await ext.send(
                    json.dumps(
                        {
                            "id": rid,
                            "cmd": req.get("cmd"),
                            "args": args,
                            "agent": agent,
                            **({"task": task} if task else {}),
                            **({"job": job} if job else {}),
                            "allowWrite": req.get("allowWrite") is True,
                        }
                    )
                )
                reply = await asyncio.wait_for(
                    fut, timeout=float(req.get("timeout", 60))
                )
                reply.pop("id", None)
            except TimeoutError:
                reply = {"ok": False, "error": "timeout waiting for the extension"}
            except Exception as e:
                reply = {"ok": False, "error": "bridge: %s" % type(e).__name__}
            finally:
                state["pending"].pop(rid, None)
                state["files"].pop(rid, None)
                state["reloads"].pop(rid, None)
            if job:
                reply["agent"] = agent
            await ws.send(json.dumps(reply))
            return

        await ws.close(CLOSE_DENIED, "denied")

    return handler


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default="~/.scitex/browser/bridge")
    ap.add_argument("--port", type=int, default=9344)
    a = ap.parse_args()
    d = pathlib.Path(a.dir).expanduser()
    d.mkdir(parents=True, exist_ok=True)
    os.chmod(d, 0o700)
    agent_token = read_or_create_token(d / "agent.token")
    # Loopback only, by construction: never 0.0.0.0, never a LAN address.
    async with serve(
        make_handler(d, agent_token, pin=_pin.read_pin(_pin.HERE / _pin.PIN_FILE)),
        "127.0.0.1",
        a.port,
        max_size=MAX_SIZE,
    ):
        _write_private(d / "bridge.pid", str(os.getpid()))
        await asyncio.Future()


def run():
    asyncio.run(main())


if __name__ == "__main__":
    run()
