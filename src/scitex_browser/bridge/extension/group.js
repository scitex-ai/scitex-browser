// The agent group, made by the worker when it is missing.
//
// By the owner's order (2026-12-24: "the plugin should do that") an agent's
// `open` no longer fails because the group was closed: the worker opens ONE new
// tab with the page the agent asked for, in the background, and puts that tab,
// alone, into a new group with the fixed title. When it may: groupDecision()
// in guard.js. The owner's own tabs are never read, moved or grouped here, and
// this is the only file that creates a tab or a group (guard.test.mjs).

import { GROUP_TITLE, groupDecision } from "./guard.js";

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
