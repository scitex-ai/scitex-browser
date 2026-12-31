"""Exercise the shipped Bridge scripts in an isolated world in real Chromium."""

import json
import os
import shutil
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

EXTENSION = Path(__file__).resolve().parents[2] / "src/scitex_browser/bridge/extension"


HOST = "http://127.0.0.1/"


def prepare_extension(extension):
    extension.mkdir()
    for filename in ("page.js", "fields.js"):
        shutil.copyfile(EXTENSION / filename, extension / filename)
    (extension / "manifest.json").write_text(
        json.dumps(
            {
                "manifest_version": 3,
                "name": "Bridge Chromium Test",
                "version": "1",
                "permissions": ["scripting"],
                "host_permissions": [HOST + "*"],
                "background": {"service_worker": "worker.js", "type": "module"},
            }
        )
    )
    (extension / "worker.js").write_text("""
        import { pageAct } from "./page.js";
        import { FIELD_RULES, sensitiveField } from "./fields.js";
        globalThis.bridge = async (command) => {
            const [tab] = await chrome.tabs.query({url: "http://127.0.0.1/*"});
            const send = async (...args) => {
                const [answer] = await chrome.scripting.executeScript({
                    target: {tabId: tab.id}, world: "ISOLATED", func: pageAct,
                    args: [...args, FIELD_RULES],
                });
                return answer.result;
            };
            if (command === "write") return (await send("fill", "#profile", "new")).ok;
            const snapshot = await send("snapshot", "", 100);
            const details = await send("describe", "#profile", "");
            return [snapshot.elements[0].value === "[HIDDEN]",
                    Boolean(sensitiveField(details.field))];
        };
    """)


@pytest.fixture(scope="module")
def chromium(tmp_path_factory):
    directory = tmp_path_factory.mktemp("bridge-chromium")
    extension = directory / "extension"
    prepare_extension(extension)
    with sync_playwright() as playwright:
        override = os.environ.get("SCITEX_BROWSER_AGENT_TEST_CHROME")
        if not override and not Path(playwright.chromium.executable_path).is_file():
            pytest.skip("Chromium is not installed")
        with playwright.chromium.launch_persistent_context(
            directory / "profile",
            channel="chromium",
            executable_path=override,
            args=[
                f"--disable-extensions-except={extension}",
                f"--load-extension={extension}",
            ],
        ) as context:
            context.route(
                HOST + "*",
                lambda route: route.fulfill(
                    content_type="text/html",
                    body='<input id="profile" name="username" value="sample">',
                ),
            )
            worker = (
                context.service_workers or [context.wait_for_event("serviceworker")]
            )[0]
            yield context, worker


@pytest.fixture
def run(chromium):
    context, worker = chromium
    with context.new_page() as page:
        page.goto(HOST)
        cdp = context.new_cdp_session(page)
        worlds = []
        worker_origin = worker.url.rsplit("/", 1)[0]

        def record_world(event):
            world = event["context"]
            if world["origin"] == worker_origin:
                worlds.append(world["id"])

        cdp.on("Runtime.executionContextCreated", record_world)
        cdp.send("Runtime.enable")
        worker.evaluate('bridge("read")')

        def evaluate(expression):
            result = cdp.send(
                "Runtime.evaluate",
                {
                    "expression": expression,
                    "contextId": worlds[0],
                    "returnByValue": True,
                },
            )
            if "exceptionDetails" in result:
                raise RuntimeError(
                    result["exceptionDetails"]["exception"]["description"]
                )
            return result["result"].get("value")

        def read():
            return worker.evaluate('bridge("read")')

        def write():
            accepted = worker.evaluate('bridge("write")')
            return [accepted, page.locator("#profile").input_value() == "sample"]

        yield evaluate, read, write


@pytest.mark.parametrize(
    "setup",
    [
        pytest.param(
            'Object.defineProperty(window, "length", {value: "0"})', id="non-number"
        ),
        pytest.param(
            'Object.defineProperty(window, "length", {get() { throw Error("unavailable"); }})',
            id="throwing-getter",
        ),
        pytest.param(
            'Object.defineProperty(window, "length", {value: 0})', id="replaced-zero"
        ),
        pytest.param(
            'Object.defineProperty(window, "length", {get: () => 0})',
            id="replaced-getter",
        ),
        pytest.param(
            'document.body.append(document.createElement("iframe"))', id="iframe"
        ),
        pytest.param(
            'document.body.append(document.createElement("frame"))', id="frame"
        ),
        pytest.param(
            'document.body.append(document.createElement("object"))', id="object"
        ),
        pytest.param(
            'document.body.append(document.createElement("embed"))', id="embed"
        ),
        pytest.param(
            'document.body.appendChild(document.createElement("div")).attachShadow({mode: "open"})'
            '.append(document.createElement("iframe"))',
            id="shadow-iframe",
        ),
        pytest.param(
            'document.body.appendChild(document.createElement("div")).attachShadow({mode: "open"})'
            '.append(document.createElement("object"))',
            id="shadow-object",
        ),
        pytest.param(
            'document.body.appendChild(document.createElement("div")).attachShadow({mode: "open"})'
            '.append(document.createElement("frame"))',
            id="shadow-frame",
        ),
        pytest.param(
            'document.body.appendChild(document.createElement("div")).attachShadow({mode: "open"})'
            '.append(document.createElement("embed"))',
            id="shadow-embed",
        ),
        pytest.param(
            'const root = document.body.appendChild(document.createElement("div")).attachShadow({mode: "open"});'
            'const nested = root.appendChild(document.createElement("div")).attachShadow({mode: "open"});'
            'const input = nested.appendChild(document.createElement("input")); input.type = "password";'
            "input.hidden = true;",
            id="nested-hidden-password",
        ),
        pytest.param(
            'document.body.appendChild(document.createElement("div")).attachShadow({mode: "open"})'
            '.appendChild(document.createElement("input")).type = "password"',
            id="shadow-password",
        ),
        pytest.param(
            'document.body.appendChild(document.createElement("div")).attachShadow({mode: "closed"})'
            '.appendChild(document.createElement("input")).type = "password"',
            id="closed-standard-host",
        ),
        pytest.param(
            'const outer = document.body.appendChild(document.createElement("div")).attachShadow({mode: "open"});'
            'const inner = outer.appendChild(document.createElement("span")).attachShadow({mode: "closed"});'
            'const input = inner.appendChild(document.createElement("input")); input.type = "password";'
            "input.hidden = true;",
            id="nested-closed-hidden-password",
        ),
        pytest.param(
            'document.body.appendChild(document.createElement("test-box")).attachShadow({mode: "closed"})',
            id="closed-shadow",
        ),
        pytest.param(
            'document.body.append(document.createElement("test-box"))',
            id="opaque-custom-element",
        ),
    ],
)
def test_uncertain_login_context_protects_username(run, setup):
    # Arrange
    evaluate, read, write = run
    evaluate(f"(() => {{ {setup}; }})()")

    # Act
    result = [*read(), *write()]

    # Assert
    assert result == [True, True, False, True]


def test_clear_page_allows_ordinary_username(run):
    # Arrange
    evaluate, read, write = run
    evaluate(
        'document.body.appendChild(document.createElement("test-box")).attachShadow({mode: "open"})'
    )

    evaluate(
        'document.body.appendChild(document.createElement("div")).attachShadow({mode: "closed"})'
    )

    # Act
    result = [*read(), *write()]

    # Assert
    assert result == [False, False, True, False]


def test_fill_rechecks_context_after_reading(run):
    # Arrange
    evaluate, read, write = run
    initial = read()
    evaluate(
        'document.body.appendChild(document.createElement("div")).attachShadow({mode: "open"})'
        '.append(document.createElement("object"))'
    )

    # Act
    result = write()

    # Assert
    assert (initial, result) == ([False, False], [False, True])


def test_fill_rechecks_context_after_focus(run):
    # Arrange
    evaluate, _, write = run
    evaluate(
        'document.querySelector("#profile").addEventListener("focus", () => '
        'document.body.append(document.createElement("object")))'
    )

    # Act
    result = write()

    # Assert
    assert result == [False, True]


def test_fill_rechecks_closed_shadow_after_reading(run):
    # Arrange
    evaluate, read, write = run
    initial = read()
    evaluate(
        'document.body.appendChild(document.createElement("div")).attachShadow({mode: "closed"})'
        '.appendChild(document.createElement("input")).type = "password"'
    )

    # Act
    result = write()

    # Assert
    assert (initial, result) == ([False, False], [False, True])
