"""Save PDFs from approved tabs in Downloads."""

import os
import shutil
import subprocess
from pathlib import Path
from urllib.parse import unquote

try:
    from ._files import decode_document, document_name
except ImportError:
    from _files import decode_document, document_name


def downloads_folder():
    """Find the OS Downloads folder, including Windows under WSL."""
    if shutil.which("wslpath"):
        shell = (
            shutil.which("powershell.exe")
            or "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
        )
        path = subprocess.check_output(
            [
                shell,
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                '(New-Object -ComObject Shell.Application).NameSpace("shell:Downloads").Self.Path',
            ],
            text=True,
            timeout=5,
        ).strip()
        return Path(
            subprocess.check_output(
                ["wslpath", "-u", path], text=True, timeout=5
            ).strip()
        )
    return Path.home() / "Downloads"


def save_pdf_download(pdf, allowed, folder=None):
    """Save a bounded PDF in Downloads, using a new file name each time."""
    name = unquote(str(pdf.get("name") or ""))
    stem, suffix = document_name(name)
    if suffix != ".pdf":
        stem, _ = document_name((name or "receipt") + ".pdf")
    _, data = decode_document(stem + ".pdf", pdf.get("data"))
    if not data:
        return ""
    try:
        folder = Path(folder) if folder is not None else downloads_folder()
        if not folder.is_absolute() or not folder.is_dir():
            return ""
        for n in range(100):
            filename = (stem if n == 0 else f"{stem}-{n}") + ".pdf"
            if not allowed():
                return ""
            try:
                fd = os.open(
                    folder / filename, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600
                )
            except FileExistsError:
                continue
            try:
                with os.fdopen(fd, "wb") as output:
                    output.write(data)
            except OSError:
                (folder / filename).unlink(missing_ok=True)
                raise
            return filename
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    return ""
