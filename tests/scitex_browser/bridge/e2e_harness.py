#!/usr/bin/env python3
# stx-allow-file: STX-S001 STX-S002 STX-S003 (reason: stand-alone test stand started over ssh on the browser host; must run with playwright alone)
"""End-to-end test stand for the extension, in a THROWAWAY browser profile.

Runs on the browser host. It never touches the operator's Chrome profiles and
uses its own bridge (own state directory, own port).

    e2e_harness.py <extension-dir> <control-dir> [lifetime-seconds]

Environment: STX_E2E_PORT (the test bridge's port), STX_E2E_CHROME (browser
binary). In the TEST copy of the manifest the optional https access is made a
granted one: the shipped manifest grants none, and Chrome's own permission
dialog (raised by the enable button) cannot be clicked by automation.

It plays the operator with the real panel page: pairs, answers the yes/no
line, pauses, types chat, uses the menu, closes the panel, presses the update button. It puts tabs into
tab groups "by hand" (through the service worker context; the shipped code
never groups tabs). Agents are driven separately, through the real CLI.

Control: write {"do": ...} to <ctl>/in.json; the reply appears in
<ctl>/out.json.
"""

import json
import os
import pathlib
import shutil
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright

GROUP = "SciTeX Agents"
NAME = "SciTeX Agents"  # the extension's own name

ALL_TABS = """async () => {
  const tabs = await chrome.tabs.query({});
  const groups = await chrome.tabGroups.query({});
  const wins = await chrome.windows.getAll({});
  return { windows: wins.length,
           tabs: tabs.map(t => ({ id: t.id, index: t.index, groupId: t.groupId, url: t.url || null, active: t.active })),
           groups: groups.map(g => ({ id: g.id, title: g.title, color: g.color })) };
}"""
GROUP_TAB = """async ([index, title, tabId]) => {
  const tabs = await chrome.tabs.query({});
  const t = tabs.find(x => (tabId ? x.id === tabId : x.index === index));
  const gid = await chrome.tabs.group({ tabIds: [t.id] });
  await chrome.tabGroups.update(gid, { title, color: "blue" });
  return { tabId: t.id, groupId: gid };
}"""

CONTROLS = """
<a id="plain" href="https://www.onamae.com/domain/">ドメイン</a>
<button id="menu" onclick="document.title='MENU'">メニュー</button>
<button id="kaiyaku" onclick="document.title='CANCELLED'">解約する</button>
<a id="renew" href="https://www.onamae.com/domain/renew/">こちら</a>
<input name="q" id="q"><input name="cardNumber" id="cc" value="4111111111111111">
<input id="otp" autocomplete="one-time-code"><input id="memo" name="memo" value="visible note">
<form method="post" action="https://www.onamae.com/x" onsubmit="document.title='POSTED';return false">
<button id="next" type="submit">次へ</button></form>
"""
FIXTURES = {
    "controls": CONTROLS,
    "signin": CONTROLS
    + '<form><input name="id"><input type="password" name="pw"><button id="go">ログイン</button></form>',
}


def write_json(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False))


def stand_copy(ext, port):
    """A copy of the extension for the stand: test port, access enabled."""
    work = pathlib.Path(tempfile.mkdtemp(prefix="stx-bridge-e2e-ext-")) / "extension"
    shutil.copytree(ext, work)
    cfg = work / "config.js"
    cfg.write_text(cfg.read_text().replace("9344", str(port)))
    man = json.loads((work / "manifest.json").read_text())
    man["host_permissions"] = man.pop("optional_host_permissions")
    (work / "manifest.json").write_text(json.dumps(man, indent=2))
    return work


def panel_text(panel):
    return " | ".join(
        t.strip() for t in panel.inner_text("body").split("\n") if t.strip()
    )


def act(do, req, ctx, sw, pages):
    agent, panel = pages["agent"], pages["panel"]
    if do == "tabs":
        return sw.evaluate(ALL_TABS)
    if do == "shot":
        page = pages[req.get("page", "agent")]
        page.screenshot(path=req["path"])
        return {"saved": req["path"], "url": page.url}
    if do == "answer":  # yes | no | skip, on the one question line in the chat
        try:
            panel.wait_for_selector(".msg.ask button", timeout=10000)
        except Exception:
            return {"error": "no question appeared in the chat"}
        panel.wait_for_timeout(300)
        line = panel.locator(".msg.ask:has(button)").first
        text = " | ".join(t.strip() for t in line.inner_text().split("\n") if t.strip())
        if req.get("path"):
            panel.screenshot(path=req["path"])
        line.locator("button[data-answer=%s]" % req["answer"]).click()
        panel.wait_for_timeout(300)
        return {"answered": req["answer"], "line": text, "pages_open": len(ctx.pages)}
    if do == "pause":
        want = bool(req.get("value"))
        if (panel.get_attribute("#toggle", "data-paused") == "1") != want:
            panel.click("#toggle")
            panel.wait_for_timeout(600)
        return {"paused": panel.get_attribute("#toggle", "data-paused") == "1"}
    if do == "menu":  # newChat | askAlways | timer:15m | timer:60m | timer:off
        panel.click("#more")
        item = req["item"]
        if item.startswith("timer:"):
            panel.click("[data-timer='%s']" % item[6:])
        else:
            panel.click("#" + item)
        panel.wait_for_timeout(1200)
        return {
            "status": panel.inner_text("#status"),
            "chat": panel.inner_text("#chat"),
        }
    if do == "panel-reopen":  # he closes the side panel and opens it again
        url = panel.url
        panel.close()
        agent.wait_for_timeout(800)
        fresh = ctx.new_page()
        fresh.set_viewport_size({"width": 400, "height": 720})
        fresh.goto(url)
        fresh.wait_for_timeout(1500)
        pages["panel"] = fresh
        return {"reopened": True, "status": fresh.inner_text("#status")}
    if do == "expire-timer":  # move the clock: the timer he started has run out
        sw.evaluate("() => chrome.storage.local.set({ actUntil: Date.now() - 1000 })")
        panel.wait_for_timeout(1200)
        return {"status": panel.inner_text("#status")}
    if do == "fixture":  # the page shows these controls (stands in for a site's pages)
        agent.evaluate(
            "html => { document.body.innerHTML = html; document.title = 'fixture'; }",
            FIXTURES[req["name"]],
        )
        agent.wait_for_timeout(300)
        return {"fixture": req["name"], "url": agent.url}
    if do == "title":
        return {"title": agent.title(), "url": agent.url}
    if do == "chat":
        panel.fill("#chatText", req["text"])
        panel.click("#chatSend")
        panel.wait_for_timeout(800)
        return {"chat": panel.inner_text("#chat"), "msg": panel.inner_text("#chatMsg")}
    if do == "chat-read":
        panel.wait_for_timeout(1500)
        return {"chat": panel.inner_text("#chat")}
    if do == "panel":
        if req.get("width"):  # he drags the side panel wider or narrower
            panel.set_viewport_size({"width": int(req["width"]), "height": 720})
            panel.wait_for_timeout(400)
        if req.get("scheme"):  # his system is set to light or dark
            panel.emulate_media(color_scheme=req["scheme"])
            panel.wait_for_timeout(300)
        if req.get("draft") is not None:  # text typed but not sent
            panel.fill("#chatText", req["draft"])
            panel.wait_for_timeout(300)
        if req.get("menu"):
            panel.click("#more")
            panel.wait_for_timeout(300)
        if req.get("path"):
            panel.screenshot(path=req["path"])
        if req.get("menu"):
            panel.click("#more")
        box = panel.eval_on_selector(
            "header .title",
            "e => ({ text: e.textContent, cut: e.scrollWidth > e.clientWidth + 1,"
            " lines: Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)) })",
        )
        return {"header": box, "text": panel_text(panel)[:1500]}
    if do == "ime-enter":  # Enter that confirms a Japanese conversion, then a real Enter
        panel.fill("#chatText", req["text"])
        before = panel.locator("#chat .msg.out").count()
        panel.dispatch_event(
            "#chatText",
            "keydown",
            {"key": "Enter", "isComposing": True, "bubbles": True, "cancelable": True},
        )
        panel.wait_for_timeout(700)
        kept = panel.input_value("#chatText")
        sent_by_ime = panel.locator("#chat .msg.out").count() - before
        panel.press("#chatText", "Shift+Enter")
        panel.wait_for_timeout(300)
        after_shift = panel.input_value("#chatText")
        sent_by_shift = panel.locator("#chat .msg.out").count() - before
        panel.press("#chatText", "Enter")
        panel.wait_for_timeout(900)
        return {
            "conversion_enter_sent": sent_by_ime,
            "text_kept": kept == req["text"],
            "shift_enter_sent": sent_by_shift,
            "shift_enter_added_line": after_shift == req["text"] + "\n",
            "enter_sent": panel.locator("#chat .msg.out").count() - before,
            "box_after_enter": panel.input_value("#chatText"),
        }
    if do == "hint":  # what the toolbar icon shows on a tab outside the group
        page = ctx.new_page()
        page.set_viewport_size({"width": 290, "height": 110})
        page.goto(panel.url.rsplit("/", 1)[0] + "/hint.html")
        page.wait_for_timeout(400)
        if req.get("path"):
            page.screenshot(path=req["path"])
        text = panel_text(page)
        page.close()
        return {"hint": text}
    if do == "stage":  # a newer copy is put on disk, as `setup --stage-windows` does
        for d in pages["dirs"]:
            man = json.loads((d / "manifest.json").read_text())
            man["version"] = req["version"]
            (d / "manifest.json").write_text(json.dumps(man, indent=2))
        return {"staged": req["version"]}
    if do == "update":  # he presses the update line's button (or the menu item)
        ask = "() => chrome.runtime.getManifest().version"
        before = sw.evaluate(ask)
        line = ""
        if req.get("via") == "menu":
            panel.click("#more")
            about = panel.inner_text("#about")
            try:
                panel.click("#reload", no_wait_after=True)
            except Exception:
                pass  # the page goes away with the reload
        else:
            try:
                panel.wait_for_selector("#update:not([hidden])", timeout=45000)
            except Exception:
                return {"error": "no update line appeared"}
            line = panel.inner_text("#updateText")
            about = ""
            if req.get("path"):
                panel.screenshot(path=req["path"])
            try:
                panel.click("#updateNow", no_wait_after=True)
            except Exception:
                pass  # the page goes away with the reload
        fresh_sw = None
        for _ in range(150):  # the extension loads again from its folder
            time.sleep(0.2)
            for w in ctx.service_workers:
                if w is sw:
                    continue
                try:
                    if w.evaluate("() => chrome.runtime.getManifest().name") == NAME:
                        fresh_sw = w
                except Exception:
                    pass
            if fresh_sw:
                break
        if fresh_sw is None:
            return {"error": "the extension did not come back", "line": line}
        pages["sw"] = fresh_sw
        time.sleep(1)
        panel_closed = panel.is_closed()
        if not panel_closed:
            panel.close()
        url = "chrome-extension://%s/panel.html" % fresh_sw.url.split("/")[2]
        fresh = ctx.new_page()  # he presses the toolbar icon on the group tab
        fresh.set_viewport_size({"width": 400, "height": 720})
        fresh.goto(url)
        pages["panel"] = fresh
        fresh.wait_for_timeout(5000)
        if req.get("after"):
            fresh.screenshot(path=req["after"])
        return {
            "line": line,
            "menu_about": about,
            "running_before": before,
            "running_after": fresh_sw.evaluate(ask),
            "old_panel_closed": panel_closed,
            "header": fresh.inner_text("header .title"),
            "status": fresh.inner_text("#status"),
            "update_line_showing": fresh.is_visible("#update"),
        }
    if do == "goto":  # the operator navigates his own tab
        agent.goto(req["url"], wait_until="domcontentloaded")
        agent.wait_for_timeout(1200)
        return {"url": agent.url}
    if do == "page-probe":  # what a web page's own script can reach
        return agent.evaluate(
            "() => ({ chromeRuntime: typeof chrome !== 'undefined' && !!chrome.runtime,"
            " sendMessage: typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.sendMessage) })"
        )
    if do == "panel-scope":  # where the side panel exists, tab by tab
        return sw.evaluate(
            """async () => {
              const out = [];
              for (const t of await chrome.tabs.query({})) {
                const o = await chrome.sidePanel.getOptions({ tabId: t.id });
                out.push({ index: t.index, groupId: t.groupId, panel: o.enabled === true ? o.path.split('/').pop() : 'none',
                           iconClick: (await chrome.action.getPopup({ tabId: t.id })).split('/').pop() || 'opens panel' });
              }
              const g = await chrome.sidePanel.getOptions({});
              return { default_panel: g.enabled === true ? g.path : 'none', tabs: out };
            }"""
        )
    if do == "state":  # what the extension keeps, and where
        return sw.evaluate(
            """async () => ({
              badge: await chrome.action.getBadgeText({}),
              local: Object.keys(await chrome.storage.local.get(null)).sort(),
              session: Object.keys(await chrome.storage.session.get(null)).sort(),
              origins: (await chrome.permissions.getAll()).origins })"""
        )
    if do == "ungroup":
        sw.evaluate("id => chrome.tabs.ungroup(id)", int(req["tabId"]))
        agent.wait_for_timeout(800)
        return {"ungrouped": req["tabId"]}
    if do == "regroup":
        # by tab id: a tab's index moves whenever tabs are grouped or closed
        return sw.evaluate(GROUP_TAB, [-1, GROUP, int(req["tabId"])])
    if do == "dup-group":
        return sw.evaluate(GROUP_TAB, [0, GROUP])
    if do == "field":
        return {"value": agent.eval_on_selector(req["selector"], "el => el.value")}
    return {"error": "unknown action"}


def serve_actions(ctx, pages, ctl, lifetime_s):
    end = time.time() + lifetime_s
    while time.time() < end:
        req_file = ctl / "in.json"
        if not req_file.exists():
            time.sleep(0.2)
            continue
        try:
            req = json.loads(req_file.read_text())
        except ValueError:
            continue
        req_file.unlink()
        if req.get("do") == "quit":
            write_json(ctl / "out.json", {"bye": True})
            return
        try:
            out = act(req.get("do"), req, ctx, pages["sw"], pages)
        except Exception as e:
            out = {"error": "%s: %s" % (type(e).__name__, str(e).splitlines()[0][:300])}
        write_json(ctl / "out.json", out)


def main():
    ext = pathlib.Path(sys.argv[1]).expanduser().resolve()
    ctl = pathlib.Path(sys.argv[2]).expanduser().resolve()
    lifetime_s = int(sys.argv[3]) if len(sys.argv) > 3 else 900
    port = int(os.environ.get("STX_E2E_PORT", "9346"))
    ctl.mkdir(parents=True, exist_ok=True)
    for f in ("in.json", "out.json", "ready.json"):
        (ctl / f).unlink(missing_ok=True)
    work = stand_copy(ext, port)
    profile = tempfile.mkdtemp(prefix="stx-bridge-e2e-profile-")
    launch = (
        {"executable_path": os.environ["STX_E2E_CHROME"]}
        if os.environ.get("STX_E2E_CHROME")
        else {"channel": "chromium"}
    )
    with sync_playwright() as pw:
        ctx = pw.chromium.launch_persistent_context(
            profile,
            headless=True,
            viewport={"width": 1280, "height": 800},
            args=[
                "--disable-extensions-except=%s" % work,
                "--load-extension=%s" % work,
            ],
            **launch,
        )
        sw = None
        for _ in range(100):
            for w in ctx.service_workers:  # browsers ship component extensions too
                try:
                    name = w.evaluate("() => chrome.runtime.getManifest().name")
                except Exception:
                    name = None
                if name == NAME:
                    sw = w
            if sw:
                break
            time.sleep(0.2)
        if sw is None:
            write_json(
                ctl / "ready.json", {"error": "extension service worker not found"}
            )
        else:
            ext_id = sw.url.split("/")[2]
            outside = ctx.pages[0]  # index 0: the operator's own tab, ungrouped
            outside.goto("https://www.onamae.com/", wait_until="domcontentloaded")
            panel = ctx.new_page()  # index 1: the operator's panel page
            panel.set_viewport_size({"width": 400, "height": 720})
            panel.goto("chrome-extension://%s/panel.html" % ext_id)
            panel.wait_for_timeout(1200)
            before = panel.inner_text("#status")
            panel.screenshot(path=str(ctl / "00_not_paired.png"))
            panel.fill("#chatText", "まだつながっていない時に書いた文")
            panel.click("#chatSend")  # a send that cannot go out keeps his text
            panel.wait_for_timeout(700)
            send_error = panel.inner_text("#chatMsg")
            kept = panel.input_value("#chatText")
            panel.screenshot(path=str(ctl / "00_send_error.png"))
            panel.fill("#chatText", "")
            panel.click("#pair")  # the operator's pairing click
            panel.wait_for_timeout(3500)
            after = panel.inner_text("#status")
            agent = ctx.new_page()  # index 2: he puts this one into "SciTeX Agents"
            agent.goto("https://www.onamae.com/", wait_until="domcontentloaded")
            work_tab = ctx.new_page()  # index 3: a tab in his own group "Work"
            work_tab.goto("https://www.onamae.com/", wait_until="domcontentloaded")
            made = {
                "agent": sw.evaluate(GROUP_TAB, [2, GROUP]),
                "work": sw.evaluate(GROUP_TAB, [3, "Work"]),
            }
            write_json(
                ctl / "ready.json",
                {
                    "profile": profile,
                    "made": made,
                    "extension_id": ext_id,
                    "browser": agent.evaluate("() => navigator.userAgent"),
                    "manifest_version": sw.evaluate(
                        "() => chrome.runtime.getManifest().version"
                    ),
                    "side_panel_api": sw.evaluate("() => typeof chrome.sidePanel"),
                    "granted_for_test": sw.evaluate(
                        "async () => (await chrome.permissions.getAll()).origins"
                    ),
                    "panel_before_pairing": before,
                    "send_before_pairing": {"message": send_error, "text_kept": bool(kept)},
                    "panel_after_pairing": after,
                },
            )
            pages = {
                "outside": outside,
                "agent": agent,
                "work": work_tab,
                "panel": panel,
                "sw": sw,
                "dirs": [ext, work],
            }
            serve_actions(ctx, pages, ctl, lifetime_s)
        ctx.close()
    shutil.rmtree(profile, ignore_errors=True)
    shutil.rmtree(work.parent, ignore_errors=True)


if __name__ == "__main__":
    main()
