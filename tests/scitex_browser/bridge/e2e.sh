#!/bin/bash
# End-to-end proof in a THROWAWAY browser profile, driven from the agent host
# through the real CLI. It uses its own bridge (own state directory and port)
# on the browser host and never touches the operator's Chrome or his bridge.
#
#   SCITEX_BROWSER_BRIDGE_SSH_HOST=<browser host> e2e.sh [screenshot-prefix]
#
# The harness (e2e_harness.py, on the browser host) plays the operator with the
# real panel page: pairs, answers prompts, starts a grant, pauses, chats.
set -u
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
h() {
  printf '%s' "$1" | timeout 60 ssh -o BatchMode=yes "$HOST" \
    "C=$R/harness; rm -f \$C/out.json; cat > \$C/in.tmp && mv \$C/in.tmp \$C/in.json; for i in \$(seq 200); do [ -f \$C/out.json ] && break; sleep 0.2; done; cat \$C/out.json; echo"
}
pick() { python3 -c "import json,sys; d=json.load(sys.stdin); $1"; }
# with_operator approve|deny [shot] -- <cli args>: run the command, let the operator answer its prompt in the panel
with_operator() {
  local ans="$1" shot=""; shift
  if [ "$1" != "--" ]; then shot="$1"; shift; fi; shift
  ( bb "$@" > "$TMP/cmd.txt" ) &
  sleep 4
  local a=false; [ "$ans" = approve ] && a=true
  echo "operator sees in the panel: $(h "{\"do\":\"confirm\",\"approve\":$a,\"path\":\"${shot:+$SHOTS/$P$shot}\"}" | cut -c1-460)"
  wait; cat "$TMP/cmd.txt"
}
timed() { local t0; t0=$(date +%s.%N); bb "$@"; echo "  [took $(python3 -c "import time,sys; print('%.1f s' % (time.time()-float(sys.argv[1])))" "$t0")]"; }

echo "=== 0. stand up: own bridge, throwaway profile, pairing through the real panel"
bb setup
ssh -o BatchMode=yes "$HOST" "mkdir -p $R/harness && echo \$(( \$(date +%s) + 180 )) > $R/pair-until && cat > $R/e2e_harness.py" < "$HERE/e2e_harness.py"
timeout 75 ssh -o BatchMode=yes "$HOST" "rm -f $R/harness/ready.json; cd $R && STX_E2E_PORT=9346 STX_E2E_GRANTED=www.onamae.com,navi.onamae.com,github.com STX_E2E_CHROME=\$(ls -d ~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome | tail -1) setsid nohup python3 e2e_harness.py src/extension harness 1800 > harness.log 2>&1 < /dev/null & for i in \$(seq 150); do [ -f $R/harness/ready.json ] && break; sleep 0.4; done; cat $R/harness/ready.json; echo; tail -3 $R/harness.log"

T=$(h '{"do":"tabs"}'); echo "ALL TABS (operator's view): $T"
OUT=$(echo "$T" | pick 'print([t["id"] for t in d["tabs"] if t["index"]==0][0])')
AG=$(echo "$T" | pick 'g=[g["id"] for g in d["groups"] if g["title"]=="SciTeX Agents"][0]; print([t["id"] for t in d["tabs"] if t["groupId"]==g][0])')
WK=$(echo "$T" | pick 'g=[g["id"] for g in d["groups"] if g["title"]=="Work"][0]; print([t["id"] for t in d["tabs"] if t["groupId"]==g][0])')
WIN0=$(echo "$T" | pick 'print(d["windows"], len(d["tabs"]))')
echo "outside=$OUT agent=$AG work=$WK windows,tabs=$WIN0"

echo; echo "=== 1. (c) prompt in the panel, no new window; navigation approved"
bb status; bb list
with_operator approve 30_panel_prompt_navigation.png -- open https://navi.onamae.com/login
echo "windows,tabs after the prompt (must equal $WIN0): $(h '{"do":"tabs"}' | pick 'print(d["windows"], len(d["tabs"]))')"
bb snapshot | head -8
with_operator approve -- open https://www.onamae.com/

echo; echo "=== 2. tabs outside the group: refused before any prompt"
bb --tab "$OUT" snapshot
bb --tab "$WK" snapshot
bb --allow-write --tab "$OUT" click 'text=ログイン'

echo; echo "=== 3. (b) a site he has not added: refused"
bb open https://example.com/
bb open http://www.onamae.com/

echo; echo "=== 4. (b) HARD DENYLIST: github.com is GRANTED in this stand, and still refused"
h '{"do":"panel"}' | pick 'print("panel lists as granted:", [w for w in d["text"].split(" | ") if "." in w and " " not in w][:6])'
bb open https://github.com/
h '{"do":"goto","url":"https://github.com/"}'
bb list
bb snapshot
bb --allow-write click 'text=Sign in'
bb open https://www.onamae.com/
echo "operator tries to ADD denied sites in the panel:"
for s in mail.google.com dashboard.stripe.com my.1password.com console.aws.amazon.com www.smbc.co.jp; do
  h "{\"do\":\"site-add\",\"site\":\"$s\"}" | pick 'print("  ", d["site"], "->", d["panel_says"], "| granted:", [o for o in d["granted_now"] if d["site"] in o])'
done
h '{"do":"goto","url":"https://www.onamae.com/"}'

echo; echo "=== 5. FLOOR without a grant: read-only default, credential fields, every write prompted"
bb click 'text=ログイン'
python3 -m scitex_browser.bridge._cli --json snapshot > "$TMP/snap.json"
SEL=$(pick 'print([e for e in d["elements"] if e.get("name")=="aiSearchText"][0]["sel"])' < "$TMP/snap.json")
with_operator deny 31_panel_prompt_fill.png -- --allow-write fill "$SEL" scitex-bridge-test
h '{"do":"field","selector":"input[name=aiSearchText]"}'

echo; echo "=== 6. (a) TIME-BOXED GRANT, started by the operator's click in the panel"
echo "agent side has no such command:"; bb grant-start 10m 2>&1 | tail -2
h '{"do":"grant","choice":"10m"}'
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}32_panel_grant_running.png\"}" | cut -c1-200
echo "-- non-sensitive navigation inside the origin: NO prompt"
timed open https://www.onamae.com/domain/
timed open https://www.onamae.com/server/
echo "-- FLOOR (ii): sensitive URL inside the origin: still prompted"
with_operator deny 33_panel_prompt_sensitive_under_grant.png -- open 'https://www.onamae.com/domain/whois/'
echo "-- FLOOR (i): click and fill: still prompted"
python3 -m scitex_browser.bridge._cli --json snapshot > "$TMP/snap2.json"
LINK=$(pick 'c=[e for e in d["elements"] if e["tag"]=="a" and e.get("href","").startswith("https://www.onamae.com/") and e.get("text")]; print(c[0]["sel"])' < "$TMP/snap2.json")
with_operator deny -- --allow-write click "$LINK"
echo "-- another origin (granted site, not the grant's origin): prompted"
with_operator deny -- open https://navi.onamae.com/login
echo "-- hard-denied site under a grant: refused"
bb open https://github.com/
h '{"do":"grant-state"}'
echo "-- grant ends on PAUSE"
h '{"do":"pause","value":true}'; h '{"do":"grant-state"}'; h '{"do":"pause","value":false}'
echo "-- grant ends when the TAB LEAVES THE ORIGIN (operator navigates it)"
h '{"do":"grant","choice":"1h"}' | cut -c1-200
h '{"do":"goto","url":"https://navi.onamae.com/login"}'; h '{"do":"grant-state"}'
h '{"do":"goto","url":"https://www.onamae.com/"}'
echo "-- grant ends when the TAB LEAVES THE GROUP"
h '{"do":"grant","choice":"session"}' | cut -c1-240
h "{\"do\":\"ungroup\",\"tabId\":$AG}"; h '{"do":"grant-state"}'
h '{"do":"regroup","index":2}'
echo "-- after it ended, navigation is prompted again"
with_operator deny -- open https://www.onamae.com/domain/
echo "-- operator stops a grant by hand"
h '{"do":"grant","choice":"10m"}' | cut -c1-120; h '{"do":"grant-stop"}'

echo; echo "=== 7. (d) CHAT: operator -> agent from the panel's input box; agent -> panel"
h '{"do":"page-probe"}' | pick 'print("a web page script can reach the extension:", d)'
h '{"do":"chat","text":"次の更新日を確認して"}' | cut -c1-200
h '{"do":"chat","text":"[kkj] 入札書を確認して"}' | cut -c1-200
h '{"do":"chat","text":"@kkj これも"}' | cut -c1-200
echo "-- dispatcher (default agent) inbox:"; bb inbox
echo "-- again (already seen):"; bb inbox
echo "-- kkj inbox:"; SCITEX_CARDS_AGENT_ID=kkj bb inbox
echo "-- an agent not named in the configuration:"; SCITEX_CARDS_AGENT_ID=stranger bb inbox
SCITEX_CARDS_AGENT_ID=kkj bb reply '確認しました。3件あります。'
h "{\"do\":\"panel\",\"path\":\"$SHOTS/${P}34_panel_chat.png\"}" | cut -c1-60
h '{"do":"chat-read"}'
ssh -o BatchMode=yes "$HOST" "stat -c '%a %n' $R/inbox.jsonl; cat $R/inbox.jsonl"

echo; echo "=== 8. pause: refuses, stops an in-flight action, auto-denies a waiting prompt"
( bb --timeout 25 wait '#never-appears-xyz' > "$TMP/inflight.txt" ) &
sleep 4; h '{"do":"pause","value":true}'; wait; cat "$TMP/inflight.txt"
bb list; bb snapshot
h '{"do":"badge"}' | cut -c1-16
h '{"do":"pause","value":false}'
( bb open https://www.onamae.com/domain/ > "$TMP/waiting.txt" ) &
sleep 4; h '{"do":"pause","value":true}'; wait; cat "$TMP/waiting.txt"; h '{"do":"pause","value":false}'

echo; echo "=== 9. ambiguous group / operator takes the tab back"
h '{"do":"dup-group"}'; bb list; bb snapshot
h "{\"do\":\"ungroup\",\"tabId\":$OUT}"; bb list | head -2
h "{\"do\":\"ungroup\",\"tabId\":$AG}"; bb snapshot; bb --tab "$AG" snapshot

echo; echo "=== 10. logs: extension side (no values) and CLI audit"
h '{"do":"badge"}' | pick '[print(json.dumps(r,ensure_ascii=False)) for r in d["log"][-8:]]'
tail -5 "$SCITEX_BROWSER_BRIDGE_AUDIT"; stat -c '%a %n' "$SCITEX_BROWSER_BRIDGE_AUDIT"
/usr/bin/grep -c 'scitex-bridge-test\|確認しました\|入札書' "$SCITEX_BROWSER_BRIDGE_AUDIT" || echo "typed values and chat text in the audit log: 0 matches"

echo; echo "=== 11. tear down the stand (the operator's own bridge on 9344 is untouched)"
h '{"do":"quit"}'
ssh -o BatchMode=yes "$HOST" "sleep 2; kill \$(cat $R/bridge.pid) 2>/dev/null; sleep 1; ss -ltn | /usr/bin/grep -E ':934[46] '; ls /tmp | /usr/bin/grep -c stx-bridge-e2e"
rm -rf "$TMP"
