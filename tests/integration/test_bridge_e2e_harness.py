"""Keeps the end-to-end stand (e2e_harness.py, e2e.sh) in step with the extension.

The stand itself needs a browser host reached over ssh, a real Chromium with
the unpacked extension, and the operator's pairing window, so CI cannot run
it. These tests run everywhere instead: they import the harness and check
that every control, answer and action it and e2e.sh rely on still exists in
the shipped extension, so the stand cannot drift silently (as it did when
0.4.8 removed the third confirm button).
"""

import importlib.util
import json
import pathlib
import re
import shutil
import subprocess

import pytest

REPO = pathlib.Path(__file__).resolve().parents[2]
HERE = REPO / "tests" / "scitex_browser" / "bridge"  # where the stand lives
EXT = REPO / "src" / "scitex_browser" / "bridge" / "extension"
E2E_SH = HERE / "e2e.sh"


def load_harness():
    spec = importlib.util.spec_from_file_location(
        "e2e_harness", HERE / "e2e_harness.py"
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def handled_actions(source):
    return set(re.findall(r'\bdo == "([\w-]+)"', source))


def test_harness_answers_are_exactly_the_panels_two_buttons():
    # Arrange
    harness = load_harness()
    panel_js = (EXT / "panel.js").read_text()
    # Act
    shipped = re.findall(
        r"b\.dataset\.answer = approve \? \"(\w+)\" : \"(\w+)\";", panel_js
    )
    # Assert
    assert (shipped, harness.ANSWERS) == ([("yes", "no")], ("yes", "no"))


def test_harness_refuses_the_removed_third_answer():
    # Arrange
    harness = load_harness()
    pages = {"agent": None, "panel": None}
    # Act
    out = harness.act("answer", {"answer": "skip"}, None, None, pages)
    # Assert
    assert out["error"].startswith("no such answer 'skip'")


def test_every_action_e2e_sh_sends_is_handled_by_the_harness():
    # Arrange
    harness_src = (HERE / "e2e_harness.py").read_text()
    sent = set(re.findall(r'\\?"do\\?":\\?"([\w-]+)', E2E_SH.read_text()))
    # Act
    missing = sent - handled_actions(harness_src) - {"quit"}
    # Assert
    assert (bool(sent), missing) == (True, set())


def test_every_panel_control_the_stand_uses_exists_in_panel_html():
    # Arrange
    html = (EXT / "panel.html").read_text()
    ids = set(re.findall(r'\bid="([\w-]+)"', html))
    timers = set(re.findall(r'data-timer="([\w-]+)"', html))
    harness_src = (HERE / "e2e_harness.py").read_text()
    used_ids = set(re.findall(r'"#([A-Za-z][\w-]*)', harness_src))
    items = set(re.findall(r'\\?"item\\?":\\?"([\w:-]+)', E2E_SH.read_text()))
    # Act
    missing_ids = used_ids - ids
    missing_items = {
        i
        for i in items
        if not (i[6:] in timers if i.startswith("timer:") else i in ids)
    }
    # Assert
    assert (missing_ids, missing_items, bool(items)) == (set(), set(), True)


def test_stand_copy_makes_a_test_extension_on_the_test_port():
    # Arrange
    harness = load_harness()
    # Act
    work = harness.stand_copy(EXT, 9399)
    try:
        cfg = (work / "config.js").read_text()
        man = json.loads((work / "manifest.json").read_text())
    finally:
        shutil.rmtree(work.parent, ignore_errors=True)
    shipped = json.loads((EXT / "manifest.json").read_text())
    # Assert
    assert (
        "9399" in cfg,
        "9344" in cfg,
        man["host_permissions"] == shipped["optional_host_permissions"],
        "optional_host_permissions" in man,
        man["name"],
        "host_permissions" in shipped,
    ) == (True, False, True, False, "SciTeX Browser Bridge", False)


@pytest.mark.skipif(shutil.which("bash") is None, reason="bash is not installed")
def test_e2e_sh_parses():
    # Arrange
    cmd = ["bash", "-n", str(E2E_SH)]
    # Act
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    # Assert
    assert proc.returncode == 0, proc.stderr
