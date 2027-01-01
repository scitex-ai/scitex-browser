"""The extension reports the current tab host when a no-ask changes."""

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

    def message(kind):
        return panel.evaluate(
            "([type, tabId]) => chrome.runtime.sendMessage({type, tabId})",
            [kind, tab_id],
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
    grant = message("noask-start")
    first = wait_report("receipts.example")
    tab.goto(next_site)
    moved = wait_report("shop.example.test")
    message("noask-stop")
    ended = wait_report("")

    # Assert
    assert (first, moved, ended) == (
        [{"tabId": tab_id, "host": "receipts.example", "until": grant["until"]}],
        [{"tabId": tab_id, "host": "shop.example.test", "until": grant["until"]}],
        [],
    )
