"""The size of the visible page, also when no fixed viewport is configured."""

from __future__ import annotations


async def viewport_size_async(page) -> dict:
    """``{"width": ..., "height": ...}`` of an async Playwright page.

    ``page.viewport_size`` is None in a context made with ``no_viewport=True``
    and in a browser attached over DevTools; the window is measured then.
    """
    size = page.viewport_size
    if size is None:
        size = await page.evaluate(
            "() => ({width: window.innerWidth, height: window.innerHeight})"
        )
    return size


# EOF
