# scitex-browser

<p align="center">
  <a href="https://scitex.ai">
    <img src="docs/scitex-icon-navy-inverted.png" alt="SciTeX" width="80">
  </a>
</p>

<p align="center"><b>Playwright wrappers for scholarly paper access — popup handling, PDF capture, failure-replay screenshots, stealth browsing.</b></p>

<p align="center">
  <a href="https://scitex-browser.readthedocs.io/">Full Documentation</a> · <code>uv pip install scitex-browser[all]</code>
</p>

<!-- scitex-badges:start -->
<p align="center">
  <a href="https://pypi.org/project/scitex-browser/"><img src="https://img.shields.io/pypi/v/scitex-browser.svg" alt="PyPI"></a>
  <a href="https://pypi.org/project/scitex-browser/"><img src="https://img.shields.io/pypi/pyversions/scitex-browser.svg" alt="Python"></a>
  <a href="https://github.com/ywatanabe1989/scitex-browser/actions/workflows/test.yml"><img src="https://github.com/ywatanabe1989/scitex-browser/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="https://codecov.io/gh/ywatanabe1989/scitex-browser"><img src="https://codecov.io/gh/ywatanabe1989/scitex-browser/graph/badge.svg" alt="Coverage"></a>
  <a href="https://scitex-browser.readthedocs.io/en/latest/"><img src="https://readthedocs.org/projects/scitex-browser/badge/?version=latest" alt="Docs"></a>
  <a href="https://www.gnu.org/licenses/agpl-3.0"><img src="https://img.shields.io/badge/license-AGPL_v3-blue.svg" alt="License: AGPL v3"></a>
</p>
<!-- scitex-badges:end -->

---

## Problem and Solution

| # | Problem | Solution |
|---|---------|----------|
| 1 | **Playwright is great but verbose** -- every scraping script reinvents popup dismissal, retry logic, Chrome-PDF-viewer workaround | **Helpers**: `click_with_fallbacks_async(page, "#accept")`, `save_as_pdf_async`, `close_popups_async`, `inject_visual_effects` — focused wrappers around Playwright |
| 2 | **Tests fail silently with no artifact** -- `pytest-playwright` doesn't auto-capture screen + DOM on failure | **`TestMonitor` + `create_failure_capture_fixture`** -- captures screenshot + page HTML + console log on every failure |

## Features

- **Debugging**: Visual cursor feedback, popup logging, failure capture, test monitoring
- **PDF**: Chrome PDF viewer detection, save-as-PDF automation
- **Content**: Rendered HTML/text capture and chat thread extraction
- **Interaction**: Click/fill with fallbacks, popup handling
- **Stealth**: Human-like behavior simulation, stealth browser management
- **Remote**: ZenRows API integration, CAPTCHA handling
- **Collaboration**: Shared browser sessions, credential management
- **Auth**: Google authentication helpers

## Installation

```bash
pip install scitex-browser==0.3.1
```

## Capture rendered content

Install the browser binary with `python -m playwright install chromium`, then:

```python
from scitex_browser import get_text, save_as_html

text = get_text("https://example.com")
save_as_html("https://example.com", "example.html")
```

The async equivalents are `get_text_async` and `save_as_html_async`. For pages
that require an existing login, pass `cdp_url` for a browser session you own.

## Save and compare web evidence

Find what changed on a page since you last saved it. Install the optional
PDF backend with `pip install 'PyMuPDF>=1.24.3'`. Save the first copy of the
Statistics Bureau's Labour Force Survey page using Chromium:

```python
from scitex_browser.pdf import save_web_evidence

save_web_evidence(
    "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
    "長期時系列データ",
    "before",
)
```

After the page changes, run the same capture with `"after"` in place of
`"before"`. Keep each `capture.json` beside its original PDF. Compare the
two files with one command:

```sh
scitex-browser-compare-saved before/source.pdf after/source.pdf --output changes
```

Open `changes/comparison.html` offline to see the dated PDF pages side by
side. Red outlines mark removed printed text and green outlines mark added
printed text. `changes/comparison.json` has the same text changes and the
capture times. The command checks that the PDFs match their saved SHA-256
values and that both capture records have the same final address.

[Web evidence and Clew examples](https://scitex-browser.readthedocs.io/en/latest/api/pdf.html)

## Architecture

```
scitex-browser/
├── src/scitex_browser/
│   ├── __init__.py              # save_as_pdf, click_with_fallbacks_async, ...
│   ├── _compat.py               # Standalone fallback when scitex_config absent
│   ├── _state.py                # Local-state path helpers (runtime/ layout)
│   ├── auth/                    # Google OAuth helpers
│   ├── automation/              # CookieAutoAcceptor
│   ├── collaboration/           # SharedBrowserSession, CredentialManager
│   ├── core/                    # BrowserMixin, ChromeProfileManager
│   ├── debugging/               # TestMonitor, capture_debug, visual overlays
│   ├── interaction/             # Click/fill with fallbacks, popup handling
│   ├── pdf/                     # Chrome-PDF-viewer detection, save_as_pdf
│   ├── remote/                  # ZenRows API + CAPTCHA handling
│   └── stealth/                 # StealthManager + HumanBehavior
└── tests/                       # pytest-playwright suite
```

### Optional extras

```bash
pip install scitex-browser[capture]  # TestMonitor: periodic screenshots
pip install scitex-browser[dev]   # pytest + scitex-dev for local development
pip install scitex-browser[docs]  # Sphinx + RTD theme for doc building
pip install scitex-browser[all]   # capture + dev + docs
```

## Quick start

```python
from scitex_browser import save_as_pdf, browser_logger
from scitex_browser.stealth import StealthManager
```

## Compare two versions of a site

```sh
scitex-browser-compare http://127.0.0.1:8000 http://127.0.0.1:8001 / /help --output local-report
```

Open `local-report/comparison.html` offline for full-page screenshots and
measurements. Read `comparison.json` for the same measurements and a reference
to each pair of screenshots. The comparison checks HTTP status, console
errors, horizontal overflow, height, and outside hosts. Added height is
flagged for review. Timeouts and failed captures are flagged. A redirect to
a common sign-in path or a different scheme, host, or port skips the
comparison and appears in the report.

Chromium tests Japanese and English at 1440 and 390 pixels wide, in light
mode. Use `--language` and `--size WIDTHxHEIGHT` to select other settings.
Use `--timeout` to set seconds per capture. The default resource limits
are a one-minute load of 60 and 15 GiB of available memory.
`--cookie-file` accepts a local Playwright storage-state file or cookie
list. Cookie values are redacted from console faults. The screenshots
include whatever the site displays, so keep authenticated reports private.

From Python, call `scitex_browser.compare_site_pages(before, after, pages, output_dir)`.

## 1 Interfaces

<details open>
<summary><strong>Python API</strong></summary>

<br>

```python
from scitex_browser import (
    save_as_pdf, save_as_pdf_async,
    click_with_fallbacks_async, close_popups_async,
    inject_visual_effects, browser_logger,
)
from scitex_browser.stealth import StealthManager
from scitex_browser.debugging import (
    TestMonitor, create_failure_capture_fixture,
    capture_debug_artifacts_async,        # screenshot + HTML (via .debugging)
)
```

`click_with_fallbacks_async` and `fill_with_fallbacks_async` capture
screenshot + HTML before/after every call by default
(`capture_debug=True`). Drop `capture_debug=False` only in tight
loops. See `_skills/scitex-browser/11_debugging-visuals.md` for the
full pattern.

</details>

## Demo

```mermaid
sequenceDiagram
    participant T as pytest test
    participant H as click_with_fallbacks_async
    participant P as Playwright Page
    participant C as capture_debug_artifacts_async
    T->>H: click(page, "#accept")
    H->>C: snapshot before
    H->>P: normal click
    P-->>H: failed
    H->>P: forced click
    P-->>H: done
    H->>C: snapshot after
    C-->>T: screenshot.png + page.html
```

## Part of SciTeX

`scitex-browser` is part of [**SciTeX**](https://scitex.ai). Install via
the umbrella with `pip install scitex[browser]` to use as
`scitex.browser` (Python) or `scitex browser ...` (CLI).

>Four Freedoms for Scientific Research
>
>0. The freedom to **run** your research anywhere — your machine, your terms.
>1. The freedom to **study** how every step works — from raw data to final manuscript.
>2. The freedom to **redistribute** your workflows, not just your papers.
>3. The freedom to **modify** any module and share improvements with the community.
>
>AGPL-3.0 — because we believe research infrastructure deserves the same freedoms as the software it runs on.

## License

AGPL-3.0. See [LICENSE](LICENSE) for details.

---

<p align="center">
  <a href="https://scitex.ai" target="_blank"><img src="docs/scitex-icon-navy-inverted.png" alt="SciTeX" width="40"/></a>
</p>
