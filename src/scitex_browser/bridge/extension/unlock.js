// Owner unlock of a tier-1 denied host. Pure functions, no chrome.* calls, so
// every rule is unit-tested with plain data (guard.test.mjs).
//
// The denylist is the default against an agent that has been talked into
// something by a web page. It is not a ceiling on the owner: for webmail,
// mail/account consoles and cloud consoles (tier 1) he can say "operate this
// one", with a button in the side panel.
//
// What an unlock is:
//   - one exact host (not its subdomains, not its parent) on one tab,
//   - made only by a message from the side panel page (isPanelSender), where
//     the host is read from the tab in the browser, never from the message,
//   - for UNLOCK_MS (30 minutes), kept in chrome.storage.session only,
//   - ended earlier by: his 「やめる」, the tab closing, the tab leaving the
//     group, pause, a new pairing, and Chrome restarting (unlockEnded).
// What it does not change: secret fields are never read or filled, a sign-in
// page is never touched, and tier 2 (banking, payments, password managers,
// sign-in providers) stays denied. While it holds, every fill and every click
// that is not a plain link is asked, with what is about to be sent
// (unlockedQuestion), and "not in this conversation" does not apply.
//
// NO-ASK (noask.js) is the owner's other panel gesture, built the same way
// (panel only, tab read from the browser, 30 minutes, session storage, the
// same ends). It is per tab, not per host, and it lifts nothing here: a
// tier-1 host still needs this unlock, tier 2 stays denied. On a tab that has
// both, the unlock lets the agent in and the no-ask leaves only money asked.

import { hostDenial, urlDenial } from "./denylist.js";
import {
  UNLOCK_MS, PANEL_GESTURE_TIERS, isPanelSender, tabInAgentGroup, webUrl, sensitiveField,
} from "./guard.js";

export const UNLOCKS_KEEP = 8;

const no = (reason) => ({ ok: false, reason });

// The decision on an unlock request. `sender` is what chrome.runtime handed to
// the message listener; everything about the tab is read from the browser.
export function unlockDecision({ sender, runtimeId, panelUrl, tab, group, pinnedGroupId, paused, pairedAt, now }) {
  if (!isPanelSender(sender, runtimeId, panelUrl)) return no("only the owner, from the side panel, can allow a site");
  if (paused !== false) return no("paused");
  if (!Number.isFinite(now)) return no("the time is not readable");
  if (!tab || !Number.isInteger(tab.id) || !tabInAgentGroup(tab, group, pinnedGroupId)) return no("the tab is not in the agent group");
  if (typeof tab.url !== "string" || !webUrl(tab.url)) return no("the page is not a plain https page");
  const d = urlDenial(tab.url);
  if (!d.category) return no("this site is not denied; nothing to allow");
  if (!d.host || !PANEL_GESTURE_TIERS.includes(d.tier)) {
    return no("hard-denied site (" + d.category + "): it cannot be allowed from the side panel");
  }
  return {
    ok: true,
    record: {
      host: d.host, tabId: tab.id, tier: d.tier, category: d.category,
      since: now, until: now + UNLOCK_MS, pairedAt: pairedAt == null ? null : pairedAt,
    },
  };
}

// Why a record no longer holds; "" while it does.
// tab, group: read from the browser for rec.tabId (null when the tab is gone).
export function unlockEnded(rec, { now, paused, pairedAt, tab, group, pinnedGroupId }) {
  if (!rec || typeof rec !== "object" || typeof rec.host !== "string" || !Number.isInteger(rec.tabId)) return "unreadable";
  const d = hostDenial(rec.host);
  if (d.host !== rec.host || d.tier !== rec.tier || !PANEL_GESTURE_TIERS.includes(d.tier)) return "unreadable";
  if (!(Number.isFinite(rec.until) && Number.isFinite(now) && now < rec.until && rec.until - now <= UNLOCK_MS)) return "time is up";
  if (paused !== false) return "paused";
  if ((rec.pairedAt == null ? null : rec.pairedAt) !== (pairedAt == null ? null : pairedAt)) return "pairing changed";
  if (!tab || tab.id !== rec.tabId) return "tab closed";
  if (!tabInAgentGroup(tab, group, pinnedGroupId)) return "tab left the group";
  return "";
}

// ctx: { now, paused, pairedAt, tabs, groups, pinnedGroupId }, all read fresh.
// Returns { kept, ended: [{ rec, reason }] }.
export function sweepUnlocks(unlocks, ctx) {
  const kept = [];
  const ended = [];
  const c = ctx || {};
  for (const rec of Array.isArray(unlocks) ? unlocks : []) {
    const tab = rec && Array.isArray(c.tabs) ? c.tabs.find((t) => t && t.id === rec.tabId) || null : null;
    const group = tab && Array.isArray(c.groups) ? c.groups.find((g) => g && g.id === tab.groupId) || null : null;
    const reason = unlockEnded(rec, { ...c, tab, group });
    if (reason) ended.push({ rec, reason });
    else kept.push(rec);
  }
  return { kept, ended };
}

// A new record replaces the one for the same host and tab.
export function withUnlock(unlocks, record) {
  const rest = (Array.isArray(unlocks) ? unlocks : []).filter((r) => r && !(r.host === record.host && r.tabId === record.tabId));
  return rest.concat([record]).slice(-UNLOCKS_KEEP);
}

// The tier-1 tabs in the group the owner could allow now, for the panel.
export function unlockable(tabs, unlocks, now) {
  const out = [];
  for (const t of Array.isArray(tabs) ? tabs : []) {
    if (!t || !Number.isInteger(t.id) || typeof t.url !== "string" || !webUrl(t.url)) continue;
    const d = urlDenial(t.url);
    if (!d.host || !PANEL_GESTURE_TIERS.includes(d.tier)) continue;
    const open = (Array.isArray(unlocks) ? unlocks : []).some((r) => r && r.host === d.host && r.tabId === t.id && now < r.until);
    if (!open) out.push({ tabId: t.id, host: d.host, category: d.category });
  }
  return out;
}

// The audit line for an unlock or a relock. No page content.
export function unlockAudit(event, rec, reason, now) {
  const out = {
    ts: new Date(now).toISOString(), cmd: event === "unlock" ? "owner-unlock" : "owner-relock", ok: true,
    by: "owner (side panel)", host: String((rec && rec.host) || "").slice(0, 253),
    category: String((rec && rec.category) || "").slice(0, 60),
  };
  if (rec && Number.isInteger(rec.tabId)) out.tabId = rec.tabId;
  if (rec && Number.isFinite(rec.until)) out.until = new Date(rec.until).toISOString();
  if (event !== "unlock") out.reason = String(reason || "").slice(0, 60);
  return out;
}

export const RELOCK_JA = {
  owner: "やめるを押しました", "time is up": "30分たちました", paused: "一時停止", "pairing changed": "ペアリングし直し",
  "tab closed": "タブを閉じました", "tab left the group": "タブがグループを出ました",
  "Chrome restarted": "Chrome を再起動", "extension reloaded": "アドインを再読み込み", unreadable: "記録を読めません",
};

// ---------------------------------------------- the question on an unlocked host
const cut = (s, n) => {
  const t = String(s == null ? "" : s);
  return t.length > n ? t.slice(0, n) + "…（全" + t.length + "文字）" : t;
};
const FIELDS_SHOWN = 30;

// element: what page.js "describe" reports; value: what a fill would type.
// The text shows the control AND what is about to be sent: for a fill the
// field and the value, for a click the visible fields of its form. A secret
// field's value is never shown, whatever the page script reported.
export function unlockedQuestion({ cmd, agent, host, element, value, selector }) {
  const e = element && typeof element === "object" ? element : {};
  const head = agent + ": [" + host + "] ";
  const name = e.label || (e.field && (e.field.name || e.field.id)) || String(selector || "").slice(0, 60);
  if (cmd === "fill") {
    const shown = e.secret || !e.field || sensitiveField({ ...e.field, label: [e.field.label, e.label].join(" ") }) ? "[HIDDEN]" : cut(value, 500);
    return head + "入力欄「" + name + "」に次を入力してよいですか？\n「" + shown + "」";
  }
  const what = e.kind === "link" ? "リンク" : "ボタン";
  const lines = [head + what + "「" + name + "」を押してよいですか？"];
  const fields = Array.isArray(e.formFields) ? e.formFields : [];
  if (fields.length) lines.push("送信される内容:");
  for (const f of fields.slice(0, FIELDS_SHOWN)) {
    // Judged again here, by the label shown as well as by the field's own names.
    const secret = !f || f.secret || !f.field || sensitiveField({ ...f.field, label: [f.field.label, f.label].join(" ") });
    const label = (f && (f.label || (f.field && (f.field.name || f.field.id)))) || "（名前なし）";
    lines.push("・" + cut(label, 80) + ": " + (secret ? "[HIDDEN]" : cut(f.value, 300)));
  }
  if (fields.length > FIELDS_SHOWN) lines.push("…ほか " + (fields.length - FIELDS_SHOWN) + " 項目");
  return lines.join("\n");
}
