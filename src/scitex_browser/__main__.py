"""``python -m scitex_browser`` runs the bridge command (``scitex-browser-bridge``)."""

import sys

from scitex_browser.bridge._cli import main

if __name__ == "__main__":
    sys.exit(main())
