"""Resolve job credentials issued by the bridge administrator."""

import hashlib
import hmac
import json
import re
import time

_NAME = re.compile(r"[a-zA-Z0-9_-]{1,60}\Z")
_JOB_COMMANDS = {
    "ask-browser",
    "approvals",
    "snapshot",
    "wait",
    "click",
    "fill",
    "open",
    "save-pdf",
    "print-page",
}


def valid_agent_name(value):
    return isinstance(value, str) and _NAME.fullmatch(value) is not None


def task_text(value):
    """A short plain label for the side panel."""
    return " ".join(str(value or "").split())[:100]


def verified_job(state_dir, proof):
    """Read the registered job and the name it is authorized to use."""
    if not isinstance(proof, dict):
        return None
    key, secret = proof.get("id"), proof.get("token")
    if not isinstance(key, str) or not _NAME.fullmatch(key):
        return None
    if not isinstance(secret, str) or not 32 <= len(secret) <= 256:
        return None
    try:
        registry = json.loads((state_dir / "job-credentials.json").read_text())
    except (OSError, ValueError):
        return None
    entry = registry.get(key) if isinstance(registry, dict) else None
    if not isinstance(entry, dict):
        return None
    token, agent, until = (entry.get(k) for k in ("sha256", "agent", "until"))
    if not isinstance(token, str) or not hmac.compare_digest(
        token.encode(), hashlib.sha256(secret.encode()).hexdigest().encode()
    ):
        return None
    if not valid_agent_name(agent):
        return None
    if type(until) is not int or not time.time() * 1000 < until <= 9007199254740991:
        return None
    task = task_text(entry.get("task"))
    return {"id": key, "agent": agent, "task": task, "until": until} if task else None


def legacy_agent(state_dir, name):
    """Use the configured list once setup has installed it."""
    try:
        agents = json.loads((state_dir / "legacy-agents.json").read_text())
    except FileNotFoundError:
        return True
    except (OSError, ValueError):
        return False
    return isinstance(agents, list) and name in agents


def agent_access(state_dir, cmd, name, proof):
    """Return whether to relay a command and the verified job, if present."""
    if proof is not None:
        job = verified_job(state_dir, proof)
        if (
            job is None
            or job["agent"] != name
            or not isinstance(cmd, str)
            or cmd not in _JOB_COMMANDS
        ):
            return False, None
        return True, job
    if cmd == "bridge-status":
        return True, None
    return (
        valid_agent_name(name)
        and cmd != "ask-browser"
        and legacy_agent(state_dir, name),
        None,
    )
