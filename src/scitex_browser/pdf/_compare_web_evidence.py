"""Compare the printed text of two captures of the same web page."""

import json
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from html import escape
from pathlib import Path
from tempfile import TemporaryDirectory

from ._capture_record import read_capture


def _printed_lines(pdf, pymupdf):
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        lines = [
            line
            for page in document
            for raw_line in page.get_text(sort=True).splitlines()
            if (line := " ".join(raw_line.split()))
        ]
    if not lines:
        raise ValueError("A source PDF has no selectable text to compare.")
    return lines


def _details(record):
    captured_at = record.get("captured_at")
    try:
        timestamp = datetime.fromisoformat(captured_at)
    except (TypeError, ValueError) as error:
        raise ValueError("The capture record needs a UTC capture time.") from error
    if timestamp.utcoffset() != timedelta(0):
        raise ValueError("The capture record needs a UTC capture time.")
    return {
        "captured_at": captured_at,
        "sha256": record["files"]["source.pdf"]["sha256"],
    }


def _html_report(report):
    address = escape(report["url"])
    before = escape(report["before"]["captured_at"])
    after = escape(report["after"]["captured_at"])
    newline = "\n"
    rows = "".join(
        f"<tr><td>{escape(newline.join(change['removed']))}</td>"
        f"<td>{escape(newline.join(change['added']))}</td></tr>"
        for change in report["changes"]
    )
    if not rows:
        rows = '<tr><td colspan="2">No changes in selectable text.</td></tr>'
    return f"""<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Saved page comparison</title>
<style>
body {{ font: 1rem/1.5 system-ui, sans-serif; margin: 2rem auto; padding: 0 1rem;
        max-width: 76rem; color: #182638; background: white; }}
table {{ width: 100%; border-collapse: collapse; table-layout: fixed; }}
th, td {{ text-align: left; vertical-align: top; padding: .8rem; border: 1px solid #bac3ce;
          overflow-wrap: anywhere; }}
td {{ white-space: pre-wrap; }}
td:first-child:not([colspan]) {{ background: #fff0f0; }}
td:nth-child(2) {{ background: #eaf8ef; }}
p {{ overflow-wrap: anywhere; }}
</style>
<h1>Saved page comparison</h1>
<p>{address}</p>
<table>
  <thead><tr><th scope="col">Removed from {before}</th>
  <th scope="col">Added in {after}</th></tr></thead>
  <tbody>{rows}</tbody>
</table>
</html>
"""


def compare_web_evidence(
    before_dir: str | Path,
    after_dir: str | Path,
    output_dir: str | Path,
) -> Path:
    """Write side-by-side HTML and JSON reports for two web evidence bundles.

    Pass the older capture first and the newer one second. Both must have the
    same final URL and an original PDF matching its capture record. The
    comparison uses selectable printed text and ignores spacing changes within
    a line. Install the optional PyMuPDF backend to extract that text.
    """
    before, older_pdf = read_capture(before_dir)
    after, newer_pdf = read_capture(after_dir)
    if before["url"] != after["url"]:
        raise ValueError("Web evidence bundles must have the same final URL.")
    try:
        import pymupdf
    except ImportError as error:
        raise RuntimeError("Install PyMuPDF separately to compare captures.") from error

    older_lines = _printed_lines(older_pdf, pymupdf)
    newer_lines = _printed_lines(newer_pdf, pymupdf)
    matcher = SequenceMatcher(None, older_lines, newer_lines, autojunk=False)
    report = {
        "url": before["url"],
        "before": _details(before),
        "after": _details(after),
        "changes": [
            {"removed": older_lines[i:j], "added": newer_lines[k:l]}
            for operation, i, j, k, l in matcher.get_opcodes()
            if operation != "equal"
        ],
    }

    output = Path(output_dir).expanduser().absolute()
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent, prefix=".web-comparison-") as tmp:
        staged = Path(tmp) / "report"
        staged.mkdir(mode=0o700)
        (staged / "comparison.html").write_text(_html_report(report), encoding="utf-8")
        (staged / "comparison.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        if output.exists() or output.is_symlink():
            raise FileExistsError(output)
        staged.rename(output)
    return output
