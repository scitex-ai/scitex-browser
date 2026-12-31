#!/usr/bin/env bash
# Operator-side stop, run on the laptop (WSL) by double-clicking ブリッジ停止.cmd.
# Stops the bridge and closes any pairing window. The pairing itself is kept.
# It stays stopped, also after a restart of the laptop and when an agent runs
# `setup`, until he starts ペアリング開始.cmd.
set -u
D="$HOME/.scitex/browser/bridge"
rm -f "$D/pair-until"
bash "$D/src/laptop/relay.sh" stop >/dev/null
if ss -ltn 2>/dev/null | grep -q ":$(cat "$D/port" 2>/dev/null || echo 9344) "; then
    echo "結果: 停止できませんでした。エージェントに連絡してください。"
    exit 1
fi
echo "結果: ブリッジを停止しました。エージェントは Chrome を操作できません。"
