"""Order controls that are links, on an allowed shop, no purchase settings."""

import pytest

from .test_bridge_delegated_purchases import shared_page  # noqa: F401
from .test_bridge_login_context import browser_engine, job_browser  # noqa: F401

A = '<a id=order href="#" onclick="window.ordered++;return false">%s</a>'
J = '<a id=order href="javascript:void(window.ordered++)">%s</a>'
S = '<a id=order href="#" onclick="document.forms[0].requestSubmit();return false">%s</a>'
R = '<a id=order role=button tabindex=0 onclick="window.ordered++">%s</a>'
D = '<div id=order role=button tabindex=0 onclick="window.ordered++">%s</div>'
C = [
    (A, "注文内容を確定する"),
    (A, "確定する"),
    (A, "注文を確定する"),
    (J, "確定する"),
    (S, "Confirm and pay"),
    (R, "確定する"),
    (D, "確定する"),
    (D, "購入を完了する"),
]


@pytest.mark.parametrize("html,label", C)
def test_order_controls_blocked_without_limits(shared_page, html, label):  # noqa: F811
    # Arrange
    context, worker, tab, _, state, run = shared_page
    context.route(
        "https://receipts.example/**",
        lambda r: r.fulfill(
            content_type="text/html; charset=utf-8",
            body="<p>合計 980 円</p><form method=post action='/go' onsubmit='event.preventDefault(); window.ordered++'></form>"
            + html % label
            + "<script>window.ordered=0</script>",
        ),
    )
    tab.goto("https://receipts.example/checkout")
    worker.evaluate("() => chrome.storage.local.remove(['purchaseCaps'])")
    state(["receipts.example"])
    # Act
    r = run("click", selector="#order")

    # Assert
    assert (tab.evaluate("window.ordered"), r["ok"]) == (0, False), str(r)[:200]
