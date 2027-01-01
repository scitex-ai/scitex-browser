import { serial } from "./chat.js";

function identity(msg) {
  return [String(msg.agent || ""), msg.job?.id || ""];
}

export function ownsTab(owner, msg, groupId) {
  const [agent, job] = identity(msg);
  return !!agent && owner?.agent === agent && owner.job === job && owner.groupId === groupId;
}

export function rememberTabOwner(tabId, msg, groupId) {
  return serial(async () => {
    const [agent, job] = identity(msg);
    if (!agent || !Number.isInteger(tabId) || !Number.isInteger(groupId)) return;
    const { tabOwners } = await chrome.storage.session.get({ tabOwners: {} });
    tabOwners[tabId] = { agent, job, groupId };
    await chrome.storage.session.set({ tabOwners });
  });
}

export function forgetTabOwner(tabId, groupId) {
  return serial(async () => {
    const { tabOwners } = await chrome.storage.session.get({ tabOwners: {} });
    if (tabOwners[tabId] && (groupId === undefined || tabOwners[tabId].groupId !== groupId)) {
      delete tabOwners[tabId];
      await chrome.storage.session.set({ tabOwners });
    }
  });
}

export async function isBridgeCreatedTab(tab) {
  const { tabOwners } = await chrome.storage.session.get({ tabOwners: {} });
  return tabOwners[tab.id]?.groupId === tab.groupId;
}
