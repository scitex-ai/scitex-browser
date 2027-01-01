"""Verify PDF quote matching with small generated documents."""

import pytest

from scitex_browser.pdf._evidence_quote import box_quote, normalize_quote

pymupdf = pytest.importorskip("pymupdf")


def _pdf(path, lines, font="helv"):
    with pymupdf.open() as document:
        page = document.new_page()
        for row, text in enumerate(lines):
            page.insert_text((72, 72 + row * 18), text, fontname=font)
        document.save(path)


@pytest.mark.parametrize(
    "lines, quote, font",
    [
        (["Before the quoted", "sentence after."], "the quoted sentence", "helv"),
        (["これは引用す", "る文です。"], "引用す\nる文", "japan"),
    ],
)
def test_unique_quote_has_a_rectangle_on_each_line(tmp_path, lines, quote, font):
    # Arrange
    source, marked = tmp_path / "source.pdf", tmp_path / "marked.pdf"
    _pdf(source, lines, font=font)

    # Act
    box_quote(pymupdf, source, marked, normalize_quote(quote))

    # Assert
    with pymupdf.open(marked) as document:
        assert [annot.type[1] for annot in document[0].annots()] == ["Square", "Square"]


@pytest.mark.parametrize(
    "lines, message",
    [
        (["Different text."], "not found"),
        (["The quote. The quote."], "more than once"),
        (["The quote.", "The quote."], "more than once"),
    ],
)
def test_missing_or_repeated_quote_refuses_to_save(tmp_path, lines, message):
    # Arrange
    source, marked = tmp_path / "source.pdf", tmp_path / "marked.pdf"
    _pdf(source, lines)

    # Act
    error = ""
    try:
        box_quote(pymupdf, source, marked, "The quote.")
    except ValueError as exc:
        error = str(exc)

    # Assert
    assert (message in error, marked.exists()) == (True, False)


@pytest.mark.parametrize("second", [(72, 300), (350, 72)], ids=["below", "beside"])
def test_texts_that_stand_apart_are_no_quotation(tmp_path, second):
    # Arrange
    source, marked = tmp_path / "source.pdf", tmp_path / "marked.pdf"
    with pymupdf.open() as document:
        page = document.new_page()
        page.insert_text((72, 72), "効果が在る", fontname="japan")
        page.insert_text(second, "とは言えない", fontname="japan")
        document.save(source)

    # Act
    with pytest.raises(ValueError, match="not found"):
        # Assert
        box_quote(pymupdf, source, marked, "効果が在るとは言えない")


@pytest.mark.parametrize(
    "quote, expected",
    [("引用す\nる文", "引用する文"), ("the quoted\n  sentence", "the quoted sentence")],
)
def test_line_break_in_a_copied_quote(quote, expected):
    # Arrange
    # Act
    normalized = normalize_quote(quote)
    # Assert
    assert normalized == expected


def test_quote_cannot_join_separate_pages(tmp_path):
    # Arrange
    source, marked = tmp_path / "source.pdf", tmp_path / "marked.pdf"
    with pymupdf.open() as document:
        document.new_page().insert_text((72, 72), "効果が在る", fontname="japan")
        document.new_page().insert_text((72, 72), "とは言えない", fontname="japan")
        document.save(source)

    # Act
    with pytest.raises(ValueError, match="not found"):
        # Assert
        box_quote(pymupdf, source, marked, "効果が在るとは言えない")
