"""Exercise the shipped Bridge scripts in an isolated world in real Chromium."""

import json
from contextlib import contextmanager
import os
import shutil
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

EXTENSION = Path(__file__).resolve().parents[2] / "src/scitex_browser/bridge/extension"


HOST = "http://127.0.0.1/"


def prepare_extension(extension):
    extension.mkdir()
    for filename in ("page.js", "fields.js", "savepdf.js"):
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
        import { pdfSource } from "./savepdf.js";
        import { FIELD_RULES, sensitiveField } from "./fields.js";
        globalThis.bridge = async (command, selector = "") => {
            const [tab] = await chrome.tabs.query({url: "http://127.0.0.1/*"});
            const send = async (...args) => {
                const [answer] = await chrome.scripting.executeScript({
                    target: {tabId: tab.id}, world: "ISOLATED", func: pageAct,
                    args: [...args, FIELD_RULES],
                });
                return answer.result;
            };
            if (command === "pdf") {
                const [answer] = await chrome.scripting.executeScript({
                    target: {tabId: tab.id}, world: "ISOLATED", func: pdfSource,
                    args: [tab.url, selector],
                });
                return answer.result;
            }
            if (command === "menu") return (await send("click", "#row-menu", "")).ok;
            if (command === "write") return (await send("fill", "#profile", "new")).ok;
            const snapshot = await send("snapshot", "", 100);
            const details = await send("describe", "#profile", "");
            return [snapshot.elements[0].value === "[HIDDEN]",
                    Boolean(sensitiveField(details.field))];
        };
    """)


@pytest.fixture(scope="module")
def browser_engine():
    with sync_playwright() as playwright:
        yield playwright


@pytest.fixture(scope="module")
def chromium(tmp_path_factory, browser_engine):
    directory = tmp_path_factory.mktemp("bridge-chromium")
    extension = directory / "extension"
    prepare_extension(extension)
    override = os.environ.get("SCITEX_BROWSER_AGENT_TEST_CHROME")
    if not override and not Path(browser_engine.chromium.executable_path).is_file():
        pytest.skip("Chromium is not installed")
    with browser_engine.chromium.launch_persistent_context(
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
        worker = (context.service_workers or [context.wait_for_event("serviceworker")])[
            0
        ]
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


def test_browser_row_menu_opens_on_pointerdown(chromium):
    # Arrange
    context, worker = chromium
    with context.new_page() as page:
        page.goto(HOST)
        page.set_content(
            '<button id="row-menu" aria-haspopup="menu" aria-expanded="false">…</button>'
        )
        page.evaluate("""() => {
            const button = document.querySelector("#row-menu");
            button.addEventListener("pointerdown", (event) => {
                event.preventDefault();
                button.setAttribute("aria-expanded", "true");
            });
        }""")

        # Act
        worker.evaluate('bridge("menu")')

        # Assert
        assert page.locator("#row-menu").get_attribute("aria-expanded") == "true"


def test_browser_recognizes_shown_native_pdf(chromium):
    # Arrange
    context, worker = chromium
    with context.new_page() as page:
        page.goto(HOST)
        pdf = page.pdf()
        page.route(
            HOST + "receipt",
            lambda route: route.fulfill(
                status=200,
                content_type="application/pdf",
                body=pdf,
            ),
        )
        page.goto(HOST + "receipt")

        # Act
        source = worker.evaluate('bridge("pdf")')

        # Assert
        assert source == HOST + "receipt"


def test_browser_recognizes_pdf_download_button(chromium):
    # Arrange
    context, worker = chromium
    with context.new_page() as page:
        page.goto(HOST)
        page.set_content(
            '<form action="/receipt.pdf"><button id="download">Download</button></form>'
        )

        # Act
        source = worker.evaluate('bridge("pdf", "#download")')

        # Assert
        assert source == HOST + "receipt.pdf"


@pytest.fixture
def job_browser(tmp_path, browser_engine):
    with launch_job_browser(tmp_path, browser_engine) as browser:
        yield browser


@contextmanager
def launch_job_browser(tmp_path, browser_engine, port=None):
    extension = tmp_path / "bridge"
    shutil.copytree(EXTENSION, extension)
    manifest = extension / "manifest.json"
    settings = json.loads(manifest.read_text())
    settings["host_permissions"] = settings["optional_host_permissions"]
    manifest.write_text(json.dumps(settings))
    if port is not None:
        config = extension / "config.js"
        config.write_text(config.read_text().replace("9344", str(port)))
    with (extension / "background.js").open("a") as file:
        file.write("\nglobalThis.probe = run;\n")
    address = "https://receipts.example/"
    override = os.environ.get("SCITEX_BROWSER_AGENT_TEST_CHROME")
    if not override and not Path(browser_engine.chromium.executable_path).is_file():
        pytest.skip("Chromium is not installed")
    with browser_engine.chromium.launch_persistent_context(
        tmp_path / "profile",
        channel="chromium",
        executable_path=override,
        ignore_default_args=["--disable-popup-blocking"],
        args=[
            f"--disable-extensions-except={extension}",
            f"--load-extension={extension}",
        ],
    ) as context:
        context.route(
            address,
            lambda route: route.fulfill(
                content_type="text/html",
                body="<p>Synthetic receipts</p>",
            ),
        )
        worker = (context.service_workers or [context.wait_for_event("serviceworker")])[
            0
        ]
        yield context, worker, address


def test_browser_job_needs_panel_switch_and_its_own_yes(job_browser):
    # Arrange
    context, worker, address = job_browser
    tab = context.new_page()
    tab.goto(address)
    worker.evaluate(
        """async (url) => {
        const [tab] = await chrome.tabs.query({url});
        const id = await chrome.tabs.group({tabIds: [tab.id]});
        await chrome.tabGroups.update(id, {title: "SciTeX Agents"});
    }""",
        address,
    )

    deadline = worker.evaluate("Date.now() + 60000")

    def send(command):
        return worker.evaluate(
            """({cmd, until}) => probe({
            cmd, agent: "receipt-worker",
            job: {id: "receipt-job", agent: "receipt-worker", task: "Save receipts", until},
            args: {},
        })""",
            {"cmd": command, "until": deadline},
        )

    panel = context.new_page()
    panel.goto(worker.url.rsplit("/", 1)[0] + "/panel.html")

    # Act
    off = send("ask-browser")
    panel.locator("#more").click()
    panel.locator("#jobRequests").click()
    panel.locator('#jobRequests[aria-pressed="true"]').wait_for(
        state="attached", timeout=5000
    )
    pending = send("ask-browser")
    before = send("snapshot")
    panel.locator("#pending button.yes").click(timeout=5000)
    panel.get_by_text("receipt-worker · Save receipts", exact=True).wait_for(
        timeout=5000
    )
    after = send("snapshot")
    task = panel.locator("#work").text_content()
    new_tab = worker.evaluate(
        """url => probe({
        cmd: "new-tab", agent: "receipt-worker", allowWrite: true, args: {url},
    })""",
        address,
    )
    grouped = worker.evaluate(
        """async tabId => {
        const tab = await chrome.tabs.get(tabId);
        const group = await chrome.tabGroups.get(tab.groupId);
        return group.title;
    }""",
        new_tab["tabId"],
    )
    print_request = worker.evaluate(
        """tabId => probe({
            cmd: "print-page", agent: "receipt-worker", allowWrite: true, args: {tabId},
        })""",
        new_tab["tabId"],
    )

    # Assert
    assert (
        off["ok"],
        bool(pending.get("pending")),
        before["ok"],
        after["ok"],
        task,
        grouped,
        bool(print_request.get("pending")),
    ) == (
        False,
        True,
        False,
        True,
        "receipt-worker · Save receipts",
        "SciTeX Agents",
        True,
    )


def test_browser_asks_each_time_before_sending(job_browser):
    # Arrange
    context, worker, address = job_browser
    tab = context.new_page()
    tab.goto(address)
    tab.set_content('<button id="send" onclick="this.dataset.sent = 1">Send</button>')
    worker.evaluate(
        """async (url) => {
        const [tab] = await chrome.tabs.query({url});
        const id = await chrome.tabs.group({tabIds: [tab.id]});
        await chrome.tabGroups.update(id, {title: "SciTeX Agents"});
    }""",
        address,
    )
    panel = context.new_page()
    panel.goto(worker.url.rsplit("/", 1)[0] + "/panel.html")
    click = """() => probe({
        cmd: "click", agent: "finance", allowWrite: true, args: {selector: "#send"},
    })"""

    # Act
    first = worker.evaluate(click)
    before_yes = tab.locator("#send").get_attribute("data-sent")
    panel.locator("#pending button.yes").click(timeout=5000)
    tab.locator('#send[data-sent="1"]').wait_for(timeout=5000)
    second = worker.evaluate(click)

    # Assert
    assert (bool(first.get("pending")), before_yes, bool(second.get("pending"))) == (
        True,
        None,
        True,
    )
