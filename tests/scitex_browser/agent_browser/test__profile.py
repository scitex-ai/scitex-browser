"""Profile directory, DevTools bind and launch line (ruling items 4 and 5)."""

import json
import socket

import pytest

from scitex_browser.agent_browser import _profile as profile
from scitex_browser.flows import _dedicated_profile as dp

GOOD_WIN = r"C:\Users\u\AppData\Local\scitex-browser\agent-research-profile"
GOOD = "/home/u/.local/share/scitex-browser/agent-research-profile"


def _argv(**changes):
    argv = dp._launch_argv("chrome", GOOD, True, 0, (800, 600), profile.AGENT_ARGS)
    for old, new in changes.items():
        argv = [a for a in argv if not a.startswith("--" + old.replace("_", "-"))]
        argv += new
    return argv


def _make(tmp_path):
    path = tmp_path / profile.PROFILE_PARENT / profile.PROFILE_NAME
    (path / "Default").mkdir(parents=True)
    return path


# ------------------------------------------------------------ profile path
@pytest.mark.parametrize(
    "path",
    [
        r"C:\Users\u\AppData\Local\Google\Chrome\User Data",
        r"C:\Users\u\AppData\Local\Google\Chrome\User Data\Default",
        r"C:\Users\u\AppData\Local\Google\Chrome\User Data\Profile 1",
        r"C:\Users\u\AppData\Local\Microsoft\Edge\User Data",
        "/home/u/.config/google-chrome",
        "/home/u/.config/google-chrome/Default",
        "/home/u/.config/chromium",
        "/Users/u/Library/Application Support/Google/Chrome",
        # a daily profile that merely carries the right name
        r"C:\Users\u\AppData\Local\Google\Chrome\User Data\scitex-browser\agent-research-profile",
        "/home/u/.config/google-chrome/scitex-browser/agent-research-profile",
        # another dedicated profile is not this one
        r"C:\Users\u\AppData\Local\scitex-browser\automation-calendar-profile",
        "/home/u/.local/share/scitex-browser/other",
        "/home/u/agent-research-profile",
        "/home/u/x/../scitex-browser/agent-research-profile",
        "scitex-browser/agent-research-profile",
        "",
    ],
)
def test_any_other_directory_is_refused(path):
    # Arrange
    candidate = path
    # Act
    call = lambda: profile.check_profile_path(candidate)  # noqa: E731
    # Assert
    with pytest.raises(profile.AgentBrowserError):
        call()


@pytest.mark.parametrize("path", [GOOD, GOOD_WIN, GOOD + "/", GOOD_WIN + "\\"])
def test_the_dedicated_directory_is_accepted(path):
    # Arrange
    candidate = path
    # Act
    result = profile.check_profile_path(candidate)
    # Assert
    assert result is None


def test_fresh_separate_directory_passes(tmp_path):
    # Arrange
    path = _make(tmp_path)
    # Act
    result = profile.check_profile_dir(path)
    # Assert
    assert result is None


def test_link_to_a_daily_profile_is_followed_and_refused(tmp_path):
    # Arrange
    daily = tmp_path / ".config" / "google-chrome"
    daily.mkdir(parents=True)
    link = tmp_path / profile.PROFILE_PARENT / profile.PROFILE_NAME
    link.parent.mkdir()
    link.symlink_to(daily, target_is_directory=True)
    # Act
    call = lambda: profile.check_profile_dir(link)  # noqa: E731
    # Assert
    with pytest.raises(profile.AgentBrowserError):
        call()


@pytest.mark.parametrize(
    "entry",
    ["Default/Login Data", "Default/Cookies", "Default/Network", "Local State"],
)
def test_credential_file_linked_from_elsewhere_is_refused(tmp_path, entry):
    # Arrange
    path = _make(tmp_path)
    daily = tmp_path / "daily-store"
    daily.write_text("another profile's data")
    (path / entry).symlink_to(daily)
    # Act
    call = lambda: profile.check_profile_dir(path)  # noqa: E731
    # Assert
    with pytest.raises(profile.AgentBrowserError):
        call()


def test_whole_default_folder_linked_from_elsewhere_is_refused(tmp_path):
    # Arrange
    path = tmp_path / profile.PROFILE_PARENT / profile.PROFILE_NAME
    path.mkdir(parents=True)
    daily = tmp_path / "daily-default"
    daily.mkdir()
    (path / "Default").symlink_to(daily, target_is_directory=True)
    # Act
    call = lambda: profile.check_profile_dir(path)  # noqa: E731
    # Assert
    with pytest.raises(profile.AgentBrowserError):
        call()


# ---------------------------------------------------------------- no Sync
@pytest.mark.parametrize(
    "prefs",
    [
        {"account_info": [{"email": "someone@example.com"}]},
        {"google": {"services": {"consented_to_sync": True}}},
        {"sync": {"has_setup_completed": True}},
        ["not", "a", "profile"],
    ],
)
def test_signed_in_or_syncing_profile_is_refused(tmp_path, prefs):
    # Arrange
    path = _make(tmp_path)
    (path / "Default" / "Preferences").write_text(json.dumps(prefs))
    # Act
    call = lambda: profile.check_profile_dir(path)  # noqa: E731
    # Assert
    with pytest.raises(profile.AgentBrowserError):
        call()


def test_second_profile_folder_with_sync_is_refused(tmp_path):
    # Arrange
    path = _make(tmp_path)
    (path / "Profile 1").mkdir()
    prefs = {"account_info": [{"email": "someone@example.com"}]}
    (path / "Profile 1" / "Preferences").write_text(json.dumps(prefs))
    # Act
    call = lambda: profile.check_profile_dir(path)  # noqa: E731
    # Assert
    with pytest.raises(profile.AgentBrowserError):
        call()


def test_unreadable_preferences_are_refused(tmp_path):
    # Arrange
    path = _make(tmp_path)
    (path / "Default" / "Preferences").write_text("{ not json")
    # Act
    call = lambda: profile.check_profile_dir(path)  # noqa: E731
    # Assert
    with pytest.raises(profile.AgentBrowserError):
        call()


def test_profile_without_a_browser_account_passes(tmp_path):
    # Arrange
    path = _make(tmp_path)
    prefs = {"account_info": [], "google": {"services": {}}, "profile": {"name": "x"}}
    (path / "Default" / "Preferences").write_text(json.dumps(prefs))
    # Act
    result = profile.check_profile_dir(path)
    # Assert
    assert result is None


@pytest.mark.parametrize("flag", ["--disable-sync", "--allow-browser-signin=false"])
def test_launch_line_switches_sync_off(flag):
    # Arrange
    argv = _argv()
    # Act
    present = flag in argv
    # Assert
    assert present is True


# ------------------------------------------------------- loopback only (5)
@pytest.mark.parametrize(
    "address",
    ["0.0.0.0", "", "::", "::1", "localhost", "192.168.1.10", "127.0.0.2", "*"],
)
def test_non_loopback_bind_is_refused(address):
    # Arrange
    bind = address
    # Act
    call = lambda: profile.require_loopback(bind)  # noqa: E731
    # Assert
    with pytest.raises(profile.AgentBrowserError):
        call()


def test_loopback_bind_is_accepted():
    # Arrange
    bind = "127.0.0.1"
    # Act
    result = profile.require_loopback(bind)
    # Assert
    assert result == "127.0.0.1"


def test_launch_line_built_by_the_driver_passes():
    # Arrange
    argv = _argv()
    # Act
    result = profile.check_argv(argv)
    # Assert
    assert result is None


@pytest.mark.parametrize(
    "changes",
    [
        {"remote_debugging_address": ["--remote-debugging-address=0.0.0.0"]},
        {"remote_debugging_address": []},
        {
            "remote_debugging_address": [
                "--remote-debugging-address=127.0.0.1",
                "--remote-debugging-address=0.0.0.0",
            ]
        },
        {"x": ["--remote-debugging-pipe"]},
        {"x": ["--remote-allow-origins=*"]},
        {"remote_debugging_port": []},
        {"user_data_dir": ["--user-data-dir=/home/u/.config/google-chrome"]},
        {"user_data_dir": []},
        {"x": ["--profile-directory=Default"]},
        {"disable_sync": []},
    ],
)
def test_unsafe_launch_line_is_refused(changes):
    # Arrange
    argv = _argv(**changes)
    # Act
    call = lambda: profile.check_argv(argv)  # noqa: E731
    # Assert
    with pytest.raises(profile.AgentBrowserError):
        call()


@pytest.mark.skipif(
    not profile.local_addresses(),
    reason="this machine has no non-loopback IPv4 address",
)
def test_listener_on_every_interface_is_detected():
    # Arrange
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as server:
        server.bind(("0.0.0.0", 0))
        server.listen(1)
        port = server.getsockname()[1]
        # Act
        hits = profile.exposed_on(port)
    # Assert
    assert hits != []


def test_loopback_listener_is_not_reported_as_exposed():
    # Arrange
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as server:
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        port = server.getsockname()[1]
        # Act
        hits = profile.exposed_on(port)
    # Assert
    assert hits == []
