// A pending yes/no question must be impossible to miss, and the things that
// draw his eye must not be able to answer it (attention.js, panel.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { attentionNotice, NOTICE_BODY, raise, lower, listen, bring } from "../../../src/scitex_browser/bridge/extension/attention.js";
import { unlockedQuestion } from "../../../src/scitex_browser/bridge/extension/unlock.js";

const ALL = "../../../src/scitex_browser/bridge/";
// The service worker is background.js and the modules split out of it
// (link.js, owner.js, queue.js): read as one text wherever a test reads background.js.
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(ALL + "extension/" + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");

// A hand-written stand-in for the chrome areas attention.js calls.
const tick = () => new Promise((r) => setTimeout(r, 10));
function fakeChrome() {
  const c = { created: [], cleared: [], opened: [], activated: [], focused: [], clicked: null, iconClicked: null };
  c.action = { onClicked: { addListener: (fn) => { c.iconClicked = fn; } } };
  c.tabs = { update: async (id, o) => { c.activated.push([id, o]); } };
  c.windows = { update: async (id, o) => { c.focused.push([id, o]); } };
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
  assert.equal(n.message, "サイドパネルで内容を確認して「はい／いいえ」を押してください（答えるまで実行しません）");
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

test("click: on a tab outside the group, the toolbar icon takes him to the group tab he used last, with the panel", async () => {
  const c = fakeChrome();
  globalThis.chrome = c;
  const scope = { pinned: 5, ids: [11, 12], target: { id: 12, windowId: 1 } };
  let resyncs = 0;
  listen(() => scope, async () => { resyncs++; return scope; });
  c.iconClicked({ id: 13, groupId: -1 }); // he is on chatgpt.com, outside the group
  // inside the gesture, before anything is awaited: the panel is opened
  assert.deepEqual(c.opened, [{ tabId: 13 }, { tabId: 11 }, { tabId: 12 }]);
  await tick();
  assert.deepEqual(c.activated, [[12, { active: true }]]);
  assert.deepEqual(c.focused, [[1, { focused: true }]]);
  assert.equal(resyncs, 0);
});

test("click: on a group tab the toolbar icon opens the panel there and moves nothing", async () => {
  const c = fakeChrome();
  globalThis.chrome = c;
  const scope = { pinned: 5, ids: [11, 12], target: { id: 12, windowId: 1 } };
  assert.equal(await bring(() => scope, async () => scope, { id: 11, groupId: 5 }), false);
  assert.deepEqual(c.opened, [{ tabId: 11 }, { tabId: 12 }]);
  assert.deepEqual([c.activated, c.focused], [[], []]);
});

test("click: with no agent group the toolbar icon opens the setup panel where he is, as before", async () => {
  const c = fakeChrome();
  globalThis.chrome = c;
  const none = { pinned: null, ids: [], target: null };
  assert.equal(await bring(() => none, async () => none, { id: 13, groupId: -1 }), false);
  assert.deepEqual(c.opened, [{ tabId: 13 }]);
  assert.deepEqual([c.activated, c.focused], [[], []]);
});

test("click: a worker that has just started reads the group fresh before it moves him", async () => {
  const stale = { pinned: null, ids: [], target: null };
  const fresh = { pinned: 5, ids: [11, 12], target: { id: 12, windowId: 1 } };
  // from a tab outside the group: taken to the group tab
  const c = fakeChrome();
  globalThis.chrome = c;
  assert.equal(await bring(() => stale, async () => fresh, { id: 13 }), true);
  assert.deepEqual(c.activated, [[12, { active: true }]]);
  assert.deepEqual(c.opened, [{ tabId: 13 }, { tabId: 12 }]);
  // from a group tab: nothing moves
  const d = fakeChrome();
  globalThis.chrome = d;
  assert.equal(await bring(() => stale, async () => fresh, { id: 11 }), false);
  assert.deepEqual([d.opened, d.activated], [[{ tabId: 11 }], []]);
  // the fresh read fails: nothing moves, nothing throws
  const e = fakeChrome();
  globalThis.chrome = e;
  assert.equal(await bring(() => stale, async () => { throw new Error("gone"); }, { id: 13 }), false);
  assert.deepEqual(e.activated, []);
});

test("notification: his click takes him to the agent group tab with the panel, and does nothing else", async () => {
  const c = fakeChrome();
  globalThis.chrome = c;
  const scope = { pinned: 5, ids: [11, 12], target: { id: 12, windowId: 1 } };
  listen(() => scope, async () => scope);
  c.clicked("ask-42");
  assert.deepEqual(c.opened, [{ tabId: 11 }, { tabId: 12 }]);
  await tick();
  assert.deepEqual([c.activated, c.focused], [[[12, { active: true }]], [[1, { focused: true }]]]);
  c.clicked("something-else"); // not ours
  await tick();
  assert.equal(c.opened.length, 2);
  assert.equal(c.activated.length, 1);
  // no agent group: nothing is opened, nothing is activated
  const d = fakeChrome();
  globalThis.chrome = d;
  const none = { pinned: null, ids: [], target: null };
  listen(() => none, async () => none);
  d.clicked("ask-1");
  await tick();
  assert.deepEqual([d.opened, d.activated, d.focused], [[], [], []]);
  // without the notifications API nothing throws and the question still stands in the panel
  globalThis.chrome = { runtime: c.runtime, action: c.action };
  raise(1, "x");
  lower(1);
  listen(() => none, async () => none);
});

test("SAFETY: the notification cannot answer; the answer still comes from the panel page only", async () => {
  const att = await code("attention.js");
  for (const bad of ["buttons", "onButtonClicked", "confirm-answer", "resolve(", "confirms", "sendMessage", "storage", "approve"]) {
    assert.equal(att.includes(bad), false, bad);
  }
  // the panel is opened, a tab shown and a window focused inside bring() only, and bring() runs
  // from his click on the toolbar icon or on the notification, nowhere else
  const body = att.slice(att.indexOf("export async function bring("), att.indexOf("export function listen("));
  // watching() only reads: is he looking at an agent tab? It moves nothing.
  const reads = att.slice(att.indexOf("async function watching("), att.indexOf("export async function tell("));
  assert.equal(/update|create|remove|move|group\(|open\(/.test(reads), false);
  // wake() shows the tab of a silent page: only one of his agent group, only from inject() (target.js)
  const wakes = att.slice(att.indexOf("export async function wake("), att.indexOf("export function stuck("));
  assert.match(wakes, /shownScope\(\)\.pinned == null \|\| f\.target\.groupId !== shownScope\(\)\.pinned\) return false;/);
  assert.equal([...(await code("target.js")).matchAll(/\bwake\(tabId, (true|false)\)/g)].length, 2);
  for (const name of ["background.js", "chat.js", "page.js", "guard.js", "panel.js", "panelscope.js"]) assert.equal(/\bwake\(/.test(await code(name)), false, name);
  const rest = att.replace(body, "").replace(reads, "").replace(wakes, "");
  for (const api of ["chrome.sidePanel.open", "chrome.tabs", "chrome.windows"]) assert.equal(rest.includes(api), false, api);
  assert.equal([...att.matchAll(/chrome\.sidePanel\.open\(/g)].length, 1);
  assert.deepEqual([...att.matchAll(/chrome\.tabs\.(\w+)\(([^)]*)\)/g)].map((m) => [m[1], m[2]]), [["query", "{ active: true, windowId: w.id }"], ["get", "tabId"], ["update", "f.target.id, { active: true }"], ["update", "f.target.id, { active: true }"]]);
  assert.deepEqual([...att.matchAll(/chrome\.windows\.(\w+)\(([^)]*)\)/g)].map((m) => [m[1], m[2]]), [["getLastFocused", ""], ["update", "f.target.windowId, { focused: true }"], ["update", "f.target.windowId, { focused: true }"]]);
  assert.equal([...att.matchAll(/chrome\.(tabs|windows)\b/g)].length, 7); // the reads, wake() and bring(); no create, remove, move, group
  assert.deepEqual([...att.matchAll(/\bbring\(/g)].map((m) => att.slice(m.index - 40, m.index).includes("export async function") ? "def" : "call"), ["def", "call", "call", "call"]);
  assert.match(att, /chrome\.action\.onClicked\.addListener\(\(tab\) => \{ bring\(scope, resync, tab\); \}\);/);
  // the other two calls stand inside the listener for his click on a notification
  const click = att.slice(att.indexOf("chrome.notifications.onClicked.addListener((nid) => {"));
  assert.equal([...click.matchAll(/\bbring\(/g)].length, 2);
  assert.match(click, /bring\(\(\) => \(s\.ids\.includes\(target\.id\) \? \{ \.\.\.s, target \} : s\), resync, undefined\);/); // only a tab of his group
  assert.match(click, /else if \(id\.startsWith\(PREFIX\) \|\| id\.startsWith\(SAY\)\) bring\(scope, resync, undefined\);/);
  // no other file touches these APIs, activates a tab, or can call bring()
  for (const name of ["background.js", "chat.js", "target.js", "panel.js", "page.js", "guard.js", "denylist.js", "unlock.js", "unlockstore.js",
    "panelscope.js", "composer.js", "voice.js", "mic.js"]) {
    const source = await code(name);
    const text = name === "background.js"
      ? source.replace("await chrome.tabs.update(tab.id, { active: true });", "")
      : source;
    for (const api of ["chrome.notifications", "chrome.sidePanel.open", "chrome.windows", "onButtonClicked", "active: true", "bring", "chrome.action.onClicked"]) {
      assert.equal(text.includes(api), false, name + ": " + api);
    }
  }
  // the one place a question is answered is unchanged: the panel-only listener
  const bg = await code("background.js");
  assert.equal([...bg.matchAll(/claimApproval\(id\)/g)].length, 1);
  assert.equal([...bg.matchAll(/answer\(m\)/g)].length, 2); // definition and the panel-gated call
  const listener = bg.slice(bg.indexOf("chrome.runtime.onMessage.addListener("));
  assert.ok(listener.indexOf("isPanelSender(sender, chrome.runtime.id, PANEL_URL)") < listener.indexOf('if (m.type === "confirm-answer")'));
  // ONE notice for the whole queue: raised when it stops being empty, removed when it is empty again; the badge counts
  const ask = bg.slice(bg.indexOf("async function queued("), bg.indexOf("async function settled("));
  assert.match(ask, /if \(before === 0\) raise\(QUEUE_NOTICE, text\);/);
  assert.equal([...bg.matchAll(/\braise\(/g)].length, 1);
  assert.match(bg, /if \(\(await pendingCount\(\)\) === 0\) lower\(QUEUE_NOTICE\);/);
  assert.match(bg, /if \(asking\) \{ text = String\(Math\.min\(waiting, 99\)\); badge = "#D93025"; \}/);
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
  assert.match(fn, /const open = st\.approvals;/);
  assert.ok(fn.includes('"確認待ち・" + Math.max(0, Math.floor((st.now - m.created) / 60000)) + " 分前から（答えるまで実行しません）"'));
  assert.equal(/deadline|残り/.test(fn), false); // no countdown: a question does not time out to "no" in two minutes
  assert.match(fn, /el\("div", "t", m\.text\)/); // the whole question, as text
  assert.match(fn, /for \(const \[label, cls, approve\] of \[\["はい", "yes", true\], \["いいえ", "", false\]\]\) \{/);
  assert.match(fn, /send\(\{ type: "confirm-answer", id: m\.id, approve \}\)/);
  assert.equal(/innerHTML|insertAdjacentHTML/.test(fn), false);
  assert.match(panel, /async function render\(\) \{[\s\S]*?renderPending\(st\);/);
});

test("a question raised while he is on a tab outside the group stays open, reaches him, and is answerable", async () => {
  // 1. Asking does not look at where he is or whether a panel is open: the question is
  //    registered, the notification raised and the badge painted every time.
  const bg = await code("background.js");
  const ask = bg.slice(bg.indexOf("async function queued("), bg.indexOf("async function settled("));
  assert.match(ask, /await addApproval\(item\);[\s\S]{0,160}if \(before === 0\) raise\(QUEUE_NOTICE, text\);\s*paint\(\)\.catch\(\(\) => \{\}\);/);
  for (const bad of ["panels", "tabs", "scopeNow", "syncPanels", "active", "sidePanel"]) {
    assert.equal(ask.includes(bad), false, bad);
  }
  // 2. Hiding the panel on outside tabs ends no question: panelscope.js knows nothing of them,
  //    and a closing panel only clears the "not in this conversation" memory.
  const scope = await code("panelscope.js");
  for (const bad of ["confirms", "denyAllConfirms", "lower", "notifications", "sendMessage"]) assert.equal(scope.includes(bad), false, bad);
  assert.match(bg, /port\.onDisconnect\.addListener\(\(\) => \{\s*panels\.delete\(port\);\s*\}\);/); // a closing panel ends nothing
  // its definition; the pause, "new conversation" and a new pairing: his own acts only
  assert.deepEqual([...bg.matchAll(/denyAllConfirms\(([^)]*)\)/g)].map((m) => m[1]).sort(), ["", '"new conversation"', '"pairing changed"', "reason"]);
  // 3. The answer is taken by question id from the panel page, whichever tab that panel sits on.
  const answer = bg.slice(bg.indexOf("async function answer(m)"), bg.indexOf("chrome.runtime.onMessage.addListener("));
  assert.match(answer, /const id = Number\(m\.id\);/);
  assert.match(answer, /const entry = await claimApproval\(id\);/);
  for (const bad of ["tabs", "groupId", "scopeNow", "active", "windowId"]) assert.equal(answer.includes(bad), false, bad);
  // 4. On the outside tab: the notification is raised; his click on it, or on the toolbar icon,
  //    shows the group tab he used last with the panel open, where the question is pinned.
  const c = fakeChrome();
  globalThis.chrome = c;
  const scope13 = { pinned: 5, ids: [11, 12], target: { id: 12, windowId: 1 } };
  listen(() => scope13, async () => scope13);
  raise(77, "kkj: ボタン「確定」を押してよいですか？");
  assert.equal(c.created[0].id, "ask-77");
  assert.equal(c.created[0].options.requireInteraction, true);
  c.clicked("ask-77");
  await tick();
  assert.deepEqual([c.opened, c.activated], [[{ tabId: 11 }, { tabId: 12 }], [[12, { active: true }]]]);
  c.iconClicked({ id: 13, groupId: -1 });
  await tick();
  assert.deepEqual(c.activated, [[12, { active: true }], [12, { active: true }]]);
  assert.deepEqual(c.cleared, []); // bringing him there answers nothing: the notification stays until he answers
  const panel = await code("panel.js");
  assert.match(panel, /function renderPending\(st\)/);
});
