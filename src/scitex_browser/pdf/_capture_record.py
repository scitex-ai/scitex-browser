"""Read and verify a previously saved web evidence bundle."""

import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit


def read_capture(directory: str | Path) -> tuple[dict, bytes]:
    """Return the capture record and the original PDF bytes it describes."""
    directory = Path(directory).expanduser()
    try:
        record = json.loads((directory / "capture.json").read_text(encoding="utf-8"))
        address = record["url"]
        expected = record["files"]["source.pdf"]["sha256"]
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError(f"Invalid capture.json in {directory}") from error
    url = urlsplit(address) if isinstance(address, str) else None
    if url is None or url.scheme not in {"http", "https"} or not url.hostname:
        raise ValueError(f"Invalid final page address in {directory / 'capture.json'}")

    pdf = (directory / "source.pdf").read_bytes()
    if hashlib.sha256(pdf).hexdigest() != expected:
        raise ValueError(f"SHA-256 mismatch for {directory / 'source.pdf'}")
    return record, pdf
