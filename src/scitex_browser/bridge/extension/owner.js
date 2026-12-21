// The owner's own controls from the side panel (split out of background.js):
// the 30-minute unlock of one site and its end, the panel's state, the timer
// and the purchase caps. The side-panel listener in background.js is the only
// caller of these.
import { GROUP_TITLE, UNLOCK_MS, resolvePinnedGroup, actDeadline } from "./guard.js";
import { CATEGORY_JA } from "./denylist.js";
import { unlockDecision, unlockable, unlockAudit, RELOCK_JA } from "./unlock.js";
import { liveUnlocks, addUnlock, dropUnlock } from "./unlockstore.js";
import { cleanCaps, yen } from "./purchase.js";
import { writeCaps, capsState } from "./purchasestore.js";
import { pendingOf, panelView } from "./approvals.js";
import { chatAppend, scanGroup } from "./chat.js";
import { resolveTarget } from "./target.js";
import { PANEL_URL, isPaused, timerState, hasAccess } from "./background.js";
import { connected, lastLink, loadConfig, pushUnlocks, ownerAudit } from "./link.js";
import { sweepApprovals } from "./queue.js";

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
const relock = (force) => unlocksNow(force).catch(() => {});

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

async function panelState() {
  const waiting = pendingOf(await sweepApprovals());
  const cfg = await loadConfig();
  const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
  const tabCount = await scanGroup().catch(() => 0);
  const timer = await timerState();
  const { chat } = await chrome.storage.session.get({ chat: [] });
  const unlocks = await unlocksNow();
  const inGroup = pinned == null ? [] : await chrome.tabs.query({ groupId: pinned });
  const unlockableTabs = (await isPaused()) ? [] : unlockable(inGroup, unlocks, Date.now())
    .map((u) => ({ tabId: u.tabId, host: u.host, category: CATEGORY_JA[u.category] || u.category }));
  return {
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

export { unlocksNow, relock, unlockHost, relockHost, panelState, setTimer, setCaps };
