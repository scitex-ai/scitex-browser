// What the side panel says about the connection (steps.js, panel.js): one
// status line, one next action, numbered steps, plain words; the pairing steps
// stay on screen until this Chrome is connected or he cancels.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { LINK, GROUP_TITLE } from "../../../src/scitex_browser/bridge/extension/guard.js";
import {
  STRINGS, FOLDER, TRY_MS, WINDOW_MS, UNREAD_MS, pickLang, needsPairing, keepPairing, panelStep, toggleLabel, deliveryLine,
} from "../../../src/scitex_browser/bridge/extension/steps.js";

const EXT = "../../../src/scitex_browser/bridge/extension/";
const src = (name) => readFile(new URL(EXT + name, import.meta.url), "utf8");
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");

const NOW = 1_800_000_000_000;
const base = { access: true, configured: true, connected: true, link: "paired and connected", paused: false, expired: false, groupFound: true, tabCount: 2, actUntil: null, now: NOW };
// (the folder line is a path he pastes, not words he reads)
const allText = (s) => [s.status, ...(s.next ? [s.next.title, s.next.body, ...s.next.steps.filter((l) => l !== FOLDER)] : [])].join("\n");

// The words he could not understand, and the internal ones: none of them is shown.
const JARGON = ["グループにタブなし", "未ペアリング", "ペアリングスタート", "ブリッジ", "時間切れ", "接続中・", "未設定", "有効にする", "拡張子", ".cmd", "refused", "bridge", "WebSocket", "token"];

test("steps: first run - not paired: status, ① and the three things to do, with the folder", () => {
  const s = panelStep({ ...base, connected: false, configured: false, link: "not paired" }, "ja");
  assert.equal(s.status, "未接続：まだペアリングしていません");
  assert.equal(s.next.title, "① ペアリングする");
  assert.equal(s.next.button, "pair");
  assert.equal(s.next.alt, null); // nothing to go back to
  assert.deepEqual(s.next.steps.map((l) => l.slice(0, 2)), ["1.", "%U", "2.", "3."]);
  assert.ok(s.next.steps.includes(FOLDER));
  assert.equal(FOLDER, "%USERPROFILE%\\scitex-browser-bridge");
  assert.ok(s.next.steps[2].includes("「ペアリング開始」をダブルクリック"));
  assert.ok(s.next.steps[3].includes("3分以内") && s.next.steps[3].includes("「" + STRINGS.ja.pairButton + "」"));
  assert.equal(s.next.body.split("。").filter(Boolean).length, 1); // one sentence of what happens
});

test("steps: the bridge does not know this Chrome, or the window was closed: pair again", () => {
  const again = panelStep({ ...base, connected: false, link: LINK.unpaired }, "ja");
  assert.equal(again.status, "未接続：もう一度ペアリングが必要です");
  assert.equal(again.next.button, "pair");
  assert.equal(again.next.alt, null); // the old pairing is gone: no "cancel"
  const late = panelStep({ ...base, connected: false, link: LINK.closed }, "ja");
  assert.equal(late.status, "未接続：つながりませんでした。手順 2 をしてから、3分以内にもう一度押してください");
  assert.equal(late.next.button, "pair");
});

test("steps: a first press that did not connect is said so, then forgotten after the window", () => {
  // first run: no earlier pairing, so the worker only knows "not paired"; the panel knows he pressed
  const st = { ...base, connected: false, configured: false, link: "not paired" };
  const at = (ms) => panelStep({ ...st, triedAt: NOW - ms }, "ja").status;
  assert.equal(at(1000), "未接続：まだペアリングしていません"); // still trying
  assert.equal(at(TRY_MS + 1), STRINGS.ja.setupLate);
  assert.equal(at(WINDOW_MS - 1), STRINGS.ja.setupLate);
  assert.equal(at(WINDOW_MS + 1), "未接続：まだペアリングしていません");
  assert.equal(panelStep({ ...st, triedAt: 0 }, "ja").status, "未接続：まだペアリングしていません");
});

test("steps: THE BUG - the pairing steps stay while the bridge restarts or is not up yet", () => {
  // he needed pairing; then the launcher restarted the bridge, or he pressed with no bridge running
  let shown = keepPairing(false, { ...base, connected: false, link: LINK.unpaired });
  assert.equal(shown, true);
  for (const link of ["disconnected", "bridge not reachable", "never connected"]) {
    shown = keepPairing(shown, { ...base, connected: false, link });
    assert.equal(shown, true, link);
    const s = panelStep({ ...base, connected: false, link, pairing: shown }, "ja");
    assert.equal(s.next.button, "pair", link);
    assert.ok(s.next.steps.includes(FOLDER), link);
    assert.equal(s.next.alt, "cancel", link); // he has an earlier pairing: he may go back to it
  }
  // the bridge welcomed this Chrome: done, the steps go
  assert.equal(keepPairing(shown, { ...base, connected: true }), false);
  // no answer from the worker for a moment: keep what is on screen
  assert.equal(keepPairing(true, null), true);
  assert.equal(keepPairing(false, null), false);
});

test("steps: cancel puts the steps away and the panel waits for the old pairing", () => {
  const st = { ...base, connected: false, link: "bridge not reachable", pairing: false };
  assert.equal(needsPairing(st), false);
  assert.equal(keepPairing(false, st), false); // a dropped connection alone does not ask for pairing
  const s = panelStep(st, "ja");
  assert.equal(s.status, "未接続：自動でつなぎ直しています");
  assert.equal(s.next.title, "操作は不要です");
  assert.equal(s.next.button, null);
  assert.equal(s.next.alt, "again"); // and the way back to the steps
});

test("steps: another Chrome holds the connection", () => {
  const s = panelStep({ ...base, connected: false, link: LINK.busy }, "ja");
  assert.equal(s.status, "未接続：別の Chrome がすでにつながっています");
  assert.equal(s.next.button, null);
  assert.equal(s.next.alt, "again");
});

test("steps: connected, no tab in the group: ② and how to put a tab there", () => {
  for (const st of [{ ...base, groupFound: false, tabCount: 0 }, { ...base, tabCount: 0 }]) {
    const s = panelStep(st, "ja");
    assert.equal(s.status, "接続済み：AI が操作できるタブはまだありません");
    assert.equal(s.next.title, "② 操作させたいタブを「" + GROUP_TITLE + "」グループに入れる");
    assert.ok(s.next.steps[0].includes("右クリック"));
    assert.ok(s.next.steps.some((l) => l.includes("タブを新しいグループに追加")));
    assert.ok(s.next.steps.some((l) => l.includes(GROUP_TITLE)));
    assert.equal(s.next.button, null);
  }
});

test("steps: connected with tabs: one line, nothing to do", () => {
  const s = panelStep(base, "ja");
  assert.equal(s.status, "接続済み：AI が操作できるのは「SciTeX Agents」グループのタブ（2 個）だけです");
  assert.equal(s.dot, "on");
  assert.equal(s.next, null);
  const timed = panelStep({ ...base, actUntil: NOW + 14.5 * 60000 }, "ja");
  assert.ok(timed.status.endsWith("（あと 15 分）"));
});

test("steps: paused, timer over, and access removed say what they mean", () => {
  const p = panelStep({ ...base, paused: true }, "ja");
  assert.equal(p.status, "接続済み・一時停止中：AI はどのタブも操作しません");
  assert.equal(p.dot, "hold");
  assert.equal(toggleLabel(true, "ja"), "AI の操作を再開");
  assert.equal(toggleLabel(false, "ja"), "AI を一時停止");
  const e = panelStep({ ...base, expired: true }, "ja");
  assert.equal(e.status, "接続済み・停止中：タイマーの時間が終わったので、AI はどのタブも操作しません");
  assert.ok(e.next.body.includes("15分だけ動かす"));
  const a = panelStep({ ...base, access: false }, "ja");
  assert.equal(a.next.button, "enable");
  assert.equal(a.status, "接続済み：ただし Chrome の許可が外れていて、AI はタブを操作できません");
  // not paired AND no access: still ① first; the pairing button asks Chrome for the access too
  assert.equal(panelStep({ ...base, access: false, configured: false, connected: false }, "ja").next.button, "pair");
  assert.equal(panelStep(null, "ja").status, "拡張と通信できません。Chrome を開き直してください。");
});

test("steps: no jargon, exactly one status line and at most one button in every state", () => {
  const states = [
    { ...base, connected: false, configured: false, link: "not paired" },
    { ...base, connected: false, link: LINK.unpaired },
    { ...base, connected: false, link: LINK.closed },
    { ...base, connected: false, link: "disconnected", pairing: true },
    { ...base, connected: false, link: "disconnected" },
    { ...base, connected: false, link: LINK.busy },
    { ...base, access: false },
    { ...base, paused: true },
    { ...base, expired: true },
    { ...base, tabCount: 0 },
    base,
  ];
  for (const lang of ["ja", "en"]) {
    for (const st of states) {
      const s = panelStep(st, lang);
      assert.equal(typeof s.status, "string");
      assert.equal(s.status.includes("\n"), false, s.status);
      assert.ok(s.next == null || ["pair", "enable", null].includes(s.next.button));
      if (lang === "ja") for (const bad of JARGON) assert.equal(allText(s).includes(bad), false, bad + " in " + allText(s));
    }
  }
  for (const lang of ["ja", "en"]) {
    for (const t of [toggleLabel(true, lang), toggleLabel(false, lang)]) assert.notEqual(t, "再開");
  }
});

test("steps: the status line always says first whether it is connected", () => {
  const on = [base, { ...base, paused: true }, { ...base, expired: true }, { ...base, access: false }, { ...base, tabCount: 0 }];
  const off = [{ link: "not paired", configured: false }, { link: LINK.unpaired }, { link: LINK.closed }, { link: LINK.busy }, { link: "disconnected" }];
  for (const st of on) {
    assert.ok(panelStep(st, "ja").status.startsWith("接続済み"), panelStep(st, "ja").status);
    assert.ok(panelStep(st, "en").status.startsWith("Connected"), panelStep(st, "en").status);
  }
  for (const st of off) {
    assert.ok(panelStep({ ...base, connected: false, ...st }, "ja").status.startsWith("未接続"));
    assert.ok(panelStep({ ...base, connected: false, ...st }, "en").status.startsWith("Not connected"));
  }
});

test("steps: English where the panel's language is not Japanese, with the same keys", () => {
  assert.equal(pickLang("ja"), "ja");
  assert.equal(pickLang("ja-JP"), "ja");
  for (const ui of ["en-US", "en", "de", "", undefined]) assert.equal(pickLang(ui), "en", String(ui));
  assert.deepEqual(Object.keys(STRINGS.en).sort(), Object.keys(STRINGS.ja).sort());
  const s = panelStep({ ...base, connected: false, configured: false, link: "not paired" }, "en");
  assert.equal(s.status, "Not connected: not paired yet");
  assert.equal(s.next.title, "1. Pair");
  assert.equal(/[぀-ヿ]/.test(s.status + s.next.title + s.next.body), false);
});

test("panel: the status line and the next action come from steps.js; the old words are gone", async () => {
  const panel = await code("panel.js");
  const html = await src("panel.html");
  assert.match(panel, /import \{ STRINGS, pickLang, panelStep, keepPairing, toggleLabel, deliveryLine \} from "\.\/steps\.js";/);
  // the panel's own language, so this line is never English in a Japanese panel (his screenshot, 2026-12-22)
  assert.match(panel, /const LANG = pickLang\(document\.documentElement\.lang\);/);
  assert.equal(panel.includes("getUILanguage"), false);
  assert.match(html, /<html lang="ja">/);
  assert.match(panel, /\$\("statusText"\)\.textContent = s\.status;/);
  assert.match(panel, /\$\("toggle"\)\.textContent = toggleLabel\(st\.paused, LANG\);/);
  // the steps outlive one panel and one attempt: kept for the browser session
  assert.match(panel, /chrome\.storage\.session\.set\(\{ pairSteps: v \}\)/);
  assert.match(panel, /if \(st\) setPairSteps\(keepPairing\(pairSteps, st\)\);/);
  for (const bad of ["再開\"", "グループにタブなし", "未ペアリング", "時間切れ", "接続中", "有効にする", "linkAdvice", "innerHTML"]) {
    assert.equal(panel.includes(bad) || html.includes(bad), false, bad);
  }
  // written as text, one line per step
  assert.match(panel, /\$\("stepDetail"\)\.replaceChildren\(\.\.\.n\.steps\.map\(\(t\) => el\("div", t\.startsWith\("%"\) \? "path" : "", t\)\)\);/);
  for (const id of ["stepTitle", "setupText", "stepDetail", "pair", "enable", "stepAlt"]) assert.ok(html.includes('id="' + id + '"'), id);
});

test("launcher: the black window names the panel's button by its label", async () => {
  const sh = await readFile(new URL("../../../src/scitex_browser/bridge/laptop/pair.sh", import.meta.url), "utf8");
  assert.ok(sh.includes("「" + STRINGS.ja.pairButton + "」"));
  assert.equal(sh.includes("ブリッジとペアリング"), false);
});

// ============================================================ chat delivery
test("chat: under his line - delivered to whom at once, unread after 5 minutes, read when it answers", () => {
  const sent = { kind: "out", text: "もしもし", ref: "c1", to: "affairs", deliveredAt: NOW };
  assert.equal(deliveryLine(sent, NOW, "ja"), "affairs に届きました");
  assert.equal(deliveryLine(sent, NOW + UNREAD_MS - 1, "ja"), "affairs に届きました");
  assert.equal(deliveryLine(sent, NOW + UNREAD_MS, "ja"), "affairs に届きました。まだ読まれていません");
  assert.equal(deliveryLine({ ...sent, readAt: NOW + 1 }, NOW + UNREAD_MS * 3, "ja"), "affairs が読みました");
  assert.equal(UNREAD_MS, 5 * 60000);
  // the relay has not said yet (or an older relay never says): nothing is claimed
  assert.equal(deliveryLine({ kind: "out", text: "x", ref: "c2" }, NOW, "ja"), "");
  assert.equal(deliveryLine({ ...sent, to: "" }, NOW, "ja"), "届きましたが、受け取る AI が決まっていません");
  assert.equal(deliveryLine({ kind: "out", ref: "c3", lost: true }, NOW, "ja"), "届きませんでした。もう一度送ってください");
  // only his own lines carry it
  for (const kind of ["in", "sys", "ask"]) assert.equal(deliveryLine({ ...sent, kind }, NOW, "ja"), "");
  assert.equal(deliveryLine(sent, NOW + UNREAD_MS, "en"), "Delivered to affairs. Not read yet");
  assert.equal(deliveryLine({ ...sent, readAt: NOW }, NOW, "en"), "Read by affairs");
});

test("chat: the worker keys each line, records the relay's answer, and an answer from that agent marks it read", async () => {
  const link = await code("link.js");
  const chat = await code("chat.js");
  const panel = await code("panel.js");
  assert.match(link, /const line = \{ type: "chat", text, ref \};/);
  assert.match(link, /await chatAppend\(\{ kind: "out", text, ref,/);
  assert.match(link, /await chatDelivered\(String\(msg\.ref \|\| ""\), String\(msg\.to \|\| ""\)\.slice\(0, 40\), msg\.stored !== false\);/);
  assert.match(link, /if \(text\) await chatAppend\(\{ kind: "in", agent, text \}\);\s*if \(text\) tell\(agent, text\)\.catch\(\(\) => \{\}\);\s*(?:\/\/[^\n]*\s*)?if \(text\) await chatReadBy\(agent\);/);
  // read only by the agent it was delivered to, and only his own lines
  assert.match(chat, /m\.kind === "out" && m\.deliveredAt && !m\.readAt && m\.to && m\.to === String\(agent \|\| ""\)\.toLowerCase\(\)/);
  // shown as text under the line; the list is rebuilt when a line's state changes
  assert.match(panel, /const said = deliveryLine\(m, now, LANG\);\s*if \(said\) d\.append\(el\("div", "said", said\)\);/);
  assert.match(panel, /st\.chat\.map\(\(m\) => m\.answer \|\| deliveryLine\(m, st\.now, LANG\)\)/);
});
