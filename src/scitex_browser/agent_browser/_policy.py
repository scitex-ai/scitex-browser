#!/usr/bin/env python3
"""Which addresses the agent browser may load. Pure data and pure functions.

Single source for the host data: the bridge's reviewed denylist,
``bridge/extension/denylist.js``. This module READS that file (it is never
copied) and refuses to answer when the file cannot be read exactly, so a
change of its format stops the agent browser instead of silently shrinking the
list. Only the matching rule is restated here, and a test runs both
implementations over the same hosts.

The agent browser has no owner at the screen and no unlock button, so every
host the bridge refuses at either tier is refused here, for good. Added on top
(``EXTRA_*`` below, things the bridge allows under its own guards):

- domain and DNS management sites;
- merchant checkout addresses (purchases stay on the bridge);
- literal network addresses and anything that is not http(s).
"""

from __future__ import annotations

import functools
import ipaddress
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote, urlsplit

__all__ = [
    "PolicyError",
    "Decision",
    "decide",
    "host_denial",
    "load_bridge_denylist",
    "BRIDGE_DENYLIST",
]

BRIDGE_DENYLIST = (
    Path(__file__).resolve().parent.parent / "bridge" / "extension" / "denylist.js"
)

# Categories that must be present in the bridge data; without them the file
# was not understood.
REQUIRED_CATEGORIES = (
    "banking",
    "payments",
    "password manager",
    "sign-in provider",
    "webmail",
    "mail/account console",
)

DNS = "domain or DNS management"
CHECKOUT = "merchant checkout"
LITERAL = "literal network address"
SCHEME = "address type not allowed"
UNPARSEABLE = "unparseable"

# Additions to the bridge data. Hosts only.
EXTRA_SUFFIXES = {
    DNS: (
        "onamae.com",
        "muumuu-domain.com",
        "value-domain.com",
        "xserver.ne.jp",
        "xdomain.ne.jp",
        "sakura.ad.jp",
        "godaddy.com",
        "namecheap.com",
        "gandi.net",
        "name.com",
        "porkbun.com",
        "dynadot.com",
        "domains.google",
        "domains.google.com",
    ),
}
EXTRA_LABELS = {
    DNS: r"^(dns|registrar|nameserver|domain-admin)\d*$",
    CHECKOUT: r"^(cart|basket|kessai)\d*$",
}
# A path segment that names a checkout step, on any host.
CHECKOUT_SEGMENT = re.compile(
    r"^(checkout|check-out|onestepcheckout|purchase|payment|payments|pay|buy|"
    r"placeorder|place-order|orderconfirm|order-confirm|billing|kessai)"
    r"(\.[a-z0-9]{1,5})?$"
)
CHECKOUT_WORDS = ("購入手続", "決済", "注文確定", "注文確認", "お支払", "支払い")

_HOST = re.compile(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$")
_NUMERIC_LABEL = re.compile(r"^(0x[0-9a-f]+|\d+)$")


class PolicyError(RuntimeError):
    """The denylist could not be loaded; nothing may be navigated."""


@dataclass(frozen=True)
class Decision:
    """Whether an address may be loaded, and what to write in the audit log."""

    allowed: bool
    origin: str  # scheme://host[:port], never a path or a query
    host: str
    category: str  # "" when allowed

    @property
    def reason(self) -> str:
        return "" if self.allowed else f"{self.host or 'address'}: {self.category}"


# ------------------------------------------------------------- bridge data
def _strip_comments(body: str) -> str:
    return re.sub(r"^\s*//.*$", "", body, flags=re.M)


def _section(src: str, pattern: str, what: str) -> str:
    m = re.search(pattern, src, re.S)
    if not m:
        raise PolicyError(f"bridge denylist: {what} not found")
    return _strip_comments(m.group(1))


_KEY = r'(?:"([^"\n]+)"|([A-Za-z_]\w*))'
_SUFFIX_ENTRY = re.compile(r"\s*" + _KEY + r"\s*:\s*\[([^\]]*)\]\s*,?")
_SUFFIX_ITEMS = re.compile(r'\s*(?:"[a-z0-9.-]+"\s*,?\s*)*')
_LABEL_ENTRY = re.compile(r"\s*" + _KEY + r"\s*:\s*/(.+)/\s*,?\s*")


def parse_bridge_denylist(src: str) -> dict:
    """Read DENY_SUFFIXES, DENY_LABELS and TIER1_CATEGORIES out of denylist.js.

    Strict: any text in those three blocks that is not understood raises.
    """
    body = _section(src, r"export const DENY_SUFFIXES = \{(.*?)\n\};", "DENY_SUFFIXES")
    suffixes: dict[str, tuple[str, ...]] = {}
    pos = 0
    while body[pos:].strip():
        m = _SUFFIX_ENTRY.match(body, pos)
        if not m or not _SUFFIX_ITEMS.fullmatch(m.group(3)):
            raise PolicyError("bridge denylist: DENY_SUFFIXES not understood")
        key = m.group(1) or m.group(2)
        hosts = tuple(re.findall(r'"([a-z0-9.-]+)"', m.group(3)))
        if not hosts or key in suffixes:
            raise PolicyError(f"bridge denylist: bad category {key!r}")
        suffixes[key] = hosts
        pos = m.end()

    body = _section(src, r"export const DENY_LABELS = \{(.*?)\n\};", "DENY_LABELS")
    labels: dict[str, re.Pattern] = {}
    for line in body.splitlines():
        if not line.strip():
            continue
        m = _LABEL_ENTRY.fullmatch(line)
        if not m:
            raise PolicyError("bridge denylist: DENY_LABELS not understood")
        try:
            labels[m.group(1) or m.group(2)] = re.compile(m.group(3), re.ASCII)
        except re.error as exc:
            raise PolicyError(f"bridge denylist: bad label rule ({exc})") from exc

    body = _section(
        src,
        r"export const TIER1_CATEGORIES = Object\.freeze\(\[(.*?)\]\);",
        "TIER1_CATEGORIES",
    )
    if not re.fullmatch(r'\s*(?:"[^"\n]+"\s*,?\s*)+', body):
        raise PolicyError("bridge denylist: TIER1_CATEGORIES not understood")
    tier1 = tuple(re.findall(r'"([^"\n]+)"', body))

    missing = [c for c in REQUIRED_CATEGORIES if c not in suffixes]
    if missing:
        raise PolicyError(f"bridge denylist: categories missing: {missing}")
    return {"suffixes": suffixes, "labels": labels, "tier1": tier1}


@functools.lru_cache(maxsize=1)
def load_bridge_denylist() -> dict:
    try:
        src = BRIDGE_DENYLIST.read_text(encoding="utf-8")
    except OSError as exc:
        raise PolicyError(f"bridge denylist unreadable: {exc}") from exc
    return parse_bridge_denylist(src)


def _matches(host: str, labels: list, suffixes: dict, label_rules: dict) -> list:
    found = [
        cat
        for cat, hosts in suffixes.items()
        if any(host == s or host.endswith("." + s) for s in hosts)
    ]
    found += [
        cat
        for cat, rule in label_rules.items()
        if any(re.search(rule, label) for label in labels)
    ]
    return found


def host_denial(hostname: str) -> tuple[str, str, int]:
    """(host, category, tier) exactly as the bridge's ``hostDenial`` answers.

    tier 0 = not on the bridge list (category ""), 1 or 2 as in the bridge.
    """
    data = load_bridge_denylist()
    host = str(hostname or "").lower().rstrip(".")
    if not _HOST.match(host):
        return "", UNPARSEABLE, 2
    labels = host.split(".")
    by_suffix = _matches(host, [], data["suffixes"], {})
    by_label = _matches(host, labels, {}, data["labels"])
    if any("bank" in label for label in labels):
        by_label.append("banking")
    found = by_suffix + by_label
    if not found:
        return host, "", 0
    hard = next((c for c in found if c not in data["tier1"]), None)
    if hard:
        return host, hard, 2
    return host, (by_label[0] if by_label else by_suffix[0]), 1


# ---------------------------------------------------------------- decision
def _is_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
        return True
    except ValueError:
        return all(_NUMERIC_LABEL.match(p) for p in host.split(".") if p) or ":" in host


def _checkout_path(path: str) -> bool:
    try:
        decoded = unquote(path, errors="strict")
    except UnicodeDecodeError:
        decoded = path
    if any(word in decoded for word in CHECKOUT_WORDS):
        return True
    return any(CHECKOUT_SEGMENT.match(seg) for seg in decoded.lower().split("/"))


def decide(url: str, *, committed: bool = False) -> Decision:
    """May the agent browser load ``url`` as a page?

    ``committed`` is for an address a tab already shows: the browser's own
    blank and error pages are accepted there, and nowhere else.
    """
    try:
        parts = urlsplit(str(url).strip())
        scheme = parts.scheme.lower()
        raw_host = parts.hostname or ""
        port = parts.port
    except ValueError:
        return Decision(False, "", "", UNPARSEABLE)

    if str(url).strip() in ("about:blank", "about:srcdoc"):
        return Decision(True, "about:blank", "", "")
    if committed and scheme == "chrome-error":
        return Decision(True, "chrome-error:", "", "")
    if scheme not in ("http", "https"):
        return Decision(False, scheme + ":", "", SCHEME)
    if parts.username or parts.password:
        return Decision(False, "", raw_host, "sign-in data in the address")

    try:
        host = raw_host.encode("idna").decode("ascii").lower().rstrip(".")
    except UnicodeError:
        return Decision(False, "", "", UNPARSEABLE)
    origin = f"{scheme}://{host}" + (f":{port}" if port else "")
    if not host:
        return Decision(False, "", "", UNPARSEABLE)
    if _is_literal(host):
        return Decision(False, origin, host, LITERAL)

    _, category, tier = host_denial(host)
    if tier:
        return Decision(
            False, origin if category != UNPARSEABLE else "", host, category
        )
    extra = _matches(host, host.split("."), EXTRA_SUFFIXES, EXTRA_LABELS)
    if extra:
        return Decision(False, origin, host, extra[0])
    if _checkout_path(parts.path):
        return Decision(False, origin, host, CHECKOUT)
    return Decision(True, origin, host, "")
