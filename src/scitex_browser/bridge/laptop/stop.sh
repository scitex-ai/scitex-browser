#!/usr/bin/env bash
# Operator-side stop, run on the laptop (WSL) by double-clicking ブリッジ停止.cmd.
# Stops the bridge and closes any pairing window. The pairing itself is kept.
set -u
D="$HOME/.scitex/browser/bridge"
rm -f "$D/pair-until"
if [ -f "$D/bridge.pid" ] && kill -0 "$(cat "$D/bridge.pid")" 2>/dev/null; then
    kill "$(cat "$D/bridge.pid")"
    sleep 1
fi
if ss -ltn 2>/dev/null | grep -q ":$(cat "$D/port" 2>/dev/null || echo 9344) "; then
    echo "結果: 停止できませんでした。エージェントに連絡してください。"
    exit 1
fi
echo "結果: ブリッジを停止しました。エージェントは Chrome を操作できません。"
