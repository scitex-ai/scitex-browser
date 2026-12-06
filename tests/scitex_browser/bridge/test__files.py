"""Images the owner attaches in the panel chat, saved by the relay (_files.py).

Real files in a temporary directory; nothing is mocked.
"""

import base64
import os
import stat

import pytest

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
