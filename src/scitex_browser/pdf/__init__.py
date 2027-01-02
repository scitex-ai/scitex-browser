#!/usr/bin/env python3
# SciTeX Browser PDF Utilities
# ----------------------------------------

from ._compare_web_evidence import compare_web_evidence
from ._marked_png import mark_screenshot
from ._save_as_pdf import save_as_pdf, save_as_pdf_async
from ._track_web_evidence import track_web_evidence
from ._web_evidence import save_web_evidence, save_web_evidence_async
from .click_download_for_chrome_pdf_viewer import (
    click_download_for_chrome_pdf_viewer_async,
)
from .detect_chrome_pdf_viewer import detect_chrome_pdf_viewer_async

__all__ = [
    "save_as_pdf",
    "save_as_pdf_async",
    "save_web_evidence",
    "save_web_evidence_async",
    "compare_web_evidence",
    "track_web_evidence",
    "mark_screenshot",
    "detect_chrome_pdf_viewer_async",
    "click_download_for_chrome_pdf_viewer_async",
]

# EOF
