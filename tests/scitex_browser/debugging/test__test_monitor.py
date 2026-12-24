"""TestMonitor takes real screenshots, and says so when it cannot."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys

import pytest

from scitex_browser.debugging import TestMonitor as Monitor


@pytest.fixture
def display():
    """A real X display: the machine's own, or an Xvfb started for the test."""
    pytest.importorskip("scitex_capture", reason="the extra 'capture' is missing")
    if os.environ.get("DISPLAY"):
        yield os.environ["DISPLAY"]
        return
    if shutil.which("Xvfb") is None:
        pytest.skip("no display here: DISPLAY is unset and Xvfb is not installed")
    read_end, write_end = os.pipe()
    server = subprocess.Popen(
        ["Xvfb", "-displayfd", str(write_end), "-screen", "0", "320x240x24"],
        pass_fds=(write_end,),
        stderr=subprocess.DEVNULL,
    )
    os.close(write_end)
    with os.fdopen(read_end) as pipe:
        number = pipe.readline().strip()
    os.environ["DISPLAY"] = f":{number}"
    try:
        yield os.environ["DISPLAY"]
    finally:
        del os.environ["DISPLAY"]
        server.terminate()
        server.wait(timeout=10)


@pytest.fixture
def finished_monitor(display, tmp_path):
    """A monitor whose session took one screenshot per 0.2 s and one snapshot."""
    monitor = Monitor(output_dir=tmp_path, interval=0.2)
    monitor.start("tests/a.py::test_b")
    deadline = 100
    while monitor.get_status()["screenshot_count"] < 2 and deadline:
        monitor._worker.worker_thread.join(timeout=0.1)
        deadline -= 1
    monitor.snapshot = monitor.take_snapshot("after login")
    monitor.stop()
    return monitor


def _run_without_capture(code, tmp_path):
    """Run ``code`` where importing scitex_capture fails, as when not installed."""
    blocked = tmp_path / "blocked"
    blocked.mkdir()
    (blocked / "scitex_capture.py").write_text(
        "raise ModuleNotFoundError(\"No module named 'scitex_capture'\")\n"
    )
    path = os.pathsep.join([str(blocked), *filter(None, sys.path)])
    program = (
        "from scitex_browser.debugging import TestMonitor\n"
        f"monitor = TestMonitor(output_dir={str(tmp_path)!r})\n{code}\n"
    )
    return subprocess.run(
        [sys.executable, "-c", program],
        env={**os.environ, "PYTHONPATH": path},
        capture_output=True,
        text=True,
        timeout=120,
    ).stderr


def test_a_session_writes_real_jpeg_files(finished_monitor):
    # Arrange
    screenshots = finished_monitor.get_screenshots()
    # Act
    headers = {path.read_bytes()[:3] for path in screenshots}
    # Assert
    assert headers == {b"\xff\xd8\xff"}


def test_a_snapshot_lands_in_the_session(finished_monitor):
    # Arrange
    names = [str(path) for path in finished_monitor.get_screenshots()]
    # Act
    snapshot = finished_monitor.snapshot
    # Assert
    assert snapshot in names


def test_a_snapshot_name_carries_the_message(finished_monitor):
    # Arrange
    ending = "_snapshot_after_login.jpg"
    # Act
    snapshot = finished_monitor.snapshot
    # Assert
    assert snapshot.endswith(ending)


def test_a_gif_is_made_from_the_session(finished_monitor):
    # Arrange
    path = finished_monitor.create_gif()
    # Act
    with open(path, "rb") as stream:
        header = stream.read(4)
    # Assert
    assert header == b"GIF8"


@pytest.mark.parametrize("call", ["start('t')", "take_snapshot()"])
def test_a_missing_scitex_capture_names_the_extra(call, tmp_path):
    # Arrange
    code = f"monitor.{call}"
    # Act
    stderr = _run_without_capture(code, tmp_path)
    # Assert
    assert "pip install 'scitex-browser[capture]'" in stderr


@pytest.fixture
def output_without_display(tmp_path):
    """What a one-second session prints when there is no screen to capture."""
    pytest.importorskip("scitex_capture", reason="the extra 'capture' is missing")
    if "microsoft" in os.uname().release.lower():
        pytest.skip("under WSL the Windows host is captured without a display")
    program = (
        "import time\nfrom scitex_browser.debugging import TestMonitor\n"
        f"monitor = TestMonitor(output_dir={str(tmp_path)!r})\n"
        "monitor.start('t')\ntime.sleep(1)\nmonitor.stop()\n"
    )
    env = {k: v for k, v in os.environ.items() if k != "DISPLAY"}
    env["PYTHONPATH"] = os.pathsep.join(filter(None, sys.path))
    done = subprocess.run(
        [sys.executable, "-c", program],
        env=env, capture_output=True, text=True, timeout=120,
    )
    return done.stdout + done.stderr


def test_a_session_without_a_display_warns(output_without_display):
    # Arrange
    warning = "No screenshot was taken"
    # Act
    output = " ".join(output_without_display.split())
    # Assert
    assert warning in output
