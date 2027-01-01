"""Exercise protected actions against synthetic pages in Chromium."""

import pytest

from .test_bridge_login_context import browser_engine, job_browser  # noqa: F401


@pytest.fixture
def shared_page(job_browser):  # noqa: F811
    context, worker, address = job_browser
    tab = context.new_page()
    tab.goto(address)
    tab_id = worker.evaluate(
        """async (url) => {
            const [tab] = await chrome.tabs.query({url});
            const groupId = await chrome.tabs.group({tabIds: [tab.id]});
            await chrome.tabGroups.update(groupId, {title: "SciTeX Agents"});
            return tab.id;
        }""",
        address,
    )

    def state(hosts, offset=60_000):
        worker.evaluate(
            """async ({hosts, offset}) => {
                const [group] = await chrome.tabGroups.query({title: "SciTeX Agents"});
                const {pairedAt} = await chrome.storage.local.get({pairedAt: null});
                await chrome.storage.session.set({
                    groupDelegation: {groupId: group.id, hosts, until: Date.now() + offset, pairedAt},
                });
            }""",
            {"hosts": hosts, "offset": offset},
        )

    def run(cmd, **args):
        return worker.evaluate(
            """({cmd, args, tabId}) => probe({
                cmd, args: {tabId, ...args}, allowWrite: true, agent: "test-agent"
            })""",
            {"cmd": cmd, "tabId": tab_id, "args": args},
        )

    return context, worker, tab, tab_id, state, run


MERCHANT = "www.amazon.co.jp"
CAPS_REQUIRED = "購入の上限が未設定です。拡張機能の画面で決めてください"


@pytest.mark.parametrize(
    ("caps", "label", "total", "allowed", "error"),
    [
        (None, "Place your order", 3980, False, CAPS_REQUIRED),
        (None, "Pay now", 3980, False, CAPS_REQUIRED),
        (None, "購入する", 3980, False, CAPS_REQUIRED),
        (["5000", 10000, MERCHANT], "Place your order", 3980, False, CAPS_REQUIRED),
        ([5000, 10000], "Place your order", 3980, False, CAPS_REQUIRED),
        ([None, None, MERCHANT], "Place your order", 3980, False, CAPS_REQUIRED),
        ([5000, 10000, MERCHANT], "Place your order", 3980, True, ""),
        ([5000, 10000, MERCHANT], "Place your order", 5001, False, "per-order cap"),
    ],
    ids=[
        "unset-order",
        "unset-payment",
        "unset-purchase",
        "corrupt",
        "amount-only",
        "store-only",
        "within-limits",
        "over-limit",
    ],
)
def test_purchase_settings_in_chromium(shared_page, caps, label, total, allowed, error):
    # Arrange
    context, worker, tab, _, state, run = shared_page
    address = f"https://{MERCHANT}/synthetic-review"
    context.route(
        f"https://{MERCHANT}/**",
        lambda route: route.fulfill(
            content_type="text/html; charset=utf-8",
            body=f"""
                <p>注文合計 {total} 円</p>
                <div data-testid="line-item">
                  <span data-testid="item-title">Synthetic item</span>
                  <span class="quantity-display">1</span>
                </div>
                <p data-testid="address-text">Synthetic address</p>
                <form action="/synthetic-order"
                      onsubmit="event.preventDefault(); window.ordered++">
                  <button id="order">{label}</button>
                </form>
                <script>window.ordered = 0</script>
            """,
        ),
    )
    tab.goto(address)
    worker.evaluate("(caps) => chrome.storage.local.set({purchaseCaps: caps})", caps)
    state([MERCHANT])

    # Act
    result = run("click", selector="#order")
    ledger = worker.evaluate("() => chrome.storage.local.get({purchaseLedger: []})")
    seen = tab.evaluate("window.ordered")
    message = result.get("error", "")

    # Assert
    assert (
        result["ok"],
        result.get("pending"),
        seen,
        len(ledger["purchaseLedger"]),
        bool(result["audit"].get("order")),
        error in message,
    ) == (allowed, None, int(allowed), int(allowed), allowed, True)


def test_protected_sites_need_selection_on_agent_tabs(shared_page):
    # Arrange
    context, worker, tab, tab_id, state, run = shared_page
    mail = "https://mail.example.test/"
    redirect = "https://ordinary.example.test/redirect"
    context.route(mail, lambda route: route.fulfill(body="<p>Synthetic mail</p>"))
    context.route(
        redirect,
        lambda route: route.fulfill(
            content_type="text/html",
            body=f"<script>location.replace({mail!r})</script>",
        ),
    )

    # Act
    denied = run("new-tab", url=mail)
    redirected = run("new-tab", url=redirect)
    denied_read = run("snapshot", tabId=redirected.get("tabId"))
    tab.goto(mail)
    worker.evaluate(
        """async (tabId) => {
            const {groupId} = await chrome.tabs.get(tabId);
            await chrome.tabs.ungroup(tabId);
            await chrome.tabs.group({tabIds: [tabId], groupId});
        }""",
        tab_id,
    )
    owner_read = run("snapshot")
    state(["mail.example.test"])
    allowed = run("new-tab", url=mail)
    selected_read = run("snapshot", tabId=allowed.get("tabId"))
    state(["mail.example.test"], -1)
    expired_read = run("snapshot", tabId=allowed.get("tabId"))

    # Assert
    assert [
        item["ok"]
        for item in (
            denied,
            redirected,
            denied_read,
            owner_read,
            allowed,
            selected_read,
            expired_read,
        )
    ] == [False, False, False, True, True, True, False]


def test_delegated_send_can_use_a_page_handler(shared_page):
    # Arrange
    _, _, tab, _, state, run = shared_page
    tab.set_content("""
        <button id="send" onclick="window.sent = true">送信</button>
        <script>window.sent = false</script>
    """)
    state(["receipts.example"])

    # Act
    result = run("click", selector="#send")

    # Assert
    assert (result["ok"], result.get("pending"), tab.evaluate("window.sent")) == (
        True,
        None,
        True,
    )


def test_delegation_does_not_allow_card_or_pin_entry(shared_page):
    # Arrange
    _, _, tab, _, state, run = shared_page
    tab.set_content("""
        <input id="card" autocomplete="cc-number">
        <input id="pin" name="pin" aria-label="PIN">
    """)
    state(["receipts.example"])

    # Act
    card = run("fill", selector="#card", value="1111")
    pin = run("fill", selector="#pin", value="0000")

    # Assert
    assert (
        card["ok"],
        pin["ok"],
        tab.locator("#card").input_value(),
        tab.locator("#pin").input_value(),
    ) == (False, False, "", "")


def test_operator_opened_tabs_stay_outside_the_agents_group(shared_page):
    # Arrange
    context, worker, tab, tab_id, _, run = shared_page
    personal_url = "https://personal.example.test/"
    agent_url = "https://ordinary.example.test/"
    context.route(personal_url, lambda route: route.fulfill(body="Operator's page"))
    context.route(agent_url, lambda route: route.fulfill(body="Agent's page"))
    tab.set_content(
        f'<a id="personal" href="{personal_url}" target="_blank" rel="opener">Open tab</a>'
    )

    # Act
    tab.bring_to_front()
    with tab.expect_popup() as personal:
        tab.locator("#personal").click()
    personal.value.wait_for_load_state()
    private_new_tab = worker.evaluate(
        """async (openerTabId) => (await chrome.tabs.create({
            openerTabId, active: true, url: "chrome://newtab/"
        })).id""",
        tab_id,
    )
    agent = run("new-tab", url=agent_url)
    shared = run("list")
    groups = worker.evaluate(
        """async ({personalUrl, newTab}) => {
            const [personal] = await chrome.tabs.query({url: personalUrl});
            return [personal?.groupId, (await chrome.tabs.get(newTab)).groupId];
        }""",
        {"personalUrl": personal_url, "newTab": private_new_tab},
    )

    # Assert
    assert (groups, {item["tabId"] for item in shared["tabs"]}) == (
        [-1, -1],
        {tab_id, agent["tabId"]},
    )


@pytest.mark.parametrize("command", ["open", "click"], ids=["redirect", "link"])
def test_protected_navigation_needs_selection_on_operator_tabs(shared_page, command):
    # Arrange
    context, _, tab, tab_id, state, run = shared_page
    mail = "https://mail.example.test/"
    redirect = "https://ordinary.example.test/redirect"
    context.route(
        mail,
        lambda route: route.fulfill(
            body="<title>Synthetic mailbox</title><p>Example message</p>"
        ),
    )
    context.route(
        redirect,
        lambda route: route.fulfill(
            content_type="text/html",
            body=f"<script>location.replace({mail!r})</script>",
        ),
    )
    tab.set_content(f'<a id="mail" href="{mail}">Inbox</a>')
    args = {"open": {"url": redirect}, "click": {"selector": "#mail"}}

    # Act
    navigation = run(command, **args[command])
    read = run("snapshot")
    listing = next(item for item in run("list")["tabs"] if item["tabId"] == tab_id)
    state(["mail.example.test"])
    selected = run("snapshot")

    # Assert
    assert (
        tab.url,
        navigation["ok"],
        "title" in navigation,
        read["ok"],
        listing["title"],
        selected["ok"],
    ) == (
        mail,
        False,
        False,
        False,
        "",
        True,
    )


def test_operator_can_add_a_blank_tab_to_the_group(shared_page):
    # Arrange
    context, worker, _, tab_id, _, run = shared_page
    destination = "https://ordinary.example.test/"
    context.route(
        destination, lambda route: route.fulfill(body="<p>Synthetic page</p>")
    )

    # Act
    with context.expect_page() as fresh_tab:
        included = worker.evaluate(
            """async (tabId) => {
                const {groupId, windowId} = await chrome.tabs.get(tabId);
                const fresh = await chrome.tabs.create({windowId, active: true, url: "about:blank"});
                await chrome.tabs.group({groupId, tabIds: [fresh.id]});
                return fresh.id;
            }""",
            tab_id,
        )
    fresh_tab.value.goto(destination)
    read = run("snapshot", tabId=included)

    # Assert
    assert (read["ok"], read.get("url")) == (True, destination)
