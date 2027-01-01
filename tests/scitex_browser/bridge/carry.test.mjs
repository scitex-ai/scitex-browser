// What survives a reload the owner approved (carry.js, owner.js, link.js).
// The real service worker runs here against a hand-written stand-in for
// chrome.* and one for the socket to the relay: his clicks, the agent's
// command and the relay's go go through the shipped code.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { UNLOCK_MS } from "../../../src/scitex_browser/bridge/extension/guard.js";
import { CARRY_MS, carryRefused, carriedChat, carryAudit } from "../../../src/scitex_browser/bridge/extension/carry.js";

const EXT = "../../../src/scitex_browser/bridge/extension/";
const code = async (name) => (await readFile(new URL(EXT + name, import.meta.url), "utf8")).replace(/^\s*\/\/.*$/gm, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ID = "abcdefghijklmnopabcdefghijklmnop";
const PANEL = "chrome-extension://" + ID + "/panel.html";
const HASH = "ab12cd34ef56" + "0".repeat(52);
const PIN = 7;
const MAIL = { id: 100, groupId: PIN, windowId: 1, url: "https://cp.onamae.ne.jp/mail", title: "m", status: "complete" };
const APP = { id: 101, groupId: PIN, windowId: 1, url: "https://app.example.com/", title: "a", status: "complete" };

// ------------------------------------------------------------ the stand-ins
const listeners = {};
const ev = (name) => ({ addListener: (f) => { (listeners[name] = listeners[name] || []).push(f); } });
const fire = (name, ...args) => { for (const f of listeners[name] || []) f(...args); };
const world = { tabs: [MAIL, APP], groups: [{ id: PIN, title: "SciTeX Agents" }], reloads: 0, atReload: null, localFull: false };

function area(name) {
  const a = {
    data: {},
    get: async (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, k in a.data ? structuredClone(a.data[k]) : v])),
    set: async (obj) => {
      if (name === "local" && "reloadCarry" in obj && (world.localFull === true || (world.localFull === "chat" && obj.reloadCarry.chat.length))) throw new Error("QUOTA_BYTES quota exceeded");
      Object.assign(a.data, structuredClone(obj));
      fire("storage.onChanged", Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, { newValue: v }])), name);
    },
    remove: async (keys) => { for (const k of [keys].flat()) delete a.data[k]; },
  };
  return a;
}
const none = async () => {};
globalThis.chrome = {
  runtime: {
    id: ID, getManifest: () => ({ version: "0.4.16" }), getURL: (p) => "chrome-extension://" + ID + "/" + p,
    reload: () => { world.reloads++; world.atReload = structuredClone(chrome.storage.local.data.reloadCarry ?? null); },
    onStartup: ev("onStartup"), onInstalled: ev("onInstalled"), onConnect: ev("onConnect"), onMessage: ev("onMessage"),
  },
  storage: { local: area("local"), session: area("session"), onChanged: ev("storage.onChanged") },
  tabs: {
    query: async (q) => world.tabs.filter((t) => q.groupId == null || t.groupId === q.groupId),
    get: async (id) => { const t = world.tabs.find((x) => x.id === id); if (!t) throw new Error("no tab"); return t; },
    onCreated: ev("tabs.onCreated"), onActivated: ev("tabs.onActivated"), onAttached: ev("tabs.onAttached"), onDetached: ev("tabs.onDetached"), onRemoved: ev("tabs.onRemoved"), onUpdated: ev("tabs.onUpdated"),
  },
  tabGroups: { query: async () => world.groups, get: async (id) => world.groups.find((g) => g.id === id), update: none,
    onCreated: ev("tabGroups.onCreated"), onUpdated: ev("tabGroups.onUpdated"), onRemoved: ev("tabGroups.onRemoved") },
  action: { setBadgeText: none, setBadgeBackgroundColor: none, onClicked: ev("action.onClicked") },
  notifications: { create: () => {}, clear: () => {}, onClicked: ev("notifications.onClicked") },
  sidePanel: { setPanelBehavior: none, setOptions: none },
  permissions: { getAll: async () => ({ origins: ["https://*/*"] }) },
  alarms: { create: () => {}, onAlarm: ev("alarms.onAlarm") },
};
const wire = []; // what the worker sent to the relay
let sock = null;
globalThis.WebSocket = class {
  static OPEN = 1;
  static CONNECTING = 0;
  constructor() { this.readyState = 0; sock = this; }
  send(text) { wire.push(JSON.parse(text)); }
  close() { this.readyState = 3; }
};
const realInterval = globalThis.setInterval;
globalThis.setInterval = (...a) => realInterval(...a).unref();
await import(EXT + "background.js");

const relay = (msg) => sock.onmessage({ data: JSON.stringify(msg) });
const panel = (m) => new Promise((r) => { for (const f of listeners.onMessage) f(m, { id: ID, url: PANEL }, r); });
const audits = () => wire.filter((m) => m.type === "audit").map((m) => m.audit);
const audit = (cmd) => audits().filter((a) => a.cmd === cmd);
const session = () => chrome.storage.session.data;
const local = () => chrome.storage.local.data;

async function fresh(extra = {}) {
  await sleep(20); // nothing of the test before is still running
  Object.assign(world, { tabs: [MAIL, APP], reloads: 0, atReload: null, localFull: false });
  chrome.storage.session.data = {};
  chrome.storage.local.data = { paused: false, pairedAt: 5, pairSecret: "s".repeat(64), ...extra };
  for (let i = 0; !sock && i < 50; i++) { fire("alarms.onAlarm", { name: "reconnect" }); await sleep(10); }
  sock.readyState = 1;
  await relay({ type: "welcome" });
  await sleep(10);
  wire.length = 0;
}
async function grants() {
  const since = Date.now();
  const grant = { since, until: since + UNLOCK_MS, pairedAt: 5 };
  session().unlocks = [{ ...grant, host: "cp.onamae.ne.jp", tabId: 100, tier: 1, category: "mail/account console" }];
  session().noAsks = [{ ...grant, tabId: 101 }];
  await relay({ type: "chat-reply", agent: "kkj", text: "できました" });
}
// The agent's command, up to his yes and the relay's go.
async function approve() {
  await relay({ id: 1, cmd: "reload-extension", args: { staged: HASH, stagedVersion: "0.4.17" }, agent: "kkj", allowWrite: true });
  const asked = wire.find((m) => m.id === 1);
  assert.ok(asked.pending);
  assert.equal((await panel({ type: "confirm-answer", id: asked.pending, approve: true })).ran, true);
  assert.ok(wire.some((m) => m.type === "reload-approved" && m.staged === HASH));
}
async function approvedReload() {
  await approve();
  await relay({ type: "reload-go", staged: HASH });
  await sleep(900);
  assert.equal(world.reloads, 1);
}
// Chrome clears session storage and starts the worker again: the event it sends.
async function nextWorker(event = "onInstalled", details = { reason: "update", previousVersion: "0.4.16" }) {
  chrome.storage.session.data = {};
  wire.length = 0;
  fire(event, details);
  await sleep(60);
}

// ==================================================== the approved path
test("CARRY: after his yes and the relay's go, unlocks, no-asks and the chat come back with their own end", async () => {
  await fresh();
  await grants();
  const before = structuredClone({ unlocks: session().unlocks, noAsks: session().noAsks });
  assert.deepEqual([before.unlocks.length, before.noAsks.length], [1, 1]);
  await approvedReload();
  assert.deepEqual([world.atReload.pairedAt, Date.now() - world.atReload.at < 5000], [5, true]);
  assert.deepEqual([world.atReload.unlocks, world.atReload.noAsks], [before.unlocks, before.noAsks]);
  assert.equal(JSON.stringify(world.atReload).includes("s".repeat(64)), false); // not the pairing secret
  const [said] = audit("owner-reload-handover");
  assert.deepEqual([said.unlocks, said.noAsks, said.approvalsEnded], [["cp.onamae.ne.jp#100"], [101], 0]);
  assert.equal(JSON.stringify(said).includes("できました"), false); // no chat text in the log

  await nextWorker();
  assert.deepEqual([session().unlocks, session().noAsks], [before.unlocks, before.noAsks]); // `until` untouched
  assert.ok(session().chat.some((m) => m.kind === "in" && m.text === "できました"));
  assert.ok(session().chat.at(-1).text.includes("サイトの許可 1 件、確認なし 1 件"));
  assert.equal("reloadCarry" in local(), false);
  assert.deepEqual(audit("owner-reload-restored").map((a) => [a.unlocks, a.noAsks]), [[["cp.onamae.ne.jp#100"], [101]]]);
  assert.deepEqual(wire.filter((m) => m.type === "unlocks").at(-1).unlocks.map((u) => u.host), ["cp.onamae.ne.jp"]); // the relay's status

  // once: the next start finds nothing
  await nextWorker();
  assert.deepEqual([session().unlocks ?? [], session().noAsks ?? [], session().chat ?? []], [[], [], []]);
});

test("CARRY: a closed tab, a tab that left the group and an expired record are dropped on the way in", async () => {
  await fresh();
  await grants();
  await approvedReload();
  world.tabs = [{ ...MAIL, groupId: -1 }]; // the mail tab left the group, the other one is closed
  await nextWorker();
  assert.deepEqual([session().unlocks, session().noAsks], [[], []]);
  assert.deepEqual(audit("owner-relock").map((a) => a.reason), ["tab left the group"]);
  assert.deepEqual(audit("owner-noask-end").map((a) => a.reason), ["tab closed"]);

  await fresh();
  await grants();
  await approvedReload();
  local().reloadCarry.unlocks[0].until = Date.now() - 1;
  local().reloadCarry.noAsks[0].until = Date.now() + UNLOCK_MS + 60000; // claims more than 30 minutes
  await nextWorker();
  assert.deepEqual([session().unlocks, session().noAsks], [[], []]);
});

test("CARRY: actions waiting for his yes are not carried; the chat says they were cancelled", async () => {
  await fresh();
  await relay({ id: 9, cmd: "open", args: { url: "https://app.example.com/checkout", tabId: 101 }, agent: "kkj" });
  const waiting = wire.find((m) => m.id === 9).pending;
  assert.ok(waiting);
  await approvedReload();
  assert.equal("approvals" in world.atReload, false);
  assert.equal(audit("owner-reload-handover")[0].approvalsEnded, 1);
  await nextWorker();
  assert.equal(session().approvals, undefined);
  assert.equal(session().chat.find((m) => m.id === waiting).answer, "cancelled");
  assert.equal((await panel({ type: "confirm-answer", id: waiting, approve: true })).ok, false);
});

test("CARRY: what he ends between his yes and the reload is not carried", async () => {
  await fresh();
  await grants();
  await approve();
  await relay({ type: "reload-go", staged: HASH });
  assert.equal(local().reloadCarry.noAsks.length, 1);
  await chrome.storage.session.set({ noAsks: [] });
  await sleep(900);
  assert.deepEqual([world.reloads, world.atReload.noAsks, world.atReload.unlocks.length], [1, [], 1]);

  await fresh();
  await grants();
  await approve();
  await relay({ type: "reload-go", staged: HASH });
  await panel({ type: "pause", value: true });
  await sleep(900);
  assert.equal(world.atReload, null); // paused: nothing at all
});

test("CARRY: no room on disk - without the chat first; if not even that, every record ends and is said to", async () => {
  await fresh();
  await grants();
  world.localFull = "chat";
  await approvedReload();
  assert.deepEqual([world.atReload.unlocks.length, world.atReload.noAsks.length, world.atReload.chat], [1, 1, []]);
  assert.equal(audit("owner-reload-handover")[0].chatLines, 0);

  await fresh();
  await grants();
  world.localFull = true;
  await approvedReload();
  assert.equal(world.atReload, null);
  assert.deepEqual(audit("owner-relock").map((a) => a.reason), ["extension reloaded"]);
  assert.deepEqual(audit("owner-noask-end").map((a) => a.reason), ["extension reloaded"]);
  assert.deepEqual(audit("owner-reload-handover")[0].unlocks, []);
});

// ==================================================== everything else carries nothing
test("ONLY THAT PATH: an agent message, a go without his yes, another hash, or a No writes nothing", async () => {
  await fresh();
  await grants();
  const nothing = async (why) => {
    await sleep(900);
    assert.deepEqual([world.reloads, "reloadCarry" in local()], [0, false], why);
  };
  await relay({ type: "reload-go", staged: HASH });
  await nothing("a go nobody approved");
  await relay({ id: 1, cmd: "reload-extension", args: { staged: HASH, reloadCarry: { at: Date.now() } }, agent: "kkj", allowWrite: true });
  await relay({ type: "reload-go", staged: HASH });
  await nothing("asked, not answered");
  await panel({ type: "confirm-answer", id: wire.find((m) => m.id === 1).pending, approve: false });
  await relay({ type: "reload-go", staged: HASH });
  await nothing("he said no");
  wire.length = 0;
  await approve();
  await relay({ type: "reload-go", staged: "0".repeat(64) });
  await nothing("another folder");
  for (const m of [{ type: "reloadCarry" }, { type: "handover" }, { id: 5, cmd: "handover" }, { id: 6, cmd: "carry", args: { unlocks: session().unlocks } }]) await relay(m);
  await nothing("made-up messages");
});

test("ONLY THAT PATH: a reload from the extensions page or an update finds nothing to restore", async () => {
  await fresh();
  await grants();
  await nextWorker("onInstalled", { reason: "update", previousVersion: "0.4.15" }); // no approved path before it
  assert.deepEqual([session().unlocks ?? [], session().noAsks ?? [], session().chat ?? []], [[], [], []]);
  assert.equal(audits().some((a) => a.cmd.startsWith("owner-reload-")), false);
});

test("IGNORED: too old, another pairing, paused, unreadable - deleted and unused, and the log says why", async () => {
  const cases = [
    ["too old", (rec) => { rec.at -= CARRY_MS + 1; }],
    ["too old", (rec) => { rec.at += 60 * 60 * 1000; }], // from the future
    ["pairing changed", () => { local().pairedAt = 6; }],
    ["pairing changed", (rec) => { delete rec.pairedAt; }],
    ["paused", () => { local().paused = true; }],
    ["unreadable", (rec) => { rec.at = "now"; }],
  ];
  await fresh();
  await grants();
  await approvedReload();
  const good = world.atReload;
  for (const [why, spoil] of cases) {
    await fresh();
    local().reloadCarry = structuredClone(good);
    local().reloadCarry.at = Date.now();
    spoil(local().reloadCarry);
    await nextWorker();
    assert.deepEqual([session().unlocks ?? [], session().noAsks ?? [], "reloadCarry" in local()], [[], [], false], why);
    assert.equal((session().chat || []).some((m) => m.text === "できました"), false, why);
    assert.deepEqual(audit("owner-reload-discarded").map((a) => a.reason), [why]);
  }
});

test("IGNORED: any other install event deletes the record; one nobody took is deleted by the clock", async () => {
  for (const reason of ["install", "chrome_update", "shared_module_update", undefined]) {
    await fresh();
    await grants();
    local().reloadCarry = { at: Date.now(), pairedAt: 5, unlocks: structuredClone(session().unlocks), noAsks: [], chat: [], noticed: {} };
    await nextWorker("onInstalled", { reason });
    assert.deepEqual([session().unlocks ?? [], "reloadCarry" in local()], [[], false], String(reason));
  }
  await fresh();
  local().reloadCarry = { at: Date.now() - CARRY_MS - 1, pairedAt: 5, unlocks: [], noAsks: [], chat: [], noticed: {} };
  fire("alarms.onAlarm", { name: "reconnect" });
  await sleep(20);
  assert.equal("reloadCarry" in local(), false);
});

test("PURE: when a record counts, and what the log line holds", () => {
  const now = 1_800_000_000_000;
  const rec = { tabIds: [100, 101], at: now - 1000, pairedAt: 5 };
  const ctx = { tabs: [{ id: 101 }], now, paused: false, pairedAt: 5 };
  assert.equal(CARRY_MS, 60000);
  assert.equal(carryRefused(rec, ctx), "");
  for (const tabs of [[], [{ id: 7 }], undefined]) assert.equal(carryRefused(rec, { ...ctx, tabs }), "Chrome restarted");
  for (const tabIds of [[], undefined, ["101"], [null]]) assert.equal(carryRefused({ ...rec, tabIds }, ctx), "Chrome restarted");
  assert.equal(carryRefused({ ...rec, at: now - CARRY_MS }, ctx), "");
  assert.equal(carryRefused({ ...rec, at: now - CARRY_MS - 1 }, ctx), "too old");
  assert.equal(carryRefused({ ...rec, at: now + 1 }, ctx), "too old");
  for (const paused of [true, undefined, null, "false"]) assert.equal(carryRefused(rec, { ...ctx, paused }), "paused");
  for (const pairedAt of [6, null, undefined, "5"]) assert.equal(carryRefused(rec, { ...ctx, pairedAt }), "pairing changed");
  for (const bad of [null, "x", {}, { at: NaN, pairedAt: 5 }]) assert.equal(carryRefused(bad, ctx), "unreadable");
  assert.deepEqual(carriedChat([{ kind: "ask", id: 1, answer: "" }, { kind: "ask", id: 2, answer: "yes" }, { kind: "in", text: "a" }]).map((m) => m.answer), ["cancelled", "yes", undefined]);
  assert.deepEqual(carriedChat(undefined), []);
  assert.deepEqual(carryAudit("handover", null, { approvalsEnded: 0 }, now), {
    ts: new Date(now).toISOString(), cmd: "owner-reload-handover", ok: true, by: "owner (side panel)", unlocks: [], noAsks: [], chatLines: 0, approvalsEnded: 0,
  });
  // the relay cuts an audit line at 2000 characters: the largest hand-over fits
  const many = { unlocks: new Array(8).fill({ host: "h".repeat(300), tabId: 1234567890 }), noAsks: new Array(8).fill({ tabId: 1234567890 }), chat: new Array(200) };
  assert.ok(JSON.stringify(carryAudit("handover", many, { approvalsEnded: 60 }, now)).length < 1500);
});

test("SOURCE: one writer, one caller, read and delete before use; onStartup never restores", async () => {
  const link = await code("link.js");
  const owner = await code("owner.js");
  const carry = await code("carry.js");
  const bg = await code("background.js");
  assert.equal([...link.matchAll(/handOver\(\)/g)].length, 1);
  assert.equal([...link.matchAll(/writeCarry\(\)/g)].length, 1);
  assert.equal([...owner.matchAll(/writeCarry\(\)/g)].length, 1); // in handOver()
  const go = link.slice(link.indexOf('if (msg.type === "reload-go") {'), link.indexOf('if (msg.type === "reload-refused") {'));
  assert.ok(go.indexOf("if (!reloadGo(") < go.indexOf("handOver()") && go.indexOf("handOver()") < go.indexOf("writeCarry()"));
  assert.equal(/handOver|writeCarry|restoreCarry|reloadCarry/.test(bg), false); // no command and no panel message reaches it
  for (const name of ["link.js", "owner.js", "background.js", "panel.js", "chat.js", "queue.js"]) assert.equal((await code(name)).includes("reloadCarry"), false, name);
  assert.equal([...carry.matchAll(/storage\.local\.set\(/g)].length, 1);
  assert.match(carry, /const s = await chrome\.storage\.local\.get\(\{ \[KEY\]: null \}\);\s*if \(s\[KEY\] == null\) return null;\s*await chrome\.storage\.local\.remove\(\[KEY\]\);\s*return s\[KEY\];/);
  assert.match(link, /onStartup\.addListener\(\(\) => \{\s*relock\("Chrome restarted"\);[^\n]*\s*discardCarry\("Chrome restarted"\)/);
  assert.match(link, /if \(d && d\.reason === "update"\) restoreCarry\(\)\.catch\(\(\) => \{\}\);\s*else discardCarry\("not a reload"\)/);
  assert.equal([...(link + owner).matchAll(/restoreCarry\(\)/g)].length, 2); // its definition and that listener
});

test("CHROME RESTART without onStartup: only \"update\" is reported, every tab id is new, nothing is restored", async () => {
  for (const tabs of [[], [{ ...MAIL, id: 900 }, { ...APP, id: 901 }]]) {
    await fresh();
    await grants();
    await approvedReload();
    world.tabs = tabs;
    await nextWorker();
    assert.deepEqual([session().unlocks ?? [], session().noAsks ?? [], "reloadCarry" in local()], [[], [], false]);
    assert.equal((session().chat ?? []).some((m) => m.text === "できました"), false);
    assert.deepEqual(audit("owner-reload-discarded").map((a) => a.reason), ["Chrome restarted"]);
  }
});

// Last: from here on this worker counts as started by Chrome itself.
test("CHROME RESTART: the record is deleted unused, whichever event comes first", async () => {
  await fresh();
  await grants();
  await approvedReload();
  const good = world.atReload;
  await nextWorker("onStartup");
  assert.deepEqual([session().unlocks ?? [], session().noAsks ?? [], "reloadCarry" in local()], [[], [], false]);
  assert.deepEqual(audit("owner-reload-discarded").map((a) => a.reason), ["Chrome restarted"]);
  local().reloadCarry = { ...good, at: Date.now() };
  await nextWorker(); // an "update" event in the same start changes nothing
  assert.deepEqual([session().unlocks ?? [], "reloadCarry" in local()], [[], false]);
});
