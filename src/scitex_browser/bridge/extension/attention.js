// Making a pending yes/no question impossible to miss.
//
// A question the owner never sees is never answered, and the agent's work
// waits. So when the queue of questions stops being empty the worker raises
// ONE desktop notification (not one per question), and clears it when the
// queue is empty again. Its title carries the first line of
// the question (who asks, and which control); its body is the same fixed
// sentence every time. What would be sent - field names and values - is shown
// in the side panel only and never goes to the OS notification centre.
//
// Safety, same as for every operator control:
//   - The notification has NO buttons. It cannot answer the question. The
//     answer is still accepted only from the side panel page (isPanelSender),
//     where the whole text of the question, with every field, is shown.
//   - Clicking the notification, or the toolbar icon, is his own gesture.
//     Only then is the side panel opened, and only then - when he is on a tab
//     outside the agent group - is the group tab he used last shown to him.
//     Without his click the panel is never opened, no tab is activated and
//     nothing takes focus from what he is doing. No agent command, no relay
//     message and no page reaches bring().
//   - The title is the first line of the question the worker built itself,
//     shown as plain text by the system; the body is a constant.
// This file is the only one that uses chrome.notifications,
// chrome.sidePanel.open, chrome.windows or activates a tab (guard.test.mjs
// holds every other file to that; attention.test.mjs pins what this one does).

const PREFIX = "ask-";
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export const NOTICE_BODY = "サイドパネルで内容を確認して「はい／いいえ」を押してください（答えるまで実行しません）";

// Pure. text: the question as shown in the panel (first line = what is asked).
// Nothing after the first line reaches the notification.
export function attentionNotice(text) {
  const first = String(text == null ? "" : text).split("\n").map((l) => l.trim()).filter(Boolean)[0] || "";
  return { title: cut("エージェントが確認を待っています: " + first, 120), message: NOTICE_BODY };
}

export function raise(id, text) {
  if (!chrome.notifications) return;
  const n = attentionNotice(text);
  chrome.notifications.create(PREFIX + id, {
    type: "basic", iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
    title: n.title, message: n.message, priority: 2, requireInteraction: true,
  }, () => void chrome.runtime.lastError);
}

export function lower(id) {
  if (chrome.notifications) chrome.notifications.clear(PREFIX + id, () => void chrome.runtime.lastError);
}

// His click on the toolbar icon, or on a pending-question notification: open
// the panel and, when he is on a tab outside the agent group, take him to the
// group tab he used last.
// scope:  () => { pinned, ids, target } as the last sync saw it (panelscope.js)
// resync: async () => the same, read fresh
// clicked: the tab the toolbar icon was clicked on; undefined for a notification.
// (An async function runs up to its first await at once, inside the gesture.)
export async function bring(scope, resync, clicked) {
  const s = scope();
  const here = clicked && Number.isInteger(clicked.id) ? clicked.id : null;
  const open = (tabId) => {
    if (chrome.sidePanel && chrome.sidePanel.open) chrome.sidePanel.open({ tabId }).catch(() => {});
  };
  // 1. Inside his gesture, before anything is awaited: Chrome opens a side
  //    panel only then. On the tab he clicked (the setup panel when no group
  //    exists yet), and on the group's tabs so it is there when he arrives.
  if (here != null) open(here);
  for (const tabId of s.ids) if (tabId !== here) open(tabId);
  // 2. Then show him the group tab, unless he is already on one.
  if (here != null && s.ids.includes(here)) return false;
  let f = s;
  if (!s.target) {
    try {
      f = await resync();
    } catch {
      return false;
    }
  }
  if (!f || !f.target || (here != null && f.ids.includes(here))) return false;
  chrome.tabs.update(f.target.id, { active: true }).catch(() => {});
  chrome.windows.update(f.target.windowId, { focused: true }).catch(() => {});
  if (!s.ids.includes(f.target.id)) open(f.target.id); // the worker had just started: not opened in step 1
  return true;
}

export function listen(scope, resync) {
  chrome.action.onClicked.addListener((tab) => { bring(scope, resync, tab); });
  if (!chrome.notifications) return;
  chrome.notifications.onClicked.addListener((nid) => {
    if (String(nid).startsWith(PREFIX)) bring(scope, resync, undefined);
  });
}
