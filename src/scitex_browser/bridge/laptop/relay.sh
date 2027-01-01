#!/usr/bin/env bash
# Starts and stops the relay on the browser host. Used by `setup`, pair.sh and
# stop.sh, so there is one way to do it.
#   relay.sh start           (re)start it; exit 3 if the owner has stopped it
#   relay.sh start --owner   the same, from his own launcher: ends his stop
#   relay.sh restart         restart it without changing the owner's stop
#   relay.sh stop            stop it and keep it stopped, also after a reboot
#   relay.sh status          running | stopped by the owner | not running
#   relay.sh unit            print the systemd unit
# With a systemd user manager the relay is a service: it starts at boot and
# after a crash. Without one it runs until the machine restarts.
set -u
D="${SCITEX_BROWSER_BRIDGE_HOME:-$HOME/.scitex/browser/bridge}"
UNIT=scitex-browser-bridge.service
UNIT_FILE="$HOME/.config/systemd/user/$UNIT"
PORT="$(cat "$D/port" 2>/dev/null || echo 9344)"
PY="$(cat "$D/python-path" 2>/dev/null || command -v python3)"
umask 077

# After a reboot the number in bridge.pid may belong to another program: only a
# process that runs this very relay counts, and only that one is ever killed.
ours() {
    local pid
    pid="$(cat "$D/bridge.pid" 2>/dev/null)"
    [[ $pid =~ ^[0-9]+$ ]] || return 1
    { tr '\0' '\n' <"/proc/$pid/cmdline"; } 2>/dev/null | grep -qxF "$D/src/_server.py"
}
end_ours() {
    ours || return 0
    kill "$(cat "$D/bridge.pid")"
    for _ in $(seq 1 25); do ours || return 0; sleep 0.2; done
    return 1
}
supervised() { [[ ${SCITEX_BROWSER_BRIDGE_SYSTEMD:-1} != 0 ]] && systemctl --user show-environment >/dev/null 2>&1; }
unit() {
    cat <<EOF
# Written by relay.sh of scitex-browser-bridge; the next start writes it again.
[Unit]
Description=SciTeX Browser Bridge relay (loopback only)
ConditionPathExists=!$D/stopped
StartLimitIntervalSec=0

[Service]
ExecStart="$PY" "$D/src/_server.py" --dir "$D" --port $PORT
Restart=always
RestartSec=5
UMask=0077
StandardOutput=append:$D/bridge.log
StandardError=append:$D/bridge.log

[Install]
WantedBy=default.target
EOF
}

start() {
    if [[ ${1:-} == --owner ]]; then
        rm -f "$D/stopped"
    elif [[ -e $D/stopped ]]; then
        echo "relay: stopped by the owner; not started (his launcher starts it again)" >&2
        return 3
    fi
    if supervised; then
        systemctl --user stop "$UNIT" 2>/dev/null
        end_ours || { echo "relay: the old one does not end" >&2; return 1; }
        mkdir -p "$(dirname "$UNIT_FILE")"
        unit >"$UNIT_FILE.new" && mv -f "$UNIT_FILE.new" "$UNIT_FILE" || return 1
        systemctl --user daemon-reload && systemctl --user enable "$UNIT" 2>/dev/null \
            && systemctl --user start "$UNIT" || { echo "relay: systemd did not start $UNIT" >&2; return 1; }
        [[ $(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null) == yes ]] \
            || echo "relay: starts at login, not at boot (loginctl enable-linger)" >&2
    else
        end_ours || { echo "relay: the old one does not end" >&2; return 1; }
        cd "$D" || return 1
        setsid nohup "$PY" "$D/src/_server.py" --dir "$D" --port "$PORT" >>"$D/bridge.log" 2>&1 </dev/null 9>&- &
        echo "relay: no systemd user manager here; it will not come back after a reboot" >&2
    fi
    for _ in $(seq 1 50); do ours && { echo "relay: running"; return 0; }; sleep 0.2; done
    echo "relay: did not start (see $D/bridge.log)" >&2
    return 1
}
stop() {
    : >"$D/stopped"
    if supervised; then systemctl --user stop "$UNIT" 2>/dev/null; fi
    end_ours && echo "relay: stopped"
}
status() {
    if ours; then echo "running"; elif [[ -e $D/stopped ]]; then echo "stopped by the owner"; else echo "not running"; return 1; fi
}

# Serialize start and stop. The detached relay must not inherit this lock.
lifecycle() {
    exec 9>"$D/relay.lock" || return 1
    flock -x 9 || return 1
    "$@"
}

case "${1:-}" in
    start) lifecycle start "${2:-}" ;;
    restart)
        [[ $# -eq 1 ]] || { echo "usage: relay.sh restart" >&2; exit 2; }
        lifecycle start
        ;;
    stop) lifecycle stop ;;
    status | unit) "$1" ;;
    *) sed -n '4,9s/^# *//p' "$0" >&2; exit 2 ;;
esac
