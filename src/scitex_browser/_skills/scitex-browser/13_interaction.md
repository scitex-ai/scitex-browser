---
description: |
  [TOPIC] Interaction
  [DETAILS] Click, fill and popup helpers for an async Playwright page. One CSS selector per call; the fallbacks are methods, not selectors.
tags: [scitex-browser-interaction]
---

# Interaction Helpers

Resilient click/fill wrappers and popup dismissal, for flaky pages. All take
an async Playwright page.

## Clicks with fallbacks

```python
from scitex_browser import click_with_fallbacks_async, click_center_async

clicked = await click_with_fallbacks_async(page, "button.submit")

# Click the centre of the visible page:
await click_center_async(page)
```

`click_with_fallbacks_async` takes **one** selector and tries several ways of
clicking it: a normal click, a forced click, then a JavaScript click. It
returns `True` after the first that works and `False` when none does.
`method="playwright"`, `"force"` or `"js"` picks one.

## Fills with fallbacks

```python
from scitex_browser import fill_with_fallbacks_async

filled = await fill_with_fallbacks_async(
    page, "input[name=email]", "user@example.com"
)
```

The ways are Playwright's `fill`, typing, then JavaScript (sets the value and
sends `input` and `change`). The return value is as for clicks.

Both helpers save a screenshot and the HTML before and after by default. Pass
`capture_debug=False` in tight loops, and for values that must not be saved.

## Popup handling

```python
from scitex_browser import PopupHandler, close_popups_async, ensure_no_popups_async

# One-shot helpers
handled, records = await close_popups_async(page)
clear = await ensure_no_popups_async(page)

# The same steps, one by one
handler = PopupHandler(page)
handled = await handler.handle_all_popups()
handled = await handler.wait_and_handle_popups(timeout_ms=5000)
```

These act when they are called, on cookie banners and overlays inside the
page. Nothing stays attached to the page afterwards.
