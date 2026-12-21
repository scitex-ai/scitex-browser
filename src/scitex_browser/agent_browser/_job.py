#!/usr/bin/env python3
"""One job: the guard that stays attached to the browser, and its commands.

The guard holds the only DevTools connection for as long as the job lives.
Every tab, including one a page opens by itself, is attached before it may
load anything; every document request of every tab is paused and decided by
``_policy.decide`` (first address, each redirect hop, a change of the top
address made from inside a frame). A refused top-level address is failed, the
job is stopped, the browser is closed and the event is written to the audit
log. An address that was committed some other way is caught when the tab
reports it, with the same result.

There is no command that evaluates agent-supplied script, reads cookies or
storage, takes a screenshot or downloads a file.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import time
from dataclasses import dataclass, field

from ._audit import Audit
from ._fields import HIDDEN, click_refusal, field_refusal, value_hidden
from ._page import expression
from ._policy import Decision, decide

__all__ = ["Cdp", "CdpError", "Job", "COMMANDS"]

COMMANDS = ("status", "list", "open", "snapshot", "click", "fill", "stop")
TEXT_INPUT_TYPES = ("", "text", "search", "email", "url", "tel", "number", "password")
BLOCK = "navigation-blocked"


class CdpError(RuntimeError):
    """A DevTools call failed or the connection is gone."""


class Cdp:
    """Minimal DevTools client over one websocket (flat sessions)."""

    def __init__(self, ws):
        self.ws = ws
        self.on_event = None
        self._next = 0
        self._waiting: dict[int, asyncio.Future] = {}
        self._tasks: set[asyncio.Task] = set()

    async def send(self, method, params=None, session=None, timeout=20.0) -> dict:
        self._next += 1
        ident = self._next
        msg = {"id": ident, "method": method, "params": params or {}}
        if session:
            msg["sessionId"] = session
        fut = asyncio.get_running_loop().create_future()
        self._waiting[ident] = fut
        try:
            await self.ws.send(json.dumps(msg))
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError as exc:
            raise CdpError(f"{method}: no answer") from exc
        except CdpError:
            raise
        except Exception as exc:  # the socket closed under us
            raise CdpError(f"{method}: {type(exc).__name__}") from exc
        finally:
            self._waiting.pop(ident, None)

    async def pump(self) -> None:
        """Read until the browser goes away."""
        try:
            async for raw in self.ws:
                msg = json.loads(raw)
                if "id" in msg:
                    fut = self._waiting.get(msg["id"])
                    if fut is None or fut.done():
                        continue
                    if "error" in msg:
                        fut.set_exception(CdpError(msg["error"].get("message", "")))
                    else:
                        fut.set_result(msg.get("result") or {})
                elif self.on_event is not None:
                    task = asyncio.create_task(self.on_event(msg))
                    self._tasks.add(task)
                    task.add_done_callback(self._tasks.discard)
        except Exception:  # noqa: BLE001 - a dropped socket ends the job
            pass
        finally:
            for fut in self._waiting.values():
                if not fut.done():
                    fut.set_exception(CdpError("connection closed"))


@dataclass
class Tab:
    session: str
    target: str
    url: str = ""
    subframes: set = field(default_factory=set)
    idle: asyncio.Event = field(default_factory=asyncio.Event)

    @property
    def short(self) -> str:
        return self.target[:8]


def _err(text: str) -> dict:
    return {"ok": False, "error": text}


class Job:
    def __init__(
        self,
        cdp: Cdp,
        audit: Audit,
        *,
        agent: str,
        job_id: str,
        deadline: float,
        nav_timeout: float = 30.0,
    ):
        self.cdp = cdp
        self.audit = audit
        self.agent = agent
        self.job_id = job_id
        self.deadline = deadline
        self.nav_timeout = nav_timeout
        self.tabs: dict[str, Tab] = {}
        self.current = ""
        self.stop_reason = ""
        self.stopped = asyncio.Event()

    # ------------------------------------------------------------ lifecycle
    async def start(self) -> None:
        self.cdp.on_event = self._event
        with contextlib.suppress(CdpError):
            await self.cdp.send("Browser.setDownloadBehavior", {"behavior": "deny"})
        await self.cdp.send(
            "Target.setAutoAttach",
            {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True},
        )
        self.audit.write("job-start")

    async def shutdown(self, reason: str) -> None:
        if self.stop_reason:
            return
        self.stop_reason = reason
        self.audit.write("job-stop", reason=reason)
        with contextlib.suppress(CdpError):
            await self.cdp.send("Browser.close", timeout=5.0)
        self.stopped.set()

    async def _violation(self, d: Decision, tab: Tab | None, action: str = BLOCK):
        if self.stop_reason:
            return
        self.audit.write(
            action,
            origin=d.origin,
            host=d.host,
            category=d.category,
            tab=tab.short if tab else "",
        )
        await self.shutdown(f"refused address ({d.reason}); the job was stopped")

    # --------------------------------------------------------------- events
    async def _event(self, msg: dict) -> None:
        handler = {
            "Target.attachedToTarget": self._on_attached,
            "Target.detachedFromTarget": self._on_detached,
            "Fetch.requestPaused": self._on_request,
            "Page.frameAttached": self._on_frame_attached,
            "Page.frameDetached": self._on_frame_detached,
            "Page.frameNavigated": self._on_frame_navigated,
            "Page.frameStartedLoading": self._on_loading,
            "Page.frameStoppedLoading": self._on_loaded,
            "Page.javascriptDialogOpening": self._on_dialog,
        }.get(msg.get("method"))
        if handler is None:
            return
        try:
            await handler(msg.get("params") or {}, msg.get("sessionId") or "")
        except Exception:  # noqa: BLE001 - any failure of the guard stops the job
            if (
                not self.stop_reason
                and msg.get("method") != "Page.javascriptDialogOpening"
            ):
                await self.shutdown("the guard lost a tab; the job was stopped")

    async def _on_attached(self, p: dict, _sid: str) -> None:
        sid = p["sessionId"]
        info = p.get("targetInfo") or {}
        if info.get("type") != "page":
            with contextlib.suppress(CdpError):
                await self.cdp.send("Runtime.runIfWaitingForDebugger", session=sid)
                await self.cdp.send("Target.detachFromTarget", {"sessionId": sid})
            return
        tab = Tab(sid, info.get("targetId", ""), info.get("url", ""))
        tab.idle.set()
        self.tabs[sid] = tab
        if not self.current:
            self.current = sid
        # The tab is held by the browser until the guard is in place.
        await self.cdp.send("Page.enable", session=sid)
        await self.cdp.send(
            "Fetch.enable",
            {"patterns": [{"urlPattern": "*", "resourceType": "Document"}]},
            session=sid,
        )
        shown = decide(tab.url or "about:blank", committed=True)
        if not shown.allowed:
            await self._violation(shown, tab)
            return
        await self.cdp.send("Runtime.runIfWaitingForDebugger", session=sid)

    async def _on_detached(self, p: dict, _sid: str) -> None:
        self.tabs.pop(p.get("sessionId", ""), None)
        if self.current not in self.tabs:
            self.current = next(iter(self.tabs), "")

    async def _on_request(self, p: dict, sid: str) -> None:
        tab = self.tabs.get(sid)
        url = (p.get("request") or {}).get("url", "")
        # Anything not known to be a sub-frame is treated as the top address.
        top = tab is None or p.get("frameId") not in tab.subframes
        d = decide(url)
        if d.allowed:
            if top:
                self.audit.write(
                    "navigation", origin=d.origin, tab=tab.short if tab else ""
                )
            await self.cdp.send(
                "Fetch.continueRequest", {"requestId": p["requestId"]}, session=sid
            )
            return
        with contextlib.suppress(CdpError):
            await self.cdp.send(
                "Fetch.failRequest",
                {"requestId": p["requestId"], "errorReason": "BlockedByClient"},
                session=sid,
            )
        if top:
            await self._violation(d, tab)
        else:
            self.audit.write(
                "frame-blocked",
                origin=d.origin,
                host=d.host,
                category=d.category,
                tab=tab.short if tab else "",
            )

    async def _on_frame_attached(self, p: dict, sid: str) -> None:
        tab = self.tabs.get(sid)
        if tab is not None and p.get("parentFrameId"):
            tab.subframes.add(p.get("frameId"))

    async def _on_frame_detached(self, p: dict, sid: str) -> None:
        tab = self.tabs.get(sid)
        if tab is not None and p.get("reason") != "swap":
            tab.subframes.discard(p.get("frameId"))

    async def _on_frame_navigated(self, p: dict, sid: str) -> None:
        tab = self.tabs.get(sid)
        frame = p.get("frame") or {}
        if tab is None:
            return
        if frame.get("parentId"):
            tab.subframes.add(frame.get("id"))
            return
        tab.url = frame.get("url", "")
        shown = decide(tab.url, committed=True)
        if not shown.allowed:
            await self._violation(shown, tab, "navigation-committed-refused")

    async def _on_loading(self, p: dict, sid: str) -> None:
        tab = self.tabs.get(sid)
        if tab is not None and p.get("frameId") not in tab.subframes:
            tab.idle.clear()

    async def _on_loaded(self, p: dict, sid: str) -> None:
        tab = self.tabs.get(sid)
        if tab is not None and p.get("frameId") not in tab.subframes:
            tab.idle.set()

    async def _on_dialog(self, _p: dict, sid: str) -> None:
        await self.cdp.send(
            "Page.handleJavaScriptDialog", {"accept": False}, session=sid
        )

    # ------------------------------------------------------------- commands
    async def handle(self, req: dict) -> dict:
        if not isinstance(req, dict):
            return _err("request not understood")
        if self.stop_reason:
            return _err("job stopped: " + self.stop_reason)
        cmd = req.get("cmd")
        args = req.get("args") if isinstance(req.get("args"), dict) else {}
        if req.get("agent") != self.agent:
            self.audit.write("refused", reason="command from another agent")
            return _err("this job belongs to another agent")
        if cmd not in COMMANDS:
            return _err(f"unknown command; known: {', '.join(COMMANDS)}")
        try:
            return await getattr(self, "_cmd_" + cmd)(args)
        except CdpError as exc:
            if self.stop_reason:
                return _err("job stopped: " + self.stop_reason)
            return _err(f"browser did not answer ({exc})")

    def _pick(self, args: dict) -> Tab | None:
        want = str(args.get("tab") or "")
        if want:
            hits = [t for t in self.tabs.values() if t.target.startswith(want)]
            if len(hits) != 1:
                return None
            self.current = hits[0].session
        return self.tabs.get(self.current)

    async def _live(self, args: dict) -> tuple[Tab | None, Decision | None, dict]:
        """The tab to act on, re-read from the browser and decided again."""
        tab = self._pick(args)
        if tab is None:
            return None, None, _err("no such tab; see `page list` or `page open`")
        info = await self.cdp.send("Target.getTargetInfo", {"targetId": tab.target})
        tab.url = (info.get("targetInfo") or {}).get("url", tab.url)
        shown = decide(tab.url or "about:blank", committed=True)
        if not shown.allowed:
            await self._violation(shown, tab, "navigation-committed-refused")
            return None, None, _err("job stopped: " + self.stop_reason)
        return tab, shown, {}

    async def _page(self, tab: Tab, op: str, arg: str = "") -> dict:
        res = await self.cdp.send(
            "Runtime.evaluate",
            {"expression": expression(op, arg), "returnByValue": True},
            session=tab.session,
        )
        value = (res.get("result") or {}).get("value")
        return value if isinstance(value, dict) else _err("page did not answer")

    async def _settle(self, tab: Tab, timeout: float) -> bool:
        try:
            await asyncio.wait_for(tab.idle.wait(), timeout)
            return True
        except asyncio.TimeoutError:
            return False

    async def _describe(self, tab: Tab) -> dict:
        d = decide(tab.url or "about:blank", committed=True)
        return {"tab": tab.short, "origin": d.origin, "url": tab.url}

    async def _cmd_status(self, _args: dict) -> dict:
        left = max(0, int(self.deadline - time.time()))
        return {
            "ok": True,
            "job": self.job_id,
            "agent": self.agent,
            "seconds_left": left,
            "tabs": len(self.tabs),
        }

    async def _cmd_list(self, _args: dict) -> dict:
        tabs = []
        for tab in self.tabs.values():
            row = await self._describe(tab)
            row["current"] = tab.session == self.current
            tabs.append(row)
        self.audit.write("list")
        return {"ok": True, "tabs": tabs}

    async def _cmd_stop(self, _args: dict) -> dict:
        await self.shutdown("stopped by " + self.agent)
        return {"ok": True, "stopped": True}

    async def _cmd_open(self, args: dict) -> dict:
        url = str(args.get("url") or "")
        d = decide(url)
        if not d.allowed:
            await self._violation(d, None)
            return _err("job stopped: " + self.stop_reason)
        tab = None if args.get("new") else self._pick(args)
        if tab is None:
            made = await self.cdp.send("Target.createTarget", {"url": "about:blank"})
            for _ in range(100):
                tab = next(
                    (t for t in self.tabs.values() if t.target == made["targetId"]),
                    None,
                )
                if tab is not None:
                    break
                await asyncio.sleep(0.05)
            if tab is None:
                return _err("the new tab did not appear")
            self.current = tab.session
        self.audit.write("open", origin=d.origin, tab=tab.short)
        tab.idle.clear()
        try:
            res = await self.cdp.send(
                "Page.navigate",
                {"url": url},
                session=tab.session,
                timeout=self.nav_timeout,
            )
        except CdpError:
            res = {"errorText": "no answer"}
        if res.get("errorText"):
            await asyncio.sleep(0.2)  # let a refusal reach the audit log first
            if self.stop_reason:
                return _err("job stopped: " + self.stop_reason)
            tab.idle.set()
            return _err("the page did not load (" + res["errorText"] + ")")
        loaded = await self._settle(tab, self.nav_timeout)
        if self.stop_reason:
            return _err("job stopped: " + self.stop_reason)
        out = await self._describe(tab)
        out.update({"ok": True, "loaded": loaded})
        return out

    async def _cmd_snapshot(self, args: dict) -> dict:
        tab, shown, err = await self._live(args)
        if tab is None:
            return err
        page = await self._page(tab, "snapshot")
        if not page.get("ok"):
            return page
        for el in page.get("elements") or []:
            if "value" in el and value_hidden(el):
                el["value"] = HIDDEN
        self.audit.write("snapshot", origin=shown.origin, tab=tab.short)
        page["tab"] = tab.short
        return page

    async def _press(self, tab: Tab, x: float, y: float) -> None:
        base = {"x": x, "y": y, "button": "left", "clickCount": 1}
        send = self.cdp.send
        await send(
            "Input.dispatchMouseEvent",
            {"type": "mouseMoved", "x": x, "y": y},
            session=tab.session,
        )
        for kind in ("mousePressed", "mouseReleased"):
            await send(
                "Input.dispatchMouseEvent", {"type": kind, **base}, session=tab.session
            )

    @staticmethod
    def _name(el: dict) -> str:
        """What the audit line says about the element: never its value."""
        words = el.get("label") or el.get("name") or el.get("id") or ""
        return (str(el.get("tag") or "") + " " + str(words)[:60]).strip()

    async def _cmd_click(self, args: dict) -> dict:
        tab, shown, err = await self._live(args)
        if tab is None:
            return err
        hit = await self._page(tab, "resolve", str(args.get("selector") or ""))
        if not hit.get("ok"):
            return hit
        el = hit.get("el") or {}
        why = click_refusal(el)
        if why:
            self.audit.write(
                "click-refused", origin=shown.origin, tab=tab.short, reason=why
            )
            return _err("not pressed: " + why)
        self.audit.write(
            "click", origin=shown.origin, tab=tab.short, target=self._name(el)
        )
        await self._press(tab, hit["x"], hit["y"])
        await asyncio.sleep(0.4)
        loaded = await self._settle(tab, self.nav_timeout)
        if self.stop_reason:
            return _err("job stopped: " + self.stop_reason)
        out = await self._describe(tab)
        out.update({"ok": True, "loaded": loaded, "matches": hit.get("count", 1)})
        return out

    async def _cmd_fill(self, args: dict) -> dict:
        tab, shown, err = await self._live(args)
        if tab is None:
            return err
        selector = str(args.get("selector") or "")
        hit = await self._page(tab, "resolve", selector)
        if not hit.get("ok"):
            return hit
        el = hit.get("el") or {}
        text_field = el.get("tag") == "textarea" or (
            el.get("tag") == "input" and el.get("type") in TEXT_INPUT_TYPES
        )
        why = field_refusal(el) or ("" if text_field else "not a text field")
        if why:
            self.audit.write(
                "fill-refused", origin=shown.origin, tab=tab.short, reason=why
            )
            return _err("not filled: " + why)
        self.audit.write(
            "fill", origin=shown.origin, tab=tab.short, target=self._name(el)
        )
        await self._press(tab, hit["x"], hit["y"])
        focus = await self._page(tab, "focus", selector)
        if not focus.get("ok"):
            return _err(focus.get("error") or "the field did not take focus")
        await self.cdp.send(
            "Input.insertText",
            {"text": str(args.get("value") or "")},
            session=tab.session,
        )
        if self.stop_reason:
            return _err("job stopped: " + self.stop_reason)
        return {"ok": True, "tab": tab.short, "origin": shown.origin}
