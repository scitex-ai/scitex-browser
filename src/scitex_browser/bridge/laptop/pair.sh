#!/usr/bin/env bash
# Operator-side pairing, run on the laptop (WSL) by double-clicking
# ペアリング開始.cmd. Every run is a FRESH pairing: the previous pairing is
# discarded, the bridge is restarted (dropping any connected extension) and a
# 3-minute pairing window is opened. Nothing is paired unless the operator
# clicks 「ペアリングする」 in the extension side panel within that window.
#   pair.sh          real run
#   pair.sh --dry    print what would happen; change nothing
set -u
D="$HOME/.scitex/browser/bridge"
PORT="$(cat "$D/port" 2>/dev/null || echo 9344)"
WINDOW=180
PY="$(cat "$D/python-path" 2>/dev/null || command -v python3)"

running() { [ -f "$D/bridge.pid" ] && kill -0 "$(cat "$D/bridge.pid")" 2>/dev/null; }

echo "=== SciTeX ブラウザブリッジ：ペアリング ==="
if [ "${1:-}" = "--dry" ]; then
    echo "[確認のみ] 何も変更しません。"
    echo "  ブリッジ: $(running && echo 起動中 || echo 停止中)"
    echo "  ペアリング: $([ -f "$D/ext.token.sha256" ] && echo 済み || echo 未)"
    echo "  Python: $PY"
    echo "  本番では: 古いペアリングを破棄 → ブリッジ再起動 → ${WINDOW}秒の受付"
    exit 0
fi
if [ ! -f "$D/src/_server.py" ] || [ ! -x "$PY" ]; then
    echo "エラー: ブリッジが未インストールです。エージェントに連絡してください。"
    exit 1
fi

umask 077
rm -f "$D/pair-until" "$D/ext.token.sha256"
if running; then
    kill "$(cat "$D/bridge.pid")"
    sleep 1
fi
cd "$D" || exit 1
setsid nohup "$PY" "$D/src/_server.py" --dir "$D" --port "$PORT" >>"$D/bridge.log" 2>&1 </dev/null &
sleep 2
if ! running; then
    echo "エラー: ブリッジを起動できませんでした（$D/bridge.log）。"
    exit 1
fi
echo "$(($(date +%s) + WINDOW))" >"$D/pair-until"

echo
echo "  3分以内に Chrome の SciTeX パネルで「ペアリングする」を押してください"
echo "  （パネルが閉じていたら、Chrome 右上の SciTeX アイコンを押すと開きます）"
echo
left=$WINDOW
while [ "$left" -gt 0 ]; do
    if [ -f "$D/ext.token.sha256" ]; then
        printf '\r                              \r'
        echo "結果: ペアリング完了。"
        echo "パネルの表示が「接続済み」なら成功です。"
        echo "「拒否」などが出ていたら、この画面を閉じてもう一度実行してください。"
        exit 0
    fi
    printf '\r  残り %3d 秒 ' "$left"
    sleep 1
    left=$((left - 1))
done
rm -f "$D/pair-until"
printf '\r                              \r'
echo "結果: 3分経過。ペアリングされませんでした（受付は閉じました）。"
echo "やり直すには、もう一度ダブルクリックしてください。"
exit 2
