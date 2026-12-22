// Where the owner's unlock records live: chrome.storage.session, so nothing of
// them survives a Chrome restart; only a reload he approved hands the live ones
// on, with their own end (carry.js). Every read
// drops the records that have ended (unlockEnded in unlock.js), on data read
// fresh from the browser. Audit lines that could not be sent wait here too.

import { serial } from "./chat.js";
import { resolvePinnedGroup } from "./guard.js";
import { sweepUnlocks, withUnlock } from "./unlock.js";

const AUDIT_KEEP = 50;

export async function context() {
  const local = await chrome.storage.local.get({ paused: false, pairedAt: null });
  const groups = await chrome.tabGroups.query({});
  return {
    now: Date.now(), paused: local.paused, pairedAt: local.pairedAt,
    tabs: await chrome.tabs.query({}), groups, pinnedGroupId: resolvePinnedGroup(groups),
  };
}

// Returns { unlocks, ended }: the records that hold now, and the ones this
// read ended. `force` ends all of them, with that reason.
export function liveUnlocks(force) {
  return serial(async () => {
    const stored = await chrome.storage.session.get({ unlocks: [] });
    const r = force
      ? { kept: [], ended: (Array.isArray(stored.unlocks) ? stored.unlocks : []).map((rec) => ({ rec, reason: force })) }
      : sweepUnlocks(stored.unlocks, await context());
    const unlocks = r.kept;
    if (r.ended.length) await chrome.storage.session.set({ unlocks });
    return { unlocks, ended: r.ended };
  });
}

export function addUnlock(record) {
  return serial(async () => {
    const stored = await chrome.storage.session.get({ unlocks: [] });
    const unlocks = withUnlock(stored.unlocks, record);
    await chrome.storage.session.set({ unlocks });
  });
}

// Returns the records removed.
export function dropUnlock(host, tabId) {
  return serial(async () => {
    const stored = await chrome.storage.session.get({ unlocks: [] });
    const all = Array.isArray(stored.unlocks) ? stored.unlocks : [];
    const gone = all.filter((r) => r && r.host === host && r.tabId === tabId);
    const unlocks = all.filter((r) => !gone.includes(r));
    if (gone.length) await chrome.storage.session.set({ unlocks });
    return gone;
  });
}

export function auditKeep(rec) {
  return serial(async () => {
    const stored = await chrome.storage.session.get({ auditPending: [] });
    const auditPending = (Array.isArray(stored.auditPending) ? stored.auditPending : []).concat([rec]).slice(-AUDIT_KEEP);
    await chrome.storage.session.set({ auditPending });
  });
}

export function auditTake() {
  return serial(async () => {
    const stored = await chrome.storage.session.get({ auditPending: [] });
    await chrome.storage.session.remove(["auditPending"]);
    return Array.isArray(stored.auditPending) ? stored.auditPending : [];
  });
}
