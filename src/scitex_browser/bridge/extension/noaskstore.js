// Where the owner's no-ask records live: chrome.storage.session, so nothing of
// them survives a Chrome restart; only a reload he approved hands the live ones
// on, with their own end (carry.js). Every read
// drops the records that have ended (noAskEnded in noask.js), on data read
// fresh from the browser - the same context the unlocks are swept with.

import { serial } from "./chat.js";
import { context } from "./unlockstore.js";
import { sweepNoAsks, withNoAsk } from "./noask.js";

// Returns { noAsks, ended }: the records that hold now, and the ones this
// read ended. `force` ends all of them, with that reason.
export function liveNoAsks(force) {
  return serial(async () => {
    const stored = await chrome.storage.session.get({ noAsks: [] });
    const r = force
      ? { kept: [], ended: (Array.isArray(stored.noAsks) ? stored.noAsks : []).map((rec) => ({ rec, reason: force })) }
      : sweepNoAsks(stored.noAsks, await context());
    const noAsks = r.kept;
    if (r.ended.length) await chrome.storage.session.set({ noAsks });
    return { noAsks, ended: r.ended };
  });
}

export function addNoAsk(record) {
  return serial(async () => {
    const stored = await chrome.storage.session.get({ noAsks: [] });
    const noAsks = withNoAsk(stored.noAsks, record);
    await chrome.storage.session.set({ noAsks });
  });
}

// Returns the records removed.
export function dropNoAsk(tabId) {
  return serial(async () => {
    const stored = await chrome.storage.session.get({ noAsks: [] });
    const all = Array.isArray(stored.noAsks) ? stored.noAsks : [];
    const gone = all.filter((r) => r && r.tabId === tabId);
    const noAsks = all.filter((r) => !gone.includes(r));
    if (gone.length) await chrome.storage.session.set({ noAsks });
    return gone;
  });
}
