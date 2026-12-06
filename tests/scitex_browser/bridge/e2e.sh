#!/bin/bash
# End-to-end proof in a THROWAWAY browser profile, driven from the agent host
# through the real CLI. It uses its own bridge (own state directory and port)
# on the browser host and never touches the operator's Chrome or his bridge.
#
#   SCITEX_BROWSER_BRIDGE_SSH_HOST=<browser host> e2e.sh [screenshot-prefix]
#
# The harness (e2e_harness.py, on the browser host) plays the operator with the
# real panel page: pairs, answers the yes/no line, pauses, chats, uses the menu.
set -u
export LC_ALL=C.UTF-8
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$(cd "$HERE/../../../src" && pwd)"
HOST="${SCITEX_BROWSER_BRIDGE_SSH_HOST:?set SCITEX_BROWSER_BRIDGE_SSH_HOST}"
P="${1:-}"
TMP="$(mktemp -d)"
export SCITEX_BROWSER_BRIDGE_DIR='~/.scitex/browser/bridge-e2e'
export SCITEX_BROWSER_BRIDGE_PORT=9346
export SCITEX_BROWSER_BRIDGE_AGENTS=affairs,kkj
export SCITEX_BROWSER_BRIDGE_DEFAULT_AGENT=affairs
export SCITEX_BROWSER_BRIDGE_AUDIT="$TMP/audit.jsonl"
export SCITEX_CARDS_AGENT_ID=affairs
export PYTHONPATH="$SRC"
R='$HOME/.scitex/browser/bridge-e2e'   # expanded on the browser host
SHOTS="/home/$(ssh -o BatchMode=yes "$HOST" whoami)/.scitex/browser/bridge-e2e/harness"

bb() { echo "\$ scitex-browser-bridge $*"; python3 -m scitex_browser.bridge._cli "$@" 2>&1 | cut -c1-500; echo "  [exit ${PIPESTATUS[0]}]"; }
h1() {
  printf '%s' "$1" | timeout 60 ssh -o BatchMode=yes "$HOST" \
    "C=$R/harness; rm -f \$C/out.json; cat > \$C/in.tmp && mv \$C/in.tmp \$C/in.json; for i in \$(seq 200); do [ -f \$C/out.json ] && break; sleep 0.2; done; cat \$C/out.json; echo"
}
# The SSH hop to the browser host drops now and then: an operator step that got
# no answer at all is done again, so a later step never runs on a wrong stand.
h() {
  local out i
  for i in 1 2 3; do
    out="$(h1 "$1" 2>/dev/null)"
    if [ -n "$out" ]; then printf '%s\n' "$out"; return 0; fi
    sleep 3
  done
  echo '{"error": "operator step got no answer: '"${1//\"/}"'"}'
}
pick() { python3 -c "import json,sys; d=json.load(sys.stdin); $1"; }
# asked yes|no|skip [shot] -- <cli args>: run the command, let the operator answer its one line in the chat
asked() {
  local ans="$1" shot=""; shift
  if [ "$1" != "--" ]; then shot="$1"; shift; fi; shift
  ( bb "$@" > "$TMP/cmd.txt" ) &
  sleep 4
  echo "operator sees in the chat: $(h "{\"do\":\"answer\",\"answer\":\"$ans\",\"path\":\"${shot:+$SHOTS/$P$shot}\"}" | cut -c1-360)"
  wait; cat "$TMP/cmd.txt"
}
timed() { local t0; t0=$(date +%s.%N); bb "$@"; echo "  [took $(python3 -c "import time,sys; print('%.1f s' % (time.time()-float(sys.argv[1])))" "$t0") - no question]"; }
title() { h '{"do":"title"}' | pick 'print("  page title is now:", d["title"])'; }
chat() { h '{"do":"chat-read"}' | pick 'print("  chat:", d["chat"].replace("\n", " / "))'; }
fixture() { h "{\"do\":\"fixture\",\"name\":\"$1\"}" > /dev/null; }

echo "=== 0. stand up: own bridge, throwaway profile, pairing through the real panel"
bb setup
ssh -o BatchMode=yes "$HOST" "mkdir -p $R/harness && rm -f $R/audit.jsonl && echo \$(( \$(date +%s) + 180 )) > $R/pair-until && cat > $R/e2e_harness.py" < "$HERE/e2e_harness.py"
timeout 75 ssh -o BatchMode=yes "$HOST" "rm -f $R/harness/ready.json; cd $R && STX_E2E_PORT=9346 STX_E2E_CHROME=\$(ls -d ~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome | tail -1) setsid nohup python3 e2e_harness.py src/extension harness 1800 > harness.log 2>&1 < /dev/null & for i in \$(seq 150); do [ -f $R/harness/ready.json ] && break; sleep 0.4; done; cat $R/harness/ready.json; echo; tail -3 $R/harness.log"

T=$(h '{"do":"tabs"}'); echo "ALL TABS (operator's view): $T"
OUT=$(echo "$T" | pick 'print([t["id"] for t in d["tabs"] if t["index"]==0][0])')
AG=$(echo "$T" | pick 'g=[g["id"] for g in d["groups"] if g["title"]=="SciTeX Agents"][0]; print([t["id"] for t in d["tabs"] if t["groupId"]==g][0])')
WK=$(echo "$T" | pick 'g=[g["id"] for g in d["groups"] if g["title"]=="Work"][0]; print([t["id"] for t in d["tabs"] if t["groupId"]==g][0])')
WIN0=$(echo "$T" | pick 'print(d["windows"], len(d["tabs"]))')
echo "outside=$OUT agent=$AG work=$WK windows,tabs=$WIN0"

echo; echo "=== 1. RULING 1: a tab in the group is read and navigated with no question, on any https site, no site list"
bb status; bb list
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}40_panel_idle.png\"}" | cut -c1-200
timed open https://www.onamae.com/domain/
bb snapshot | head -6
timed open https://example.com/
bb snapshot | head -4
bb open http://www.onamae.com/
timed open https://www.onamae.com/
echo "windows,tabs (must equal $WIN0): $(h '{"do":"tabs"}' | pick 'print(d["windows"], len(d["tabs"]))')"

echo; echo "=== 2. tabs outside the group: refused"
bb --tab "$OUT" snapshot
bb --tab "$WK" snapshot
bb --allow-write --tab "$OUT" click 'text=ログイン'
bb newtab https://example.com/ 2>&1 | tail -2

echo; echo "=== 3. FLOOR A: hard denylist, on every command, though the tab is in the group"
bb open https://github.com/
bb open https://mail.google.com/
h '{"do":"goto","url":"https://github.com/"}'
bb list
bb snapshot
bb --allow-write click 'text=Sign in'
bb wait
bb open https://www.onamae.com/
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}41_panel_denied_tab.png\"}" > /dev/null; chat
h '{"do":"goto","url":"https://www.onamae.com/"}'

echo; echo "=== 4. FLOOR B: secret fields are never read or filled; ordinary fields are, with no question"
fixture controls
bb fill '#q' hello
python3 -m scitex_browser.bridge._cli --json snapshot > "$TMP/snap.json"
pick 'print("  snapshot values:", {e.get("name") or e["sel"]: e.get("value") for e in d["elements"] if e["tag"]=="input"})' < "$TMP/snap.json"
timed --allow-write fill '#q' scitex-bridge-test
h '{"do":"field","selector":"#q"}'
bb --allow-write fill '#cc' 4242424242424242
bb --allow-write fill '#otp' 123456
h '{"do":"field","selector":"#cc"}'

echo; echo "=== 5. RULING 4: money / irreversible actions get ONE yes/no line in the chat"
echo "-- an ordinary button: no question"
timed --allow-write click '#menu'; title
echo "-- 解約する, answered いいえ: not clicked"
fixture controls
asked no 42_panel_question.png -- --allow-write click '#kaiyaku'; title
echo "-- 解約する, answered はい: clicked"
asked yes -- --allow-write click '#kaiyaku'; title
echo "-- a form submit (POST) with an innocent label: asked"
fixture controls
asked no -- --allow-write click '#next'; title
echo "-- a link whose address says renew, label says こちら: asked"
asked no -- --allow-write click '#renew'; title
echo "-- navigation to such an address: asked"
asked no -- open https://www.onamae.com/domain/renew/
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}43_panel_answers.png\"}" > /dev/null

echo; echo "=== 6. RULING 4: 「この会話中は聞かない」 lasts for this conversation only"
fixture controls
asked skip -- --allow-write click '#kaiyaku'; title
fixture controls
echo "-- same conversation: not asked"
timed --allow-write click '#kaiyaku'; title
echo "-- he CLOSES THE PANEL and opens it again: asked again"
h '{"do":"panel-reopen"}' | cut -c1-120
fixture controls
asked no -- --allow-write click '#kaiyaku'; title
echo "-- NEW CONVERSATION: asked again"
asked skip -- --allow-write click '#kaiyaku'
h '{"do":"menu","item":"newChat"}' | cut -c1-160
fixture controls
asked no -- --allow-write click '#kaiyaku'; title
echo "-- PAUSE and resume: asked again"
asked skip -- --allow-write click '#kaiyaku'
h '{"do":"pause","value":true}'; h '{"do":"pause","value":false}'
fixture controls
asked no -- --allow-write click '#kaiyaku'; title
echo "-- menu 「確認を毎回きくに戻す」: asked again"
asked skip -- --allow-write click '#kaiyaku'
h '{"do":"menu","item":"askAlways"}' | cut -c1-80
fixture controls
asked no -- --allow-write click '#kaiyaku'; title
echo "-- nothing about it is stored (keys the extension keeps):"
h '{"do":"state"}'
echo "-- floors still stand while not asking: denylist and secret fields"
asked skip -- --allow-write click '#kaiyaku'
fixture controls
bb --allow-write fill '#cc' 4242424242424242
bb open https://github.com/
h '{"do":"menu","item":"askAlways"}' > /dev/null

echo; echo "=== 7. SIGN-IN: one chat line, the form is never touched"
fixture signin
bb --allow-write click '#menu'; title
bb --allow-write fill '#q' x
bb --allow-write click '#go'
bb snapshot | head -3
chat
h '{"do":"menu","item":"newChat"}' > /dev/null
timed open https://navi.onamae.com/login
bb --allow-write click 'text=ログイン'
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}44_panel_signin.png\"}" > /dev/null; chat
timed open https://www.onamae.com/

echo; echo "=== 8. RULING 6: optional timer (stricter mode)"
h '{"do":"menu","item":"timer:15m"}' | cut -c1-80
bb snapshot | head -2
h '{"do":"expire-timer"}'
bb snapshot; bb list
h '{"do":"menu","item":"timer:off"}' | cut -c1-80
bb snapshot | head -2

echo; echo "=== 9. CHAT: operator -> agent from the panel's input box; agent -> panel"
h '{"do":"page-probe"}' | pick 'print("a web page script can reach the extension:", d)'
h '{"do":"chat","text":"次の更新日を確認して"}' | cut -c1-200
h '{"do":"chat","text":"[kkj] 入札書を確認して"}' | cut -c1-200
echo "-- dispatcher (default agent) inbox:"; bb inbox
echo "-- again (already seen):"; bb inbox
echo "-- kkj inbox:"; SCITEX_CARDS_AGENT_ID=kkj bb inbox
echo "-- an agent not named in the configuration:"; SCITEX_CARDS_AGENT_ID=stranger bb inbox
SCITEX_CARDS_AGENT_ID=kkj bb reply '確認しました。3件あります。'
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}45_panel_chat.png\"}" | cut -c1-60
chat
echo "-- a real conversation: his line, an agent reply with a list, code and a link, one yes/no line"
h '{"do":"menu","item":"newChat"}' > /dev/null
h '{"do":"chat","text":"example.jp と example.com について、自動更新の状態と次回の更新日を確認して、まとめてください。変更は何もしないでください。"}' > /dev/null
SCITEX_CARDS_AGENT_ID=kkj bb reply $'確認しました。**変更は行っていません。**\n\n- example.jp: 自動更新 **オン**、次回 `2027-03-31`\n- example.com: 自動更新 **オフ**、期限 `2027-01-15`\n\n手順は次のとおりです。\n\n1. ドメイン一覧を開く\n2. 契約情報を読む\n\n```\nwhois example.com | grep Expiry\n```\n\n詳しくは https://www.onamae.com/domain/ を見てください。<img src=x onerror=alert(1)>' | tail -2
h '{"do":"chat","text":"ありがとう。example.com の更新ページを開いて。"}' > /dev/null
asked no -- open https://www.onamae.com/domain/renew/
bb reply '更新ページは開いていません（「いいえ」と答えられたため）。必要なときにもう一度言ってください。' > /dev/null
echo "-- the Enter that confirms a Japanese conversion does not send; Shift+Enter adds a line; Enter sends"
h '{"do":"ime-enter","text":"かくにんしました"}'
DRAFT='ありがとう。\n追加で、example.org は更新しない予定なので、\n自動更新が切れているかも見てください。\nよろしくお願いします。'
echo "-- 360 px (default side panel width) and 480 px, light and dark; the header must not be cut"
h "{\"do\":\"panel\",\"width\":360,\"scheme\":\"light\",\"draft\":\"$DRAFT\",\"path\":\"$SHOTS/${P}48_panel_360.png\"}" | cut -c1-110
h "{\"do\":\"panel\",\"width\":480,\"path\":\"$SHOTS/${P}49_panel_480.png\"}" | cut -c1-110
h "{\"do\":\"panel\",\"width\":360,\"scheme\":\"dark\",\"path\":\"$SHOTS/${P}50_panel_360_dark.png\"}" | cut -c1-110
h "{\"do\":\"panel\",\"width\":480,\"path\":\"$SHOTS/${P}51_panel_480_dark.png\"}" | cut -c1-110
h "{\"do\":\"panel\",\"width\":360,\"scheme\":\"light\",\"draft\":\"\",\"menu\":true,\"path\":\"$SHOTS/${P}52_panel_menu.png\"}" | cut -c1-110
h "{\"do\":\"panel\",\"width\":320,\"path\":\"$SHOTS/${P}53_panel_320.png\"}" | cut -c1-110
h '{"do":"panel","width":400}' > /dev/null
h "{\"do\":\"hint\",\"path\":\"$SHOTS/${P}54_hint_outside_group.png\"}"
ssh -o BatchMode=yes "$HOST" "stat -c '%a %n' $R/inbox.jsonl; cat $R/inbox.jsonl"

echo; echo "=== 10. PAUSE: refuses, stops an in-flight action, answers a waiting question with no"
( bb --timeout 25 wait '#never-appears-xyz' > "$TMP/inflight.txt" ) &
sleep 4; h '{"do":"pause","value":true}'; wait; cat "$TMP/inflight.txt"
bb list; bb snapshot
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}46_panel_paused.png\"}" | cut -c1-120
h '{"do":"pause","value":false}'
( bb open https://www.onamae.com/domain/renew/ > "$TMP/waiting.txt" ) &
sleep 4; h '{"do":"pause","value":true}'; wait; cat "$TMP/waiting.txt"; h '{"do":"pause","value":false}'

echo; echo "=== 11. LEAVE: ambiguous group / operator takes the tab back"
h '{"do":"dup-group"}'; bb list; bb snapshot
h "{\"do\":\"ungroup\",\"tabId\":$OUT}"; bb list | head -2
h "{\"do\":\"ungroup\",\"tabId\":$AG}"; bb snapshot; bb --tab "$AG" snapshot
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}47_panel_no_tabs.png\"}" | cut -c1-120

echo; echo "=== 11b. PANEL SCOPE: the side panel exists on group tabs only"
h "{\"do\":\"regroup\",\"tabId\":$AG}" > /dev/null; sleep 2
echo "-- tab 2 in the group:"; h '{"do":"panel-scope"}'
h "{\"do\":\"ungroup\",\"tabId\":$AG}" > /dev/null; sleep 2
echo "-- he takes it out of the group:"; h '{"do":"panel-scope"}'
h "{\"do\":\"regroup\",\"tabId\":$AG}" > /dev/null; sleep 2
echo "-- and puts it back:"; h '{"do":"panel-scope"}'
h "{\"do\":\"ungroup\",\"tabId\":$AG}" > /dev/null

echo; echo "=== 11c. UPDATE: a newer copy on disk -> one line in the panel -> he presses it -> that version runs, pairing kept"
h "{\"do\":\"regroup\",\"tabId\":$AG}" > /dev/null
HASH0=$(ssh -o BatchMode=yes "$HOST" "cut -c1-12 $R/ext.token.sha256")
bb status | /usr/bin/grep -i 'version\|note\|exit'
echo "-- same version on disk: no line, but the menu item still reloads"
h '{"do":"update","via":"menu"}'
echo "-- a newer copy is staged"
h '{"do":"stage","version":"99.0.1"}'
sleep 22; bb status | /usr/bin/grep -i 'version\|note\|exit'
h "{\"do\":\"update\",\"path\":\"$SHOTS/${P}55_panel_update_line.png\",\"after\":\"$SHOTS/${P}56_panel_after_update.png\"}"
bb status | /usr/bin/grep -i 'version\|note\|paired\|exit'
HASH1=$(ssh -o BatchMode=yes "$HOST" "cut -c1-12 $R/ext.token.sha256")
echo "pairing hash before/after: $HASH0 $HASH1 $([ "$HASH0" = "$HASH1" ] && echo UNCHANGED || echo CHANGED)"
bb snapshot | head -2
echo "-- what the update can reach: the extension's own files only"
h '{"do":"state"}'
h "{\"do\":\"ungroup\",\"tabId\":$AG}" > /dev/null

echo; echo "=== 12. RULING 5: audit on disk only (browser host and agent host), nothing in the panel"
h '{"do":"state"}'
ssh -o BatchMode=yes "$HOST" "stat -c '%a %n' $R/audit.jsonl; wc -l < $R/audit.jsonl; tail -4 $R/audit.jsonl; /usr/bin/grep -c 'confirmed' $R/audit.jsonl"
tail -3 "$SCITEX_BROWSER_BRIDGE_AUDIT"; stat -c '%a %n' "$SCITEX_BROWSER_BRIDGE_AUDIT"
/usr/bin/grep -c 'scitex-bridge-test\|4242424242424242\|確認しました\|入札書' "$SCITEX_BROWSER_BRIDGE_AUDIT" || echo "typed values and chat text in the agent-host audit log: 0 matches"
ssh -o BatchMode=yes "$HOST" "/usr/bin/grep -c 'scitex-bridge-test\|4242424242424242\|確認しました\|入札書' $R/audit.jsonl || echo 'typed values and chat text in the browser-host audit log: 0 matches'"

echo; echo "=== 13. tear down the stand (the operator's own bridge on 9344 is untouched)"
h '{"do":"quit"}'
ssh -o BatchMode=yes "$HOST" "sleep 2; kill \$(cat $R/bridge.pid) 2>/dev/null; sleep 1; ss -ltn | /usr/bin/grep -E ':934[46] '; ls /tmp | /usr/bin/grep -c stx-bridge-e2e"
rm -rf "$TMP"
