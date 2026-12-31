"""The script the driver runs in a page reads no cookie and no storage."""

import pytest

from scitex_browser.agent_browser import _page as page
from scitex_browser.agent_browser._fields import FIELD_RULES, HIDDEN


@pytest.mark.parametrize(
    "api",
    [
        "document.cookie",
        "cookieStore",
        "localStorage",
        "sessionStorage",
        "indexedDB",
        "fetch(",
        "XMLHttpRequest",
        "navigator.credentials",
        "eval(",
        "sendBeacon",
    ],
)
def test_page_script_does_not_touch(api):
    # Arrange
    source = page.PAGE_JS
    # Act
    found = api in source
    # Assert
    assert found is False


def test_expression_carries_the_secret_field_rules():
    # Arrange
    rule = FIELD_RULES["autocomplete"]
    # Act
    expr = page.expression("snapshot")
    # Assert
    assert rule in expr and HIDDEN in expr


def test_expression_quotes_the_selector_as_data():
    # Arrange
    selector = '"); alert(1); ("'
    # Act
    expr = page.expression("resolve", selector)
    # Assert
    assert '\\"); alert(1); (\\"' in expr
