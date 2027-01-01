// The owner's own controls from the side panel (split out of background.js):
// the 30-minute unlock of one site and its end, the 30-minute no-ask of one
// tab and its end, the panel's state, the timer and the purchase caps. The side-panel listener in background.js is the only
// caller of these.
import { GROUP_TITLE, UNLOCK_MS, resolvePinnedGroup, actDeadline, siteHost } from "./guard.js";
import { delegationSites } from "./delegation.js";
import { currentDelegation, startDelegation, updateDelegation } from "./delegationstore.js";
import { unlockAudit, RELOCK_JA } from "./unlock.js";
import { context, liveUnlocks } from "./unlockstore.js";
import { NOASK_MS, noAskRows, noAskAudit } from "./noask.js";
import { liveNoAsks } from "./noaskstore.js";
import { cleanCaps, purchaseHost, yen } from "./purchase.js";
import { writeCaps, capsState } from "./purchasestore.js";
import { pendingOf, panelView } from "./approvals.js";
import { chatAppend, scanGroup } from "./chat.js";
import { VERSION, isPaused, timerState, hasAccess } from "./background.js";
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
const relock = (force) => Promise.all([
  unlocksNow(force).catch(() => {}), noAsksNow(force).catch(() => {}), currentDelegation(force).catch(() => {}),
]);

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
    const record = await currentDelegation();
    pushNoAsks(record?.rows || []);
  });
  return statusReport;
}

async function delegateStart({ hosts }) {
  const record = await startDelegation(hosts, connected && await hasAccess());
  if (!record) return { ok: false, error: "任せられるタブがありません" };
  pushUnlocks(await unlocksNow());
  await reportNoAsks();
  await ownerAudit({
    ts: new Date().toISOString(), cmd: "owner-delegate-start", ok: true, by: "owner (side panel)",
    until: new Date(record.until).toISOString(), sites: record.hosts,
  });
  return { ok: true, until: record.until };
}

async function delegateUpdate({ host, enabled }) {
  const record = await updateDelegation(String(host || ""), enabled === true);
  if (!record) return { ok: false, error: "任せる時間が終わったか、組にタブがありません" };
  await reportNoAsks();
  await ownerAudit({
    ts: new Date().toISOString(), cmd: "owner-delegate-update", ok: true,
    by: "owner (side panel)", host, enabled: enabled === true,
  });
  return { ok: true };
}

async function delegateStop() {
  await currentDelegation("owner");
  await reportNoAsks();
  await ownerAudit({ ts: new Date().toISOString(), cmd: "owner-delegate-stop", ok: true, by: "owner (side panel)" });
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
  const noAsk = noAskRows(inGroup, await noAsksNow(), Date.now());
  const record = await currentDelegation();
  const sites = delegationSites(await context());
  return {
    purchaseSites: sites.filter(purchaseHost),
    bridgeWork, jobRequests,
    noAsk: noAsk.on, unlocked: unlocks.map(({ host, tabId, until }) => ({ host, tabId, until })),
    delegationSites: sites,
    delegation: record && { until: record.until, sites: [...new Set(record.hosts)].sort() },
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
  if (!caps && m.clear !== true) return { ok: false, error: "choose a supported store and both spending limits in whole yen" };
  if (caps && !delegationSites(await context()).includes(caps.merchant)) {
    return { ok: false, error: "choose a store from the shared tab group" };
  }
  await writeCaps(caps);
  await chatAppend({
    kind: "sys", text: caps ? "購入の上限を設定しました: " + caps.merchant + " ／ 1回 " + yen(caps.perOrder) + " ／ 24時間 " + yen(caps.perWindow) : "購入の上限を消しました。購入するには、店と金額の上限を設定してください",
  });
  await ownerAudit({
    ts: new Date().toISOString(), cmd: "owner-purchase-caps", ok: true, by: "owner (side panel)",
    merchant: caps ? caps.merchant : null,
    perOrder: caps ? caps.perOrder : null, perWindow: caps ? caps.perWindow : null,
  });
  return { ok: true };
}

export { unlocksNow, relock, handOver, restoreCarry, discardCarry, reportNoAsks, delegateStart, delegateUpdate, delegateStop, panelState, setTimer, setCaps };
