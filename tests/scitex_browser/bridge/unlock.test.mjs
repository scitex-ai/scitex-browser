// Owner unlock of a tier-1 denied host (unlock.js, unlockstore.js, and the
// places in guard.js / background.js / panel.js that honour it).
//
// Bounds under test, as signed off by the security reviewer:
//   A  only the owner's side panel can unlock, per exact host
//   B  30 minutes; ends on tab close, leaving the group, pause, new pairing,
//      Chrome restart (session storage); audited; reported to list/status
//   C  secret fields stay unread and unfilled
//   D  every fill and every non-link click is asked; no snooze
//   E  the question shows what is about to be sent
//   F  tier 2 stays denied whatever is attempted
//   G  the refusal names the category and says what the owner can do
//   H  the panel's words
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  GROUP_TITLE, FIELD_RULES, UNLOCK_MS, PANEL_GESTURE_TIERS, OWNER_HINT, authorize, confirmReason,
  sensitiveField, denialReason, unlockCovers, auditRecord,
} from "../../../src/scitex_browser/bridge/extension/guard.js";
import { hostDenial, urlDenial, TIER1_CATEGORIES, CATEGORY_JA } from "../../../src/scitex_browser/bridge/extension/denylist.js";
import {
  unlockDecision, unlockEnded, sweepUnlocks, withUnlock, unlockable, unlockAudit, unlockedQuestion, RELOCK_JA, UNLOCKS_KEEP,
} from "../../../src/scitex_browser/bridge/extension/unlock.js";

const ALL = "../../../src/scitex_browser/bridge/";
// The service worker is background.js and the modules split out of it
// (link.js, owner.js, queue.js): read as one text wherever a test reads background.js.
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(ALL + "extension/" + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const pkg = (name) => readFile(new URL(ALL + name, import.meta.url), "utf8");
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");

const ID = "abcdefghijklmnopabcdefghijklmnop";
const PANEL = "chrome-extension://" + ID + "/panel.html";
const panel = { id: ID, url: PANEL, origin: "chrome-extension://" + ID };
const PIN = 7;
const group = { id: PIN, title: GROUP_TITLE };
const CP = "https://cp.onamae.ne.jp/mail/spam";
const cpTab = { id: 100, groupId: PIN, url: CP };
const NOW = 1_800_000_000_000;
const ask = (extra = {}) => unlockDecision({
  sender: panel, runtimeId: ID, panelUrl: PANEL, tab: cpTab, group, pinnedGroupId: PIN, paused: false, pairedAt: 5, now: NOW, ...extra,
});
const rec = (extra = {}) => ({ host: "cp.onamae.ne.jp", tabId: 100, tier: 1, category: "mail/account console", since: NOW, until: NOW + UNLOCK_MS, pairedAt: 5, ...extra });
const base = { allowWrite: true, paused: false, expired: false, access: true, pinnedGroupId: PIN, tab: cpTab, group };
const run = (cmd, extra = {}) => authorize({ ...base, cmd, unlocks: [rec()], now: NOW + 1000, targetUrl: "https://cp.onamae.ne.jp/mail", ...extra });
const TAB_COMMANDS = ["open", "snapshot", "wait", "click", "fill"];

// ================================================================ G: classes
test("G: cp.onamae.ne.jp is a mail/account console, tier 1 - not webmail", () => {
  assert.deepEqual(hostDenial("cp.onamae.ne.jp"), { host: "cp.onamae.ne.jp", category: "mail/account console", tier: 1 });
  assert.deepEqual(hostDenial("CP.Onamae.NE.jp."), { host: "cp.onamae.ne.jp", category: "mail/account console", tier: 1 });
  assert.equal(hostDenial("webmail.onamae.ne.jp").category, "webmail");
  assert.equal(CATEGORY_JA["mail/account console"], "メール・アカウント管理");
});

test("F: the tiers - webmail and consoles are 1; banking, payments, password managers, sign-in are 2", () => {
  assert.deepEqual([...TIER1_CATEGORIES], ["webmail", "mail/account console", "domain management", "cloud or developer console", "merchant"]);
  assert.deepEqual([...PANEL_GESTURE_TIERS], [1]);
  assert.ok(Object.isFrozen(TIER1_CATEGORIES) && Object.isFrozen(PANEL_GESTURE_TIERS));
  for (const h of ["mail.google.com", "outlook.office.com", "cp.onamae.ne.jp", "console.aws.amazon.com", "github.com", "portal.azure.com"]) {
    assert.equal(hostDenial(h).tier, 1, h);
  }
  for (const h of ["www.mufg.jp", "direct.smbc.co.jp", "dashboard.stripe.com", "www.paypal.com", "my.1password.com", "vault.bitwarden.com",
    "accounts.google.com", "login.microsoftonline.com", "appleid.apple.com", "signin.aws.amazon.com", "okta.com"]) {
    assert.equal(hostDenial(h).tier, 2, h);
  }
  assert.equal(hostDenial("example.com").tier, 0);
});

test("F: a host matching rules of both tiers is tier 2; anything unreadable is tier 2", () => {
  for (const h of ["pay.github.com", "billing.aws.amazon.com", "bank.onamae.ne.jp", "vault.mail.google.com", "signin.cp.onamae.ne.jp", "mybank.outlook.com"]) {
    assert.equal(hostDenial(h).tier, 2, h);
    assert.equal(TIER1_CATEGORIES.includes(hostDenial(h).category), false, h);
  }
  for (const u of ["not a url", "", undefined, "https://localhost/", "https:///x"]) assert.equal(urlDenial(u).tier, 2, String(u));
});

test("G: the refusal names the category and says what the owner can do; tier 2 says never", () => {
  const d = authorize({ ...base, cmd: "snapshot" });
  assert.deepEqual(d, { ok: false, reason: "mail/account console — the owner can allow it for 30 min from the side panel" });
  assert.equal(OWNER_HINT, "the owner can allow it for 30 min from the side panel");
  assert.equal("denied: " + denialReason(urlDenial("https://mail.google.com/")), "denied: webmail — the owner can allow it for 30 min from the side panel");
  assert.equal(denialReason(urlDenial("https://www.mufg.jp/")), "hard-denied site (banking): agents never operate it");
  assert.equal(denialReason(urlDenial("nonsense")), "hard-denied site (unparseable): agents never operate it");
  assert.equal(denialReason(undefined), "hard-denied site (unparseable): agents never operate it");
});

// ================================================== A: who can unlock a site
test("A: the side panel page unlocks the exact host of the tab, for 30 minutes", () => {
  const d = ask();
  assert.deepEqual(d, { ok: true, record: rec() });
  assert.equal(d.record.until - d.record.since, 30 * 60 * 1000);
  assert.equal(UNLOCK_MS, 30 * 60 * 1000);
});

test("A: a content script, a web page, another extension and a missing sender are refused", () => {
  const senders = {
    "script injected into the page itself": { id: ID, url: CP, origin: "https://cp.onamae.ne.jp", tab: { id: 100 }, frameId: 0 },
    "script in another group tab": { id: ID, url: "https://example.com/", origin: "https://example.com", tab: { id: 3 }, frameId: 0 },
    "web page (externally connectable would give it no id)": { url: "https://evil.example/", origin: "https://evil.example" },
    "web page claiming the panel address": { url: PANEL },
    "another extension": { id: "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", url: "chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/panel.html" },
    "another extension claiming the panel address": { id: "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", url: PANEL },
    "another page of this extension": { id: ID, url: "chrome-extension://" + ID + "/hint.html" },
    "the panel framed somewhere": { id: ID, url: PANEL, frameId: 2 },
    "the panel address with a web origin": { id: ID, url: PANEL, origin: "https://evil.example" },
    "nothing": undefined, "null": null, "empty": {},
  };
  for (const [who, sender] of Object.entries(senders)) {
    const d = ask({ sender });
    assert.equal(d.ok, false, who);
    assert.equal(d.record, undefined, who);
    assert.match(d.reason, /only the owner, from the side panel/, who);
  }
  assert.equal(ask({ panelUrl: "https://evil.example/panel.html", sender: { id: ID, url: "https://evil.example/panel.html" } }).ok, false);
  assert.equal(ask({ runtimeId: undefined }).ok, false);
});

test("A: an agent (relay) message cannot unlock - there is no such command, and no relay input reaches the unlock", async () => {
  // the extension knows no unlock command: the agent path refuses it by name
  for (const cmd of ["unlock", "unlock-host", "relock-host", "owner-unlock", "allow", "allow-host"]) {
    const d = authorize({ ...base, cmd, tab: { id: 1, groupId: PIN, url: "https://example.com/" } });
    assert.deepEqual(d, { ok: false, reason: "unknown command: " + cmd }, cmd);
  }
  // nothing an agent command carries is read as an unlock
  for (const extra of [{ unlocked: true }, { unlocked: "cp.onamae.ne.jp" }, { unlock: true }, { args: { unlock: true } }, { unlocks: "cp.onamae.ne.jp" }, { unlocks: {} }]) {
    assert.equal(authorize({ ...base, cmd: "snapshot", now: NOW, ...extra }).ok, false, JSON.stringify(extra));
  }
  const bg = await code("background.js");
  // unlockHost is called in exactly one place: the panel-only message listener, after its gate
  assert.equal([...bg.matchAll(/unlockHost\(/g)].length, 2); // the definition and that one call
  assert.equal([...bg.matchAll(/addUnlock\(/g)].length, 1);
  assert.equal([...bg.matchAll(/unlockDecision\(/g)].length, 1);
  const listener = bg.slice(bg.indexOf("chrome.runtime.onMessage.addListener("));
  const gate = listener.indexOf("if (!m || !isPanelSender(sender, chrome.runtime.id, PANEL_URL)) return false;");
  assert.ok(gate > 0 && gate < listener.indexOf('if (m.type === "unlock-host") return send(unlockHost(m, sender));'));
  assert.ok(gate < listener.indexOf('if (m.type === "relock-host")'));
  // the sender is checked a second time inside the decision, with the listener's own sender object
  assert.match(bg, /const d = unlockDecision\(\{\s*sender, runtimeId: chrome\.runtime\.id, panelUrl: PANEL_URL,/);
  // the socket handler (agent commands, chat replies) never touches it
  const socket = bg.slice(bg.indexOf("sock.onmessage"), bg.indexOf("sock.onclose"));
  assert.equal(/unlockHost|relockHost|addUnlock|dropUnlock|unlockDecision/.test(socket), false);
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.equal(/unlockHost|relockHost|addUnlock|dropUnlock|unlockDecision/.test(handle), false);
  assert.equal(/msg\.(unlock|unlocked|unlocks|noSkip)/.test(bg), false);
  // the host comes from the tab in the browser; the message supplies a tab id only
  const fn = bg.slice(bg.indexOf("async function unlockHost("), bg.indexOf("async function relockHost("));
  assert.match(fn, /const t = await resolveTarget\(\{ tabId: Number\(m\.tabId\) \}\);/);
  assert.equal(/m\.(host|url|until|tier|minutes|category)/.test(fn), false);
  // no other way in: no external messaging, no content script, session storage stays closed to pages
  for (const name of ["background.js", "unlock.js", "unlockstore.js", "chat.js", "panel.js", "page.js", "guard.js", "target.js"]) {
    const text = await code(name);
    for (const bad of ["onMessageExternal", "onConnectExternal", "setAccessLevel", "externally_connectable", "onUserScriptMessage"]) {
      assert.equal(text.includes(bad), false, name + ": " + bad);
    }
  }
  const m = JSON.parse(await src("manifest.json"));
  for (const k of ["externally_connectable", "content_scripts", "web_accessible_resources"]) assert.equal(m[k], undefined, k);
  // the relay and the CLI have no request, flag or config key for it
  for (const name of ["_server.py", "_cli.py"]) {
    const text = await pkg(name);
    for (const bad of ["unlock-host", "relock-host", "owner-unlock", "--unlock", "allow_denied", "unlock_host", "\"unlock\""]) {
      assert.equal(text.includes(bad), false, name + ": " + bad);
    }
  }
  const page = await code("page.js");
  assert.equal(/chrome\.|sendMessage|unlock/.test(page), false);
});

test("A: only a tab the owner placed in the group, on a plain https tier-1 page, while not paused", () => {
  assert.equal(ask({ tab: { ...cpTab, groupId: -1 }, group: null }).ok, false);
  assert.equal(ask({ tab: { ...cpTab, groupId: 9 }, group: { id: 9, title: "Work" } }).ok, false);
  assert.equal(ask({ pinnedGroupId: null }).ok, false);
  assert.equal(ask({ tab: null }).ok, false);
  assert.equal(ask({ tab: { ...cpTab, id: undefined } }).ok, false);
  assert.equal(ask({ tab: { ...cpTab, url: "http://cp.onamae.ne.jp/" } }).ok, false);
  assert.equal(ask({ tab: { ...cpTab, url: "https://cp.onamae.ne.jp:8443/" } }).ok, false);
  assert.equal(ask({ tab: { ...cpTab, url: undefined } }).ok, false);
  assert.match(ask({ tab: { ...cpTab, url: "https://example.com/" } }).reason, /not denied/);
  for (const paused of [true, undefined, null, "false"]) assert.equal(ask({ paused }).ok, false, String(paused));
  assert.equal(ask({ now: NaN }).ok, false);
});

test("A: per exact host - not a subdomain, not the parent, not a sibling, not another tab", () => {
  const unlocks = [rec()];
  assert.equal(unlockCovers(unlocks, 100, CP, NOW), "cp.onamae.ne.jp");
  assert.equal(unlockCovers(unlocks, 100, "https://CP.onamae.ne.jp./x", NOW), "cp.onamae.ne.jp");
  for (const u of ["https://onamae.ne.jp/", "https://a.cp.onamae.ne.jp/", "https://webmail.onamae.ne.jp/", "https://mail.google.com/", "https://example.com/"]) {
    assert.equal(unlockCovers(unlocks, 100, u, NOW), "", u);
  }
  assert.equal(unlockCovers(unlocks, 101, CP, NOW), "");
  assert.equal(unlockCovers(unlocks, undefined, CP, NOW), "");
  // and a navigation is covered only when the address is that host, on that tab
  assert.deepEqual(run("open", { targetUrl: "https://cp.onamae.ne.jp/mail" }), { ok: true, unlocked: "cp.onamae.ne.jp" });
  assert.match(run("open", { targetUrl: "https://webmail.onamae.ne.jp/" }).reason, /^webmail — the owner can allow it/);
  assert.match(run("open", { targetUrl: "https://mail.google.com/" }).reason, /^webmail — /);
  assert.equal(run("snapshot", { tab: { ...cpTab, id: 101 } }).ok, false);
});

// ================================================================== F: tier 2
test("F: tier 2 stays denied when an unlock is attempted, at every layer", () => {
  for (const url of ["https://www.mufg.jp/", "https://dashboard.stripe.com/", "https://my.1password.com/", "https://accounts.google.com/",
    "https://pay.github.com/", "https://signin.aws.amazon.com/", "https://bank.example.jp/"]) {
    const tab = { id: 100, groupId: PIN, url };
    const host = new URL(url).hostname;
    // 1. the panel's own request is refused
    const d = ask({ tab });
    assert.equal(d.ok, false, url);
    assert.match(d.reason, /^hard-denied site \(.+\): it cannot be allowed from the side panel$/, url);
    // 2. it is not offered in the panel
    assert.deepEqual(unlockable([tab], [], NOW), [], url);
    // 3. a record written anyway (any tier value) covers nothing
    for (const tier of [1, 2, undefined]) {
      const forged = [{ ...rec({ host, tier }) }];
      assert.equal(unlockCovers(forged, 100, url, NOW), "", url);
      for (const cmd of TAB_COMMANDS) {
        const a = authorize({ ...base, cmd, tab, unlocks: forged, now: NOW, targetUrl: url });
        assert.equal(a.ok, false, cmd + " " + url);
        assert.match(a.reason, /^hard-denied site/, cmd + " " + url);
      }
      // 4. and the store drops it on the next read
      assert.equal(unlockEnded(forged[0], { now: NOW, paused: false, pairedAt: 5, tab, group, pinnedGroupId: PIN }), "unreadable", url);
    }
    // 5. nor is a tier-1 tab sent there
    assert.match(run("open", { targetUrl: url }).reason, /^hard-denied site/, url);
  }
});

// ============================================================ B: time and end
const ctx = (extra = {}) => ({ now: NOW + 60_000, paused: false, pairedAt: 5, tab: cpTab, group, pinnedGroupId: PIN, ...extra });

test("B: an unlock holds for 30 minutes and not a millisecond more", () => {
  assert.equal(unlockEnded(rec(), ctx()), "");
  assert.equal(unlockEnded(rec(), ctx({ now: NOW + UNLOCK_MS - 1 })), "");
  assert.equal(unlockEnded(rec(), ctx({ now: NOW + UNLOCK_MS })), "time is up");
  assert.equal(unlockEnded(rec(), ctx({ now: NOW + UNLOCK_MS + 1 })), "time is up");
  assert.equal(unlockCovers([rec()], 100, CP, NOW + UNLOCK_MS - 1), "cp.onamae.ne.jp");
  assert.equal(unlockCovers([rec()], 100, CP, NOW + UNLOCK_MS), "");
  assert.equal(run("snapshot", { now: NOW + UNLOCK_MS - 1 }).ok, true);
  assert.deepEqual(run("snapshot", { now: NOW + UNLOCK_MS }), { ok: false, reason: "mail/account console — " + OWNER_HINT });
});

test("B: a record claiming more than 30 minutes, or with an unreadable end, covers nothing", () => {
  for (const until of [NOW + UNLOCK_MS + 1, NOW + 24 * 3600 * 1000, Infinity, NaN, undefined, null, "later", true]) {
    assert.equal(unlockCovers([rec({ until })], 100, CP, NOW), "", String(until));
    assert.equal(unlockEnded(rec({ until }), ctx({ now: NOW })), "time is up", String(until));
  }
  for (const now of [NaN, undefined, null, "now"]) {
    assert.equal(unlockCovers([rec()], 100, CP, now), "", String(now));
    assert.equal(run("snapshot", { now }).ok, false, String(now));
  }
});

test("B: it ends when the tab closes, leaves the group, on pause and on a new pairing", () => {
  assert.equal(unlockEnded(rec(), ctx({ tab: null })), "tab closed");
  assert.equal(unlockEnded(rec(), ctx({ tab: { ...cpTab, id: 101 } })), "tab closed");
  assert.equal(unlockEnded(rec(), ctx({ tab: { ...cpTab, groupId: -1 }, group: null })), "tab left the group");
  assert.equal(unlockEnded(rec(), ctx({ tab: { ...cpTab, groupId: 9 }, group: { id: 9, title: "Work" } })), "tab left the group");
  assert.equal(unlockEnded(rec(), ctx({ group: { id: PIN, title: "Renamed" } })), "tab left the group");
  assert.equal(unlockEnded(rec(), ctx({ pinnedGroupId: null })), "tab left the group");
  for (const paused of [true, undefined, null]) assert.equal(unlockEnded(rec(), ctx({ paused })), "paused", String(paused));
  assert.equal(unlockEnded(rec(), ctx({ pairedAt: 6 })), "pairing changed");
  assert.equal(unlockEnded(rec(), ctx({ pairedAt: null })), "pairing changed");
  assert.equal(unlockEnded(rec({ pairedAt: null }), ctx({ pairedAt: 6 })), "pairing changed");
  assert.equal(unlockEnded(rec({ pairedAt: null }), ctx({ pairedAt: undefined })), "");
  for (const bad of [null, undefined, "x", {}, { host: "cp.onamae.ne.jp" }, rec({ tabId: "100" }), rec({ host: "example.com" }), rec({ tier: 2 })]) {
    assert.equal(unlockEnded(bad, ctx()), "unreadable", JSON.stringify(bad));
  }
  for (const reason of ["owner", "time is up", "paused", "pairing changed", "tab closed", "tab left the group", "Chrome restarted", "unreadable"]) {
    assert.ok(RELOCK_JA[reason], reason);
  }
});

test("B: the sweep keeps what holds and reports why the rest ended", () => {
  const other = rec({ host: "mail.google.com", tabId: 200, category: "webmail" });
  const gone = rec({ host: "github.com", tabId: 300, category: "cloud or developer console" });
  const r = sweepUnlocks([rec(), other, gone], {
    now: NOW + 1, paused: false, pairedAt: 5, pinnedGroupId: PIN, groups: [group, { id: 9, title: "Work" }],
    tabs: [cpTab, { id: 200, groupId: 9, url: "https://mail.google.com/" }],
  });
  assert.deepEqual(r.kept, [rec()]);
  assert.deepEqual(r.ended, [{ rec: other, reason: "tab left the group" }, { rec: gone, reason: "tab closed" }]);
  assert.deepEqual(sweepUnlocks(undefined, {}), { kept: [], ended: [] });
  assert.deepEqual(sweepUnlocks([rec()], undefined).kept, []);
});

test("B: unlocking again replaces the record; the number kept is bounded", () => {
  const again = rec({ since: NOW + 5, until: NOW + 5 + UNLOCK_MS });
  assert.deepEqual(withUnlock([rec()], again), [again]);
  let all = [];
  for (let i = 0; i < UNLOCKS_KEEP + 5; i++) all = withUnlock(all, rec({ tabId: i }));
  assert.equal(all.length, UNLOCKS_KEEP);
});

// The store, run for real against a hand-written stand-in for the three
// chrome.* areas it reads (no browser here; see README for what is untested).
function fakeChrome({ local = {}, session = {}, tabs = [], groups = [] } = {}) {
  const area = (data) => ({
    data,
    get: async (defaults) => Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, k in data ? structuredClone(data[k]) : v])),
    set: async (obj) => { Object.assign(data, structuredClone(obj)); },
    remove: async (keys) => { for (const k of keys) delete data[k]; },
  });
  return {
    state: { tabs, groups },
    storage: { local: area(local), session: area(session) },
    tabs: { query: async function () { return this.owner.state.tabs; } },
    tabGroups: { query: async function () { return this.owner.state.groups; } },
  };
}
async function store(init) {
  const c = fakeChrome(init);
  c.tabs.owner = c;
  c.tabGroups.owner = c;
  globalThis.chrome = c;
  const mod = await import("../../../src/scitex_browser/bridge/extension/unlockstore.js");
  return { c, ...mod };
}
const liveRec = () => rec({ since: Date.now(), until: Date.now() + UNLOCK_MS });

test("B (store): kept in session storage only; each trigger ends it on the next read", async () => {
  const s = await store({ local: { paused: false, pairedAt: 5 }, tabs: [cpTab], groups: [group] });
  const r0 = liveRec();
  await s.addUnlock(r0);
  assert.deepEqual(s.c.storage.session.data.unlocks, [r0]);
  assert.deepEqual(Object.keys(s.c.storage.local.data).sort(), ["pairedAt", "paused"]); // nothing persistent written
  assert.deepEqual(await s.liveUnlocks(), { unlocks: [r0], ended: [] });

  // tab leaves the group
  s.c.state.tabs = [{ ...cpTab, groupId: -1 }];
  assert.deepEqual(await s.liveUnlocks(), { unlocks: [], ended: [{ rec: r0, reason: "tab left the group" }] });
  assert.deepEqual(s.c.storage.session.data.unlocks, []);
  // it does not come back when the tab returns
  s.c.state.tabs = [cpTab];
  assert.deepEqual(await s.liveUnlocks(), { unlocks: [], ended: [] });

  // tab closed
  await s.addUnlock(r0);
  s.c.state.tabs = [];
  assert.equal((await s.liveUnlocks()).ended[0].reason, "tab closed");
  s.c.state.tabs = [cpTab];

  // pause
  await s.addUnlock(r0);
  s.c.storage.local.data.paused = true;
  assert.equal((await s.liveUnlocks()).ended[0].reason, "paused");
  s.c.storage.local.data.paused = false;
  assert.deepEqual((await s.liveUnlocks()).unlocks, []); // resuming does not bring it back

  // new pairing
  await s.addUnlock(r0);
  s.c.storage.local.data.pairedAt = 6;
  assert.equal((await s.liveUnlocks()).ended[0].reason, "pairing changed");
  s.c.storage.local.data.pairedAt = 5;

  // time
  const old = rec({ since: Date.now() - UNLOCK_MS - 1, until: Date.now() - 1 });
  await s.addUnlock(old);
  assert.deepEqual(await s.liveUnlocks(), { unlocks: [], ended: [{ rec: old, reason: "time is up" }] });

  // his stop button
  await s.addUnlock(r0);
  assert.deepEqual(await s.dropUnlock("cp.onamae.ne.jp", 101), []);
  assert.deepEqual(await s.dropUnlock("cp.onamae.ne.jp", 100), [r0]);
  assert.deepEqual((await s.liveUnlocks()).unlocks, []);

  // forced end (pause event, pairing event, Chrome start)
  await s.addUnlock(r0);
  assert.deepEqual(await s.liveUnlocks("Chrome restarted"), { unlocks: [], ended: [{ rec: r0, reason: "Chrome restarted" }] });

  // Chrome restart = empty session storage = no unlock
  s.c.storage.session.data = {};
  s.c.storage.session.get = async (defaults) => ({ ...defaults });
  assert.deepEqual(await s.liveUnlocks(), { unlocks: [], ended: [] });
});

test("B (store): audit lines that could not be sent wait in session storage and are handed out once", async () => {
  const s = await store({});
  s.c.storage.session.data = {};
  await s.auditKeep({ cmd: "owner-unlock", host: "cp.onamae.ne.jp" });
  await s.auditKeep({ cmd: "owner-relock", host: "cp.onamae.ne.jp" });
  assert.deepEqual((await s.auditTake()).map((r) => r.cmd), ["owner-unlock", "owner-relock"]);
  assert.deepEqual(await s.auditTake(), []);
});

test("B: nothing about an unlock is written to lasting storage, and every end has a trigger in the worker", async () => {
  for (const name of ["background.js", "unlock.js", "unlockstore.js", "chat.js", "panel.js"]) {
    const text = await code(name);
    assert.equal(/storage\.local\.set\(\{[^}]*unlock/.test(text), false, name);
    assert.equal(/storage\.(sync|managed)|localStorage|indexedDB/.test(text), false, name);
  }
  const st = await code("unlockstore.js");
  assert.equal([...st.matchAll(/storage\.session\.set\(\{ unlocks \}\)/g)].length, 3);
  assert.equal(/storage\.local\.(set|remove)/.test(st), false);
  const bg = await code("background.js");
  assert.match(bg, /relock\("paused"\);/); // pause
  assert.match(bg, /if \(area === "local" && \(changes\.pairSecret \|\| changes\.pairedAt\)\) relock\("pairing changed"\);/);
  assert.match(bg, /await chrome\.storage\.local\.set\(\{ pairSecret: secret, pairedAt: Date\.now\(\) \}\);/);
  assert.match(bg, /chrome\.tabs\.onRemoved\.addListener\(\(\) => \{\s*relock\(\);/); // tab closed
  assert.match(bg, /if \(info\.groupId != null\) relock\(\);/); // tab left the group
  assert.match(bg, /chrome\.runtime\.onStartup\.addListener\(\(\) => \{\s*relock\("Chrome restarted"\);/);
  assert.match(bg, /if \(a\.name !== "reconnect"\) return;\s*connect\(false\);\s*relock\(\);/); // the clock, twice a minute
  // and every command reads the records fresh, twice: on arrival and immediately before acting
  const check = bg.slice(bg.indexOf("async function check("), bg.indexOf("const SIGN_IN"));
  assert.match(check, /const unlocks = await unlocksNow\(\);[\s\S]*unlocks, now: Date\.now\(\),/);
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.equal([...handle.matchAll(/\bt = await check\(msg, args\)/g)].length, 2);
});

test("B: audit line on unlock and on relock; list and status report it", async () => {
  const u = unlockAudit("unlock", rec(), "", NOW);
  assert.deepEqual(u, {
    ts: new Date(NOW).toISOString(), cmd: "owner-unlock", ok: true, by: "owner (side panel)", host: "cp.onamae.ne.jp",
    category: "mail/account console", tabId: 100, until: new Date(NOW + UNLOCK_MS).toISOString(),
  });
  const r = unlockAudit("relock", rec(), "tab closed", NOW + 5);
  assert.equal(r.cmd, "owner-relock");
  assert.equal(r.reason, "tab closed");
  assert.equal(r.host, "cp.onamae.ne.jp");
  // a command that ran on an unlocked host says so in its own audit line
  assert.equal(auditRecord("click", { selector: "#save" }, { ok: true, unlocked: "cp.onamae.ne.jp", confirmed: "asked" }, CP).unlocked, "cp.onamae.ne.jp");
  assert.equal(auditRecord("click", { selector: "#save" }, { ok: true }, "https://example.com/").unlocked, undefined);
  const bg = await code("background.js");
  const announce = bg.slice(bg.indexOf("async function announce("), bg.indexOf("async function unlocksNow("));
  assert.match(announce, /await ownerAudit\(unlockAudit\(event, rec, reason, Date\.now\(\)\)\);/);
  assert.match(bg, /await addUnlock\(d\.record\);\s*await announce\("unlock", d\.record, ""\);/);
  assert.match(bg, /for \(const e of r\.ended\) await announce\("relock", e\.rec, e\.reason\);/);
  assert.match(bg, /await announce\("relock", rec, "owner"\);/);
  assert.match(bg, /if \(linkOpen\(\)\) ws\.send\(JSON\.stringify\(\{ type: "audit", audit: rec \}\)\);\s*else await auditKeep\(rec\);/);
  assert.match(bg, /for \(const rec of await auditTake\(\)\) sock\.send\(JSON\.stringify\(\{ type: "audit", audit: rec \}\)\);/);
  // list
  assert.match(bg, /unlocked: t\.unlocks\.map\(\(r\) => \(\{ host: r\.host, tabId: r\.tabId, until: r\.until \}\)\),/);
  // status: the relay receives the tab, host and end
  assert.match(bg, /ws\.send\(JSON\.stringify\(\{ type: "unlocks", unlocks: unlocks\.map\(\(r\) => \(\{ host: r\.host, until: r\.until, tabId: r\.tabId \}\)\) \}\)\);/);
});

// ============================================================ C: secret fields
test("C: on an unlocked host secret fields are exactly as secret as anywhere", async () => {
  for (const f of [{ type: "password" }, { type: "text", autocomplete: "one-time-code" }, { type: "text", name: "otp" },
    { type: "text", name: "card_number" }, { type: "text", label: "セキュリティコード" }, { type: "text", autocomplete: "cc-number" }]) {
    assert.notEqual(sensitiveField(f), "", JSON.stringify(f));
  }
  // the rules take no host and no unlock: there is nothing to relax
  assert.equal(sensitiveField.length, 1);
  for (const name of ["page.js"]) assert.equal(/unlock/i.test(await code(name)), false, name);
  assert.equal(JSON.stringify(FIELD_RULES).includes("unlock"), false);
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  // the refusal to fill a secret field and the sign-in refusals come before anything reads `unlocked`
  const firstUnlocked = handle.indexOf("const unlocked = t.decision.unlocked");
  assert.ok(firstUnlocked > 0);
  for (const guard of ['if (cmd === "click" && !element.isToggle && (signInPage || element.signIn)) {', "const secret = element.secret || sensitiveField(element.field);",
    'if (secret) return { ok: false, error: "denied: credential, one-time-code and payment fields are never written by agents']) {
    const at = handle.indexOf(guard);
    assert.ok(at > 0 && at < firstUnlocked, guard);
  }
  // snapshot and the page actions get the same rules, whatever the host
  assert.match(handle, /inject\(tab\.id, pageAct, \["snapshot", "", Number\(args\.maxText\) \|\| 20000, FIELD_RULES\]\)/);
  assert.match(handle, /const pageArgs = \[action, String\(args\.selector \|\| ""\), String\(args\.value \?\? ""\), FIELD_RULES, tab\.url\]/);
  assert.match(handle, /editWithFormHold\(tab, \{ func: pageAct, args: pageArgs \}/);
  assert.match(handle, /inject\(tab\.id, pageAct, pageArgs\)/);
  const page = await src("page.js");
  assert.match(page, /if \(secretWhy\(el\)\) o\.value = "\[HIDDEN\]";/);
  assert.match(page, /if \(action === "click"\) \{\s*if \(signIn\(\) \|\| pageContext\(\)\.loginUrl\)/);
  assert.match(page, /if \(why\) return refuse\(why\);/);
});

// ================================================= D: asked every time, no snooze
const button = { label: "次へ", kind: "button", isLink: false, isField: false, submits: false };
const link = { label: "迷惑メール設定", kind: "link", isLink: true, href: "https://cp.onamae.ne.jp/mail/spam" };

test("D: on an unlocked host his unlock is the grant; irreversible steps are still asked one by one", () => {
  const u = "cp.onamae.ne.jp";
  // ordinary typing and clicking: not asked, exactly as on an ordinary site (operator 2026-12-22)
  assert.equal(confirmReason({ cmd: "fill", element: { isField: true, label: "差出人" }, unlocked: u }), "");
  assert.equal(confirmReason({ cmd: "click", element: button, unlocked: u }), "");
  assert.equal(confirmReason({ cmd: "click", element: { label: "repo", kind: "checkbox", isLink: false }, unlocked: u }), "");
  assert.equal(confirmReason({ cmd: "click", element: link, unlocked: u }), "");
  // still asked there, each time: unknown element, POST submit, action labels, money links and pages, dialog buttons
  assert.notEqual(confirmReason({ cmd: "click", element: undefined, unlocked: u }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: { ...button, label: "x", submits: true, formMethod: "post" }, unlocked: u }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: { ...button, label: "Generate token", submits: true, formMethod: "post" }, unlocked: u }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: { ...button, label: "送信" }, unlocked: u }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: { ...button, label: "続ける", inDialog: true }, unlocked: u }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: { ...link, href: "https://cp.onamae.ne.jp/mail/delete?id=3" }, unlocked: u }), "");
  assert.notEqual(confirmReason({ cmd: "open", targetUrl: "https://cp.onamae.ne.jp/account/cancel", unlocked: u }), "");
});

test("TIER 1: a domain-management host is refused for every command until the owner unlocks it, and only that host", () => {
  const host = "navi.onamae.com";
  const tab = { id: 100, groupId: PIN, url: "https://navi.onamae.com/domain/setting" };
  assert.deepEqual(hostDenial(host), { host, category: "domain management", tier: 1 });
  assert.equal(CATEGORY_JA["domain management"], "ドメイン・DNS管理");
  for (const cmd of TAB_COMMANDS) {
    const d = authorize({ ...base, cmd, tab, unlocks: [], now: NOW, targetUrl: "https://navi.onamae.com/domain" });
    assert.equal(d.ok, false, cmd);
    assert.equal(d.reason.includes("domain management"), true, d.reason);
  }
  // his unlock of that exact host and tab lifts it; an unlock of another host, another tab, or an expired one does not
  const mine = rec({ host, category: "domain management" });
  for (const cmd of TAB_COMMANDS) {
    assert.equal(authorize({ ...base, cmd, tab, unlocks: [mine], now: NOW + 1000, targetUrl: "https://navi.onamae.com/domain" }).ok, true, cmd);
  }
  for (const other of [rec(), rec({ host, category: "domain management", tabId: 101 }), rec({ host, category: "domain management", until: NOW + 500 }),
    rec({ host: "onamae.com", category: "domain management" })]) {
    assert.equal(authorize({ ...base, cmd: "click", tab, unlocks: [other], now: NOW + 1000 }).ok, false, JSON.stringify(other));
  }
  // and once unlocked, ordinary steps run; a submit is still asked
  assert.equal(confirmReason({ cmd: "fill", element: { isField: true, label: "ネームサーバー1" }, unlocked: host }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: { label: "設定する", kind: "button", isLink: false }, unlocked: host }), "");
});

test("D: on an unlocked host every question that is asked is asked one by one, and a yes is void if anything changed", async () => {
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.match(handle, /if \(confirmReason\(\{ cmd, targetUrl: args\.url, element, unlocked, noAsk \}\)\) \{\s*const text = unlocked && cmd !== "open"/);
  assert.match(handle, /const wait = await queued\(msg, approved, t\.tab, text, unlocked \? "unlocked" : "plain", \[/);
  // what he was shown is part of the item's fingerprint: the form's fields and, for a fill, the value
  assert.match(handle, /unlocked && element \? element\.formFields : null, cmd === "fill" \? String\(args\.value \?\? ""\) : null,/);
  // two buttons, nothing else
  const panelJs = await code("panel.js");
  assert.equal([...panelJs.matchAll(/for \(const \[label, cls, approve\] of \[\["はい", "yes", true\], \["いいえ", "", false\]\]\) \{/g)].length, 2);
  // the unlock state the question was decided under must still hold when the command acts
  assert.match(handle, /if \(\(t\.decision\.unlocked \|\| ""\) !== unlocked\) return \{ ok: false, error: "denied: the page changed/);
  // a yes is void if the fields he was shown have changed
  assert.match(handle, /\(!unlocked \|\| JSON\.stringify\(now\.formFields\) === JSON\.stringify\(element\.formFields\)\)/);
});

// ============================================== E: the question shows the change
test("E: a fill is asked with the field's label and the value", () => {
  const q = unlockedQuestion({
    cmd: "fill", agent: "kkj", host: "cp.onamae.ne.jp", value: "info@example.co.jp", selector: "#wl",
    element: { label: "許可する差出人", kind: "field", isField: true, field: { type: "text", name: "whitelist", id: "wl" }, secret: "" },
  });
  assert.equal(q, "kkj: [cp.onamae.ne.jp] 入力欄「許可する差出人」に次を入力してよいですか？\n「info@example.co.jp」");
  // no label: the field's name, then the selector
  assert.match(unlockedQuestion({ cmd: "fill", agent: "a", host: "h", value: "v", selector: "#wl", element: { field: { name: "whitelist" } } }), /入力欄「whitelist」/);
  assert.match(unlockedQuestion({ cmd: "fill", agent: "a", host: "h", value: "v", selector: "#wl", element: {} }), /入力欄「#wl」/);
  // a long value is shown cut, with its full length
  const long = unlockedQuestion({ cmd: "fill", agent: "a", host: "h", value: "x".repeat(900), element: { label: "本文", field: { type: "text", name: "body" } } });
  // a field that cannot be described is treated as secret: its value is not shown
  assert.ok(unlockedQuestion({ cmd: "fill", agent: "a", host: "h", value: "v", element: { label: "本文" } }).endsWith("「[HIDDEN]」"));
  assert.ok(long.includes("x".repeat(500) + "…（全900文字）"));
  assert.equal(long.includes("x".repeat(501)), false);
});

test("E: a click is asked with the control's label and the form's visible fields and values", () => {
  const element = {
    label: "設定を保存", kind: "button", submits: true, formMethod: "post",
    formFields: [
      { label: "許可する差出人", value: "info@example.co.jp", field: { type: "text", name: "whitelist" }, secret: "" },
      { label: "迷惑メールフィルタ", value: "オン", field: { type: "checkbox", name: "filter" }, secret: "" },
      { label: "", value: "強", field: { type: "text", name: "level" }, secret: "" },
    ],
  };
  const q = unlockedQuestion({ cmd: "click", agent: "kkj", host: "cp.onamae.ne.jp", element, selector: "text=設定を保存" });
  assert.equal(q, [
    "kkj: [cp.onamae.ne.jp] ボタン「設定を保存」を押してよいですか？",
    "送信される内容:",
    "・許可する差出人: info@example.co.jp",
    "・迷惑メールフィルタ: オン",
    "・level: 強",
  ].join("\n"));
  // nothing to send: the control alone
  assert.equal(unlockedQuestion({ cmd: "click", agent: "kkj", host: "h", element: { label: "次へ", kind: "button", formFields: [] } }), "kkj: [h] ボタン「次へ」を押してよいですか？");
  // many fields: the first 30 and how many more
  const many = unlockedQuestion({ cmd: "click", agent: "a", host: "h", element: { label: "保存", formFields: Array.from({ length: 34 }, (_, i) => ({ label: "f" + i, value: "v" + i, field: { type: "text", name: "f" + i } })) } });
  assert.ok(many.includes("・f29: v29") && !many.includes("・f30:") && many.endsWith("…ほか 4 項目"));
});

test("E + C: a secret field's value never appears in the question, whatever the page script reported", () => {
  const leak = "hunter2-LEAK";
  const q = unlockedQuestion({
    cmd: "click", agent: "kkj", host: "h",
    element: { label: "保存", formFields: [
      { label: "パスワード", value: leak, field: { type: "password", name: "pw" }, secret: "" }, // page script failed to mask
      { label: "確認コード", value: leak, field: { type: "text", name: "c" }, secret: "" },
      { label: "メモ", value: leak, field: { type: "text", name: "memo" }, secret: "field named like a secret" },
      { label: "カード番号", value: leak, field: { type: "text", autocomplete: "cc-number" } },
      { label: "x", value: leak }, // no field description at all: cannot tell, so hidden
      null,
      { label: "差出人", value: "ok@example.jp", field: { type: "text", name: "from" }, secret: "" },
    ] },
  });
  assert.equal(q.includes(leak), false);
  assert.equal([...q.matchAll(/\[HIDDEN\]/g)].length, 6);
  assert.ok(q.includes("・差出人: ok@example.jp"));
  const f = unlockedQuestion({ cmd: "fill", agent: "a", host: "h", value: leak, element: { label: "パスワード", field: { type: "password" } } });
  assert.equal(f.includes(leak), false);
  assert.ok(f.includes("[HIDDEN]"));
});

test("E: the page script reports the visible fields of the control's form, secrets masked in the page", async () => {
  const page = await src("page.js");
  const describe = page.slice(page.indexOf('if (action === "describe")'), page.indexOf("// Signing in is the operator's"));
  assert.match(describe, /let scope = form;/);
  assert.match(describe, /if \(\["submit", "button", "image", "reset", "hidden", "file"\]\.includes\(ft\) \|\| !shown\(f\)\) continue;/);
  assert.match(describe, /const why = secretWhy\(f\);/);
  assert.match(describe, /value: why \|\| onSignIn \? "\[HIDDEN\]" : /);
  assert.match(describe, /field: fieldInfo\(f\), secret: why,/);
  assert.match(describe, /secret: inputControl \? secretWhy\(el\) : "", formFields,/);
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.match(handle, /const text = unlocked && cmd !== "open"\s*\? unlockedQuestion\(\{ cmd, agent, host: unlocked, element, value: args\.value, selector: args\.selector \}\)/);
});

// ==================================================================== H: panel
test("H: the panel's words, and what it offers", async () => {
  const panelJs = await src("panel.js");
  assert.ok(panelJs.includes('"このサイトをエージェントに操作させる（30分）"'));
  assert.ok(panelJs.includes('"操作を許可中: " + u.host + "（残り " + left(u) + " 分）"'));
  assert.ok(panelJs.includes('el("button", "", "やめる")'));
  assert.match(panelJs, /send\(\{ type: "unlock-host", tabId: u\.tabId \}\)/); // a tab id, never a host of its choosing
  assert.match(panelJs, /send\(\{ type: "relock-host", host: u\.host, tabId: u\.tabId \}\)/);
  for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML"]) assert.equal(panelJs.includes(bad), false, bad);
  assert.match(await src("panel.html"), /<div id="unlock" hidden><\/div>/);
  // offered: tier-1 tabs in the group that are not unlocked; never tier 2, never an ordinary site
  const tabs = [cpTab, { id: 2, groupId: PIN, url: "https://www.mufg.jp/" }, { id: 3, groupId: PIN, url: "https://example.com/" },
    { id: 4, groupId: PIN, url: "https://mail.google.com/mail/u/0/" }, { id: 5, groupId: PIN, url: "http://cp.onamae.ne.jp/" }, { id: 6 }, null];
  assert.deepEqual(unlockable(tabs, [], NOW), [
    { tabId: 100, host: "cp.onamae.ne.jp", category: "mail/account console" }, { tabId: 4, host: "mail.google.com", category: "webmail" },
  ]);
  assert.deepEqual(unlockable(tabs, [rec()], NOW + 1), [{ tabId: 4, host: "mail.google.com", category: "webmail" }]);
  assert.deepEqual(unlockable(undefined, undefined, NOW), []);
  // the chat tells him where the button is, once per tab
  const chat = await code("chat.js");
  assert.ok(chat.includes("は、上の「このサイトをエージェントに操作させる（30分）」を押すまでエージェントが操作しません"));
});

test("F: entra.microsoft.com (identity administration) is tier 2 - denied, and not unlockable by the panel gesture", () => {
  for (const url of ["https://entra.microsoft.com/", "https://entra.microsoft.com/#view/Microsoft_AAD_IAM", "https://portal.entra.microsoft.com/"]) {
    assert.deepEqual({ category: urlDenial(url).category, tier: urlDenial(url).tier }, { category: "sign-in provider", tier: 2 }, url);
    const tab = { id: 100, groupId: PIN, url };
    for (const cmd of TAB_COMMANDS) {
      assert.deepEqual(authorize({ ...base, cmd, tab, targetUrl: url, now: NOW }), { ok: false, reason: "hard-denied site (sign-in provider): agents never operate it" }, cmd);
    }
    const d = ask({ tab }); // the owner's own panel gesture
    assert.deepEqual(d, { ok: false, reason: "hard-denied site (sign-in provider): it cannot be allowed from the side panel" });
    assert.deepEqual(unlockable([tab], [], NOW), []);
    const forged = [rec({ host: new URL(url).hostname })];
    assert.equal(unlockCovers(forged, 100, url, NOW), "");
    assert.equal(authorize({ ...base, cmd: "snapshot", tab, unlocks: forged, now: NOW }).ok, false);
  }
  // the two that stay tier 1
  for (const h of ["github.com", "portal.azure.com"]) assert.equal(hostDenial(h).tier, 1, h);
});
