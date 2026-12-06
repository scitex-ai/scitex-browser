// Making a pending yes/no question impossible to miss.
//
// A question the owner never sees is answered "no" after 120 seconds, every
// time, and the confirm model is then useless. So while one is open the
// worker raises a desktop notification. Its title carries the first line of
// the question (who asks, and which control); its body is the same fixed
// sentence every time. What would be sent - field names and values - is shown
// in the side panel only and never goes to the OS notification centre.
//
// Safety, same as for every operator control:
//   - The notification has NO buttons. It cannot answer the question. The
//     answer is still accepted only from the side panel page (isPanelSender),
//     where the whole text of the question, with every field, is shown.
//   - Clicking the notification (his own gesture) only opens the side panel
//     in the window that holds the agent group. chrome.sidePanel.open is
//     called from that click and from nowhere else; without his click the
//     panel is never opened and nothing takes focus from what he is doing.
//   - The title is the first line of the question the worker built itself,
//     shown as plain text by the system; the body is a constant.
// This file is the only one that uses chrome.notifications or
// chrome.sidePanel.open (guard.test.mjs holds every other file to that).

const PREFIX = "ask-";
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export const NOTICE_BODY = "サイドパネルで内容を確認して「はい／いいえ」を押してください（答えないと実行しません）";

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

// windowOfGroup: async () => the id of the window that holds the agent group, or null.
export function listen(windowOfGroup) {
  if (!chrome.notifications) return;
  chrome.notifications.onClicked.addListener(async (nid) => {
    if (!String(nid).startsWith(PREFIX)) return;
    const windowId = await windowOfGroup().catch(() => null);
    if (windowId != null && chrome.sidePanel && chrome.sidePanel.open) chrome.sidePanel.open({ windowId }).catch(() => {});
  });
}
