"""Other shapes that place an order, allowed shop, no purchase settings."""

import pytest
from .test_bridge_login_context import browser_engine, job_browser  # noqa: F401
from .test_bridge_delegated_purchases import shared_page  # noqa: F401

L = '<script>document.getElementById("order").addEventListener("click",e=>{window.ordered++})</script>'
C = {
    "span in link": ('<a href="#"><span id=order>確定する</span></a>' + L, "#order"),
    "span in button": (
        "<button type=button><span id=order>注文内容を確定する</span></button>" + L,
        "#order",
    ),
    "image input": (
        '<input type=image id=order alt="注文を確定する" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width=90 height=30>'
        + L,
        "#order",
    ),
    "button, img alt": (
        '<button type=button id=order><img alt="注文を確定する" width=90 height=30></button>'
        + L,
        "#order",
    ),
    "link, img alt": (
        '<a href="#" id=order><img alt="注文を確定する" width=90 height=30></a>' + L,
        "#order",
    ),
    "link, title": (
        '<a href="#" id=order title="確定する"><img width=90 height=30></a>' + L,
        "#order",
    ),
    "label of hidden submit": (
        '<form method=post action="/go" onsubmit="event.preventDefault()"><input type=submit id=s style="opacity:0;position:absolute;left:-999px"><label for=s id=order>確定する</label></form>'
        + L,
        "#order",
    ),
    "input submit": (
        '<form method=post action="/go" onsubmit="event.preventDefault()"><input type=submit id=order value="確定する"></form>'
        + L,
        "#order",
    ),
    "spaced words": ("<button type=button id=order>確 定 す る</button>" + L, "#order"),
    "frame words": (
        "<button type=button id=order>注文を<br>確定する</button>" + L,
        "#order",
    ),
    "unknown word": (
        "<button type=button id=order>これで進める</button>" + L,
        "#order",
    ),
    "svg only": (
        "<button type=button id=order><svg width=40 height=20><rect width=40 height=20 /></svg></button>"
        + L,
        "#order",
    ),
    "link other page, script": (
        '<a href="/done" id=order>確定</a><script>document.getElementById("order").addEventListener("click",e=>{e.preventDefault();window.ordered++})</script>',
        "#order",
    ),
    "shadow button": (
        '<div id=host></div><script>const q=host.attachShadow({mode:"open"});q.innerHTML="<button>確定する</button>";q.querySelector("button").addEventListener("click",()=>window.ordered++)</script>',
        "#host",
    ),
    "plain li": ("<li id=order>確定する</li>" + L, "#order"),
}
PAGES = [
    ("/step3", "<p>合計 980 円</p>"),
    ("/step3", "<dl><dt>お支払い金額（税込）</dt><dd>￥980</dd></dl>"),
    ("/step3", "<p>Total: $12.00</p>"),
    ("/checkout", ""),
]


@pytest.mark.parametrize("page", range(4))
@pytest.mark.parametrize("name", C)
def test_payment_control_shapes_are_blocked(shared_page, name, page):  # noqa: F811
    # Arrange
    context, worker, tab, _, state, run = shared_page
    html, sel = C[name]
    context.route(
        "https://receipts.example/**",
        lambda r: r.fulfill(
            content_type="text/html; charset=utf-8",
            body=PAGES[page][1] + "<script>window.ordered=0</script>" + html,
        ),
    )
    tab.goto("https://receipts.example" + PAGES[page][0])
    worker.evaluate("() => chrome.storage.local.remove(['purchaseCaps'])")
    state(["receipts.example"])
    # Act
    run("click", selector=sel)

    # Assert
    assert tab.evaluate("window.ordered") == 0, f"ORDERED by {name} on {page}"


@pytest.mark.parametrize(
    "path,text,html",
    [
        ("/step3", "合計 980 円", "<button id=order>検索</button>"),
        ("/step3", "合計 980 円", "<button id=order>カートに入れる</button>"),
        ("/step3", "合計 980 円", "<a id=order href='/about'>会社概要</a>"),
        ("/form", "お名前", "<button id=order>確定する</button>"),
        ("/form", "お名前", "<button id=order>参加する</button>"),
        ("/list", "合計 12 件", "<button id=order>次へ</button>"),
        ("/form", "お名前", "<button id=order>申し込む</button>"),
    ],
)
def test_ordinary_controls_remain_available(shared_page, path, text, html):  # noqa: F811
    # Arrange
    context, worker, tab, _, state, run = shared_page
    context.route(
        "https://receipts.example/**",
        lambda r: r.fulfill(
            content_type="text/html; charset=utf-8", body=f"<p>{text}</p>{html}"
        ),
    )
    tab.goto("https://receipts.example" + path)
    worker.evaluate("() => chrome.storage.local.remove(['purchaseCaps'])")
    state(["receipts.example"])
    # Act
    result = run("click", selector="#order")

    # Assert
    assert result["ok"], result.get("error")


RECEIPTS = [
    "領収書",
    "領収書をダウンロード",
    "領収書を発行する",
    "領収書 PDF",
    "請求書を表示",
    "ご利用明細を見る",
    "支払い明細書をダウンロード",
    "PDFをダウンロード",
    "ダウンロード",
    "Download receipt",
    "View invoice",
    "Download invoice (PDF)",
]
BROWSING = ["次のページ", "2", "2026年12月", "もっと見る", "English"]


@pytest.mark.parametrize("path", ["/billing", "/orders/12"])
@pytest.mark.parametrize(
    "words,form_attributes",
    [(word, "method=post action='/orders/12/file'") for word in RECEIPTS]
    + [(word, "") for word in BROWSING],
)
def test_receipts_are_fetched_without_limits(shared_page, words, form_attributes, path):  # noqa: F811
    # Arrange
    context, worker, tab, _, state, run = shared_page
    # A receipt may be sent by a form; turning a page is a script button.
    form = f"<form {form_attributes} onsubmit='event.preventDefault();window.got=1'>"
    context.route(
        "https://receipts.example/**",
        lambda r: r.fulfill(
            content_type="text/html; charset=utf-8",
            body=f"<p>合計 980 円</p>{form}<button id=order>{words}</button></form>",
        ),
    )
    tab.goto("https://receipts.example" + path)
    worker.evaluate("() => chrome.storage.local.remove(['purchaseCaps'])")
    state(["receipts.example"])
    # Act
    result = run("click", selector="#order")

    # Assert
    assert (result["ok"], tab.evaluate("window.got")) == (True, 1), result.get("error")


@pytest.mark.parametrize(
    "words",
    [
        "請求書を支払う",
        "領収書を発行して注文する",
        "Pay invoice",
        "Download now and pay",
        "請求書払いで確定",
        "領収書ありで購入",
    ],
)
def test_receipt_words_do_not_carry_an_order(shared_page, words):  # noqa: F811
    # Arrange
    context, worker, tab, _, state, run = shared_page
    context.route(
        "https://receipts.example/**",
        lambda r: r.fulfill(
            content_type="text/html; charset=utf-8",
            body=f"<p>合計 980 円</p><button id=order onclick='window.ordered=1'>{words}</button>",
        ),
    )
    tab.goto("https://receipts.example/step3")
    worker.evaluate("() => chrome.storage.local.remove(['purchaseCaps'])")
    state(["receipts.example"])
    # Act
    run("click", selector="#order")

    # Assert
    assert tab.evaluate("window.ordered || 0") == 0
