"""Exercise visible-tab capture in a dedicated Chromium profile."""

import base64
import io

import pytest
from PIL import Image

from .test_bridge_login_context import browser_engine, job_browser  # noqa: F401


@pytest.fixture
def capture_browser(job_browser):  # noqa: F811
    context, worker, address = job_browser
    tab = context.new_page()
    tab.goto(address)
    tab.set_content(
        """<style>body{margin:0;background:white;height:4000px}
        input, #shown, bitwarden-autofill-overlay {position:absolute;left:10px;width:160px;height:30px}
        input {top:10px} #shown {top:60px} bitwarden-autofill-overlay {top:110px}</style>
        <input id="pw" type=password><div id="shown"></div>
        <bitwarden-autofill-overlay>Private suggestion</bitwarden-autofill-overlay>"""
    )
    tab_id = worker.evaluate(
        """async (url) => {
            const [tab] = await chrome.tabs.query({url});
            const id = await chrome.tabs.group({tabIds: [tab.id]});
            await chrome.tabGroups.update(id, {title: "SciTeX Agents"});
            return tab.id;
        }""",
        address,
    )
    worker.evaluate(
        """() => {
            globalThis.ready = false;
            globalThis.WebSocket = class {
                static OPEN = 1;
                readyState = 1;
                constructor() { queueMicrotask(() => this.onmessage({data: '{"type":"welcome"}'})); }
                send(raw) { if (JSON.parse(raw).type === "no-asks") ready = true; }
            };
        }"""
    )
    panel = context.new_page()
    panel.goto(worker.url.rsplit("/", 1)[0] + "/panel.html")
    panel.evaluate('() => chrome.runtime.sendMessage({type: "pair"})')
    panel.locator("#delegate").wait_for(state="visible")
    panel.locator("#delegate").click()
    panel.get_by_role("button", name="やめる", exact=True).wait_for()
    tab.bring_to_front()

    def run(cmd, **args):
        return worker.evaluate(
            """({cmd, args, tabId}) => probe({
                cmd, allowWrite: true, agent: "receipt-worker", args: {...args, tabId}
            })""",
            {"cmd": cmd, "args": args, "tabId": tab_id},
        )

    return context, tab, worker, tab_id, run


@pytest.mark.parametrize("frame_ms", [0, 60, 250])
def test_capture_covers_revealed_password_and_bitwarden_suggestion(
    capture_browser, frame_ms
):
    # Arrange
    _, tab, _, _, run = capture_browser
    run("snapshot")
    tab.locator("#pw").fill("synthetic-value")
    tab.evaluate("""() => { shown.textContent = pw.value; pw.type = "text"; }""")

    tab.evaluate(
        """(frameMs) => {
        function paint() {
            const end = performance.now() + frameMs;
            while (performance.now() < end) {}
            requestAnimationFrame(paint);
        }
        requestAnimationFrame(paint);
    }""",
        frame_ms,
    )

    # Act
    result = run("capture-page")
    data = base64.b64decode(result["capture"]["data"])
    print("Capture: {frames} frames in {seconds} seconds".format_map(result))

    # Assert
    with Image.open(io.BytesIO(data)) as image:
        rgb = image.convert("RGB")
        assert (
            image.height >= 2400,
            [rgb.getpixel((20, y)) for y in (20, 70, 120, 170)],
        ) == (
            True,
            [(0, 0, 0), (0, 0, 0), (0, 0, 0), (255, 255, 255)],
        )


def test_capture_discards_image_when_the_active_tab_changes(capture_browser):
    # Arrange
    context, tab, worker, tab_id, _ = capture_browser
    context.route(
        "https://personal.example/", lambda route: route.fulfill(body="Personal tab")
    )
    personal = context.new_page()
    personal.goto("https://personal.example/")
    tab.bring_to_front()

    # Act
    worker.evaluate(
        """async (tabId) => {
            await chrome.tabs.update(tabId, {active: true});
            globalThis.captureResult = probe({cmd: "capture-page", allowWrite: true, args: {tabId}});
        }""",
        tab_id,
    )
    tab.wait_for_function("window.scrollY > 0")
    result = worker.evaluate(
        """async () => {
            const [other] = await chrome.tabs.query({url: "https://personal.example/"});
            await chrome.tabs.update(other.id, {active: true});
            return captureResult;
        }"""
    )

    # Assert
    assert (
        result["ok"],
        "capture" in result,
        "changed" in result.get("error", ""),
        personal.is_closed(),
    ) == (
        False,
        False,
        True,
        False,
    )
