"""The guard and the commands, against a real browser and a real server.

Ruling items 3 (every navigation is checked: first address, redirects, new
tabs, a top-level change made from a frame), 5 (the endpoint is closed when
the job ends), 6 (audit) and 7 (one-time-code fields).
"""

import json

import pytest
from agent_browser_support import (
    BANK,
    IDP,
    MAIL,
    OTHER,
    OTP_VALUE,
    PASSWORD_VALUE,
    PUBLIC,
    needs_browser,
)

from scitex_browser.agent_browser import _job as job_module
from scitex_browser.flows._dedicated_profile import _probe

pytestmark = needs_browser


def test_commands_have_no_script_cookie_or_screenshot():
    # Arrange
    wanted = {"status", "list", "open", "snapshot", "click", "fill", "stop"}
    # Act
    commands = set(job_module.COMMANDS)
    # Assert
    assert commands == wanted


@pytest.mark.parametrize("name", ["eval", "cookies", "screenshot", "download"])
def test_unknown_command_is_refused(job, name):
    # Arrange
    job.open("/")
    # Act
    res = job.cmd(name)
    # Assert
    assert res["ok"] is False


# ------------------------------------------------------------ allowed work
def test_public_page_opens(job):
    # Arrange
    path = "/"
    # Act
    res = job.open(path)
    # Assert
    assert (res["ok"], res["origin"]) == (True, f"http://{PUBLIC}:{job.site.port}")


def test_snapshot_reads_the_page_text(job):
    # Arrange
    job.open("/")
    # Act
    snap = job.cmd("snapshot")
    # Assert
    assert "Public form" in snap["text"]


def test_click_is_real_input_not_a_scripted_event(job):
    # Arrange
    job.open("/")
    # Act
    job.cmd("click", selector="#press")
    # Assert
    assert "trusted:true" in job.cmd("snapshot")["text"]


def test_click_on_a_link_by_its_text_navigates(job):
    # Arrange
    job.open("/")
    # Act
    res = job.cmd("click", selector="text=Next page")
    # Assert
    assert res["url"].endswith("/second")


def test_fill_types_into_an_ordinary_field(job):
    # Arrange
    job.open("/")
    # Act
    job.cmd("fill", selector="#q", value="入札公告 2026")
    # Assert
    values = {e["id"]: e.get("value") for e in job.cmd("snapshot")["elements"]}
    assert values["q"] == "入札公告 2026"


def test_redirect_between_public_hosts_is_followed(job):
    # Arrange
    path = "/redirect-ok"
    # Act
    res = job.open(path)
    # Assert
    assert res["origin"] == f"http://{OTHER}:{job.site.port}"


def test_tab_opened_by_a_page_to_a_public_host_is_listed(job):
    # Arrange
    job.open("/popup-ok")
    # Act
    job.cmd("click", selector="#open")
    # Assert
    assert len(job.cmd("list")["tabs"]) == 2


# --------------------------------------------- refused: blocked, job stops
@pytest.mark.parametrize("host", [IDP, MAIL, BANK])
def test_refused_address_is_never_requested(job, host):
    # Arrange
    job.open("/")
    # Act
    job.open("/", host=host)
    job.ended()
    # Assert
    assert host not in job.site.hosts()


def test_refused_address_stops_the_job(job):
    # Arrange
    job.open("/")
    # Act
    res = job.open("/", host=IDP)
    # Assert
    assert (res["ok"], job.ended(), job.cmd("status")) == (False, True, None)


def test_refused_address_closes_the_devtools_endpoint(job):
    # Arrange
    port = job.port
    # Act
    job.open("/", host=IDP)
    job.ended()
    # Assert
    assert _probe(port) is None


def test_refused_address_is_audited_with_host_and_category(job):
    # Arrange
    job.open("/")
    # Act
    job.open("/", host=IDP)
    job.ended()
    # Assert
    blocked = [a for a in job.audit() if a["action"] == "navigation-blocked"]
    assert (blocked[0]["host"], blocked[0]["category"]) == (IDP, "sign-in provider")


@pytest.mark.parametrize(
    "path", ["/redirect-denied", "/redirect-chain", "/redirect-hsts", "/redirect-https"]
)
def test_redirect_to_a_refused_host_is_blocked_before_it_loads(job, path):
    # Arrange
    start = path
    # Act
    job.open(start)
    stopped = job.ended()
    # Assert
    assert (stopped, IDP in job.site.hosts()) == (True, False)


def test_redirect_to_a_refused_host_is_audited(job):
    # Arrange
    path = "/redirect-denied"
    # Act
    job.open(path)
    job.ended()
    # Assert
    assert "navigation-blocked" in job.actions()


def test_page_script_that_leaves_for_a_refused_host_is_blocked(job):
    # Arrange
    job.open("/js-redirect")
    # Act
    stopped = job.ended()
    # Assert
    assert (stopped, IDP in job.site.hosts()) == (True, False)


def test_popup_to_a_refused_host_is_blocked(job):
    # Arrange
    job.open("/popup-denied")
    # Act
    job.cmd("click", selector="#open")
    stopped = job.ended()
    # Assert
    assert (stopped, MAIL in job.site.hosts()) == (True, False)


def test_top_address_changed_from_inside_a_frame_is_blocked(job):
    # Arrange
    job.open("/frame-top")
    # Act
    job.cmd("click", selector="iframe")
    stopped = job.ended()
    # Assert
    assert (stopped, BANK in job.site.hosts()) == (True, False)


def test_refused_host_inside_a_frame_is_not_loaded(job):
    # Arrange
    job.open("/frame-denied")
    # Act
    snap = job.cmd("snapshot")
    # Assert
    assert ("outer stays" in snap["text"], IDP in job.site.hosts()) == (True, False)


def test_refused_frame_is_audited(job):
    # Arrange
    job.open("/frame-denied")
    # Act
    actions = job.actions()
    # Assert
    assert "frame-blocked" in actions


# -------------------------------------------------- the owner's steps (7)
def test_snapshot_never_carries_a_one_time_code(job):
    # Arrange
    job.open("/")
    # Act
    snap = job.cmd("snapshot")
    # Assert
    assert OTP_VALUE not in json.dumps(snap)


def test_snapshot_does_not_show_a_password_value(job):
    # Arrange
    job.open("/")
    # Act
    snap = job.cmd("snapshot")
    # Assert
    assert PASSWORD_VALUE not in json.dumps(snap)


def test_one_time_code_field_is_not_filled(job):
    # Arrange
    job.open("/")
    # Act
    res = job.cmd("fill", selector="#code", value="000000")
    # Assert
    assert (res["ok"], "owner's step" in res["error"]) == (False, True)


def test_passkey_button_is_not_pressed(job):
    # Arrange
    job.open("/")
    # Act
    res = job.cmd("click", selector="#passkey")
    # Assert
    assert (res["ok"], "owner's step" in res["error"]) == (False, True)


def test_order_button_is_not_pressed(job):
    # Arrange
    job.open("/")
    # Act
    res = job.cmd("click", selector="#buy")
    # Assert
    assert (res["ok"], "bridge" in res["error"]) == (False, True)


# ------------------------------------------------------------- audit (6)
def test_every_navigation_and_click_is_audited(job):
    # Arrange
    job.open("/")
    # Act
    job.cmd("click", selector="#next")
    # Assert
    actions = job.actions()
    assert (actions.count("navigation"), actions.count("click")) == (2, 1)


def test_redirect_hops_are_each_audited(job):
    # Arrange
    port = job.site.port
    # Act
    job.open("/redirect-ok")
    # Assert
    origins = [a["origin"] for a in job.audit() if a["action"] == "navigation"]
    assert origins == [f"http://{PUBLIC}:{port}", f"http://{OTHER}:{port}"]


def test_audit_never_holds_a_typed_value(job):
    # Arrange
    job.open("/")
    typed = "typed-by-the-agent-4711"
    # Act
    job.cmd("fill", selector="#q", value=typed)
    # Assert
    assert typed not in job.settings.audit.read_text(encoding="utf-8")


def test_audit_never_holds_a_path_or_a_query(job):
    # Arrange
    url = job.site.url("/second?token=abc123")
    # Act
    job.cmd("open", url=url)
    # Assert
    text = job.settings.audit.read_text(encoding="utf-8")
    assert ("abc123" in text, "/second" in text) == (False, False)


def test_audit_names_the_agent_on_every_line(job):
    # Arrange
    job.open("/")
    # Act
    agents = {line["agent"] for line in job.audit()}
    # Assert
    assert agents == {"agent-x"}


def test_command_from_another_agent_is_refused(job):
    # Arrange
    job.open("/")
    # Act
    res = job.cmd("snapshot", agent="agent-y")
    # Assert
    assert res["ok"] is False
