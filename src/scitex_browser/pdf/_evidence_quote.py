"""Find literal quotations in the printed PDF and mark their line rectangles."""

from unicodedata import east_asian_width


def normalize_quote(text: str) -> str:
    """Collapse whitespace while preserving case and punctuation."""
    return " ".join(text.split())


def _printed_text(document, flags):
    text = []
    positions = []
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
            if text and first and not first.isspace() and not text[-1].isspace():
                # A PDF line break can be inside unspaced Japanese prose.
                if not any(
                    east_asian_width(letter) in "WF" for letter in (text[-1], first[0])
                ):
                    text.append(" ")
                    positions.append(None)
            for char in characters:
                for letter in char["c"]:
                    if letter.isspace():
                        if text and text[-1] != " ":
                            text.append(" ")
                            positions.append(None)
                    else:
                        text.append(letter)
                        positions.append((page.number, row, char["bbox"]))
    return "".join(text), positions


def box_quote(pdf_module, source, marked, quote):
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
        for (page_number, _), rect in rectangles.items():
            page = document[page_number]
            annotation = page.add_rect_annot(rect)
            annotation.set_colors(stroke=(0.8, 0.15, 0.1))
            annotation.set_border(width=1)
            annotation.update()
        document.save(marked)
