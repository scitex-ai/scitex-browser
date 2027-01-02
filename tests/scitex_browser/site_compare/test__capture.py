"""Check that site comparison prevents work below its memory floor."""

import pytest

from scitex_browser import compare_site_pages
from scitex_browser.site_compare._capture import _flag_redirect


def test_resource_guard_refuses_before_creating_report(tmp_path):
    # Arrange
    output = tmp_path / "results"
    address = "http://127.0.0.1:1"

    # Act
    message = ""
    try:
        compare_site_pages(
            address, address, ["/"], output, min_free_gb=10**9, max_load=None
        )
    except RuntimeError as error:
        message = str(error)

    # Assert
    assert ("Available memory" in message, output.exists()) == (True, False)


@pytest.mark.parametrize(
    "requested, landed, expected",
    [
        ("http://old.test/sso", "https://old.test/sso", (True, True)),
        ("http://old.test/sso", "http://old.test:9000/sso", (True, True)),
        ("http://old.test/sso", "http://new.test/sso", (True, True)),
        ("http://old.test/sso", "http://old.test:80/sso", (False, False)),
        ("http://old.test/home", "http://old.test/sso", (False, True)),
        ("http://old.test/old", "http://old.test/new", (False, False)),
    ],
)
def test_redirect_compares_complete_origin_and_path(requested, landed, expected):
    # Arrange
    observed = {"cross_origin_redirect": False, "sign_in_redirect": False}

    # Act
    _flag_redirect(requested, landed, observed)

    # Assert
    assert (observed["cross_origin_redirect"], observed["sign_in_redirect"]) == expected
