// The owner's no-ask: "go ahead on this tab without asking me", for 30
// minutes. Pure functions, no chrome.* calls, so every rule is unit-tested with
// plain data (noask.test.mjs). Asked for by the operator on 2026-12-22 in the
// side panel: one question per form submission or dialog button, generate
// included, is too many when he is sitting there watching the tab.
//
// What a no-ask is:
//   - one tab in the agent group (not a host, not the group),
//   - made only by a message from the side panel page (isPanelSender), where
//     the tab is read from the browser, never from the message,
//   - for NOASK_MS (= UNLOCK_MS, 30 minutes), kept in chrome.storage.session only,
//   - ended earlier by: his 「やめる」, the tab closing, the tab leaving the
//     group, pause, a new pairing, and Chrome restarting (noAskEnded), exactly
//     as an unlock (unlock.js) ends.
// What it changes: confirmReason(..., noAsk: true) in guard.js. Form
// submissions, dialog buttons and action words (submit, generate, confirm,
// 送信, 確定 ...) that are not money run without his yes.
// What it does not change: money is asked as everywhere (MONEY words, money
// addresses for a navigation, a link or a form's action, and the purchase
// flow in purchase.js); an element that cannot be read is asked; the sign-in
// button press is asked; reloading the extension is asked. The denylist
// (floor A) holds - tier 2 never, tier 1 only with his unlock; secret fields
// are never read or filled (floor B); sign-in pages stay untouched; and every
// write command still needs the agent's per-run --allow-write.

import { UNLOCK_MS, isPanelSender, tabInAgentGroup, siteHost } from "./guard.js";

export const NOASK_MS = UNLOCK_MS;
export const NOASKS_KEEP = 8;

const no = (reason) => ({ ok: false, reason });

// The decision on a no-ask request. `sender` is what chrome.runtime handed to
// the message listener; the tab and its group are read from the browser.
export function noAskDecision({ sender, runtimeId, panelUrl, tab, group, pinnedGroupId, paused, pairedAt, now }) {
  if (!isPanelSender(sender, runtimeId, panelUrl)) return no("only the owner, from the side panel, can turn the questions off");
  if (paused !== false) return no("paused");
  if (!Number.isFinite(now)) return no("the time is not readable");
  if (!tab || !Number.isInteger(tab.id) || !tabInAgentGroup(tab, group, pinnedGroupId)) return no("the tab is not in the agent group");
  return {
    ok: true,
    record: { tabId: tab.id, since: now, until: now + NOASK_MS, pairedAt: pairedAt == null ? null : pairedAt },
  };
}

const holdsAt = (rec, now) => Number.isFinite(rec.until) && Number.isFinite(now) && now < rec.until && rec.until - now <= NOASK_MS;

// Why a record no longer holds; "" while it does.
// tab, group: read from the browser for rec.tabId (null when the tab is gone).
export function noAskEnded(rec, { now, paused, pairedAt, tab, group, pinnedGroupId }) {
  if (!rec || typeof rec !== "object" || !Number.isInteger(rec.tabId)) return "unreadable";
  if (!holdsAt(rec, now)) return "time is up";
  if (paused !== false) return "paused";
  if ((rec.pairedAt == null ? null : rec.pairedAt) !== (pairedAt == null ? null : pairedAt)) return "pairing changed";
  if (!tab || tab.id !== rec.tabId) return "tab closed";
  if (!tabInAgentGroup(tab, group, pinnedGroupId)) return "tab left the group";
  return "";
}

// ctx: { now, paused, pairedAt, tabs, groups, pinnedGroupId }, all read fresh.
// Returns { kept, ended: [{ rec, reason }] }.
export function sweepNoAsks(noAsks, ctx) {
  const kept = [];
  const ended = [];
  const c = ctx || {};
  for (const rec of Array.isArray(noAsks) ? noAsks : []) {
    const tab = rec && Array.isArray(c.tabs) ? c.tabs.find((t) => t && t.id === rec.tabId) || null : null;
    const group = tab && Array.isArray(c.groups) ? c.groups.find((g) => g && g.id === tab.groupId) || null : null;
    const reason = noAskEnded(rec, { ...c, tab, group });
    if (reason) ended.push({ rec, reason });
    else kept.push(rec);
  }
  return { kept, ended };
}

// A new record replaces the one for the same tab.
export function withNoAsk(noAsks, record) {
  const rest = (Array.isArray(noAsks) ? noAsks : []).filter((r) => r && r.tabId !== record.tabId);
  return rest.concat([record]).slice(-NOASKS_KEEP);
}

// true when a record covers this tab at this moment. A record that claims
// more than NOASK_MS, or has no readable end, covers nothing.
export function noAskCovers(noAsks, tabId, now) {
  if (!Array.isArray(noAsks) || !Number.isInteger(tabId) || !Number.isFinite(now)) return false;
  return noAsks.some((r) => r && typeof r === "object" && r.tabId === tabId && holdsAt(r, now));
}

// For the panel: the group tabs with a no-ask (and its end), and those without.
export function noAskRows(tabs, noAsks, now) {
  const on = [];
  const off = [];
  for (const t of Array.isArray(tabs) ? tabs : []) {
    if (!t || !Number.isInteger(t.id)) continue;
    const host = siteHost(t.url || "") || "タブ " + t.id;
    const rec = (Array.isArray(noAsks) ? noAsks : []).find((r) => r && r.tabId === t.id && holdsAt(r, now));
    if (rec) on.push({ tabId: t.id, host, until: rec.until });
    else off.push({ tabId: t.id, host });
  }
  return { on, off };
}

// The audit line for a start or an end. No page content.
export function noAskAudit(event, rec, reason, now, host) {
  const out = {
    ts: new Date(now).toISOString(), cmd: event === "start" ? "owner-noask-start" : "owner-noask-end", ok: true,
    by: "owner (side panel)", host: String(host || "").slice(0, 253),
  };
  if (rec && Number.isInteger(rec.tabId)) out.tabId = rec.tabId;
  if (rec && Number.isFinite(rec.until)) out.until = new Date(rec.until).toISOString();
  if (event !== "start") out.reason = String(reason || "").slice(0, 60);
  return out;
}
