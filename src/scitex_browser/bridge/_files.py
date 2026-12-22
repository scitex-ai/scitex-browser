#!/usr/bin/env python3
"""Images and documents the owner sends from the side-panel chat, for agents.

Only the paired extension connection reaches this (see `_server.py`). A file
arrives as base64 in one message and is saved under

    <state dir>/inbox-files/<milliseconds>-<n>.<png|jpg|webp>
    <state dir>/inbox-files/<milliseconds>-<n>-<name>.<pdf|txt|docx|...>

with mode 0600 in a 0700 directory, by exclusive create. An image's name is
made here. A document keeps a cleaned part of its own name (`document_name`):
letters, digits, `-` and `_` only, behind the relay's own prefix, so it can
name no other directory and no other file.

The type is told by the bytes. Images: PNG, JPEG, WebP. Documents: a PDF, plain
UTF-8 or Shift_JIS text, or a macro-free docx/xlsx/pptx, and the name's extension must
agree; HTML, SVG, scripts and programs are refused. The extension decides the
same (files.js) before it sends; this is the check that counts. A saved file
is never opened, unpacked, run or sent anywhere by the relay: its path is
listed in the inbox record, and an agent reads the file itself. Old files are
removed beyond `FILES_KEEP`.
"""

import base64
import binascii
import io
import os
import re
import time
import unicodedata
import zipfile

IMAGE_MAX_BYTES = 4 * 1024 * 1024
IMAGES_MAX = 4
FILES_KEEP = 40
FILES_DIR = "inbox-files"
SUFFIX = {"png": ".png", "jpeg": ".jpg", "webp": ".webp"}
SAVED = re.compile(r"^\d{13}-\d+[-.]")  # the names made here; nothing else is removed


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
    """Remove the oldest saved files beyond `keep`. Returns how many went."""
    try:
        names = sorted(n for n in os.listdir(folder) if SAVED.match(n))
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
    return _save(state_dir, seq, SUFFIX[kind], data, now)


def _save(state_dir, seq, tail, data, now):
    folder = os.path.join(str(state_dir), FILES_DIR)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    os.chmod(folder, 0o700)
    stamp = int((time.time() if now is None else now) * 1000)
    path = os.path.join(folder, "%013d-%d%s" % (stamp, int(seq), tail))
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    prune_files(folder)
    return path


# ---------------------------------------------------------------- documents
DOC_MAX_BYTES = 5 * 1024 * 1024  # as base64 it fits one message (MAX_SIZE)
DOC_SUFFIX = {
    ".pdf": "pdf",
    ".txt": "text",
    ".md": "text",
    ".csv": "text",
    ".tsv": "text",
    ".json": "text",
    ".log": "text",
    ".yaml": "text",
    ".yml": "text",
    ".docx": "docx",
    ".xlsx": "xlsx",
    ".pptx": "pptx",
}
OFFICE = {"word/": "docx", "xl/": "xlsx", "ppt/": "pptx"}
STEM_MAX = 40
MACRO = re.compile(r"(^|/)vba[^/]*$|(^|/)macrosheets/", re.I)
PAGE = re.compile(
    r"\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->).)*-->\s*)*"
    r"<(?:!doctype\s+(?:html|svg)|(?:html|head|body|script|svg)\b)",
    re.I | re.S,
)


def _office_kind(data):
    """'docx', 'xlsx' or 'pptx' from the names a ZIP lists; '' otherwise."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            names = z.namelist()  # the directory only; no entry is unpacked
    except Exception:  # damaged on purpose or not: whatever it raises, refused
        return ""
    if "[Content_Types].xml" not in names or any(MACRO.search(n) for n in names):
        return ""
    kinds = [k for d, k in OFFICE.items() if any(n.startswith(d) for n in names)]
    return kinds[0] if len(kinds) == 1 else ""


CONTROL = re.compile(r"[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f]")


def _decode_text(data):
    """UTF-8, else Shift_JIS without control characters (Japanese Excel); None if neither."""
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        pass
    try:
        text = data.decode("cp932")
    except UnicodeDecodeError:
        return None
    return None if CONTROL.search(text) else text


def sniff_document(data):
    """'pdf', 'text', 'docx', 'xlsx' or 'pptx' from the bytes; '' for anything else."""
    if data[:5] == b"%PDF-":
        return "pdf"
    if data[:4] == b"PK\x03\x04":
        return _office_kind(data)
    if not data or b"\x00" in data or data[:4] == b"\x7fELF" or sniff_image(data):
        return ""
    text = _decode_text(data)
    if text is None:
        return ""
    head = text.lstrip("\ufeff")[:1024]
    return "" if head.startswith("#!") or PAGE.match(head) else "text"


def document_name(name):
    """(stem, suffix) that are safe in a file name; suffix '' when it is not taken.

    The stem keeps letters, digits, `-` and `_` of any script (so he and the
    agent recognise the file); everything else, separators, dots, spaces and
    control characters included, becomes `_`.
    """
    text = name if isinstance(name, str) else ""
    text = re.split(r"[\\/]", text)[-1].strip()
    stem, dot, ext = text.rpartition(".")
    suffix = "." + ext.lower() if dot else ""
    stem = unicodedata.normalize("NFC", stem)[:STEM_MAX]
    stem = re.sub(r"[^\w-]+", "_", stem).strip("_-")
    return stem or "file", suffix if suffix in DOC_SUFFIX else ""


def decode_document(name, text):
    """(suffix, bytes) when the name and the content agree; ('', b'') otherwise."""
    suffix = document_name(name)[1]
    if not suffix or not isinstance(text, str):
        return "", b""
    if len(text) > DOC_MAX_BYTES * 4 // 3 + 4:
        return "", b""
    try:
        data = base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        return "", b""
    if not 1 <= len(data) <= DOC_MAX_BYTES:
        return "", b""
    if sniff_document(data) != DOC_SUFFIX[suffix]:
        return "", b""
    return suffix, data


def save_document(state_dir, name, text, seq, now=None):
    """Save one document; returns its path as a string, or '' when it is refused."""
    suffix, data = decode_document(name, text)
    if not suffix:
        return ""
    return _save(state_dir, seq, "-" + document_name(name)[0] + suffix, data, now)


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
