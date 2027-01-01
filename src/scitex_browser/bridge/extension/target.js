// Reading the target tab from the browser, and the small helpers that act on it.

import { resolvePinnedGroup, soleTab } from "./guard.js";
import { stuck, wake } from "./attention.js";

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

export async function waitComplete(tabId, timeoutMs, stopped, expectedUrl) {
  const end = Date.now() + timeoutMs;
  await sleep(150);
  for (;;) {
    if (stopped()) throw new Stopped();
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error("tab closed");
    if ((t.status === "complete" && (!expectedUrl || t.url === expectedUrl)) || Date.now() >= end) return t;
    await sleep(200);
  }
}

// Some pages block while their tab is behind another one. After a first silence
// the tab is shown, after a second its window too (wake, attention.js); the same
// call is still waited for, never sent twice. Then he is told, and the agent gets
// a reason instead of silence.
export const ANSWER_MS = 12000;
export class PageSilent extends Error {}

export async function inject(tabId, func, args, limitMs = ANSWER_MS) {
  const timers = [
    setTimeout(() => wake(tabId, false).catch(() => {}), limitMs / 4),
    setTimeout(() => wake(tabId, true).catch(() => {}), limitMs / 2),
  ];
  const silent = new Promise((_, no) => {
    timers.push(setTimeout(() => no(new PageSilent("the page does not answer; the owner was asked to open its tab. " +
      "It may still have acted: read it before you repeat a click")), limitMs));
  });
  try {
    const [res] = await Promise.race([chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func, args }), silent]);
    return res ? res.result : null;
  } catch (e) {
    if (e instanceof PageSilent) stuck(await chrome.tabs.get(tabId).catch(() => null));
    throw e;
  } finally {
    timers.forEach(clearTimeout);
  }
}
