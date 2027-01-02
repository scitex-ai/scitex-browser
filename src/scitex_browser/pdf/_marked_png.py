"""Draw evidence boxes on a copy of a raster capture."""

from collections.abc import Iterable
from pathlib import Path
from textwrap import wrap


def _draw_boxes(image, boxes, footer):
    from PIL import Image, ImageDraw

    canvas = image.convert("RGB")
    paint = ImageDraw.Draw(canvas)
    for box in boxes:
        paint.rectangle(box, outline="#b81919", width=2)
    lines = [
        line
        for value in footer
        for line in wrap(value, width=max(1, (canvas.width - 16) // 8))
    ]
    if not lines:
        return canvas
    extended = Image.new(
        "RGB", (canvas.width, canvas.height + 16 * len(lines) + 12), "white"
    )
    extended.paste(canvas, (0, 0))
    paint = ImageDraw.Draw(extended)
    for row, line in enumerate(lines):
        paint.text((8, canvas.height + 6 + 16 * row), line, fill="#333333")
    return extended


def mark_screenshot(
    source: str | Path,
    output: str | Path,
    boxes: Iterable[tuple[float, float, float, float]],
    *,
    footer: Iterable[str] = (),
) -> Path:
    """Draw pixel-coordinate boxes on a new PNG without changing the source.

    The coordinates refer to the supplied image. A screenshot has no text
    layer or PDF coordinates.
    """
    from PIL import Image

    source, output = Path(source), Path(output)
    with Image.open(source, formats=("PNG",)) as image:
        marked = _draw_boxes(image, boxes, footer)
    stream = output.open("xb")
    try:
        with stream:
            marked.save(stream, format="PNG")
    except Exception:
        output.unlink(missing_ok=True)
        raise
    return output
