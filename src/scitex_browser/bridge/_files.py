#!/usr/bin/env python3
"""Images the owner sends from the side-panel chat, saved for agents.

Only the paired extension connection reaches this (see `_server.py`). An
image arrives as base64 in one message and is saved under

    <state dir>/inbox-files/<milliseconds>-<n>.<png|jpg|webp>

with mode 0600 in a 0700 directory. The name is made here; nothing the sender
supplied is used in the path. The type is told by the file's first bytes, and
only PNG, JPEG and WebP are kept. A saved file is never opened, run or sent
anywhere by the relay: its path is listed in the inbox record, and an agent
reads the file itself. Old files are removed beyond `FILES_KEEP`.
"""

import base64
import binascii
import os
import time

IMAGE_MAX_BYTES = 4 * 1024 * 1024
IMAGES_MAX = 4
FILES_KEEP = 40
FILES_DIR = "inbox-files"
SUFFIX = {"png": ".png", "jpeg": ".jpg", "webp": ".webp"}


def sniff_image(data):
    """'png', 'jpeg' or 'webp' from the first bytes; '' for anything else."""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return ""


def decode_image(text):
    """(kind, bytes) for an acceptable image sent as base64; ('', b'') otherwise."""
    if not isinstance(text, str) or len(text) > IMAGE_MAX_BYTES * 4 // 3 + 4:
        return "", b""
    try:
        data = base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        return "", b""
    if not 12 <= len(data) <= IMAGE_MAX_BYTES:
        return "", b""
    kind = sniff_image(data)
    return (kind, data) if kind else ("", b"")


def prune_files(folder, keep=FILES_KEEP):
    """Remove the oldest saved images beyond `keep`. Returns how many went."""
    try:
        names = sorted(
            n for n in os.listdir(folder) if n.endswith(tuple(SUFFIX.values()))
        )
    except OSError:
        return 0
    gone = 0
    for name in names[: max(0, len(names) - keep)]:
        try:
            os.unlink(os.path.join(folder, name))
            gone += 1
        except OSError:
            pass
    return gone


def save_image(state_dir, text, seq, now=None):
    """Save one image; returns its path as a string, or '' when it is refused."""
    kind, data = decode_image(text)
    if not kind:
        return ""
    folder = os.path.join(str(state_dir), FILES_DIR)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    os.chmod(folder, 0o700)
    stamp = int((time.time() if now is None else now) * 1000)
    path = os.path.join(folder, "%013d-%d%s" % (stamp, int(seq), SUFFIX[kind]))
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    prune_files(folder)
    return path


def claim_files(pending, ids):
    """The saved paths for the ids a chat line names, in order; empties `pending`."""
    out = []
    for key in ids if isinstance(ids, list) else []:
        path = pending.get(str(key)[:40])
        if path and path not in out:
            out.append(path)
    pending.clear()
    return out[:IMAGES_MAX]


# Private files on the browser host: mode 0600, from the first byte.
def _write_private(path, text):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.chmod(path, 0o600)


def _append_private(path, line):
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    with os.fdopen(fd, "a") as f:
        f.write(line + "\n")
