"""Command-line entry point for the site comparison."""

import argparse

from scitex_logging import getPlainConsole

from . import compare_site_pages


def _size(text):
    try:
        width, height = text.lower().split("x")
        return int(width), int(height)
    except ValueError:
        raise argparse.ArgumentTypeError("Use WIDTHxHEIGHT for a viewport.") from None


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Compare corresponding pages in two site versions."
    )
    parser.add_argument("before", help="Base address of the earlier version")
    parser.add_argument("after", help="Base address of the later version")
    parser.add_argument("pages", nargs="+", help="Page paths relative to the bases")
    parser.add_argument("--output", required=True, help="New directory for the reports")
    parser.add_argument(
        "--cookie-file", help="Local Playwright cookie list or storage-state file"
    )
    parser.add_argument(
        "--language", action="append", help="Browser locale, repeatable"
    )
    parser.add_argument(
        "--size", action="append", type=_size, help="WIDTHxHEIGHT, repeatable"
    )
    parser.add_argument("--timeout", type=float, default=20, help="Seconds per capture")
    parser.add_argument(
        "--max-load", type=float, default=60, help="Maximum one-minute load"
    )
    parser.add_argument(
        "--min-free-gb", type=float, default=15, help="Minimum available memory in GiB"
    )
    parser.add_argument("--chromium", help="Path to an installed Chromium binary")
    args = parser.parse_args(argv)
    overrides = {}
    if args.language:
        overrides["languages"] = args.language
    if args.size:
        overrides["sizes"] = args.size
    try:
        result = compare_site_pages(
            args.before,
            args.after,
            args.pages,
            args.output,
            cookie_file=args.cookie_file,
            timeout=args.timeout,
            max_load=args.max_load,
            min_free_gb=args.min_free_gb,
            executable_path=args.chromium,
            **overrides,
        )
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    getPlainConsole(__name__).emit(str(result / "comparison.html"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
