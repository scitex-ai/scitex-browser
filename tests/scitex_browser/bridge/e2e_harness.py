#!/usr/bin/env python3
# stx-allow-file: STX-S001 STX-S002 STX-S003 (reason: stand-alone test stand started over ssh on the browser host; must run with playwright alone)
"""End-to-end test stand for the extension, in a THROWAWAY browser profile.

Runs on the browser host. It never touches the operator's Chrome profiles and
uses its own bridge (own state directory, own port).

    e2e_harness.py <extension-dir> <control-dir> [lifetime-seconds]

Environment: STX_E2E_PORT (the test bridge's port), STX_E2E_CHROME (browser
binary), STX_E2E_GRANTED (comma list of hosts granted at install in the TEST
copy of the manifest; the shipped manifest grants none, and Chrome's own
permission dialog cannot be clicked by automation).

It plays the operator with the real panel page: pairs, answers prompts, starts
and stops a grant, pauses, types chat, tries to add a site. It puts tabs into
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

ALL_TABS = """async () => {
  const tabs = await chrome.tabs.query({});
  const groups = await chrome.tabGroups.query({});
  const wins = await chrome.windows.getAll({});
  return { windows: wins.length,
           tabs: tabs.map(t => ({ id: t.id, index: t.index, groupId: t.groupId, url: t.url || null, active: t.active })),
           groups: groups.map(g => ({ id: g.id, title: g.title, color: g.color })) };
}"""
GROUP_TAB = """async ([index, title]) => {
  const tabs = await chrome.tabs.query({});
  const t = tabs.find(x => x.index === index);
  const gid = await chrome.tabs.group({ tabIds: [t.id] });
  await chrome.tabGroups.update(gid, { title, color: "blue" });
  return { tabId: t.id, groupId: gid };
}"""


def write_json(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False))


def stand_copy(ext, port, granted):
    """A copy of the extension for the stand: test port, test-granted hosts."""
    work = pathlib.Path(tempfile.mkdtemp(prefix="stx-bridge-e2e-ext-")) / "extension"
    shutil.copytree(ext, work)
    cfg = work / "config.js"
    cfg.write_text(cfg.read_text().replace("9344", str(port)))
    man = json.loads((work / "manifest.json").read_text())
    man["host_permissions"] = ["https://%s/*" % h for h in granted]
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
        page.screenshot(path=req["path"], full_page=req.get("page") == "panel")
        return {"saved": req["path"], "url": page.url}
    if do == "confirm":
        try:
            panel.wait_for_selector("#confirms .card", timeout=10000)
        except Exception:
            return {"error": "no confirmation prompt appeared in the panel"}
        panel.wait_for_timeout(300)
        card = panel.locator("#confirms .card").first
        text = " | ".join(t.strip() for t in card.inner_text().split("\n") if t.strip())
        if req.get("path"):
            panel.screenshot(path=req["path"], full_page=True)
        which = "approve" if req.get("approve") else "deny"
        card.locator("button[data-act=%s]" % which).click()
        return {"answered": which, "prompt": text, "pages_open": len(ctx.pages)}
    if do == "pause":
        want = bool(req.get("value"))
        if (panel.get_attribute("#toggle", "data-paused") == "1") != want:
            panel.click("#toggle")
            panel.wait_for_timeout(600)
        return {"paused": panel.get_attribute("#toggle", "data-paused") == "1"}
    if do == "grant":
        panel.wait_for_selector("button[data-grant='%s']" % req["choice"], timeout=5000)
        panel.click("button[data-grant='%s']" % req["choice"])
        panel.wait_for_timeout(1500)
    if do == "grant-stop":
        panel.click("#grantStop")
        panel.wait_for_timeout(1200)
    if do in ("grant", "grant-stop", "grant-state"):
        return {
            "grant": sw.evaluate(
                "async () => (await chrome.storage.session.get({grant: null})).grant"
            ),
            "badge": sw.evaluate("() => chrome.action.getBadgeText({})"),
            "panel_shows_grant": panel.is_visible("#grantOn"),
            "left": panel.inner_text("#grantLeft")
            if panel.is_visible("#grantOn")
            else "",
        }
    if do == "chat":
        panel.fill("#chatText", req["text"])
        panel.click("#chatSend")
        panel.wait_for_timeout(800)
        return {"chat": panel.inner_text("#chat"), "msg": panel.inner_text("#chatMsg")}
    if do == "chat-read":
        panel.wait_for_timeout(1500)
        return {"chat": panel.inner_text("#chat")}
    if do == "site-add":
        panel.fill("#site", req["site"])
        panel.click("#siteAdd")
        panel.wait_for_timeout(500)
        return {
            "site": req["site"],
            "panel_says": panel.inner_text("#siteMsg"),
            "granted_now": sw.evaluate(
                "async () => (await chrome.permissions.getAll()).origins"
            ),
        }
    if do == "panel":
        if req.get("path"):
            panel.screenshot(path=req["path"], full_page=True)
        return {"text": panel_text(panel)[:1500]}
    if do == "goto":  # the operator navigates his own tab
        agent.goto(req["url"], wait_until="domcontentloaded")
        agent.wait_for_timeout(1200)
        return {"url": agent.url}
    if do == "page-probe":  # what a web page's own script can reach
        return agent.evaluate(
            "() => ({ chromeRuntime: typeof chrome !== 'undefined' && !!chrome.runtime,"
            " sendMessage: typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.sendMessage) })"
        )
    if do == "badge":
        return {
            "badge": sw.evaluate("() => chrome.action.getBadgeText({})"),
            "log": sw.evaluate(
                "async () => (await chrome.storage.local.get({log: []})).log"
            ),
        }
    if do == "ungroup":
        sw.evaluate("id => chrome.tabs.ungroup(id)", int(req["tabId"]))
        agent.wait_for_timeout(800)
        return {"ungrouped": req["tabId"]}
    if do == "regroup":
        return sw.evaluate(GROUP_TAB, [int(req["index"]), GROUP])
    if do == "dup-group":
        return sw.evaluate(GROUP_TAB, [0, GROUP])
    if do == "field":
        return {"value": agent.eval_on_selector(req["selector"], "el => el.value")}
    return {"error": "unknown action"}


def serve_actions(ctx, sw, pages, ctl, lifetime_s):
    end = time.time() + lifetime_s
    while time.time() < end:
        req_file = ctl / "in.json"
        if not req_file.exists():
            pages["panel"].wait_for_timeout(200)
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
            out = act(req.get("do"), req, ctx, sw, pages)
        except Exception as e:
            out = {"error": "%s: %s" % (type(e).__name__, str(e).splitlines()[0][:300])}
        write_json(ctl / "out.json", out)


def main():
    ext = pathlib.Path(sys.argv[1]).expanduser().resolve()
    ctl = pathlib.Path(sys.argv[2]).expanduser().resolve()
    lifetime_s = int(sys.argv[3]) if len(sys.argv) > 3 else 900
    port = int(os.environ.get("STX_E2E_PORT", "9346"))
    granted = [h for h in os.environ.get("STX_E2E_GRANTED", "").split(",") if h]
    ctl.mkdir(parents=True, exist_ok=True)
    for f in ("in.json", "out.json", "ready.json"):
        (ctl / f).unlink(missing_ok=True)
    work = stand_copy(ext, port, granted)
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
                if name == "SciTeX Browser Bridge":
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
            panel.set_viewport_size({"width": 420, "height": 900})
            panel.goto("chrome-extension://%s/panel.html" % ext_id)
            panel.wait_for_timeout(1200)
            before = panel.inner_text("#state")
            panel.click("#pair")  # the operator's pairing click
            panel.wait_for_timeout(3500)
            after = panel.inner_text("#state")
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
                    "panel_after_pairing": after,
                },
            )
            pages = {
                "outside": outside,
                "agent": agent,
                "work": work_tab,
                "panel": panel,
            }
            serve_actions(ctx, sw, pages, ctl, lifetime_s)
        ctx.close()
    shutil.rmtree(profile, ignore_errors=True)
    shutil.rmtree(work.parent, ignore_errors=True)


if __name__ == "__main__":
    main()
