"""Check that site comparison prevents work below its memory floor."""

from scitex_browser import compare_site_pages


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
