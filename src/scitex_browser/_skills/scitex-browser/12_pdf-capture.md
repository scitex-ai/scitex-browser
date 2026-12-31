---
description: |
  [TOPIC] Pdf Capture
  [DETAILS] Print a URL to PDF in an own headless browser, or press the download button of an open Chrome PDF viewer.
tags: [scitex-browser-pdf-capture]
---

# PDF Capture

Print a web address to a PDF file, or save the PDF that Chrome's built-in
viewer is showing.

## Regular HTML page

```python
from scitex_browser import save_as_pdf_async

path = await save_as_pdf_async("https://example.org/article", "article.pdf")
```

Sync wrapper: `save_as_pdf("https://example.org/article", "article.pdf")`.

The first argument is an address, not a page: the helper opens its own
headless Chromium, so an existing sign-in is not used. For a local file give
`file:///absolute/path.html`. Before printing it closes common consent banners
and removes large fixed overlays. Paper size, background and margins are
keyword arguments. It returns the path written, and raises `RuntimeError` when
the file is missing or smaller than 1 KB.

## Chrome's built-in PDF viewer

Playwright cannot directly "print" a PDF the Chrome plugin is already
displaying. Use the two-step helpers:

```python
from scitex_browser import (
    detect_chrome_pdf_viewer_async,
    click_download_for_chrome_pdf_viewer_async,
)

if await detect_chrome_pdf_viewer_async(page):
    saved = await click_download_for_chrome_pdf_viewer_async(page, "article.pdf")
```

`click_download_*` clicks where the viewer has its download button (95 % of the
width, 3 % of the height), waits up to 120 s for the download and writes it to
the given file. It returns `True` when the file is larger than 1 KB. The folder
must exist.

## MCP entry point

`mcp__scitex__browser_save_as_pdf` wraps `save_as_pdf_async` for
skill/agent invocation. The Python API is the source of truth.
