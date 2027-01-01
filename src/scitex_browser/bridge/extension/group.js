// The agent group, made by the worker when it is missing.
//
// By the owner's order (2026-12-24: "the plugin should do that") an agent's
// `open` no longer fails because the group was closed: the worker opens ONE new
// tab with the page the agent asked for, in the background, and puts that tab,
// alone, into a new group with the fixed title. When it may: groupDecision()
// in guard.js. The owner's own tabs are never read, moved or grouped here, and
// this is the only file that creates a tab or a group (guard.test.mjs).

import { GROUP_TITLE, groupDecision, resolvePinnedGroup, tabInAgentGroup } from "./guard.js";

let last = Promise.resolve(); // one after the other: two agents at once must not make two groups

export function openOwnGroup(ask) {
  const run = last.then(() => make(ask));
  last = run.catch(() => {});
  return run;
}

async function make(ask) {
  const groups = await chrome.tabGroups.query({});
  if (!groupDecision({ ...ask, groups }).ok) return null;
  const tab = await chrome.tabs.create({ url: ask.targetUrl, active: false });
  const id = await chrome.tabs.group({ tabIds: [tab.id] });
  await chrome.tabGroups.update(id, { title: GROUP_TITLE });
  return tab;
}

// Chrome records the opener when a page creates a tab. Personal openers never
// cause a window or tab to be moved into the shared group.
export function popupGroup(child, opener, groups) {
  const pinned = resolvePinnedGroup(groups);
  const group = groups.find((item) => item.id === pinned);
  if (child.groupId !== -1 || child.openerTabId !== opener?.id || child.windowId !== opener?.windowId ||
      !tabInAgentGroup(opener, group, pinned)) return null;
  return pinned;
}

export async function groupPopup(tab) {
  if (!Number.isInteger(tab.openerTabId) || !Number.isInteger(tab.id) || tab.groupId !== -1) return;
  const groups = await chrome.tabGroups.query({});
  const opener = await chrome.tabs.get(tab.openerTabId);
  const child = await chrome.tabs.get(tab.id);
  const groupId = popupGroup(child, opener, groups);
  if (groupId !== null) await chrome.tabs.group({ groupId, tabIds: [child.id] });
}
