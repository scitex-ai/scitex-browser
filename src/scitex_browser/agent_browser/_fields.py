#!/usr/bin/env python3
"""Which fields and controls the driver leaves alone. Pure functions.

- One-time-code, 2FA and passkey fields are never read and never filled:
  those steps are the owner's.
- Payment-card fields are never read or filled, and a button that places an
  order is not pressed: purchases stay on the bridge.
- A password field's value is not shown in a snapshot. That is tidiness, not a
  barrier: whatever this profile is signed in to is readable by an agent.

The same rule strings are handed to the page script, so a value that must not
be read never leaves the page.
"""

from __future__ import annotations

import re

__all__ = ["FIELD_RULES", "field_refusal", "value_hidden", "click_refusal", "HIDDEN"]

HIDDEN = "[HIDDEN]"

# Kept to syntax that means the same in Python and in the page (JavaScript).
OTP_AUTOCOMPLETE = r"one-time-code|webauthn"
OTP_IDENT = (
    r"otp|one.?time|totp|mfa|2fa|two.?factor|two.?step|verif|passcode|passkey|"
    r"security.?code|auth.?code|sms.?code|pin.?code|token|"
    r"ninsho|ninshou|"
    r"認証|確認コード|ワンタイム|二段階|2段階|二要素|セキュリティコード|暗証|パスキー"
)
CARD_AUTOCOMPLETE = r"^cc-"
CARD_IDENT = r"card|cvv|cvc|csc|expir|カード|有効期限|口座"

FIELD_RULES = {
    "autocomplete": OTP_AUTOCOMPLETE + "|" + CARD_AUTOCOMPLETE,
    "ident": OTP_IDENT + "|" + CARD_IDENT,
    "types": ["password", "hidden", "file"],
}

PASSKEY_CONTROL = re.compile(
    r"passkey|security key|パスキー|セキュリティ ?キー|生体認証|authenticator", re.I
)
ORDER_CONTROL = re.compile(
    r"購入|注文を確定|注文する|注文確定|支払|決済|申し込みを確定|"
    r"buy now|place (your )?order|pay now|complete (purchase|order)|"
    r"confirm (purchase|order|payment)|^pay$|^buy$|^purchase$|^checkout$",
    re.I,
)
BUTTON_TYPES = ("submit", "button", "image")


def _ident(field: dict) -> str:
    keys = ("name", "id", "label", "placeholder")
    return " ".join(str(field.get(k) or "") for k in keys)


def field_refusal(field: dict) -> str:
    """Why this field is never read and never filled; "" for an ordinary one."""
    if not isinstance(field, dict):
        return "unknown field"
    ac = str(field.get("autocomplete") or "").lower()
    ident = _ident(field)
    if re.search(OTP_AUTOCOMPLETE, ac, re.I) or re.search(OTP_IDENT, ident, re.I):
        return "one-time-code, 2FA or passkey field (the owner's step)"
    if re.search(CARD_AUTOCOMPLETE, ac, re.I) or re.search(CARD_IDENT, ident, re.I):
        return "payment-card field (purchases stay on the bridge)"
    return ""


def value_hidden(field: dict) -> bool:
    """True when a snapshot must not carry this field's value."""
    if not isinstance(field, dict):
        return True
    kind = str(field.get("type") or "").lower()
    return kind in FIELD_RULES["types"] or bool(field_refusal(field))


def _is_button(control: dict) -> bool:
    tag = str(control.get("tag") or "").lower()
    kind = str(control.get("type") or "").lower()
    role = str(control.get("role") or "").lower()
    if tag == "button" or role == "button":
        return True
    return tag == "input" and kind in BUTTON_TYPES


def click_refusal(control: dict) -> str:
    """Why this control is not pressed; "" when it may be."""
    if not isinstance(control, dict):
        return "unknown control"
    label = str(control.get("label") or "").strip()
    if PASSKEY_CONTROL.search(label):
        return "passkey or security-key control (the owner's step)"
    if _is_button(control) and ORDER_CONTROL.search(label):
        return "order or payment button (purchases stay on the bridge)"
    return ""
