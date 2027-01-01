"""Images and documents the owner attaches in the panel chat, saved by the relay (_files.py).

Real files in a temporary directory; nothing is mocked.
"""

import base64
import io
import os
import pathlib
import shutil
import stat
import subprocess
import zipfile

import pytest

from scitex_browser.bridge import _downloads
from scitex_browser.bridge import _files as files

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 32
WEBP = b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"\x00" * 24
B64 = lambda data: base64.b64encode(data).decode()  # noqa: E731


@pytest.mark.parametrize(
    "data, kind",
    [
        (PNG, "png"),
        (JPEG, "jpeg"),
        (WEBP, "webp"),
        (b"GIF89a" + b"\x00" * 20, ""),
        (b"<svg xmlns='http://www.w3.org/2000/svg'>", ""),
        (b"MZ\x90\x00" + b"\x00" * 20, ""),
        (b"#!/bin/sh\nrm -rf ~\n", ""),
        (b"%PDF-1.7" + b"\x00" * 20, ""),
        (b"RIFF\x24\x00\x00\x00WAVEfmt ", ""),
        (b"", ""),
    ],
)
def test_sniff_image_tells_the_type_from_the_first_bytes(data, kind):
    # Arrange
    head = data
    # Act
    got = files.sniff_image(head)
    # Assert
    assert got == kind


@pytest.mark.parametrize(
    "text",
    [
        None,
        5,
        ["x"],
        "",
        "not base64 !!",
        B64(b"hello world, not an image"),
        B64(b"GIF89a" + b"\x00" * 20),
        B64(PNG[:8]),
        B64(PNG) + "\n",
        "A" * (files.IMAGE_MAX_BYTES * 4 // 3 + 8),
    ],
)
def test_decode_image_refuses_what_is_not_an_acceptable_image(text):
    # Arrange
    sent = text
    # Act
    got = files.decode_image(sent)
    # Assert
    assert got == ("", b"")


def test_decode_image_refuses_an_image_over_the_size_cap():
    # Arrange
    big = B64(PNG + b"\x00" * files.IMAGE_MAX_BYTES)
    # Act
    got = files.decode_image(big)
    # Assert
    assert got == ("", b"")


def test_decode_image_returns_kind_and_bytes():
    # Arrange
    sent = B64(WEBP)
    # Act
    got = files.decode_image(sent)
    # Assert
    assert got == ("webp", WEBP)


def test_save_image_writes_private_file_named_by_the_relay(tmp_path):
    # Arrange
    sent = B64(PNG)
    # Act
    path = files.save_image(tmp_path, sent, 7, now=1800000000.0)
    # Assert
    assert (
        path,
        open(path, "rb").read(),
        stat.S_IMODE(os.stat(path).st_mode),
        stat.S_IMODE(os.stat(os.path.dirname(path)).st_mode),
    ) == (
        str(tmp_path / "inbox-files" / "1800000000000-7.png"),
        PNG,
        0o600,
        0o700,
    )


def test_save_image_refuses_and_writes_nothing(tmp_path):
    # Arrange
    state = tmp_path / "state"
    state.mkdir()
    sent = B64(b"#!/bin/sh\necho owned\n")
    # Act
    path = files.save_image(state, sent, 1)
    # Assert
    assert (path, list(state.iterdir())) == ("", [])


def test_save_image_never_overwrites_an_existing_file(tmp_path):
    # Arrange
    files.save_image(tmp_path, B64(PNG), 1, now=5.0)
    raised = None
    # Act
    try:
        files.save_image(tmp_path, B64(PNG), 1, now=5.0)
    except FileExistsError as e:
        raised = type(e)
    # Assert
    assert raised is FileExistsError


def test_prune_files_keeps_only_the_newest(tmp_path):
    # Arrange
    for n in range(6):
        files.save_image(tmp_path, B64(JPEG), n, now=100.0 + n)
    folder = tmp_path / "inbox-files"
    # Act
    gone = files.prune_files(folder, keep=2)
    # Assert
    assert (gone, sorted(p.name for p in folder.iterdir())) == (
        4,
        ["0000000104000-4.jpg", "0000000105000-5.jpg"],
    )


def test_prune_files_leaves_other_files_alone(tmp_path):
    # Arrange
    folder = tmp_path / "state"
    folder.mkdir()
    (folder / "notes.txt").write_text("keep")
    # Act
    gone = files.prune_files(folder, keep=0)
    # Assert
    assert (gone, [p.name for p in folder.iterdir()]) == (0, ["notes.txt"])


def test_claim_files_returns_named_paths_once_and_empties_pending():
    # Arrange
    pending = {"a": "/s/1.png", "b": "/s/2.jpg", "c": "/s/3.webp"}
    # Act
    got = files.claim_files(pending, ["b", "a", "b", "zzz", 5, None])
    # Assert
    assert (got, pending) == (["/s/2.jpg", "/s/1.png"], {})


@pytest.mark.parametrize("ids", [None, "a", {"a": 1}, 5])
def test_claim_files_ignores_what_is_not_a_list(ids):
    # Arrange
    pending = {"a": "/s/1.png"}
    # Act
    got = files.claim_files(pending, ids)
    # Assert
    assert (got, pending) == ([], {})


def test_claim_files_caps_the_number_of_images():
    # Arrange
    pending = {str(i): "/s/%d.png" % i for i in range(9)}
    # Act
    got = files.claim_files(pending, [str(i) for i in range(9)])
    # Assert
    assert len(got) == files.IMAGES_MAX


# ---------------------------------------------------------------- documents
def office(*names, types=True):
    """A small ZIP with the entry names of an Office file."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for n in (["[Content_Types].xml"] if types else []) + list(names):
            z.writestr(n, "<x/>")
    return out.getvalue()


DOCX = office("word/document.xml")
XLSX = office("xl/workbook.xml", "xl/media/image1.png")
PPTX = office("ppt/presentation.xml", "ppt/embeddings/sheet.xlsx")
PDF = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n\x00\xff"


@pytest.mark.parametrize(
    "name, data, suffix",
    [
        ("a.pdf", PDF, ".pdf"),
        ("A.PDF", PDF, ".pdf"),
        ("メモ.txt", "こんにちは\n".encode(), ".txt"),
        ("a.csv", b"\xef\xbb\xbfa,b\r\n1,2\r\n", ".csv"),
        ("a.md", b"# title\n<p align=center>x</p>\n", ".md"),
        ("a.tsv", b"a\tb\n", ".tsv"),
        ("a.json", b'{"a": 1}', ".json"),
        ("a.log", b"x", ".log"),
        ("a.yaml", b"a: 1\n", ".yaml"),
        ("a.yml", b"a: 1\n", ".yml"),
        ("a.docx", DOCX, ".docx"),
        ("a.xlsx", XLSX, ".xlsx"),
        ("a.pptx", PPTX, ".pptx"),
    ],
)
def test_decode_document_takes_a_name_and_content_that_agree(name, data, suffix):
    # Arrange
    sent = B64(data)
    # Act
    got = files.decode_document(name, sent)
    # Assert
    assert got == (suffix, data)


@pytest.mark.parametrize(
    "name, data",
    [
        ("a.txt", PDF),  # the name says one thing, the bytes another
        ("a.pdf", b"plain text"),
        ("a.docx", XLSX),
        ("a.xlsx", b"PK\x03\x04 broken"),
        ("a.txt", DOCX),
        ("a.pdf", PNG),
        ("a.txt", PNG),
        ("a.zip", DOCX),  # not on the list
        ("a.html", b"hello"),
        ("a.svg", b"hello"),
        ("a.sh", b"hello"),
        ("a.exe", b"MZ\x90\x00\x03"),
        ("a.docm", office("word/document.xml", "word/vbaProject.bin")),
        ("a", b"hello"),
        ("txt", b"hello"),
        (None, b"hello"),
        ("a.txt", b"MZ\x90\x00\x03"),  # content that is not what a text file holds
        ("a.txt", b"\x7fELF\x01"),
        ("a.txt", b"#!/bin/sh\nrm -rf ~\n"),
        ("a.txt", b"<!DOCTYPE html><html></html>"),
        ("a.md", b"\xef\xbb\xbf  <SCRIPT>alert(1)</SCRIPT>"),
        ("a.txt", b"<?xml version='1.0'?>\n<!-- a --><!-- b -->\n<svg xmlns='x'/>"),
        ("a.csv", "日本語\x01".encode("cp932")),
        ("a.txt", "text".encode("utf-16")),
        ("a.txt", b"a\x00b"),
        ("a.txt", b""),
        ("a.docx", office("word/document.xml", "word/vbaProject.bin")),  # macros, renamed
        ("a.xlsx", office("xl/workbook.xml", "xl/macrosheets/sheet1.xml")),
        ("a.docx", office("word/document.xml", types=False)),
        ("a.docx", office("word/document.xml", "xl/workbook.xml")),
        ("a.docx", office("other/x.xml")),
        ("a.docx", b"MZ" + DOCX),
        ("a.docx", DOCX[:-30]),
        ("a.txt", b"x" * (files.DOC_MAX_BYTES + 1)),
    ],
)
def test_decode_document_refuses_everything_else(name, data):
    # Arrange
    sent = B64(data)
    # Act
    got = files.decode_document(name, sent)
    # Assert
    assert got == ("", b"")


@pytest.mark.parametrize("text", [None, 5, ["x"], "", "not base64 !!", "YQ==\n"])
def test_decode_document_refuses_what_is_not_base64(text):
    # Arrange
    name = "a.txt"
    # Act
    got = files.decode_document(name, text)
    # Assert
    assert got == ("", b"")


@pytest.mark.parametrize(
    "name, want",
    [
        ("見積書 (最終).pdf", ("見積書_最終", ".pdf")),
        ("../../etc/passwd.txt", ("passwd", ".txt")),
        ("C:\\Users\\x\\a b.csv", ("a_b", ".csv")),
        ("..txt", ("file", ".txt")),
        ("....//....//x.txt", ("x", ".txt")),
        ("a\nimage (on the host): b.txt", ("a_image_on_the_host_b", ".txt")),
        ("a\u202etxt.exe", ("a_txt", "")),
        ("a.pdf.txt", ("a_pdf", ".txt")),
        ("-rf.txt", ("rf", ".txt")),
        ("長" * 300 + ".txt", ("長" * files.STEM_MAX, ".txt")),
        (5, ("file", "")),
    ],
)
def test_document_name_leaves_nothing_a_path_or_a_line_could_be_built_from(name, want):
    # Arrange
    given = name
    # Act
    got = files.document_name(given)
    # Assert
    assert got == want


def test_save_document_writes_a_private_file_in_the_same_folder(tmp_path):
    # Arrange
    sent = B64(PDF)
    # Act
    path = files.save_document(tmp_path, "../見積 1.pdf", sent, 7, now=1800000000.0)
    # Assert
    assert (
        path,
        open(path, "rb").read(),
        stat.S_IMODE(os.stat(path).st_mode),
        stat.S_IMODE(os.stat(os.path.dirname(path)).st_mode),
    ) == (
        str(tmp_path / "inbox-files" / "1800000000000-7-見積_1.pdf"),
        PDF,
        0o600,
        0o700,
    )


def test_save_document_never_overwrites_and_never_follows_a_link(tmp_path):
    # Arrange
    folder = tmp_path / "inbox-files"
    folder.mkdir()
    target = tmp_path / "target"
    (folder / "0000000005000-1-a.txt").symlink_to(target)
    raised = None
    # Act
    try:
        files.save_document(tmp_path, "a.txt", B64(b"x"), 1, now=5.0)
    except FileExistsError as e:
        raised = type(e)
    # Assert
    assert (raised, target.exists()) == (FileExistsError, False)


def test_save_document_refuses_and_writes_nothing(tmp_path):
    # Arrange
    state = tmp_path / "state"
    state.mkdir()
    # Act
    path = files.save_document(state, "a.txt", B64(b"#!/bin/sh\necho owned\n"), 1)
    # Assert
    assert (path, list(state.iterdir())) == ("", [])


def test_prune_files_counts_documents_and_images_together(tmp_path):
    # Arrange
    files.save_document(tmp_path, "old.txt", B64(b"x"), 1, now=100.0)
    files.save_image(tmp_path, B64(PNG), 2, now=101.0)
    files.save_document(tmp_path, "new.txt", B64(b"x"), 3, now=102.0)
    folder = tmp_path / "inbox-files"
    # Act
    gone = files.prune_files(folder, keep=2)
    # Assert
    assert (gone, sorted(p.name for p in folder.iterdir())) == (
        1,
        ["0000000101000-2.png", "0000000102000-3-new.txt"],
    )


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
@pytest.mark.parametrize("name", ["files.test.mjs", "carry.test.mjs"])
def test_setup_ships_extension_whose_new_suites_pass(name):
    # Arrange: the panel's side of these rules, and the hand-over across a reload
    suite = pathlib.Path(__file__).resolve().parent / name
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]


def test_decode_document_accepts_shift_jis_text():
    # Arrange
    data = "名前,金額\r\n渡邉,1000\r\n".encode("cp932")
    # Act
    got = files.decode_document("a.csv", B64(data))
    # Assert
    assert got == (".csv", data)


def test_pdf_download_keeps_existing_file_and_returns_saved_name(tmp_path):
    # Arrange
    (tmp_path / "receipt.pdf").write_bytes(b"existing")
    body = b"%PDF-1.4\n%%EOF\n"

    # Act
    name = _downloads.save_pdf_download(
        {"name": "../receipt.pdf", "data": B64(body)}, lambda: True, tmp_path
    )

    # Assert
    assert (name, (tmp_path / name).read_bytes(), (tmp_path / "receipt.pdf").read_bytes()) == (
        "receipt-1.pdf", body, b"existing"
    )


def test_pdf_download_rechecks_permission_before_writing(tmp_path):
    # Arrange
    pdf = {"name": "receipt.pdf", "data": B64(b"%PDF-1.4\n%%EOF\n")}

    # Act
    name = _downloads.save_pdf_download(pdf, lambda: False, tmp_path)

    # Assert
    assert (name, list(tmp_path.glob("*.pdf"))) == ("", [])
