"""Runs the extension's JavaScript guard tests (guard.test.mjs) under Node.

The guards are pure functions in ``extension/guard.js`` and
``extension/denylist.js``; their tests live next to this file and need only
``node`` (18 or newer), no packages.
"""

import pathlib
import shutil
import subprocess

import pytest

HERE = pathlib.Path(__file__).resolve().parent


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_guard_js_suite_passes():
    # Arrange
    suite = HERE / "guard.test.mjs"
    # Act
    proc = subprocess.run(
        ["node", "--test", str(suite)], capture_output=True, text=True, timeout=120
    )
    # Assert
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-1000:]
