"""Capture a public web page and its quoted text as a local PDF bundle."""

import asyncio
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urldefrag, urlsplit

from ._evidence_quote import box_quote, normalize_quote


async def _capture(url, source, executable_path):
    from playwright.async_api import async_playwright

    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path=executable_path)
        try:
            page = await browser.new_page()
            response = await page.goto(url, wait_until="load")
            if response is None or not response.ok:
                status = response.status if response is not None else "no response"
                raise RuntimeError(f"Could not load the article ({status}).")
            final_url = page.url
            if (
                urlsplit(final_url).scheme not in {"https", "http"}
                or urldefrag(final_url).url != urldefrag(response.url).url
            ):
                raise RuntimeError("The page changed address before capture.")
            await page.pdf(path=source, format="A4", print_background=True)
            if page.url != final_url:
                raise RuntimeError("The page changed address during capture.")
            return final_url, datetime.now(timezone.utc).isoformat(timespec="seconds")
        finally:
            await browser.close()


def _sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


async def save_web_evidence_async(
    url: str,
    quote: str,
    output_dir: str | Path,
    *,
    executable_path: str | Path | None = None,
) -> Path:
    """Save the original PDF, boxed copies and capture.json in a new folder.

    Chromium prints the article. An optional PDF backend checks the printed
    text and draws one rectangle per matching line. The capture is discarded
    when the quotation is missing or occurs more than once.
    """
    address = urlsplit(url)
    if (
        address.scheme not in {"https", "http"}
        or not address.hostname
        or address.username is not None
        or address.password is not None
    ):
        raise ValueError(
            "Supply a public HTTP or HTTPS article URL without credentials."
        )
    normalized = normalize_quote(quote)
    if not normalized:
        raise ValueError("Supply the text of the quotation.")
    output_dir = Path(output_dir).expanduser()
    output = output_dir.parent.resolve() / output_dir.name
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    try:
        import pymupdf
    except ImportError as error:
        raise RuntimeError("Install PyMuPDF separately to box a quotation.") from error

    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent, prefix=".web-evidence-") as tmp:
        staged = Path(tmp) / "capture"
        staged.mkdir(mode=0o700)
        source = staged / "source.pdf"
        marked = staged / "marked.pdf"
        final_url, captured_at = await _capture(url, source, executable_path)
        locations = box_quote(
            pymupdf,
            source,
            marked,
            normalized,
            preview_dir=staged,
            footer=(final_url, captured_at),
        )
        files = (
            source,
            marked,
            *(staged / location["preview"] for location in locations),
        )
        manifest = {
            "url": final_url,
            "requested_url": url,
            "captured_at": captured_at,
            "quote": quote,
            "locations": locations,
            "files": {file.name: {"sha256": _sha256(file)} for file in files},
        }
        (staged / "capture.json").write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        if output.exists() or output.is_symlink():
            raise FileExistsError(output)
        staged.rename(output)
    return output


def save_web_evidence(
    url: str,
    quote: str,
    output_dir: str | Path,
    *,
    executable_path: str | Path | None = None,
) -> Path:
    """Run :func:`save_web_evidence_async` from synchronous code."""
    return asyncio.run(
        save_web_evidence_async(url, quote, output_dir, executable_path=executable_path)
    )
