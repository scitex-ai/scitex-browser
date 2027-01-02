"""Compare two saved PDFs without contacting any website."""

import hashlib
import json

import pytest

from scitex_browser.pdf import compare_web_evidence

pymupdf = pytest.importorskip("pymupdf")


def _capture(directory, lines, *, url="https://example.test/article", second=0):
    directory.mkdir()
    source = directory / "source.pdf"
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        for i, line in enumerate(lines):
            page.insert_text((72, 72 + 24 * i), line)
        pdf.save(source)
    record = {
        "url": url,
        "captured_at": f"2027-01-01T10:00:{second:02}+00:00",
        "files": {
            "source.pdf": {"sha256": hashlib.sha256(source.read_bytes()).hexdigest()}
        },
    }
    (directory / "capture.json").write_text(json.dumps(record), encoding="utf-8")
    return directory


def test_compare_reports_changes_in_order(tmp_path):
    # Arrange
    before = _capture(tmp_path / "before", ["Title", "Old", "Keep", "Remove"])
    after = _capture(tmp_path / "after", ["Title", "New", "Keep", "Add"], second=2)
    output = tmp_path / "report"

    # Act
    report = compare_web_evidence(before, after, output)
    data = json.loads((report / "comparison.json").read_text())

    # Assert
    assert (data["url"], data["before"]["captured_at"], data["changes"]) == (
        "https://example.test/article",
        "2027-01-01T10:00:00+00:00",
        [
            {"removed": ["Old"], "added": ["New"]},
            {"removed": ["Remove"], "added": ["Add"]},
        ],
    )


def test_report_places_escaped_text_side_by_side(tmp_path):
    # Arrange
    before = _capture(tmp_path / "before", ["Before"])
    after = _capture(tmp_path / "after", ["<script>changed()</script>"], second=2)

    # Act
    report = compare_web_evidence(before, after, tmp_path / "report")
    html = (report / "comparison.html").read_text()

    # Assert
    assert "<td>Before</td><td>&lt;script&gt;changed()&lt;/script&gt;</td>" in html


def test_compare_accepts_identical_page_text(tmp_path):
    # Arrange
    before = _capture(tmp_path / "before", ["Same page"])
    after = _capture(tmp_path / "after", ["Same  page"], second=2)

    # Act
    report = compare_web_evidence(before, after, tmp_path / "report")

    # Assert
    assert json.loads((report / "comparison.json").read_text())["changes"] == []


def test_compare_rejects_different_final_addresses(tmp_path):
    # Arrange
    before = _capture(tmp_path / "before", ["Old"])
    after = _capture(tmp_path / "after", ["New"], url="https://example.test/other")

    # Act
    with pytest.raises(ValueError, match="same final URL"):
        # Assert
        compare_web_evidence(before, after, tmp_path / "report")


def test_compare_rejects_an_empty_text_layer(tmp_path):
    # Arrange
    before = _capture(tmp_path / "before", [])
    after = _capture(tmp_path / "after", ["New"])

    # Act
    with pytest.raises(ValueError, match="no selectable text"):
        # Assert
        compare_web_evidence(before, after, tmp_path / "report")
