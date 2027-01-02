"""Collect comparable browser observations without changing the page."""

import asyncio
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.async_api import Error as BrowserError

_LAYOUT = """() => {
    const root = document.documentElement;
    const body = document.body;
    const width = root.clientWidth;
    const height = Math.max(root.scrollHeight, body?.scrollHeight ?? 0);
    const tooWide = root.scrollWidth > width;
    const offenders = tooWide ? Array.from(document.querySelectorAll('*'))
        .filter(element => element !== root && element !== body &&
            element.getBoundingClientRect().right > width + 1)
        .slice(0, 20)
        .map(element => element.localName + (element.id ? '#' + element.id : '')) : [];
    return {height, overflow: {present: tooWide, elements: offenders}};
}"""

_SIGN_IN = re.compile(r"^(?:log[-_]?in|sign[-_]?in|logon|sso)(?:[.]html?)?$", re.I)


def check_resources(max_load, min_free_gb):
    if max_load is not None:
        try:
            load = os.getloadavg()[0]
        except (AttributeError, OSError) as error:
            raise RuntimeError(
                "Load unavailable. Specify no load limit to proceed."
            ) from error
        if load > max_load:
            raise RuntimeError(f"Load {load:.1f} exceeds the limit of {max_load:g}.")
    if min_free_gb:
        try:
            available = (
                next(
                    int(line.split()[1])
                    for line in Path("/proc/meminfo").read_text().splitlines()
                    if line.startswith("MemAvailable:")
                )
                * 1024
            )
        except (OSError, StopIteration, ValueError) as error:
            raise RuntimeError(
                "Available memory unknown. Set its limit to zero to proceed."
            ) from error
        if available < min_free_gb * 1024**3:
            raise RuntimeError(f"Available memory is below {min_free_gb:g} GiB.")


def _sign_in_redirect(requested, landed):
    requested_path = urlsplit(requested).path.rstrip("/")
    landed_path = urlsplit(landed).path.rstrip("/")
    return requested_path != landed_path and any(
        _SIGN_IN.fullmatch(part) for part in landed_path.split("/")
    )


async def _observe(page, url, observed, secrets):
    own_host = urlsplit(url).hostname
    hosts = set()
    faults = []

    redaction = re.compile("|".join(map(re.escape, secrets))) if secrets else None

    def remember_fault(message):
        if redaction:
            message = redaction.sub("[redacted]", message)
        faults.append(message)

    def remember_host(event):
        destination = urlsplit(event.url)
        if (
            destination.hostname
            and destination.hostname != own_host
            and destination.scheme in {"https", "http", "ws", "wss"}
        ):
            hosts.add(destination.hostname)

    page.on("request", remember_host)
    page.on("websocket", remember_host)
    page.on("pageerror", lambda error: remember_fault(error.message))
    page.on(
        "console",
        lambda message: (
            remember_fault(message.text) if message.type == "error" else None
        ),
    )
    response = await page.goto(url, wait_until="load")
    if response is None:
        return None
    landed = page.url
    observed["status"] = response.status
    observed["sign_in_redirect"] = _sign_in_redirect(url, landed)
    observed.update(await page.evaluate(_LAYOUT))
    screenshot = await page.screenshot(full_page=True, animations="disabled")
    if page.url != landed:
        observed["sign_in_redirect"] |= _sign_in_redirect(url, page.url)
        return None
    observed.update(reached=True, console_faults=faults, outside_hosts=sorted(hosts))
    return screenshot


async def capture(browser, url, size, language, timeout, cookies):
    observed = {"reached": False, "sign_in_redirect": False, "status": None}
    width, height = size
    context = await browser.new_context(
        viewport={"width": width, "height": height},
        locale=language,
        color_scheme="light",
        accept_downloads=False,
    )
    try:
        page = await context.new_page()

        async def close_popup(popup):
            await popup.close()

        context.on("page", close_popup)

        async def run():
            if cookies:
                await context.add_cookies(cookies)
            return await _observe(
                page,
                url,
                observed,
                tuple(
                    sorted(
                        {cookie["value"] for cookie in cookies if cookie["value"]},
                        key=len,
                        reverse=True,
                    )
                ),
            )

        screenshot = await asyncio.wait_for(run(), timeout=timeout)
        if screenshot is None:
            observed["error"] = "Navigation changed or did not return a page."
        return observed, screenshot
    except asyncio.TimeoutError:
        observed["error"] = "Page timed out."
    except BrowserError:
        observed["error"] = "Browser could not capture the page."
    finally:
        await context.close()
    return observed, None
