"""Exercise the shipped Bridge scripts in an isolated world in real Chromium."""

import base64
import json
import os
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

EXTENSION = Path(__file__).resolve().parents[2] / "src/scitex_browser/bridge/extension"


def module_url(source):
    return "data:text/javascript;base64," + base64.b64encode(source.encode()).decode()


@pytest.fixture(scope="module")
def chromium():
    with sync_playwright() as playwright:
        override = os.environ.get("SCITEX_BROWSER_AGENT_TEST_CHROME")
        if not override and not Path(playwright.chromium.executable_path).is_file():
            pytest.skip("Chromium is not installed")
        with playwright.chromium.launch(executable_path=override) as browser:
            yield browser


@pytest.fixture
def run(chromium):
    with chromium.new_page() as page:
        page.set_content('<input id="profile" name="username" value="sample">')
        cdp = page.context.new_cdp_session(page)
        frame_id = cdp.send("Page.getFrameTree")["frameTree"]["frame"]["id"]
        world = cdp.send("Page.createIsolatedWorld", {"frameId": frame_id})

        def evaluate(expression):
            result = cdp.send(
                "Runtime.evaluate",
                {
                    "expression": expression,
                    "contextId": world["executionContextId"],
                    "awaitPromise": True,
                    "returnByValue": True,
                },
            )
            if "exceptionDetails" in result:
                raise RuntimeError(
                    result["exceptionDetails"]["exception"]["description"]
                )
            return result["result"].get("value")

        page_url = module_url((EXTENSION / "page.js").read_text())
        fields_source = (EXTENSION / "fields.js").read_text()
        fields_url = module_url(fields_source.replace("./page.js", page_url))
        evaluate(
            f"""(async () => {{
                const {{pageAct}} = await import({json.dumps(page_url)});
                const {{FIELD_RULES, sensitiveField}} = await import(
                    {json.dumps(fields_url)}
                );
                globalThis.read = () => {{
                    const snapshot = pageAct("snapshot", "", 100, FIELD_RULES);
                    const details = pageAct("describe", "#profile", "", FIELD_RULES);
                    return [snapshot.elements[0].value === "[HIDDEN]",
                            Boolean(sensitiveField(details.field))];
                }};
                globalThis.write = () => {{
                    const result = pageAct("fill", "#profile", "new", FIELD_RULES);
                    return [result.ok, document.querySelector("#profile").value === "sample"];
                }};
            }})()"""
        )
        yield evaluate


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
    run(f"(() => {{ {setup}; }})()")

    # Act
    result = run("[...read(), ...write()]")

    # Assert
    assert result == [True, True, False, True]


def test_clear_page_allows_ordinary_username(run):
    # Arrange
    run(
        'document.body.appendChild(document.createElement("test-box")).attachShadow({mode: "open"})'
    )

    # Act
    result = run("[...read(), ...write()]")

    # Assert
    assert result == [False, False, True, False]


def test_fill_rechecks_context_after_reading(run):
    # Arrange
    initial = run("read()")
    run(
        'document.body.appendChild(document.createElement("div")).attachShadow({mode: "open"})'
        '.append(document.createElement("object"))'
    )

    # Act
    result = run("write()")

    # Assert
    assert (initial, result) == ([False, False], [False, True])


def test_fill_rechecks_context_after_focus(run):
    # Arrange
    run(
        'document.querySelector("#profile").addEventListener("focus", () => '
        'document.body.append(document.createElement("object")))'
    )

    # Act
    result = run("write()")

    # Assert
    assert result == [False, True]
