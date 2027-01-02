"""Locate printable PDF lines and render the changed pages in memory."""

from base64 import b64encode
from collections import defaultdict


def printed_lines(document, pdf_module):
    flags = pdf_module.TEXTFLAGS_DICT & ~pdf_module.TEXT_PRESERVE_IMAGES
    lines, locations = [], []
    for page in document:
        for block in page.get_text("dict", flags=flags, sort=True)["blocks"]:
            for line in block.get("lines", ()):
                text = " ".join("".join(span["text"] for span in line["spans"]).split())
                if text:
                    lines.append(text)
                    locations.append((page.number, line["bbox"]))
    if not lines:
        raise ValueError("A source PDF has no selectable text to compare.")
    return lines, locations


def marked_pages(document, locations, ranges, color):
    pages = defaultdict(list)
    for start, end in ranges:
        if start == end:
            page_number, _ = locations[min(start, len(locations) - 1)]
            pages[page_number]
        for number, bounds in locations[start:end]:
            pages[number].append(bounds)
    previews = []
    for number, boxes in sorted(pages.items()):
        page = document[number]
        for bounds in boxes:
            page.draw_rect(bounds, color=color, width=1.5)
        scale = min(1.5, 1800 / max(page.rect.width, page.rect.height))
        png = page.get_pixmap(dpi=round(72 * scale), alpha=False).tobytes("png")
        previews.append((number + 1, b64encode(png).decode("ascii")))
    return previews
