// What survives a reload of the extension that the owner approved himself.
//
// chrome.storage.session is cleared by a reload, so every update used to cost
// him his 30-minute unlocks, his no-asks and the chat (operator 2026-12-22:
// 「全部許可しなおしたり、だるい」). In the one reload path he approves - his
// yes in the panel, then the relay's reload-go (link.js) - the worker writes
// one hand-over record to chrome.storage.local just before
// chrome.runtime.reload(), and the new worker takes it, once.
//
// The rules:
//   - only that path writes it (handOver() in owner.js, called from link.js).
//     A reload from the extensions page, an update or an agent message writes
//     nothing, so nothing is carried;
//   - it is read and deleted before anything of it is used;
//   - it counts only for CARRY_MS, for the same pairing, while not paused, and
//     only in a worker that Chrome started because the extension was loaded
//     again (runtime.onInstalled, reason "update"). When Chrome itself starts
//     (runtime.onStartup) it is deleted unused;
//   - it counts only while a tab that was open at the hand-over still is.
//     Tab ids outlive a reload of the extension but not a restart of Chrome,
//     and a restart can report "update" without onStartup (seen in Chromium);
//   - records keep their own `until`, and go through sweepUnlocks() and
//     sweepNoAsks() like any other: a reload lengthens nothing, and a closed
//     tab, a tab outside the group or an ended record is dropped;
//   - actions waiting for his yes are not in it. They end with the reload.

import { serial } from "./chat.js";
import { context } from "./unlockstore.js";
import { sweepUnlocks, UNLOCKS_KEEP } from "./unlock.js";
import { sweepNoAsks, NOASKS_KEEP } from "./noask.js";

export const CARRY_MS = 60 * 1000;
const KEY = "reloadCarry";

const list = (v) => (Array.isArray(v) ? v : []);
const same = (a, b) => (a == null ? null : a) === (b == null ? null : b);

// Pure. Why a hand-over record is not used; "" when it is.
export function carryRefused(rec, { now, paused, pairedAt, tabs }) {
  if (!rec || typeof rec !== "object" || !Number.isFinite(rec.at) || !Number.isFinite(now)) return "unreadable";
  if (rec.at > now || now - rec.at > CARRY_MS) return "too old";
  if (paused !== false) return "paused";
  if (!same(rec.pairedAt, pairedAt)) return "pairing changed";
  const open = new Set(list(tabs).map((t) => t && t.id));
  if (!list(rec.tabIds).some((id) => Number.isInteger(id) && open.has(id))) return "Chrome restarted";
  return "";
}

// Pure. The chat as it is handed over: a question he has not answered ends here.
export function carriedChat(chat) {
  return list(chat).map((m) => (m && m.kind === "ask" && !m.answer ? { ...m, answer: "cancelled" } : m));
}

// Pure. One audit line. No chat text and no page content.
export function carryAudit(event, rec, extra, now) {
  const r = rec || {};
  return {
    ts: new Date(now).toISOString(), cmd: "owner-reload-" + event, ok: true, by: "owner (side panel)",
    unlocks: list(r.unlocks).map((u) => String((u && u.host) || "").slice(0, 100) + "#" + (u && u.tabId)),
    noAsks: list(r.noAsks).map((n) => n && n.tabId), chatLines: list(r.chat).length, ...extra,
  };
}

// Writes the record from what holds at this moment. Returns it, or null when
// nothing could be handed over (paused, or no room even without the chat).
export function writeCarry() {
  return serial(async () => {
    const s = await chrome.storage.session.get({ unlocks: [], noAsks: [], chat: [], noticed: {} });
    const ctx = await context();
    await chrome.storage.local.remove([KEY]);
    if (ctx.paused !== false) return null;
    const full = {
      at: ctx.now, pairedAt: ctx.pairedAt == null ? null : ctx.pairedAt,
      unlocks: sweepUnlocks(s.unlocks, ctx).kept, noAsks: sweepNoAsks(s.noAsks, ctx).kept,
      chat: carriedChat(s.chat), noticed: s.noticed, tabIds: ctx.tabs.map((t) => t.id),
    };
    for (const reloadCarry of [full, { ...full, chat: [], noticed: {} }]) {
      try {
        await chrome.storage.local.set({ reloadCarry });
        return reloadCarry;
      } catch {
        // no room: once more without the chat
      }
    }
    return null;
  });
}

// Reads the record and deletes it, in that order and in one turn: a second
// call gets null.
export function takeCarry() {
  return serial(async () => {
    const s = await chrome.storage.local.get({ [KEY]: null });
    if (s[KEY] == null) return null;
    await chrome.storage.local.remove([KEY]);
    return s[KEY];
  });
}

// A record nobody took (the reloaded extension did not start) does not stay on disk.
export function dropOldCarry() {
  return serial(async () => {
    const s = await chrome.storage.local.get({ [KEY]: null });
    const rec = s[KEY];
    if (rec != null && !(Date.now() - rec.at <= CARRY_MS)) await chrome.storage.local.remove([KEY]);
  });
}

// Puts a taken record back into session storage, through the same sweeps as
// every read. Returns { unlocks, noAsks, chat } restored and what ended.
export function applyCarry(rec) {
  return serial(async () => {
    const ctx = await context();
    const u = sweepUnlocks(list(rec.unlocks).slice(-UNLOCKS_KEEP), ctx);
    const n = sweepNoAsks(list(rec.noAsks).slice(-NOASKS_KEEP), ctx);
    const s = await chrome.storage.session.get({ unlocks: [], noAsks: [], chat: [], noticed: {} });
    // What the new worker already holds is newer than the record.
    const unlocks = u.kept.filter((r) => !s.unlocks.some((x) => x.host === r.host && x.tabId === r.tabId)).concat(s.unlocks);
    const noAsks = n.kept.filter((r) => !s.noAsks.some((x) => x.tabId === r.tabId)).concat(s.noAsks);
    const chat = list(rec.chat).concat(s.chat);
    const noticed = { ...(rec.noticed && typeof rec.noticed === "object" ? rec.noticed : {}), ...s.noticed };
    await chrome.storage.session.set({ unlocks, noAsks, chat, noticed });
    return { unlocks: u.kept, noAsks: n.kept, chat: list(rec.chat), endedUnlocks: u.ended, endedNoAsks: n.ended };
  });
}
