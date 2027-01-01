"""Status and watch report both kinds of owner permission."""

import asyncio
import json
import time

from test__server import _agent, live, paired  # noqa: F401

from scitex_browser.bridge import _status


async def test_status_reports_active_no_ask_beside_a_site_unlock(paired):  # noqa: F811
    # Arrange
    _, port, ext = paired
    until = int((time.time() + 60) * 1000)
    unlock = {"host": "mail.example.test", "until": until, "tabId": 5}
    no_ask = {"host": "shop.example.test", "until": until, "tabId": 8}
    ended = {"host": "old.example.test", "until": 10, "tabId": 9}

    # Act
    await ext.send(json.dumps({"type": "unlocks", "unlocks": [unlock]}))
    await ext.send(json.dumps({"type": "no-asks", "noAsks": [no_ask, ended]}))
    await asyncio.sleep(0.05)
    res, _ = await _agent(port, {"cmd": "bridge-status"})

    # Assert
    assert (res["unlocked"], res["no_ask"]) == ([unlock], [no_ask])


async def test_status_drops_no_ask_when_extension_disconnects(paired):  # noqa: F811
    # Arrange
    _, port, ext = paired
    until = int((time.time() + 60) * 1000)
    row = {"host": "shop.example.test", "until": until, "tabId": 8}
    await ext.send(json.dumps({"type": "no-asks", "noAsks": [row]}))

    # Act
    await ext.close()
    res, _ = await _agent(port, {"cmd": "bridge-status"})

    # Assert
    assert (res["extension_connected"], res["no_ask"]) == (False, [])


def test_watch_announces_a_new_permission_once():
    # Arrange
    existing = {"host": "mail.example.test", "tabId": 1, "until": 23456}
    new = {"host": "shop.example.test", "tabId": 2, "until": 23457}
    initial = {"ok": True, "extension_connected": True, "unlocked": [existing]}
    replies = iter([initial, {**initial, "no_ask": [new]}])
    requests = []

    def ask(_, action, req, timeout):
        requests.append((action, req, timeout))
        return next(replies)

    # Act
    res = _status.watch_permission(
        {}, 10, ask=ask, sleep=lambda _: None, clock=lambda: 0
    )

    # Assert
    assert (res, requests) == (
        {"ok": True, "no_ask": [new]},
        [("status", {"cmd": "bridge-status"}, 5)] * 2,
    )


def test_watch_with_a_host_can_show_an_existing_permission():
    # Arrange
    row = {"host": "shop.example.test", "tabId": 2, "until": 23456}
    initial = {"ok": True, "extension_connected": True, "no_ask": [row]}

    # Act
    result = _status.watch_permission({}, 10, row["host"], ask=lambda *_: initial)

    # Assert
    assert result == {"ok": True, "no_ask": [row]}
