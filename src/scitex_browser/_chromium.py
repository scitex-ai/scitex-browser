"""A headless Chromium instance with deterministic cleanup."""

from contextlib import asynccontextmanager


@asynccontextmanager
async def chromium_browser(executable_path=None):
    from playwright.async_api import async_playwright

    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path=executable_path)
        try:
            yield browser
        finally:
            await browser.close()
