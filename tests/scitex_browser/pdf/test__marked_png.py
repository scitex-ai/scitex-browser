"""Box an image from a browser capture while preserving the original PNG."""

from PIL import Image

from scitex_browser.pdf import mark_screenshot


def test_mark_screenshot_writes_boxes_only_on_the_copy(tmp_path):
    # Arrange
    source, output = tmp_path / "capture.png", tmp_path / "marked.png"
    Image.new("RGB", (180, 90), "white").save(source)
    original = source.read_bytes()

    # Act
    mark_screenshot(source, output, [(20, 20, 70, 40)], footer=("capture time",))

    # Assert
    with Image.open(output) as marked:
        assert (source.read_bytes(), marked.getpixel((20, 20)), marked.height > 90) == (
            original,
            (184, 25, 25),
            True,
        )
