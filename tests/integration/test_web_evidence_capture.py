"""Exercise the evidence bundle using a local article and real Chromium."""

import hashlib
import json
import os
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import pytest
from playwright.sync_api import sync_playwright

from scitex_browser.pdf import save_web_evidence

pytest.importorskip("pymupdf")


class _ArticleHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/start?from=fixture":
            self.send_response(302)
            self.send_header("Location", "/article?example=fixture")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(
            b"<h1>Synthetic article</h1><p>A single quotation.</p>"
            b"<p>Repeated words. Repeated words.</p>"
        )


@pytest.fixture
def article():
    executable = os.environ.get("SCITEX_BROWSER_AGENT_TEST_CHROME")
    if not executable:
        with sync_playwright() as engine:
            if not Path(engine.chromium.executable_path).is_file():
                pytest.skip("Chromium is not installed")
    with ThreadingHTTPServer(("127.0.0.1", 0), _ArticleHandler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", executable
        finally:
            server.shutdown()
            thread.join()


def test_capture_records_redirect_time_and_both_pdf_hashes(article, tmp_path):
    # Arrange
    base, browser = article
    output = tmp_path / "evidence"

    # Act
    bundle = save_web_evidence(
        base + "/start?from=fixture", "A single quotation.", output, executable_path=browser
    )
    record = json.loads((bundle / "capture.json").read_text())
    actual = {
        name: {"sha256": hashlib.sha256((bundle / name).read_bytes()).hexdigest()}
        for name in ("source.pdf", "marked.pdf", "marked.png")
    }

    # Assert
    assert (
        bundle,
        record["requested_url"],
        record["url"],
        datetime.fromisoformat(record["captured_at"]).utcoffset(),
        record["files"],
        record["quote"],
        [
            (match["page"], bool(match["boxes"]), match["preview"])
            for match in record["locations"]
        ],
    ) == (
        output,
        base + "/start?from=fixture",
        base + "/article?example=fixture",
        timedelta(0),
        actual,
        "A single quotation.",
        [(1, True, "marked.png")],
    )


@pytest.mark.parametrize(
    "quote, message",
    [("Missing words.", "not found"), ("Repeated words.", "more than once")],
)
def test_capture_leaves_no_bundle_when_quote_is_not_unique(
    article, tmp_path, quote, message
):
    # Arrange
    base, browser = article
    output = tmp_path / "captures" / "evidence"

    # Act
    error = ""
    try:
        save_web_evidence(base + "/article", quote, output, executable_path=browser)
    except ValueError as exc:
        error = str(exc)

    # Assert
    assert (message in error, list(output.parent.iterdir())) == (True, [])
