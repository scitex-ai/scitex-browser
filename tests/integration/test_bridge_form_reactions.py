"""Exercise registration form reactions on synthetic pages in Chromium."""

import json
import os
from pathlib import Path

import pytest

from .test_bridge_login_context import browser_engine, job_browser  # noqa: F401
from .test_bridge_password_pages import password_page  # noqa: F401


@pytest.mark.parametrize("beside", ["", "<input type=password>"])
def test_select_populates_city_choices(password_page, beside):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(
        """<meta charset="utf-8">
        <select id="area" onchange="city.add(new Option('千代田'))">
        <option value="">-</option><option value="13">東京都</option></select>
        <select id="city"></select>"""
        + beside
    )

    # Act
    answer = run("fill", "#area", "東京都")

    # Assert
    assert (answer["ok"], tab.locator("#city option").all_text_contents()) == (
        True,
        ["千代田"],
    )


def test_terms_checkbox_enables_continue(password_page):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(
        '<input type="password"><input id="terms" type="checkbox" '
        'onchange="advance.disabled = !this.checked"><button id="advance" disabled>Continue</button>'
    )

    # Act
    answer = run("click", "#terms")

    # Assert
    assert (answer["ok"], tab.locator("#advance").is_enabled()) == (True, True)


@pytest.mark.parametrize(
    "code",
    [
        "this.form.submit()",
        "this.form.requestSubmit()",
        "setTimeout(() => this.form.submit(), 35)",
        "this.form.querySelector('button').click()",
    ],
)
def test_form_sending_is_held_and_reported(password_page, code):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    tab.route("**/sent*", lambda route: route.fulfill(body="sent"))
    open_page(
        '<iframe name="receipt" srcdoc="ready"></iframe><form target="receipt" action="/sent">'
        '<input type="password"><button type="submit">Send</button>'
        f'<select id="option" onchange="{code}"><option>-</option><option>Yes</option></select></form>'
        "<script>window.originalSubmit = HTMLFormElement.prototype.submit;</script>"
    )

    # Act
    answer = run("fill", "#option", "Yes")

    # Assert
    assert (
        answer["ok"],
        "operator must press" in answer.get("error", ""),
        tab.frame_locator('iframe[name="receipt"]').locator("body").inner_text(),
        tab.evaluate("originalSubmit === HTMLFormElement.prototype.submit"),
    ) == (False, True, "ready", True)


def test_onchange_filter_sends_on_an_ordinary_page_with_an_iframe(password_page):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    tab.route(
        "**/filtered*",
        lambda route: route.fulfill(content_type="text/html", body="filtered"),
    )
    open_page(
        '<iframe name="results"></iframe><form target="results" action="/filtered">'
        '<select id="filter" name="category" onchange="this.form.submit()">'
        "<option>-</option><option>Books</option></select></form>"
    )

    # Act
    answer = run("fill", "#filter", "Books")

    # Assert
    assert (
        answer["ok"],
        tab.frame_locator('iframe[name="results"]').locator("body").inner_text(),
    ) == (True, "filtered")


@pytest.mark.parametrize(
    "replacement",
    [
        '<input id="original" value="New">',
        '<input name="signup-key" value="New">',
        '<input id="replacement" value="sample-private">',
    ],
)
def test_replaced_password_field_stays_masked(password_page, replacement):  # noqa: F811
    # Arrange
    _, open_page, run = password_page
    open_page(
        '<input id="original" name="signup-key" type="password" value="sample-private">'
        '<input type="checkbox" id="reveal"><script>'
        f"reveal.onchange = () => {{ original.outerHTML = {json.dumps(replacement)}; }};"
        "</script>"
    )

    # Act
    run("click", "#reveal")
    fields = run("snapshot")["elements"]

    # Assert
    assert [element["value"] for element in fields if element["sel"] != "#reveal"] == [
        "[HIDDEN]"
    ]


@pytest.mark.parametrize("secret", ["sample-private", "a.b"])
def test_password_text_is_masked_without_erasing_ordinary_words(password_page, secret):  # noqa: F811
    # Arrange
    _, open_page, run = password_page
    open_page(
        "<p>Ordinary words and an a.b.c example.</p>"
        f'<input type="password" id="original" value="{secret}">'
        '<input type="checkbox" id="reveal"><p id="copy"></p><script>'
        'reveal.onchange = () => { copy.textContent = "Password: " + original.value; };'
        "</script>"
    )

    # Act
    run("click", "#reveal")
    text = run("snapshot")["text"]

    # Assert
    assert [line for line in text.splitlines() if line] == [
        "Ordinary words and an a.b.c example.",
        "Password: [HIDDEN]",
    ]


@pytest.mark.parametrize(
    "handler, expected",
    [
        ("this.value = ''", (False, "the page did not retain the requested value")),
        (
            "setTimeout(() => { this.value = ''; }, 400)",
            (False, "the page did not retain the requested value"),
        ),
        ("this.value = '１２３-４'", (True, "the page reformatted the entered value")),
    ],
)
def test_readback_reports_a_reset_or_a_reformatted_value(
    password_page,  # noqa: F811
    handler,
    expected,
):
    # Arrange
    _, open_page, run = password_page
    open_page(
        f'<meta charset="utf-8"><input type="password"><input id="field" onchange="{handler}">'
    )

    # Act
    answer = run("fill", "#field", "1234")

    # Assert
    assert (answer["ok"], answer.get("note") or answer.get("error")) == expected


@pytest.fixture
def react_scripts():
    """Use an installed React 19 build. Tests never fetch a CDN dependency."""
    installed = os.environ.get("SCITEX_BROWSER_TEST_REACT_MODULES")
    if not installed:
        pytest.skip(
            "set SCITEX_BROWSER_TEST_REACT_MODULES to installed React 19 node_modules"
        )
    root = Path(installed)
    modules = {
        "react": "react/cjs/react.production.js",
        "react-dom": "react-dom/cjs/react-dom.production.js",
        "scheduler": "scheduler/cjs/scheduler.production.js",
        "react-dom/client": "react-dom/cjs/react-dom-client.production.js",
    }
    scripts = [
        "<script>const modules = {}; const require = name => modules[name];</script>"
    ]
    for name, path in modules.items():
        code = (root / path).read_text()
        scripts.append(
            f"<script>modules[{json.dumps(name)}] = {{}};"
            f"((exports) => {{\n{code}\n}})(modules[{json.dumps(name)}]);</script>"
        )
    return "".join(scripts)


def test_react_state_updates_for_a_registration_field(password_page, react_scripts):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(
        '<input type="password"><div id="root"></div>'
        + react_scripts
        + """
        <script>
        const { createElement: h, useState } = require('react');
        function Form() {
          const [name, setName] = useState('');
          return h('form', null,
            h('input', {id: 'full-name', value: name, onChange: e => setName(e.target.value)}),
            h('output', {id: 'state'}, name));
        }
        require('react-dom/client').createRoot(document.getElementById('root')).render(h(Form));
        </script>
        """
    )
    tab.locator("#full-name").wait_for(timeout=5000)

    # Act
    answer = run("fill", "#full-name", "Sample Customer")

    # Assert
    assert (answer["ok"], tab.locator("#state").inner_text()) == (
        True,
        "Sample Customer",
    )
