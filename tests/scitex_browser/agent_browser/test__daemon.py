"""Job lifetime: what is refused before a browser exists, and how a job ends.

Ruling items 4 (no default profile, no Sync), 5 (loopback only, endpoint
closed after the job) and the named-agent rule.
"""

import asyncio
import json
import socket

import pytest
from agent_browser_support import AGENT, CHROME, RunningJob, needs_browser

from scitex_browser.agent_browser import _daemon as daemon
from scitex_browser.agent_browser._profile import (
    PROFILE_NAME,
    PROFILE_PARENT,
    AgentBrowserError,
)
from scitex_browser.flows._dedicated_profile import _probe


def _settings(tmp_path, **changes):
    profile = tmp_path / PROFILE_PARENT / PROFILE_NAME
    profile.mkdir(parents=True, exist_ok=True)
    base = {
        "dir": tmp_path / "s",
        "profile": str(profile),
        "agents": (AGENT,),
        "chrome": CHROME or "/nonexistent/browser",
    }
    base.update(changes)
    return daemon.Settings(**base)


def _run(settings, agent=AGENT, **kwargs):
    return asyncio.run(daemon.run_job(settings, agent, **kwargs))


def _started(settings) -> bool:
    """Did a browser ever write its DevTools port into this profile?"""
    from pathlib import Path

    return (Path(settings.profile) / "DevToolsActivePort").exists()


# ----------------------------------------------- refused before any launch
@pytest.mark.parametrize(
    "profile",
    [
        "/home/u/.config/google-chrome",
        r"C:\Users\u\AppData\Local\Google\Chrome\User Data",
        r"C:\Users\u\AppData\Local\scitex-browser\automation-calendar-profile",
        "",
    ],
)
def test_job_does_not_start_on_a_default_or_other_profile(tmp_path, profile):
    # Arrange
    settings = _settings(tmp_path, profile=profile)
    # Act
    call = lambda: _run(settings)  # noqa: E731
    # Assert
    with pytest.raises(AgentBrowserError):
        call()


@pytest.mark.parametrize("bind", ["0.0.0.0", "::", "192.168.0.5", "localhost"])
def test_job_does_not_start_with_a_non_loopback_bind(tmp_path, bind):
    # Arrange
    settings = _settings(tmp_path, bind=bind)
    # Act
    call = lambda: _run(settings)  # noqa: E731
    # Assert
    with pytest.raises(AgentBrowserError):
        call()


def test_non_loopback_bind_starts_no_browser(tmp_path):
    # Arrange
    settings = _settings(tmp_path, bind="0.0.0.0")
    # Act
    try:
        _run(settings)
    except AgentBrowserError:
        pass
    # Assert
    assert _started(settings) is False


@pytest.mark.parametrize("agent", ["", "agent-not-named"])
def test_job_does_not_start_for_an_unnamed_agent(tmp_path, agent):
    # Arrange
    settings = _settings(tmp_path)
    # Act
    call = lambda: _run(settings, agent=agent)  # noqa: E731
    # Assert
    with pytest.raises(AgentBrowserError):
        call()


def test_job_does_not_start_when_no_agent_is_configured(tmp_path):
    # Arrange
    settings = _settings(tmp_path, agents=())
    # Act
    call = lambda: _run(settings)  # noqa: E731
    # Assert
    with pytest.raises(AgentBrowserError):
        call()


@pytest.mark.parametrize("minutes", [0, -1, daemon.MAX_MINUTES + 1])
def test_job_length_is_bounded(tmp_path, minutes):
    # Arrange
    settings = _settings(tmp_path)
    # Act
    call = lambda: _run(settings, minutes=minutes)  # noqa: E731
    # Assert
    with pytest.raises(AgentBrowserError):
        call()


def test_job_does_not_start_on_a_profile_with_a_browser_account(tmp_path):
    # Arrange
    settings = _settings(tmp_path)
    default = tmp_path / PROFILE_PARENT / PROFILE_NAME / "Default"
    default.mkdir()
    prefs = {"account_info": [{"email": "someone@example.com"}]}
    (default / "Preferences").write_text(json.dumps(prefs))
    # Act
    call = lambda: _run(settings)  # noqa: E731
    # Assert
    with pytest.raises(AgentBrowserError):
        call()


def test_profile_with_a_browser_account_starts_no_browser(tmp_path):
    # Arrange
    settings = _settings(tmp_path)
    default = tmp_path / PROFILE_PARENT / PROFILE_NAME / "Default"
    default.mkdir()
    prefs = {"google": {"services": {"consented_to_sync": True}}}
    (default / "Preferences").write_text(json.dumps(prefs))
    # Act
    try:
        _run(settings)
    except AgentBrowserError:
        pass
    # Assert
    assert _started(settings) is False


# ------------------------------------------------------ DevTools endpoint
@pytest.mark.parametrize(
    "ws",
    [
        "ws://0.0.0.0:9222/devtools/browser/x",
        "ws://192.168.0.5:9222/devtools/browser/x",
        "ws://localhost:9222/devtools/browser/x",
        "ws://127.0.0.1:9333/devtools/browser/x",
        "wss://127.0.0.1:9222/devtools/browser/x",
        "",
    ],
)
def test_endpoint_reported_off_loopback_is_refused(ws):
    # Arrange
    version = {"webSocketDebuggerUrl": ws}
    # Act
    call = lambda: daemon._browser_ws(version, 9222)  # noqa: E731
    # Assert
    with pytest.raises(AgentBrowserError):
        call()


def test_loopback_endpoint_is_accepted():
    # Arrange
    version = {"webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/browser/x"}
    # Act
    url = daemon._browser_ws(version, 9222)
    # Assert
    assert url == "ws://127.0.0.1:9222/devtools/browser/x"


def test_closing_a_port_nothing_listens_on_reports_closed():
    # Arrange
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    # Act
    closed = asyncio.run(daemon.close_endpoint(port, timeout=2))
    # Assert
    assert closed is True


# ---------------------------------------------------------------- settings
def test_settings_come_from_the_environment(tmp_path):
    # Arrange
    env = {
        "SCITEX_BROWSER_AGENT_DIR": str(tmp_path),
        "SCITEX_BROWSER_AGENT_PROFILE": "/p/scitex-browser/agent-research-profile",
        "SCITEX_BROWSER_AGENT_AGENTS": "a, b",
    }
    # Act
    settings = daemon.load_settings(env)
    # Assert
    assert (settings.agents, settings.bind) == (("a", "b"), "127.0.0.1")


def test_settings_come_from_the_config_file(tmp_path):
    # Arrange
    cfg = {"profile": "/p/scitex-browser/agent-research-profile", "agents": ["a"]}
    (tmp_path / "config.json").write_text(json.dumps(cfg))
    # Act
    settings = daemon.load_settings({"SCITEX_BROWSER_AGENT_DIR": str(tmp_path)})
    # Assert
    assert (settings.profile, settings.agents) == (cfg["profile"], ("a",))


def test_no_job_means_no_answer(tmp_path):
    # Arrange
    settings = _settings(tmp_path)
    # Act
    res = daemon.call(settings, {"agent": AGENT, "cmd": "status"}, timeout=2)
    # Assert
    assert res is None


# ----------------------------------------------- with a real browser: ends
@needs_browser
def test_stop_closes_the_devtools_endpoint(job):
    # Arrange
    port = job.port
    # Act
    job.stop()
    # Assert
    assert (_probe(port), job.outcome.get("reason")) == (None, "stopped by agent-x")


@needs_browser
def test_endpoint_answers_on_loopback_only_while_the_job_runs(job):
    # Arrange
    port = job.port
    # Act
    version = _probe(port)
    # Assert
    assert version is not None and "127.0.0.1" in version["webSocketDebuggerUrl"]


@needs_browser
def test_stop_records_that_the_endpoint_was_closed(job):
    # Arrange
    last = job.settings.dir / "last.json"
    # Act
    job.stop()
    # Assert
    assert json.loads(last.read_text())["endpoint_closed"] is True


@needs_browser
def test_stop_removes_the_command_socket(job):
    # Arrange
    sock = job.settings.sock
    # Act
    job.stop()
    # Assert
    assert sock.exists() is False


@needs_browser
def test_job_ends_by_itself_at_its_time_limit(tmp_path_factory, site):
    # Arrange
    running = RunningJob(tmp_path_factory.mktemp("j"), site, minutes=0.05).start()
    port = running.port
    # Act
    ended = running.ended(60)
    # Assert
    assert (ended, running.outcome.get("reason"), _probe(port)) == (
        True,
        "time limit reached",
        None,
    )


@needs_browser
def test_second_job_on_a_listening_profile_is_refused(job):
    # Arrange
    settings = job.settings
    # Act
    call = lambda: _run(settings)  # noqa: E731
    # Assert
    with pytest.raises(AgentBrowserError):
        call()


@needs_browser
def test_job_start_and_stop_are_audited(job):
    # Arrange
    job.stop()
    # Act
    actions = job.actions()
    # Assert
    assert (actions[0], actions[-2:]) == ("job-start", ["job-stop", "endpoint-closed"])
