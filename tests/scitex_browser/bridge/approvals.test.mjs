// The approvals queue (approvals.js, approvalstore.js, queued()/answer() in
// background.js, reload_approved() in _server.py). A queued item sits for
// hours: what matters is that only the panel can say yes, and that the yes
// holds only for what he was shown.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  APPROVAL_TTL_MS, APPROVALS_KEEP, FINISHED_KEEP_MS, RESULT_MAX_CHARS, KINDS, PENDING, RUNNING, APPROVALS_COMMAND, DENIED,
  fingerprint, controlPrint, newItem, sameRequest, itemEnded, sweep, finish, cancelled, agentView, ownItem,
  panelView, shortHash, pendingOf, KIND_JA,
} from "../../../src/scitex_browser/bridge/extension/approvals.js";
import {
  liveApprovals, addApproval, claimApproval, finishApproval, cancelApprovals, pendingCount,
} from "../../../src/scitex_browser/bridge/extension/approvalstore.js";
import { auditRecord, isPanelSender } from "../../../src/scitex_browser/bridge/extension/guard.js";

const ALL = "../../../src/scitex_browser/bridge/";
// The service worker is background.js and the modules split out of it
// (link.js, owner.js, queue.js): read as one text wherever a test reads background.js.
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(ALL + "extension/" + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");
const pkg = (name) => readFile(new URL(ALL + name, import.meta.url), "utf8");

const NOW = 1800000000000;
const TAB = { id: 7, url: "https://shop.example.com/cart?step=2#top" };
const MSG = { cmd: "click", args: { selector: "#buy", tabId: 7 }, agent: "kkj", allowWrite: true };
const ELEMENT = { label: "購入する", named: "", kind: "button", control: "button", href: "", formAction: "https://shop.example.com/buy", formMethod: "post", submits: true };
const item = (extra = {}) => ({
  ...newItem({ id: 1, now: NOW, msg: MSG, text: "kkj: ボタン「購入する」を押してよいですか？", kind: "plain",
    print: fingerprint("plain", ["click", "https://shop.example.com/cart", "", controlPrint(ELEMENT), null, null]), hash: "ab".repeat(32), tab: TAB }),
  ...extra,
});

// A hand-written chrome: session storage and the tab list, nothing else.
function fakeChrome(tabs = [TAB]) {
  const data = {};
  const c = {
    data, tabs: { list: tabs, query: async () => c.tabs.list },
    storage: { session: {
      get: async (defaults) => ({ ...defaults, ...JSON.parse(JSON.stringify(data)) }),
      set: async (obj) => { Object.assign(data, JSON.parse(JSON.stringify(obj))); },
    } },
  };
  globalThis.chrome = c;
  return c;
}

test("an item records who, where, what and until when; a kind it does not know is handled as the strictest", () => {
  const it = item();
  assert.deepEqual([it.status, it.agent, it.kind, it.tabId, it.page, it.origin, it.created, it.expires],
    [PENDING, "kkj", "plain", 7, "https://shop.example.com/cart", "https://shop.example.com", NOW, NOW + APPROVAL_TTL_MS]);
  assert.deepEqual(it.msg, MSG);
  assert.equal(APPROVAL_TTL_MS, 24 * 60 * 60 * 1000);
  assert.deepEqual([...KINDS], ["purchase", "signin", "reload", "unlocked", "plain", "browser"]);
  const odd = newItem({ id: 2, now: NOW, msg: MSG, text: "t", kind: "anything", print: "p", hash: "", tab: TAB });
  assert.equal(odd.kind, "unlocked");
  assert.deepEqual(Object.keys(KIND_JA).sort(), [...KINDS].sort());
  // a reload has no tab
  const reload = newItem({ id: 3, now: NOW, msg: { cmd: "reload-extension", args: { staged: "f".repeat(64) }, agent: "kkj", allowWrite: true }, text: "t", kind: "reload", print: "p", hash: "f".repeat(64), tab: null });
  assert.deepEqual([reload.tabId, reload.page, reload.origin], [null, "", ""]);
});

test("SAFETY: there is no way to answer several items at once, and none to stop the asking", async () => {
  const bg = await code("background.js");
  const panel = await code("panel.js");
  const lib = await code("approvals.js");
  for (const [name, text] of [["background.js", bg], ["panel.js", panel], ["approvals.js", lib], ["approvalstore.js", await code("approvalstore.js")], ["panel.html", await src("panel.html")]]) {
    for (const bad of ["batch", "approveAll", "すべて", "一括", "まとめて", "noSkip", "m.ids"]) assert.equal(text.includes(bad), false, name + ": " + bad);
  }
  // one message answers, and it names one item
  const listener = bg.slice(bg.indexOf("chrome.runtime.onMessage.addListener("));
  assert.deepEqual([...listener.matchAll(/m\.type === "(confirm[a-z-]*)"/g)].map((m) => m[1]), ["confirm-answer"]);
  const answer = bg.slice(bg.indexOf("async function answer(m)"), bg.indexOf("chrome.runtime.onMessage.addListener("));
  assert.match(answer, /^async function answer\(m\) \{\s*const id = Number\(m\.id\);/);
  assert.equal([...answer.matchAll(/claimApproval\(/g)].length, 1);
  assert.equal(/\bfor \(|\.map\(|\.forEach\(/.test(answer), false); // no loop over items
  // the panel: every item has its own two buttons; a purchase, a sign-in, a reload, a money click alike
  const fn = panel.slice(panel.indexOf("function renderPending("), panel.indexOf("function renderUnlock("));
  assert.match(fn, /for \(const \[label, cls, approve\] of \[\["はい", "yes", true\], \["いいえ", "", false\]\]\) \{/);
  assert.equal([...panel.matchAll(/send\(\{ type: "confirm-answer", id: m\.id, approve \}\)/g)].length, 2);
  for (const kind of KINDS) assert.deepEqual(Object.keys(panelView(item({ kind }))), ["id", "agent", "origin", "kind", "text", "hash", "created"]);
});

test("SAFETY: his yes holds only for the question he was shown - any other fingerprint, or none, is refused", () => {
  const it = item();
  assert.equal(sameRequest(it, "plain", it.print), true);
  const print = (element, extra = {}) => fingerprint("plain", ["click", extra.page || "https://shop.example.com/cart", "", controlPrint(element), null, extra.value ?? null]);
  assert.equal(print(ELEMENT), it.print);
  for (const [key, value] of [["label", "購入する（定期）"], ["named", "x"], ["kind", "link"], ["control", "input:submit"], ["href", "https://evil.example/"],
    ["formAction", "https://evil.example/buy"], ["formMethod", "get"], ["submits", false]]) {
    assert.equal(sameRequest(it, "plain", print({ ...ELEMENT, [key]: value })), false, key);
  }
  assert.equal(sameRequest(it, "plain", print(ELEMENT, { page: "https://shop.example.com/other" })), false);
  assert.equal(sameRequest(it, "plain", print(ELEMENT, { value: "x" })), false);
  // the same control reached as another kind of question is not the question he answered
  for (const kind of ["unlocked", "signin", "purchase", "reload"]) assert.equal(sameRequest(it, kind, it.print), false, kind);
  // an order: another total or item is another fingerprint
  assert.notEqual(fingerprint("purchase", ["shop.example.com", "k1"]), fingerprint("purchase", ["shop.example.com", "k2"]));
  // a reload: another staged hash is another fingerprint
  assert.notEqual(fingerprint("reload", ["a".repeat(64), "0.4.8"]), fingerprint("reload", ["b".repeat(64), "0.4.8"]));
  // nothing stored, or an item without a fingerprint, never matches
  for (const bad of [null, undefined, {}, { kind: "plain", print: "" }, { kind: "plain" }, { kind: "plain", print: 5 }]) {
    assert.equal(sameRequest(bad, "plain", ""), false);
    assert.equal(sameRequest(bad, "plain", 5), false);
  }
});

test("an item ends by itself: after 24 h, when its tab closes, when its tab shows another page", () => {
  const it = item();
  const tabs = [TAB];
  assert.equal(itemEnded(it, { now: NOW + 1, tabs }), "");
  assert.equal(itemEnded(it, { now: NOW + APPROVAL_TTL_MS - 1, tabs }), "");
  assert.equal(itemEnded(it, { now: NOW + APPROVAL_TTL_MS, tabs }), "expired");
  assert.equal(itemEnded(it, { now: NaN, tabs }), "expired");
  // an expiry further away than the TTL is not believed
  assert.equal(itemEnded(item({ expires: NOW + 10 * APPROVAL_TTL_MS }), { now: NOW, tabs }), "expired");
  assert.equal(itemEnded(item({ expires: "never" }), { now: NOW, tabs }), "expired");
  assert.equal(itemEnded(it, { now: NOW + 1, tabs: [] }), "tab closed");
  assert.equal(itemEnded(it, { now: NOW + 1, tabs: null }), "tab closed");
  assert.equal(itemEnded(it, { now: NOW + 1, tabs: [{ id: 7, url: "https://shop.example.com/done" }] }), "page changed");
  assert.equal(itemEnded(it, { now: NOW + 1, tabs: [{ id: 7, url: "https://other.example.com/cart" }] }), "page changed");
  // query and fragment are not the page: a re-render of the same page does not end it (the fingerprint decides later)
  assert.equal(itemEnded(it, { now: NOW + 1, tabs: [{ id: 7, url: "https://shop.example.com/cart?step=3" }] }), "");
  // a reload has no tab: only time ends it
  const reload = item({ tabId: null, page: "", origin: "", kind: "reload" });
  assert.equal(itemEnded(reload, { now: NOW + 1, tabs: [] }), "");
  assert.equal(itemEnded(reload, { now: NOW + APPROVAL_TTL_MS, tabs: [] }), "expired");
  // only a pending item ends this way
  assert.equal(itemEnded(item({ status: "done" }), { now: NOW + APPROVAL_TTL_MS * 2, tabs: [] }), "");
});

test("sweep: ended items become 'expired' with a refusal as result; finished ones are kept 2 h for the agent, then dropped", () => {
  const a = item({ id: 1 });
  const b = item({ id: 2, tabId: 8, page: "https://gone.example.com/x" });
  const done = finish(item({ id: 3 }), "done", { ok: true, url: "https://shop.example.com/done" }, NOW);
  const r = sweep([a, b, done, null, { id: "x" }, 5], { now: NOW + 1000, tabs: [TAB] });
  assert.deepEqual(r.items.map((it) => [it.id, it.status]), [[1, PENDING], [2, "expired"], [3, "done"]]);
  assert.deepEqual(r.ended.map((it) => it.id), [2]);
  assert.deepEqual(r.items[1].result, { ok: false, error: "denied: not approved (tab closed); nothing was done" });
  const later = sweep(r.items, { now: NOW + FINISHED_KEEP_MS + 2000, tabs: [TAB] });
  assert.deepEqual(later.items.map((it) => it.id), [1]);
  // a "running" item whose worker died is dropped once its time is up, never run again
  assert.deepEqual(sweep([item({ status: RUNNING })], { now: NOW + 1, tabs: [] }).items.length, 1);
  assert.deepEqual(sweep([item({ status: RUNNING })], { now: NOW + APPROVAL_TTL_MS, tabs: [] }).items, []);
  // bounded
  const many = Array.from({ length: APPROVALS_KEEP + 15 }, (_, i) => item({ id: i + 1 }));
  assert.equal(sweep(many, { now: NOW + 1, tabs: [TAB] }).items.length, APPROVALS_KEEP);
  assert.deepEqual(sweep("x", { now: NOW, tabs: [] }), { items: [], ended: [] });
  assert.deepEqual(pendingOf(r.items).map((it) => it.id), [1]);
});

test("finish: the outcome is kept for the agent, bounded in size", () => {
  const f = finish(item(), "denied", { ...DENIED }, NOW + 5);
  assert.deepEqual([f.status, f.finished, f.result], ["denied", NOW + 5, { ok: false, error: "denied: the operator did not say yes to this action" }]);
  const big = finish(item(), "done", { ok: true, url: "https://shop.example.com/", text: "x".repeat(RESULT_MAX_CHARS + 1) }, NOW);
  assert.deepEqual(big.result, { ok: true, error: undefined, url: "https://shop.example.com/", note: "result too long to keep" });
  assert.deepEqual(finish(item(), "done", null, NOW).result, { ok: false, error: "no result" });
  assert.deepEqual(cancelled("paused"), { ok: false, error: "denied: not approved (paused); nothing was done" });
});

test("an agent sees only its own items, and of those neither the question text nor the fingerprint", () => {
  const it = finish(item(), "done", { ok: true }, NOW);
  assert.deepEqual(agentView(it), { id: 1, status: "done", cmd: "click", kind: "plain", created: NOW, expires: NOW + APPROVAL_TTL_MS, result: { ok: true } });
  assert.deepEqual(Object.keys(agentView(item())), ["id", "status", "cmd", "kind", "created", "expires"]);
  assert.equal(ownItem(item(), "kkj"), true);
  for (const other of ["affairs", "", undefined, "KKJ", "kkj "]) assert.equal(ownItem(item(), other), false, String(other));
  assert.equal(ownItem(null, "kkj"), false);
  assert.equal(APPROVALS_COMMAND, "approvals");
});

test("the panel shows each item with its own origin, action and hash", () => {
  assert.deepEqual(panelView(item()), {
    id: 1, agent: "kkj", origin: "https://shop.example.com", kind: "plain", text: "kkj: ボタン「購入する」を押してよいですか？",
    hash: "ab".repeat(32), created: NOW,
  });
  assert.equal(shortHash("ab".repeat(32)), "abab-abab-abab");
  for (const bad of ["", null, "xyz", "ABABABABABAB", "abab"]) assert.equal(shortHash(bad), "", String(bad));
});

test("store: session storage only; an item is claimed once, so two clicks cannot run it twice", async () => {
  const c = fakeChrome();
  await addApproval(item({ id: 1, created: Date.now(), expires: Date.now() + APPROVAL_TTL_MS }));
  await addApproval(item({ id: 2, created: Date.now(), expires: Date.now() + APPROVAL_TTL_MS }));
  assert.equal(await pendingCount(), 2);
  const [first, second] = await Promise.all([claimApproval(1), claimApproval(1)]);
  assert.deepEqual([first && first.status, second], [RUNNING, null]);
  assert.equal(await pendingCount(), 1);
  // only a running item can be finished as done; a pending one cannot be marked done by that call
  assert.equal(await finishApproval(2, [RUNNING], "done", { ok: true }), null);
  assert.equal((await finishApproval(1, [RUNNING], "done", { ok: true })).status, "done");
  assert.equal(await claimApproval(1), null); // answered: no second run
  // pause / new pairing: what is still waiting is cancelled, what is finished stays
  const gone = await cancelApprovals("paused");
  assert.deepEqual(gone.map((it) => [it.id, it.status, it.result.error]), [[2, "cancelled", "denied: not approved (paused); nothing was done"]]);
  assert.equal(await claimApproval(2), null);
  assert.deepEqual(c.data.approvals.map((it) => it.status), ["done", "cancelled"]);
  // the tab closes: the next read ends the item
  await addApproval(item({ id: 3, created: Date.now(), expires: Date.now() + APPROVAL_TTL_MS }));
  c.tabs.list = [];
  const r = await liveApprovals();
  assert.deepEqual(r.ended.map((it) => [it.id, it.status]), [[3, "expired"]]);
  assert.equal(await claimApproval(3), null);
  const st = await code("approvalstore.js");
  assert.equal(/storage\.(local|sync|managed)|localStorage|indexedDB/.test(st), false);
  assert.equal([...st.matchAll(/chrome\.storage\.session\.set\(\{ approvals \}\)/g)].length, 5);
  assert.equal([...st.matchAll(/chrome\.storage\.session\.set\(/g)].length, 5);
});

test("SAFETY: cancelling a queued item can only end it cancelled or denied - never running, never done", async () => {
  const live = (id) => item({ id, created: Date.now(), expires: Date.now() + APPROVAL_TTL_MS });
  const status = (c, id) => c.data.approvals.find((it) => it.id === id).status;
  const c = fakeChrome();
  // the agent withdraws its own item (the call background.js makes for `approvals cancel`)
  await addApproval(live(1));
  const gone = await finishApproval(1, [PENDING], "cancelled", cancelled("cancelled by the agent"));
  assert.deepEqual([gone.status, gone.result.ok], ["cancelled", false]);
  // nothing afterwards moves it on: no claim (his late yes), no done, no second ending
  assert.equal(await claimApproval(1), null);
  assert.equal(await finishApproval(1, [RUNNING], "done", { ok: true }), null);
  assert.equal(await finishApproval(1, [PENDING], "denied", { ...DENIED }), null);
  assert.equal(status(c, 1), "cancelled");
  // pause, new conversation, new pairing: the same for every waiting item
  await addApproval(live(2));
  assert.deepEqual((await cancelApprovals("new conversation")).map((it) => [it.id, it.status]), [[2, "cancelled"]]);
  assert.equal(await claimApproval(2), null);
  assert.equal(await finishApproval(2, [RUNNING], "done", { ok: true }), null);
  assert.equal(status(c, 2), "cancelled");
  // a cancel racing his yes: exactly one wins, and a won cancel leaves nothing to run
  for (const order of ["cancel-first", "claim-first"]) {
    await addApproval(live(3));
    const cancel = () => finishApproval(3, [PENDING], "cancelled", cancelled("cancelled by the agent"));
    const claim = () => claimApproval(3);
    const [a, b] = order === "cancel-first" ? await Promise.all([cancel(), claim()]) : (await Promise.all([claim(), cancel()])).reverse();
    assert.equal([a, b].filter(Boolean).length, 1, order);
    if (a) {
      assert.equal(status(c, 3), "cancelled", order);
      assert.equal(await finishApproval(3, [RUNNING], "done", { ok: true }), null, order);
    } else {
      assert.equal(status(c, 3), RUNNING, order); // his yes won; the cancel did not relabel it
    }
    c.data.approvals = c.data.approvals.filter((it) => it.id !== 3);
  }
  // a running item is not cancelled after the fact: cancel never claims an outcome it did not cause
  await addApproval(live(4));
  await claimApproval(4);
  assert.equal(await finishApproval(4, [PENDING], "cancelled", cancelled("cancelled by the agent")), null);
  assert.deepEqual(await cancelApprovals("paused"), []);
  assert.equal(status(c, 4), RUNNING);
  // in the shipped code every ending from PENDING is cancelled or denied; done comes only from RUNNING
  const bg = await code("background.js");
  const endings = [...bg.matchAll(/finishApproval\([^,]+, \[(\w+)\], "(\w+)"/g)].map((m) => m[1] + "->" + m[2]);
  assert.equal(endings.length, [...bg.matchAll(/finishApproval\(/g)].length);
  assert.deepEqual([...new Set(endings)].sort(), ["PENDING->cancelled", "PENDING->denied", "RUNNING->done"]);
  const st = await code("approvalstore.js");
  assert.match(st, /if \(approvals\[i\] && approvals\[i\]\.status === PENDING\) \{\s*approvals\[i\] = finish\(approvals\[i\], "cancelled", cancelled\(reason\), Date\.now\(\)\);/);
});

test("SAFETY: the yes comes from the panel page only - no agent command, relay message or web page can approve", async () => {
  const bg = await code("background.js");
  // answer() and answerBatch(): defined once, called once, from the panel-gated listener
  assert.equal([...bg.matchAll(/\banswer\(m\)/g)].length, 2);
  const listener = bg.slice(bg.indexOf("chrome.runtime.onMessage.addListener("));
  const gate = listener.indexOf("if (!m || !isPanelSender(sender, chrome.runtime.id, PANEL_URL)) return false;");
  assert.ok(gate > 0 && gate < listener.indexOf('if (m.type === "confirm-answer") return send(answer(m));'));
  // the claim (pending -> running) and "done" are written in answer() only
  assert.equal([...bg.matchAll(/claimApproval\(/g)].length, 1);
  const answer = bg.slice(bg.indexOf("async function answer(m)"), bg.indexOf("chrome.runtime.onMessage.addListener("));
  assert.match(answer, /const entry = await claimApproval\(id\);\s*if \(!entry\) return \{ ok: false, error: "no longer open" \};/);
  assert.match(answer, /const result = await run\(entry\.msg, entry\);/);
  assert.equal([...bg.matchAll(/"done"/g)].length, 1);
  assert.equal([...bg.matchAll(/run\(entry\.msg, entry\)/g)].length, 1);
  // a command from the relay is always run WITHOUT an approved item
  assert.match(bg, /const result = await run\(msg\);/);
  const onmessage = bg.slice(bg.indexOf("sock.onmessage = async (ev) => {"), bg.indexOf("sock.onclose = "));
  for (const bad of ["answer(", "claimApproval", "finishApproval", "approved", "entry"]) assert.equal(onmessage.includes(bad), false, bad);
  // what an agent can do with the queue: list, status, cancel - of its own items
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  const own = handle.slice(handle.indexOf("if (cmd === APPROVALS_COMMAND) {"), handle.indexOf("if (cmd === RELOAD_COMMAND) {"));
  assert.match(own, /const mine = \(await sweepApprovals\(\)\)\.filter\(\(it\) => ownItem\(it, agent\) && it\.msg\.job\?\.id === msg\.job\?\.id\);/);
  assert.deepEqual([...own.matchAll(/op [!=]== "(\w+)"/g)].map((m) => m[1]), ["list", "status", "cancel"]);
  assert.match(own, /finishApproval\(it\.id, \[PENDING\], "cancelled", cancelled\("cancelled by the agent"\)\)/);
  for (const bad of ["claimApproval", "run(", "RUNNING", "approve", "answer"]) assert.equal(own.includes(bad), false, bad);
  // the panel page is the extension's own page, in no frame of a web page
  const id = "abcdefghijklmnopabcdefghijklmnop";
  const panelUrl = "chrome-extension://" + id + "/panel.html";
  assert.equal(isPanelSender({ id, url: panelUrl }, id, panelUrl), true);
  assert.equal(isPanelSender({ id, url: panelUrl, frameId: 2 }, id, panelUrl), false);
  assert.equal(isPanelSender({ id, url: "https://shop.example.com/panel.html" }, id, panelUrl), false);
  assert.equal(isPanelSender({ id: "x".repeat(32), url: panelUrl }, id, panelUrl), false);
  // the relay and the CLI have no message that approves
  for (const name of ["_server.py", "_cli.py"]) {
    const text = await pkg(name);
    for (const bad of ["confirm-answer", "\"approve\"", "approve="]) assert.equal(text.includes(bad), false, name + ": " + bad);
  }
});

test("SAFETY: after his yes the command runs again from the top and must arrive at the same question", async () => {
  const bg = await code("background.js");
  const queued = bg.slice(bg.indexOf("async function queued("), bg.indexOf("async function settled("));
  // the second arrival is decided before anything is stored or shown
  assert.match(queued, /const print = fingerprint\(kind, parts\);\s*if \(approved\) return sameRequest\(approved, kind, print\) \? null : \{ \.\.\.CHANGED \};/);
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  // every question in handle() goes through queued(), with the approved item
  assert.equal([...handle.matchAll(/await queued\(msg, approved, /g)].length, 5);
  assert.equal([...handle.matchAll(/if \(wait\) return wait;/g)].length, 5);
  assert.deepEqual([...handle.matchAll(/await queued\([^\n]*?, ("\w+"|unlocked \? "unlocked" : "plain"),?( \[)?$/gm)].map((m) => m[1]),
    ['"browser"', '"reload"', '"signin"', '"purchase"', 'unlocked ? "unlocked" : "plain"']);
  // same tab; and a page that now needs no question is not acted on with an old yes
  assert.match(handle, /if \(approved && t\.tab\.id !== approved\.tabId\) return \{ \.\.\.CHANGED \};/);
  assert.match(handle, /if \(approved && confirmed !== "asked"\) return \{ \.\.\.CHANGED \};\s*t = await check\(msg, args\);/);
  // the checks of a fresh command all still run on that second pass: nothing in handle() is skipped for `approved`
  assert.match(handle, /return openGroupedTab\(msg, t, args, stopped, approved\);/);
  assert.match(handle, /return openPrintPreview\(msg, t, stopped, approved\);/);
  // the post-yes re-checks that existed before are all still there
  assert.match(handle, /if \(!same \|\| !still\) return \{ ok: false, error: "denied: the page changed after the operator answered/);
  assert.match(handle, /const again = await purchaseGate\(\{ tab, element: current, inject, delegated: delegatedPurchase, ticked \}\);/);
  // A field edit on a page with a password must recheck scope inside the hold.
  assert.match(handle, /await editWithFormHold\(tab, \{ func: pageAct, args: pageArgs \}, async \(\) => \{\s*const latest = await check\(msg, args\);/);
});

test("RELOAD: the queued item shows the staged hash; at his yes the relay hashes the folder again and only it says go", async () => {
  const bg = await code("background.js");
  assert.match(bg, /const hash = kind === "reload" \? String\(parts\[0\]\) : await sha256Hex\(print\);/);
  const answer = bg.slice(bg.indexOf("async function answer(m)"), bg.indexOf("chrome.runtime.onMessage.addListener("));
  assert.match(answer, /if \(entry\.kind === "reload" && result\.ok && result\.reloading && linkOpen\(\)\) \{\s*ws\.send\(JSON\.stringify\(\{ type: "reload-approved", staged: String\(entry\.msg\.args\.staged \|\| ""\), agent: entry\.agent \}\)\);/);
  assert.equal([...bg.matchAll(/reload-approved/g)].length, 1);
  assert.equal([...bg.matchAll(/chrome\.runtime\.reload\(\)/g)].length, 1); // still only on the relay's go
  assert.match(bg, /if \(msg\.type === "reload-refused"\) \{\s*reloadArmed = null;/);
  const relay = await pkg("_server.py");
  const fn = relay.slice(relay.indexOf("def reload_approved("), relay.indexOf("def make_handler("));
  assert.ok(fn.indexOf("check = _pin.reload_check(locate, pin)") > 0);
  assert.ok(fn.indexOf('hmac.compare_digest(check["staged"], shown)') > fn.indexOf("_pin.reload_check"));
  assert.ok(fn.indexOf('"type": "reload-refused"') < fn.indexOf('"type": "reload-go"'));
  assert.equal([...relay.matchAll(/"type": "reload-go"/g)].length, 1);
});

test("one notification for the queue, a count on the badge, and the audit says how his answer came", async () => {
  const bg = await code("background.js");
  assert.match(bg, /const QUEUE_NOTICE = "queue";/);
  assert.equal([...bg.matchAll(/\braise\(/g)].length, 1);
  assert.match(bg, /if \(before === 0\) raise\(QUEUE_NOTICE, text\);/);
  assert.match(bg, /const waiting = await pendingCount\(\);\s*const asking = waiting > 0;/);
  // the request and the answer are two audit lines: "pending" when queued, the outcome with the item's hash at his answer
  const queued = auditRecord("click", { selector: "#buy" }, { ok: true, pending: 180000000000012 }, "https://shop.example.com/cart", "kkj");
  assert.equal(queued.pending, 180000000000012);
  assert.equal("confirmed" in queued, false);
  assert.match(bg, /approval: \{ id, hash: entry\.hash, kind: entry\.kind, answer: "yes", queuedMs: Date\.now\(\) - entry\.created \}/);
  assert.match(bg, /approval: \{ id, hash: gone\.hash, kind: gone\.kind, answer: "no" \}/);
  // the panel: one list, each item with who, where, what kind and its hash
  const panel = await code("panel.js");
  const fn = panel.slice(panel.indexOf("function renderPending("), panel.indexOf("function renderUnlock("));
  assert.match(fn, /\[m\.agent, m\.origin, KIND_JA\[m\.kind\] \|\| KIND_JA\.unlocked, hash \? "#" \+ hash : ""\]/);
});
