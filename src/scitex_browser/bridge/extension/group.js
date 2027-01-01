// The agent group, made by the worker when it is missing.
//
// By the owner's order (2026-12-24: "the plugin should do that") an agent's
// `open` no longer fails because the group was closed: the worker opens ONE new
// tab with the page the agent asked for, in the background, and puts that tab,
// alone, into a new group with the fixed title. When it may: groupDecision()
// in guard.js. The owner's own tabs are never read, moved or grouped here, and
// only explicit bridge commands add tabs to the group.

import { GROUP_TITLE, groupDecision, resolvePinnedGroup } from "./guard.js";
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
  const tab = await chrome.tabs.create({ url: ask.targetUrl, active: false });
  const id = await chrome.tabs.group({ tabIds: [tab.id] });
  await rememberTabOwner(tab.id, owner, id);
  await chrome.tabGroups.update(id, { title: GROUP_TITLE });
  return tab;
}

// Opener metadata cannot identify who opened a tab. Explicit bridge commands
// create and then group their own tabs. Undo inherited membership on new tabs.
export async function keepNewTabPrivate(tab) {
  if (!Number.isInteger(tab.id) || !Number.isInteger(tab.groupId) || tab.groupId < 0) return;
  const groupId = resolvePinnedGroup(await chrome.tabGroups.query({}));
  if (tab.groupId !== groupId) return;
  const current = await chrome.tabs.get(tab.id);
  if (current.groupId === groupId) await chrome.tabs.ungroup(tab.id);
}
