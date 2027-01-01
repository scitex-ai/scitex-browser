"""What _host.setup installs to start and stop the relay (laptop/relay.sh), run for real without systemd."""

import os
import pathlib
import shutil
import socket
import subprocess
import sys
import time

import pytest

BRIDGE = pathlib.Path(__file__).resolve().parents[3] / "src/scitex_browser/bridge"


@pytest.fixture
def home(tmp_path):
    d = tmp_path / "bridge"
    (d / "src").mkdir(parents=True)
    for name in ("_server.py", "_access.py", "_downloads.py", "_pairing.py", "_pin.py", "_files.py", "_inbox.py", "extension.sha256"):
        shutil.copy(BRIDGE / name, d / "src" / name)
    shutil.copytree(BRIDGE / "laptop", d / "src/laptop")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        (d / "port").write_text(str(s.getsockname()[1]))
    (d / "python-path").write_text(sys.executable)
    yield d
    relay(d, "stop")


def relay(d, *args):
    env = dict(os.environ, HOME=str(d.parent), SCITEX_BROWSER_BRIDGE_HOME=str(d), SCITEX_BROWSER_BRIDGE_SYSTEMD="0")
    out = d.parent / "out.txt"  # a file: the relay it starts must not hold a pipe open
    with out.open("w") as f:
        rc = subprocess.run(["bash", str(d / "src/laptop/relay.sh"), *args], env=env, stdout=f, stderr=f, timeout=60).returncode
    return rc, out.read_text()


def listening(d):
    with socket.socket() as s:
        s.settimeout(1)
        for _ in range(25):
            if s.connect_ex(("127.0.0.1", int((d / "port").read_text()))) == 0:
                return True
            time.sleep(0.2)
    return False


def test_start_runs_the_relay(home):
    # Arrange
    before = relay(home, "status")[0]
    # Act
    rc, _ = relay(home, "start")
    # Assert
    assert (before, rc, listening(home)) == (1, 0, True)


def test_start_again_replaces_the_running_relay(home):
    # Arrange
    relay(home, "start")
    first = (home / "bridge.pid").read_text()
    # Act
    rc, _ = relay(home, "start")
    # Assert
    assert (rc, (home / "bridge.pid").read_text() != first, listening(home)) == (0, True, True)


def test_a_stale_pid_of_another_program_is_not_killed(home):
    # Arrange
    other = subprocess.Popen(["sleep", "60"])
    (home / "bridge.pid").write_text(str(other.pid))
    # Act
    relay(home, "start")
    relay(home, "stop")
    alive = other.poll() is None
    other.kill()
    # Assert
    assert alive


def test_an_agent_cannot_start_what_the_owner_stopped(home):
    # Arrange
    relay(home, "start")
    relay(home, "stop")
    # Act
    rc, said = relay(home, "start")
    # Assert
    assert (rc, "stopped by the owner" in said, relay(home, "status")[1].strip()) == (3, True, "stopped by the owner")


def test_the_owners_launcher_ends_his_stop(home):
    # Arrange
    relay(home, "stop")
    # Act
    rc, _ = relay(home, "start", "--owner")
    # Assert
    assert (rc, listening(home)) == (0, True)


def test_the_unit_restarts_the_relay_unless_the_owner_stopped_it(home):
    # Arrange
    wanted = {f"ConditionPathExists=!{home}/stopped", "Restart=always", "WantedBy=default.target", "UMask=0077"}
    # Act
    _, text = relay(home, "unit")
    # Assert
    assert wanted <= set(text.splitlines())


def test_restart_replaces_the_relay_without_an_owner_stop(home):
    # Arrange
    relay(home, "start")
    first = (home / "bridge.pid").read_text()

    # Act
    rc, _ = relay(home, "restart")

    # Assert
    assert (
        rc,
        (home / "bridge.pid").read_text() != first,
        listening(home),
        (home / "stopped").exists(),
    ) == (0, True, True, False)


def test_restart_cannot_clear_an_owner_stop(home):
    # Arrange
    relay(home, "stop")
    marker = home / "stopped"
    marker.write_text("owner stopped")

    # Act
    rc, said = relay(home, "restart")
    misuse, _ = relay(home, "restart", "--owner")

    # Assert
    assert (
        rc,
        "stopped by the owner" in said,
        misuse,
        marker.read_text(),
        relay(home, "status")[1].strip(),
    ) == (3, True, 2, "owner stopped", "stopped by the owner")
