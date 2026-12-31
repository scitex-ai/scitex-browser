// Where the approvals queue lives: chrome.storage.session, key `approvals`.
// It survives the service worker going to sleep, and nothing of it survives a
// Chrome restart or a reload of the extension (tab ids would mean nothing
// then). No bridge command and no relay message writes an approval: an agent
// can add an item (by sending a command that needs a yes) and cancel its own;
// the yes is written only by answer() in background.js, which only the
// side-panel listener calls.

import { serial } from "./chat.js";
import { sweep, finish, cancelled, PENDING, RUNNING } from "./approvals.js";

const read = async () => {
  const s = await chrome.storage.session.get({ approvals: [] });
  return Array.isArray(s.approvals) ? s.approvals : [];
};

export async function pendingCount() {
  return (await read()).filter((it) => it && it.status === PENDING).length;
}

// Returns { items, ended }: what is in the queue now, and what this read ended
// (time is up, tab closed, tab shows another page).
export function liveApprovals() {
  return serial(async () => {
    const before = await read();
    const r = sweep(before, { now: Date.now(), tabs: await chrome.tabs.query({}) });
    const approvals = r.items;
    if (r.ended.length || approvals.length !== before.length) await chrome.storage.session.set({ approvals });
    return r;
  });
}

export function addApproval(item) {
  return serial(async () => {
    const approvals = (await read()).concat([item]);
    await chrome.storage.session.set({ approvals });
  });
}

// pending -> running, once. Returns the item, or null when it is not pending
// (already answered, ended, or a second click).
export function claimApproval(id) {
  return serial(async () => {
    const approvals = await read();
    const i = approvals.findIndex((it) => it && it.id === id && it.status === PENDING);
    if (i < 0) return null;
    approvals[i] = { ...approvals[i], status: RUNNING };
    await chrome.storage.session.set({ approvals });
    return approvals[i];
  });
}

// Ends one item that is in one of the `from` states. Returns it, or null.
export function finishApproval(id, from, status, result) {
  return serial(async () => {
    const approvals = await read();
    const i = approvals.findIndex((it) => it && it.id === id && from.includes(it.status));
    if (i < 0) return null;
    approvals[i] = finish(approvals[i], status, result, Date.now());
    await chrome.storage.session.set({ approvals });
    return approvals[i];
  });
}

// Pause, a new pairing: everything still waiting is cancelled. Returns those items.
export function cancelApprovals(reason) {
  return serial(async () => {
    const approvals = await read();
    const gone = [];
    for (let i = 0; i < approvals.length; i++) {
      if (approvals[i] && approvals[i].status === PENDING) {
        approvals[i] = finish(approvals[i], "cancelled", cancelled(reason), Date.now());
        gone.push(approvals[i]);
      }
    }
    if (gone.length) await chrome.storage.session.set({ approvals });
    return gone;
  });
}
