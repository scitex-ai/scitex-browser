// Scope guard for the SciTeX Browser Bridge (v3). Pure functions, no chrome.*
// calls, so every rule is unit-tested with plain data (guard.test.mjs).
// Fail-closed: anything that cannot be positively confirmed is refused.
//
// MODEL: the tab group is the grant. A tab the operator has placed, by hand,
// in the group titled GROUP_TITLE may be read, navigated, clicked and filled
// by a named agent without a prompt per action. Leaving the group or pausing
// ends that at once. This extension never puts a tab into a group.
//
// An agent command is allowed only if
//   1. the operator has not paused the bridge and his optional timer has not run out,
//   2. the command is known (there is no eval, cookie, download or tab-create command),
//   3. a write command carries the agent's per-run allowWrite flag,
//   4. exactly one tab group is titled GROUP_TITLE (the pinned group) and the
//      target tab's groupId, as reported by the browser, is that group,
//   5. the page, and any URL it is asked to navigate to, is plain https, and
//   6. no URL involved is on the denylist (denylist.js), unless it is a
//      tier-1 host the owner has unlocked for that tab (see OWNER UNLOCK).
//
// FLOOR, which nothing switches off, not even the operator:
//   (A) the denylist, checked on every command (authorize). Tier 2 (banking,
//       payments, password managers, sign-in providers) is never lifted.
//       Tier 1 (webmail, mail/account consoles, cloud consoles) is lifted
//       only by the owner's own button in the side panel, for one exact host
//       on one tab, for 30 minutes (unlock.js);
//   (B) credential, one-time-code and payment-card fields are never read or
//       filled, and a page showing a password box is never clicked or filled
//       (sensitiveField, FIELD_RULES; applied in page.js and background.js);
//   (C) money and irreversible actions are confirmed by him with one yes/no
//       line (confirmReason), each one by itself. Nothing silences that, for
//       any length of time: there is no "do not ask".
//
// OWNER UNLOCK: on an unlocked host (B) is unchanged, and (C) is stricter:
// every fill and every click that is not a plain link is asked, each time,
// and "not in this conversation" does not apply there.

import { urlDenial } from "./denylist.js";

export const GROUP_TITLE = "SciTeX Agents";

// The panel's header: the name and the version of the extension that is
// actually loaded (from its manifest), so the owner can see what is running.
export function panelTitle(version) {
  const v = typeof version === "string" && /^\d+(\.\d+){1,3}$/.test(version) ? version : "";
  return v ? GROUP_TITLE + " (v" + v + ")" : GROUP_TITLE;
}

export const READ_COMMANDS = ["list", "open", "snapshot", "wait"];
export const WRITE_COMMANDS = ["click", "fill"];

// -------------------------------------------------------------- host access
// Requested once, by the operator's click in the panel. Chrome then lets this
// extension see and script https pages; which pages agents may touch is
// decided here, by the group and the denylist, on every command.
export const BROAD_ORIGIN = "https://*/*";

export function accessGranted(origins) {
  return Array.isArray(origins) && origins.includes(BROAD_ORIGIN);
}

export function webUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === "https:" && !u.username && !u.password && !u.port && u.hostname.includes(".");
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

// ------------------------------------------------------------ optional timer
// A stricter mode he can switch on: agents act for N minutes, then stop until
// he starts it again. Off (null) means: while the tab is in the group.
export const ACT_CHOICES = { "15m": 15 * 60 * 1000, "60m": 60 * 60 * 1000 };

export function actDeadline(choice, now) {
  if (!Object.prototype.hasOwnProperty.call(ACT_CHOICES, choice) || !Number.isFinite(now)) return null;
  return now + ACT_CHOICES[choice];
}

// true = the timer is on and has run out (or is unreadable): refuse.
export function actExpired(actUntil, now) {
  if (actUntil == null) return false;
  return !(Number.isFinite(actUntil) && Number.isFinite(now) && now < actUntil);
}

// ------------------------------------------------------------- sign-in pages
// Signing in is the operator's alone. Used to tell him, in one chat line, that
// a site has signed him out.
// The same two patterns go to the page (FIELD_RULES.loginHost / loginPath).
const LOGIN_HOST = "(^|\\.)(login|signin|sso|auth|idp)\\d*\\.";
// a whole path segment: /login, /users/sign_in, /Login.aspx - not /blog/login-tips
const LOGIN_PATH = "(^|\\/)(log[-_]?in|sign[-_]?in|logon|sso|authenticate|reauth)(\\.[a-z0-9]+)?(\\/|$)";
export function isLoginUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (new RegExp(LOGIN_HOST, "i").test(u.hostname)) return true;
  return new RegExp(LOGIN_PATH, "i").test(u.pathname);
}

// How a site is named to the owner: by the host name its page has, and by
// nothing else. No brand names, no per-site wording, anywhere in the UI.
export function siteHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
export const signedOutLine = (host) => "このサイト（" + host + "）のログインが切れています";

// ------------------------------------------- money and irreversible actions
// MONEY: applies to everything, including a plain link and a navigation URL.
const MONEY = new RegExp([
  "pay(ment|ments)?\\b|purchase|\\bbuy|checkout|\\border|billing|\\bcharge|subscribe|unsubscribe",
  "cancel|delete|\\bdel\\b|destroy|terminate|close.?account|withdraw|transfer|renew",
  "kaiyaku|sakujo|ikan|koushin|shiharai|kounyu|moushikomi|kakutei|taikai|meigi|chumon|chuumon|kessai|haishi",
  "支払|購入|申込|申し込|確定|解約|削除|移管|名義変更|注文|決済|退会|廃止|更新|課金|振込|送金|出金|引き落と|キャンセル",
].join("|"), "i");
// ACTION: additionally applies to buttons, submit controls and script links.
const ACTION = new RegExp([
  "confirm|submit|apply|commit|execute|\\bsend\\b|publish|approve|accept|agree|register|sign.?up",
  "remove|reset|revoke|release|upgrade|downgrade|finali[sz]e|complete|proceed",
  "^\\s*(ok|yes|はい)\\s*$",
  "送信|実行|確認|同意|登録|契約する|取消|取り消|承認|公開|適用|解除|申請|リセット|完了|進む|変更する|設定する|保存",
].join("|"), "i");

// DISMISS: a dialog button with exactly one of these labels only closes the dialog.
// (Cancel / キャンセル are not here: MONEY names them, and they are asked everywhere.)
const DISMISS = /^\s*(閉じる|とじる|戻る|もどる|いいえ|やめる|×|✕|close|back|no|dismiss)\s*$/i;

export function isMoneyUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return true; // cannot tell: ask
  }
  let rest = u.pathname + u.search + u.hash;
  try {
    rest = decodeURIComponent(rest);
  } catch {
    return true; // undecodable: ask
  }
  return MONEY.test(rest);
}

// element: what page.js reports for the target of a click
//   { label, href, isLink, submits, formMethod, formAction, inDialog }
// unlocked: the host the owner unlocked for this command ("" on ordinary sites).
// Returns "" when no confirmation is needed, else the reason shown to him.
export function confirmReason({ cmd, targetUrl, element, unlocked }) {
  if (unlocked) {
    // Mail and console pages: typing and every control that is not a plain
    // link is asked, whatever its label says.
    if (cmd === "fill") return "typing on a site the owner unlocked";
    if (cmd === "click" && !(element && typeof element === "object" && element.isLink === true)) {
      return "action on a site the owner unlocked";
    }
  }
  if (cmd === "open") return isMoneyUrl(targetUrl) ? "money or irreversible page" : "";
  if (cmd === "fill") return ""; // typing changes nothing by itself; secret fields are refused elsewhere
  if (cmd !== "click") return "";
  if (!element || typeof element !== "object") return "unknown element"; // cannot tell: ask
  const label = String(element.label || "");
  if (MONEY.test(label)) return "money or irreversible action";
  if (element.isLink === true) {
    return element.href && isMoneyUrl(element.href) ? "money or irreversible page" : "";
  }
  // The button that goes on from a dialog is where a page commits: asked, whatever
  // it is called, unless its label is plainly the way out.
  if (element.inDialog === true && !DISMISS.test(label)) return "button in a dialog";
  if (ACTION.test(label)) return "action that changes something";
  if (element.submits === true) {
    if (String(element.formMethod || "").toLowerCase() === "post") return "form submission";
    if (element.formAction && isMoneyUrl(element.formAction)) return "money or irreversible action";
  }
  return "";
}

// -------------------------------------------------------------------- fields
// Fields whose value is never shown to an agent and that an agent never
// fills. The same rules are handed to the injected page functions.
// USERNAME: a name a person signs in with. Secret wherever there is something
// to sign in to; an ordinary field on a page that has none (plainUsername).
const USERNAME = "login|user.?(id|name)|ログイン";
// IDENT_OTHER: secret everywhere, whatever the page.
const IDENT_OTHER = [
    "passw|pwd|passcode|passphrase|passkey|member.?(id|no)|account.?(no|num|id)",
    "card|cvv|cvc|csc|security.?code|expir|secret|otp|one.?time|totp|mfa|2fa|verif|auth|token|\\bpin\\b|\\bcode\\b",
    "ninsho|ninshou|anshou|kouza|bangou",
    "認証|暗証|パスワード|カード|セキュリティコード|ワンタイム|確認コード|口座|有効期限|会員番号|お客様番号|秘密",
].join("|");
export const FIELD_RULES = {
  types: ["password", "hidden", "file"],
  autocomplete: "^cc-|password|username|one-time-code|webauthn",
  ident: USERNAME + "|" + IDENT_OTHER, username: USERNAME, identOther: IDENT_OTHER,
  loginHost: LOGIN_HOST, loginPath: LOGIN_PATH,
};

// A public form may ask for a user name on some other service
// with nothing to sign in to. Such a field is ordinary ONLY when all hold:
//   - it is a text input (the type and autocomplete rules have already passed);
//   - its names match USERNAME and nothing in IDENT_OTHER;
//   - the page reports no password input at all, hidden ones counted;
//   - the page's address is not a sign-in address.
// A fact the page did not report counts against it.
function plainUsername(field, type, ident) {
  return type === "text" && field.passwordInputs === 0 && field.loginUrl === false &&
    new RegExp(FIELD_RULES.username, "i").test(ident) && !new RegExp(FIELD_RULES.identOther, "i").test(ident);
}

// field: { type, autocomplete, name, id, label, placeholder, passwordInputs, loginUrl }
// Returns "" for an ordinary field, else why it is treated as secret.
export function sensitiveField(field) {
  if (!field || typeof field !== "object") return "unknown field";
  const type = String(field.type || "text").toLowerCase();
  if (FIELD_RULES.types.includes(type)) return type + " field";
  const ac = String(field.autocomplete || "").toLowerCase();
  if (ac && new RegExp(FIELD_RULES.autocomplete, "i").test(ac)) return "autocomplete=" + ac;
  const ident = [field.name, field.id, field.label, field.placeholder].map((v) => String(v || "")).join(" ");
  const m = new RegExp(FIELD_RULES.ident, "i").exec(ident);
  return m && !plainUsername(field, type, ident) ? "field named like a secret (" + m[0] + ")" : "";
}

// ----------------------------------------------------------------- authorize
const deny = (reason) => ({ ok: false, reason });
const NOT_IN_GROUP = 'tab is not in the "' + GROUP_TITLE + '" group';

// ------------------------------------------------------------- owner unlock
export const UNLOCK_MS = 30 * 60 * 1000;
// Tiers the side-panel button lifts. Tier 2 is not in it; a later, separately
// warned opt-in would be its own control, its own list and its own review.
export const PANEL_GESTURE_TIERS = Object.freeze([1]);
export const OWNER_HINT = "the owner can allow it for " + UNLOCK_MS / 60000 + " min from the side panel";

// d: what urlDenial() returned. The words an agent gets back for a denied site.
export function denialReason(d) {
  if (d && PANEL_GESTURE_TIERS.includes(d.tier)) return d.category + " \u2014 " + OWNER_HINT;
  return "hard-denied site (" + ((d && d.category) || "unparseable") + "): agents never operate it";
}

// unlocks: the records written by the owner's gesture (unlock.js), each
//   { host, tabId, tier, until }.
// Returns the unlocked host when a record covers this URL on this tab at this
// moment, else "". A record for another host, another tab or a tier-2 host
// covers nothing, and neither does one that claims more than UNLOCK_MS.
export function unlockCovers(unlocks, tabId, url, now) {
  const d = urlDenial(url);
  if (!d.host || !PANEL_GESTURE_TIERS.includes(d.tier)) return "";
  if (!Array.isArray(unlocks) || !Number.isInteger(tabId) || !Number.isFinite(now)) return "";
  const hit = unlocks.some((r) => r && typeof r === "object" && r.host === d.host && r.tabId === tabId &&
    r.tier === d.tier && Number.isFinite(r.until) && now < r.until && r.until - now <= UNLOCK_MS);
  return hit ? d.host : "";
}

// access: chrome.permissions says the operator enabled host access (true/false)
// expired: his optional timer has run out (true/false)
// unlocks, now: the owner's unlock records and the current time (unlockCovers)
// On success: { ok: true }, plus `unlocked: host` when the command touches a
// host the owner unlocked (the caller then asks before every change).
export function authorize({ cmd, allowWrite, paused, expired, access, tab, group, pinnedGroupId, targetUrl, unlocks, now }) {
  if (paused !== false) return deny("paused by the operator");
  if (expired !== false) return deny("the operator's timer has run out");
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
  if (access !== true) return deny("not enabled yet: the operator presses the enable button in the panel once");
  if (typeof tab.url !== "string" || !tab.url) return deny("the page's address is not readable");
  // Denylist: the enforcement point for every command.
  let unlocked = "";
  const here = urlDenial(tab.url);
  if (here.category) {
    unlocked = unlockCovers(unlocks, tab.id, tab.url, now);
    if (!unlocked) return deny(denialReason(here));
  }
  if (!webUrl(tab.url)) return deny("the page is not a plain https page");
  if (cmd === "open") {
    const there = urlDenial(targetUrl);
    if (there.category) {
      const target = unlockCovers(unlocks, tab.id, targetUrl, now);
      if (!target) return deny(denialReason(there));
      unlocked = unlocked || target;
    }
    if (!webUrl(targetUrl)) return deny("the address is not a plain https address");
  }
  return unlocked ? { ok: true, unlocked } : { ok: true };
}

// ---------------------------------------------------------------------- chat
// Operator controls (pairing, pause, timer, chat, answers, unlock) are accepted only
// from the extension's own panel page: never from a script injected into a web
// page (its sender.url is the page's URL), a web page or another extension.
// panel.html is not web-accessible, so no page can frame it.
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
  if (result && result.unlocked) rec.unlocked = String(result.unlocked).slice(0, 253); // host the owner unlocked
  if (result && result.signInPress) rec.signInPress = String(result.signInPress).slice(0, 20); // "submit" | "passkey"
  if (result && result.order && typeof result.order === "object") {
    // A placed order: where, a hash of the item summary, how much. No address, no payment detail.
    const o = result.order;
    rec.order = {
      origin: String(o.origin || "").slice(0, 262), items: /^[0-9a-f]{64}$/.test(o.items) ? o.items : "",
      total: Number.isInteger(o.total) ? o.total : null, currency: String(o.currency || "").slice(0, 3),
    };
  }
  if (result && result.pending) rec.pending = Number(result.pending); // queued for the owner's yes; nothing was done yet
  if (result && result.confirmed) rec.confirmed = String(result.confirmed).slice(0, 60); // "asked": his yes, to this action
  if (result && !result.ok) rec.error = String(result.error || "").slice(0, 200);
  return rec;
}

// ------------------------------------------------------- where the panel shows
// The side panel is shown on tabs in the agent group only (panelscope.js).
// While no agent group exists it is shown everywhere, so setup stays reachable.
// This decides display only; authorize() above decides what agents may touch.
export function panelBelongs(tab, pinnedGroupId) {
  if (!tab || !Number.isInteger(tab.id)) return false;
  if (!Number.isInteger(pinnedGroupId) || pinnedGroupId < 0) return true;
  return Number.isInteger(tab.groupId) && tab.groupId === pinnedGroupId;
}

// The group tab the owner is taken to when he clicks the toolbar icon, or a
// pending-question notification, from a tab outside the group: the one he
// used last. null when there is no agent group or it is empty.
export function groupTarget(tabs, pinnedGroupId) {
  if (!Number.isInteger(pinnedGroupId) || pinnedGroupId < 0) return null;
  let best = null;
  for (const t of Array.isArray(tabs) ? tabs : []) {
    if (!t || !Number.isInteger(t.id) || t.groupId !== pinnedGroupId) continue;
    if (!best || (Number(t.lastAccessed) || 0) > (Number(best.lastAccessed) || 0)) best = t;
  }
  return best;
}

// --------------------------------------------------- reloading the extension
// An agent may ASK for the unpacked extension to be loaded again from its
// folder (after `setup --stage-windows` put a new version there). Loading new
// extension code is the owner's decision: the command always raises the
// yes/no question, every time. No "not in this conversation", no timer and no
// unlock answers it for him; it is not in READ_COMMANDS or WRITE_COMMANDS and
// never passes authorize().
//
// What he approves is named: the relay (the one process that can read the
// staged folder) hashes that folder, refuses unless the hash equals the one
// pinned in the relay, and sends the hash here. The question shows a short
// form of it; without a well-formed hash there is no question and no reload.
export const RELOAD_COMMAND = "reload-extension";
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION_TEXT = /^\d+(\.\d+){1,3}$/;

export function reloadDecision({ allowWrite, paused, expired, staged }) {
  if (paused !== false) return deny("paused by the operator");
  if (expired !== false) return deny("the operator's timer has run out");
  if (allowWrite !== true) return deny(RELOAD_COMMAND + " needs the per-run write permission (--allow-write)");
  if (typeof staged !== "string" || !SHA256.test(staged)) return deny("the bridge sent no hash of the staged extension folder");
  return { ok: true, ask: true };
}

// The first 12 hex digits of the hash, in groups of four: what he can compare.
export function reloadCode(staged) {
  if (typeof staged !== "string" || !SHA256.test(staged)) return "";
  return staged.slice(0, 4) + "-" + staged.slice(4, 8) + "-" + staged.slice(8, 12);
}

export function reloadQuestion(agent, version, staged, stagedVersion) {
  const v = (x) => (typeof x === "string" && VERSION_TEXT.test(x) ? "v" + x : "不明");
  return String(agent || "agent").slice(0, 60) + ": アドインを再読み込みして更新しますか？（現在 " + v(version) + " → フォルダーの版 " + v(stagedVersion) + "）\n" +
    "照合コード: " + (reloadCode(staged) || "なし") + "（フォルダーの中身の SHA-256 の先頭。ブリッジが、レビュー済みの版の値と一致することを確認しました）\n" +
    "「はい」を押すまで何も変わりません。押すとこのパネルは一度閉じ、サイトの一時許可はすべて終わります。";
}

// After his yes the worker does not reload by itself: it waits, for a few
// seconds, for the relay to say the folder still has the hash he approved.
export const RELOAD_GO_MS = 15000;
export function reloadGo(armed, msg, now, paused) {
  if (!armed || !msg || paused !== false) return false;
  if (typeof armed.staged !== "string" || !SHA256.test(armed.staged)) return false;
  return msg.staged === armed.staged && Number.isFinite(armed.until) && now < armed.until;
}

// ------------------------------------------------------ why it is not connected
// What the panel tells the owner while the bridge is not connected, from the
// worker's own account of the last attempt (LINK below). The pairing he has is
// never thrown away by a button: a new secret is kept only once the bridge
// has accepted it (connect() in background.js).
export const LINK = {
  unpaired: "refused by the bridge: not paired with it",
  closed: "pairing refused: the pairing window is not open",
  busy: "refused: another extension is already connected",
};

const pairingSteps = String.raw`Windowsで Win＋E を押し、エクスプローラーのアドレス欄に次の場所を貼り付けて Enter を押します。
%USERPROFILE%\scitex-browser-bridge
「ペアリング開始.cmd」（拡張子が非表示なら「ペアリング開始」）をダブルクリックし、3分以内にこの画面の「ペアリング」を押してください。`;

export function needsPairing(link, configured) {
  return configured !== true || link === LINK.unpaired || link === LINK.closed;
}

export function linkAdvice(link, configured) {
  if (configured !== true) return "ブリッジとつなぎます。\n" + pairingSteps;
  if (link === LINK.closed) return "受付時間外です。これまでの接続設定は残しています。\n" + pairingSteps;
  if (link === LINK.unpaired) return "ブリッジにこの拡張が登録されていません。\n" + pairingSteps;
  if (link === LINK.busy) return "別の拡張がすでにブリッジに接続しています。";
  return "接続待ちです。今は操作不要です。\nペアリングのやり直しは不要です。30秒ごとに自動で再接続を試みます。\n送信に失敗した場合はこの案内が消えてから、もう一度送信してください。";
}

// ------------------------------------------- the one press on a sign-in page
// Signing in stays the operator's: on a sign-in page (a sign-in address, or a
// page that shows a password box) agents fill nothing, read no field value,
// and click nothing - with ONE exception, asked of him every time: pressing
// the page's own sign-in button, so the browser submits what it has saved.
//
// How "the sign-in button" is recognised, from what describe() in page.js
// reports. All of it must hold; anything else, or anything unclear, is refused:
//   - a real button (<button>, or <input type=submit|button|image>): never a
//     link, a field, a checkbox or a role=button element;
//   - its visible label is exactly a sign-in word (SIGNIN_LABEL), or exactly a
//     passkey sign-in phrase (PASSKEY_LABEL): not "show password", "forgot
//     password", "create account", "next";
//   - no other button on the page carries the same label;
//   - for the sign-in word: it sits in the form that holds the page's one
//     visible password box (exactly one: a form with two is a sign-up or a
//     password change), or - on a page built without <form> - the page has
//     exactly one visible password box and that box is outside any form too.
const SIGNIN_LABEL = /^(ログイン|ログインする|サインイン|サインインする|log ?in|sign ?in)$/i;
const PASSKEY_LABEL = /^(パスキーで(ログイン|サインイン)(する)?|(log|sign) ?in with (a )?passkey)$/i;
const BUTTON_CONTROLS = ["button", "input:submit", "input:button", "input:image"];

export function signInPress({ cmd, element }) {
  if (cmd !== "click") return deny("on a sign-in page only its sign-in button can be pressed");
  const e = element;
  if (!e || e.ok !== true) return deny("the control could not be read");
  if (e.isLink !== false || e.isField !== false || e.kind !== "button") return deny("not a button");
  if (!BUTTON_CONTROLS.includes(e.control)) return deny("not a button");
  if (e.twins !== 1) return deny("more than one button has this label");
  const label = String(e.label || "").replace(/\s+/g, " ").trim();
  if (PASSKEY_LABEL.test(label)) return { ok: true, kind: "passkey" };
  if (!SIGNIN_LABEL.test(label)) return deny("not the sign-in button");
  const inForm = e.hasForm === true && e.inPasswordForm === true && e.formPasswords === 1;
  const formless = e.hasForm === false && e.pagePasswords === 1 && e.loosePasswords === 1;
  if (!inForm && !formless) return deny("not the button of the form that holds the password box");
  return { ok: true, kind: "submit" };
}

// The question. It names the site and says what will and will not happen.
export function signInQuestion(agent, host, kind, label) {
  const site = String(host || "").slice(0, 253) || "不明なサイト";
  const what = kind === "passkey" ? "パスキーのログインボタンを押します。" : "ログインボタンを押します。";
  return String(agent || "agent").slice(0, 60) + ": [" + site + "] ボタン「" + String(label || "").slice(0, 40) + "」を押してよいですか？\n" +
    what + "ID・パスワードはブラウザーに保存済みのものが使われ、エージェントは読みも入力もしません。";
}

// A snapshot of a sign-in page carries no field value at all: not the
// password, not the login id, not a checkbox state.
export function withoutValues(elements) {
  return (Array.isArray(elements) ? elements : []).map((o) => {
    if (!o || typeof o !== "object") return o;
    const out = { ...o };
    if ("value" in out) out.value = "[HIDDEN]";
    delete out.checked;
    return out;
  });
}

export const STILL_SIGN_IN = "the page is still a sign-in page. Chrome may hold back a saved password from a scripted click " +
  "until the owner has clicked or typed on that page himself; if so he clicks once anywhere on the page and the command is sent again, or he signs in himself";
