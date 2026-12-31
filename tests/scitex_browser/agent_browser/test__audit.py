"""Audit lines: who, when, where, what; never a value (ruling item 6)."""

import json
import stat

import pytest

from scitex_browser.agent_browser._audit import FIELDS, Audit


def _lines(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


def test_line_has_time_agent_job_origin_and_action(tmp_path):
    # Arrange
    audit = Audit(tmp_path / "a" / "audit.jsonl", "agent-x", "job-1")
    # Act
    audit.write("click", origin="https://www.example.go.jp", target="button 検索")
    # Assert
    assert {"ts", "agent", "job", "action", "origin"} <= set(_lines(audit.path)[0])


def test_agent_and_action_are_recorded(tmp_path):
    # Arrange
    audit = Audit(tmp_path / "audit.jsonl", "agent-x", "job-1")
    # Act
    audit.write("navigation", origin="https://www.example.go.jp")
    # Assert
    line = _lines(audit.path)[0]
    assert (line["agent"], line["action"]) == ("agent-x", "navigation")


@pytest.mark.parametrize(
    "key", ["value", "text", "cookie", "cookies", "url", "password"]
)
def test_line_has_no_place_for_a_value_or_a_cookie(tmp_path, key):
    # Arrange
    audit = Audit(tmp_path / "audit.jsonl", "agent-x", "job-1")
    # Act
    call = lambda: audit.write("fill", **{key: "secret"})  # noqa: E731
    # Assert
    with pytest.raises(ValueError):
        call()


def test_refused_field_writes_nothing(tmp_path):
    # Arrange
    audit = Audit(tmp_path / "audit.jsonl", "agent-x", "job-1")
    # Act
    try:
        audit.write("fill", value="secret")
    except ValueError:
        pass
    # Assert
    assert not audit.path.exists()


def test_allowed_fields_name_no_content():
    # Arrange
    content_like = {
        "value",
        "text",
        "cookie",
        "cookies",
        "url",
        "path",
        "query",
        "html",
    }
    # Act
    overlap = FIELDS & content_like
    # Assert
    assert overlap == set()


def test_log_is_private(tmp_path):
    # Arrange
    audit = Audit(tmp_path / "audit.jsonl", "agent-x", "job-1")
    # Act
    audit.write("job-start")
    # Assert
    assert stat.S_IMODE(audit.path.stat().st_mode) == 0o600


def test_lines_are_appended(tmp_path):
    # Arrange
    audit = Audit(tmp_path / "audit.jsonl", "agent-x", "job-1")
    # Act
    audit.write("job-start")
    audit.write("job-stop", reason="stopped by agent-x")
    # Assert
    assert [line["action"] for line in _lines(audit.path)] == ["job-start", "job-stop"]
