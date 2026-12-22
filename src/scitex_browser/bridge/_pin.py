#!/usr/bin/env python3
"""The pinned hash of the extension, for `reload-extension`.

`reload-extension` makes Chrome load the unpacked extension again from the
folder `setup --stage-windows` wrote. Whoever can stage can write that folder,
so what the owner is asked to approve is named by its content: the relay
hashes the staged folder and refuses the reload unless the hash equals the
pin.

Where the pin comes from:

  repository   extension.sha256 beside the extension sources, written by
               `python _pin.py write`. A test fails when it does not match the
               sources, so every reviewed merge carries its own pin.
  relay        the copy of that file beside the relay's own _server.py, read
               once when the relay starts. It is never read from the staged
               folder, and the staged folder's location is worked out here
               (staged_dir), not read from a file.

Standard library only: this file runs beside _server.py on the browser host.
"""

import hashlib
import hmac
import json
import pathlib
import re
import subprocess
import sys
import time

HERE = pathlib.Path(__file__).resolve().parent
PIN_FILE = "extension.sha256"
RELOAD = "reload-extension"
NEWS_FILE = "whatsnew.js"
WHATS_NEW = re.compile(
    r'^export const WHATS_NEW = \{ version: "([\d.]+)", text: "([^"\\\n]{1,200})" \};$',
    re.M,
)
SHA = re.compile(r"^[0-9a-f]{64}$")
VERSION = re.compile(r"^\d+(\.\d+){1,3}$")
POWERSHELL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"


def tree_sha256(root, keep=None):
    """SHA-256 over a folder: every file, sorted by path; path and content.

    ``keep``: a dict whose keys are relative paths; the bytes that were hashed
    for them are put into it, so a caller reads exactly what the hash covers.
    """
    root = pathlib.Path(root)
    files = sorted(
        (p.relative_to(root).as_posix(), p) for p in root.rglob("*") if p.is_file()
    )
    if not files:
        raise ValueError("no files")
    h = hashlib.sha256()
    for rel, p in files:
        name = rel.encode("utf-8")
        body = p.read_bytes()
        if keep is not None and rel in keep:
            keep[rel] = body
        h.update(b"%d:%s:%d:" % (len(name), name, len(body)))
        h.update(body)
    return h.hexdigest()


def read_pin(path):
    """The pinned hash in ``path`` (its first word), or "" when there is none."""
    try:
        word = pathlib.Path(path).read_text().split()[0]
    except (OSError, IndexError, UnicodeDecodeError):
        return ""
    return word if SHA.match(word) else ""


def staged_dir(run=subprocess.run):
    """The folder Chrome loads the extension from, or None.

    %USERPROFILE%\\scitex-browser-bridge\\extension as seen from WSL: the place
    `setup --stage-windows` writes.
    """
    try:
        home = run(
            [POWERSHELL, "-NoProfile", "-Command", "$env:USERPROFILE"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            cwd="/mnt/c",
            timeout=20,
        )
        home = home.stdout.decode().strip()
        if not home:
            return None
        win = run(["wslpath", home], capture_output=True, timeout=10)
        win = win.stdout.decode().strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return pathlib.Path(win) / "scitex-browser-bridge" / "extension" if win else None


def staged_version(root):
    """The version the staged manifest declares, or ""."""
    try:
        told = json.loads((pathlib.Path(root) / "manifest.json").read_text())
        told = told.get("version")
    except (OSError, ValueError, AttributeError):
        return ""
    return told if isinstance(told, str) and VERSION.match(told) else ""


def whats_new(body, version):
    """The staged version's own line on what it changes, or "".

    ``body``: the bytes of whatsnew.js. The file is not run: one line of one
    exact form is read. "" unless it is for ``version`` and is short, printable
    and on one line; the question then shows the version numbers alone.
    """
    try:
        m = WHATS_NEW.search((body or b"").decode("utf-8"))
    except UnicodeDecodeError:
        return ""
    if not m or not version or m.group(1) != version or not m.group(2).isprintable():
        return ""
    return m.group(2)


def reload_check(locate, pin):
    """Hash the staged folder now and compare it with the pin.

    Returns {"staged", "staged_version", "whats_new", "pinned", "error"}.
    "error" is "" only when the folder exists and its hash equals the pin, and
    only then is "whats_new" filled, from the bytes that were hashed.
    """
    out = {
        "staged": "",
        "staged_version": "",
        "whats_new": "",
        "pinned": pin or "",
        "error": "",
    }
    if not pin:
        out["error"] = (
            "denied: this bridge has no pinned extension hash; reload refused"
        )
        return out
    root = locate()
    if root is None or not (pathlib.Path(root) / "manifest.json").is_file():
        out["error"] = (
            "denied: no staged extension folder on the browser host "
            "(run setup --stage-windows)"
        )
        return out
    read = {NEWS_FILE: b""}
    try:
        out["staged"] = tree_sha256(root, read)
    except (OSError, ValueError):
        out["error"] = "denied: the staged extension folder could not be read"
        return out
    out["staged_version"] = staged_version(root)
    if not hmac.compare_digest(out["staged"], pin):
        out["error"] = (
            "denied: the staged extension is not the reviewed version pinned in "
            "this bridge (staged %s, pinned %s); reload refused"
            % (out["staged"][:12], pin[:12])
        )
    else:
        out["whats_new"] = whats_new(read[NEWS_FILE], out["staged_version"])
    return out


def reload_record(stage, agent, version, check):
    """The audit line for a reload decision the relay made."""
    rec = {
        "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "cmd": RELOAD,
        "stage": stage,
        "ok": stage == "go",
        "agent": str(agent)[:60],
        "version": version,
        "staged_version": check["staged_version"],
        "staged_sha256": check["staged"],
        "pinned_sha256": check["pinned"],
    }
    if check["error"]:
        rec["error"] = check["error"][:200]
    return rec


def main(argv=None):
    """`_pin.py print|write|check`: the pin of the extension beside this file."""
    mode = (argv if argv is not None else sys.argv[1:] or ["print"])[0]
    now = tree_sha256(HERE / "extension")
    if mode == "write":
        (HERE / PIN_FILE).write_text(now + "  extension\n")
    if mode == "check" and read_pin(HERE / PIN_FILE) != now:
        sys.stderr.write("extension.sha256 is stale: run `python _pin.py write`\n")
        return 1
    sys.stdout.write(now + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
