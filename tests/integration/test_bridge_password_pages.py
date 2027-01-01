"""Test ordinary inputs alongside protected fields in a dedicated Chromium."""

import json

import pytest

from .test_bridge_login_context import browser_engine, job_browser  # noqa: F401


@pytest.fixture
def password_page(job_browser):  # noqa: F811
    context, worker, address = job_browser
    tab = context.new_page()

    def open_page(html, path=""):
        url = address + path
        context.route(
            url, lambda route: route.fulfill(content_type="text/html", body=html)
        )
        tab.goto(url)
        worker.evaluate(
            """async (url) => {
                const [tab] = await chrome.tabs.query({url});
                const id = await chrome.tabs.group({tabIds: [tab.id]});
                await chrome.tabGroups.update(id, {title: "SciTeX Agents"});
            }""",
            url,
        )

    def run(cmd, selector="", value=""):
        return worker.evaluate(
            """({cmd, selector, value}) => probe({
                cmd, allowWrite: true, agent: "finance", args: {selector, value},
            })""",
            {"cmd": cmd, "selector": selector, "value": value},
        )

    return tab, open_page, run


def test_registration_fields_are_editable_beside_two_passwords(password_page):
    # Arrange
    tab, open_page, run = password_page
    open_page("""
      <form method="post">
        <input id="name" autocomplete="name">
        <input id="address" autocomplete="street-address">
        <input id="phone" type="tel">
        <input id="email" type="email">
        <select id="region"><option>East</option><option>West</option></select>
        <input id="agree" type="checkbox">
        <input id="first" type="password" value="sample-first">
        <input id="second" type="password" value="sample-second">
      </form>
    """)
    values = {
        "name": "Sample",
        "address": "Example Street",
        "phone": "0000",
        "email": "sample@example.test",
        "region": "West",
    }

    # Act
    filled = [run("fill", "#" + field, value)["ok"] for field, value in values.items()]
    checked = run("click", "#agree")["ok"]
    protected = run("fill", "#first", "replacement")
    snapshot = run("snapshot")
    serialized = json.dumps(snapshot)
    actual = [tab.locator("#" + field).input_value() for field in values]

    # Assert
    assert (
        all(filled),
        actual,
        checked,
        tab.locator("#agree").is_checked(),
        protected["ok"],
        "replacement" in json.dumps(protected),
        "sample-first" in serialized or "sample-second" in serialized,
        snapshot.get("signInRequired", False),
    ) == (
        True,
        list(values.values()),
        True,
        True,
        False,
        False,
        False,
        False,
    )


def test_login_keeps_credentials_protected_and_asks_before_sign_in(password_page):
    # Arrange
    tab, open_page, run = password_page
    open_page(
        """
      <form method="post">
        <input id="user" type="email" value="sample-user@example.test">
        <input id="pw" type="password" value="sample-private">
        <button type="submit" id="sign" onclick="this.dataset.clicked = 'yes'">Sign in</button>
      </form>
      <select id="language"><option>English</option><option>Japanese</option></select>
    """,
        "login",
    )

    # Act
    language = run("fill", "#language", "Japanese")
    user = run("fill", "#user", "replacement")
    password = run("fill", "#pw", "replacement")
    sign_in = run("click", "#sign")
    snapshot = json.dumps(run("snapshot"))

    # Assert
    assert (
        language["ok"],
        tab.locator("#language").input_value(),
        user["ok"],
        password["ok"],
        bool(sign_in.get("pending")),
        tab.locator("#sign").get_attribute("data-clicked"),
        "sample-user" in snapshot or "sample-private" in snapshot,
    ) == (
        True,
        "Japanese",
        False,
        False,
        True,
        None,
        False,
    )


@pytest.mark.parametrize("switch_target, expected", [(False, True), (True, False)])
def test_password_appearing_during_input_protects_the_target(
    password_page, switch_target, expected
):
    # Arrange
    tab, open_page, run = password_page
    reaction = (
        "this.type = 'password'"
        if switch_target
        else "document.querySelector('#late').type = 'password'"
    )
    open_page(f"""
      <input id="first-name" onfocus="{reaction}">
      <input id="late" hidden value="sample-late">
    """)

    # Act
    first = run("fill", "#first-name", "Sample")
    result = run("fill", "#first-name", "Sample")
    snapshot = json.dumps(run("snapshot"))

    # Assert
    assert (
        first["ok"],
        result["ok"],
        tab.locator("#first-name").input_value(),
        "sample-late" in snapshot,
    ) == (
        False,
        expected,
        "Sample" if expected else "",
        False,
    )


@pytest.mark.parametrize(
    "beside", ["", '<input type="password"><input type="password">']
)
@pytest.mark.parametrize("kind", ["checkbox", "radio"])
@pytest.mark.parametrize("words", ["Card payment", "author:read", "Verified only"])
def test_a_choice_is_made_whatever_its_words(password_page, beside, kind, words):
    # Arrange
    tab, open_page, run = password_page
    open_page(f'<label><input id="choice" type="{kind}">{words}</label>{beside}')

    # Act
    result = run("click", "#choice")

    # Assert
    assert (result["ok"], tab.locator("#choice").is_checked()) == (True, True)


def test_background_shared_tab_accepts_ordinary_input(password_page, job_browser):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    context, worker, _ = job_browser
    open_page('<input id="name"><input id="protected" type="password">')
    front = context.new_page()
    front.bring_to_front()

    # Act
    was_active = worker.evaluate(
        "async (url) => (await chrome.tabs.query({url}))[0].active", tab.url
    )
    answer = run("fill", "#name", "Sample Name")
    protected = run("fill", "#protected", "replacement")

    # Assert
    assert (
        was_active,
        answer["ok"],
        tab.locator("#name").input_value(),
        protected["ok"],
        tab.locator("#protected").input_value(),
    ) == (False, True, "Sample Name", False, "")


@pytest.mark.parametrize(
    "path, password_kind, editable",
    [
        ("register", "new-password", True),
        ("login", "current-password", False),
        ("register", "current-password", False),
    ],
)
def test_only_registration_forms_allow_the_account_id(
    password_page, path, password_kind, editable
):
    # Arrange
    tab, open_page, run = password_page
    open_page(
        '<form><label>Shop ID <input id="user" autocomplete="username"></label>'
        f'<input type="password" autocomplete="{password_kind}">'
        f'<input type="password" autocomplete="{password_kind}"></form>',
        path,
    )

    # Act
    answer = run("fill", "#user", "sample-id")

    # Assert
    assert (answer.get("ok"), tab.locator("#user").input_value()) == (
        editable,
        "sample-id" if editable else "",
    )
