// Scope guard for the SciTeX Browser Bridge. Pure functions, no chrome.* calls,
// so every rule is unit-tested with plain data (guard.test.mjs).
// Fail-closed: anything that cannot be positively confirmed is refused.
//
// An agent command is allowed only if
//   1. the operator has not paused the bridge,
//   2. the command is known (there is no eval, cookie, download or tab-create command),
//   3. a write command carries the per-run allowWrite flag,
//   4. exactly one tab group is titled GROUP_TITLE (the pinned group) and the
//      target tab's groupId, as reported by the browser, is that group,
//   5. no URL involved is on the hard denylist (denylist.js), and
//   6. the page, and any URL it is asked to navigate to, is https on a host the
//      operator has granted (chrome.permissions, read from the browser).
//
// FLOOR, which no grant changes (needsConfirm):
//   (i)   every click and fill is confirmed by the operator, one by one;
//   (ii)  every URL that hits the sensitive-keyword list is confirmed;
//   (iii) credential, payment and one-time-code fields are never read or filled.
// A time-boxed grant removes exactly one prompt: a navigation (GET) inside the
// granted origin to a URL that does not hit the sensitive-keyword list.

import { deniedCategory, deniedHostCategory } from "./denylist.js";

export const GROUP_TITLE = "SciTeX Agents";

export const READ_COMMANDS = ["list", "open", "snapshot", "wait"];
export const WRITE_COMMANDS = ["click", "fill"];

// ------------------------------------------------------------------ allowlist
// The allowlist IS the set of origins Chrome reports as granted to this
// extension (chrome.permissions.getAll). Chrome itself hides every other
// site's URL and content from it. One pattern form is accepted: https://host/*
export function hostsFromPatterns(patterns) {
  const out = new Set();
  for (const p of patterns || []) {
    const m = /^https:\/\/([a-z0-9-]+(\.[a-z0-9-]+)+)\/\*$/.exec(String(p).toLowerCase());
    if (m) out.add(m[1]);
  }
  return [...out];
}

export function hostAllowed(url, allowedHosts) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  if (u.port) return false;
  const host = u.hostname.toLowerCase();
  return (allowedHosts || []).some((s) => host === String(s).toLowerCase());
}

// What the operator typed in the "add a site" box -> the one origin to ask
// Chrome for. Accepts a host name or an https URL. Refuses hard-denied sites
// before Chrome is even asked.
export function parseSite(input) {
  let text = String(input || "").trim().toLowerCase();
  if (!text) return { error: "empty" };
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(text)) {
    if (!text.startsWith("https://")) return { error: "https only" };
  } else {
    text = "https://" + text;
  }
  let u;
  try {
    u = new URL(text);
  } catch {
    return { error: "not a host name" };
  }
  if (u.username || u.password || u.port) return { error: "plain https host only" };
  const host = u.hostname;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^[0-9.]+$/.test(host)) {
    return { error: "not a host name" };
  }
  const category = deniedHostCategory(host);
  if (category) return { error: "hard-denied (" + category + ")", denied: category };
  return { host, pattern: "https://" + host + "/*" };
}

// ---------------------------------------------------------------- tab group
// groups: what chrome.tabGroups.query({}) returned. The agent group is pinned
// only when exactly one group carries the title; two such groups are ambiguous
// and nothing is allowed until the operator removes one.
export function resolvePinnedGroup(groups) {
  const hits = (groups || []).filter((g) => g && g.title === GROUP_TITLE && Number.isInteger(g.id) && g.id >= 0);
  return hits.length === 1 ? hits[0].id : null;
}

// tab:   chrome.tabs.Tab-like, read from the browser  { id, groupId, url }
// group: chrome.tabGroups.TabGroup-like, read from the browser for tab.groupId
export function tabInAgentGroup(tab, group, pinnedGroupId) {
  if (!Number.isInteger(pinnedGroupId) || pinnedGroupId < 0) return false;
  if (!tab || !Number.isInteger(tab.groupId) || tab.groupId < 0) return false;
  if (tab.groupId !== pinnedGroupId) return false;
  if (!group || group.id !== pinnedGroupId) return false;
  return group.title === GROUP_TITLE;
}

// Without an explicit tab id the only acceptable default is "the one tab in
// the group". Never the active tab, never the most recent one.
export function soleTab(tabsInGroup) {
  return Array.isArray(tabsInGroup) && tabsInGroup.length === 1 ? tabsInGroup[0] : null;
}

// ------------------------------------------------------------ sensitive URLs
// Pages where even reading is confirmed by the operator, action by action:
// payment, card, billing, domain transfer, registrant/WHOIS, cancellation,
// and every verb that names a change. Broadened with the verbs seen in the
// Onamae Navi menus (名義変更, 移管, 付け替え, 解除, 申請, 廃止, 追加, 設定, ロック …).
const SENSITIVE = new RegExp([
  "pay|card|credit|billing|invoice|charge|price|transfer|registrant|whois|owner|contact",
  "withdraw|cancel|del(ete)?\\b|delete|remove|destroy|drop|order|apply|submit|confirm|commit|execute|exec\\b",
  "update|edit|change|modify|renew|regist|purchase|buy|cart|checkout|logout|signout|auth|token",
  "create|\\badd\\b|\\bnew\\b|setting|\\bset\\b|lock|protect|release|revoke|reset|import|export|download|upload",
  "send|post|publish|approve|accept|reject|invite|share|move|rename|restore|terminate|suspend|activate|enable|disable",
  "kaiyaku|kounyu|kakutei|moushikomi|shiharai|seikyu|meigi|ikan|taikai|henkou|koushin|sakujo|touroku",
  "kaijo|shinsei|haishi|tsuika|torikeshi|settei|tsukekae|shuppin|soushin|jikkou",
  "申込|購入|確定|解約|削除|変更|更新|支払|請求|名義|移管|退会|注文",
  "解除|申請|廃止|追加|取消|設定|付け替え|出品|送信|実行|ロック|登録",
].join("|"), "i");
export function isSensitiveUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return true; // cannot tell: treat as sensitive
  }
  let rest = u.pathname + u.search + u.hash;
  try {
    rest = decodeURIComponent(rest);
  } catch {
    return true; // undecodable: treat as sensitive
  }
  return SENSITIVE.test(u.hostname + rest);
}

// --------------------------------------------------------- time-boxed grant
// Started only from the extension's own side panel by the operator. One
// origin, one tab. Every choice is capped at GRANT_CAP_MS from its start.
export const GRANT_CAP_MS = 2 * 60 * 60 * 1000;
export const GRANT_CHOICES = { "10m": 10 * 60 * 1000, "1h": 60 * 60 * 1000, session: GRANT_CAP_MS };

export function originOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password && !u.port ? u.origin : "";
  } catch {
    return "";
  }
}

// tab/group/pinnedGroupId are read from the browser by the caller.
export function makeGrant({ choice, tab, group, pinnedGroupId, allowedHosts, now }) {
  const ms = Object.prototype.hasOwnProperty.call(GRANT_CHOICES, choice) ? GRANT_CHOICES[choice] : 0;
  if (!ms || !Number.isFinite(now)) return null;
  if (!tabInAgentGroup(tab, group, pinnedGroupId)) return null;
  const origin = originOf(tab.url);
  if (!origin || !hostAllowed(tab.url, allowedHosts) || deniedCategory(tab.url)) return null;
  return { origin, tabId: tab.id, choice, startedAt: now, expiresAt: now + Math.min(ms, GRANT_CAP_MS) };
}

// False means: clear the grant now. Checked on every command and on a timer.
export function grantValid({ grant, now, tab, group, pinnedGroupId, allowedHosts }) {
  if (!grant || typeof grant.origin !== "string" || !Number.isInteger(grant.tabId)) return false;
  if (!Number.isFinite(grant.startedAt) || !Number.isFinite(grant.expiresAt)) return false;
  if (!(now >= grant.startedAt && now < grant.expiresAt)) return false;
  if (grant.expiresAt - grant.startedAt > GRANT_CAP_MS) return false;
  if (!tab || tab.id !== grant.tabId) return false;
  if (!tabInAgentGroup(tab, group, pinnedGroupId)) return false;
  if (originOf(tab.url) !== grant.origin) return false; // the tab left the origin
  if (!hostAllowed(tab.url, allowedHosts) || deniedCategory(tab.url)) return false;
  return true;
}

// Does a valid grant cover this command? Only a navigation that stays inside
// the origin and does not hit the sensitive-keyword list.
export function grantCovers({ grantOk, grant, cmd, tab, targetUrl }) {
  if (grantOk !== true || !grant || cmd !== "open") return false;
  if (!tab || tab.id !== grant.tabId) return false;
  if (originOf(targetUrl) !== grant.origin) return false;
  return !isSensitiveUrl(targetUrl);
}

// Returns "" when no confirmation is needed, else the reason shown to him.
export function needsConfirm({ cmd, tabUrl, targetUrl, covered }) {
  if (WRITE_COMMANDS.includes(cmd)) return "write action"; // floor (i)
  if (cmd === "list") return "";
  if (cmd === "open") {
    if (isSensitiveUrl(targetUrl)) return "navigation to a sensitive page"; // floor (ii)
    return covered === true ? "" : "navigation";
  }
  if (READ_COMMANDS.includes(cmd)) return isSensitiveUrl(tabUrl) ? "action on a sensitive page" : ""; // floor (ii)
  return "unclassified action"; // anything not known to be a plain read is confirmed
}

// -------------------------------------------------------------------- fields
// Form fields an agent may read the value of, or fill. A reviewed allowlist per
// site, matched on the field's name or id. Every other field is hidden in
// snapshots and refused by fill, whatever it is called (ninsho, memberId, ...).
export const SAFE_FIELDS = {
  "onamae.com": ["aiSearchText"],
};

export function safeFieldsFor(url, allowedHosts) {
  if (!hostAllowed(url, allowedHosts)) return [];
  const host = new URL(url).hostname.toLowerCase();
  const out = [];
  for (const [site, names] of Object.entries(SAFE_FIELDS)) {
    if (host === site || host.endsWith("." + site)) out.push(...names);
  }
  return out;
}

export function fieldAllowed(field, safeNames) {
  if (!field || !Array.isArray(safeNames)) return false;
  const type = String(field.type || "text").toLowerCase();
  if (["password", "hidden", "file"].includes(type)) return false;
  return [field.name, field.id].some((v) => typeof v === "string" && v.length > 0 && safeNames.includes(v));
}

// ----------------------------------------------------------------- authorize
const deny = (reason) => ({ ok: false, reason });
const NOT_IN_GROUP = 'tab is not in the "' + GROUP_TITLE + '" group';
const hardDenied = (category) => deny("hard-denied site (" + category + "): agents never operate it, whatever is granted");

export function authorize({ cmd, allowWrite, paused, tab, group, pinnedGroupId, allowedHosts, targetUrl }) {
  if (paused !== false) return deny("paused by the operator");
  const isWrite = WRITE_COMMANDS.includes(cmd);
  if (!isWrite && !READ_COMMANDS.includes(cmd)) return deny("unknown command: " + cmd);
  if (isWrite && allowWrite !== true) {
    return deny(cmd + " needs the per-run write permission (--allow-write)");
  }
  if (!Number.isInteger(pinnedGroupId) || pinnedGroupId < 0) {
    return deny('no single tab group named "' + GROUP_TITLE + '" exists; the operator creates it by hand');
  }
  if (cmd === "list") return { ok: true };
  if (tab == null) return deny("no target tab: put one tab in the group, or pass --tab");
  if (!tabInAgentGroup(tab, group, pinnedGroupId)) return deny(NOT_IN_GROUP);
  // Hard denylist: the enforcement point for every command. A tab whose URL
  // Chrome hides from us (site not granted) has no URL to test and is refused
  // by the allowlist check below.
  if (typeof tab.url === "string" && tab.url) {
    const c = deniedCategory(tab.url);
    if (c) return hardDenied(c);
  }
  if (cmd === "open") {
    const c = deniedCategory(targetUrl);
    if (c) return hardDenied(c);
    if (!hostAllowed(targetUrl, allowedHosts)) return deny("URL is not https on a site the operator has granted");
    return { ok: true }; // navigating a tab that is already in the group
  }
  if (!hostAllowed(tab.url, allowedHosts)) return deny("page is not https on a site the operator has granted");
  return { ok: true };
}

// ---------------------------------------------------------------------- chat
// Operator controls (pairing, pause, grant, chat, answers to prompts) are
// accepted only from the extension's own panel page: never from a script
// injected into a web page (its sender.url is the page's URL), a web page or
// another extension. panel.html is not web-accessible, so no page can frame it.
export function isPanelSender(sender, runtimeId, panelUrl) {
  if (!sender || sender.id !== runtimeId) return false;
  if (sender.frameId != null && sender.frameId !== 0) return false;
  if (typeof panelUrl !== "string" || !panelUrl.startsWith("chrome-extension://")) return false;
  if (sender.origin != null && !panelUrl.startsWith(String(sender.origin) + "/")) return false;
  return typeof sender.url === "string" &&
    (sender.url === panelUrl || sender.url.startsWith(panelUrl + "?") || sender.url.startsWith(panelUrl + "#"));
}

export const CHAT_MAX = 2000;
export function cleanChatText(text) {
  if (typeof text !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, CHAT_MAX);
}

// ---------------------------------------------------------------------- audit
// What may be written to logs for a command: never typed values.
export function auditRecord(cmd, args, result, url, agent) {
  const strip = (u) => (typeof u === "string" ? u.split("#")[0].split("?")[0] : undefined);
  const rec = { ts: new Date().toISOString(), cmd, ok: !!(result && result.ok) };
  if (agent) rec.agent = String(agent).slice(0, 60);
  if (args && args.selector) rec.selector = String(args.selector).slice(0, 200);
  if (args && typeof args.value === "string") rec.valueLength = args.value.length;
  if (args && args.url) rec.target = strip(args.url);
  if (url) rec.url = strip(url);
  if (result && result.auto) rec.auto = true; // ran under a time-boxed grant, no prompt
  if (result && !result.ok) rec.error = String(result.error || "").slice(0, 200);
  return rec;
}
