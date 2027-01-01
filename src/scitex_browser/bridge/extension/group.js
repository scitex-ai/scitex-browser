// The agent group, made by the worker when it is missing.
//
// By the owner's order (2026-12-24: "the plugin should do that") an agent's
// `open` no longer fails because the group was closed: the worker opens ONE new
// tab with the page the agent asked for, in the background, and puts that tab,
// alone, into a new group with the fixed title. When it may: groupDecision()
// in guard.js. The owner's own tabs are never read, moved or grouped here, and
// only explicit bridge commands add tabs to the group.

import { GROUP_TITLE, groupDecision, resolvePinnedGroup, siteHost, webUrl } from "./guard.js";
import { serial } from "./chat.js";
import { urlDenial } from "./denylist.js";
import { rememberTabOwner } from "./tabowners.js";

let last = Promise.resolve(); // one after the other: two agents at once must not make two groups

export function openOwnGroup(ask, owner) {
  const run = last.then(() => make(ask, owner));
  last = run.catch(() => {});
  return run;
}

async function make(ask, owner) {
  const groups = await chrome.tabGroups.query({});
  if (!groupDecision({ ...ask, groups }).ok) return null;
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  const id = await chrome.tabs.group({ tabIds: [tab.id] });
  await rememberTabOwner(tab.id, owner, id);
  await chrome.tabGroups.update(id, { title: GROUP_TITLE });
  return chrome.tabs.update(tab.id, { url: ask.targetUrl });
}

// Save only a completed protected site at the membership change. A later
// navigation, including the first navigation of a new tab, grants nothing.
export function recordSharedSite(id, groupId, tab) {
  return serial(async () => {
    const { sharedSites } = await chrome.storage.session.get({ sharedSites: {} });
    const url = tab?.url;
    if (groupId >= 0 && tab?.groupId === groupId && tab.status === "complete" && !tab.pendingUrl &&
        webUrl(url) && urlDenial(url).tier === 1) {
      sharedSites[id] = { groupId, host: siteHost(url) };
    } else if (Object.hasOwn(sharedSites, id)) {
      delete sharedSites[id];
    } else {
      return;
    }
    await chrome.storage.session.set({ sharedSites });
  });
}

export function wasSharedOnSite(tab, url) {
  return serial(async () => {
    const { sharedSites } = await chrome.storage.session.get({ sharedSites: {} });
    const added = sharedSites[tab.id];
    return added?.groupId === tab.groupId && added.host === siteHost(url);
  });
}

// Chrome can create a page popup in the opener's group before reporting
// its URL. Wait for its first URL, or for an empty browser tab to finish.
const inheritedTabs = new Set();

export function isPendingPopup(tabId) {
  return inheritedTabs.has(tabId);
}

export function forgetPopup(tabId) {
  inheritedTabs.delete(tabId);
}

export async function keepPagePopupPrivate(tab, change = null) {
  if (!change) {
    if (!Number.isInteger(tab.openerTabId) || !Number.isInteger(tab.groupId) || tab.groupId < 0) return;
    inheritedTabs.add(tab.id);
  } else if (!inheritedTabs.has(tab.id)) return;

  const url = change?.url || tab.pendingUrl || tab.url;
  if (!url && change?.status !== "complete") return;
  try {
    if (!webUrl(url)) return;
    const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
    if (tab.groupId !== pinned) return;
    const current = await chrome.tabs.get(tab.id);
    if (current.groupId === pinned) await chrome.tabs.ungroup(tab.id);
  } finally {
    forgetPopup(tab.id);
  }
}
