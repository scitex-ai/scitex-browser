"""Check the files handed to a Clew run."""

import hashlib
import json

import pytest

from scitex_browser.pdf import track_web_evidence


class RecordingRun:
    def __init__(self):
        self.outputs = []

    def record_output(self, path, *, derived_from=None):
        self.outputs.append((path, derived_from))
        return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture
def bundle(tmp_path):
    data = b"original PDF bytes"
    (tmp_path / "source.pdf").write_bytes(data)
    manifest = {
        "url": "https://example.test/article",
        "files": {"source.pdf": {"sha256": hashlib.sha256(data).hexdigest()}},
    }
    (tmp_path / "capture.json").write_text(json.dumps(manifest), encoding="utf-8")
    return tmp_path


def test_track_registers_pdf_and_manifest(bundle):
    # Arrange
    run = RecordingRun()
    source = bundle / "source.pdf"

    # Act
    track_web_evidence(bundle, run)

    # Assert
    assert run.outputs == [
        (source, None),
        (bundle / "capture.json", [source]),
    ]


def test_track_refuses_a_changed_pdf(bundle):
    # Arrange
    (bundle / "source.pdf").write_bytes(b"different PDF bytes")
    run = RecordingRun()

    # Act
    error = ""
    try:
        track_web_evidence(bundle, run)
    except ValueError as exc:
        error = str(exc)

    # Assert
    assert ("SHA-256 mismatch" in error, run.outputs) == (True, [])
