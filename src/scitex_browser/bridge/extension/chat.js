// The chat of the current conversation, kept in chrome.storage.session (gone
// when Chrome restarts; a reload he approved hands it on, carry.js), and the two system lines the bridge says by itself:
// why a hard-denied tab is not operated, and that a site needs signing in.

import { resolvePinnedGroup, isLoginUrl, siteHost, signedOutLine, unlockCovers, PANEL_GESTURE_TIERS } from "./guard.js";
import { urlDenial, CATEGORY_JA } from "./denylist.js";
import { keepThumbs } from "./images.js";

const CHAT_KEEP = 200;

// One queue, so two writers never overwrite each other's line.
let chain = Promise.resolve();
export const serial = (fn) => {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
};

export const pageOf = (url) => String(url || "").split("#")[0].split("?")[0];

export async function conversationId() {
  const s = await chrome.storage.session.get({ conversationId: 1 });
  return Number.isInteger(s.conversationId) ? s.conversationId : 1;
}

export function chatAppend(entry) {
  return serial(async () => {
    const { chat } = await chrome.storage.session.get({ chat: [] });
    chat.push({ ts: Date.now(), ...entry });
    await chrome.storage.session.set({ chat: keepThumbs(chat.slice(-CHAT_KEEP)) });
  });
}

export function chatPatch(askId, patch) {
  return serial(async () => {
    const { chat } = await chrome.storage.session.get({ chat: [] });
    for (const m of chat) if (m.kind === "ask" && m.id === askId) Object.assign(m, patch);
    await chrome.storage.session.set({ chat });
  });
}

// The relay stored his line (ref: the key chatSend gave it) for `to`, the
// agent it decided on: said under his line at once (steps.js deliveryLine).
export function chatDelivered(ref, to, stored) {
  return serial(async () => {
    const { chat } = await chrome.storage.session.get({ chat: [] });
    const m = chat.find((x) => x.kind === "out" && x.ref && x.ref === ref);
    if (!m) return;
    Object.assign(m, stored ? { to: String(to || ""), deliveredAt: Date.now() } : { lost: true });
    await chrome.storage.session.set({ chat });
  });
}

// An agent's reply arrived: his lines delivered to that agent count as read.
export function chatReadBy(agent) {
  return serial(async () => {
    const { chat } = await chrome.storage.session.get({ chat: [] });
    let changed = false;
    for (const m of chat) {
      if (m.kind === "out" && m.deliveredAt && !m.readAt && m.to && m.to === String(agent || "").toLowerCase()) {
        m.readAt = Date.now();
        changed = true;
      }
    }
    if (changed) await chrome.storage.session.set({ chat });
  });
}

// A system line that is said once, not on every command.
export function notice(key, text, mark) {
  return serial(async () => {
    const s = await chrome.storage.session.get({ chat: [], noticed: {} });
    if (Object.prototype.hasOwnProperty.call(s.noticed, key)) return;
    s.noticed[key] = mark || "";
    s.chat.push({ ts: Date.now(), kind: "sys", text });
    await chrome.storage.session.set({ chat: s.chat.slice(-CHAT_KEEP), noticed: s.noticed });
  });
}

export function loginNotice(tab) {
  const host = siteHost(tab.url || "");
  if (!host) return Promise.resolve();
  return notice("login:" + tab.id, signedOutLine(host), pageOf(tab.url));
}

// Looks at the tabs in the group: says, once, why a hard-denied tab is not
// operated and that a signed-out site needs the operator. Forgets a line when
// its cause is gone, so it is said again if it comes back. Returns the number
// of tabs in the group.
export async function scanGroup() {
  const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
  const tabs = pinned == null ? [] : await chrome.tabs.query({ groupId: pinned });
  const live = new Map();
  const { unlocks } = await chrome.storage.session.get({ unlocks: [] });
  for (const t of tabs) {
    if (typeof t.url !== "string" || !t.url.startsWith("http")) continue;
    const d = urlDenial(t.url);
    const c = d.category && !unlockCovers(unlocks, t.id, t.url, Date.now()) ? d.category : "";
    if (c && PANEL_GESTURE_TIERS.includes(d.tier)) {
      // Tier 1: denied until he allows it himself, with the button in this panel.
      live.set("deny:" + t.id + ":" + c, { text: "このタブ（" + (CATEGORY_JA[c] || c) + "）は、上の「このサイトをエージェントに操作させる（30分）」を押すまでエージェントが操作しません", mark: "" });
    } else if (c) {
      live.set("deny:" + t.id + ":" + c, { text: "このタブ（" + (CATEGORY_JA[c] || c) + "）はエージェントが操作しません", mark: "" });
    } else if (isLoginUrl(t.url)) {
      live.set("login:" + t.id, { text: signedOutLine(siteHost(t.url)), mark: pageOf(t.url) });
    }
  }
  const byId = new Map(tabs.map((t) => [String(t.id), t]));
  await serial(async () => {
    const { noticed } = await chrome.storage.session.get({ noticed: {} });
    let changed = false;
    for (const key of Object.keys(noticed)) {
      if (live.has(key)) continue;
      // A sign-in line raised for a password box stays while the tab is on that page.
      const tab = key.startsWith("login:") ? byId.get(key.slice(6)) : null;
      if (tab && noticed[key] && pageOf(tab.url) === noticed[key]) continue;
      delete noticed[key];
      changed = true;
    }
    if (changed) await chrome.storage.session.set({ noticed });
  });
  for (const [key, v] of live) await notice(key, v.text, v.mark);
  return tabs.length;
}

export function resetConversation() {
  return serial(async () => {
    const id = (await conversationId()) + 1;
    await chrome.storage.session.remove(["chat", "noticed"]);
    await chrome.storage.session.set({ conversationId: id });
  });
}
