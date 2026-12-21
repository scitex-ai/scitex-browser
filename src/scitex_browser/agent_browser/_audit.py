#!/usr/bin/env python3
"""Audit log of the agent browser: one JSON line per event, mode 0600.

A line holds the time, the agent, the job, the action and the origin
(scheme://host[:port]). It has no place for a typed value, a cookie, a path or
a query string: ``write`` raises on any field outside ``FIELDS``.
"""

from __future__ import annotations

import datetime
import json
import os
from pathlib import Path

__all__ = ["Audit", "FIELDS"]

# Everything a line may carry besides ts / agent / job / action.
FIELDS = frozenset({"origin", "host", "category", "reason", "target", "tab", "result"})
_MAX = 200


class Audit:
    def __init__(self, path: Path, agent: str, job: str = ""):
        self.path = Path(path)
        self.agent = agent or "unknown"
        self.job = job

    def write(self, action: str, **fields) -> dict:
        unknown = set(fields) - FIELDS
        if unknown:
            raise ValueError(f"audit line cannot carry {sorted(unknown)}")
        now = datetime.datetime.now(datetime.timezone.utc)
        entry = {
            "ts": now.isoformat(timespec="seconds"),
            "agent": self.agent,
            "job": self.job,
            "action": str(action),
        }
        entry.update(
            {k: str(v)[:_MAX] for k, v in fields.items() if v not in ("", None)}
        )
        self.path.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(self.path.parent, 0o700)
        fd = os.open(self.path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return entry
