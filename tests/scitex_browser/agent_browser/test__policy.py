"""Which addresses the agent browser may load (ruling items 2 and 3)."""

import json
import shutil
import subprocess

import pytest

from scitex_browser.agent_browser import _policy as policy

BRIDGE_JS = policy.BRIDGE_DENYLIST


# ------------------------------------------------- never navigable (item 3)
@pytest.mark.parametrize(
    "url, category",
    [
        # the bridge's tier 2
        ("https://www.mufg.jp/", "banking"),
        ("https://netbank.example.co.jp/", "banking"),
        ("https://dashboard.stripe.com/", "payments"),
        ("https://www.paypal.com/signin", "payments"),
        ("https://my.1password.com/", "password manager"),
        ("https://vault.bitwarden.com/", "password manager"),
        ("https://accounts.google.com/", "sign-in provider"),
        ("https://login.microsoftonline.com/", "sign-in provider"),
        ("https://login.live.com/", "sign-in provider"),
        ("https://appleid.apple.com/", "sign-in provider"),
        ("https://example.okta.com/", "sign-in provider"),
        ("https://entra.microsoft.com/", "sign-in provider"),
        # mail and webmail
        ("https://mail.google.com/mail/u/0/", "webmail"),
        ("https://outlook.office.com/mail/", "webmail"),
        ("https://webmail.example.jp/", "webmail"),
        ("https://cp.onamae.ne.jp/", "mail/account console"),
        # the bridge's other tier-1 class: no owner is here to unlock it
        ("https://github.com/settings/tokens", "cloud or developer console"),
        ("https://console.aws.amazon.com/", "cloud or developer console"),
        # domain and DNS management
        ("https://navi.onamae.com/", "domain management"),
        ("https://www.amazon.co.jp/dp/B000000000", "merchant"),
        ("https://www.onamae.com/", policy.DNS),
        ("https://dns.example.net/zones", policy.DNS),
        ("https://secure.sakura.ad.jp/", policy.DNS),
        # merchant checkout
        ("https://shop.example.com/checkout", policy.CHECKOUT),
        ("https://shop.example.com/gp/buy/spc/handlers/display.html", policy.CHECKOUT),
        ("https://cart.example.co.jp/", policy.CHECKOUT),
        (
            "https://shop.example.jp/order/%E6%B3%A8%E6%96%87%E7%A2%BA%E8%AA%8D",
            policy.CHECKOUT,
        ),
        ("https://checkout.example.com/", "payments"),
        # not a public web address
        ("http://127.0.0.1:9222/json", policy.LITERAL),
        ("http://192.168.1.1/", policy.LITERAL),
        ("http://[::1]:8080/", policy.LITERAL),
        ("http://0x7f.0.0.1/", policy.LITERAL),
        ("http://localhost:9344/", policy.UNPARSEABLE),
        ("file:///C:/Users/owner/Documents/", policy.SCHEME),
        ("chrome://settings/passwords", policy.SCHEME),
        ("javascript:alert(1)", policy.SCHEME),
        ("data:text/html,<p>x", policy.SCHEME),
        ("https://user:secret@example.com/", "sign-in data in the address"),
        ("not an address", policy.SCHEME),
        ("", policy.SCHEME),
    ],
)
def test_refused_address_has_its_category(url, category):
    # Arrange
    address = url
    # Act
    decision = policy.decide(address)
    # Assert
    assert (decision.allowed, decision.category) == (False, category)


# ------------------------------------------------------ allowed class (item 2)
@pytest.mark.parametrize(
    "url",
    [
        "https://www.kkj.go.jp/s/",
        "https://www.p-portal.go.jp/pps-web-biz/UAA01/OAA0101",
        "http://www.city.example.lg.jp/nyusatsu/index.html",
        "https://www.e-gov.go.jp/",
        "https://ja.wikipedia.org/wiki/%E5%85%A5%E6%9C%AD",
        "https://www.example.co.jp/login",
        "https://www.example.com:8443/search?q=buy+checkout",
        "about:blank",
    ],
)
def test_public_and_low_consequence_address_is_allowed(url):
    # Arrange
    address = url
    # Act
    decision = policy.decide(address)
    # Assert
    assert decision.allowed is True


def test_origin_has_no_path_and_no_query():
    # Arrange
    url = "https://www.example.go.jp:8443/a/b?token=abc#frag"
    # Act
    decision = policy.decide(url)
    # Assert
    assert decision.origin == "https://www.example.go.jp:8443"


def test_browser_error_page_is_accepted_only_as_a_shown_address():
    # Arrange
    url = "chrome-error://chromewebdata/"
    # Act
    shown, asked = policy.decide(url, committed=True), policy.decide(url)
    # Assert
    assert (shown.allowed, asked.allowed) == (True, False)


def test_denied_host_stays_denied_as_a_shown_address():
    # Arrange
    url = "https://accounts.google.com/"
    # Act
    decision = policy.decide(url, committed=True)
    # Assert
    assert decision.allowed is False


# ------------------------------------------ single source: the bridge's file
def test_bridge_file_is_read_in_place_not_copied():
    # Arrange
    expected = "bridge/extension/denylist.js"
    # Act
    path = policy.BRIDGE_DENYLIST.as_posix()
    # Assert
    assert path.endswith(expected) and policy.BRIDGE_DENYLIST.is_file()


def test_every_bridge_suffix_is_refused_here():
    # Arrange
    data = policy.load_bridge_denylist()
    hosts = [h for group in data["suffixes"].values() for h in group]
    # Act
    allowed = [h for h in hosts if policy.decide(f"https://{h}/").allowed]
    # Assert
    assert (len(hosts) > 100, allowed) == (True, [])


def test_agent_package_holds_no_copy_of_a_bridge_host():
    # Arrange
    data = policy.load_bridge_denylist()
    bridge_hosts = {h for group in data["suffixes"].values() for h in group}
    # Act
    extra = {h for group in policy.EXTRA_SUFFIXES.values() for h in group}
    # Assert
    assert bridge_hosts & extra == set()


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_python_matching_equals_the_bridge_script():
    # Arrange
    data = policy.load_bridge_denylist()
    hosts = sorted({h for group in data["suffixes"].values() for h in group})
    hosts += ["a." + h for h in hosts]
    hosts += [
        "www.kkj.go.jp",
        "webmail.onamae.ne.jp",
        "cp.onamae.ne.jp",
        "signin.example.com",
        "console.example.com",
        "mail.example.com",
        "mybank.example.jp",
        "pay2.example.com",
        "vault.example.com",
        "localhost",
        "127.0.0.1",
        "EXAMPLE.COM.",
        "",
        "bad_host.example.com",
    ]
    script = (
        f"import {{ hostDenial }} from {json.dumps(BRIDGE_JS.as_uri())};"
        f"const hosts = {json.dumps(hosts)};"
        "console.log(JSON.stringify(hosts.map((h) => {"
        " const d = hostDenial(h); return [d.host, d.category, d.tier]; })));"
    )
    # Act
    out = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )
    # Assert
    assert json.loads(out.stdout) == [list(policy.host_denial(h)) for h in hosts]


# ------------------------------------------------ fail closed on a bad file
@pytest.mark.parametrize(
    "damage",
    [
        lambda s: s.replace("export const DENY_SUFFIXES", "export const OTHER"),
        lambda s: s.replace('"mufg.jp",', '"mufg.jp", someVariable,'),
        lambda s: s.replace("banking: [", "banking: makeList(["),
        lambda s: s.replace("export const DENY_LABELS", "export const LABELS"),
        lambda s: s.replace('"sign-in provider": [', '"other": ['),
        lambda s: s.replace("Object.freeze([", "Object.freeze(tiers(["),
        lambda s: "",
    ],
)
def test_unreadable_bridge_file_stops_everything(damage):
    # Arrange
    src = damage(BRIDGE_JS.read_text(encoding="utf-8"))
    # Act
    call = lambda: policy.parse_bridge_denylist(src)  # noqa: E731
    # Assert
    with pytest.raises(policy.PolicyError):
        call()


def test_reason_names_the_host_not_a_brand():
    # Arrange
    url = "https://navi.onamae.com/domain"
    # Act
    reason = policy.decide(url).reason
    # Assert
    assert reason == "navi.onamae.com: domain management"


@pytest.mark.parametrize(
    "category",
    [
        "banking",
        "payments",
        "password manager",
        "sign-in provider",
        "webmail",
        "mail/account console",
        "domain management",
        "merchant",
        "cloud or developer console",
    ],
)
def test_current_bridge_list_is_read_with_category(category):
    # Arrange
    data = policy.load_bridge_denylist()
    # Act
    hosts = data["suffixes"].get(category, ())
    # Assert
    assert len(hosts) >= 1
