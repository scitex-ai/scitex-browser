"""Connect saved web evidence to an existing Clew run."""

from pathlib import Path
from typing import Protocol

from ._capture_record import read_capture


class _ClewRun(Protocol):
    def record_output(
        self, path: str | Path, *, derived_from: list[str | Path] | None = None
    ) -> str | None: ...


def track_web_evidence(directory: str | Path, run: _ClewRun) -> None:
    """Record a verified source PDF and its manifest in an active Clew run.

    The caller supplies the run yielded by scitex_clew.session() and manages
    its store. The manifest is recorded as derived from the PDF.
    """
    directory = Path(directory).expanduser().resolve()
    read_capture(directory)
    source = directory / "source.pdf"
    if run.record_output(source) is None:
        raise RuntimeError("Clew did not record the source PDF.")
    if run.record_output(directory / "capture.json", derived_from=[source]) is None:
        raise RuntimeError("Clew did not record the capture manifest.")
