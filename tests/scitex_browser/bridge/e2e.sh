#!/bin/bash
# End-to-end proof in a THROWAWAY browser profile, driven from the agent host
# through the real CLI. It uses its own bridge (own state directory and port)
# on the browser host and never touches the operator's Chrome or his bridge.
#
#   SCITEX_BROWSER_BRIDGE_SSH_HOST=<browser host> e2e.sh [screenshot-prefix]
#
# The harness (e2e_harness.py, on the browser host) plays the operator with the
# real panel page: pairs, answers queued approvals (はい / いいえ), pauses, chats,
# uses the menu. Since 0.4.8 a command that needs his yes returns `pending: <id>`
# at once; the agent collects the outcome with `approvals wait <id>`.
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
# queue <cli args>: run a command that needs his yes; prints the pending id (empty: not queued)
queue() {
  local id
  id="$(python3 -m scitex_browser.bridge._cli --json "$@" 2>/dev/null | pick 'print(d.get("pending") or "")' 2>/dev/null)"
  echo "\$ scitex-browser-bridge $*  -> pending: ${id:-(not queued)}" >&2
  printf '%s' "$id"
}
# answer ID yes|no [shot]: the operator presses one of the item's two buttons
answer() {
  echo "operator answers $2 on item $1: $(h "{\"do\":\"answer\",\"answer\":\"$2\",\"id\":$1,\"path\":\"${3:+$SHOTS/$P$3}\"}" | cut -c1-360)"
}
# asked yes|no [shot] -- <cli args>: queue the command, he answers it, the agent collects the outcome
asked() {
  local ans="$1" shot="" id; shift
  if [ "$1" != "--" ]; then shot="$1"; shift; fi; shift
  id="$(queue "$@")"
  [ -n "$id" ] || { echo "  NOT QUEUED (expected a question)"; return; }
  answer "$id" "$ans" "$shot"
  bb --timeout 30 approvals wait "$id"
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

echo; echo "=== 6. RULING 4 (0.4.8): nothing silences the question; each action is its own item"
echo "-- answered yes once: the same action is asked again"
fixture controls
asked yes -- --allow-write click '#kaiyaku'; title
fixture controls
asked no -- --allow-write click '#kaiyaku'; title
echo "-- each item has exactly two buttons (yes / no), and no answer covers two items"
fixture controls
A="$(queue --allow-write click '#kaiyaku')"; B="$(queue --allow-write click '#next')"
h '{"do":"pending"}' | cut -c1-360
answer "$A" no; h '{"do":"pending"}' | cut -c1-200
answer "$B" no
bb --timeout 10 approvals wait "$A"; bb --timeout 10 approvals wait "$B"
echo "-- a third answer does not exist"
h '{"do":"answer","answer":"skip"}'
echo "-- CANCEL: the agent withdraws its item; it ends cancelled, his late yes runs nothing"
fixture controls
C="$(queue --allow-write click '#kaiyaku')"
bb approvals cancel "$C"
h "{\"do\":\"answer\",\"answer\":\"yes\",\"id\":$C,\"wait\":2}"
bb --timeout 5 approvals wait "$C"; title
echo "-- PAUSE cancels what waits"
fixture controls
C="$(queue --allow-write click '#kaiyaku')"
h '{"do":"pause","value":true}'; h '{"do":"pause","value":false}'
h "{\"do\":\"answer\",\"answer\":\"yes\",\"id\":$C,\"wait\":2}"
bb --timeout 5 approvals wait "$C"; title
echo "-- NEW CONVERSATION cancels what waits"
C="$(queue --allow-write click '#kaiyaku')"
h '{"do":"menu","item":"newChat"}' | cut -c1-160
bb --timeout 5 approvals wait "$C"; title
echo "-- nothing about it is stored (keys the extension keeps):"
h '{"do":"state"}'
echo "-- floors stand while items wait: denylist and secret fields"
fixture controls
C="$(queue --allow-write click '#kaiyaku')"
bb --allow-write fill '#cc' 4242424242424242
bb open https://github.com/
bb approvals cancel "$C"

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
ssh -o BatchMode=yes "$HOST" "stat -c '%a %n' $R/inbox.jsonl; cat $R/inbox.jsonl"

echo; echo "=== 10. PAUSE: refuses, stops an in-flight action, cancels what waits for his yes"
( bb --timeout 25 wait '#never-appears-xyz' > "$TMP/inflight.txt" ) &
sleep 4; h '{"do":"pause","value":true}'; wait; cat "$TMP/inflight.txt"
bb list; bb snapshot
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}46_panel_paused.png\"}" | cut -c1-120
h '{"do":"pause","value":false}'
C="$(queue open https://www.onamae.com/domain/renew/)"
h '{"do":"pause","value":true}'; bb --timeout 5 approvals wait "$C"; h '{"do":"pause","value":false}'

echo; echo "=== 11. LEAVE: ambiguous group / operator takes the tab back"
h '{"do":"dup-group"}'; bb list; bb snapshot
h "{\"do\":\"ungroup\",\"tabId\":$OUT}"; bb list | head -2
h "{\"do\":\"ungroup\",\"tabId\":$AG}"; bb snapshot; bb --tab "$AG" snapshot
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}47_panel_no_tabs.png\"}" | cut -c1-120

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
