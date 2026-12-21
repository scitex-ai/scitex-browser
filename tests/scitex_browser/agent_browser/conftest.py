"""Fixtures for the agent-browser tests: see ``agent_browser_support.py``."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from agent_browser_support import job, site  # noqa: E402, F401
