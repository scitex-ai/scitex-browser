// The side panel belongs to the tabs in the agent group. On a tab outside the
// group there is no panel: it is switched on tab by tab, for tabs the browser
// reports as members of the pinned group, and off for every other tab, each
// time a tab is activated, created, attached, or changes group, and when a
// group is created, renamed or removed. While no agent group exists the panel
// is available on every tab, so the owner can still reach setup and pairing.
//
// This only decides where the panel is SHOWN. What agents may touch is decided
// by authorize() in guard.js, unchanged.

import { resolvePinnedGroup, panelBelongs, groupTarget } from "./guard.js";

const PANEL = "panel.html";

// What the last sync saw. The toolbar-click handler (attention.js) needs it
// at once, inside the owner's gesture, before anything can be awaited.
let known = { pinned: null, ids: [], target: null };
export const scopeNow = () => known;

async function syncOnce() {
  const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
  const tabs = await chrome.tabs.query({});
  // Tabs not listed below (one opened this instant) follow the default.
  await chrome.sidePanel.setOptions({ enabled: pinned == null }).catch(() => {});
  const ids = [];
  for (const tab of tabs) {
    const on = panelBelongs(tab, pinned);
    if (on && pinned != null) ids.push(tab.id);
    await chrome.sidePanel.setOptions({ tabId: tab.id, path: PANEL, enabled: on }).catch(() => {});
  }
  const t = groupTarget(tabs, pinned);
  known = { pinned, ids, target: t ? { id: t.id, windowId: t.windowId } : null };
  return known;
}

// One writer at a time; a request that arrives meanwhile runs once more.
let running = null;
let again = false;
export function syncPanels() {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    let seen;
    do {
      again = false;
      seen = await syncOnce();
    } while (again);
    return seen;
  })().finally(() => { running = null; });
  return running;
}

export function watchPanels() {
  const sync = () => { syncPanels().catch(() => {}); };
  chrome.tabs.onCreated.addListener(sync);
  chrome.tabs.onActivated.addListener(sync);
  chrome.tabs.onAttached.addListener(sync);
  chrome.tabs.onRemoved.addListener(sync);
  chrome.tabs.onUpdated.addListener((id, info) => {
    if (info.groupId != null) sync();
  });
  chrome.tabGroups.onCreated.addListener(sync);
  chrome.tabGroups.onUpdated.addListener(sync); // a group renamed to or from the title
  chrome.tabGroups.onRemoved.addListener(sync);
  chrome.runtime.onStartup.addListener(sync);
  chrome.runtime.onInstalled.addListener(sync);
  sync(); // worker start
}
