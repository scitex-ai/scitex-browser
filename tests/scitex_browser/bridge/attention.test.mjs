// A pending yes/no question must be impossible to miss, and the things that
// draw his eye must not be able to answer it (attention.js, panel.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { attentionNotice, NOTICE_BODY, raise, lower, listen } from "../../../src/scitex_browser/bridge/extension/attention.js";
import { unlockedQuestion } from "../../../src/scitex_browser/bridge/extension/unlock.js";

const ALL = "../../../src/scitex_browser/bridge/";
const src = (name) => readFile(new URL(ALL + "extension/" + name, import.meta.url), "utf8");
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");

// A hand-written stand-in for the two chrome areas attention.js calls.
function fakeChrome() {
  const c = { created: [], cleared: [], opened: [], clicked: null };
  c.runtime = { lastError: undefined, getURL: (p) => "chrome-extension://abcdefghijklmnopabcdefghijklmnop/" + p };
  c.notifications = {
    create: (id, options, cb) => { c.created.push({ id, options }); if (cb) cb(id); },
    clear: (id, cb) => { c.cleared.push(id); if (cb) cb(true); },
    onClicked: { addListener: (fn) => { c.clicked = fn; } },
  };
  c.sidePanel = { open: async (o) => { c.opened.push(o); } };
  return c;
}

test("notice: the title says what is being asked; the body is one fixed sentence, never the fields", () => {
  const n = attentionNotice("kkj: ボタン「確定」を押してよいですか？");
  assert.equal(n.title, "エージェントが確認を待っています: kkj: ボタン「確定」を押してよいですか？");
  assert.equal(n.message, "サイドパネルで内容を確認して「はい／いいえ」を押してください（答えないと実行しません）");
  assert.equal(NOTICE_BODY, n.message);
  // an unlocked-host question: the first line in the title; the fields stay in the panel
  const q = unlockedQuestion({ cmd: "click", agent: "kkj", host: "cp.onamae.ne.jp", element: { label: "保存", formFields: [
    { label: "許可する差出人", value: "info@example.co.jp", field: { type: "text", name: "wl" }, secret: "" }] } });
  const u = attentionNotice(q);
  assert.equal(u.title, "エージェントが確認を待っています: kkj: [cp.onamae.ne.jp] ボタン「保存」を押してよいですか？");
  assert.equal(u.message, NOTICE_BODY);
  assert.equal(JSON.stringify(u).includes("info@example.co.jp") || JSON.stringify(u).includes("許可する差出人") || JSON.stringify(u).includes("送信される内容"), false);
  // a fill: the typed value is on the question's second line, so it stays in the panel too
  const f = attentionNotice(unlockedQuestion({ cmd: "fill", agent: "kkj", host: "cp.onamae.ne.jp", value: "typed-VALUE@example.jp", selector: "#wl",
    element: { label: "許可する差出人", field: { type: "text", name: "whitelist" }, secret: "" } }));
  assert.equal(f.message, NOTICE_BODY);
  assert.equal(JSON.stringify(f).includes("typed-VALUE"), false);
  // whatever the question holds, the body is that sentence
  for (const t of ["a\nb\nc", "", undefined, "x".repeat(9000) + "\nsecret-in-line-2"]) assert.equal(attentionNotice(t).message, NOTICE_BODY);
  assert.equal(JSON.stringify(attentionNotice("q\nsecret-in-line-2")).includes("secret-in-line-2"), false);
  // bounded, whatever the page said
  const big = attentionNotice("x".repeat(5000) + "\n" + "y".repeat(5000));
  assert.ok(big.title.length <= 120 && big.message === NOTICE_BODY);
  for (const v of [undefined, null, "", 5]) assert.equal(typeof attentionNotice(v).title, "string");
});

test("notification: raised for the question, stays until answered, and has NO buttons", () => {
  const c = fakeChrome();
  globalThis.chrome = c;
  raise(42, "kkj: ボタン「確定」を押してよいですか？");
  assert.equal(c.created.length, 1);
  const { id, options } = c.created[0];
  assert.equal(id, "ask-42");
  assert.equal(options.type, "basic");
  assert.equal(options.requireInteraction, true);
  assert.equal(options.buttons, undefined); // it cannot say yes
  assert.deepEqual(Object.keys(options).sort(), ["iconUrl", "message", "priority", "requireInteraction", "title", "type"]);
  assert.ok(options.title.includes("確定"));
  lower(42);
  assert.deepEqual(c.cleared, ["ask-42"]);
});

test("notification: his click opens the side panel in the group's window and does nothing else", async () => {
  const c = fakeChrome();
  globalThis.chrome = c;
  listen(async () => 7);
  await c.clicked("ask-42");
  assert.deepEqual(c.opened, [{ windowId: 7 }]);
  await c.clicked("something-else");
  assert.equal(c.opened.length, 1);
  // no agent group: nothing is opened
  const d = fakeChrome();
  globalThis.chrome = d;
  listen(async () => null);
  await d.clicked("ask-1");
  assert.deepEqual(d.opened, []);
  // without the notifications API nothing throws and the question still stands in the panel
  globalThis.chrome = { runtime: c.runtime };
  raise(1, "x");
  lower(1);
  listen(async () => 1);
});

test("SAFETY: the notification cannot answer; the answer still comes from the panel page only", async () => {
  const att = await code("attention.js");
  for (const bad of ["buttons", "onButtonClicked", "confirm-answer", "resolve(", "confirms", "sendMessage", "storage", "approve"]) {
    assert.equal(att.includes(bad), false, bad);
  }
  // the panel is opened from his click on the notification, nowhere else
  assert.equal([...att.matchAll(/chrome\.sidePanel\.open\(/g)].length, 1);
  const click = att.slice(att.indexOf("chrome.notifications.onClicked.addListener("));
  assert.ok(click.includes("chrome.sidePanel.open({ windowId })"));
  assert.equal(att.slice(0, att.indexOf("chrome.notifications.onClicked.addListener(")).includes("chrome.sidePanel.open("), false);
  // no other file touches either API, and none creates or focuses a window
  for (const name of ["background.js", "chat.js", "target.js", "panel.js", "page.js", "guard.js", "denylist.js", "unlock.js", "unlockstore.js"]) {
    const text = await code(name);
    for (const api of ["chrome.notifications", "chrome.sidePanel.open", "chrome.windows", "onButtonClicked"]) {
      assert.equal(text.includes(api), false, name + ": " + api);
    }
  }
  assert.equal(att.includes("chrome.windows"), false);
  // the one place a question is answered is unchanged: the panel-only listener
  const bg = await code("background.js");
  assert.equal([...bg.matchAll(/entry\.resolve\(m\.approve === true \? "yes" : "no"\)/g)].length, 1);
  assert.equal([...bg.matchAll(/answer\(m\)/g)].length, 2); // definition and the panel-gated call
  const listener = bg.slice(bg.indexOf("chrome.runtime.onMessage.addListener("));
  assert.ok(listener.indexOf("isPanelSender(sender, chrome.runtime.id, PANEL_URL)") < listener.indexOf('if (m.type === "confirm-answer")'));
  // raised when the question opens, removed when it is answered or times out; a visible badge
  const ask = bg.slice(bg.indexOf("async function askOperator("), bg.indexOf("function denyAllConfirms("));
  assert.match(ask, /paint\(\)\.catch\(\(\) => \{\}\);\s*raise\(id, text\);/);
  assert.match(ask, /lower\(id\);\s*await chatPatch\(id, \{ answer \}\);/);
  assert.match(bg, /if \(asking\) \{ text = "確認"; badge = "#D93025"; \}/);
  const m = JSON.parse(await src("manifest.json"));
  assert.ok(m.permissions.includes("notifications"));
});

test("panel: a pending question is pinned at the top with the time left and the same answers", async () => {
  const html = await src("panel.html");
  assert.ok(html.indexOf('<div id="pending" hidden></div>') > 0);
  assert.ok(html.indexOf('id="pending"') < html.indexOf('id="chat"'));
  assert.match(html, /#pending \{[^}]*border-bottom: 2px solid #d93025/);
  const panel = await code("panel.js");
  const fn = panel.slice(panel.indexOf("function renderPending("), panel.indexOf("function renderUnlock("));
  assert.match(fn, /st\.chat\.filter\(\(m\) => m\.kind === "ask" && !m\.answer && st\.open\.includes\(m\.id\)\)/);
  assert.ok(fn.includes('"確認待ち・残り " + Math.max(0, Math.ceil((m.deadline - st.now) / 1000)) + " 秒（答えないと実行しません）"'));
  assert.match(fn, /el\("div", "t", m\.text\)/); // the whole question, as text
  assert.match(fn, /for \(const \[label, cls, approve, skip\] of m\.noSkip \? choices\.slice\(0, 2\) : choices\)/);
  assert.match(fn, /send\(\{ type: "confirm-answer", id: m\.id, approve, skip \}\)/);
  assert.equal(/innerHTML|insertAdjacentHTML/.test(fn), false);
  assert.match(panel, /renderUnlock\(st\);\s*renderPending\(st\);/);
});
