"""Pair the local browser and maintain relay credentials."""

import hashlib
import hmac
import os
import secrets
import time

try:
    from ._files import _write_private
except ImportError:  # run as a script on the browser host
    from _files import _write_private


def read_or_create_token(path):
    if not path.exists():
        _write_private(path, secrets.token_urlsafe(32))
    os.chmod(path, 0o600)
    return path.read_text().strip()


def digest(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


def pairing_open(state_dir):
    """True while `pair-until` holds a time in the future."""
    try:
        return float((state_dir / "pair-until").read_text().strip()) > time.time()
    except (OSError, ValueError):
        return False


def extension_accepted(state_dir, hello):
    """Decide an extension hello. Returns True, and pairs if the window is open."""
    token = str(hello.get("token", ""))
    if len(token) < 32:
        return False
    stored = state_dir / "ext.token.sha256"
    if hello.get("pair") is True and pairing_open(state_dir):
        _write_private(stored, digest(token))
        (state_dir / "pair-until").unlink(missing_ok=True)  # one pairing per window
        return True
    try:
        want = stored.read_text().strip()
    except OSError:
        return False
    return bool(want) and hmac.compare_digest(digest(token), want)
