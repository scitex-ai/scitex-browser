"""Render a site comparison as offline HTML and a machine-readable report."""

import base64
import json
from collections import Counter
from html import escape
from tempfile import TemporaryFile

_FIELDS = ("status", "console_faults", "overflow", "height", "outside_hosts")
_LABELS = {
    "status": "HTTP status",
    "console_faults": "Console faults",
    "overflow": "Horizontal overflow",
    "height": "Page height (CSS px)",
    "outside_hosts": "Outside hosts",
    "not_reached": "Page not reached",
    "sign_in_redirect": "Redirect to sign-in",
}


def differences(before, after):
    changes = {}
    worse = []
    for field in _FIELDS:
        left, right = before.get(field), after.get(field)
        if left != right:
            changes[field] = {"before": left, "after": right}
    if not before["reached"] or not after["reached"]:
        worse.append("not_reached")
    if before["sign_in_redirect"] or after["sign_in_redirect"]:
        changes["sign_in_redirect"] = {
            "before": before["sign_in_redirect"],
            "after": after["sign_in_redirect"],
        }
        if after["sign_in_redirect"]:
            worse.append("sign_in_redirect")
    if worse:
        return changes, worse
    if after["status"] >= 400 and after["status"] // 100 > before["status"] // 100:
        worse.append("status")
    if Counter(after["console_faults"]) - Counter(before["console_faults"]):
        worse.append("console_faults")
    old_overflow, new_overflow = before["overflow"], after["overflow"]
    if new_overflow["present"] and (
        not old_overflow["present"]
        or set(new_overflow["elements"]) - set(old_overflow["elements"])
    ):
        worse.append("overflow")
    if after["height"] > before["height"]:
        worse.append("height")
    if set(after["outside_hosts"]) - set(before["outside_hosts"]):
        worse.append("outside_hosts")
    return changes, worse


def _picture(side, observed, png):
    label = escape(side)
    if png is None:
        return f"<figure><figcaption>{label}</figcaption><p>{escape(observed['error'])}</p></figure>"
    data = base64.b64encode(png).decode("ascii")
    note = "<p>Redirect to sign-in</p>" if observed["sign_in_redirect"] else ""
    return (
        f"<figure><figcaption>{label}</figcaption>{note}"
        f'<img alt="{label} full page" src="data:image/png;base64,{data}"></figure>'
    )


def _cell(value):
    return escape(json.dumps(value, ensure_ascii=False))


class Report:
    def __init__(self, directory):
        self.directory = directory
        self.rows = []
        self.body = TemporaryFile(mode="w+", encoding="utf-8", dir=directory)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.body.close()

    def add(self, page, language, size, before, after, before_png, after_png):
        changes, worse = differences(before, after)
        anchor = f"comparison-{len(self.rows) + 1}"
        width, height = size
        row = {
            "page": page,
            "language": language,
            "viewport": [width, height],
            "before": before,
            "after": after,
            "differences": changes,
            "worse": worse,
            "section": anchor,
        }
        self.rows.append(row)
        summary = ", ".join(_LABELS[field] for field in worse) or "none"
        self.body.write(
            f'<section id="{anchor}"><h2>{escape(page)} · {escape(language)} · '
            f'{width} × {height}</h2><p>worse: {summary}</p><div class="pictures">'
        )
        self.body.write(_picture("Before", before, before_png))
        self.body.write(_picture("After", after, after_png))
        self.body.write(
            "</div><table><thead><tr><th>Measurement</th><th>Before</th><th>After</th></tr></thead><tbody>"
        )
        for field in _FIELDS:
            marker = " (changed)" if field in changes else ""
            self.body.write(
                f"<tr><th>{_LABELS[field]}{marker}</th>"
                f"<td>{_cell(before.get(field))}</td><td>{_cell(after.get(field))}</td></tr>"
            )
        self.body.write("</tbody></table></section>\n")

    def write(self):
        failures = {}
        for row in self.rows:
            if row["worse"]:
                failures.setdefault(row["page"], row["section"])
        summary = (
            ", ".join(
                f'<a href="#{section}">{escape(page)}</a>'
                for page, section in failures.items()
            )
            or "none"
        )
        with (self.directory / "comparison.html").open("w", encoding="utf-8") as report:
            report.write("""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>Site comparison</title><style>
body {font: 1rem system-ui; margin: 1.5rem auto; padding: 0 1rem; max-width: 100rem}
section {border-top: 1px solid #c9d3de; margin-top: 2rem}
.pictures {display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem}
figure {margin: 0; background: #edf2f7; padding: .4rem}
figcaption {font-weight: 700}
img {display: block; max-width: 100%; height: auto}
table {border-collapse: collapse; table-layout: fixed; width: 100%}
th, td {padding: .4rem; text-align: left; vertical-align: top; overflow-wrap: anywhere;
border-bottom: 1px solid #c9d3de}
</style><body>""")
            report.write(f"<h1>worse: {summary}</h1>\n")
            self.body.seek(0)
            for line in self.body:
                report.write(line)
            report.write("</body></html>\n")
        (self.directory / "comparison.json").write_text(
            json.dumps(
                {"worse": list(failures), "pages": self.rows},
                indent=2,
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )
