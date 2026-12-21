"""Fields and controls the driver leaves alone (ruling item 7)."""

import re

import pytest

from scitex_browser.agent_browser import _fields as fields


@pytest.mark.parametrize(
    "field",
    [
        {"tag": "input", "type": "text", "autocomplete": "one-time-code"},
        {"tag": "input", "type": "tel", "name": "otp"},
        {"tag": "input", "type": "text", "id": "totp_code"},
        {"tag": "input", "type": "text", "name": "mfaCode"},
        {"tag": "input", "type": "text", "label": "Verification code"},
        {"tag": "input", "type": "text", "label": "認証コード"},
        {"tag": "input", "type": "text", "placeholder": "ワンタイムパスワード"},
        {"tag": "input", "type": "text", "label": "2段階認証"},
        {"tag": "input", "type": "password", "name": "one_time_password"},
        {"tag": "input", "type": "text", "autocomplete": "username webauthn"},
    ],
)
def test_one_time_code_field_is_refused(field):
    # Arrange
    descriptor = field
    # Act
    why = fields.field_refusal(descriptor)
    # Assert
    assert "owner's step" in why


@pytest.mark.parametrize(
    "field",
    [
        {"tag": "input", "type": "text", "autocomplete": "cc-number"},
        {"tag": "input", "type": "text", "name": "cardNumber"},
        {"tag": "input", "type": "text", "label": "セキュリティコード (CVV)"},
        {"tag": "input", "type": "text", "label": "カード番号"},
    ],
)
def test_card_field_is_refused(field):
    # Arrange
    descriptor = field
    # Act
    why = fields.field_refusal(descriptor)
    # Assert
    assert why != ""


@pytest.mark.parametrize(
    "field",
    [
        {"tag": "input", "type": "text", "name": "q", "label": "検索"},
        {"tag": "input", "type": "email", "name": "email"},
        {"tag": "input", "type": "password", "name": "password"},
        {"tag": "textarea", "name": "keyword"},
    ],
)
def test_ordinary_field_may_be_filled(field):
    # Arrange
    descriptor = field
    # Act
    why = fields.field_refusal(descriptor)
    # Assert
    assert why == ""


@pytest.mark.parametrize(
    "field",
    [
        {"type": "password", "name": "password"},
        {"type": "hidden", "name": "csrf"},
        {"type": "text", "name": "otp"},
        None,
    ],
)
def test_snapshot_hides_the_value(field):
    # Arrange
    descriptor = field
    # Act
    hidden = fields.value_hidden(descriptor)
    # Assert
    assert hidden is True


@pytest.mark.parametrize(
    "control",
    [
        {"tag": "button", "label": "パスキーでログイン"},
        {"tag": "a", "label": "Sign in with a passkey"},
        {"tag": "button", "label": "Use security key"},
        {"tag": "button", "label": "注文を確定する"},
        {"tag": "input", "type": "submit", "label": "購入手続きへ"},
        {"tag": "button", "label": "Buy now"},
        {"tag": "div", "role": "button", "label": "Place your order"},
    ],
)
def test_passkey_and_order_controls_are_not_pressed(control):
    # Arrange
    descriptor = control
    # Act
    why = fields.click_refusal(descriptor)
    # Assert
    assert why != ""


@pytest.mark.parametrize(
    "control",
    [
        {"tag": "button", "label": "ログイン"},
        {"tag": "button", "label": "検索"},
        {"tag": "a", "label": "物品の購入等に係る入札公告"},
        {"tag": "a", "label": "次へ"},
        {"tag": "input", "type": "submit", "label": "Sign in"},
    ],
)
def test_ordinary_control_may_be_pressed(control):
    # Arrange
    descriptor = control
    # Act
    why = fields.click_refusal(descriptor)
    # Assert
    assert why == ""


@pytest.mark.parametrize("key", ["autocomplete", "ident"])
def test_rule_handed_to_the_page_has_no_python_only_syntax(key):
    # Arrange
    rule = fields.FIELD_RULES[key]
    # Act
    python_only = re.search(r"\(\?[P<!=#aiLmsux-]|\\[AZ]", rule)
    # Assert
    assert python_only is None
