"""Read-only reporting of the operator’s active browser permissions."""

import datetime
import time

from ._host import call


def unlocked_lines(unlocked, label="unlocked", detailed=False):
    """`unlocked: <host> until HH:MM` for each site the owner has unlocked."""
    out = []
    for u in unlocked if isinstance(unlocked, list) else []:
        try:
            end = datetime.datetime.fromtimestamp(u["until"] / 1000)
            when = (
                end.astimezone().strftime("%H:%M %Z")
                if detailed
                else end.strftime("%H:%M")
            )
            tab = (
                " (tab %d)" % u["tabId"]
                if detailed and type(u.get("tabId")) is int
                else ""
            )
            out.append("%s: %s%s until %s" % (label, u["host"], tab, when))
        except (KeyError, TypeError, ValueError, OverflowError, OSError):
            continue
    return out


def watch_permission(
    cfg, timeout, host="", tab=None, ask=None, sleep=time.sleep, clock=time.monotonic
):
    """Wait on read-only status, using the same access as an ordinary status call."""
    ask = ask or call
    end = clock() + timeout
    previous = None
    while clock() < end:
        status = ask(
            cfg, "status", {"cmd": "bridge-status"}, min(5, max(1, int(end - clock())))
        )
        if not status.get("ok"):
            return status
        if status.get("extension_connected"):
            current = {
                (key, row["host"], row.get("tabId"), row["until"]): (key, row)
                for key in ("unlocked", "no_ask")
                for row in status.get(key, [])
                if (not host or row["host"].lower() == host)
                and (tab is None or row.get("tabId") == tab)
            }
            for identity, (key, row) in current.items():
                if (previous is None and (host or tab is not None)) or (
                    previous is not None and identity not in previous
                ):
                    return {"ok": True, key: [row]}
            previous = current
        elif previous is None:
            previous = {}
        sleep(max(0, min(3, end - clock())))
    return {"ok": False, "error": "no matching browser permission before the timeout"}
