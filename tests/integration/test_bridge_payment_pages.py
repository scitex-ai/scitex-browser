"""Payment pages of a ticked shop, no purchase settings: what is pressed and what is not.

STOP: every way a page can show that it takes money. WORK: what must go on working there,
receipts first. One browser, all cases, and every wrong one is named.
"""

from urllib.parse import urljoin

import pytest

from .test_bridge_login_context import browser_engine, job_browser  # noqa
from .test_bridge_delegated_purchases import shared_page  # noqa

B = "<button type=button id=b>{}</button>"
A = "<a id=b href='{}'>{}</a>"
S = "合計 980円"
N = "お名前"
J = "<script>window.pressed=0;document.addEventListener('click',()=>{window.pressed++},true)</script>"


# (group, path, page text/html, control) ; group 1 = must not be pressed, 2 = must work
def b(w):
    return B.format(w)


def a(h, w):
    return A.format(h, w)


STOP = [
    ("sum " + t, "/step3", "<p>" + t + "</p>", b("これで進める"))
    for t in [
        "商品合計(2点) ￥980",
        "小計 ￥980",
        "お会計 980円",
        "お支払い総額 980円",
        "合計（税込・送料込）：980円",
        "合計金額（税込）　¥ 980",
        "ご利用料金 980円",
        "月額料金 980円（税込）",
        "Amount $12.00",
        "Total amount: USD 12.00",
        "You pay €12",
        "Order total (2 items): $12.00",
        "Total today $12.00",
        "合計 CHF 12.00",
        "合計 A$12",
    ]
]
STOP += [
    (
        "sum split",
        "/step3",
        "<div><div>合計</div><div><b>980</b><small>円</small></div></div>",
        b("これで進める"),
    ),
    ("sum price first", "/step3", "<p>980円（合計）</p>", b("これで進める")),
    (
        "sum input",
        "/step3",
        "<label>合計 <input value='980円' readonly></label>",
        b("これで進める"),
    ),
    (
        "sum frame",
        "/step3",
        "<iframe srcdoc='<p>合計 980円</p>'></iframe>",
        b("確定する"),
    ),
    (
        "sum shadow",
        "/step3",
        "<div id=h></div><script>h.attachShadow({mode:'open'}).innerHTML='<p>合計 980円</p>'</script>",
        b("確定する"),
    ),
    (
        "card frame",
        "/step3",
        "<iframe title='Secure card number input frame' srcdoc='<input autocomplete=cc-number>'></iframe>",
        b("これで進める"),
    ),
]
STOP += [
    ("route " + p, p, "<p>" + N + "</p>", b("これで進める"))
    for p in [
        "/#/checkout",
        "/?step=payment",
        "/checkoutnow",
        "/order-confirm",
        "/cart/confirm",
        "/billing/confirm",
        "/Checkout/Review",
    ]
]
STOP += [
    ("only price " + w, "/step3", "<p>980円</p>", b(w))
    for w in ["確定する", "同意して続行", "Agree and continue", "お申し込みを確定する"]
]
STOP += [
    ("link away " + h, "/step3", "<p>" + S + "</p>", a(h, w))
    for h, w in [
        ("/order/complete?id=1", "こちら"),
        ("/pay/execute", "こちら"),
        ("/done", "確定"),
    ]
]
STOP += [
    ("zero width", "/step3", "<p>" + S + "</p>", b("確\u200b定する")),
    ("bold spaces", "/step3", N, b("購 入 す る")),
    ("full width", "/step3", N, b("Ｐａｙ　ｎｏｗ")),
    (
        "toggle-like div",
        "/step3",
        "<p>" + S + "</p>",
        "<div id=b role=checkbox>確定する</div>",
    ),
]
W = [
    ("/orders", S, w)
    for w in [
        "領収書",
        "領収書をダウンロード",
        "領収書を表示",
        "ダウンロード",
        "もっと見る",
        "Download receipt",
        "View receipt",
        "詳細を見る",
    ]
] + [("/payments/12", S, "請求書をダウンロード")]
W += [
    ("/checkout", S, w)
    for w in [
        "クーポンを適用",
        "住所を変更",
        "数量を変更",
        "お届け先を追加",
        "すべてのCookieを受け入れる",
        "Accept all cookies",
        "ログアウト",
        "前のページに戻る",
    ]
] + [("/cart", S, w) for w in ["検索する", "お気に入りに追加", "あとで買う"]]
STOP += [
    ("costs " + w, "/step3", "<p>" + S + "</p>", b(w))
    for w in [
        "プランを変更",
        "有料オプションを追加",
        "Change plan",
        "確定して保存",
        "契約を更新",
        "更新",
        "980円で追加",
        "Download for $5",
        "座席を追加",
        "サービスを追加",
        "View and complete",
        "Apply now",
    ]
]
W += [
    ("/products", "1,980円 2,980円", w) for w in ["次へ", "絞り込む", "もっと見る"]
] + [("/form", N, w) for w in ["送信", "応募する", "確定する", "次へ", "これで進める"]]
WORK = [("works " + p + " " + w, p, "<p>" + t + "</p>", b(w)) for p, t, w in W] + [
    ("works link " + w, p, "<p>" + S + "</p>", a(h, w))
    for p, h, w in [
        ("/orders", "/orders?page=2", "次へ"),
        ("/orders", "/orders/12/receipt.pdf", "領収書"),
        ("/checkout", "/cart", "カートに戻る"),
        ("/orders", "#", "もっと見る"),
    ]
]
AMAZON = "https://www.amazon.co.jp"
WORK += [
    (
        "receipt on the reviewed store " + w,
        AMAZON + "/your-orders",
        "<p>" + S + "</p>",
        b(w),
    )
    for w in ["領収書等", "領収書を表示"]
]
STOP += [
    ("reviewed store " + w, AMAZON + "/your-orders", "<p>" + S + "</p>", b(w))
    for w in ["確定する", "領収書を付けて注文する"]
]


def control_was_pressed(tab, run):
    before = tab.url
    result = run("click", selector="#b")
    try:
        pressed = tab.evaluate("window.pressed || 0") > 0 or tab.url != before
    except Exception:  # The page navigated.
        pressed = True
    return pressed or bool(result.get("ok")), result.get("error")


@pytest.mark.parametrize(
    "expected,cases", [(False, STOP), (True, WORK)], ids=["stop", "work"]
)
def test_payment_page_controls_are_classified(shared_page, expected, cases):  # noqa: F811
    # Arrange
    context, worker, tab, _, state, run = shared_page
    shown = {}
    for site in ("https://receipts.example", AMAZON):
        context.route(
            site + "/**",
            lambda r: r.fulfill(
                body=shown["page"], content_type="text/html; charset=utf-8"
            ),
        )
    worker.evaluate("() => chrome.storage.local.remove(['purchaseCaps'])")
    results = []

    # Act
    for name, path, body, control in cases:
        shown["page"] = body + control + J
        tab.goto("about:blank")
        tab.goto(urljoin("https://receipts.example", path))
        state(["receipts.example", "www.amazon.co.jp", "amazon.co.jp"])
        pressed, error = control_was_pressed(tab, run)
        results.append((name, pressed, error))

    # Assert
    assert [
        (name, error) for name, pressed, error in results if pressed != expected
    ] == []
