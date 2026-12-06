// The queue of actions waiting for the owner's yes. Pure functions, no
// chrome.* calls, so every rule is unit-tested with plain data
// (approvals.test.mjs).
//
// Before: a command that needed his yes blocked for 120 seconds and then
// counted as "no". Now it is put in a queue and the agent is told at once
// (`pending: <id>`); he answers when he has time, one by one or several at
// once, and the agent asks for the outcome (`approvals wait <id>`).
//
// What does not change: nothing runs without his yes, and a yes comes only
// from the side-panel page (isPanelSender). What is new is the time between
// the request and the yes, so the yes is tied to what he was shown:
//   - an item records a fingerprint of what the question was built from (the
//     control, its form, the order, the staged folder's hash ...);
//   - when he says yes the whole command runs again from the top - the same
//     checks as a fresh command, on the page as it is at that moment - and
//     reaches the question a second time; unless the fingerprint is the same
//     as the one stored, nothing is done (sameRequest);
//   - an item ends by itself after APPROVAL_TTL_MS, when its tab closes, when
//     its tab shows another page, on pause and on a new pairing;
//   - several at once is possible only for the class that already had "not
//     in this conversation" (kind "plain"): purchases, sign-in presses,
//     reloads and everything on a site he unlocked are answered one by one.

export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
export const APPROVALS_KEEP = 60; // pending and finished together
export const FINISHED_KEEP_MS = 2 * 60 * 60 * 1000; // an agent can still read the outcome
export const RESULT_MAX_CHARS = 4000;

// purchase: the final order button of a merchant.   signin: the sign-in button.
// reload: load the staged extension.   unlocked: any change on a site he unlocked.
// plain: money / irreversible actions on ordinary sites.
export const KINDS = Object.freeze(["purchase", "signin", "reload", "unlocked", "plain"]);
export const PENDING = "pending";
export const APPROVALS_COMMAND = "approvals"; // an agent reads and cancels its own items
export const RUNNING = "running";

const pageOf = (url) => String(url || "").split("#")[0].split("?")[0];
const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
};

// The fingerprint: a string that is equal only when what he was shown is equal.
export function fingerprint(kind, parts) {
  return JSON.stringify([kind, parts]);
}

// element: describe() from page.js. What identifies the control he was asked about.
export function controlPrint(element) {
  const e = element && typeof element === "object" ? element : {};
  return ["label", "named", "kind", "control", "href", "formAction", "formMethod", "submits"].map((k) => (e[k] == null ? null : e[k]));
}

// id: made by the worker. msg: the agent's command as the relay sent it.
// tab: the target tab (null for a reload). Returns the stored item.
export function newItem({ id, now, msg, text, noSkip, kind, print, hash, tab }) {
  const m = msg && typeof msg === "object" ? msg : {};
  return {
    id, status: PENDING, created: now, expires: now + APPROVAL_TTL_MS,
    agent: String(m.agent || "agent").slice(0, 60),
    kind: KINDS.includes(kind) ? kind : "unlocked", // unknown: the strictest handling
    noSkip: noSkip !== false,
    text: String(text || ""), print: String(print || ""), hash: String(hash || ""),
    tabId: tab && Number.isInteger(tab.id) ? tab.id : null,
    page: tab ? pageOf(tab.url) : "", origin: tab ? originOf(tab.url) : "",
    // what runs again when he says yes: the command exactly as it came
    msg: { cmd: m.cmd, args: m.args && typeof m.args === "object" ? m.args : {}, agent: m.agent, allowWrite: m.allowWrite === true },
  };
}

// Several at once: only the class that could already be silenced for a conversation.
export function batchable(item) {
  return !!item && item.status === PENDING && item.kind === "plain" && item.noSkip === false;
}

// The second arrival at the question, after his yes: is it the same question?
export function sameRequest(item, kind, print) {
  return !!item && typeof item.print === "string" && item.print !== "" && item.kind === kind && item.print === print;
}

// Why a pending item no longer holds; "" while it does.
// tabs: chrome.tabs.query({}) read now.
export function itemEnded(item, { now, tabs }) {
  if (!item || item.status !== PENDING) return "";
  if (!(Number.isFinite(now) && Number.isFinite(item.expires) && now < item.expires && item.expires - now <= APPROVAL_TTL_MS)) return "expired";
  if (item.tabId == null) return "";
  const tab = (Array.isArray(tabs) ? tabs : []).find((t) => t && t.id === item.tabId);
  if (!tab) return "tab closed";
  if (pageOf(tab.url) !== item.page) return "page changed";
  return "";
}

const refusal = (reason) => ({ ok: false, error: "denied: not approved (" + reason + "); nothing was done" });

// Ends what has ended and drops old finished items. Returns { items, ended }.
export function sweep(items, ctx) {
  const now = ctx && ctx.now;
  const out = [];
  const ended = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== "object" || !Number.isInteger(it.id)) continue;
    if (it.status !== PENDING && it.status !== RUNNING && !(now - it.finished < FINISHED_KEEP_MS)) continue;
    if (it.status === RUNNING && !(now < it.expires)) continue; // the worker stopped while it ran
    const why = itemEnded(it, ctx || {});
    if (why) {
      const done = finish(it, "expired", refusal(why), now);
      out.push(done);
      ended.push(done);
    } else {
      out.push(it);
    }
  }
  return { items: out.slice(-APPROVALS_KEEP), ended };
}

// status: "done" (ran), "denied" (he said no), "expired", "cancelled".
export function finish(item, status, result, now) {
  let kept = result && typeof result === "object" ? result : { ok: false, error: "no result" };
  if (JSON.stringify(kept).length > RESULT_MAX_CHARS) kept = { ok: kept.ok === true, error: kept.error, url: kept.url, note: "result too long to keep" };
  return { ...item, status, finished: now, result: kept };
}

export const DENIED = Object.freeze({ ok: false, error: "denied: the operator did not say yes to this action" });
export const cancelled = (reason) => refusal(reason);

// What an agent may see of an item: never the question text or another agent's item.
export function agentView(item) {
  const out = { id: item.id, status: item.status, cmd: item.msg && item.msg.cmd, kind: item.kind, created: item.created, expires: item.expires };
  if (item.result) out.result = item.result;
  return out;
}
export const ownItem = (item, agent) => !!item && item.agent === String(agent || "agent").slice(0, 60);

// What the panel shows: who, where, what, since when, and the item's own hash.
export function panelView(item) {
  return {
    id: item.id, agent: item.agent, origin: item.origin, kind: item.kind, text: item.text, hash: item.hash,
    created: item.created, noSkip: item.noSkip, batchable: batchable(item),
  };
}

// The ids of one "approve these" click: every one must be pending and
// batchable, or none is taken.
export function batchIds(items, ids) {
  const list = Array.isArray(ids) ? ids.map(Number) : [];
  if (!list.length || new Set(list).size !== list.length) return null;
  const by = new Map((Array.isArray(items) ? items : []).map((it) => [it.id, it]));
  return list.every((id) => batchable(by.get(id))) ? list : null;
}

// "abcd-ef01-2345": the first 12 hex digits of an item's hash, as shown to him.
export function shortHash(hash) {
  const h = String(hash || "").slice(0, 12);
  return /^[0-9a-f]{12}$/.test(h) ? h.slice(0, 4) + "-" + h.slice(4, 8) + "-" + h.slice(8) : "";
}

export function pendingOf(items) {
  return (Array.isArray(items) ? items : []).filter((it) => it && it.status === PENDING);
}
