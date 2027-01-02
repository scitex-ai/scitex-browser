"""The browser host, seen from the agent host: how to reach it over SSH, and
how `scitex-browser-bridge setup` installs the relay there.

setup ships the relay (_server.py and the modules beside it, the extension,
its pin and the laptop launchers) over the same SSH login every command uses,
writes the default agent (who takes an operator chat line with no `@name`),
restarts the relay, and with --stage-windows places the extension folder and
the launchers under %USERPROFILE%.
"""

import base64
import json
import pathlib
import re
import secrets
import shlex
import subprocess
import sys
import time

HERE = pathlib.Path(__file__).resolve().parent
AGENT_NAME = re.compile(r"^[a-z0-9_-]{1,40}$")

# After a lost SSH connection only these are sent again: none of them changes
# anything or raises a prompt, so running one twice is harmless. Every other
# action is sent once and its parked answer is collected (see call()).
RETRY_SAFE = {"status", "list", "snapshot", "wait", "inbox"}
RETRY_WAITS = (1.0, 3.0)
MARK = "@@BB@@"
MARK_MISSING = "no reply from the browser host"


CLIENT = r"""
import asyncio, base64, json, os, pathlib, time
from websockets.asyncio.client import connect
REQ = json.loads(base64.b64decode("%(payload)s"))
D = pathlib.Path("%(dir)s").expanduser()
PARK = "%(park)s"
def park(text):
    # Keep the answer of an action that must not be repeated, so the caller
    # can still collect it when its SSH connection drops meanwhile.
    r = D / "results"
    r.mkdir(mode=0o700, exist_ok=True)
    for old in r.glob("*.json"):
        if time.time() - old.stat().st_mtime > 3600:
            old.unlink(missing_ok=True)
    fd = os.open(r / (PARK + ".tmp"), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.replace(r / (PARK + ".tmp"), r / (PARK + ".json"))
async def go():
    tok = (D / "agent.token").read_text().strip()
    async with connect("ws://127.0.0.1:%(port)d/", max_size=None, open_timeout=5, proxy=None) as ws:
        await ws.send(json.dumps({"role": "agent", "token": tok}))
        await ws.send(json.dumps(REQ))
        return await ws.recv()
try:
    out = asyncio.run(go())
except Exception as e:
    out = json.dumps({"ok": False, "error": "bridge unreachable on the browser host: " + type(e).__name__})
if PARK:
    park(out)
print("%(mark)s" + out)
# The parked copy stays: a write to a dying connection can look successful.
# It holds no page text, is private, and is removed after an hour (see park).
"""


COLLECT = r"""
import pathlib, time
f = pathlib.Path("%(dir)s").expanduser() / "results" / "%(park)s.json"
end = time.time() + %(wait)d
while time.time() < end and not f.exists():
    time.sleep(0.5)
if f.exists():
    print("%(mark)s" + f.read_text())
    f.unlink(missing_ok=True)
"""


def call_once(cfg, req, timeout, run=subprocess.run, park="", collect=False):
    """One SSH round trip. Returns (reply, transport_failed).

    ``park`` names a file on the browser host that keeps the answer until it
    has been delivered; ``collect=True`` fetches such an answer instead of
    sending the request again.
    """
    payload = base64.b64encode(json.dumps(req).encode()).decode()
    fields = {
        "payload": payload,
        "dir": cfg["dir"],
        "port": cfg["port"],
        "mark": MARK,
        "park": park,
        "wait": int(timeout),
    }
    source = (COLLECT if collect else CLIENT) % fields
    proc = run(
        ssh_argv(cfg["ssh_host"]) + ["exec python3 -"],
        input=source.encode(),
        capture_output=True,
        timeout=timeout + 20,
    )
    out = proc.stdout.decode("utf-8", "replace")
    if MARK not in out:
        err = proc.stderr.decode("utf-8", "replace").strip().splitlines()[-2:]
        reply = {
            "ok": False,
            "error": MARK_MISSING
            + " (ssh rc=%s): %s" % (proc.returncode, " | ".join(err)),
        }
        return reply, proc.returncode == 255
    return json.loads(out.rsplit(MARK, 1)[1].strip()), False


def call(cfg, action, req, timeout, run=subprocess.run, sleep=time.sleep):
    """Send a request once; survive a dropped SSH connection.

    Harmless actions are simply sent again. An action that acts or prompts is
    NEVER sent twice: its answer is parked on the browser host and collected
    over a new connection.
    """
    safe = action in RETRY_SAFE
    park = "" if safe else secrets.token_hex(12)
    reply, dropped = call_once(cfg, req, timeout, run, park=park)
    lost = dropped
    for wait in RETRY_WAITS:
        if not dropped:
            break
        sleep(wait)
        if safe:
            reply, dropped = call_once(cfg, req, timeout, run)
            reply.setdefault("retried", True)
        else:
            reply, dropped = call_once(cfg, req, timeout, run, park=park, collect=True)
            lost = MARK_MISSING in str(reply.get("error", ""))
            reply.setdefault("collected", True)
    if lost and not safe:
        reply["error"] += (
            " | the action may have run; check with snapshot before repeating it"
        )
    return reply


SETUP = r"""
set -e
D=%(dir)s
mkdir -p $D/src && chmod 700 $D
rm -rf $D/src/extension $D/src/laptop
umask 077
tar xzf - -C $D/src
cd $D
command -v python3 > $D/python-path
echo %(port)d > $D/port
%(default)s
echo %(agents)s > $D/legacy-agents.json
# laptop/relay.sh owns starting and stopping; exit 3 = the owner has stopped it.
export SCITEX_BROWSER_BRIDGE_HOME=$D
RC=0; bash $D/src/laptop/relay.sh start || RC=$?
python3 - <<'PY'
import pathlib, shutil, subprocess
d = pathlib.Path("%(dir)s").expanduser()
if %(stage)s:
    ps = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
    home = subprocess.run([ps, "-NoProfile", "-Command", "$env:USERPROFILE"], stdin=subprocess.DEVNULL,
                          capture_output=True, cwd="/mnt/c").stdout.decode().strip()
    win = subprocess.run(["wslpath", home], capture_output=True).stdout.decode().strip()
    stage = pathlib.Path(win) / "scitex-browser-bridge"
    stage.mkdir(exist_ok=True)
    # Double-clickable operator launchers (ASCII body, CRLF, Japanese file name).
    for src, name in (("pair-start.cmd", "ペアリング開始.cmd"), ("bridge-stop.cmd", "ブリッジ停止.cmd")):
        body = (d / "src" / "laptop" / src).read_bytes().replace(b"\r\n", b"\n")
        (stage / name).write_bytes(body.replace(b"\n", b"\r\n"))
        print("launcher:", stage / name)
    t = stage / "extension"
    shutil.rmtree(t, ignore_errors=True)
    shutil.copytree(d / "src" / "extension", t)   # code only: no secret is ever placed here
    print("extension folder:", t)
PY
ss -ltn | grep ':%(port)d ' || true
exit $RC
"""


def ssh_argv(host):
    return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host]


def default_agent_line(name):
    """The shell line in SETUP that records the default agent on the browser host.

    The relay gives an operator chat line without `@name` to this agent and
    records it in the inbox entry. Only a plain agent name is written.
    """
    name = str(name or "").strip().lower()
    if not AGENT_NAME.match(name):
        return "rm -f $D/default-agent"
    return "echo %s > $D/default-agent" % name


def setup(cfg, stage):
    tar = subprocess.run(
        [
            "tar",
            "czf",
            "-",
            "-C",
            str(HERE),
            "--exclude=__pycache__",
            "_server.py",
            "_access.py",
            "_downloads.py",
            "_pairing.py",
            "_pin.py",
            "_files.py",
            "_inbox.py",
            "extension.sha256",
            "extension",
            "laptop",
        ],
        capture_output=True,
        check=True,
    )
    script = SETUP % {
        "dir": cfg["dir"],
        "port": cfg["port"],
        "stage": "True" if stage else "False",
        "default": default_agent_line(cfg.get("default_agent")),
        "agents": shlex.quote(json.dumps(cfg.get("agents") or [])),
    }
    proc = subprocess.run(
        ssh_argv(cfg["ssh_host"]) + [script],
        input=tar.stdout,
        capture_output=True,
        timeout=90,
    )
    sys.stdout.write(proc.stdout.decode("utf-8", "replace"))
    sys.stderr.write(proc.stderr.decode("utf-8", "replace"))
    return {"ok": proc.returncode == 0}
