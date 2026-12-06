// The side panel belongs to the tabs in the agent group and to no other tab.
// There is no global panel: it is switched on tab by tab, for tabs the browser
// reports as members of the pinned group, and switched off again the moment a
// tab leaves. On any other tab the toolbar icon shows a one-line hint instead.

import { resolvePinnedGroup, panelBelongs } from "./guard.js";

const PANEL = "panel.html";
const HINT = "hint.html";

async function syncTab(tab, pinnedGroupId) {
  const on = panelBelongs(tab, pinnedGroupId);
  await chrome.sidePanel.setOptions({ tabId: tab.id, path: PANEL, enabled: on }).catch(() => {});
  await chrome.action.setPopup({ tabId: tab.id, popup: on ? "" : HINT }).catch(() => {});
}

// One writer at a time, and a request that arrives meanwhile runs once more.
let running = null;
let again = false;
export function syncPanels() {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
      for (const tab of await chrome.tabs.query({})) await syncTab(tab, pinned);
    } while (again);
  })().finally(() => { running = null; });
  return running;
}

export function watchPanels() {
  const sync = () => { syncPanels().catch(() => {}); };
  chrome.tabs.onCreated.addListener(sync);
  chrome.tabs.onActivated.addListener(sync);
  chrome.tabs.onAttached.addListener(sync);
  chrome.tabs.onUpdated.addListener((id, info) => {
    if (info.groupId != null || info.status != null) sync();
  });
  chrome.tabGroups.onCreated.addListener(sync);
  chrome.tabGroups.onUpdated.addListener(sync); // a group renamed to or from the title
  chrome.tabGroups.onRemoved.addListener(sync);
  chrome.runtime.onStartup.addListener(sync);
  chrome.runtime.onInstalled.addListener(sync);
  // No panel by default: it exists only where syncTab() switches it on.
  chrome.sidePanel.setOptions({ enabled: false }).catch(() => {}).then(sync);
}
