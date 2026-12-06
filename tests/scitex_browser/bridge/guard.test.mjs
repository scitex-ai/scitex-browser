import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  GROUP_TITLE, READ_COMMANDS, WRITE_COMMANDS, authorize, hostAllowed, hostsFromPatterns,
  resolvePinnedGroup, tabInAgentGroup, soleTab, isSensitiveUrl, needsConfirm, auditRecord,
  SAFE_FIELDS, safeFieldsFor, fieldAllowed, parseSite, makeGrant, grantValid, grantCovers,
  GRANT_CAP_MS, GRANT_CHOICES, isPanelSender, cleanChatText, CHAT_MAX,
} from "../../../src/scitex_browser/bridge/extension/guard.js";
import { deniedCategory, deniedHostCategory } from "../../../src/scitex_browser/bridge/extension/denylist.js";

const hosts = ["navi.onamae.com", "www.onamae.com", "onamae.com"];
const PIN = 7;
const agentGroup = { id: PIN, title: GROUP_TITLE };
const agentTab = { id: 100, groupId: PIN, url: "https://navi.onamae.com/top" };
const base = { allowWrite: false, paused: false, allowedHosts: hosts, pinnedGroupId: PIN };
const TAB_COMMANDS = ["open", "snapshot", "wait", "click", "fill"];
const src = (name) => readFile(new URL("../../../src/scitex_browser/bridge/extension/" + name, import.meta.url), "utf8");

// ------------------------------------------------------------ pinned group
test("pin: exactly one group with the exact title", () => {
  assert.equal(resolvePinnedGroup([{ id: 3, title: "Work" }, agentGroup]), PIN);
});

test("pin: none, or two groups with the title, pins nothing (fail closed)", () => {
  assert.equal(resolvePinnedGroup([]), null);
  assert.equal(resolvePinnedGroup(undefined), null);
  assert.equal(resolvePinnedGroup([{ id: 3, title: "Work" }]), null);
  assert.equal(resolvePinnedGroup([agentGroup, { id: 8, title: GROUP_TITLE }]), null);
  assert.equal(resolvePinnedGroup([{ id: -1, title: GROUP_TITLE }]), null);
  assert.equal(resolvePinnedGroup([{ id: "7", title: GROUP_TITLE }]), null);
});

test("pin: near-miss titles do not count", () => {
  for (const title of ["scitex agents", "SciTeX Agents ", "SciTeX Agents 2", "", undefined]) {
    assert.equal(resolvePinnedGroup([{ id: 4, title }]), null, String(title));
  }
});

// ------------------------------------------------------------ group scope
test("tab in the pinned group is in scope", () => {
  assert.equal(tabInAgentGroup(agentTab, agentGroup, PIN), true);
});

test("ungrouped tab is out of scope", () => {
  assert.equal(tabInAgentGroup({ id: 1, groupId: -1, url: "https://navi.onamae.com/" }, null, PIN), false);
});

test("tab in another group is out of scope, whatever group object is passed", () => {
  const other = { id: 2, groupId: 9, url: "https://navi.onamae.com/" };
  assert.equal(tabInAgentGroup(other, { id: 9, title: "Work" }, PIN), false);
  assert.equal(tabInAgentGroup(other, agentGroup, PIN), false); // stale/spoofed group object
  // a second group with the same title is still not the pinned one
  assert.equal(tabInAgentGroup(other, { id: 9, title: GROUP_TITLE }, PIN), false);
});

test("scope cannot be confirmed without a pin, a group or a well-formed tab", () => {
  assert.equal(tabInAgentGroup(agentTab, agentGroup, null), false);
  assert.equal(tabInAgentGroup(agentTab, agentGroup, undefined), false);
  assert.equal(tabInAgentGroup(agentTab, null, PIN), false);
  assert.equal(tabInAgentGroup(null, agentGroup, PIN), false);
  assert.equal(tabInAgentGroup({ id: 3 }, agentGroup, PIN), false);
  assert.equal(tabInAgentGroup({ id: 3, groupId: "7" }, agentGroup, PIN), false);
  // group was renamed by the operator after pinning
  assert.equal(tabInAgentGroup(agentTab, { id: PIN, title: "Mine" }, PIN), false);
});

test("every tab command is refused for a tab outside the group", () => {
  const outside = { id: 5, groupId: -1, url: "https://navi.onamae.com/top" };
  for (const cmd of TAB_COMMANDS) {
    const r = authorize({ ...base, allowWrite: true, cmd, tab: outside, group: null, targetUrl: "https://www.onamae.com/" });
    assert.equal(r.ok, false, cmd);
    assert.match(r.reason, /not in the/);
  }
});

test("being the active tab grants nothing", () => {
  const active = { id: 5, groupId: -1, active: true, highlighted: true, url: "https://navi.onamae.com/top" };
  for (const cmd of TAB_COMMANDS) {
    assert.equal(authorize({ ...base, allowWrite: true, cmd, tab: active, group: null, targetUrl: "https://www.onamae.com/" }).ok, false, cmd);
  }
});

test("membership claimed by the agent is ignored: authorize has no such input", () => {
  const outside = { id: 5, groupId: -1, url: "https://navi.onamae.com/top" };
  const r = authorize({ ...base, cmd: "snapshot", tab: outside, group: null, inGroup: true, groupId: PIN, args: { groupId: PIN } });
  assert.equal(r.ok, false);
});

test("no pinned group: everything is refused, including list", () => {
  for (const cmd of ["list", ...TAB_COMMANDS]) {
    const r = authorize({ ...base, pinnedGroupId: null, allowWrite: true, cmd, tab: agentTab, group: agentGroup, targetUrl: "https://www.onamae.com/" });
    assert.equal(r.ok, false, cmd);
  }
});

test("no default tab unless the group holds exactly one", () => {
  assert.equal(soleTab([agentTab]), agentTab);
  assert.equal(soleTab([agentTab, { id: 101, groupId: PIN, active: true }]), null);
  assert.equal(soleTab([]), null);
  assert.equal(soleTab(undefined), null);
  assert.equal(authorize({ ...base, cmd: "snapshot", tab: null, group: null }).ok, false);
});

// ------------------------------------------------------- commands and modes
test("read commands are allowed inside the group on an allowlisted page", () => {
  for (const cmd of ["snapshot", "wait"]) {
    assert.equal(authorize({ ...base, cmd, tab: agentTab, group: agentGroup }).ok, true, cmd);
  }
  assert.equal(authorize({ ...base, cmd: "list", tab: null, group: null }).ok, true);
});

test("write commands need the per-run flag, and exactly true", () => {
  for (const cmd of WRITE_COMMANDS) {
    const args = { ...base, cmd, tab: agentTab, group: agentGroup };
    assert.equal(authorize(args).ok, false);
    assert.equal(authorize({ ...args, allowWrite: "yes" }).ok, false);
    assert.equal(authorize({ ...args, allowWrite: 1 }).ok, false);
    assert.equal(authorize({ ...args, allowWrite: true }).ok, true);
  }
});

test("pause refuses everything; an unknown pause state counts as paused", () => {
  for (const paused of [true, undefined, null, "false"]) {
    for (const cmd of ["list", ...TAB_COMMANDS]) {
      const r = authorize({ ...base, paused, allowWrite: true, cmd, tab: agentTab, group: agentGroup, targetUrl: "https://www.onamae.com/" });
      assert.equal(r.ok, false, cmd + " paused=" + String(paused));
      assert.match(r.reason, /paused/);
    }
  }
});

test("there is no command to create, move, close, capture or script freely", () => {
  const all = [...READ_COMMANDS, ...WRITE_COMMANDS].sort();
  assert.deepEqual(all, ["click", "fill", "list", "open", "snapshot", "wait"]);
  for (const cmd of ["eval", "cookies", "download", "screenshot", "close", "new-tab", "group", "move", "", undefined]) {
    const r = authorize({ ...base, allowWrite: true, cmd, tab: agentTab, group: agentGroup });
    assert.equal(r.ok, false, String(cmd));
  }
});

// ------------------------------------------------------------- allowlist
test("page on a non-allowlisted host is refused even inside the group", () => {
  const bank = { id: 8, groupId: PIN, url: "https://shop.example.jp/account" };
  for (const cmd of ["snapshot", "wait", "click", "fill"]) {
    assert.equal(authorize({ ...base, allowWrite: true, cmd, tab: bank, group: agentGroup }).ok, false, cmd);
  }
  // the agent may navigate that tab back to an allowed site
  assert.equal(authorize({ ...base, cmd: "open", tab: bank, group: agentGroup, targetUrl: "https://www.onamae.com/" }).ok, true);
});

test("a tab whose URL Chrome hides from the extension is refused", () => {
  const hidden = { id: 9, groupId: PIN }; // no host permission => no url
  for (const cmd of ["snapshot", "wait", "click", "fill"]) {
    assert.equal(authorize({ ...base, allowWrite: true, cmd, tab: hidden, group: agentGroup }).ok, false, cmd);
  }
});

test("open: only https on allowlisted hosts, and only in a group tab", () => {
  const ok = (u) => authorize({ ...base, cmd: "open", tab: agentTab, group: agentGroup, targetUrl: u }).ok;
  assert.equal(ok("https://www.onamae.com/"), true);
  assert.equal(ok("https://onamae.com/"), true);
  for (const u of ["http://www.onamae.com/", "https://example.com/", "https://onamae.com.evil.example/",
    "https://evilonamae.com/", "https://user:pw@www.onamae.com/", "https://www.onamae.com:8443/",
    "https://sub.www.onamae.com/", "https://other.onamae.com/", "javascript:alert(1)",
    "chrome://settings", "file:///C:/Users", "data:text/html,x", undefined]) {
    assert.equal(ok(u), false, String(u));
  }
  // open never creates a tab: without a group tab it is refused
  assert.equal(authorize({ ...base, cmd: "open", tab: null, group: null, targetUrl: "https://www.onamae.com/" }).ok, false);
});

test("allowlist comes from the origins Chrome reports as granted; broad patterns grant nothing", () => {
  assert.deepEqual(hostsFromPatterns(["https://navi.onamae.com/*", "https://www.onamae.com/*"]), ["navi.onamae.com", "www.onamae.com"]);
  for (const p of ["<all_urls>", "*://*/*", "https://*/*", "http://navi.onamae.com/*", "https://*.com/*", "https://*.onamae.com/*",
    "https://navi.onamae.com/path", "https://com/*", "chrome-extension://abc/*"]) {
    assert.deepEqual(hostsFromPatterns([p]), [], p);
  }
  assert.deepEqual(hostsFromPatterns(undefined), []);
  assert.equal(hostAllowed("https://a.example/", [""]), false);
  assert.equal(hostAllowed("https://a.example/", ["."]), false);
  assert.equal(hostAllowed("https://a.example/", undefined), false);
  assert.equal(hostAllowed("https://NAVI.ONAMAE.COM/", ["Navi.Onamae.com"]), true);
  assert.equal(hostAllowed("https://navi.onamae.com/", ["onamae.com"]), false); // one origin, not its subdomains
});

// ----------------------------------------------------- operator confirmation
test("every write needs the operator's confirmation", () => {
  for (const cmd of WRITE_COMMANDS) {
    assert.notEqual(needsConfirm({ cmd, tabUrl: "https://www.onamae.com/" }), "", cmd);
  }
});

test("sensitive pages need confirmation for reads and for navigation", () => {
  for (const u of ["https://navi.onamae.com/payment/method", "https://navi.onamae.com/domain/transfer",
    "https://navi.onamae.com/whois/edit", "https://navi.onamae.com/account/creditcard",
    "https://navi.onamae.com/domain/setting/registrant", "https://navi.onamae.com/x?next=billing", "not a url"]) {
    assert.equal(isSensitiveUrl(u), true, u);
    assert.notEqual(needsConfirm({ cmd: "snapshot", tabUrl: u }), "", u);
    assert.notEqual(needsConfirm({ cmd: "wait", tabUrl: u }), "", u);
    assert.notEqual(needsConfirm({ cmd: "open", tabUrl: "https://www.onamae.com/", targetUrl: u }), "", u);
  }
});

test("ordinary pages are READ without a prompt", () => {
  for (const u of ["https://www.onamae.com/", "https://navi.onamae.com/login", "https://navi.onamae.com/top"]) {
    assert.equal(isSensitiveUrl(u), false, u);
    assert.equal(needsConfirm({ cmd: "snapshot", tabUrl: u }), "");
    assert.equal(needsConfirm({ cmd: "wait", tabUrl: u }), "");
  }
  assert.equal(needsConfirm({ cmd: "list" }), "");
});

test("MUST-FIX 1: every navigation needs the operator, whatever the URL says", () => {
  const urls = ["https://www.onamae.com/", "https://navi.onamae.com/top", "https://navi.onamae.com/a/b?x=1",
    "https://navi.onamae.com/domain/12345/del", "https://navi.onamae.com/x?do=remove",
    "https://navi.onamae.com/zzz", "https://navi.onamae.com/%E8%A7%A3%E7%B4%84", undefined, ""];
  for (const u of urls) {
    assert.notEqual(needsConfirm({ cmd: "open", tabUrl: "https://www.onamae.com/", targetUrl: u }), "", String(u));
  }
});

test("MUST-FIX 1: the keywords the reviewer listed are sensitive, in path, query and Japanese", () => {
  for (const w of ["del", "delete", "remove", "order", "confirm", "kaiyaku", "kounyu", "kakutei",
    "申込", "購入", "確定", "解約", "削除", "変更", "更新", "支払", "logout", "cancel", "transfer", "renew"]) {
    assert.equal(isSensitiveUrl("https://navi.onamae.com/x/" + w), true, w + " in path");
    assert.equal(isSensitiveUrl("https://navi.onamae.com/x?act=" + encodeURIComponent(w)), true, w + " in query");
    assert.equal(isSensitiveUrl("https://navi.onamae.com/x#" + w), true, w + " in fragment");
  }
  assert.equal(isSensitiveUrl("https://navi.onamae.com/%E0%A4%A"), true); // undecodable
});

test("MUST-FIX 1: a click is a write, so a link that navigates needs --allow-write AND a prompt", () => {
  const link = { ...base, cmd: "click", tab: agentTab, group: agentGroup };
  assert.equal(authorize(link).ok, false);                       // read-only run: refused outright
  assert.match(authorize(link).reason, /allow-write/);
  assert.equal(authorize({ ...link, allowWrite: true }).ok, true);
  assert.notEqual(needsConfirm({ cmd: "click", tabUrl: "https://navi.onamae.com/top" }), ""); // then prompted
  // nothing but list/snapshot/wait on an ordinary page ever runs without a prompt
  for (const cmd of ["open", "click", "fill", "follow", "submit", "press", undefined]) {
    assert.notEqual(needsConfirm({ cmd, tabUrl: "https://navi.onamae.com/top", targetUrl: "https://navi.onamae.com/top" }), "", String(cmd));
  }
});

// ------------------------------------------------- safe-field allowlist
test("fields: only reviewed names are readable/fillable; everything else is refused", () => {
  const safe = safeFieldsFor("https://www.onamae.com/", hosts);
  assert.deepEqual(safe, SAFE_FIELDS["onamae.com"]);
  assert.equal(fieldAllowed({ name: "aiSearchText", type: "text" }, safe), true);
  assert.equal(fieldAllowed({ id: "aiSearchText" }, safe), true);
  for (const f of [{ name: "ninsho" }, { name: "ワンタイム" }, { name: "memberId" }, { name: "loginId" },
    { name: "loginPassword", type: "password" }, { name: "cardNo" }, { name: "q" }, { name: "" }, {}, null,
    { name: "aiSearchText", type: "password" }, { name: "aiSearchText", type: "hidden" },
    { name: "aiSearchText", type: "file" }, { name: "AISEARCHTEXT" }, { name: "aiSearchText2" }]) {
    assert.equal(fieldAllowed(f, safe), false, JSON.stringify(f));
  }
});

test("fields: no safe list off the allowlist, and a missing list allows nothing", () => {
  assert.deepEqual(safeFieldsFor("https://example.com/", hosts), []);
  assert.deepEqual(safeFieldsFor("http://www.onamae.com/", hosts), []);
  assert.deepEqual(safeFieldsFor(undefined, hosts), []);
  assert.equal(fieldAllowed({ name: "aiSearchText" }, undefined), false);
  assert.equal(fieldAllowed({ name: "aiSearchText" }, []), false);
});

test("fields: the page script hides and refuses by the allowlist, not by a name denylist alone", async () => {
  const code = await src("page.js");
  assert.match(code, /if \(!safe\(el\) \|\| sensitive\(el\)\) o\.value = "\[HIDDEN\]"/);
  assert.match(code, /if \(!fieldSafe\(el\)\) return \{ ok: false/);
  const bg = await src("background.js");
  assert.match(bg, /cmd === "fill" && !d\.safe/);
});

// --------------------------------------------------------------- audit
test("audit record never carries a typed value or a query string", () => {
  const rec = auditRecord("fill", { selector: "#q", value: "hunter2-secret" }, { ok: true },
    "https://navi.onamae.com/x?token=abc#f", "affairs");
  const s = JSON.stringify(rec);
  assert.equal(s.includes("hunter2"), false);
  assert.equal(s.includes("token=abc"), false);
  assert.equal(rec.valueLength, 14);
  assert.equal(rec.url, "https://navi.onamae.com/x");
  assert.equal(rec.agent, "affairs");
  assert.ok(rec.ts && rec.cmd === "fill");
});

// ------------------------------------------------- manifest and source bans
test("manifest: minimal permissions, no site granted at install", async () => {
  const m = JSON.parse(await src("manifest.json"));
  assert.deepEqual([...m.permissions].sort(), ["alarms", "scripting", "sidePanel", "storage", "tabGroups"]);
  const banned = ["debugger", "cookies", "history", "webRequest", "webRequestBlocking", "declarativeNetRequest",
    "downloads", "management", "nativeMessaging", "tabs", "activeTab", "<all_urls>", "clipboardRead", "tabCapture"];
  for (const b of banned) {
    assert.equal(m.permissions.includes(b), false, b);
    assert.equal(JSON.stringify(m).includes('"' + b + '"'), false, b);
  }
  // Nothing is granted by installing or updating: every site is added by the
  // operator's own click (chrome.permissions.request), https only.
  assert.equal(m.host_permissions, undefined);
  assert.deepEqual(m.optional_host_permissions, ["https://*/*"]);
  assert.deepEqual(hostsFromPatterns(m.optional_host_permissions), []);
  assert.equal(m.action.default_popup, undefined);
  assert.deepEqual(m.side_panel, { default_path: "panel.html" });
  for (const k of ["optional_permissions", "host_permissions", "content_scripts",
    "externally_connectable", "web_accessible_resources"]) {
    assert.equal(m[k], undefined, k);
  }
});

test("service worker source never creates, moves or groups tabs, nor uses CDP", async () => {
  const code = (await src("background.js")).replace(/^\s*\/\/.*$/gm, "");
  for (const api of ["chrome.tabs.create", "chrome.tabs.group", "chrome.tabs.ungroup", "chrome.tabs.move",
    "chrome.tabs.remove", "chrome.tabGroups.move", "chrome.debugger", "chrome.cookies", "chrome.history",
    "chrome.downloads", "chrome.webRequest", "chrome.management", "connectNative", "sendNativeMessage",
    "captureVisibleTab", "active: true", "eval(", "new Function", "chrome.windows"]) {
    assert.equal(code.includes(api), false, api);
  }
  // tabGroups.update is used for the colour indicator only: never title, never collapsed
  for (const m of code.matchAll(/chrome\.tabGroups\.update\(([^)]*)\)/g)) {
    assert.match(m[1], /^\s*\w+(\.\w+)?,\s*\{\s*color\s*\}\s*$/, m[0]);
  }
  // MUST-FIX 2: no secret is read from a file in the extension folder
  for (const name of ["background.js", "panel.js", "panel.html", "page.js", "guard.js", "denylist.js", "config.js", "manifest.json"]) {
    const text = await src(name);
    assert.equal(text.includes("token.json"), false, name);
    assert.equal(/getURL\([^)]*json/.test(text), false, name);
  }
  assert.match(code, /crypto\.getRandomValues\(new Uint8Array\(32\)\)/);
  // the only outbound connection is the loopback bridge
  const urls = [...code.matchAll(/["'`](wss?|https?):\/\/[^"'`]*/g)].map((m) => m[0].slice(1));
  assert.deepEqual(urls, ["ws://127.0.0.1:"]);
});

// =========================================================== v2: hard denylist
const DENIED = {
  banking: ["https://direct.smbc.co.jp/", "https://www.rakuten-bank.co.jp/", "https://bank.example.jp/",
    "https://netbank.example.com/login", "https://www.mybank-example.com/", "https://ib.example.co.jp/"],
  payments: ["https://dashboard.stripe.com/", "https://www.paypal.com/myaccount", "https://pay.example.com/",
    "https://www.smbc-card.com/", "https://checkout.example.org/", "https://card.example.jp/"],
  "password manager": ["https://my.1password.com/", "https://vault.bitwarden.com/", "https://lastpass.com/",
    "https://passwords.google.com/", "https://vault.example.com/"],
  webmail: ["https://mail.google.com/mail/u/0/", "https://outlook.office.com/mail/", "https://outlook.live.com/",
    "https://webmail.onamae.ne.jp/", "https://mail.example.co.jp/", "https://webmail3.example.com/", "https://app.fastmail.com/"],
  "cloud or developer console": ["https://console.aws.amazon.com/", "https://us-east-1.console.aws.amazon.com/",
    "https://console.cloud.google.com/", "https://portal.azure.com/", "https://github.com/settings/tokens",
    "https://gitlab.com/-/profile", "https://dash.cloudflare.com/", "https://console.example.com/"],
  "sign-in provider": ["https://accounts.google.com/", "https://login.microsoftonline.com/", "https://appleid.apple.com/"],
};

for (const [category, urls] of Object.entries(DENIED)) {
  test("denylist: " + category + " is hard-denied", () => {
    for (const u of urls) {
      assert.equal(deniedCategory(u), category, u);
      assert.equal(deniedHostCategory(new URL(u).hostname.toUpperCase() + "."), category, u + " (case, trailing dot)");
    }
  });
}

test("denylist: ordinary sites are not denied; unparseable input is", () => {
  for (const u of ["https://navi.onamae.com/domain", "https://www.onamae.com/", "https://example.com/",
    "https://www.kkj.go.jp/", "https://www.amazon.co.jp/", "https://www.google.com/search?q=x"]) {
    assert.equal(deniedCategory(u), "", u);
  }
  for (const u of ["not a url", "", undefined, "https://localhost/", "https:///x"]) {
    assert.notEqual(deniedCategory(u), "", String(u));
  }
});

test("denylist ENFORCEMENT POINT: authorize() refuses a denied site on every command, even when it is granted", () => {
  for (const urls of Object.values(DENIED)) {
    for (const u of urls) {
      const host = new URL(u).hostname;
      const granted = [...hosts, host]; // the operator granted it anyway
      const tab = { id: 100, groupId: PIN, url: u };
      for (const cmd of TAB_COMMANDS) {
        const r = authorize({ ...base, allowedHosts: granted, allowWrite: true, cmd, tab, group: agentGroup, targetUrl: "https://www.onamae.com/" });
        assert.equal(r.ok, false, cmd + " on " + u);
        assert.match(r.reason, /hard-denied/, cmd + " on " + u);
      }
      // and it cannot be navigated TO from an allowed page
      const r = authorize({ ...base, allowedHosts: granted, cmd: "open", tab: agentTab, group: agentGroup, targetUrl: u });
      assert.equal(r.ok, false, "open " + u);
      assert.match(r.reason, /hard-denied/);
    }
  }
});

test("denylist: the service worker has one decision function and calls it before and after any prompt", async () => {
  const bg = (await src("background.js")).replace(/^\s*\/\/.*$/gm, "");
  assert.equal([...bg.matchAll(/\bauthorize\(/g)].length, 1); // only inside check()
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.equal([...handle.matchAll(/await check\(msg, args\)/g)].length, 2);
  assert.ok(handle.indexOf("await check(msg, args)") < handle.indexOf("askOperator("));
  assert.ok(handle.lastIndexOf("await check(msg, args)") > handle.indexOf("askOperator("));
  assert.ok(handle.lastIndexOf("await check(msg, args)") < handle.indexOf("switch (cmd)"));
  // no switch that skips the denylist exists anywhere
  for (const name of ["background.js", "guard.js", "denylist.js", "panel.js"]) {
    assert.equal(/skipDeny|allowDenied|denylistOff|overrideDeny/i.test(await src(name)), false, name);
  }
});

test("denylist: a denied site cannot even be asked for, nor granted a time box", () => {
  for (const s of ["mail.google.com", "https://github.com/", "stripe.com", "www.smbc.co.jp", "vault.bitwarden.com"]) {
    const r = parseSite(s);
    assert.ok(r.error && r.denied, s);
    assert.equal(r.pattern, undefined, s);
  }
  const tab = { id: 100, groupId: PIN, url: "https://github.com/" };
  assert.equal(makeGrant({ choice: "10m", tab, group: agentGroup, pinnedGroupId: PIN, allowedHosts: ["github.com"], now: 1000 }), null);
});

// ============================================================ v2: adding sites
test("sites: one https origin per request, typed by the operator", () => {
  assert.deepEqual(parseSite("navi.onamae.com"), { host: "navi.onamae.com", pattern: "https://navi.onamae.com/*" });
  assert.deepEqual(parseSite("  https://Navi.Onamae.com/domain?x=1 "), { host: "navi.onamae.com", pattern: "https://navi.onamae.com/*" });
  for (const s of ["", "   ", "http://navi.onamae.com", "ftp://x.example", "*", "*.onamae.com", "https://*/*", "<all_urls>",
    "localhost", "127.0.0.1", "192.168.1.10", "user:pw@navi.onamae.com", "navi.onamae.com:8443", "com", "a b.example"]) {
    const r = parseSite(s);
    assert.ok(r.error, JSON.stringify(s));
    assert.equal(r.pattern, undefined, JSON.stringify(s));
  }
});

test("sites: the panel asks Chrome only inside a click handler, with parseSite's single pattern", async () => {
  const panel = await src("panel.js");
  assert.equal([...panel.matchAll(/chrome\.permissions\.request\(/g)].length, 1);
  assert.match(panel, /chrome\.permissions\.request\(\{ origins: \[site\.pattern\] \}\)/);
  const bg = await src("background.js");
  assert.equal(bg.includes("permissions.request"), false); // never from the worker, so never from an agent command
});

// ======================================================== v2: time-boxed grant
const T0 = 1_700_000_000_000;
const mk = (choice, extra = {}) => makeGrant({ choice, tab: agentTab, group: agentGroup, pinnedGroupId: PIN, allowedHosts: hosts, now: T0, ...extra });
const valid = (grant, extra = {}) => grantValid({ grant, now: T0 + 1000, tab: agentTab, group: agentGroup, pinnedGroupId: PIN, allowedHosts: hosts, ...extra });

test("grant: three choices, one origin, one tab, never longer than 2 hours", () => {
  assert.equal(GRANT_CAP_MS, 2 * 60 * 60 * 1000);
  assert.deepEqual(Object.keys(GRANT_CHOICES).sort(), ["10m", "1h", "session"]);
  const g = mk("10m");
  assert.deepEqual(g, { origin: "https://navi.onamae.com", tabId: 100, choice: "10m", startedAt: T0, expiresAt: T0 + 600_000 });
  assert.equal(mk("1h").expiresAt, T0 + 3_600_000);
  assert.equal(mk("session").expiresAt, T0 + GRANT_CAP_MS); // "until I pause" still ends at the cap
  for (const c of Object.keys(GRANT_CHOICES)) assert.ok(mk(c).expiresAt - T0 <= GRANT_CAP_MS, c);
  for (const c of ["24h", "forever", "", undefined, 600000, "__proto__", "constructor"]) assert.equal(mk(c), null, String(c));
});

test("grant: only for a tab in the group, on a granted site", () => {
  assert.equal(mk("10m", { tab: { id: 5, groupId: -1, url: "https://navi.onamae.com/" }, group: null }), null);
  assert.equal(mk("10m", { tab: { id: 5, groupId: 9, url: "https://navi.onamae.com/" }, group: { id: 9, title: "Work" } }), null);
  assert.equal(mk("10m", { pinnedGroupId: null }), null);
  assert.equal(mk("10m", { tab: { id: 100, groupId: PIN, url: "https://example.org/" } }), null); // not granted
  assert.equal(mk("10m", { tab: { id: 100, groupId: PIN } }), null); // URL hidden by Chrome
  assert.equal(mk("10m", { tab: { id: 100, groupId: PIN, url: "http://navi.onamae.com/" } }), null);
  assert.equal(mk("10m", { now: NaN }), null);
});

test("grant: ends on expiry, tab leaving the origin, the group or the granted list", () => {
  const g = mk("10m");
  assert.equal(valid(g), true);
  assert.equal(valid(g, { now: g.expiresAt }), false);
  assert.equal(valid(g, { now: g.expiresAt + 1 }), false);
  assert.equal(valid(g, { now: T0 - 1 }), false); // clock moved back
  assert.equal(valid(g, { tab: { ...agentTab, url: "https://www.onamae.com/" } }), false); // other origin, same site
  assert.equal(valid(g, { tab: { ...agentTab, url: "https://example.com/" } }), false);
  assert.equal(valid(g, { tab: { id: 100, groupId: PIN } }), false); // URL now hidden
  assert.equal(valid(g, { tab: { ...agentTab, groupId: -1 }, group: null }), false); // dragged out of the group
  assert.equal(valid(g, { tab: null }), false); // closed
  assert.equal(valid(g, { tab: { ...agentTab, id: 101 } }), false); // another tab
  assert.equal(valid(g, { pinnedGroupId: null }), false); // group renamed or duplicated
  assert.equal(valid(g, { allowedHosts: [] }), false); // site removed from the list
  assert.equal(valid(null), false);
  assert.equal(valid({}), false);
});

test("grant: a stored grant longer than the cap is void (no tampering past 2 hours)", () => {
  const g = { ...mk("session"), expiresAt: T0 + GRANT_CAP_MS + 1 };
  assert.equal(valid(g), false);
  assert.equal(valid({ ...mk("10m"), expiresAt: Infinity }), false);
  assert.equal(valid({ ...mk("10m"), startedAt: "0" }), false);
});

test("grant: covers ONLY a non-sensitive navigation inside its origin, in its tab", () => {
  const g = mk("1h");
  const cov = (extra) => grantCovers({ grantOk: true, grant: g, cmd: "open", tab: agentTab, targetUrl: "https://navi.onamae.com/domain", ...extra });
  assert.equal(cov({}), true);
  assert.equal(cov({ grantOk: false }), false);
  assert.equal(cov({ grantOk: "true" }), false);
  assert.equal(cov({ grant: null }), false);
  assert.equal(cov({ tab: { ...agentTab, id: 101 } }), false);
  assert.equal(cov({ targetUrl: "https://www.onamae.com/" }), false); // other origin
  assert.equal(cov({ targetUrl: "https://navi.onamae.com.evil.example/" }), false);
  assert.equal(cov({ targetUrl: "http://navi.onamae.com/domain" }), false);
  assert.equal(cov({ targetUrl: "https://navi.onamae.com/domain/delete/1" }), false); // sensitive keyword
  assert.equal(cov({ targetUrl: "https://navi.onamae.com/x?next=payment" }), false);
  assert.equal(cov({ targetUrl: undefined }), false);
  for (const cmd of ["click", "fill", "snapshot", "wait", "list", "submit", undefined]) assert.equal(cov({ cmd }), false, String(cmd));
});

test("FLOOR (i): every click and fill is prompted, grant or no grant", () => {
  for (const cmd of WRITE_COMMANDS) {
    for (const covered of [true, false, undefined]) {
      assert.equal(needsConfirm({ cmd, tabUrl: "https://navi.onamae.com/top", covered }), "write action", cmd);
    }
  }
});

test("FLOOR (ii): a URL that hits the keyword list is prompted, grant or no grant", () => {
  for (const u of ["https://navi.onamae.com/payment", "https://navi.onamae.com/domain/setting/renew/1",
    "https://navi.onamae.com/x?act=%E8%A7%A3%E7%B4%84", "https://navi.onamae.com/whois"]) {
    assert.notEqual(needsConfirm({ cmd: "open", tabUrl: "https://navi.onamae.com/top", targetUrl: u, covered: true }), "", u);
    assert.notEqual(needsConfirm({ cmd: "snapshot", tabUrl: u, covered: true }), "", u);
    assert.notEqual(needsConfirm({ cmd: "wait", tabUrl: u, covered: true }), "", u);
  }
});

test("grant: the one prompt it removes is the plain navigation; without it the pilot rule stands", () => {
  const args = { cmd: "open", tabUrl: "https://navi.onamae.com/top", targetUrl: "https://navi.onamae.com/domain" };
  assert.equal(needsConfirm({ ...args, covered: true }), "");
  assert.equal(needsConfirm({ ...args, covered: false }), "navigation");
  assert.equal(needsConfirm({ ...args }), "navigation");
  assert.equal(needsConfirm({ ...args, covered: "yes" }), "navigation");
});

test("keywords: the Onamae Navi verbs seen in the survey are sensitive", () => {
  for (const w of ["名義変更", "移管", "付け替え", "解除", "申請", "廃止", "追加", "設定", "ロック", "登録", "出品",
    "kaijo", "shinsei", "haishi", "tsuika", "settei", "create", "setting", "lock", "send", "export", "reset"]) {
    assert.equal(isSensitiveUrl("https://navi.onamae.com/x/" + encodeURIComponent(w)), true, w);
  }
  // the list pages read in the survey stay readable without a prompt
  for (const u of ["https://navi.onamae.com/domain", "https://navi.onamae.com/domain/detail/123", "https://navi.onamae.com/mail",
    "https://navi.onamae.com/sd", "https://navi.onamae.com/domain/configuration/123"]) {
    assert.equal(isSensitiveUrl(u), false, u);
  }
});

test("grant: an agent has no way to start, extend or learn-and-extend one", async () => {
  for (const cmd of ["grant", "grant-start", "grant-stop", "pair", "pause", "resume", "chat", "chat-send", "confirm-answer", "state"]) {
    assert.equal(authorize({ ...base, allowWrite: true, cmd, tab: agentTab, group: agentGroup }).ok, false, cmd);
  }
  const bg = (await src("background.js")).replace(/^\s*\/\/.*$/gm, "");
  // operator controls live in one listener whose first statement is the sender check
  assert.equal([...bg.matchAll(/chrome\.runtime\.onMessage\.addListener/g)].length, 1);
  const listener = bg.slice(bg.indexOf("chrome.runtime.onMessage.addListener"));
  assert.match(listener, /^chrome\.runtime\.onMessage\.addListener\(\(m, sender, reply\) => \{\s*if \(!m \|\| !isPanelSender\(sender, chrome\.runtime\.id, PANEL_URL\)\) return false;/);
  for (const fn of ["startGrant(", "startPairing(", "chatSend("]) {
    const calls = [...bg.matchAll(new RegExp("(?<!function )" + fn.replace("(", "\\("), "g"))];
    assert.equal(calls.length, 1, fn);
    assert.ok(calls[0].index > bg.indexOf("chrome.runtime.onMessage.addListener"), fn + " is called only from the panel listener");
  }
  // the grant lives in session storage (gone on Chrome restart) and is cleared on pause and on pairing
  assert.equal(/storage\.local\.set\(\{ grant/.test(bg), false);
  assert.match(bg, /chrome\.storage\.session\.set\(\{ grant \}\)/);
  assert.match(bg, /clearGrant\("paused"\)/);
  assert.match(bg, /clearGrant\("pairing changed"\)/);
  assert.match(bg, /onStartup\.addListener\(\(\) => \{\s*chrome\.storage\.session\.remove\("grant"\)/);
});

// ============================================================ v2: side panel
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

test("panel: prompts never open a window, so nothing steals the pointer or the keyboard", async () => {
  for (const name of ["background.js", "panel.js"]) {
    const code = (await src(name)).replace(/^\s*\/\/.*$/gm, "");
    for (const api of ["chrome.windows", "window.open", "chrome.sidePanel.open", "chrome.notifications", ".focus("]) {
      assert.equal(code.includes(api), false, name + ": " + api);
    }
  }
  const bg = await src("background.js");
  assert.match(bg, /const CONFIRM_MS = 120000;/);
  assert.match(bg, /setTimeout\(\(\) => done\(false\), CONFIRM_MS\)/); // unanswered = refused
});

test("panel: nothing is ever inserted as HTML, and no page content reaches the chat channel", async () => {
  const panel = (await src("panel.js")).replace(/^\s*\/\/.*$/gm, "");
  for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "page.js", "executeScript"]) {
    assert.equal(panel.includes(bad), false, bad);
  }
  // the only source of an operator message is the panel's own input box
  assert.equal([...panel.matchAll(/type: "chat-send"/g)].length, 1);
  assert.match(panel, /const text = \$\("chatText"\)\.value;[\s\S]{0,80}send\(\{ type: "chat-send", text \}\)/);
  const bg = (await src("background.js")).replace(/^\s*\/\/.*$/gm, "");
  assert.equal([...bg.matchAll(/type: "chat"/g)].length, 1); // one place sends operator text to the bridge
  const chatSend = bg.slice(bg.indexOf("async function chatSend("), bg.indexOf("async function connect("));
  assert.match(chatSend, /ws\.send\(JSON\.stringify\(\{ type: "chat", text \}\)\)/);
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

test("audit: a navigation that ran under a grant is marked", () => {
  assert.equal(auditRecord("open", { url: "https://navi.onamae.com/domain?x=1" }, { ok: true, auto: true }, "https://navi.onamae.com/domain").auto, true);
  assert.equal(auditRecord("open", { url: "https://navi.onamae.com/domain" }, { ok: true }, "https://navi.onamae.com/domain").auto, undefined);
});

test("snapshot masks account numbers printed next to their label", async () => {
  const code = await src("page.js");
  const m = /\.replace\((\/\(\(\?:ID\|.*?\/gi), "\$1\[HIDDEN\]"\)/.exec(code);
  assert.ok(m, "mask expression present");
  const re = new Function("return " + m[1])();
  const mask = (s) => s.replace(re, "$1[HIDDEN]");
  assert.equal(mask("お名前ID：12345678 [ログアウト]"), "お名前ID：[HIDDEN] [ログアウト]");
  assert.equal(mask("会員番号: AB-99887766"), "会員番号: [HIDDEN]");
  assert.equal(mask("Account No: 00112233"), "Account No: [HIDDEN]");
  assert.equal(mask("契約番号 0000000 稼働中"), "契約番号 0000000 稼働中"); // table cells are left alone
});
