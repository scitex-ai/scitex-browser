// Where the side panel shows (panelscope.js), and the reload-extension
// command, which is always the owner's decision (guard.js, background.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  GROUP_TITLE, READ_COMMANDS, WRITE_COMMANDS, panelBelongs, groupTarget,
  RELOAD_COMMAND, reloadDecision, reloadQuestion, reloadCode, reloadGo, RELOAD_GO_MS,
} from "../../../src/scitex_browser/bridge/extension/guard.js";
import { RELOCK_JA } from "../../../src/scitex_browser/bridge/extension/unlock.js";
import { syncPanels, watchPanels, scopeNow } from "../../../src/scitex_browser/bridge/extension/panelscope.js";

const ALL = "../../../src/scitex_browser/bridge/";
// The service worker is background.js and the modules split out of it
// (link.js, owner.js, queue.js): read as one text wherever a test reads background.js.
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(ALL + "extension/" + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");
const pkg = (name) => readFile(new URL(ALL + name, import.meta.url), "utf8");

const GROUP = 5;
const TABS = [
  { id: 11, groupId: GROUP, windowId: 1, lastAccessed: 100 },
  { id: 12, groupId: GROUP, windowId: 1, lastAccessed: 300 },
  { id: 13, groupId: -1, windowId: 1, lastAccessed: 900 }, // chatgpt.com, outside the group
  { id: 14, groupId: 8, windowId: 2, lastAccessed: 950 }, // another group
];

// A hand-written stand-in for the chrome areas panelscope.js calls.
function fakeChrome(groups, tabs) {
  const c = { options: [], listeners: {}, queries: 0 };
  const ev = (name) => ({ addListener: (fn) => { c.listeners[name] = fn; } });
  c.tabGroups = {
    query: async () => { c.queries++; return groups; },
    onCreated: ev("tabGroups.onCreated"), onUpdated: ev("tabGroups.onUpdated"), onRemoved: ev("tabGroups.onRemoved"),
  };
  c.tabs = {
    query: async () => tabs,
    onCreated: ev("tabs.onCreated"), onActivated: ev("tabs.onActivated"), onAttached: ev("tabs.onAttached"),
    onRemoved: ev("tabs.onRemoved"), onUpdated: ev("tabs.onUpdated"),
  };
  c.runtime = { onStartup: ev("runtime.onStartup"), onInstalled: ev("runtime.onInstalled") };
  c.sidePanel = { setOptions: async (o) => { c.options.push(o); } };
  return c;
}
const settle = () => new Promise((r) => setTimeout(r, 20));

// ============================================================ the decision
test("panelBelongs: the panel is on for tabs in the agent group and off for every other tab", () => {
  assert.equal(panelBelongs({ id: 11, groupId: GROUP }, GROUP), true);
  assert.equal(panelBelongs({ id: 13, groupId: -1 }, GROUP), false); // ungrouped
  assert.equal(panelBelongs({ id: 14, groupId: 8 }, GROUP), false); // another group
  assert.equal(panelBelongs({ id: 15 }, GROUP), false); // group unknown
  assert.equal(panelBelongs({ id: 15, groupId: "5" }, GROUP), false);
  for (const tab of [null, undefined, {}, { groupId: GROUP }, { id: "11", groupId: GROUP }]) {
    assert.equal(panelBelongs(tab, GROUP), false, JSON.stringify(tab));
  }
});

test("panelBelongs: while no agent group exists the panel is on everywhere, so setup stays reachable", () => {
  for (const pinned of [null, undefined, -1, "5", NaN]) {
    assert.equal(panelBelongs({ id: 13, groupId: -1 }, pinned), true, String(pinned));
    assert.equal(panelBelongs({ id: 14, groupId: 8 }, pinned), true, String(pinned));
    assert.equal(panelBelongs(null, pinned), false, String(pinned));
  }
});

test("groupTarget: the group tab he used last; none without a group", () => {
  assert.equal(groupTarget(TABS, GROUP).id, 12);
  assert.equal(groupTarget([TABS[0], TABS[2], TABS[3]], GROUP).id, 11);
  assert.equal(groupTarget([{ id: 21, groupId: GROUP }, { id: 22, groupId: GROUP }], GROUP).id, 21); // no times: the first
  assert.equal(groupTarget([TABS[2], TABS[3]], GROUP), null); // the group has no tab
  for (const pinned of [null, undefined, -1, "5"]) assert.equal(groupTarget(TABS, pinned), null, String(pinned));
  for (const tabs of [null, undefined, "x", [null, {}, { id: "1", groupId: GROUP }]]) assert.equal(groupTarget(tabs, GROUP), null);
});

// ================================================================== syncing
test("syncPanels: with an agent group, the panel is switched on for its tabs and off for the rest", async () => {
  const c = fakeChrome([{ id: GROUP, title: GROUP_TITLE }, { id: 8, title: "other" }], TABS);
  globalThis.chrome = c;
  const seen = await syncPanels();
  assert.deepEqual(c.options, [
    { enabled: false }, // a tab opened this instant has no panel either
    { tabId: 11, path: "panel.html", enabled: true },
    { tabId: 12, path: "panel.html", enabled: true },
    { tabId: 13, path: "panel.html", enabled: false },
    { tabId: 14, path: "panel.html", enabled: false },
  ]);
  assert.deepEqual(seen, { pinned: GROUP, ids: [11, 12], target: { id: 12, windowId: 1 } });
  assert.deepEqual(scopeNow(), seen);
});

test("syncPanels: with no agent group the panel is on everywhere and there is no tab to go to", async () => {
  const c = fakeChrome([{ id: 8, title: "other" }], TABS);
  globalThis.chrome = c;
  const seen = await syncPanels();
  assert.deepEqual(c.options[0], { enabled: true });
  assert.deepEqual(c.options.slice(1).map((o) => o.enabled), [true, true, true, true]);
  assert.deepEqual(seen, { pinned: null, ids: [], target: null });
});

test("syncPanels: a tab that leaves the group loses the panel on the next sync", async () => {
  const tabs = TABS.map((t) => ({ ...t }));
  const c = fakeChrome([{ id: GROUP, title: GROUP_TITLE }], tabs);
  globalThis.chrome = c;
  await syncPanels();
  tabs[1].groupId = -1; // he drags tab 12 out of the group
  c.options.length = 0;
  const seen = await syncPanels();
  assert.deepEqual(c.options.find((o) => o.tabId === 12), { tabId: 12, path: "panel.html", enabled: false });
  assert.deepEqual(seen, { pinned: GROUP, ids: [11], target: { id: 11, windowId: 1 } });
  // a failing setOptions (a tab closed meanwhile) does not stop the others
  c.sidePanel.setOptions = async (o) => { if (o.tabId === 11) throw new Error("No tab with id"); c.options.push(o); };
  c.options.length = 0;
  await syncPanels();
  assert.deepEqual(c.options.map((o) => o.tabId), [undefined, 12, 13, 14]);
});

// =================================================================== wiring
test("watchPanels: re-decides on worker start, tab activation, creation and every group change", async () => {
  const c = fakeChrome([{ id: GROUP, title: GROUP_TITLE }], TABS);
  globalThis.chrome = c;
  watchPanels();
  assert.deepEqual(Object.keys(c.listeners).sort(), ["runtime.onInstalled", "runtime.onStartup", "tabGroups.onCreated",
    "tabGroups.onRemoved", "tabGroups.onUpdated", "tabs.onActivated", "tabs.onAttached", "tabs.onCreated", "tabs.onRemoved", "tabs.onUpdated"]);
  await settle();
  assert.ok(c.queries >= 1, "worker start"); // synced without any event
  for (const name of ["tabs.onActivated", "tabs.onCreated", "tabs.onAttached", "tabs.onRemoved", "tabGroups.onCreated",
    "tabGroups.onUpdated", "tabGroups.onRemoved", "runtime.onStartup", "runtime.onInstalled"]) {
    const before = c.queries;
    c.listeners[name]({ tabId: 13 });
    await settle();
    assert.equal(c.queries, before + 1, name);
  }
  // a tab's group changed: sync. A page that only loads or renames itself: nothing.
  let before = c.queries;
  c.listeners["tabs.onUpdated"](13, { groupId: GROUP }, {});
  c.listeners["tabs.onUpdated"](12, { groupId: -1 }, {});
  await settle();
  assert.ok(c.queries > before);
  before = c.queries;
  for (const info of [{ status: "loading" }, { status: "complete" }, { title: "x" }, { url: "https://example.com/" }, {}]) {
    c.listeners["tabs.onUpdated"](13, info, {});
  }
  await settle();
  assert.equal(c.queries, before);
});

test("panelscope: it decides display only; it reads no page and changes no tab", async () => {
  const scope = await code("panelscope.js");
  assert.deepEqual([...new Set([...scope.matchAll(/chrome\.(\w+)\.(\w+)/g)].map((m) => m[1] + "." + m[2]))].sort(), [
    "runtime.onInstalled", "runtime.onStartup", "sidePanel.setOptions", "tabGroups.onCreated", "tabGroups.onRemoved",
    "tabGroups.onUpdated", "tabGroups.query", "tabs.onActivated", "tabs.onAttached", "tabs.onCreated", "tabs.onRemoved",
    "tabs.onUpdated", "tabs.query"]);
  for (const bad of ["authorize", "unlock", "storage", "scripting", "sendMessage", "url"]) assert.equal(scope.includes(bad), false, bad);
  // the worker starts it once; the toolbar click is handled by attention.js, not by Chrome
  const bg = await code("background.js");
  assert.equal([...bg.matchAll(/watchPanels\(\)/g)].length, 1);
  assert.match(bg, /watchPanels\(\);\s*listen\(scopeNow, syncPanels\);/);
  assert.match(bg, /chrome\.sidePanel\.setPanelBehavior\(\{ openPanelOnActionClick: false \}\)/);
  // what agents may touch is still decided in one place, which knows nothing of this
  assert.equal([...bg.matchAll(/authorize\(/g)].length, 1);
  assert.equal(/panelBelongs|groupTarget|scopeNow\(/.test(bg), false);
  const m = JSON.parse(await src("manifest.json"));
  assert.deepEqual(m.side_panel, { default_path: "panel.html" });
  assert.equal(m.action.default_popup, undefined); // so the click reaches the worker
});

// ========================================================== reload-extension
const H = "ab12cd34ef56" + "0".repeat(52); // a staged-folder hash, as the relay sends it

test("RELOAD: it is always asked - no flag, timer, unlock or earlier answer says yes for him", () => {
  const ok = { allowWrite: true, paused: false, expired: false, staged: H };
  assert.deepEqual(reloadDecision(ok), { ok: true, ask: true });
  // nothing the caller adds can take the question away
  for (const extra of [{ skip: true }, { unlocked: true }, { confirmed: true }, { ask: false }, { noAsk: true }, { skipping: true }]) {
    assert.deepEqual(reloadDecision({ ...ok, ...extra }), { ok: true, ask: true }, JSON.stringify(extra));
  }
  assert.equal(reloadDecision({ ...ok, allowWrite: false }).ok, false);
  assert.match(reloadDecision({ ...ok, allowWrite: false }).reason, /--allow-write/);
  for (const allowWrite of [undefined, null, "true", 1]) assert.equal(reloadDecision({ ...ok, allowWrite }).ok, false, String(allowWrite));
  assert.equal(reloadDecision({ ...ok, paused: true }).reason, "paused by the operator");
  assert.equal(reloadDecision({ ...ok, expired: true }).reason, "the operator's timer has run out");
  for (const k of ["paused", "expired"]) assert.equal(reloadDecision({ ...ok, [k]: undefined }).ok, false, k + " unknown");
  // it is not a page command: it never passes authorize()
  assert.equal(RELOAD_COMMAND, "reload-extension");
  assert.equal(READ_COMMANDS.includes(RELOAD_COMMAND) || WRITE_COMMANDS.includes(RELOAD_COMMAND), false);
});

test("RELOAD: without the relay's hash of the staged folder there is no question at all", () => {
  const ok = { allowWrite: true, paused: false, expired: false };
  for (const staged of [undefined, null, "", "abc", H.slice(1), H + "0", H.toUpperCase(), "g".repeat(64), 5, [H], { H }]) {
    const d = reloadDecision({ ...ok, staged });
    assert.equal(d.ok, false, String(staged));
    assert.equal(d.reason, "the bridge sent no hash of the staged extension folder");
  }
});

test("RELOAD: the question names what he approves - both versions and the code of the staged folder", () => {
  const q = reloadQuestion("kkj", "0.4.2", H, "0.4.3");
  assert.ok(q.startsWith("kkj: アドインを更新しますか？（いま v0.4.2 → 新しい版 v0.4.3）\n照合コード: ")); // no line of news: versions only
  assert.equal(reloadCode(H), "ab12-cd34-ef56");
  assert.ok(q.includes("照合コード: ab12-cd34-ef56"));
  assert.ok(q.includes("「はい」を押すまで何も変わりません"));
  assert.ok(q.includes("更新後はツールバーのアイコンを 1 回押すとパネルが開きます"));
  assert.ok(q.includes("残り時間のまま引き継ぎます") && q.includes("まだ答えていない確認は取り消されます"));
  // what changes: one short plain line of the staged version, or nothing
  assert.ok(reloadQuestion("kkj", "0.4.2", H, "0.4.3", "PDF を送れます。").includes("）\n変わること: PDF を送れます。\n照合コード: "));
  for (const bad of [undefined, null, "", 5, {}, "a\nb", "a\u202eb", "a\u0000", "x".repeat(201)]) {
    assert.equal(reloadQuestion("kkj", "0.4.2", H, "0.4.3", bad), q, JSON.stringify(bad));
  }
  // a different folder gives a different code
  assert.notEqual(reloadCode("ab12cd34ef57" + "0".repeat(52)), reloadCode(H));
  for (const bad of [undefined, "", "abc", H.toUpperCase(), 5]) assert.equal(reloadCode(bad), "", String(bad));
  for (const v of [undefined, null, "", "abc", "1", "<b>", "1.2.3-rc", 5]) {
    assert.ok(reloadQuestion("kkj", v, H, "1.2").includes("（いま 不明 →"), String(v));
    assert.ok(reloadQuestion("kkj", "1.2", H, v).includes("新しい版 不明）"), String(v));
  }
  assert.ok(reloadQuestion(undefined, "1.2", H, "1.3").startsWith("agent: "));
  assert.ok(reloadQuestion("x".repeat(500), "1.2", H, "1.3", "y".repeat(200)).length < 620);
});

test("RELOAD: after his yes the worker reloads only on the relay's go for the same hash, once, soon", () => {
  const armed = { staged: H, until: 10000 };
  assert.equal(RELOAD_GO_MS, 15000);
  assert.equal(reloadGo(armed, { type: "reload-go", staged: H }, 9999, false), true);
  assert.equal(reloadGo(armed, { type: "reload-go", staged: H }, 10000, false), false); // too late
  assert.equal(reloadGo(armed, { type: "reload-go", staged: "0".repeat(64) }, 1, false), false); // another folder
  assert.equal(reloadGo(armed, { type: "reload-go" }, 1, false), false);
  for (const paused of [true, undefined, null]) assert.equal(reloadGo(armed, { staged: H }, 1, paused), false, String(paused));
  // no yes was given: a go does nothing
  for (const none of [null, undefined, {}, { staged: H }, { staged: "x", until: 10000 }, { staged: undefined, until: 10000 }]) {
    assert.equal(reloadGo(none, { staged: none && none.staged }, 1, false), false, JSON.stringify(none));
  }
  assert.equal(reloadGo(armed, null, 1, false), false);
});

test("RELOAD: the worker asks every time, arms on yes, and reloads in one place only", async () => {
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  const block = handle.slice(handle.indexOf("if (cmd === RELOAD_COMMAND) {"), handle.indexOf("let t = await check(msg, args);"));
  assert.ok(block.length > 300);
  // decided before any page rule, and never through the skip, the timer window or an unlock
  for (const bad of ["skipApplies", "skip", "unlocks", "unlockCovers", "authorize", "confirmReason", "check(", "runtime.reload"]) {
    assert.equal(block.includes(bad), false, bad);
  }
  assert.match(block, /const d = reloadDecision\(\{\s*allowWrite: msg\.allowWrite === true, paused: await isPaused\(\), expired: \(await timerState\(\)\)\.expired, staged: args\.staged,\s*\}\);\s*if \(!d\.ok\) return \{ ok: false, error: "denied: " \+ d\.reason \};/);
  // asked through the queue, like every question; the item shows the staged hash
  assert.match(block, /const wait = await queued\(msg, approved, null, reloadQuestion\(agent, VERSION, args\.staged, args\.stagedVersion, args\.whatsNew\), "reload",\s*\[String\(args\.staged\), String\(args\.stagedVersion\)\]\);/);
  assert.match(block, /if \(wait\) return wait;\s*if \(stopped\(\)\) throw new Stopped\(\);\s*armReload\(\{ staged: args\.staged, until: Date\.now\(\) \+ RELOAD_GO_MS \}\);/);
  assert.ok(block.indexOf("queued(") < block.indexOf("armReload({"));
  // armed in that one place; disarmed by the go itself and by a pause
  // (link.js owns it; armReload() is its one setter, for handle() and the pause)
  assert.deepEqual([...bg.matchAll(/\breloadArmed = ([^;]+);/g)].map((m) => m[1]).sort(), ["null", "null", "null", "value"]); // declaration, go, refused by the relay, the setter
  assert.deepEqual([...bg.matchAll(/\barmReload\(([^;]+)\);/g)].map((m) => m[1]).sort(),
    ["null", "{ staged: args.staged, until: Date.now() + RELOAD_GO_MS }"]); // pause, his yes
  assert.match(bg, /killGen\+\+;\s*jobGrants\.clear\(\);\s*armReload\(null\);/);
  // the go: used once, checked by reloadGo(), then the hand-over (carry.test.mjs), and the extension reloads
  assert.match(bg, /if \(msg\.type === "reload-go"\) \{\s*const armed = reloadArmed;\s*reloadArmed = null;\s*if \(!reloadGo\(armed, msg, Date\.now\(\), await isPaused\(\)\)\) return;\s*await handOver\(\)\.catch\(\(\) => \{\}\);[^\n]*\s*setTimeout\(\(\) => writeCarry\(\)\.catch\(\(\) => \{\}\)\.finally\(\(\) => chrome\.runtime\.reload\(\)\), RELOAD_AFTER_MS\);\s*return;\s*\}/);
  // one reload in the whole extension, and it is that one
  for (const name of ["background.js", "chat.js", "target.js", "panel.js", "page.js", "guard.js", "denylist.js", "config.js", "unlock.js",
    "unlockstore.js", "attention.js", "panelscope.js", "composer.js", "voice.js", "mic.js", "carry.js", "files.js", "whatsnew.js"]) {
    const text = await code(name);
    assert.equal([...text.matchAll(/runtime\.reload|location\.reload|chrome\.management|runtime\.restart|requestUpdateCheck/g)].length,
      name === "background.js" ? 1 : 0, name);
  }
  // the panel cannot say go, and the answer is the panel's, as for every question
  assert.equal((await code("panel.js")).includes("reload"), false);
  assert.equal([...bg.matchAll(/claimApproval\(id\)/g)].length, 1);
  assert.match(bg, /result\.audit = auditRecord\(msg\.cmd, msg\.args, result, result && result\.url, msg\.agent\);/);
  // the running version comes from the manifest and is what the relay is told
  assert.match(bg, /const VERSION = chrome\.runtime\.getManifest\(\)\.version;/);
  assert.match(bg, /pair: pairing === true, version: VERSION,/);
});

test("RELOAD: unlocks live in session storage; when nothing can be handed over they end with the reload, and that is audited", async () => {
  // unlocks live in session storage only, which Chrome clears when an extension is reloaded
  const store = await code("unlockstore.js");
  assert.deepEqual([...new Set([...store.matchAll(/chrome\.storage\.(\w+)\.(set|remove)\(/g)].map((m) => m[1]))], ["session"]);
  const bg = await code("background.js");
  assert.match(bg, /const rec = await writeCarry\(\);\s*if \(!rec\) await relock\("extension reloaded"\);\s*await ownerAudit\(carryAudit\("handover", rec,/);
  assert.equal(RELOCK_JA["extension reloaded"], "アドインを再読み込み");
  // the relay forgets them when the extension's connection ends
  const server = await pkg("_server.py");
  assert.match(server, /if state\["ext"\] is ws:\s*state\["ext"\] = None\s*state\["unlocks"\] = \[\]/);
});

test("RELOAD: the CLI needs --allow-write for it and has no way to answer or to name the hash", async () => {
  const cli = await pkg("_cli.py");
  assert.match(cli, /RELOAD = "reload-extension"/);
  assert.match(cli, /WRITE_ACTIONS = \{[^}]*\bRELOAD\b[^}]*\}/);
  assert.match(cli, /elif a\.action in WRITE_ACTIONS and not a\.allow_write:/);
  for (const name of ["_cli.py", "_server.py"]) {
    const text = await pkg(name);
    for (const bad of ["confirm-answer", "--yes", "--force", "auto_confirm", "noSkip"]) assert.equal(text.includes(bad), false, name + ": " + bad);
  }
  for (const bad of ["reload-go", "stagedVersion", "\"staged\"", "sha256", "tree_sha256", "read_pin"]) assert.equal(cli.replace('"extension.sha256",', "").includes(bad), false, bad);
});
