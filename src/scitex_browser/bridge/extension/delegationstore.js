import { serial } from "./chat.js";
import { actExpired } from "./guard.js";
import { context } from "./unlockstore.js";
import { changeHost, delegationRows, liveDelegation, makeDelegation } from "./delegation.js";

export function currentDelegation(force) {
  return serial(async () => {
    const { groupDelegation } = await chrome.storage.session.get({ groupDelegation: null });
    if (!groupDelegation) return null;
    const ctx = await context();
    const live = force ? null : liveDelegation(groupDelegation, ctx);
    if (!live) {
      await chrome.storage.session.set({ groupDelegation: null });
      return null;
    }
    return { ...live, rows: delegationRows(live, ctx) };
  });
}

export function startDelegation(hosts, access) {
  return serial(async () => {
    const ctx = await context();
    const { actUntil } = await chrome.storage.local.get({ actUntil: null });
    const { groupDelegation } = await chrome.storage.session.get({ groupDelegation: null });
    if (liveDelegation(groupDelegation, ctx)) return null;
    const record = makeDelegation({ ...ctx, access, expired: actExpired(actUntil, ctx.now) }, hosts);
    if (record) await chrome.storage.session.set({ groupDelegation: record });
    return record;
  });
}

export function updateDelegation(host, enabled) {
  return serial(async () => {
    const ctx = await context();
    const { groupDelegation } = await chrome.storage.session.get({ groupDelegation: null });
    const record = changeHost(liveDelegation(groupDelegation, ctx), ctx, host, enabled);
    if (record) await chrome.storage.session.set({ groupDelegation: record });
    return record;
  });
}
