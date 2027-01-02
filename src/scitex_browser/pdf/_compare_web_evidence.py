"""Compare the printed text of two captures of the same web page."""

import json
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from html import escape
from pathlib import Path
from tempfile import TemporaryDirectory

from ._capture_record import read_capture
from ._comparison_preview import marked_pages, printed_lines


def _bundle(path):
    path = Path(path).expanduser()
    if path.is_dir():
        return path
    if path.name in {"capture.json", "source.pdf"} and path.is_file():
        return path.parent
    raise ValueError(f"Supply a capture folder, source.pdf, or capture.json: {path}")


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


def _page_images(heading, previews):
    pages = "".join(
        f"<figure><figcaption>PDF page {number}</figcaption>"
        f'<img alt="PDF page {number}" src="data:image/png;base64,{png}"></figure>'
        for number, png in previews
    )
    return f"<section><h2>{heading}</h2>{pages}</section>"


def _html_report(report, older_previews, newer_previews):
    address = escape(report["url"])
    before = escape(report["before"]["captured_at"])
    after = escape(report["after"]["captured_at"])
    previews = ""
    if older_previews or newer_previews:
        previews = (
            '<div class="previews">'
            + _page_images(f"Before · {before}", older_previews)
            + _page_images(f"After · {after}", newer_previews)
            + "</div>"
        )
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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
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
.previews {{ display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }}
.previews h2 {{ font-size: 1rem; overflow-wrap: anywhere; }}
figure {{ margin: 0 0 1rem; }}
img {{ display: block; width: 100%; height: auto; border: 1px solid #bac3ce; }}
</style>
<h1>Saved page comparison</h1>
<p>{address}</p>
{previews}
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
    before, older_pdf = read_capture(_bundle(before_dir))
    after, newer_pdf = read_capture(_bundle(after_dir))
    if before["url"] != after["url"]:
        raise ValueError("Web evidence bundles must have the same final URL.")
    try:
        import pymupdf
    except ImportError as error:
        raise RuntimeError("Install PyMuPDF separately to compare captures.") from error

    before_details, after_details = _details(before), _details(after)
    with (
        pymupdf.open(stream=older_pdf, filetype="pdf") as older,
        pymupdf.open(stream=newer_pdf, filetype="pdf") as newer,
    ):
        older_lines, older_locations = printed_lines(older, pymupdf)
        newer_lines, newer_locations = printed_lines(newer, pymupdf)
        matcher = SequenceMatcher(None, older_lines, newer_lines, autojunk=False)
        changes = [
            (a, b, c, d)
            for operation, a, b, c, d in matcher.get_opcodes()
            if operation != "equal"
        ]
        older_previews = marked_pages(
            older,
            older_locations,
            ((a, b) for a, b, _, _ in changes),
            (0.72, 0.08, 0.08),
        )
        newer_previews = marked_pages(
            newer,
            newer_locations,
            ((c, d) for _, _, c, d in changes),
            (0.04, 0.43, 0.23),
        )
    report = {
        "url": before["url"],
        "before": before_details,
        "after": after_details,
        "changes": [
            {"removed": older_lines[a:b], "added": newer_lines[c:d]}
            for a, b, c, d in changes
        ],
    }

    output = Path(output_dir).expanduser().absolute()
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent, prefix=".web-comparison-") as tmp:
        staged = Path(tmp) / "report"
        staged.mkdir(mode=0o700)
        (staged / "comparison.html").write_text(
            _html_report(report, older_previews, newer_previews), encoding="utf-8"
        )
        (staged / "comparison.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        if output.exists() or output.is_symlink():
            raise FileExistsError(output)
        staged.rename(output)
    return output
