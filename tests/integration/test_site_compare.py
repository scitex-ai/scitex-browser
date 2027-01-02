"""Compare local site versions using real Chromium."""

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread

import pytest
from playwright.sync_api import sync_playwright

from scitex_browser import compare_site_pages
from scitex_browser.site_compare._cli import main


class _Versions(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path
        if path == "/after/redirect":
            self.send_response(302)
            self.send_header("Location", "/sign-in?opaque=dummy")
            self.end_headers()
            return
        if path in {"/sso", "/other"} and self.headers["Host"].startswith("127.0.0.1:"):
            self.send_response(302)
            self.send_header(
                "Location", f"http://localhost:{self.server.server_port}{path}"
            )
            self.end_headers()
            return
        if path.endswith("/slow"):
            Event().wait(2)
            return
        body = "<p>Same page</p>"
        status = 200
        if path == "/after/worse":
            status = 503
            body = (
                '<div id="wide" style="width: 1800px;height: 1500px">Wide</div>'
                f'<script src="http://localhost:{self.server.server_port}/test.js"></script>'
                '<script>console.error("local regression")</script>'
            )
        elif path.endswith("/cookie"):
            value = self.headers.get("Cookie", "missing")
            body = f"<p>Cookie check</p><script>console.error({json.dumps(value)})</script>"
        self.send_response(status)
        self.send_header(
            "Content-Type", "text/javascript" if path == "/test.js" else "text/html"
        )
        self.end_headers()
        if path != "/test.js":
            self.wfile.write(body.encode())


@pytest.fixture
def local_site():
    executable = os.environ.get("SCITEX_BROWSER_AGENT_TEST_CHROME")
    if not executable:
        with sync_playwright() as engine:
            if not Path(engine.chromium.executable_path).is_file():
                pytest.skip("Chromium is not installed")
    with ThreadingHTTPServer(("127.0.0.1", 0), _Versions) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", executable
        finally:
            server.shutdown()
            thread.join()


def test_site_comparison_reports_all_five_regressions(local_site, tmp_path):
    # Arrange
    base, browser = local_site
    output = tmp_path / "results"

    # Act
    compare_site_pages(
        base + "/before",
        base + "/after",
        ["/same", "/worse"],
        output,
        executable_path=browser,
        min_free_gb=0,
        max_load=None,
    )
    report = json.loads((output / "comparison.json").read_text())
    equal, worse = report["pages"][:4], report["pages"][4:]
    html = (output / "comparison.html").read_text()

    # Assert
    assert (
        report["worse"],
        [row["worse"] for row in equal],
        {tuple(row["worse"]) for row in worse},
        [row["after"]["overflow"]["elements"] for row in worse],
        {(row["language"], row["viewport"][0]) for row in equal},
        html.count("data:image/png;base64,"),
        sorted(path.name for path in output.iterdir()),
    ) == (
        ["/worse"],
        [[], [], [], []],
        {("status", "console_faults", "overflow", "height", "outside_hosts")},
        [["div#wide"]] * 4,
        {("ja-JP", 1440), ("ja-JP", 390), ("en-US", 1440), ("en-US", 390)},
        16,
        ["comparison.html", "comparison.json"],
    )


def test_command_labels_sign_in_redirect(local_site, tmp_path, capsys):
    # Arrange
    base, browser = local_site
    output = tmp_path / "results"
    chromium = ["--chromium", browser] if browser else []

    # Act
    code = main(
        [
            base + "/before",
            base + "/after",
            "redirect",
            "--output",
            str(output),
            "--language",
            "en-US",
            "--size",
            "390x844",
            "--min-free-gb",
            "0",
            "--max-load",
            "1000000",
            *chromium,
        ]
    )
    report = json.loads((output / "comparison.json").read_text())

    # Assert
    assert (code, report["pages"][0]["worse"], capsys.readouterr().out.strip()) == (
        0,
        ["sign_in_redirect"],
        str(output / "comparison.html"),
    )


def test_unreachable_pages_never_compare_equal(local_site, tmp_path):
    # Arrange
    base, browser = local_site
    output = tmp_path / "results"

    # Act
    compare_site_pages(
        base + "/before",
        base + "/after",
        ["slow"],
        output,
        languages=("en-US",),
        sizes=((390, 844),),
        timeout=0.5,
        executable_path=browser,
        min_free_gb=0,
        max_load=None,
    )
    report = json.loads((output / "comparison.json").read_text())["pages"][0]

    # Assert
    assert (report["worse"], report["before"]["error"], report["after"]["error"]) == (
        ["not_reached"],
        "Page timed out.",
        "Page timed out.",
    )


def test_site_comparison_redacts_cookie_values(local_site, tmp_path):
    # Arrange
    base, browser = local_site
    output = tmp_path / "results"
    storage = tmp_path / "private-state.json"
    secret = "dummy-local-cookie-value"
    storage.write_text(
        json.dumps(
            {
                "cookies": [
                    {
                        "name": "local",
                        "value": secret,
                        "domain": "127.0.0.1",
                        "path": "/",
                    }
                ]
            }
        )
    )

    # Act
    compare_site_pages(
        base + "/before",
        base + "/after",
        ["cookie"],
        output,
        cookie_file=storage,
        languages=("en-US",),
        sizes=((390, 844),),
        executable_path=browser,
        min_free_gb=0,
        max_load=None,
    )
    html = (output / "comparison.html").read_text()
    data = (output / "comparison.json").read_text()
    row = json.loads(data)["pages"][0]

    # Assert
    assert (
        secret in html or secret in data,
        storage.name in html or storage.name in data,
        row["after"]["console_faults"],
    ) == (False, False, ["local=[redacted]"])


@pytest.mark.parametrize(
    "page, redirects",
    [
        ("/sso", ["sign_in_redirect", "cross_origin_redirect"]),
        ("/other", ["cross_origin_redirect"]),
    ],
)
def test_same_path_on_another_host_skips_comparison(
    local_site, tmp_path, page, redirects
):
    # Arrange
    base, browser = local_site
    output = tmp_path / "results"

    # Act
    compare_site_pages(
        base,
        base,
        [page],
        output,
        languages=("en-US",),
        sizes=((390, 844),),
        executable_path=browser,
        min_free_gb=0,
        max_load=None,
    )
    report = json.loads((output / "comparison.json").read_text())
    row = report["pages"][0]
    html = (output / "comparison.html").read_text()

    # Assert
    assert (
        report["worse"],
        row["compared"],
        row["worse"],
        row["before"]["cross_origin_redirect"],
        row["after"]["cross_origin_redirect"],
        "not compared, sign-in or redirect" in html,
        "data:image/png;base64," in html,
    ) == ([page], False, redirects, True, True, True, False)
