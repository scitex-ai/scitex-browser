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


def test_a_reveal_choice_changes_the_page_but_keeps_the_snapshot_masked(
    password_page,  # noqa: F811
):
    # Arrange
    tab, open_page, run = password_page
    open_page(PAGE % "secretless")

    # Act
    answer = run("click", "#show")

    # Assert
    assert (
        answer["ok"],
        tab.locator('[name="secretless"]').get_attribute("type"),
        "sample-private" in json.dumps(run("snapshot")),
    ) == (True, "text", False)


LISTEN = """<form>%s</form><script>
  const field = document.querySelector("#field");
  for (const kind of ["input", "change"])
    field.addEventListener(kind, () => { document.title = "heard"; });
</script>"""


@pytest.mark.parametrize(
    "beside",
    [
        "",
        "<iframe srcdoc=x></iframe>",
        "<own-box></own-box>",
        "<input type=password hidden>",
        "<input type=password><input type=password>",
    ],
)
@pytest.mark.parametrize(
    "field, command",
    [
        ("<input id=field>", "fill"),
        ("<select id=field><option>-</option><option>13</option></select>", "fill"),
        ("<input id=field type=checkbox>", "click"),
        ("<input id=field type=radio>", "click"),
    ],
)
def test_the_page_hears_every_entry(password_page, beside, field, command):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(LISTEN % (field + beside))

    # Act
    answer = run(command, "#field", "13")

    # Assert
    assert (answer["ok"], tab.title()) == (True, "heard")


def test_a_button_beside_a_hidden_password_box_is_pressed(password_page):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(
        "<button type=button id=open onclick=\"document.title = 'pressed'\">Open</button>"
        "<input type=password hidden>"
    )

    # Act
    answer = run("click", "#open")

    # Assert
    assert (answer["ok"], tab.title()) == (True, "pressed")


def test_a_listener_cannot_send_the_form_of_a_password_page(password_page):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(
        "<form onsubmit=\"document.title = 'SENT'; return false\">"
        "<input type=password><input id=field></form><script>"
        "field.addEventListener('change', () => field.form.requestSubmit());</script>"
    )

    # Act
    answer = run("fill", "#field", "x")

    # Assert
    assert (answer["ok"], tab.title()) == (False, "")


def test_a_password_shown_by_a_listener_stays_masked(password_page):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(
        "<input id=secretless type=password value=sample-private>"
        "<label><input id=field type=checkbox>Option</label><script>"
        "field.addEventListener('change', () => { secretless.type = 'text'; });</script>"
    )

    # Act
    run("click", "#field")
    snapshot = json.dumps(run("snapshot"))
    written = run("fill", "#secretless", "replacement")["ok"]

    # Assert
    assert ("sample-private" in snapshot, written) == (False, False)


@pytest.mark.parametrize("new", ["input", "p"])
def test_a_password_stays_masked_when_its_box_is_taken_away(password_page, new):  # noqa: F811
    """Typed after the last look, then shown by another element: a new box or plain text."""
    # Arrange
    tab, open_page, run = password_page
    open_page(
        """<meta charset="utf-8"><input id="old" type="password">
        <button id="eye" type="button">o</button><script>
        document.getElementById("eye").onclick = () => {
          const box = document.getElementById("old"), next = document.createElement("%s");
          next.value = next.textContent = box.value;
          box.replaceWith(next);
        };</script>""" % new
    )
    run("snapshot")
    tab.locator("#old").fill("sample-private")
    tab.locator("#eye").click()
    # Act
    snapshot = json.dumps(run("snapshot"))
    # Assert
    assert "sample-private" not in snapshot


@pytest.mark.parametrize(
    "shown",
    [
        "const v = box.value; box.outerHTML = '<input id=other>'; other.value = v;",
        "const v = box.value; form.outerHTML = '<p id=other></p>'; other.textContent = v;",
    ],
)
def test_a_password_typed_since_the_last_look_stays_masked(password_page, shown):  # noqa: F811
    # Arrange: the operator types, and the page draws itself anew
    tab, open_page, run = password_page
    open_page("<form id=form><input id=box type=password></form>")
    run("snapshot")
    tab.locator("#box").press_sequentially("sample-private")
    tab.evaluate("() => {" + shown + "}")

    # Act
    snapshot = json.dumps(run("snapshot"))

    # Assert
    assert "sample-private" not in snapshot


@pytest.mark.parametrize(
    "value, address",
    [
        ("sample-private", "/go?x=sample-private"),
        ("sample private", "/go?x=sample%20private"),
        ("sample private", "/go?x=sample+private"),
        ("sample private", "/go/sample%20private"),
    ],
)
def test_a_link_with_a_password_in_its_address_is_masked(
    password_page,  # noqa: F811
    value,
    address,
):
    # Arrange
    _, open_page, run = password_page
    open_page(f"<input type=password value='{value}'><a href='{address}'>go</a>")

    # Act
    links = [
        element["href"]
        for element in run("snapshot")["elements"]
        if element["tag"] == "a"
    ]

    # Assert
    assert links == ["[HIDDEN]"]


def test_only_the_last_typed_value_survives_a_cleared_password_box(password_page):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(
        '<input id="box" type="password"><button id="remove">Show</button>'
        '<p>sample public words</p><p id="result"></p><script>'
        'document.querySelector("#remove").onclick = () => {'
        '  result.textContent = box.value; box.value = ""; box.remove();'
        '};</script>'
    )
    run("snapshot")
    tab.locator("#box").fill("sample")
    run("snapshot")

    # Act
    tab.locator("#box").press_sequentially("-private")
    tab.locator("#remove").click()
    text = run("snapshot")["text"]

    # Assert
    assert ("sample public words" in text, "sample-private" in text) == (True, False)


@pytest.mark.parametrize(
    "after_typing",
    [
        pytest.param(lambda run: run("snapshot"), id="with-intermediate-snapshots"),
        pytest.param(lambda run: None, id="without-intermediate-snapshots"),
    ],
)
@pytest.mark.parametrize("following", ["Hanako", "s", "********"])
def test_a_password_stays_masked_when_its_box_is_used_again(
    password_page, after_typing, following  # noqa: F811
):
    """As in a form in steps: the same box takes the next field, then all is shown."""
    # Arrange
    tab, open_page, run = password_page
    open_page("<input id=box type=password><p id=shown></p>")
    run("snapshot")
    tab.locator("#box").press_sequentially("sample-private")
    after_typing(run)
    tab.evaluate("() => { window.kept = box.value; box.type = 'text'; box.value = ''; }")
    tab.locator("#box").press_sequentially(following)
    after_typing(run)
    tab.evaluate("() => { shown.textContent = 'Password: ' + window.kept; }")

    # Act
    snapshot = json.dumps(run("snapshot"))

    # Assert
    assert "sample-private" not in snapshot


def test_snapshot_after_replacing_a_password_one_backspace_at_a_time(password_page):  # noqa: F811
    # Arrange
    tab, open_page, run = password_page
    open_page(
        '<input id="box" type="password"><p id="shown"></p><p>sample public words</p>'
    )
    run("snapshot")
    field = tab.locator("#box")
    field.press_sequentially("sample-private")
    tab.evaluate("() => { window.previous = box.value; }")

    # Act
    for _ in "sample-private":
        field.press("Backspace")
    field.press_sequentially("another-value")
    tab.evaluate("() => { shown.textContent = 'Password: ' + window.previous; }")
    result = run("snapshot")

    # Assert
    assert (
        "sample-private" in result["text"],
        "sample public words" in result["text"],
    ) == (False, True)


@pytest.mark.parametrize("attribute", ["href", "xlink:href"])
def test_snapshot_reads_svg_links(password_page, attribute):  # noqa: F811
    # Arrange
    _, open_page, run = password_page
    open_page(
        f'<svg width="200" height="60"><a {attribute}="/next"><text x="5" y="25">Next</text></a></svg>'
    )

    # Act
    result = run("snapshot")

    # Assert
    assert [
        (item["href"], item["text"])
        for item in result["elements"]
        if item["tag"] == "a"
    ] == [("https://receipts.example/next", "Next")]
