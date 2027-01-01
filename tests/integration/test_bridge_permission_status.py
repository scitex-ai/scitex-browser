"""Check site delegation through the real extension in Chromium."""

from .test_bridge_login_context import browser_engine, job_browser  # noqa: F401


def test_panel_permission_reports_grant_navigation_and_end(job_browser):  # noqa: F811
    # Arrange
    context, worker, address = job_browser
    next_site = "https://shop.example.test/"
    context.route(next_site, lambda route: route.fulfill(body="Synthetic shop"))
    tab = context.new_page()
    tab.goto(address)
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
            globalThis.reports = [];
            globalThis.WebSocket = class {
                static OPEN = 1;
                readyState = 1;
                constructor() {
                    queueMicrotask(() => this.onmessage({data: '{"type":"welcome"}'}));
                }
                send(raw) {
                    const msg = JSON.parse(raw);
                    if (msg.type === "no-asks") reports.push(msg.noAsks);
                }
            };
        }"""
    )
    panel = context.new_page()
    panel.goto(worker.url.rsplit("/", 1)[0] + "/panel.html")

    def message(kind, **fields):
        return panel.evaluate(
            "(payload) => chrome.runtime.sendMessage(payload)",
            {"type": kind, **fields},
        )

    def wait_report(host):
        return worker.evaluate(
            """async (host) => {
                for (let i = 0; i < 100; i++) {
                    const latest = reports.at(-1);
                    if (latest && (host ? latest[0]?.host === host : !latest.length)) return latest;
                    await new Promise(resolve => setTimeout(resolve, 25));
                }
                return null;
            }""",
            host,
        )

    # Act
    message("pair")
    wait_report("")
    grant = message("delegate-start", hosts=["receipts.example"])
    first = wait_report("receipts.example")
    tab.goto(next_site)
    moved = wait_report("")
    message("delegate-update", host="shop.example.test", enabled=True)
    added = wait_report("shop.example.test")
    tab.goto(address)
    returned = wait_report("receipts.example")
    message("delegate-stop")
    ended = wait_report("")

    # Assert
    original = first and first[0].get("until") == grant["until"]
    assert (
        original,
        moved,
        added and added[0]["until"],
        returned and returned[0]["tabId"],
        ended,
    ) == (
        True,
        [],
        grant["until"],
        tab_id,
        [],
    )


def test_agent_can_close_its_new_tab_but_not_the_operator_tab(job_browser):  # noqa: F811
    # Arrange
    context, worker, address = job_browser
    operator = context.new_page()
    operator.goto(address)
    detail = address + "orders/123"
    context.route(detail, lambda route: route.fulfill(body="Synthetic order detail"))
    operator_id = worker.evaluate(
        """async (url) => {
            const [tab] = await chrome.tabs.query({url});
            const id = await chrome.tabs.group({tabIds: [tab.id]});
            await chrome.tabGroups.update(id, {title: "SciTeX Agents"});
            return tab.id;
        }""",
        address,
    )

    # Act
    result = worker.evaluate(
        """async ({detail, original}) => {
            const run = (cmd, args) => probe({cmd, args, allowWrite: true, agent: "receipt-worker"});
            const opened = await run("new-tab", {url: detail});
            const denied = await run("close-tab", {tabId: original});
            const closed = await run("close-tab", {tabId: opened.tabId});
            return [opened.ok, opened.pending ?? null, denied.ok, closed.ok];
        }""",
        {"detail": detail, "original": operator_id},
    )

    # Assert
    assert (result, operator.is_closed()) == ([True, None, False, True], False)


def test_capture_permission_never_allows_non_https_targets(job_browser):  # noqa: F811
    # Arrange
    context, worker, _ = job_browser
    address = "http://insecure.example/"
    context.route(
        address, lambda route: route.fulfill(body="<button id=b>Personal page</button>")
    )
    tab = context.new_page()
    tab.goto(address)
    tab_id = worker.evaluate(
        """async (url) => {
            const [tab] = await chrome.tabs.query({url});
            const group = await chrome.tabs.group({tabIds: [tab.id]});
            await chrome.tabGroups.update(group, {title: "SciTeX Agents"});
            return tab.id;
        }""",
        address,
    )

    # Act
    result = worker.evaluate(
        """async (tabId) => {
            const grant = await chrome.permissions.contains({origins: ["<all_urls>"]});
            const commands = ["snapshot", "click", "capture-page"];
            const results = await Promise.all(commands.map((cmd) =>
                probe({cmd, agent: "receipt-worker", allowWrite: true, args: {tabId, selector: "#b"}})));
            return [grant, results.map((r) => r.ok)];
        }""",
        tab_id,
    )

    # Assert
    assert result == [True, [False, False, False]]


def test_receipt_click_reports_chrome_blocking_a_popup(job_browser):  # noqa: F811
    # Arrange
    context, worker, address = job_browser
    tab = context.new_page()
    tab.goto(address)
    tab.set_content("""
        <iframe id="isolated" sandbox="allow-same-origin"></iframe>
        <button id="button" onclick="window.open('/receipt.pdf', '_blank')">Download receipt</button>
    """)
    tab.evaluate("""() => {
        const child = document.querySelector("#isolated").contentWindow;
        window.open = child.open.bind(child);
    }""")
    tab_id = worker.evaluate(
        """async (url) => {
            const [tab] = await chrome.tabs.query({url});
            const group = await chrome.tabs.group({tabIds: [tab.id]});
            await chrome.tabGroups.update(group, {title: "SciTeX Agents"});
            return tab.id;
        }""",
        address,
    )

    # Act
    result = worker.evaluate(
        """(tabId) => probe({
            cmd: "click", agent: "receipt-worker", allowWrite: true, args: {tabId, selector: "#button"}
        })""",
        tab_id,
    )

    # Assert
    assert (result["ok"], result.get("popupBlocked"), result.get("file")) == (
        False,
        True,
        None,
    )


def test_select_hover_keyboard_and_scroll_use_the_shared_page(job_browser):  # noqa: F811
    # Arrange
    context, worker, address = job_browser
    tab = context.new_page()
    tab.goto(address)
    tab.set_content("""
        <style>body{height:2500px}</style>
        <button id="row">Menu</button>
        <select id="city"><option value="1">East</option><option value="2">West</option></select>
        <script>
          row.addEventListener("mouseenter", () => row.dataset.menu="open");
          document.addEventListener("keydown", e => document.body.dataset.key=e.key);
        </script>
    """)
    tab_id = worker.evaluate(
        """async (url) => {
            const [tab] = await chrome.tabs.query({url});
            const group = await chrome.tabs.group({tabIds: [tab.id]});
            await chrome.tabGroups.update(group, {title: "SciTeX Agents"});
            return tab.id;
        }""",
        address,
    )

    # Act
    result = worker.evaluate(
        """async (tabId) => {
            const run = (cmd, args) => probe({
                cmd, agent: "receipt-worker", allowWrite: true, args: {tabId, ...args}
            });
            const calls = [
                await run("hover", {selector: "#row"}),
                await run("fill", {selector: "#city", value: "West"}),
                await run("key", {value: "Escape"}),
                await run("scroll", {value: 600}),
            ];
            return calls.map((item) => item.ok);
        }""",
        tab_id,
    )

    # Assert
    assert (
        result,
        tab.evaluate("""() => [
        row.dataset.menu, city.value, document.body.dataset.key, scrollY
    ]"""),
    ) == ([True] * 4, ["open", "2", "Escape", 600])
