"""Compare corresponding pages from two site versions."""

import asyncio
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Sequence
from urllib.parse import urlsplit, urlunsplit

from .._chromium import chromium_browser
from ._capture import capture, check_resources
from ._report import Report

__all__ = ["compare_site_pages"]


def _base(address):
    parsed = urlsplit(address)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError(
            "Use an HTTP or HTTPS base without credentials, query, or fragment."
        )
    return parsed


def _page_url(base, page):
    path = urlsplit(page)
    if path.scheme or path.netloc or page.startswith("//") or "\\" in page:
        raise ValueError("Supply page paths relative to each base address.")
    joined = base.path.rstrip("/") + "/" + path.path.lstrip("/")
    return urlunsplit((base.scheme, base.netloc, joined, path.query, path.fragment))


def _read_cookies(path):
    if path is None:
        return []
    try:
        values = json.loads(Path(path).expanduser().read_text(encoding="utf-8"))
        cookies = values["cookies"] if isinstance(values, dict) else values
        if not isinstance(cookies, list) or any(
            not isinstance(cookie, dict)
            or not all(
                isinstance(cookie.get(key), str)
                for key in ("name", "value", "domain", "path")
            )
            for cookie in cookies
        ):
            raise ValueError
        return cookies
    except (OSError, KeyError, ValueError):
        raise ValueError(
            "Supply a readable Playwright cookie list or storage state."
        ) from None


def _cookies_for(cookies, hostname):
    return [
        {**cookie, "domain": hostname}
        for cookie in cookies
        if cookie["domain"].lower().lstrip(".") == hostname
    ]


async def _compare(
    output, addresses, languages, sizes, cookies, timeout, executable_path
):
    with Report(output) as report:
        async with chromium_browser(executable_path) as browser:
            for page, before_url, after_url in addresses:
                for language in languages:
                    for size in sizes:
                        before, before_png = await capture(
                            browser,
                            before_url,
                            size,
                            language,
                            timeout,
                            _cookies_for(cookies, urlsplit(before_url).hostname),
                        )
                        after, after_png = await capture(
                            browser,
                            after_url,
                            size,
                            language,
                            timeout,
                            _cookies_for(cookies, urlsplit(after_url).hostname),
                        )
                        report.add(
                            page, language, size, before, after, before_png, after_png
                        )
        report.write()


def compare_site_pages(
    before: str,
    after: str,
    pages: Sequence[str],
    output_dir: str | Path,
    *,
    cookie_file: str | Path | None = None,
    languages: Sequence[str] = ("ja-JP", "en-US"),
    sizes: Sequence[tuple[int, int]] = ((1440, 900), (390, 844)),
    timeout: float = 20,
    max_load: float | None = 60,
    min_free_gb: float = 15,
    executable_path: str | Path | None = None,
) -> Path:
    """Write comparison.html and comparison.json to a new output directory.

    Use path names relative to both HTTP or HTTPS bases. The two locales and
    viewport sizes are tested in light mode in separate Chromium contexts.
    The timeout is in seconds per capture. Memory uses Linux MemAvailable
    in GiB and load uses the one-minute average. Set the memory floor to zero
    or pass max_load=None to disable the corresponding resource check.
    """
    pages, languages, sizes = tuple(pages), tuple(languages), tuple(sizes)
    if not pages or not languages or not sizes:
        raise ValueError("Supply at least one page, language, and viewport size.")
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("Supply a positive page timeout.")
    if max_load is not None and (not math.isfinite(max_load) or max_load < 0):
        raise ValueError("Supply a non-negative load limit.")
    if not math.isfinite(min_free_gb) or min_free_gb < 0:
        raise ValueError("Supply a non-negative memory limit.")
    if any(width <= 0 or height <= 0 for width, height in sizes):
        raise ValueError("Supply positive viewport widths and heights.")
    old_base, new_base = _base(before), _base(after)
    addresses = [
        (page, _page_url(old_base, page), _page_url(new_base, page)) for page in pages
    ]
    cookies = _read_cookies(cookie_file)
    output = Path(output_dir).expanduser().absolute()
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    check_resources(max_load, min_free_gb)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".site-comparison-", dir=output.parent) as temporary:
        staged = Path(temporary) / "report"
        staged.mkdir(mode=0o700)
        asyncio.run(
            _compare(
                staged, addresses, languages, sizes, cookies, timeout, executable_path
            )
        )
        if output.exists() or output.is_symlink():
            raise FileExistsError(output)
        staged.rename(output)
    return output
