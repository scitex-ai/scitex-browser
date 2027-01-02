"""Find literal quotations in the printed PDF and mark their line rectangles."""

from unicodedata import east_asian_width

from ._marked_png import _draw_boxes


def normalize_quote(text: str) -> str:
    """Collapse whitespace while preserving case and punctuation.

    A line break inside unspaced Japanese prose is dropped, as in the printed text.
    """
    parts = []
    for line in filter(None, (" ".join(part.split()) for part in text.splitlines())):
        if parts and not _unspaced(parts[-1][-1], line[0]):
            parts.append(" ")
        parts.append(line)
    return "".join(parts)


def _unspaced(*letters):
    return any(east_asian_width(letter) in "WF" for letter in letters)


def _continues(before, after):
    """Recognize vertically adjacent lines in the same column."""
    x0, y0, x1, y1 = before
    left, top, right, bottom = after
    height = max(y1 - y0, bottom - top)
    return min(x1, right) > max(x0, left) and -height / 2 <= top - y1 <= height


def _printed_text(document, flags):
    text = []
    positions = []
    previous = None
    for page in document:
        lines = (
            line
            for block in page.get_text("rawdict", flags=flags, sort=True)["blocks"]
            if block["type"] == 0
            for line in block["lines"]
        )
        for row, line in enumerate(lines):
            characters = [char for span in line["spans"] for char in span["chars"]]
            if not characters:
                continue
            first = characters[0]["c"]
            if previous and (
                previous[0] != page.number or not _continues(previous[1], line["bbox"])
            ):
                # Texts that stand apart are no sentence: no quotation holds a line feed.
                text.append("\n")
                positions.append(None)
            elif text and first and not first.isspace() and not text[-1].isspace():
                # A PDF line break can be inside unspaced Japanese prose.
                if not _unspaced(text[-1], first[0]):
                    text.append(" ")
                    positions.append(None)
            previous = page.number, line["bbox"]
            for char in characters:
                for letter in char["c"]:
                    if letter.isspace():
                        if text and text[-1] not in " \n":
                            text.append(" ")
                            positions.append(None)
                    else:
                        text.append(letter)
                        positions.append((page.number, row, char["bbox"]))
    return "".join(text), positions


def box_quote(pdf_module, source, marked, quote, *, preview_dir=None, footer=()):
    """Save a marked copy after finding exactly one match in the printed text."""
    flags = pdf_module.TEXTFLAGS_RAWDICT & ~(
        pdf_module.TEXT_PRESERVE_IMAGES | pdf_module.TEXT_PRESERVE_LIGATURES
    )
    with pdf_module.open(source) as document:
        text, positions = _printed_text(document, flags)
        start = text.find(quote)
        if start < 0:
            raise ValueError("The quotation was not found in the PDF text.")
        if text.find(quote, start + 1) >= 0:
            raise ValueError("The quotation appears more than once in the PDF.")

        rectangles = {}
        for position in positions[start : start + len(quote)]:
            if position is not None:
                page, line, bounds = position
                key = (page, line)
                rect = pdf_module.Rect(bounds)
                rectangles[key] = rectangles[key] | rect if key in rectangles else rect
        by_page = {}
        for (page_number, _), rect in rectangles.items():
            by_page.setdefault(page_number, []).append(rect)
        locations = []
        for page_number, boxes in by_page.items():
            page = document[page_number]
            location = {"page": page_number + 1, "boxes": [list(box) for box in boxes]}
            if preview_dir is not None:
                preview = (
                    "marked.png"
                    if len(by_page) == 1
                    else f"marked-{page_number + 1}.png"
                )
                _preview(pdf_module, page, boxes, preview_dir / preview, footer)
                location["preview"] = preview
            for rect in boxes:
                annotation = page.add_rect_annot(rect)
                annotation.set_colors(stroke=(0.8, 0.15, 0.1))
                annotation.set_border(width=1)
                annotation.update()
            locations.append(location)
        document.save(marked)
    return locations


def _preview(pdf_module, page, boxes, output, footer):
    from PIL import Image

    scale = 110 / 72
    matrix = pdf_module.Matrix(scale, scale)
    raster = page.get_pixmap(matrix=matrix, alpha=False, annots=False)
    image = Image.frombytes("RGB", (raster.width, raster.height), raster.samples)
    coords = []
    for box in boxes:
        rect = box * page.rotation_matrix * matrix
        coords.append(
            (
                rect.x0 - raster.x,
                rect.y0 - raster.y,
                rect.x1 - raster.x,
                rect.y1 - raster.y,
            )
        )
    _draw_boxes(image, coords, footer).save(output, format="PNG")
