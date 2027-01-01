"""A field that was a password box stays one; changing a field sends nothing."""

import json

import pytest

from .test_bridge_login_context import browser_engine, job_browser  # noqa: F401
from .test_bridge_password_pages import password_page  # noqa: F401

PAGE = """<meta charset="utf-8"><form method="post"
  onsubmit="document.title = 'SENT'; return false">
  <input name="%s" type="password" value="sample-private">
  <label><input id="show" type="checkbox"
    onchange="this.form.elements[0].type = 'text'">表示する</label>
  <input id="keep" type="checkbox" onchange="this.form.requestSubmit()">
  <select id="area" onchange="this.form.requestSubmit()">
    <option value="">-</option><option value="13">東京都</option></select>
</form>"""


@pytest.mark.parametrize("name", ["pass", "pw"])
def test_a_shown_password_is_neither_read_nor_written(password_page, name):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(PAGE % name)
    # Act
    tab.locator("#show").check()
    snapshot = json.dumps(run("snapshot"))
    written = run("fill", f"[name={name}]", "replacement")["ok"]
    # Assert
    assert ("sample-private" in snapshot, written) == (False, False)


def test_a_seen_password_stays_protected_after_the_operator_shows_it(password_page):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(PAGE % "secretless")
    run("snapshot")

    # Act
    tab.locator("#show").check()
    snapshot = json.dumps(run("snapshot"))
    written = run("fill", "[name=secretless]", "replacement")["ok"]

    # Assert
    assert ("sample-private" in snapshot, written) == (False, False)


@pytest.mark.parametrize(
    "command, selector, value", [("click", "#keep", ""), ("fill", "#area", "13")]
)
def test_changing_a_field_does_not_send_the_form(
    password_page,  # noqa: F811
    command,
    selector,
    value,
):
    # Arrange
    tab, open_page, run = password_page
    open_page(PAGE % "pass")
    # Act
    answer = run(command, selector, value)
    # Assert
    assert (answer["ok"], tab.title()) == (False, "")


@pytest.mark.parametrize(
    "value, expected",
    [("13", (True, "13")), ("東京都", (True, "13")), ("x", (False, ""))],
)
def test_a_choice_is_found_by_value_or_text_or_refused(
    password_page,  # noqa: F811
    value,
    expected,
):
    # Arrange
    tab, open_page, run = password_page
    open_page(
        '<meta charset="utf-8"><input type="password"><select id="area">'
        '<option value="">-</option><option value="13">東京都</option></select>'
    )
    # Act
    answer = run("fill", "#area", value)
    # Assert
    assert (answer["ok"], tab.locator("#area").input_value()) == expected


def test_agent_cannot_press_the_password_reveal_choice(password_page):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(PAGE % "secretless")

    # Act
    answer = run("click", "#show")

    # Assert
    assert (answer["ok"], tab.locator("#show").is_checked()) == (False, False)


@pytest.mark.parametrize(
    "command, selector, value", [("click", "#choice", ""), ("fill", "#region", "13")]
)
def test_native_choices_leave_form_handlers_for_the_operator(
    password_page,  # noqa: F811
    command,
    selector,
    value,
):
    # Arrange
    tab, open_page, run = password_page
    open_page("""
      <form><input type="checkbox" id="choice">
      <select id="region"><option value="">-</option><option value="13">Tokyo</option></select>
      </form>
      <script>
        document.querySelector('form').addEventListener('change', () => { document.title = 'Changed'; });
      </script>
    """)

    # Act
    answer = run(command, selector, value)

    # Assert
    assert (answer["ok"], tab.title()) == (True, "")
