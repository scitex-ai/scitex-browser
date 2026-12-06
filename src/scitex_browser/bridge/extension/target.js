// Reading the target tab from the browser, and the small helpers that act on it.

import { resolvePinnedGroup, soleTab } from "./guard.js";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Stopped extends Error {}

// Read the target tab and its group from the browser. The agent supplies at
// most a tab id; group membership is never taken from the agent.
export async function resolveTarget(args) {
  const pinnedGroupId = resolvePinnedGroup(await chrome.tabGroups.query({}));
  let tab = null;
  let group = null;
  if (args.tabId != null) {
    tab = await chrome.tabs.get(Number(args.tabId)).catch(() => null);
  } else if (pinnedGroupId != null) {
    tab = soleTab(await chrome.tabs.query({ groupId: pinnedGroupId }));
  }
  if (tab && Number.isInteger(tab.groupId) && tab.groupId >= 0) {
    group = await chrome.tabGroups.get(tab.groupId).catch(() => null);
  }
  return { pinnedGroupId, tab, group };
}

export async function waitComplete(tabId, timeoutMs, stopped) {
  const end = Date.now() + timeoutMs;
  await sleep(150);
  for (;;) {
    if (stopped()) throw new Stopped();
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error("tab closed");
    if (t.status === "complete" || Date.now() >= end) return t;
    await sleep(200);
  }
}

export async function inject(tabId, func, args) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return res ? res.result : null;
}
