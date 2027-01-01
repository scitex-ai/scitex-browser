// The owner's no-ask on one tab (noask.js, noaskstore.js, and the places in
// guard.js / background.js / owner.js / panel.js that honour it).
// Operator, 2026-12-22: 「確認いらない」「generate も確認いらない」.
//
// Bounds under test:
//   A  only the owner's side panel can turn it on, for a tab in the group, not while paused
//   B  30 minutes (= UNLOCK_MS); ends on やめる, tab close, leaving the group,
//      pause, new pairing, Chrome restart (session storage)
//   C  while it holds money and sending are asked: routine submits and dialog buttons are not
//   D  floors A and B, the sign-in press, the purchase and the reload are unchanged
//   E  audit and the panel
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  GROUP_TITLE, UNLOCK_MS, authorize, confirmReason, sensitiveField, auditRecord, unlockCovers,
} from "../../../src/scitex_browser/bridge/extension/guard.js";
import {
  NOASK_MS, NOASKS_KEEP, noAskDecision, noAskEnded, sweepNoAsks, withNoAsk, noAskCovers, noAskRows, noAskAudit,
} from "../../../src/scitex_browser/bridge/extension/noask.js";
import { RELOCK_JA } from "../../../src/scitex_browser/bridge/extension/unlock.js";

const ALL = "../../../src/scitex_browser/bridge/";
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(ALL + "extension/" + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");

const ID = "abcdefghijklmnopabcdefghijklmnop";
const PANEL = "chrome-extension://" + ID + "/panel.html";
const panel = { id: ID, url: PANEL, origin: "chrome-extension://" + ID };
const PIN = 7;
const group = { id: PIN, title: GROUP_TITLE };
const tab = { id: 100, groupId: PIN, url: "https://app.example.com/tokens" };
const NOW = 1_800_000_000_000;
const ask = (extra = {}) => noAskDecision({
  sender: panel, runtimeId: ID, panelUrl: PANEL, tab, group, pinnedGroupId: PIN, paused: false, pairedAt: 5, now: NOW, ...extra,
});
const rec = (extra = {}) => ({ tabId: 100, since: NOW, until: NOW + NOASK_MS, pairedAt: 5, ...extra });
const ctx = (extra = {}) => ({ now: NOW + 60_000, paused: false, pairedAt: 5, tab, group, pinnedGroupId: PIN, ...extra });
const btn = (label, extra = {}) => ({ label, kind: "button", isLink: false, submits: false, ...extra });
const quiet = (q) => confirmReason({ ...q, noAsk: true });

// ================================================================ A: who
test("A: the side panel page turns it on for the tab, for 30 minutes - the unlock's length", () => {
  assert.deepEqual(ask(), { ok: true, record: rec() });
  assert.equal(NOASK_MS, UNLOCK_MS);
  assert.equal(NOASK_MS, 30 * 60 * 1000);
});

test("A: a content script, a web page, another extension and a missing sender are refused", () => {
  for (const sender of [
    { id: ID, url: tab.url, origin: "https://app.example.com", tab: { id: 100 }, frameId: 0 },
    { url: "https://evil.example/", origin: "https://evil.example" }, { url: PANEL },
    { id: "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", url: PANEL }, { id: ID, url: "chrome-extension://" + ID + "/mic.html" },
    { id: ID, url: PANEL, frameId: 2 }, { id: ID, url: PANEL, origin: "https://evil.example" }, undefined, null, {},
  ]) {
    const d = ask({ sender });
    assert.equal(d.ok, false, JSON.stringify(sender));
    assert.equal(d.record, undefined);
    assert.match(d.reason, /only the owner, from the side panel/);
  }
  assert.equal(ask({ runtimeId: undefined }).ok, false);
});

test("A: only a tab in the agent group, only while not paused, only with a readable clock", () => {
  assert.equal(ask({ tab: { ...tab, groupId: -1 }, group: null }).ok, false);
  assert.equal(ask({ tab: { ...tab, groupId: 9 }, group: { id: 9, title: "Work" } }).ok, false);
  assert.equal(ask({ group: { id: PIN, title: "Renamed" } }).ok, false);
  assert.equal(ask({ pinnedGroupId: null }).ok, false);
  assert.equal(ask({ tab: null }).ok, false);
  assert.equal(ask({ tab: { ...tab, id: "100" } }).ok, false);
  for (const paused of [true, undefined, null, "false", 0]) assert.match(ask({ paused }).reason, /paused/, String(paused));
  for (const now of [NaN, undefined, "now"]) assert.equal(ask({ now }).ok, false, String(now));
});

test("A: an agent cannot reach it - no command, no relay input; the listener's gate comes first", async () => {
  for (const cmd of ["noask", "noask-start", "noask-stop", "yolo", "no-ask"]) {
    assert.match(authorize({ cmd, allowWrite: true, paused: false, expired: false, access: true, tab, group, pinnedGroupId: PIN }).reason, /^unknown command/);
  }
  const bg = await code("background.js");
  const listener = bg.slice(bg.indexOf("chrome.runtime.onMessage.addListener("));
  const gate = listener.indexOf("if (!m || !isPanelSender(sender, chrome.runtime.id, PANEL_URL)) return false;");
  assert.ok(gate > 0 && gate < listener.indexOf('if (m.type === "noask-start") return send(noAskStart(m, sender));'));
  assert.ok(gate < listener.indexOf('if (m.type === "noask-stop") return send(noAskStop(m));'));
  assert.equal([...bg.matchAll(/noAskStart\(/g)].length, 2); // the definition and that one call
  assert.equal([...bg.matchAll(/addNoAsk\(/g)].length, 1);
  assert.equal([...bg.matchAll(/noAskDecision\(/g)].length, 1);
  // the sender is checked again inside the decision; the message gives a tab id only
  assert.match(bg, /const d = noAskDecision\(\{\s*sender, runtimeId: chrome\.runtime\.id, panelUrl: PANEL_URL,/);
  const fn = bg.slice(bg.indexOf("async function noAskStart("), bg.indexOf("async function noAskStop("));
  assert.match(fn, /const t = await resolveTarget\(\{ tabId: Number\(m\.tabId\) \}\);/);
  assert.equal(/m\.(host|url|until|since|minutes|noAsk)/.test(fn), false);
  // the socket and the command handler never create or end one; nothing an agent sends is read as it
  const socket = bg.slice(bg.indexOf("sock.onmessage"), bg.indexOf("sock.onclose"));
  assert.equal(/noAskStart|noAskStop|addNoAsk|dropNoAsk|noAskDecision/.test(socket), false);
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.equal(/noAskStart|noAskStop|addNoAsk|dropNoAsk|noAskDecision/.test(handle), false);
  assert.equal(/msg\.noAsk|args\.noAsk|msg\.args\.noAsk/.test(bg), false);
  // the handler takes it from check(), which reads the store fresh for the tab the browser resolved
  const check = bg.slice(bg.indexOf("async function check("), bg.indexOf("const SIGN_IN"));
  assert.match(check, /const noAsk = !!t\.tab && Number\.isInteger\(t\.tab\.id\) && await noAskOn\(t\.tab\.id\);/);
  assert.match(handle, /const noAsk = t\.noAsk === true;/);
  // and it must still hold immediately before the command acts
  assert.match(handle, /if \(noAsk && t\.noAsk !== true\) return \{ ok: false, error: "denied: the owner's no-ask ended/);
  for (const name of ["noask.js", "noaskstore.js"]) {
    const text = await code(name);
    for (const bad of ["onMessageExternal", "onConnectExternal", "storage.local.set", "localStorage"]) assert.equal(text.includes(bad), false, name + ": " + bad);
  }
});

// ================================================================ B: ends
test("B: it holds for 30 minutes and not a millisecond more; a record claiming more covers nothing", () => {
  assert.equal(noAskEnded(rec(), ctx()), "");
  assert.equal(noAskEnded(rec(), ctx({ now: NOW + NOASK_MS - 1 })), "");
  assert.equal(noAskEnded(rec(), ctx({ now: NOW + NOASK_MS })), "time is up");
  assert.equal(noAskCovers([rec()], 100, NOW + NOASK_MS - 1), true);
  assert.equal(noAskCovers([rec()], 100, NOW + NOASK_MS), false);
  assert.equal(noAskCovers([rec()], 101, NOW), false);
  for (const until of [NOW + NOASK_MS + 1, Infinity, NaN, undefined, null, "later"]) {
    assert.equal(noAskCovers([rec({ until })], 100, NOW), false, String(until));
    assert.equal(noAskEnded(rec({ until }), ctx({ now: NOW })), "time is up", String(until));
  }
  for (const bad of [null, "x", {}, rec({ tabId: "100" })]) assert.equal(noAskCovers([bad], 100, NOW), false, JSON.stringify(bad));
  assert.equal(noAskCovers([rec()], "100", NOW), false);
  assert.equal(noAskCovers([rec()], 100, NaN), false);
  assert.equal(noAskCovers("x", 100, NOW), false);
});

test("B: it ends when the tab closes, leaves the group, on pause and on a new pairing", () => {
  assert.equal(noAskEnded(rec(), ctx({ tab: null })), "tab closed");
  assert.equal(noAskEnded(rec(), ctx({ tab: { ...tab, id: 101 } })), "tab closed");
  assert.equal(noAskEnded(rec(), ctx({ tab: { ...tab, groupId: -1 }, group: null })), "tab left the group");
  assert.equal(noAskEnded(rec(), ctx({ group: { id: PIN, title: "Renamed" } })), "tab left the group");
  assert.equal(noAskEnded(rec(), ctx({ pinnedGroupId: null })), "tab left the group");
  for (const paused of [true, undefined, null]) assert.equal(noAskEnded(rec(), ctx({ paused })), "paused", String(paused));
  assert.equal(noAskEnded(rec(), ctx({ pairedAt: 6 })), "pairing changed");
  assert.equal(noAskEnded(rec({ pairedAt: null }), ctx({ pairedAt: undefined })), "");
  for (const bad of [null, undefined, "x", {}, rec({ tabId: "100" })]) assert.equal(noAskEnded(bad, ctx()), "unreadable", JSON.stringify(bad));
  // every reason has the panel's words
  for (const reason of ["owner", "time is up", "paused", "pairing changed", "tab closed", "tab left the group", "Chrome restarted", "unreadable"]) assert.ok(RELOCK_JA[reason], reason);
});

test("B: the sweep keeps what holds; a new record replaces the tab's old one; the number kept is bounded", () => {
  const moved = rec({ tabId: 200 });
  const gone = rec({ tabId: 300 });
  const r = sweepNoAsks([rec(), moved, gone], {
    now: NOW + 1, paused: false, pairedAt: 5, pinnedGroupId: PIN, groups: [group, { id: 9, title: "Work" }],
    tabs: [tab, { id: 200, groupId: 9, url: "https://example.com/" }],
  });
  assert.deepEqual(r.kept, [rec()]);
  assert.deepEqual(r.ended, [{ rec: moved, reason: "tab left the group" }, { rec: gone, reason: "tab closed" }]);
  assert.deepEqual(sweepNoAsks(undefined, {}), { kept: [], ended: [] });
  assert.deepEqual(sweepNoAsks([rec()], undefined).kept, []);
  const again = rec({ since: NOW + 5, until: NOW + 5 + NOASK_MS });
  assert.deepEqual(withNoAsk([rec()], again), [again]);
  let all = [];
  for (let i = 0; i < NOASKS_KEEP + 5; i++) all = withNoAsk(all, rec({ tabId: i }));
  assert.equal(all.length, NOASKS_KEEP);
});

// The store, run for real against a hand-written stand-in for chrome.*.
function fakeChrome({ local = {}, session = {}, tabs = [], groups = [] } = {}) {
  const area = (data) => ({
    data,
    get: async (defaults) => Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, k in data ? structuredClone(data[k]) : v])),
    set: async (obj) => { Object.assign(data, structuredClone(obj)); },
    remove: async (keys) => { for (const k of keys) delete data[k]; },
  });
  const c = { state: { tabs, groups }, storage: { local: area(local), session: area(session) } };
  c.tabs = { query: async () => c.state.tabs };
  c.tabGroups = { query: async () => c.state.groups };
  return c;
}

test("B (store): kept in session storage only; each trigger ends it on the next read; it does not come back", async () => {
  const c = fakeChrome({ local: { paused: false, pairedAt: 5 }, tabs: [tab], groups: [group] });
  globalThis.chrome = c;
  const s = await import("../../../src/scitex_browser/bridge/extension/noaskstore.js");
  const live = () => rec({ since: Date.now(), until: Date.now() + NOASK_MS });
  const r0 = live();
  await s.addNoAsk(r0);
  assert.deepEqual(c.storage.session.data.noAsks, [r0]);
  assert.deepEqual(Object.keys(c.storage.local.data).sort(), ["pairedAt", "paused"]); // nothing lasting written
  assert.deepEqual(await s.liveNoAsks(), { noAsks: [r0], ended: [] });

  c.state.tabs = [{ ...tab, groupId: -1 }];
  assert.deepEqual(await s.liveNoAsks(), { noAsks: [], ended: [{ rec: r0, reason: "tab left the group" }] });
  c.state.tabs = [tab];
  assert.deepEqual(await s.liveNoAsks(), { noAsks: [], ended: [] }); // the tab coming back does not bring it back

  await s.addNoAsk(r0);
  c.state.tabs = [];
  assert.equal((await s.liveNoAsks()).ended[0].reason, "tab closed");
  c.state.tabs = [tab];

  await s.addNoAsk(r0);
  c.storage.local.data.paused = true;
  assert.equal((await s.liveNoAsks()).ended[0].reason, "paused");
  c.storage.local.data.paused = false;
  assert.deepEqual((await s.liveNoAsks()).noAsks, []); // resuming does not bring it back

  await s.addNoAsk(r0);
  c.storage.local.data.pairedAt = 6;
  assert.equal((await s.liveNoAsks()).ended[0].reason, "pairing changed");
  c.storage.local.data.pairedAt = 5;

  const old = rec({ since: Date.now() - NOASK_MS - 1, until: Date.now() - 1 });
  await s.addNoAsk(old);
  assert.deepEqual(await s.liveNoAsks(), { noAsks: [], ended: [{ rec: old, reason: "time is up" }] });

  // his やめる
  await s.addNoAsk(r0);
  assert.deepEqual(await s.dropNoAsk(101), []);
  assert.deepEqual(await s.dropNoAsk(100), [r0]);
  assert.deepEqual((await s.liveNoAsks()).noAsks, []);

  // forced end (pause and pairing events, Chrome start)
  await s.addNoAsk(r0);
  assert.deepEqual(await s.liveNoAsks("Chrome restarted"), { noAsks: [], ended: [{ rec: r0, reason: "Chrome restarted" }] });
  // Chrome restart = empty session storage = no no-ask
  c.storage.session.data = {};
  c.storage.session.get = async (defaults) => ({ ...defaults });
  assert.deepEqual(await s.liveNoAsks(), { noAsks: [], ended: [] });
});

test("B: every trigger that ends an unlock ends a no-ask too (one relock call, both records)", async () => {
  const bg = await code("background.js");
  assert.match(bg, /const relock = \(force\) => Promise\.all\(\[unlocksNow\(force\)\.catch\(\(\) => \{\}\), noAsksNow\(force\)\.catch\(\(\) => \{\}\)\]\);/);
  assert.match(bg, /relock\("paused"\);/);
  assert.match(bg, /if \(area === "local" && \(changes\.pairSecret \|\| changes\.pairedAt\)\) relock\("pairing changed"\);/);
  assert.match(bg, /chrome\.tabs\.onRemoved\.addListener\(\(\) => \{\s*relock\(\);/);
  assert.match(bg, /if \(info\.groupId != null\) relock\(\);/);
  assert.match(bg, /chrome\.runtime\.onStartup\.addListener\(\(\) => \{\s*relock\("Chrome restarted"\);/);
  assert.match(bg, /for \(const e of r\.ended\) await sayNoAsk\("end", e\.rec, e\.reason\);/);
  assert.match(bg, /for \(const rec of await dropNoAsk\(Number\(m\.tabId\)\)\) await sayNoAsk\("end", rec, "owner"\);/);
  const st = await code("noaskstore.js");
  assert.equal([...st.matchAll(/storage\.session\.set\(\{ noAsks \}\)/g)].length, 3);
  assert.equal(/storage\.local\.(set|remove)/.test(st), false);
});

// ================================================== C: what is still asked
test("C: under no-ask a POST submit, a dialog button and action words that are not money are not asked", () => {
  for (const element of [
    btn("Generate token", { submits: true, formMethod: "post" }), btn("次へ", { submits: true, formMethod: "POST" }),
    btn("", { submits: true, formMethod: "post" }), btn("続ける", { inDialog: true }), btn("OK", { inDialog: true }),
    btn("Submit"), btn("Confirm"), btn("Apply"), btn("保存"), btn("登録"), btn("同意して進む"),
  ]) {
    assert.notEqual(confirmReason({ cmd: "click", element }), "", "asked without no-ask: " + element.label);
    assert.equal(quiet({ cmd: "click", element }), "", "not asked under no-ask: " + element.label);
  }
  // also with an unlocked host: the unlock changes nothing of this
  assert.equal(quiet({ cmd: "click", element: btn("Generate token", { submits: true, formMethod: "post" }), unlocked: "github.com" }), "");
  // ordinary steps stay unasked
  assert.equal(quiet({ cmd: "click", element: btn("検索", { submits: true, formMethod: "get", formAction: "https://example.com/search" }) }), "");
  assert.equal(quiet({ cmd: "fill", element: { isField: true, label: "Note" } }), "");
  assert.equal(quiet({ cmd: "open", targetUrl: "https://example.com/settings/tokens/new" }), "");
});

test("C: sending still requires confirmation under no-ask", () => {
  // Arrange
  const cases = [
    { cmd: "click", element: btn("送信") },
    { cmd: "click", element: btn("Publish") },
    { cmd: "click", element: btn("Unpublish") },
    { cmd: "click", element: btn("Republish") },
    { cmd: "open", targetUrl: "https://example.com/posts/unpublish" },
    { cmd: "open", targetUrl: "https://example.com/posts/republish" },
    { cmd: "click", element: { label: "Go", isLink: true, href: "https://example.com/messages/send" } },
    { cmd: "click", element: btn("次へ", { submits: true, formMethod: "post", formAction: "https://example.com/send" }) },
    { cmd: "new-tab", targetUrl: "https://example.com/send" },
  ];
  // Act
  const reasons = cases.map(quiet);
  // Assert
  assert.deepEqual(reasons, cases.map(() => "sending or publishing"));
});

test("C: under no-ask money is asked exactly as without it - words, addresses, form actions, unreadable elements", () => {
  const link = (label, href) => ({ label, kind: "link", isLink: true, href, submits: false });
  const cases = [
    { cmd: "click", element: btn("購入する") }, { cmd: "click", element: btn("支払い") }, { cmd: "click", element: btn("確定") },
    { cmd: "click", element: btn("Checkout") }, { cmd: "click", element: btn("Pay now") }, { cmd: "click", element: btn("Delete account") },
    { cmd: "click", element: btn("キャンセル", { inDialog: true }) }, { cmd: "click", element: btn("注文を確定", { submits: true, formMethod: "post" }) },
    { cmd: "click", element: btn("次へ", { submits: true, formMethod: "post", formAction: "https://example.com/order/confirm" }) },
    { cmd: "click", element: btn("x", { submits: true, formMethod: "get", formAction: "https://www.example.com/transfer/commit" }) },
    { cmd: "click", element: link("こちら", "https://example.com/domain/cancel/123") }, { cmd: "click", element: link("解約はこちら", "https://example.com/x") },
    { cmd: "open", targetUrl: "https://example.com/checkout" }, { cmd: "open", targetUrl: "https://example.com/%E8%A7%A3%E7%B4%84" },
    { cmd: "open", targetUrl: "not a url" }, { cmd: "click", element: null }, { cmd: "click", element: undefined }, { cmd: "click", element: "button" },
  ];
  for (const q of cases) {
    assert.notEqual(confirmReason(q), "", JSON.stringify(q));
    assert.notEqual(quiet(q), "", "still asked under no-ask: " + JSON.stringify(q));
  }
  // a POST to a money address: asked by its address once the submission alone no longer asks
  assert.equal(quiet(cases[8]), "money or irreversible action");
});

test("C: only exactly true turns it on - default and junk keep every question", () => {
  const post = { cmd: "click", element: btn("次へ", { submits: true, formMethod: "post" }) };
  assert.equal(confirmReason(post), "form submission");
  for (const noAsk of [false, undefined, null, "true", 1, {}, [true]]) assert.equal(confirmReason({ ...post, noAsk }), "form submission", String(noAsk));
  assert.equal(confirmReason({ ...post, noAsk: true }), "");
});

// ===================================== D: floors A and B and the other questions
test("D: floor A - authorize() takes no no-ask: tier 2 never, tier 1 only with his unlock", () => {
  const base = { allowWrite: true, paused: false, expired: false, access: true, pinnedGroupId: PIN, group, now: NOW };
  for (const extra of [{ noAsk: true }, { noAsks: [rec()] }, { noAsk: true, noAsks: [rec()] }]) {
    for (const url of ["https://www.mufg.jp/", "https://dashboard.stripe.com/", "https://accounts.google.com/"]) {
      assert.match(authorize({ ...base, cmd: "click", tab: { ...tab, url }, ...extra }).reason, /^hard-denied site/, url);
    }
    for (const url of ["https://mail.google.com/mail/u/0/", "https://github.com/settings/tokens"]) {
      assert.match(authorize({ ...base, cmd: "click", tab: { ...tab, url }, ...extra }).reason, /the owner can allow it for 30 min/, url);
    }
    // a no-ask record is no unlock record
    assert.equal(unlockCovers([rec()], 100, "https://github.com/settings/tokens", NOW), "");
    assert.equal(authorize({ ...base, cmd: "click", allowWrite: false, tab, ...extra }).ok, false); // --allow-write stays
  }
  assert.equal(authorize.length, 1);
});

test("D: floor B, sign-in, purchase and reload come before or apart from the no-ask", async () => {
  // the field rules take nothing but the field
  assert.equal(sensitiveField.length, 1);
  assert.notEqual(sensitiveField({ type: "password" }), "");
  assert.equal(/noAsk|noask/i.test(await code("fields.js")), false);
  assert.equal(/noAsk|noask/i.test(await code("page.js")), false);
  assert.equal(/noAsk|noask/i.test(await code("purchase.js")), false);
  assert.equal(/noAsk|noask/i.test(await code("purchasestore.js")), false);
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  const first = handle.indexOf("const noAsk = t.noAsk === true;");
  assert.ok(first > 0);
  // the secret-field and sign-in refusals, the purchase gate and the reload are all decided before it is read
  for (const before of ['if (cmd === "click" && !element.isToggle && (signInPage || element.signIn)) {',
    "const secret = element.secret || sensitiveField(element.field);", "const g = await purchaseGate(", "if (cmd === RELOAD_COMMAND) {"]) {
    const at = handle.indexOf(before);
    assert.ok(at > 0 && at < first, before);
  }
  // the sign-in press and the purchase are asked in their own branches, which never read it
  const press = handle.slice(handle.indexOf("if (press) {"), handle.indexOf("} else if (buy) {"));
  const buy = handle.slice(handle.indexOf("} else if (buy) {"), handle.indexOf("} else if (confirmReason("));
  for (const block of [press, buy]) {
    assert.ok(block.length > 100);
    assert.equal(/noAsk/.test(block), false);
    assert.match(block, /if \(wait\) return wait;/);
  }
  // it reaches exactly one rule: confirmReason
  assert.match(handle, /\} else if \(confirmReason\(\{ cmd, targetUrl: args\.url, element, unlocked, noAsk \}\)\) \{/);
  assert.equal([...handle.matchAll(/confirmReason\(/g)].length, 1);
});

// ================================================================ E: audit, panel
test("E: commands run under it carry noAsk: true in their audit line; start and end are audited", async () => {
  assert.equal(auditRecord("click", { selector: "#gen" }, { ok: true, noAsk: true }, tab.url, "kkj").noAsk, true);
  assert.equal("noAsk" in auditRecord("click", { selector: "#gen" }, { ok: true }, tab.url, "kkj"), false);
  assert.equal("noAsk" in auditRecord("click", {}, { ok: true, noAsk: "yes" }, tab.url), false);
  assert.deepEqual(noAskAudit("start", rec(), "", NOW, "app.example.com"), {
    ts: new Date(NOW).toISOString(), cmd: "owner-noask-start", ok: true, by: "owner (side panel)", host: "app.example.com",
    tabId: 100, until: new Date(NOW + NOASK_MS).toISOString(),
  });
  const end = noAskAudit("end", rec(), "tab closed", NOW + 5, "app.example.com");
  assert.equal(end.cmd, "owner-noask-end");
  assert.equal(end.reason, "tab closed");
  const bg = await code("background.js");
  assert.match(bg, /await ownerAudit\(noAskAudit\(event, rec, reason, Date\.now\(\), host\)\);/);
  // the open/click/fill replies say so, and run() keeps it only when exactly true
  assert.match(bg, /landed\(await waitComplete\(tab\.id, timeout, stopped\), \{ confirmed, unlocked, noAsk \}\)/);
  assert.match(bg, /\{ confirmed, unlocked, \.\.\.\(press \?[^\n]*: \{\}\), noAsk \}\);/);
  assert.match(bg, /if \(result\.noAsk !== true\) delete result\.noAsk;/);
});

test("E: the panel's words, and what it offers", async () => {
  const panelJs = await src("panel.js");
  assert.ok(panelJs.includes('"確認なしで任せる（30 分）"'));
  assert.ok(panelJs.includes('"確認なしで任せ中（残り " + left(u) + " 分）: "'));
  assert.match(panelJs, /send\(\{ type: "noask-start", tabId: u\.tabId \}\)/); // a tab id only
  assert.match(panelJs, /send\(\{ type: "noask-stop", tabId: u\.tabId \}\)/);
  const fn = panelJs.slice(panelJs.indexOf("function renderNoAsk("));
  assert.ok(fn.includes('el("button", "", "やめる")'));
  assert.ok(fn.includes('el("div", "row on")')); // styled like the unlock-on row
  const html = await src("panel.html");
  assert.match(html, /<div id="noask" hidden><\/div>/);
  assert.match(html, /#unlock \.row\.on span, #noask \.row\.on span \{ color: var\(--warn\); font-weight: 600; \}/);
  // offered for every group tab without one; the one that has it is shown with its end
  const tabs = [tab, { id: 2, groupId: PIN, url: "https://example.com/a" }, { id: 3, groupId: PIN, url: "chrome://newtab/" }, { id: "x" }, null];
  assert.deepEqual(noAskRows(tabs, [rec()], NOW + 1), {
    on: [{ tabId: 100, host: "app.example.com", until: NOW + NOASK_MS }],
    off: [{ tabId: 2, host: "example.com" }, { tabId: 3, host: "newtab" }],
  });
  assert.deepEqual(noAskRows(undefined, undefined, NOW), { on: [], off: [] });
  // not offered while paused
  const owner = await code("owner.js");
  assert.match(owner, /noAsk: noAsk\.on, noAskable: \(await isPaused\(\)\) \? \[\] : noAsk\.off,/);
});
