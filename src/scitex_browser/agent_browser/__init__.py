"""Dedicated agent browser: a separate research profile over loopback DevTools.

Isolation, not concealment: see ``README.md`` in this directory.
"""

from ._fields import click_refusal, field_refusal
from ._policy import Decision, PolicyError, decide
from ._profile import AgentBrowserError, check_profile_path, require_loopback

__all__ = [
    "AgentBrowserError",
    "Decision",
    "PolicyError",
    "check_profile_path",
    "click_refusal",
    "decide",
    "field_refusal",
    "require_loopback",
]
