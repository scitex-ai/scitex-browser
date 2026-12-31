#!/usr/bin/env python3
"""Start-up checks: the profile directory, the DevTools bind, the launch line.

Every check refuses (raises ``AgentBrowserError``) rather than repairs.

- The profile is a directory named ``scitex-browser/agent-research-profile``
  and nothing else: no default or everyday browser profile can carry that
  name, and a link that leads into one is followed and refused.
- Cookies and saved passwords are files inside the profile directory, sealed
  with a key kept in the same directory. A separate directory therefore has
  its own, and cannot read another profile's. The checks below make sure the
  directory really is separate (no links out of it) and that no browser
  account is signed in to it, because Sync is the one channel that would
  carry data in from elsewhere.
- DevTools is bound to 127.0.0.1 and nowhere else.
"""

from __future__ import annotations

import json
import socket
from pathlib import Path

from ..flows._dedicated_profile import DedicatedProfileError, _refuse_default_profile

__all__ = [
    "AgentBrowserError",
    "PROFILE_NAME",
    "PROFILE_PARENT",
    "LOOPBACK",
    "AGENT_ARGS",
    "check_profile_path",
    "check_profile_dir",
    "sync_refusal",
    "require_loopback",
    "check_argv",
    "local_addresses",
    "exposed_on",
]

PROFILE_PARENT = "scitex-browser"
PROFILE_NAME = "agent-research-profile"
LOOPBACK = "127.0.0.1"

# Added to the launcher's own flags (which carry the loopback bind).
AGENT_ARGS = (
    "--disable-sync",
    "--allow-browser-signin=false",
    "--disable-extensions",
)

# A path with any of these directory names belongs to a browser's own data.
_BROWSER_DIRS = {
    "user data",
    "google-chrome",
    "google-chrome-beta",
    "google-chrome-unstable",
    "chromium",
    "microsoft-edge",
    "bravesoftware",
    "brave-browser",
    "vivaldi",
    "opera software",
    ".mozilla",
    "firefox",
}
_BROWSER_PAIRS = {
    ("google", "chrome"),
    ("google", "chrome beta"),
    ("google", "chrome sxs"),
    ("microsoft", "edge"),
    ("mozilla", "firefox"),
}
# Files that hold cookies, saved passwords and the key that seals them.
_CREDENTIAL_ENTRIES = (
    "Local State",
    "Default",
    "Default/Login Data",
    "Default/Login Data For Account",
    "Default/Cookies",
    "Default/Network",
    "Default/Network/Cookies",
    "Default/Web Data",
    "Default/Preferences",
)


class AgentBrowserError(RuntimeError):
    """The agent browser refuses to start or to go on."""


def _segments(path: str) -> list[str]:
    return [s for s in str(path).replace("\\", "/").lower().split("/") if s]


def _absolute(path: str) -> bool:
    text = str(path)
    windows = len(text) > 2 and text[1] == ":" and text[2] in "\\/"
    return text.startswith("/") or windows


def check_profile_path(user_data_dir: str) -> None:
    """Refuse any path that is not the dedicated agent profile directory."""
    text = str(user_data_dir or "")
    if not text or not _absolute(text):
        raise AgentBrowserError("profile path must be absolute")
    try:
        _refuse_default_profile(text)
    except DedicatedProfileError as exc:
        raise AgentBrowserError(str(exc)) from exc
    parts = _segments(text)
    if ".." in parts or "." in parts:
        raise AgentBrowserError("profile path must not contain '..'")
    pairs = set(zip(parts, parts[1:]))
    if _BROWSER_DIRS & set(parts) or _BROWSER_PAIRS & pairs:
        raise AgentBrowserError(
            "refusing a path inside a browser's own data directory: the agent "
            "browser never uses an everyday profile"
        )
    if parts[-2:] != [PROFILE_PARENT, PROFILE_NAME]:
        raise AgentBrowserError(
            f"the profile directory must be named {PROFILE_PARENT}/{PROFILE_NAME}"
        )


def sync_refusal(preferences: dict) -> str:
    """Why a profile's Preferences show a browser account or Sync; "" if none."""
    if not isinstance(preferences, dict):
        return "preferences not understood"
    if preferences.get("account_info"):
        return "a browser account is signed in to this profile"
    google = preferences.get("google")
    services = google.get("services") if isinstance(google, dict) else None
    if isinstance(services, dict) and services.get("consented_to_sync"):
        return "Sync is switched on in this profile"
    sync = preferences.get("sync")
    if isinstance(sync, dict) and sync.get("has_setup_completed"):
        return "Sync is switched on in this profile"
    return ""


def check_profile_dir(local: Path) -> None:
    """Checks on the directory itself (``local`` is readable by this process)."""
    local = Path(local)
    if not local.is_dir():
        raise AgentBrowserError(f"profile directory does not exist: {local}")
    real = local.resolve()
    check_profile_path(str(real))
    for name in _CREDENTIAL_ENTRIES:
        entry = local / name
        if entry.is_symlink():
            raise AgentBrowserError(f"refusing a link inside the profile: {name}")
        if entry.exists() and real not in entry.resolve().parents:
            raise AgentBrowserError(f"profile entry leads outside it: {name}")
    for prefs in sorted(local.glob("*/Preferences")):
        try:
            data = json.loads(prefs.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise AgentBrowserError(
                f"cannot read {prefs.parent.name}/Preferences"
            ) from exc
        why = sync_refusal(data)
        if why:
            raise AgentBrowserError(
                f"{why} ({prefs.parent.name}); sign the browser account out of "
                "the agent profile before it is used"
            )


def require_loopback(address: str) -> str:
    """Only 127.0.0.1 is accepted as the DevTools bind address."""
    if str(address).strip() != LOOPBACK:
        raise AgentBrowserError(
            f"DevTools must listen on {LOOPBACK} only; refusing {address!r}"
        )
    return LOOPBACK


def _values(argv: list, flag: str) -> list[str]:
    return [a[len(flag) + 1 :] for a in argv if a.startswith(flag + "=")]


def check_argv(argv: list) -> None:
    """Last gate before the browser process is started: inspect the real line."""
    args = [str(a) for a in argv]
    binds = _values(args, "--remote-debugging-address")
    if len(binds) != 1:
        raise AgentBrowserError("launch line must name the DevTools bind once")
    require_loopback(binds[0])
    if any(a.startswith("--remote-debugging-pipe") for a in args):
        raise AgentBrowserError("launch line must not use a DevTools pipe")
    if any(a.startswith("--remote-allow-origins") for a in args):
        raise AgentBrowserError("launch line must not widen DevTools origins")
    if len(_values(args, "--remote-debugging-port")) != 1:
        raise AgentBrowserError("launch line must name the DevTools port once")
    dirs = _values(args, "--user-data-dir")
    if len(dirs) != 1:
        raise AgentBrowserError("launch line must name the profile once")
    check_profile_path(dirs[0])
    if any(a.startswith("--profile-directory") for a in args):
        raise AgentBrowserError("launch line must not pick another profile")
    missing = [a for a in AGENT_ARGS if a not in args]
    if missing:
        raise AgentBrowserError(f"launch line lacks {missing}")


def local_addresses() -> list[str]:
    """This machine's own non-loopback IPv4 addresses (no packet is sent)."""
    found: set[str] = set()
    try:
        infos = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
        found.update(info[4][0] for info in infos)
    except OSError:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 9))  # UDP connect: routing only
            found.add(probe.getsockname()[0])
    except OSError:
        pass
    return sorted(a for a in found if not a.startswith("127."))


def exposed_on(port: int, addresses: list | None = None, timeout: float = 1.0) -> list:
    """Non-loopback addresses of this machine on which ``port`` accepts."""
    hits = []
    for address in local_addresses() if addresses is None else addresses:
        try:
            with socket.create_connection((address, port), timeout=timeout):
                hits.append(address)
        except OSError:
            continue
    return hits
