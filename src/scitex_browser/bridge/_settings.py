"""Local Bridge configuration, caller label and audit log."""

import datetime
import json
import os
import pathlib
import socket

ENV = "SCITEX_BROWSER_BRIDGE_"
LOCAL = pathlib.Path("~/.scitex/browser/bridge").expanduser()


def load_config():
    """Local, uncommitted settings: file first, environment on top."""
    cfg = {}
    try:
        cfg = json.loads((LOCAL / "config.json").read_text())
    except (OSError, ValueError):
        pass
    env = os.environ
    agents = env.get(ENV + "AGENTS")
    return {
        "ssh_host": env.get(ENV + "SSH_HOST") or cfg.get("ssh_host") or "",
        "agents": [a.strip() for a in agents.split(",") if a.strip()]
        if agents
        else list(cfg.get("agents") or []),
        "default_agent": env.get(ENV + "DEFAULT_AGENT")
        or cfg.get("default_agent")
        or "",
        "dir": env.get(ENV + "DIR") or cfg.get("dir") or "~/.scitex/browser/bridge",
        "port": int(env.get(ENV + "PORT") or cfg.get("port") or 9344),
        "audit": pathlib.Path(
            env.get(ENV + "AUDIT") or cfg.get("audit") or str(LOCAL / "audit.jsonl")
        ).expanduser(),
    }


def agent_id():
    return os.environ.get("SCITEX_CARDS_AGENT_ID")


def audit(path, entry):
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    entry = {
        "ts": datetime.datetime.now(datetime.timezone.utc).isoformat(
            timespec="seconds"
        ),
        "agent": agent_id(),
        "from": socket.gethostname(),
        **entry,
    }
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    with os.fdopen(fd, "a") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")
