"""Command-line comparison of two previously saved pages."""

import argparse

from scitex_logging import getPlainConsole

from ._compare_web_evidence import compare_web_evidence


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Compare two saved versions of the same web page offline."
    )
    parser.add_argument(
        "before", help="Earlier source.pdf, capture.json, or capture folder"
    )
    parser.add_argument(
        "after", help="Later source.pdf, capture.json, or capture folder"
    )
    parser.add_argument(
        "--output", required=True, help="New directory for HTML and JSON reports"
    )
    args = parser.parse_args(argv)
    try:
        report = compare_web_evidence(args.before, args.after, args.output)
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    getPlainConsole(__name__).emit(str(report / "comparison.html"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
