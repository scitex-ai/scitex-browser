"""The command: its refusals, its words, and the README's plain statements."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

import scitex_browser
from scitex_browser.agent_browser import _agent_cli as cli

PACKAGE = Path(scitex_browser.__file__).resolve().parent
README = (PACKAGE / "agent_browser" / "README.md").read_text(encoding="utf-8")
GOOD_PROFILE = "scitex-browser/agent-research-profile"


@pytest.fixture
def tmp_path(tmp_path_factory):
    """A short directory: a Unix socket path has a length limit."""
    return tmp_path_factory.mktemp("c")


def _run(tmp_path, *args, **env_changes):
    profile = tmp_path / GOOD_PROFILE
    profile.mkdir(parents=True, exist_ok=True)
    env = {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(tmp_path),
        "PYTHONPATH": str(PACKAGE.parent),
        "SCITEX_CARDS_AGENT_ID": "agent-x",
        "SCITEX_BROWSER_AGENT_DIR": str(tmp_path / "s"),
        "SCITEX_BROWSER_AGENT_AGENTS": "agent-x",
        "SCITEX_BROWSER_AGENT_PROFILE": str(profile),
        "SCITEX_BROWSER_AGENT_CHROME": "/nonexistent/browser",
    }
    env.update(env_changes)
    return subprocess.run(
        [sys.executable, "-m", "scitex_browser.agent_browser._agent_cli", *args],
        capture_output=True,
        text=True,
        timeout=90,
        env=env,
    )


def _answer(proc) -> dict:
    return json.loads(proc.stdout)


@pytest.mark.parametrize(
    "env",
    [
        {"SCITEX_BROWSER_AGENT_PROFILE": "/home/u/.config/google-chrome"},
        {
            "SCITEX_BROWSER_AGENT_PROFILE": r"C:\Users\u\AppData\Local\Google\Chrome\User Data"
        },
        {"SCITEX_BROWSER_AGENT_BIND": "0.0.0.0"},
        {"SCITEX_BROWSER_AGENT_AGENTS": "someone-else"},
        {"SCITEX_CARDS_AGENT_ID": ""},
    ],
)
def test_job_start_is_refused(tmp_path, env):
    # Arrange
    changes = env
    # Act
    proc = _run(tmp_path, "job", "start", **changes)
    # Assert
    assert (proc.returncode, _answer(proc)["ok"]) == (2, False)


def test_job_start_reports_a_browser_that_cannot_start(tmp_path_factory):
    # Arrange
    tmp_path = tmp_path_factory.mktemp("c")
    args = ("job", "start")
    # Act
    proc = _run(tmp_path, *args)
    # Assert
    assert "could not be started" in _answer(proc)["error"]


def test_refused_start_is_written_to_the_audit_log(tmp_path_factory):
    # Arrange
    tmp_path = tmp_path_factory.mktemp("c")
    audit = tmp_path / "s" / "audit.jsonl"
    # Act
    _run(tmp_path, "job", "start")
    # Assert
    assert json.loads(audit.read_text().splitlines()[-1])["action"] == "job-refused"


def test_job_start_over_the_time_limit_is_refused(tmp_path):
    # Arrange
    args = ("job", "start", "--minutes", "999")
    # Act
    proc = _run(tmp_path, *args)
    # Assert
    assert proc.returncode == 2


@pytest.mark.parametrize(
    "args",
    [
        ("page", "snapshot"),
        ("page", "list"),
        ("page", "open", "https://www.example.go.jp/"),
        ("page", "click", "#a"),
        ("page", "fill", "#a", "text"),
        ("job", "status"),
    ],
)
def test_command_without_a_job_says_so(tmp_path, args):
    # Arrange
    command = args
    # Act
    proc = _run(tmp_path, *command)
    # Assert
    assert (proc.returncode, _answer(proc)["error"]) == (1, "no job is running")


def test_job_stop_without_a_job_is_harmless(tmp_path):
    # Arrange
    args = ("job", "stop")
    # Act
    proc = _run(tmp_path, *args)
    # Assert
    assert (proc.returncode, _answer(proc)["ok"]) == (0, True)


@pytest.mark.parametrize(
    "args",
    [("cookies",), ("page", "eval", "1"), ("page", "screenshot"), ("job", "attach")],
)
def test_there_is_no_such_command(tmp_path, args):
    # Arrange
    command = args
    # Act
    proc = _run(tmp_path, *command)
    # Assert
    assert proc.returncode == 2 and proc.stdout == ""


def test_nouns_and_verbs_are_the_small_set():
    # Arrange
    parser = cli.build_parser()
    nouns = parser._subparsers._group_actions[0].choices
    # Act
    verbs = {
        noun: sorted(sub._subparsers._group_actions[0].choices)
        for noun, sub in nouns.items()
    }
    # Assert
    assert verbs == {
        "job": ["start", "status", "stop"],
        "page": ["click", "fill", "list", "open", "snapshot"],
    }


# ------------------------------------------- stated in plain words (README)
@pytest.mark.parametrize(
    "statement",
    [
        "isolation, not concealment",
        "can be read by an agent",
        "Nothing that must hold may live in this profile",
        "public sites",
        "low-consequence",
        "password managers",
        "sign-in providers",
        "webmail",
        "domain and DNS management",
        "merchant checkout",
        "purchases stay on the bridge",
        "the job stops",
        "redirect",
        "popup",
        "No Sync",
        "127.0.0.1 only",
        "closed when the job ends",
        "never a typed value",
        "One-time codes, 2FA and passkeys are the owner's",
        "fleet SSH login can start this profile",
        "the driver's own checks can be edited by an agent",
        "Not verified on the owner's machine",
    ],
)
def test_readme_states_the_ruling_in_plain_words(statement):
    # Arrange
    text = " ".join(README.split()).lower()
    # Act
    found = statement.lower() in text
    # Assert
    assert found is True


@pytest.mark.parametrize("text", [README, cli.__doc__])
@pytest.mark.parametrize(
    "brand",
    ["Gmail", "Outlook", "お名前", "Amazon", "Rakuten", "Stripe", "PayPal"],
)
def test_user_facing_text_names_no_brand(text, brand):
    # Arrange
    words = text.lower()
    # Act
    found = brand.lower() in words
    # Assert
    assert found is False


def test_help_says_isolation_not_concealment(tmp_path):
    # Arrange
    args = ("--help",)
    # Act
    proc = _run(tmp_path, *args)
    # Assert
    assert "Isolation, not concealment" in proc.stdout
