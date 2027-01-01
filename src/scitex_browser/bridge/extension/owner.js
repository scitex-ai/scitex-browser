// The owner's own controls from the side panel (split out of background.js):
// the 30-minute unlock of one site and its end, the 30-minute no-ask of one
// tab and its end, the panel's state, the timer and the purchase caps. The side-panel listener in background.js is the only
// caller of these.
import { GROUP_TITLE, UNLOCK_MS, resolvePinnedGroup, actDeadline, siteHost } from "./guard.js";
import { CATEGORY_JA } from "./denylist.js";
import { unlockDecision, unlockable, unlockAudit, RELOCK_JA } from "./unlock.js";
import { liveUnlocks, addUnlock, dropUnlock } from "./unlockstore.js";
import { NOASK_MS, noAskDecision, noAskCovers, noAskRows, noAskAudit } from "./noask.js";
import { liveNoAsks, addNoAsk, dropNoAsk } from "./noaskstore.js";
import { cleanCaps, yen } from "./purchase.js";
import { writeCaps, capsState } from "./purchasestore.js";
import { pendingOf, panelView } from "./approvals.js";
import { chatAppend, scanGroup } from "./chat.js";
import { resolveTarget } from "./target.js";
import { VERSION, PANEL_URL, isPaused, timerState, hasAccess } from "./background.js";
import { connected, lastLink, loadConfig, pushUnlocks, pushNoAsks, ownerAudit } from "./link.js";
import { sweepApprovals } from "./queue.js";
import { applyCarry, carryAudit, carryRefused, takeCarry, writeCarry } from "./carry.js";

// ------------------------------------------------------------- owner unlock
// The owner allows one tier-1 host on one tab for 30 minutes (unlock.js). The
// request comes from the side panel page only; the host is read from the tab.
async function announce(event, rec, reason) {
  const text = event === "unlock"
    ? "操作を許可しました: " + rec.host + "（" + UNLOCK_MS / 60000 + "分）"
    : "操作の許可を終了しました: " + rec.host + "（" + (RELOCK_JA[reason] || reason) + "）";
  await chatAppend({ kind: "sys", text });
  await ownerAudit(unlockAudit(event, rec, reason, Date.now()));
}

// The unlocks that hold at this moment. Ended ones are dropped, said and audited.
async function unlocksNow(force) {
  const r = await liveUnlocks(force);
  for (const e of r.ended) await announce("relock", e.rec, e.reason);
  if (r.ended.length) pushUnlocks(r.unlocks);
  return r.unlocks;
}
// Every trigger that ends an unlock (pause, pairing, tab closed or moved,
// Chrome restart, the clock) ends a no-ask too: one call, both records.
const relock = (force) => Promise.all([unlocksNow(force).catch(() => {}), noAsksNow(force).catch(() => {})]);

async function unlockHost(m, sender) {
  const t = await resolveTarget({ tabId: Number(m.tabId) });
  const s = await chrome.storage.local.get({ pairedAt: null });
  const d = unlockDecision({
    sender, runtimeId: chrome.runtime.id, panelUrl: PANEL_URL, tab: t.tab, group: t.group,
    pinnedGroupId: t.pinnedGroupId, paused: await isPaused(), pairedAt: s.pairedAt, now: Date.now(),
  });
  if (!d.ok) return { ok: false, error: d.reason };
  await addUnlock(d.record);
  await announce("unlock", d.record, "");
  pushUnlocks(await unlocksNow());
  scanGroup().catch(() => {});
  return { ok: true, host: d.record.host, until: d.record.until };
}

async function relockHost(m) {
  for (const rec of await dropUnlock(String(m.host || ""), Number(m.tabId))) await announce("relock", rec, "owner");
  pushUnlocks(await unlocksNow());
  scanGroup().catch(() => {});
  return { ok: true };
}

// ------------------------------------------------------------- owner no-ask
// The owner turns the questions off, except for money, on one tab for 30
// minutes (noask.js). From the side panel page only; the tab is read from the browser.
async function tabHost(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return (tab && siteHost(tab.url || "")) || "タブ " + tabId;
}

async function sayNoAsk(event, rec, reason) {
  const host = await tabHost(rec.tabId);
  const text = event === "start"
    ? "確認なしで任せました: " + host + "（" + NOASK_MS / 60000 + "分）。お金に関わる操作だけは確認します"
    : "確認なしを終えました: " + host + "（" + (RELOCK_JA[reason] || reason) + "）";
  await chatAppend({ kind: "sys", text });
  await ownerAudit(noAskAudit(event, rec, reason, Date.now(), host));
}

// The no-asks that hold at this moment. Ended ones are dropped, said and audited.
async function noAsksNow(force) {
  const r = await liveNoAsks(force);
  for (const e of r.ended) await sayNoAsk("end", e.rec, e.reason);
  return r.noAsks;
}

// Publish current tab hosts, since a no-ask follows its tab on navigation.
let statusReport = Promise.resolve();
function reportNoAsks() {
  statusReport = statusReport.catch(() => {}).then(async () => {
    const records = await noAsksNow();
    const tabs = await chrome.tabs.query({});
    pushNoAsks(noAskRows(tabs, records, Date.now()).on);
  });
  return statusReport;
}

// For check() in background.js: does his no-ask cover this tab now?
async function noAskOn(tabId) {
  return noAskCovers(await noAsksNow(), tabId, Date.now());
}

async function noAskStart(m, sender) {
  const t = await resolveTarget({ tabId: Number(m.tabId) });
  const s = await chrome.storage.local.get({ pairedAt: null });
  const d = noAskDecision({
    sender, runtimeId: chrome.runtime.id, panelUrl: PANEL_URL, tab: t.tab, group: t.group,
    pinnedGroupId: t.pinnedGroupId, paused: await isPaused(), pairedAt: s.pairedAt, now: Date.now(),
  });
  if (!d.ok) return { ok: false, error: d.reason };
  await addNoAsk(d.record);
  await sayNoAsk("start", d.record, "");
  return { ok: true, tabId: d.record.tabId, until: d.record.until };
}

async function noAskStop(m) {
  for (const rec of await dropNoAsk(Number(m.tabId))) await sayNoAsk("end", rec, "owner");
  return { ok: true };
}

// ------------------------------------------- across a reload he approved
// carry.js has the rules. The reload-go branch in link.js is the only caller.
async function handOver() {
  await relock(); // what has ended by now is said as usual and not carried
  const waiting = pendingOf(await sweepApprovals()).length;
  const rec = await writeCarry();
  // Nothing could be written: every record ends with the reload, and is said to.
  if (!rec) await relock("extension reloaded");
  await ownerAudit(carryAudit("handover", rec, { approvalsEnded: waiting }, Date.now()));
}

let chromeStarted = false; // Chrome itself has just started: nothing is restored in this worker

// A worker Chrome started for any other reason: the record goes, unused.
async function discardCarry(reason) {
  if (reason === "Chrome restarted") chromeStarted = true;
  const rec = await takeCarry();
  if (rec) await ownerAudit(carryAudit("discarded", rec, { reason }, Date.now()));
}

// The worker that starts after the reload. The record is deleted when it is
// read; whether it counts is decided after that.
async function restoreCarry() {
  if (chromeStarted) return discardCarry("Chrome restarted");
  const rec = await takeCarry();
  if (!rec) return null;
  const s = await chrome.storage.local.get({ paused: false, pairedAt: null });
  const why = chromeStarted ? "Chrome restarted" : carryRefused(rec, { now: Date.now(), ...s, tabs: await chrome.tabs.query({}) });
  if (why) return ownerAudit(carryAudit("discarded", rec, { reason: why }, Date.now()));
  const r = await applyCarry(rec);
  await chatAppend({
    kind: "sys", text: "アドインを更新しました（v" + VERSION + "）。引き継いだもの: 会話、サイトの許可 " + r.unlocks.length + " 件、確認なし " + r.noAsks.length + " 件（終わる時刻は前のままです）",
  });
  await ownerAudit(carryAudit("restored", r, {}, Date.now()));
  for (const e of r.endedUnlocks) await announce("relock", e.rec, e.reason);
  for (const e of r.endedNoAsks) await sayNoAsk("end", e.rec, e.reason);
  pushUnlocks(await unlocksNow());
  return null;
}

async function panelState() {
  const waiting = pendingOf(await sweepApprovals());
  const cfg = await loadConfig();
  const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
  const tabCount = await scanGroup().catch(() => 0);
  const timer = await timerState();
  const { chat, bridgeWork } = await chrome.storage.session.get({ chat: [], bridgeWork: null });
  const { jobRequests } = await chrome.storage.local.get({ jobRequests: false });
  const unlocks = await unlocksNow();
  const inGroup = pinned == null ? [] : await chrome.tabs.query({ groupId: pinned });
  const unlockableTabs = (await isPaused()) ? [] : unlockable(inGroup, unlocks, Date.now())
    .map((u) => ({ tabId: u.tabId, host: u.host, category: CATEGORY_JA[u.category] || u.category }));
  const noAsk = noAskRows(inGroup, await noAsksNow(), Date.now());
  return {
    bridgeWork, jobRequests,
    noAsk: noAsk.on, noAskable: (await isPaused()) ? [] : noAsk.off,
    unlocked: unlocks.map((r) => ({ host: r.host, tabId: r.tabId, until: r.until })), unlockable: unlockableTabs,
    connected, configured: !!cfg, link: lastLink, group: GROUP_TITLE, groupFound: pinned != null, tabCount,
    paused: await isPaused(), access: await hasAccess(), actUntil: timer.actUntil, expired: timer.expired,
    now: Date.now(), open: waiting.map((it) => it.id), approvals: waiting.map(panelView), chat, purchase: await capsState(Date.now()),
  };
}

async function setTimer(choice) {
  if (choice === "off") {
    await chrome.storage.local.set({ actUntil: null });
    return { ok: true };
  }
  const until = actDeadline(choice, Date.now());
  if (until == null) return { ok: false, error: "unknown choice" };
  await chrome.storage.local.set({ actUntil: until });
  return { ok: true };
}

// The spending caps for purchases. The side-panel listener below is the only caller.
async function setCaps(m) {
  const caps = m.clear === true ? null : cleanCaps(m);
  if (!caps && m.clear !== true) return { ok: false, error: "caps must be whole yen, 1 or more, per order not above per 24 hours" };
  await writeCaps(caps);
  await chatAppend({
    kind: "sys", text: caps ? "購入の上限を設定しました: 1回 " + yen(caps.perOrder) + " ／ 24時間 " + yen(caps.perWindow) : "購入の上限を消しました（購入はできません）",
  });
  await ownerAudit({
    ts: new Date().toISOString(), cmd: "owner-purchase-caps", ok: true, by: "owner (side panel)",
    perOrder: caps ? caps.perOrder : null, perWindow: caps ? caps.perWindow : null,
  });
  return { ok: true };
}

export { unlocksNow, relock, handOver, restoreCarry, discardCarry, unlockHost, relockHost, reportNoAsks, noAskOn, noAskStart, noAskStop, panelState, setTimer, setCaps };
