import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  GROUP_TITLE, groupDecision, READ_COMMANDS, WRITE_COMMANDS, BROAD_ORIGIN, FIELD_RULES, ACT_CHOICES,
  accessGranted, webUrl, resolvePinnedGroup, tabInAgentGroup, soleTab, actDeadline, actExpired,
  isLoginUrl, siteHost, signedOutLine, isMoneyUrl, confirmReason, sensitiveField, authorize,
  isPanelSender, cleanChatText, CHAT_MAX, auditRecord, panelTitle, LINK,
  UNLOCK_MS, PANEL_GESTURE_TIERS, OWNER_HINT, denialReason, unlockCovers,
} from "../../../src/scitex_browser/bridge/extension/guard.js";
import {
  deniedCategory, deniedHostCategory, CATEGORY_JA, DENY_SUFFIXES, TIER1_CATEGORIES, hostDenial, urlDenial,
} from "../../../src/scitex_browser/bridge/extension/denylist.js";
import {
  unlockDecision, unlockEnded, sweepUnlocks, withUnlock, unlockable, unlockAudit, unlockedQuestion, RELOCK_JA, UNLOCKS_KEEP,
} from "../../../src/scitex_browser/bridge/extension/unlock.js";

const PIN = 7;
const agentGroup = { id: PIN, title: GROUP_TITLE };
const agentTab = { id: 100, groupId: PIN, url: "https://www.example.com/top" };
const base = { allowWrite: false, paused: false, expired: false, access: true, pinnedGroupId: PIN };
const inGroup = { ...base, tab: agentTab, group: agentGroup };
const TAB_COMMANDS = ["open", "snapshot", "wait", "click", "fill"];
const ALL = "../../../src/scitex_browser/bridge/";
// The service worker is background.js and the modules split out of it
// (link.js, owner.js, queue.js): read as one text wherever a test reads background.js.
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(ALL + "extension/" + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const pkg = (name) => readFile(new URL(ALL + name, import.meta.url), "utf8");
const JS = ["background.js", "chat.js", "target.js", "panel.js", "page.js", "guard.js", "denylist.js", "config.js", "unlock.js", "unlockstore.js", "attention.js", "composer.js", "voice.js", "mic.js", "panelscope.js", "purchase.js", "purchasestore.js", "orderpage.js", "images.js", "attach.js", "approvals.js", "approvalstore.js", "steps.js", "noask.js", "noaskstore.js", "files.js", "carry.js", "whatsnew.js", "group.js"];
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");
const run = (cmd, extra = {}) => authorize({ ...inGroup, cmd, allowWrite: true, targetUrl: "https://www.example.com/domain", ...extra });

// ================================================================= the group
test("pin: exactly one group with the exact title", () => {
  assert.equal(resolvePinnedGroup([{ id: 3, title: "Work" }, agentGroup]), PIN);
});

test("pin: none, or two groups with the title, pins nothing (fail closed)", () => {
  assert.equal(resolvePinnedGroup([]), null);
  assert.equal(resolvePinnedGroup(undefined), null);
  assert.equal(resolvePinnedGroup([{ id: 3, title: "Work" }]), null);
  assert.equal(resolvePinnedGroup([agentGroup, { id: 9, title: GROUP_TITLE }]), null);
  assert.equal(resolvePinnedGroup([{ id: -1, title: GROUP_TITLE }]), null);
});

test("pin: near-miss titles do not count", () => {
  for (const title of ["scitex agents", "SciTeX Agents ", " SciTeX Agents", "SciTeX Agents 2", "", undefined]) {
    assert.equal(resolvePinnedGroup([{ id: 5, title }]), null, JSON.stringify(title));
  }
});

test("RULING 1: a tab the operator put in the group may be read, navigated, clicked and filled", () => {
  for (const cmd of TAB_COMMANDS) assert.deepEqual(run(cmd), { ok: true }, cmd);
  assert.deepEqual(authorize({ ...base, cmd: "list" }), { ok: true });
  // any https site: there is no site list
  for (const url of ["https://example.com/", "https://www.kkj.go.jp/s/", "https://sub.a.example.co.jp/x?y=1"]) {
    assert.deepEqual(run("snapshot", { tab: { ...agentTab, url } }), { ok: true }, url);
    assert.deepEqual(run("open", { targetUrl: url }), { ok: true }, url);
  }
});

test("RULING 1: there is no site list left in the extension", async () => {
  for (const name of JS.concat(["panel.html"])) {
    const text = await src(name);
    for (const gone of ["allowedHosts", "hostsFromPatterns", "hostAllowed", "parseSite", "siteAdd", "SAFE_FIELDS", "許可サイト"]) {
      assert.equal(text.includes(gone), false, name + ": " + gone);
    }
  }
});

test("tab in the pinned group is in scope; an ungrouped or other-group tab is not", () => {
  assert.equal(tabInAgentGroup(agentTab, agentGroup, PIN), true);
  assert.equal(tabInAgentGroup({ ...agentTab, groupId: -1 }, null, PIN), false);
  const other = { ...agentTab, groupId: 9 };
  assert.equal(tabInAgentGroup(other, { id: 9, title: "Work" }, PIN), false);
  assert.equal(tabInAgentGroup(other, agentGroup, PIN), false);
  assert.equal(tabInAgentGroup(other, { id: 9, title: GROUP_TITLE }, PIN), false);
});

test("scope cannot be confirmed without a pin, a group or a well-formed tab", () => {
  assert.equal(tabInAgentGroup(agentTab, agentGroup, null), false);
  assert.equal(tabInAgentGroup(agentTab, null, PIN), false);
  assert.equal(tabInAgentGroup(agentTab, { id: PIN, title: "renamed" }, PIN), false);
  assert.equal(tabInAgentGroup(null, agentGroup, PIN), false);
  assert.equal(tabInAgentGroup({ id: 1 }, agentGroup, PIN), false);
  assert.equal(tabInAgentGroup({ id: 1, groupId: "7" }, agentGroup, PIN), false);
});

test("LEAVE ends access: every tab command is refused the moment the tab is outside the group", () => {
  const outside = { id: 200, groupId: -1, url: "https://www.example.com/top", active: true, highlighted: true };
  for (const cmd of TAB_COMMANDS) {
    assert.equal(run(cmd, { tab: outside, group: null }).ok, false, cmd);
    assert.equal(run(cmd, { tab: { ...agentTab, groupId: 9 }, group: { id: 9, title: "Work" } }).ok, false, cmd);
    assert.equal(run(cmd, { group: { id: PIN, title: "renamed" } }).ok, false, cmd + " (group renamed)");
    assert.equal(run(cmd, { tab: null }).ok, false, cmd + " (no tab)");
  }
});

test("membership claimed by the agent is ignored: authorize has no such input", () => {
  const outside = { id: 200, groupId: -1, url: "https://www.example.com/top" };
  const d = authorize({ ...base, cmd: "snapshot", tab: outside, group: null, inGroup: true, groupId: PIN, groupTitle: GROUP_TITLE });
  assert.equal(d.ok, false);
});

test("no pinned group: everything is refused, including list", () => {
  for (const cmd of ["list", ...TAB_COMMANDS]) {
    assert.equal(run(cmd, { pinnedGroupId: null }).ok, false, cmd);
  }
});

test("no default tab unless the group holds exactly one", () => {
  assert.equal(soleTab([agentTab]), agentTab);
  assert.equal(soleTab([agentTab, { ...agentTab, id: 101 }]), null);
  assert.equal(soleTab([]), null);
  assert.equal(soleTab(undefined), null);
});

test("the handler re-checks on fresh browser data immediately before it acts", async () => {
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.equal([...handle.matchAll(/await check\(msg, args\)/g)].length, 2);
  assert.equal([...handle.matchAll(/if \(!t\.decision\.ok\) return/g)].length, 2);
  // the second check sits after the question and before the first action
  assert.ok(handle.lastIndexOf("await check(msg, args)") > handle.lastIndexOf("await queued("));
  assert.equal(handle.includes("askOperator"), false);
  assert.ok(handle.lastIndexOf("await check(msg, args)") < handle.indexOf("switch (cmd)"));
  // there is one decision function and one place that calls it
  assert.equal([...bg.matchAll(/authorize\(/g)].length, 1);
  // the target is read from the browser: tab by id, group by the tab's groupId
  const target = await code("target.js");
  assert.match(target, /chrome\.tabGroups\.get\(tab\.groupId\)/);
  assert.match(target, /resolvePinnedGroup\(await chrome\.tabGroups\.query\(\{\}\)\)/);
});

test("ONE NEW TAB: group.js alone makes the missing group, with one tab of its own", async () => {
  const g = await code("group.js");
  assert.deepEqual([...g.matchAll(/chrome\.(\w+)\.(\w+)\(([^)]*)\)/g)].map((m) => [m[1] + "." + m[2], m[3]]), [
    ["tabGroups.query", "{}"], ["tabs.create", "{ url: ask.targetUrl, active: false }"],
    ["tabs.group", "{ tabIds: [tab.id] }"], ["tabGroups.update", "id, { title: GROUP_TITLE }"],
  ]);
  assert.ok(g.indexOf("groupDecision(") < g.indexOf("chrome.tabs.create("));
  assert.equal([...(await code("background.js")).matchAll(/openOwnGroup\(/g)].length, 1);
});

test("groupDecision: only open, only a plain page, only when no group has the title, never while paused", () => {
  const ok = { cmd: "open", paused: false, expired: false, access: true, groups: [{ id: 3, title: "Work" }], targetUrl: "https://www.example.com/" };
  assert.deepEqual(groupDecision(ok), { ok: true });
  for (const bad of [
    { cmd: "click" }, { cmd: "snapshot" }, { cmd: "list" }, { paused: true }, { paused: undefined }, { expired: true }, { access: false },
    { groups: [agentGroup] }, { groups: [agentGroup, { id: 9, title: GROUP_TITLE }] }, { groups: undefined },
    { targetUrl: "http://www.example.com/" }, { targetUrl: "chrome://settings" }, { targetUrl: "https://accounts.google.com/" }, { targetUrl: undefined },
  ]) assert.equal(groupDecision({ ...ok, ...bad }).ok, false, JSON.stringify(bad));
});

test("AGENTS CANNOT TOUCH HIS TABS: no other source creates, moves or groups a tab, a group or a window", async () => {
  for (const name of JS) {
    const text = await code(name);
    for (const api of ["chrome.tabs.create", "chrome.tabs.group", "chrome.tabs.ungroup", "chrome.tabs.move",
      "chrome.tabs.remove", "chrome.tabs.duplicate", "chrome.tabGroups.move", "chrome.windows", "window.open",
      "chrome.debugger", "chrome.cookies", "chrome.history", "chrome.downloads", "chrome.webRequest",
      "chrome.management", "connectNative", "sendNativeMessage", "captureVisibleTab", "active: true",
      "eval(", "chrome.sidePanel.open", "chrome.notifications"]) {
      // attention.js alone raises the button-less notification for a pending question, and alone answers
      // the owner's own click (toolbar icon, notification) by showing him the agent group tab with the
      // panel. What it may do with these four is pinned in attention.test.mjs.
      if (name === "group.js" && ["chrome.tabs.create", "chrome.tabs.group"].includes(api)) continue; // pinned above
      if (name === "attention.js" && ["chrome.sidePanel.open", "chrome.notifications", "chrome.windows", "active: true"].includes(api)) continue;
      assert.equal(text.includes(api), false, name + ": " + api);
    }
    // tabGroups.update is used for the colour indicator only: never title, never collapsed
    for (const m of text.matchAll(/chrome\.tabGroups\.update\(([^)]*)\)/g)) {
      if (name === "group.js") continue; // the title of the group it just made
      assert.match(m[1], /^\s*\w+(\.\w+)?,\s*\{\s*color\s*\}\s*$/, m[0]);
    }
    // tabs.update only navigates the already-authorized tab
    for (const m of text.matchAll(/chrome\.tabs\.update\(([^)]*)\)/g)) {
      assert.equal(m[1].trim(), name === "attention.js" ? "f.target.id, { active: true }" : "tab.id, { url: args.url }", m[0]);
    }
  }
});

test("AGENTS CANNOT ADD TABS: there is no such command", () => {
  assert.deepEqual(READ_COMMANDS, ["list", "open", "snapshot", "wait"]);
  assert.deepEqual(WRITE_COMMANDS, ["click", "fill"]);
  for (const cmd of ["newtab", "create", "group", "move", "addtab", "ungroup", "close", "activate", "screenshot", "eval", "cookies", "", undefined]) {
    const d = run(cmd);
    assert.equal(d.ok, false, String(cmd));
    assert.match(d.reason, /unknown command/);
  }
});

// ================================================================ pause, timer
test("PAUSE ends access: everything is refused; an unknown pause state counts as paused", () => {
  for (const paused of [true, undefined, null, "false", 0]) {
    for (const cmd of ["list", ...TAB_COMMANDS]) {
      const d = run(cmd, { paused });
      assert.equal(d.ok, false, cmd + " paused=" + String(paused));
      assert.match(d.reason, /paused/);
    }
  }
});

test("PAUSE stops in-flight actions and cancels everything waiting for his yes", async () => {
  const bg = await code("background.js");
  const m = /if \(changes\.paused\.newValue !== false\) \{([\s\S]*?)\}/.exec(bg);
  assert.ok(m);
  for (const part of ["killGen++;", "armReload(null);", "denyAllConfirms();"]) assert.ok(m[1].includes(part), part);
  assert.match(bg, /if \(stopped\(\) && result\.ok\) result = \{ ok: false/);
});

test("write commands need the per-run flag, and exactly true", () => {
  for (const cmd of WRITE_COMMANDS) {
    for (const allowWrite of [false, undefined, 1, "true"]) {
      assert.match(run(cmd, { allowWrite }).reason, /--allow-write/, cmd);
    }
  }
});

test("RULING 6: the optional timer is stricter, never looser", () => {
  const T0 = 1_700_000_000_000;
  assert.deepEqual(Object.keys(ACT_CHOICES), ["15m", "60m"]);
  assert.equal(actDeadline("15m", T0), T0 + 15 * 60000);
  assert.equal(actDeadline("60m", T0), T0 + 60 * 60000);
  for (const bad of ["forever", "0", "", undefined, "constructor", "999m"]) assert.equal(actDeadline(bad, T0), null, String(bad));
  assert.equal(actExpired(null, T0), false); // off: always on while in the group
  assert.equal(actExpired(undefined, T0), false);
  assert.equal(actExpired(T0 + 1000, T0), false);
  assert.equal(actExpired(T0, T0), true);
  assert.equal(actExpired(T0 - 1, T0), true);
  for (const junk of ["soon", NaN, {}, Infinity]) assert.equal(actExpired(junk, T0), true, String(junk));
  for (const cmd of ["list", ...TAB_COMMANDS]) {
    for (const expired of [true, undefined, null]) assert.equal(run(cmd, { expired }).ok, false, cmd);
  }
});

// ================================================================ host access
test("RULING 1 (host access): commands run only after the operator has enabled access", () => {
  assert.equal(BROAD_ORIGIN, "https://*/*");
  assert.equal(accessGranted(["https://*/*"]), true);
  assert.equal(accessGranted(["https://navi.onamae.com/*", "https://onamae.com/*"]), false);
  for (const o of [[], undefined, null, "https://*/*", ["<all_urls>"], ["*://*/*"], ["http://*/*"]]) {
    assert.equal(accessGranted(o), false, JSON.stringify(o));
  }
  for (const cmd of TAB_COMMANDS) {
    for (const access of [false, undefined, "true"]) assert.match(run(cmd, { access }).reason, /not enabled/, cmd);
  }
});

test("host access is asked for in one place: a click handler in the panel, https only", async () => {
  const panel = await code("panel.js");
  assert.equal([...panel.matchAll(/chrome\.permissions\.request\(/g)].length, 1);
  assert.match(panel, /const askAccess = \(\) => chrome\.permissions\.request\(\{ origins: \[BROAD_ORIGIN\] \}\)\.catch\(\(\) => false\);/);
  // asked from his clicks only: the access button, and the pairing button the first time
  assert.equal([...panel.matchAll(/askAccess\(\)/g)].length, 2);
  assert.match(panel, /\$\("enable"\)\.addEventListener\("click", \(\) => askAccess\(\)\.then\(render\)\);/);
  assert.match(panel, /\$\("pair"\)\.addEventListener\("click", async \(\) => \{\s*pressing = true;\s*triedAt = Date\.now\(\);\s*setPairSteps\(true\);\s*renderStep\([^;]*\);\s*if \(lastState && !lastState\.access\) await askAccess\(\);/);
  for (const name of ["background.js", "chat.js", "target.js", "page.js"]) {
    assert.equal((await code(name)).includes("permissions.request"), false, name);
  }
});

test("only plain https pages: no http, file, chrome, credentials-in-URL, port or bare host", () => {
  for (const u of ["https://example.com/", "https://navi.onamae.com/domain?x=1"]) assert.equal(webUrl(u), true, u);
  for (const u of ["http://example.com/", "file:///etc/passwd", "chrome://settings", "chrome-extension://abc/panel.html",
    "javascript:alert(1)", "data:text/html,x", "https://user:pw@example.com/", "https://example.com:8443/",
    "https://localhost/", "about:blank", "", undefined, "nonsense"]) {
    assert.equal(webUrl(u), false, String(u));
    assert.equal(run("snapshot", { tab: { ...agentTab, url: u } }).ok, false, "page " + String(u));
    assert.equal(run("open", { targetUrl: u }).ok, false, "open " + String(u));
  }
});

test("manifest: minimal permissions, nothing granted at install", async () => {
  const m = JSON.parse(await src("manifest.json"));
  assert.deepEqual([...m.permissions].sort(), ["alarms", "notifications", "scripting", "sidePanel", "storage", "tabGroups"]);
  const banned = ["debugger", "cookies", "history", "webRequest", "webRequestBlocking", "declarativeNetRequest",
    "downloads", "management", "nativeMessaging", "tabs", "activeTab", "<all_urls>", "clipboardRead", "tabCapture"];
  for (const b of banned) {
    assert.equal(m.permissions.includes(b), false, b);
    assert.equal(JSON.stringify(m).includes('"' + b + '"'), false, b);
  }
  // Installing or updating grants no site. Access is https only and optional:
  // Chrome gives it when the operator presses the enable button and accepts.
  assert.equal(m.host_permissions, undefined);
  assert.deepEqual(m.optional_host_permissions, [BROAD_ORIGIN]);
  assert.equal(m.action.default_popup, undefined);
  assert.deepEqual(m.side_panel, { default_path: "panel.html" });
  for (const k of ["optional_permissions", "host_permissions", "content_scripts",
    "externally_connectable", "web_accessible_resources"]) {
    assert.equal(m[k], undefined, k);
  }
  assert.equal(m.version, "0.4.18");
});

test("no secret is read from a file; the only outbound connection is the loopback bridge", async () => {
  for (const name of JS.concat(["panel.html", "manifest.json"])) {
    const text = await src(name);
    assert.equal(text.includes("token.json"), false, name);
    assert.equal(/getURL\([^)]*json/.test(text), false, name);
    assert.equal(/\bfetch\(|XMLHttpRequest|sendBeacon|importScripts/.test(text), false, name);
  }
  const bg = await code("background.js");
  assert.match(bg, /crypto\.getRandomValues\(new Uint8Array\(32\)\)/);
  for (const name of JS) {
    const urls = [...(await code(name)).matchAll(/["'`](wss?|http):\/\/[^"'`]*/g)].map((m) => m[0].slice(1));
    assert.deepEqual(urls, name === "background.js" ? ["ws://127.0.0.1:"] : [], name);
  }
});

// ================================================== FLOOR A: the hard denylist
const DENIED = {
  banking: ["https://direct.smbc.co.jp/", "https://www.rakuten-bank.co.jp/", "https://bank.example.jp/",
    "https://netbank.example.com/login", "https://www.mybank-example.com/", "https://ib.example.co.jp/"],
  payments: ["https://dashboard.stripe.com/", "https://www.paypal.com/myaccount", "https://pay.example.com/",
    "https://www.smbc-card.com/", "https://checkout.example.org/", "https://card.example.jp/"],
  "password manager": ["https://my.1password.com/", "https://vault.bitwarden.com/", "https://lastpass.com/",
    "https://passwords.google.com/", "https://vault.example.com/"],
  webmail: ["https://mail.google.com/mail/u/0/", "https://outlook.office.com/mail/", "https://outlook.live.com/",
    "https://webmail.onamae.ne.jp/", "https://mail.example.co.jp/", "https://webmail3.example.com/", "https://app.fastmail.com/"],
  "domain management": ["https://navi.onamae.com/top", "https://navi.onamae.com/domain/setting/renew/list"],
  merchant: ["https://www.amazon.co.jp/", "https://www.amazon.co.jp/gp/buy/spc/handlers/display.html", "https://amazon.co.jp/"],
  "mail/account console": ["https://cp.onamae.ne.jp/", "https://cp.onamae.ne.jp/mail/spam/whitelist?x=1", "https://onamae.ne.jp/"],
  "cloud or developer console": ["https://console.aws.amazon.com/", "https://us-east-1.console.aws.amazon.com/",
    "https://console.cloud.google.com/", "https://portal.azure.com/", "https://github.com/settings/tokens",
    "https://gitlab.com/-/profile", "https://dash.cloudflare.com/", "https://console.example.com/"],
  "sign-in provider": ["https://accounts.google.com/", "https://login.microsoftonline.com/", "https://appleid.apple.com/",
    "https://signin.aws.amazon.com/", "https://signin.example.com/"],
};
const TIER1 = ["webmail", "mail/account console", "domain management", "cloud or developer console", "merchant"];
const TIER2 = ["banking", "payments", "password manager", "sign-in provider"];
const tierOf = (category) => (TIER1.includes(category) ? 1 : 2);

for (const [category, urls] of Object.entries(DENIED)) {
  test("denylist: " + category + " is denied, tier " + tierOf(category), () => {
    for (const u of urls) {
      assert.equal(deniedCategory(u), category, u);
      assert.equal(urlDenial(u).tier, tierOf(category), u);
      assert.equal(deniedHostCategory(new URL(u).hostname.toUpperCase() + "."), category, u + " (case, trailing dot)");
    }
  });
}

test("denylist: ordinary sites are not denied; unparseable input is", () => {
  for (const u of ["https://www.example.com/domain", "https://www.onamae.com/", "https://example.com/",
    "https://www.kkj.go.jp/", "https://www.amazon.com/", "https://www.google.com/search?q=x"]) {
    assert.equal(deniedCategory(u), "", u);
  }
  for (const u of ["not a url", "", undefined, "https://localhost/", "https:///x"]) {
    assert.notEqual(deniedCategory(u), "", String(u));
  }
});

test("FLOOR A, ENFORCEMENT POINT: authorize() refuses a denied site on EVERY command, though its tab is in the group", () => {
  for (const [category, urls] of Object.entries(DENIED)) {
    for (const u of urls) {
      for (const cmd of TAB_COMMANDS) {
        const d = run(cmd, { tab: { ...agentTab, url: u } });
        assert.equal(d.ok, false, cmd + " " + u);
        assert.match(d.reason, tierOf(category) === 2 ? /^hard-denied site/ : /the owner can allow it for 30 min from the side panel$/, cmd + " " + u);
        assert.ok(d.reason.includes(category), d.reason);
      }
      // nor may a tab on an ordinary site be sent there
      const there = run("open", { targetUrl: u });
      assert.equal(there.ok, false, "open -> " + u);
      assert.ok(there.reason.includes(category), "open -> " + u);
    }
  }
});

test("FLOOR A: nothing the operator can set reaches the tier-2 decision, and only an unlock record reaches tier 1", async () => {
  // no input of authorize() relaxes tier 2, an unlock record included
  const u = "https://www.rakuten-bank.co.jp/";
  const forged = [{ host: "www.rakuten-bank.co.jp", tabId: agentTab.id, tier: 2, until: 1000 + UNLOCK_MS }, { host: "www.rakuten-bank.co.jp", tabId: agentTab.id, tier: 1, until: 1000 + UNLOCK_MS }];
  for (const extra of [{ skip: true }, { trusted: true }, { allowDenied: true }, { denylist: [] }, { confirmed: "asked" }, { unlocked: true }, { unlocks: forged, now: 1000 }]) {
    assert.match(run("snapshot", { tab: { ...agentTab, url: u }, ...extra }).reason, /hard-denied/);
  }
  // for tier 1, nothing but a record does it
  for (const extra of [{ skip: true }, { trusted: true }, { allowDenied: true }, { unlocked: true }, { unlocked: "cp.onamae.ne.jp" }, { unlocks: true }, { unlocks: "cp.onamae.ne.jp" }]) {
    assert.equal(run("snapshot", { tab: { ...agentTab, url: "https://cp.onamae.ne.jp/" }, ...extra, now: 1000 }).ok, false, JSON.stringify(extra));
  }
  // denylist.js reads no storage, no permission and no message
  const deny = await code("denylist.js");
  assert.equal(/chrome\.|storage|import /.test(deny), false);
  assert.equal(Object.keys(DENY_SUFFIXES).length, 9);
  // in the worker, the question for money actions comes after the first authorize()
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.ok(handle.indexOf("await check(msg, args)") < handle.indexOf("confirmReason("));
  assert.ok(handle.indexOf("await check(msg, args)") < handle.indexOf("inject("));
});

test("FLOOR A: a denied tab in the group gets one chat line with the reason, and its address is not listed to agents", async () => {
  for (const category of [...Object.keys(DENIED), "unparseable"]) assert.ok(CATEGORY_JA[category], category);
  const chat = await code("chat.js");
  assert.match(chat, /"このタブ（" \+ \(CATEGORY_JA\[c\] \|\| c\) \+ "）はエージェントが操作しません"/);
  assert.match(chat, /if \(Object\.prototype\.hasOwnProperty\.call\(s\.noticed, key\)\) return;/); // said once
  const bg = await code("background.js");
  assert.match(bg, /url: c \? "\(denied: " \+ c \+ "\)" : x\.url/);
  assert.match(bg, /const c = d && d\.category && !unlockCovers\(t\.unlocks, x\.id, x\.url, Date\.now\(\)\) \? denialReason\(d\) : "";/);
});

// ============================================ FLOOR B: secret fields, sign-in
test("FLOOR B: password, one-time-code and card fields are secret", () => {
  for (const f of [
    { type: "password", name: "x" }, { type: "hidden", name: "csrf" }, { type: "file" },
    { autocomplete: "cc-number" }, { autocomplete: "cc-csc" }, { autocomplete: "cc-exp" },
    { autocomplete: "current-password" }, { autocomplete: "new-password" }, { autocomplete: "one-time-code" },
    { autocomplete: "username" }, { name: "cardNumber" }, { name: "card_no" }, { id: "cvv" }, { name: "cvc2" },
    { name: "securityCode" }, { name: "otp" }, { id: "totp-input" }, { name: "mfa_code" }, { name: "loginId" },
    { name: "user_name" }, { name: "memberId" }, { name: "ninsho" }, { name: "pin" }, { name: "authCode" },
    { name: "q", label: "パスワード" }, { name: "f1", label: "カード番号" }, { name: "f2", label: "セキュリティコード" },
    { name: "f3", placeholder: "認証コード（6桁）" }, { name: "f4", label: "暗証番号" }, { name: "f5", label: "ワンタイムパスワード" },
    { name: "f6", label: "有効期限" }, { name: "f7", label: "口座番号" }, { name: "f8", placeholder: "Verification code" },
  ]) {
    assert.notEqual(sensitiveField(f), "", JSON.stringify(f));
  }
  for (const junk of [null, undefined, "password", 5]) assert.notEqual(sensitiveField(junk), "", String(junk));
});

test("FLOOR B: ordinary fields are not secret", () => {
  for (const f of [
    { type: "text", name: "aiSearchText" }, { type: "search", name: "q", placeholder: "検索" },
    { name: "domain", label: "ドメイン名" }, { name: "keyword" }, { type: "email", name: "contact_mail", label: "連絡先メール" },
    { name: "memo", label: "メモ" }, { type: "number", name: "quantity" },
  ]) {
    assert.equal(sensitiveField(f), "", JSON.stringify(f));
  }
});

test("FLOOR B: a user-name field is a credential wherever there is something to sign in to", () => {
  const github = { type: "text", autocomplete: "", name: "mkto_github_profile", id: "mkto_github_profile", label: "GitHub username", placeholder: "" };
  const free = { passwordInputs: 0, hasFrames: false, loginUrl: false };
  // the real case: a public contact form with no password input and no sign-in address
  assert.equal(sensitiveField({ ...github, ...free }), "");
  for (const f of [{ name: "username" }, { name: "user_id" }, { id: "userName" }, { name: "f1", label: "ログイン名" }, { name: "login" }, { type: "TEXT", name: "username" }]) {
    assert.equal(sensitiveField({ type: "text", ...f, ...free }), "", JSON.stringify(f));
  }
  // beside a password box - visible or display:none, the page counts both - it stays secret
  for (const passwordInputs of [1, 2, 50]) assert.notEqual(sensitiveField({ ...github, ...free, passwordInputs }), "", String(passwordInputs));
  // on a sign-in address it stays secret, password box or not
  assert.notEqual(sensitiveField({ ...github, ...free, loginUrl: true }), "");
  // facts the page did not report, or reported oddly: secret
  for (const odd of [{}, { passwordInputs: 0 }, { loginUrl: false }, { passwordInputs: "0", loginUrl: false }, { passwordInputs: null, loginUrl: false },
    { passwordInputs: 0, loginUrl: "false" }, { passwordInputs: 0, loginUrl: 0 }, { passwordInputs: -0.5, loginUrl: false }, { passwordInputs: NaN, loginUrl: false }]) {
    assert.notEqual(sensitiveField({ ...github, ...odd }), "", JSON.stringify(odd));
  }
  // only a text input
  for (const type of ["password", "hidden", "file", "email", "tel", "number", "search", "url"]) {
    assert.notEqual(sensitiveField({ ...github, ...free, type }), "", type);
  }
  // any credential autocomplete keeps it secret, also with no password box
  for (const autocomplete of ["username", "current-password", "new-password", "one-time-code", "cc-number", "cc-name", "webauthn", "username webauthn", "section-a username"]) {
    assert.notEqual(sensitiveField({ ...github, ...free, autocomplete }), "", autocomplete);
  }
  // account, member, card, code and password names stay secret on that same page
  for (const f of [{ name: "memberId" }, { name: "member_no" }, { name: "accountNo" }, { name: "account_id" }, { name: "f", label: "会員番号" },
    { name: "f", label: "お客様番号" }, { name: "f", label: "口座番号" }, { name: "f", label: "認証コード" }, { name: "f", label: "暗証番号" }, { name: "cardNumber" },
    { name: "cvv" }, { name: "otp" }, { name: "token" }, { name: "pin" }, { name: "promo", label: "code" }, { name: "passwd" }, { name: "secret" }]) {
    assert.notEqual(sensitiveField({ type: "text", ...f, ...free }), "", JSON.stringify(f));
  }
  // a user-name word together with one of those: secret
  for (const f of [{ name: "username", label: "会員番号" }, { name: "login_token" }, { name: "user_id", placeholder: "認証コード" }, { name: "loginPin", label: "pin" },
    { name: "username", id: "account_id" }, { name: "user_name_otp" }, { name: "login", label: "パスワード" }]) {
    assert.notEqual(sensitiveField({ type: "text", ...f, ...free }), "", JSON.stringify(f));
  }
  // the two patterns are the whole of `ident`, and the user-name part is exactly this
  assert.equal(FIELD_RULES.username, "login|user.?(id|name)|ログイン");
  assert.equal(FIELD_RULES.ident, FIELD_RULES.username + "|" + FIELD_RULES.identOther);
  for (const word of ["member", "account", "card", "cvv", "otp", "token", "pin", "code", "会員番号", "お客様番号", "口座", "認証", "暗証", "passw"]) {
    assert.ok(FIELD_RULES.identOther.includes(word), word);
    assert.equal(FIELD_RULES.username.includes(word), false, word);
  }
  assert.equal(sensitiveField.length, 1);
});

test("FLOOR B: the page applies that same rule, counting every password input, hidden ones too", async () => {
  const page = await code("page.js");
  // one line, the same in the snapshot and in the page action
  const line = '  const plainUser = (type, ident) => type === "text" && passwordInputs === 0 && !hasFrames && !loginUrl && new RegExp(rules.username, "i").test(ident) && !new RegExp(rules.identOther, "i").test(ident);';
  assert.equal(page.split(line).length - 1, 2);
  // every password input of the document, not only the shown ones
  assert.equal([...page.matchAll(/const passwordInputs = document\.querySelectorAll\("input\[type=password\]"\)\.length;/g)].length, 2);
  assert.equal([...page.matchAll(/const loginUrl = new RegExp\(rules\.loginHost, "i"\)\.test\(location\.hostname\) \|\| new RegExp\(rules\.loginPath, "i"\)\.test\(location\.pathname\);/g)].length, 2);
  assert.equal(/passwordInputs = [^;]*(visible|shown)/.test(page), false);
  // used after the type and autocomplete checks, and only to clear an `ident` match
  assert.match(page, /if \(ac && new RegExp\(rules\.autocomplete, "i"\)\.test\(ac\)\) return true;\s*const own = [^;]+;\s*const ident = new RegExp\(rules\.describes, "i"\)\.test\(own\) \? own : [^;]+;\s*const seen = [^;]+;\s*return new RegExp\(rules\.ident, "i"\)\.test\(seen\) && !plainUser\(t, seen\);/);
  assert.match(page, /const own = \[f\.name, f\.id\]\.join\(" "\);\s*const ident = new RegExp\(rules\.describes, "i"\)\.test\(own\) \? own : \[own, f\.label, f\.placeholder\]\.join\(" "\);\s*const seen = [^;]+;\s*const m = new RegExp\(rules\.ident, "i"\)\.exec\(seen\);\s*return m && !plainUser\(f\.type, seen\) \? "field named like a secret \(" \+ m\[0\] \+ "\)" : "";/);
  assert.equal([...page.matchAll(/plainUser\(/g)].length, 2);
  // the page's line, run on the cases: the page's own facts decide
  const run = (type, ident, passwordInputs, loginUrl, hasFrames = false) => new Function("rules", "passwordInputs", "hasFrames", "loginUrl", "type", "ident",
    line.trim() + " return plainUser(type, ident);")(FIELD_RULES, passwordInputs, hasFrames, loginUrl, type, ident);
  const ident = "mkto_github_profile mkto_github_profile GitHub username ";
  assert.equal(run("text", ident, 0, false), true);
  assert.equal(run("text", ident, 1, false), false); // a password box, shown or display:none
  assert.equal(run("text", ident, 0, true), false); // a sign-in address
  assert.equal(run("email", ident, 0, false), false);
  assert.equal(run("text", "memberNo  会員番号 ", 0, false), false);
  assert.equal(run("text", "account_no  Account No ", 0, false), false);
  assert.equal(run("text", "username  会員番号 ", 0, false), false);
  assert.equal(run("text", "q  検索 ", 0, false), false); // not a user-name field: nothing to clear
  // the page's sign-in address patterns are isLoginUrl's
  const pageLogin = (url) => new RegExp(FIELD_RULES.loginHost, "i").test(new URL(url).hostname) || new RegExp(FIELD_RULES.loginPath, "i").test(new URL(url).pathname);
  for (const u of ["https://www.example.com/login", "https://login.example.com/", "https://www.example.com/users/sign_in", "https://www.example.com/Login.aspx",
    "https://sso2.example.com/x", "https://www.example.com/contact", "https://www.example.com/blog/login-tips", "https://www.example.com/", "https://www.example.com/form/github"]) {
    assert.equal(pageLogin(u), isLoginUrl(u), u);
  }
  // and the worker reads what the page reports for the field it is about to fill
  assert.match(page, /label: labelOf\(el\), placeholder: el\.getAttribute\("placeholder"\) \|\| "", passwordInputs, hasFrames, loginUrl,/);
});

// ---- The six cases the reviewer asked for, one test each. `GH` is the real field.
const GH = { type: "text", autocomplete: "", name: "mkto_github_profile", id: "mkto_github_profile", label: "GitHub username", placeholder: "" };
const GH_IDENT = [GH.name, GH.id, GH.label, GH.placeholder].join(" ");
const PLAIN_USER_LINE = '  const plainUser = (type, ident) => type === "text" && passwordInputs === 0 && !hasFrames && !loginUrl && new RegExp(rules.username, "i").test(ident) && !new RegExp(rules.identOther, "i").test(ident);';
// The page's own rule line, run with the facts the page would have read.
const pageSaysPlain = (type, ident, passwordInputs, loginUrl, hasFrames = false) => new Function("rules", "passwordInputs", "hasFrames", "loginUrl", "type", "ident",
  PLAIN_USER_LINE.trim() + " return plainUser(type, ident);")(FIELD_RULES, passwordInputs, hasFrames, loginUrl, type, ident);

test("USERNAME 1: beside a visible password box the field is refused", async () => {
  assert.notEqual(sensitiveField({ ...GH, passwordInputs: 1, loginUrl: false }), "");
  assert.equal(pageSaysPlain("text", GH_IDENT, 1, false), false);
  // and a page that shows a password box takes no fill at all, as before
  assert.match(await code("page.js"), /if \(signIn\(\)\) return \{ ok: false, error: "sign-in page: the operator signs in himself" \};/);
});

test("USERNAME 2: beside a display:none password box the field is refused", async () => {
  const page = await code("page.js");
  // the count is of every password input in the document: no visibility filter on it
  assert.equal([...page.matchAll(/const passwordInputs = document\.querySelectorAll\("input\[type=password\]"\)\.length;/g)].length, 2);
  assert.equal(/passwordInputs = [^;]*(visible|shown|filter)/.test(page), false);
  assert.equal(page.split(PLAIN_USER_LINE).length - 1, 2);
  assert.equal(pageSaysPlain("text", GH_IDENT, 1, false), false);
  assert.notEqual(sensitiveField({ ...GH, passwordInputs: 1, loginUrl: false }), "");
});

test("USERNAME 3: on a sign-in address the field is refused", () => {
  assert.notEqual(sensitiveField({ ...GH, passwordInputs: 0, loginUrl: true }), "");
  assert.equal(pageSaysPlain("text", GH_IDENT, 0, true), false);
  for (const u of ["https://www.example.com/login", "https://login.example.com/form", "https://www.example.com/users/sign_in"]) {
    const here = new URL(u);
    assert.equal(new RegExp(FIELD_RULES.loginHost, "i").test(here.hostname) || new RegExp(FIELD_RULES.loginPath, "i").test(here.pathname), true, u);
    assert.equal(isLoginUrl(u), true, u);
  }
});

test("USERNAME 4: a member or account number on a no-password page is refused and [HIDDEN]", async () => {
  for (const f of [{ name: "f1", label: "会員番号" }, { name: "accountNo", label: "Account No" }, { name: "member_id" }, { name: "f2", label: "お客様番号" }, { name: "account_id" }]) {
    const field = { type: "text", autocomplete: "", id: "", placeholder: "", label: "", ...f, passwordInputs: 0, hasFrames: false, loginUrl: false };
    assert.notEqual(sensitiveField(field), "", JSON.stringify(f));
    assert.equal(pageSaysPlain("text", [field.name, field.id, field.label, field.placeholder].join(" "), 0, false), false, JSON.stringify(f));
  }
  // what the page's rule keeps secret, the snapshot shows as [HIDDEN]
  const page = await code("page.js");
  assert.match(page, /return new RegExp\(rules\.ident, "i"\)\.test\(seen\) && !plainUser\(t, seen\);/);
  assert.match(page, /else if \(secret\(el\)\) o\.value = "\[HIDDEN\]";/);
});

test("USERNAME 5: autocomplete=username with no password box is refused", async () => {
  for (const autocomplete of ["username", "USERNAME", "section-x username", "username webauthn"]) {
    assert.match(sensitiveField({ ...GH, autocomplete, passwordInputs: 0, hasFrames: false, loginUrl: false }), /^autocomplete=/, autocomplete);
  }
  // in the page the autocomplete check returns before the user-name rule is reached
  const page = await code("page.js");
  assert.match(page, /if \(ac && new RegExp\(rules\.autocomplete, "i"\)\.test\(ac\)\) return true;\s*const own = /);
  assert.match(page, /if \(f\.autocomplete && new RegExp\(rules\.autocomplete, "i"\)\.test\(f\.autocomplete\)\) return "autocomplete=" \+ f\.autocomplete;\s*const own = /);
});

test("USERNAME 6: a 'GitHub username' text input on a no-password, non-sign-in form is fillable and shown", async () => {
  assert.equal(sensitiveField({ ...GH, passwordInputs: 0, hasFrames: false, loginUrl: false }), "");
  assert.equal(pageSaysPlain("text", GH_IDENT, 0, false), true);
  // fillable: both checks before a fill use this rule; shown: so does the snapshot
  const page = await code("page.js");
  assert.match(page, /return m && !plainUser\(f\.type, seen\) \? "field named like a secret \(" \+ m\[0\] \+ "\)" : "";/);
  assert.match(await code("background.js"), /const secret = element\.secret \|\| sensitiveField\(element\.field\);/);
});

test("FLOOR B: the page script uses the same rules to hide values and to refuse a fill", async () => {
  const page = await src("page.js");
  // snapshot: a secret field's value is replaced before anything leaves the page
  assert.match(page, /if \(secret\(el\)\) o\.value = "\[HIDDEN\]";/);
  assert.match(page, /rules\.types\.includes\(t\)/);
  assert.match(page, /new RegExp\(rules\.autocomplete, "i"\)/);
  assert.match(page, /new RegExp\(rules\.ident, "i"\)/);
  // fill: refused inside the page as well as in the worker
  assert.match(page, /const why = secretWhy\(el\);\s*if \(why\) return \{ ok: false, error: "refusing to write a credential/);
  const bg = await code("background.js");
  assert.match(bg, /const secret = element\.secret \|\| sensitiveField\(element\.field\);\s*if \(secret\) return \{ ok: false/);
  for (const call of bg.matchAll(/inject\([^,]+, page(Act|Snapshot), \[([^\]]*)\]/g)) {
    assert.ok(call[2].trim().endsWith("FIELD_RULES"), call[0]);
  }
  assert.deepEqual(FIELD_RULES.types, ["password", "hidden", "file"]);
});

test("FLOOR B: card-shaped numbers and labelled account numbers are masked in page text", async () => {
  const page = await src("page.js");
  const m = /\.replace\((\/\(\(\?:ID\|.*?\/gi), "\$1\[HIDDEN\]"\)/.exec(page);
  assert.ok(m, "mask expression present");
  const re = new Function("return " + m[1])();
  const mask = (s) => s.replace(re, "$1[HIDDEN]").replace(/\b(?:\d[ -]?){13,19}\b/g, "[HIDDEN]");
  assert.ok(page.includes('.replace(/\\b(?:\\d[ -]?){13,19}\\b/g, "[HIDDEN]")'));
  assert.equal(mask("お名前ID：12345678 [ログアウト]"), "お名前ID：[HIDDEN] [ログアウト]");
  assert.equal(mask("会員番号: AB-99887766"), "会員番号: [HIDDEN]");
  assert.equal(mask("カード 4111 1111 1111 1111 有効"), "カード [HIDDEN] 有効");
  assert.equal(mask("4111-1111-1111-1111"), "[HIDDEN]");
  assert.equal(mask("契約番号 0000000 稼働中"), "契約番号 0000000 稼働中");
  assert.equal(mask("2027/01/15 更新"), "2027/01/15 更新");
});

test("SIGN-IN: a sign-in address is recognised; ordinary pages are not", () => {
  for (const u of ["https://navi.onamae.com/login", "https://navi.onamae.com/login?next=/domain", "https://example.com/account/signin",
    "https://example.com/sign-in/", "https://example.com/users/sign_in", "https://login.example.com/", "https://sso.example.co.jp/x",
    "https://example.com/Login.aspx", "https://example.com/auth/login"]) {
    assert.equal(isLoginUrl(u), true, u);
  }
  for (const u of ["https://navi.onamae.com/domain", "https://navi.onamae.com/top", "https://example.com/blog/login-tips-2026x",
    "https://example.com/catalog", "not a url", ""]) {
    assert.equal(isLoginUrl(u), false, u);
  }
  // a site is named by its host name only
  assert.equal(siteHost("https://navi.onamae.com/login"), "navi.onamae.com");
  assert.equal(siteHost("https://WWW.Example.co.jp/login"), "www.example.co.jp");
  assert.equal(siteHost("junk"), "");
  assert.equal(signedOutLine("navi.onamae.com"), "このサイト（navi.onamae.com）のログインが切れています");
});

test("NO BRANDS: no extension source names a site or a vendor; host names live only in the denylist data", async () => {
  const { readdir } = await import("node:fs/promises");
  const dir = new URL(ALL + "extension/", import.meta.url);
  const files = (await readdir(dir)).filter((f) => /\.(js|html|json)$/.test(f)).sort();
  assert.ok(files.includes("guard.js") && files.includes("panel.html") && files.includes("denylist.js"));
  const HOST = /\b[a-z0-9-]+\.(com|net|org|io|me|ai|dev|app|jp|co\.jp|ne\.jp|or\.jp|go\.jp|com\.au|eu|ca)\b/i;
  const BRAND = new RegExp([
    "お名前|アマゾン|グーグル|マイクロソフト|アップル|ヤフー|楽天|メルカリ|ペイペイ",
    "\\b(onamae|amazon|google|gmail|microsoft|outlook|apple|icloud|yahoo|rakuten|paypal|paypay|stripe|github|gitlab|aws|azure|okta|mercari)\\b",
  ].join("|"), "i");
  // The data files: host names, grouped by category. denylist.js for every tier;
  // a merchant list, if one exists, is data of the same kind.
  const DATA = ["denylist.js", "purchase.js"];
  // The one vendor named on purpose: voice input says where the audio goes.
  const DISCLOSURE = { "voice.js": /Google/g, "mic.html": /Google/g };
  for (const name of files) {
    if (DATA.includes(name)) continue;
    let text = await src(name);
    if (DISCLOSURE[name]) text = text.replace(DISCLOSURE[name], "");
    assert.equal(HOST.exec(text), null, name + ": host name " + HOST.exec(text));
    assert.equal(BRAND.exec(text), null, name + ": brand " + BRAND.exec(text));
  }
  // what the UI says about a denied site is its category, never a brand
  for (const label of Object.values(CATEGORY_JA)) assert.equal(BRAND.test(label) || HOST.test(label), false, label);
  const deny = await src("denylist.js");
  assert.equal(/お名前|アマゾン|グーグル|マイクロソフト|ヤフー|楽天/.test(deny), false);
  // the sign-in line is built from the host of the tab
  const chat = await code("chat.js");
  assert.equal([...chat.matchAll(/signedOutLine\(/g)].length, 2);
  assert.equal(/にログインし直して/.test(chat), false);
});

test("SIGN-IN: one chat line asks him to sign in again, and nothing on that page is clicked or filled", async () => {
  const chat = await code("chat.js");
  assert.match(chat, /notice\("login:" \+ tab\.id, signedOutLine\(host\), pageOf\(tab\.url\)\)/);
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  // refused by address and by a visible password box, before any question and before the action
  // (the one exception, its own sign-in button with his yes each time, is in signin.test.mjs)
  const byUrl = handle.indexOf('if (signInPage && cmd !== "click") return refuse();');
  const byBox = handle.indexOf("if (signInPage || element.signIn) {");
  assert.ok(byUrl > 0 && byBox > byUrl);
  assert.ok(byBox < handle.indexOf("confirmReason("));
  assert.equal([...handle.matchAll(/return \{ ok: false, error: SIGN_IN, signInRequired: true \}/g)].length, 1);
  assert.equal([...handle.matchAll(/return refuse\(\);/g)].length, 3);
  const page = await src("page.js");
  const act = page.slice(page.indexOf("export function pageAct("));
  assert.ok(act.indexOf('if (signIn()) return { ok: false') < act.indexOf('if (action === "click")'));
  assert.ok(act.indexOf('if (signIn()) return { ok: false') > act.indexOf('if (action === "describe")'));
});

// ============================== FLOOR C: money and irreversible actions, yes/no
const btn = (label, extra = {}) => ({ label, kind: "button", isLink: false, href: "", submits: false, ...extra });
const link = (label, href) => ({ label, kind: "link", isLink: true, href, submits: false });

test("RULING 4: money and irreversible clicks are asked, by the element's own words", () => {
  for (const label of ["支払い", "お支払いへ進む", "購入する", "申込を確定する", "お申し込み", "解約する", "削除", "移管申請",
    "名義変更の確定", "注文を確定", "退会", "決済", "更新する", "自動更新を解除", "廃止", "キャンセル",
    "Pay now", "Buy", "Checkout", "Place order", "Delete account", "Cancel subscription", "Transfer domain", "Renew",
    "確定", "送信", "登録", "同意して進む", "適用", "保存", "OK", "はい", "Submit", "Confirm", "Apply"]) {
    assert.notEqual(confirmReason({ cmd: "click", element: btn(label) }), "", label);
  }
  // a link is asked when its words or its address say so
  assert.notEqual(confirmReason({ cmd: "click", element: link("解約はこちら", "https://navi.onamae.com/x") }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: link("こちら", "https://navi.onamae.com/domain/cancel/123") }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: link("次へ", "https://shop.example.com/cart/checkout") }), "");
});

test("RULING 4: applies to submits, not only to addresses", () => {
  assert.notEqual(confirmReason({ cmd: "click", element: btn("次へ", { submits: true, formMethod: "post", formAction: "https://example.com/step2" }) }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: btn("", { submits: true, formMethod: "POST" }) }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: btn("次へ", { submits: true, formMethod: "get", formAction: "https://example.com/order/delete" }) }), "");
  // a search form (GET to an ordinary address) is not asked
  assert.equal(confirmReason({ cmd: "click", element: btn("検索", { submits: true, formMethod: "get", formAction: "https://example.com/search" }) }), "");
});

test("RULING 4: navigation to a money or irreversible address is asked; unreadable input is asked", () => {
  for (const u of ["https://navi.onamae.com/domain/renew", "https://example.com/payment/new", "https://example.com/order/confirm",
    "https://example.com/account/delete", "https://example.com/x?action=cancel", "https://example.com/%E8%A7%A3%E7%B4%84",
    "https://example.com/kaiyaku/input", "https://example.com/checkout", "not a url", "https://example.com/%E0%A4%A"]) {
    assert.equal(isMoneyUrl(u), true, u);
    assert.notEqual(confirmReason({ cmd: "open", targetUrl: u }), "", u);
  }
  for (const element of [null, undefined, "button", 5]) {
    assert.notEqual(confirmReason({ cmd: "click", element }), "", String(element));
  }
});

test("RULING 1: ordinary reading, navigation, menu clicks and typing are NOT asked", () => {
  for (const u of ["https://navi.onamae.com/domain", "https://navi.onamae.com/top", "https://example.com/news/2026",
    "https://www.kkj.go.jp/s/?q=x", "https://navi.onamae.com/domain/detail/123"]) {
    assert.equal(isMoneyUrl(u), false, u);
    assert.equal(confirmReason({ cmd: "open", targetUrl: u }), "", u);
  }
  for (const label of ["ドメイン", "ドメイン一覧", "メニュー", "次のページ", "詳細", "検索", "閉じる", "契約情報", "Next", "Details", "Search"]) {
    assert.equal(confirmReason({ cmd: "click", element: btn(label) }), "", label);
    assert.equal(confirmReason({ cmd: "click", element: link(label, "https://navi.onamae.com/domain") }), "", label);
  }
  for (const cmd of ["list", "snapshot", "wait", "fill"]) assert.equal(confirmReason({ cmd, element: btn("購入") }), "", cmd);
});

test("RULING 4: the button that goes on from a dialog is asked; a plain way out of it is not", async () => {
  const inDialog = (label, extra = {}) => ({ label, kind: "button", isLink: false, submits: false, inDialog: true, ...extra });
  // whatever it is called - also a label that says nothing
  for (const label of ["確認", "OK", "はい", "次へ", "つづける", "実行する", "変更", "Continue", "Next", "", "→", "名義を変更"]) {
    assert.notEqual(confirmReason({ cmd: "click", element: inDialog(label), unlocked: "" }), "", label);
  }
  assert.equal(confirmReason({ cmd: "click", element: inDialog("次へ") }), "button in a dialog");
  // exactly a way out: not asked
  for (const label of ["閉じる", "戻る", "いいえ", "やめる", "×", "close", "Close", "Back", "No", " 閉じる ", "dismiss"]) {
    assert.equal(confirmReason({ cmd: "click", element: inDialog(label), unlocked: "" }), "", label);
  }
  // a label that only contains such a word is not a way out
  for (const label of ["閉じて確定", "戻らず進む", "No, delete it", "close account", "いいえ、解約します"]) {
    assert.notEqual(confirmReason({ cmd: "click", element: inDialog(label) }), "", label);
  }
  // cancel / キャンセル stay asked, in a dialog and outside: they can be the cancelling of an order or a contract
  for (const label of ["キャンセル", "cancel", "Cancel"]) {
    assert.notEqual(confirmReason({ cmd: "click", element: inDialog(label) }), "", label);
    assert.notEqual(confirmReason({ cmd: "click", element: { ...inDialog(label), inDialog: false } }), "", label);
  }
  // the same quiet label outside a dialog is not asked: the dialog is the signal
  assert.equal(confirmReason({ cmd: "click", element: { ...inDialog("次へ"), inDialog: false } }), "");
  for (const odd of [undefined, null, "true", 1]) assert.equal(confirmReason({ cmd: "click", element: { ...inDialog("次へ"), inDialog: odd } }), "", String(odd));
  // a plain link in a dialog is a navigation, asked by its address as everywhere
  assert.equal(confirmReason({ cmd: "click", element: { label: "詳しく見る", isLink: true, href: "https://www.example.com/help", inDialog: true } }), "");
  // the page reports it: an ARIA dialog, aria-modal, or an open <dialog>
  const page = await code("page.js");
  assert.match(page, /const inDialog = !!el\.closest\('\[role="dialog"\], \[role="alertdialog"\], \[aria-modal="true"\], dialog\[open\]'\);/);
  assert.match(page, /signIn: onSignIn, inDialog,/);
});

test("RULING 4: 確認 / confirm / submit is asked on a real button, not on a plain link", () => {
  const btn = (label, extra = {}) => ({ label, kind: "button", isLink: false, submits: false, ...extra });
  for (const label of ["確認", "確認する", "内容を確認する", "confirm", "Confirm", "submit", "Submit"]) {
    assert.notEqual(confirmReason({ cmd: "click", element: btn(label), unlocked: "" }), "", label);
    assert.notEqual(confirmReason({ cmd: "click", element: btn(label, { control: "input:submit", submits: true, formMethod: "get" }) }), "", label);
    // a plain https link with that text only navigates
    assert.equal(confirmReason({ cmd: "click", element: { label, isLink: true, href: "https://www.example.com/next" } }), "", label);
  }
  // a link wired with script is not a plain link (page.js: isLink is false for it), so it is asked
  assert.notEqual(confirmReason({ cmd: "click", element: { label: "確認", isLink: false, href: "" } }), "");
});

test("RULING 4: there is NO lasting 'never ask' - not in storage", async () => {
  const kept = { local: new Set(), session: new Set() };
  for (const name of JS) {
    const text = await code(name);
    for (const m of text.matchAll(/chrome\.storage\.(local|session|sync|managed)\.set\(\{([^}]*)\}\)/g)) {
      assert.ok(m[1] === "local" || m[1] === "session", name + ": " + m[0]);
      for (const part of m[2].split(",")) kept[m[1]].add(part.split(":")[0].trim());
    }
    assert.equal(/storage\.(sync|managed)|localStorage|indexedDB|document\.cookie/.test(text), false, name);
    // every write to storage is one of the literal forms counted above
    assert.equal([...text.matchAll(/storage\.\w+\.set\(/g)].length, [...text.matchAll(/chrome\.storage\.(local|session)\.set\(\{[^}]*\}\)/g)].length, name);
  }
  assert.deepEqual([...kept.local].sort(), ["actUntil", "pairSecret", "pairedAt", "paused", "purchaseCaps", "purchaseLedger", "reloadCarry"]); // reloadCarry: carry.test.mjs
  assert.deepEqual([...kept.session].sort(), ["approvals", "auditPending", "chat", "conversationId", "noAsks", "noticed", "pairSteps", "unlocks"]);
});

test("RULING 4: there is NO 'do not ask' an agent can reach, and none that lasts - no memory, no flag, no message", async () => {
  // 2026-12-06: a per-conversation "do not ask" let a scripted final confirm of a change of
  // holder through unasked. It is removed; nothing may bring it back under another name.
  // The one exception is the owner's own 30-minute no-ask of one tab (noask.js, 2026-12-22),
  // which still asks for money; it is pinned in noask.test.mjs.
  for (const name of [...JS, "panel.html"]) {
    const text = name.endsWith(".html") ? await src(name) : await code(name);
    for (const bad of ["skipApplies", "skipNow", "noSkip", "skipping", "ask-always", "askAlways", "not asked", "この会話中", "聞かない", "確認しない", "confirm-batch", "approveAll"]) {
      assert.equal(text.includes(bad), false, name + ": " + bad);
    }
  }
  for (const name of ["background.js", "guard.js", "panel.js", "approvals.js", "approvalstore.js", "chat.js", "target.js"]) {
    assert.equal(/\bskip\b/.test(await code(name)), false, name);
  }
  for (const name of ["_server.py", "_cli.py"]) assert.equal((await pkg(name)).includes("not asked"), false, name);
  // the only value `confirmed` ever takes is "asked", and only directly after the queue let the command through
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.deepEqual([...bg.matchAll(/\bconfirmed = ([^;]+);/g)].map((m) => m[1]), ['""', '"asked"', '"asked"', '"asked"']);
  assert.equal([...handle.matchAll(/if \(wait\) return wait;\s*if \(stopped\(\)\) throw new Stopped\(\);\s*confirmed = "asked";/g)].length, 3);
  assert.deepEqual([...bg.matchAll(/confirmed: ([^,} ]+)/g)].map((m) => m[1]), ['"asked"']); // the reload's reply
});

test("RULING 4: no path leads to a money or irreversible click that he was not asked about", async () => {
  // 1. the words the reviewer named, and the label of the button that slipped through, all ask
  const btn = (label) => ({ label, kind: "button", isLink: false, submits: false });
  for (const label of ["確定", "名義変更", "解約", "削除", "移管", "購入", "支払", "送金", "確認", "名義変更を確定する", "確認する", "入力内容を確認", "支払いへ進む"]) {
    assert.notEqual(confirmReason({ cmd: "click", element: btn(label), unlocked: "" }), "", label);
  }
  for (const word of ["確定", "名義変更", "解約", "削除", "移管", "購入", "支払", "送金"]) {
    // as a plain link too, by its text or by its address
    assert.notEqual(confirmReason({ cmd: "click", element: { label: word, isLink: true, href: "https://www.example.com/next" } }), "", word);
    assert.notEqual(confirmReason({ cmd: "open", targetUrl: "https://www.example.com/" + encodeURIComponent(word) }), "", word);
  }
  // a POST submit with a label that says nothing, an unknown element, a money address
  assert.notEqual(confirmReason({ cmd: "click", element: { label: "次へ", submits: true, formMethod: "POST" } }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: null }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: { label: "x", submits: true, formMethod: "get", formAction: "https://www.example.com/transfer/commit" } }), "");
  // 2. when confirmReason says so, the ONLY continuation is the queue: no branch around it
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  const from = handle.indexOf("} else if (confirmReason({ cmd, targetUrl: args.url, element, unlocked, noAsk })) {");
  const block = handle.slice(from, handle.indexOf("if (approved && confirmed !== \"asked\")"));
  assert.ok(from > 0 && block.length > 300);
  assert.equal(/\belse\b/.test(block.slice(10)), false);
  assert.equal([...block.matchAll(/\bif \(/g)].length, 3); // confirmReason, `if (wait) return wait`, `if (stopped())`
  assert.match(block, /const wait = await queued\(msg, approved, t\.tab, text, unlocked \? "unlocked" : "plain", \[[\s\S]*?\]\);\s*if \(wait\) return wait;\s*if \(stopped\(\)\) throw new Stopped\(\);\s*confirmed = "asked";\s*\}\s*\}?\s*$/);
  // 3. the queue lets a command through in one case only: his yes to this very question
  const queued = bg.slice(bg.indexOf("async function queued("), bg.indexOf("async function settled("));
  assert.deepEqual([...queued.matchAll(/\breturn ([^;]{0,60})/g)].map((m) => m[1].slice(0, 40)),
    ["sameRequest(approved, kind, print) ? nul", "{ ok: true, pending: id, kind: item.kind"]);
  // 4. and the page action is after that point, in the same function, with no other way in
  assert.ok(handle.indexOf("inject(tab.id, pageAct, [press || buy ? \"press\" : cmd,") > from);
  assert.equal([...bg.matchAll(/pageAct, \[press \|\| buy \? "press" : cmd,/g)].length, 1);
});

test("RULING 4: there is NO lasting 'never ask' - not in the panel, the relay, the CLI or the config", async () => {
  const panel = await code("panel.js");
  const types = [...panel.matchAll(/type: "([a-z-]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(types)], ["chat-send", "confirm-answer", "new-conversation", "noask-start", "noask-stop", "pair", "pause", "purchase-caps", "relock-host", "state", "timer", "unlock-host"]);
  const html = await src("panel.html");
  for (const bad of ["今後", "二度と", "常に許可", "ずっと", "never", "always allow"]) {
    assert.equal(html.includes(bad) || panel.includes(bad), false, bad);
  }
  for (const name of ["_server.py", "_cli.py"]) {
    const text = await pkg(name);
    for (const bad of ["confirm-answer", "confirm-batch", "ask-always", "not asked", "new-conversation", "no-confirm", "--yes", "auto_confirm", "skip_confirm", "never_ask", "\"skip\"", "unlock-host", "relock-host", "noSkip"]) {
      assert.equal(text.includes(bad), false, name + ": " + bad);
    }
  }
  // the worker takes operator controls from the panel page only, and agent commands carry none
  const bg = await code("background.js");
  assert.match(bg, /if \(!m \|\| !isPanelSender\(sender, chrome\.runtime\.id, PANEL_URL\)\) return false;/);
  assert.match(bg, /if \(port\.name !== "panel" \|\| !isPanelSender\(port\.sender, chrome\.runtime\.id, PANEL_URL\)\)/);
  assert.equal(/msg\.(skip|confirmed|approve)/.test(bg), false);
});

test("RULING 4: unanswered is never a yes, and yes is void if anything he was shown changed meanwhile", async () => {
  const bg = await code("background.js");
  // no clock answers: a question waits in the queue and ends as "not done", never as a yes
  assert.equal(/CONFIRM_MS|askOperator|done\("timeout"\)/.test(bg), false);
  // after his yes the command runs again from the top and must arrive at the same question, in the same tab
  assert.match(bg, /if \(approved\) return sameRequest\(approved, kind, print\) \? null : \{ \.\.\.CHANGED \};/);
  assert.match(bg, /if \(approved && t\.tab\.id !== approved\.tabId\) return \{ \.\.\.CHANGED \};/);
  assert.match(bg, /if \(approved && confirmed !== "asked"\) return \{ \.\.\.CHANGED \};/);
  assert.match(bg, /if \(!same \|\| !still\) return \{ ok: false, error: "denied: the page changed/);
});

// ====================================================================== panel
test("panel: operator controls are accepted only from the extension's own panel page", () => {
  const ID = "abcdefghijklmnopabcdefghijklmnop";
  const PANEL = "chrome-extension://" + ID + "/panel.html";
  const ok = { id: ID, url: PANEL, origin: "chrome-extension://" + ID };
  assert.equal(isPanelSender(ok, ID, PANEL), true);
  assert.equal(isPanelSender({ id: ID, url: PANEL }, ID, PANEL), true);
  assert.equal(isPanelSender({ ...ok, url: PANEL + "?x=1" }, ID, PANEL), true);
  for (const s of [
    { id: ID, url: "https://navi.onamae.com/domain", origin: "https://navi.onamae.com", tab: { id: 1 }, frameId: 0 }, // script injected into a page
    { id: ID, url: "https://evil.example/panel.html" },
    { id: ID, url: PANEL + ".evil" },
    { id: ID, url: "chrome-extension://" + ID + "/other.html" },
    { id: ID, url: PANEL, origin: "https://evil.example" },
    { id: ID, url: PANEL, frameId: 3 },
    { id: "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", url: PANEL }, // another extension
    { url: PANEL }, { id: ID }, null, undefined,
  ]) {
    assert.equal(isPanelSender(s, ID, PANEL), false, JSON.stringify(s));
  }
  assert.equal(isPanelSender(ok, ID, ""), false);
  assert.equal(isPanelSender(ok, ID, undefined), false);
  assert.equal(isPanelSender(ok, ID, "https://evil.example/panel.html"), false);
});

test("RULING 5 + panel: chat only - no log, no approval queue, no site list, no grant buttons", async () => {
  const html = await src("panel.html");
  const ids = [...html.matchAll(/\sid="([A-Za-z]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(ids, ["attachBtn", "attachFile", "attached", "capClear", "capInfo", "capOrder", "capSave", "capWindow", "caps", "capsOpen", "chat", "chatMsg", "chatSend", "chatText", "composer", "dot", "empty", "enable",
    "menu", "micSetup", "more", "newChat", "noask", "pair", "pending", "setup", "setupText", "status", "statusText", "stepAlt", "stepDetail", "stepTitle", "timerOff", "title", "toggle", "unlock", "voice"]);
  for (const gone of ["最近の操作", "承認待ち", "許可サイト", "自動許可", "log", "confirms", "hosts", "grant"]) {
    assert.equal(html.includes(gone), false, gone);
  }
  assert.match(html, /<img src="icons\/icon-32\.png"/); // the SciTeX mark
  // the worker keeps no log and hands none to the panel; the audit line leaves with the answer
  const bg = await code("background.js");
  assert.equal(/logLine|log:|\blog\b\.push/.test(bg), false);
  assert.match(bg, /result\.audit = auditRecord\(/);
  const state = bg.slice(bg.indexOf("async function panelState("), bg.indexOf("async function setTimer("));
  assert.equal(/audit|log/.test(state), false);
});

test("panel: nothing is ever inserted as HTML, and no page content reaches the chat channel", async () => {
  const panel = await code("panel.js");
  for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "page.js", "executeScript"]) {
    assert.equal(panel.includes(bad), false, bad);
  }
  // the only source of an operator message is the panel's own input box
  assert.equal([...panel.matchAll(/type: "chat-send"/g)].length, 1);
  assert.match(panel, /const text = \$\("chatText"\)\.value;[\s\S]{0,80}send\(\{ type: "chat-send", text, images: await attachments\.take\(\) \}\)/);
  const bg = await code("background.js");
  assert.equal([...bg.matchAll(/type: "chat"/g)].length, 1); // one place sends operator text to the bridge
  const chatSend = bg.slice(bg.indexOf("async function chatSend("), bg.indexOf("function linkOpen("));
  assert.match(chatSend, /const line = \{ type: "chat", text, ref \};\s*if \(ids\.length\) line\.images = ids;\s*ws\.send\(JSON\.stringify\(line\)\);/);
  assert.equal(/inject\(|pageSnapshot|pageAct|tab\.title|\.url/.test(chatSend), false);
  const html = await src("panel.html");
  assert.equal(/<script(?![^>]*src="panel\.js")/.test(html), false); // no inline script
  assert.equal(/\son[a-z]+=/.test(html), false); // no inline handlers
});

test("chat: text is cleaned and capped", () => {
  assert.equal(cleanChatText("  hello\u0000\u0007 world \n"), "hello world");
  assert.equal(cleanChatText("a\nb"), "a\nb");
  assert.equal(cleanChatText("x".repeat(CHAT_MAX + 50)).length, CHAT_MAX);
  for (const v of [undefined, null, 5, {}, ["a"], "", "   "]) assert.equal(cleanChatText(v), "", String(v));
});

// ====================================================================== audit
test("audit record never carries a typed value or a query string, and says how a money action was confirmed", () => {
  const rec = auditRecord("fill", { selector: "#q", value: "secret words" }, { ok: true }, "https://navi.onamae.com/domain?token=abc#x", "kkj");
  assert.equal(JSON.stringify(rec).includes("secret words"), false);
  assert.equal(rec.valueLength, 12);
  assert.equal(rec.url, "https://navi.onamae.com/domain");
  assert.equal(rec.agent, "kkj");
  assert.match(rec.ts, /^\d{4}-\d\d-\d\dT/);
  const open = auditRecord("open", { url: "https://navi.onamae.com/renew?id=5" }, { ok: true, confirmed: "asked" }, "https://navi.onamae.com/renew");
  assert.equal(open.target, "https://navi.onamae.com/renew");
  assert.equal(open.confirmed, "asked");
  assert.equal(auditRecord("click", { selector: "text=解約" }, { ok: true, pending: 5 }, "").confirmed, undefined); // queued: not confirmed yet
  assert.equal(auditRecord("snapshot", {}, { ok: true }, "https://example.com/").confirmed, undefined);
  assert.equal(auditRecord("click", {}, { ok: false, error: "denied: x" }, "").error, "denied: x");
});

// ============================================================ panel: version
test("panel: the header shows the loaded extension's version, read from its manifest", async () => {
  const m = JSON.parse(await src("manifest.json"));
  assert.equal(panelTitle(m.version), "SciTeX Agents (v" + m.version + ")");
  assert.equal(panelTitle("0.4.1"), "SciTeX Agents (v0.4.1)");
  assert.equal(panelTitle("12.0.3.4"), "SciTeX Agents (v12.0.3.4)");
  // anything that is not a plain version shows the name alone, never odd text
  for (const v of [undefined, null, "", 5, "v1", "1", "1.2.3-beta", "<b>1.0</b>", "1.2.3.4.5", {}]) {
    assert.equal(panelTitle(v), "SciTeX Agents", String(v));
  }
  // built at runtime from the manifest, as text; no version number is written in the panel's files
  const panel = await code("panel.js");
  assert.match(panel, /\$\("title"\)\.textContent = panelTitle\(chrome\.runtime\.getManifest\(\)\.version\);/);
  const html = await src("panel.html");
  assert.match(html, /<span class="title" id="title">SciTeX Agents<\/span>/);
  for (const text of [panel, html, await code("guard.js")]) assert.equal(/\d+\.\d+\.\d+/.test(text), false);
  // the title does not wrap or shrink; the status has the row under it and is shown in full
  assert.match(html, /header \{ display: flex; flex-wrap: wrap;/);
  assert.match(html, /header \.title \{ font-weight: 600; white-space: nowrap; flex: none; margin-right: auto; \}/);
  assert.match(html, /#status \{ order: 9; flex: 1 0 100%;[^}]*overflow-wrap: anywhere; \}/);
  assert.equal(/#status \{[^}]*(ellipsis|overflow: hidden|nowrap)/.test(html), false);
});

// ================================================================== pairing
test("pairing: pressing the button NEVER throws away the pairing he has", async () => {
  const bg = await code("background.js");
  // the new secret is only tried; nothing is stored when the button is pressed
  const start = bg.slice(bg.indexOf("async function startPairing()"), bg.indexOf("async function chatSend("));
  assert.equal(/storage/.test(start), false);
  assert.match(start, /if \(ws\) ws\.close\(\);\s*ws = null;\s*await connect\(true, secret\);/);
  // it is stored in one place: when the bridge has welcomed a connection made with it
  assert.equal([...bg.matchAll(/pairSecret: secret/g)].length, 1);
  assert.match(bg, /if \(msg\.type === "welcome"\) \{\s*if \(secret\) await chrome\.storage\.local\.set\(\{ pairSecret: secret, pairedAt: Date\.now\(\) \}\);/);
  const connect = bg.slice(bg.indexOf("async function connect(pairing, secret)"), bg.indexOf('chrome.alarms.create("reconnect"'));
  assert.match(connect, /const cfg = secret \? \{ token: secret, port: BRIDGE_PORT \} : await loadConfig\(\);/);
  // refused (no pairing window): say so, and go back to the pairing that still stands
  assert.match(connect, /if \(ev\.code === 4001\) lastLink = secret \? LINK\.closed : LINK\.unpaired;/);
  assert.match(connect, /if \(secret && ev\.code === 4001\) connect\(false\);/);
  // a connection that drops (the bridge restarted) is tried again soon, not only on the 30 s alarm
  assert.match(connect, /else if \(was && ev\.code !== 4001 && ev\.code !== 4003\) setTimeout\(\(\) => connect\(false\), RETRY_MS\);/);
  // the panel shows the reason, in the words of steps.js (steps.test.mjs)
  const panel = await code("panel.js");
  assert.match(panel, /renderStep\(st && \{ \.\.\.st, pairing: pairSteps, triedAt \}\);/);
});

test("a free-text note about a token is ordinary; the token and auth fields are still secret", () => {
  const free = { passwordInputs: 0, hasFrames: false, loginUrl: false };
  // GitHub's classic-token Note (2026-12-22: refused as 'auth' from 'oauth', then 'token' from its placeholder)
  assert.equal(sensitiveField({ type: "text", name: "oauth_access[description]", id: "oauth_access_description",
    label: "Note", placeholder: "What’s this token for?", ...free }), "");
  assert.equal(sensitiveField({ type: "text", name: "comment", label: "Why do you need this secret?", ...free }), "");
  // still secret: a description-named field of a secret type, secret words in its own name, real auth/token fields
  assert.notEqual(sensitiveField({ type: "password", name: "description", ...free }), "");
  assert.notEqual(sensitiveField({ type: "text", name: "note_token", ...free }), "");
  assert.notEqual(sensitiveField({ type: "text", name: "auth_code", ...free }), "");
  assert.notEqual(sensitiveField({ type: "text", name: "x-auth", ...free }), "");
  assert.notEqual(sensitiveField({ type: "text", name: "q", label: "Access token", ...free }), "");
  assert.notEqual(sensitiveField({ type: "text", name: "q", placeholder: "Paste your token", ...free }), "");
});

test("a date picker named expires_at is a date, not a card expiry; card expiry fields stay secret", () => {
  const free = { passwordInputs: 0, hasFrames: false, loginUrl: false };
  assert.equal(sensitiveField({ type: "date", name: "oauth_access[custom_expires_at]", id: "oauth_access_custom_expires_at", ...free }), "");
  assert.equal(sensitiveField({ type: "datetime-local", name: "expires", label: "有効期限", ...free }), "");
  assert.notEqual(sensitiveField({ type: "text", name: "cc-exp", label: "Expiry (MM/YY)", ...free }), "");
  assert.notEqual(sensitiveField({ type: "month", name: "card_expiry", ...free }), "");
  assert.notEqual(sensitiveField({ type: "date", name: "token_expires", ...free }), "");
  assert.notEqual(sensitiveField({ type: "date", name: "card_expires", ...free }), "");
});

test("ticking a checkbox or radio is not asked, whatever its label; in a dialog it still is", () => {
  const box = { label: "delete_repo Delete repositories", kind: "button", isLink: false, isField: false, submits: false, control: "input:checkbox" };
  assert.equal(confirmReason({ cmd: "click", element: box }), "");
  assert.equal(confirmReason({ cmd: "click", element: { ...box, control: "input:radio", label: "購入する" } }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: { ...box, inDialog: true } }), "");
  assert.notEqual(confirmReason({ cmd: "click", element: { ...box, control: "button" } }), "");
});

test("agent chat lines: fenced code becomes its own block; nothing is parsed as markup", async () => {
  const { textBlocks } = await import("../../../src/scitex_browser/bridge/extension/textblocks.js");
  assert.deepEqual(textBlocks("前\n```\nsed -i 's/a/b/' f\n  x <y>\n```\n後"), [
    { code: false, text: "前" }, { code: true, text: "sed -i 's/a/b/' f\n  x <y>" }, { code: false, text: "後" }]);
  assert.deepEqual(textBlocks("ただの文"), [{ code: false, text: "ただの文" }]);
  assert.deepEqual(textBlocks("```bash\nopen"), [{ code: true, text: "open" }]);
  assert.deepEqual(textBlocks(""), []);
  const panel = await code("panel.js");
  assert.match(panel, /box\.append\(folded\("pre", "", b\.text, m\.id \+ ":" \+ i\), copy\);/);
  assert.equal(/innerHTML/.test(panel), false);
});

test("long lines fold: more than 8 lines or 600 characters; the summary is the first line and the size", async () => {
  const { isLong, foldSummary } = await import("../../../src/scitex_browser/bridge/extension/textblocks.js");
  assert.equal(isLong("a\n".repeat(8).trim()), false);
  assert.equal(isLong("a\n".repeat(9).trim()), true);
  assert.equal(isLong("x".repeat(601)), true);
  assert.equal(foldSummary("\n  Connected.\nline2\nline3"), "Connected.（全 4 行・クリックで開く）");
  assert.equal(foldSummary("y".repeat(50)).startsWith("y".repeat(40) + "…"), true);
});

test("A username field is protected when the page does not qualify as frame-free", () => {
  // Arrange
  const contexts = [{ hasFrames: true }, {}];

  // Act
  const results = contexts.map(context =>
    Boolean(sensitiveField({ ...GH, passwordInputs: 0, loginUrl: false, ...context })),
  );

  // Assert
  assert.deepEqual(results, [true, true]);
});
