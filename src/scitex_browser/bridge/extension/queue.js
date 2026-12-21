// The approvals queue and the toolbar indicator (split out of background.js).
import { resolvePinnedGroup } from "./guard.js";
import { fingerprint, sameRequest, newItem } from "./approvals.js";
import { liveApprovals, addApproval, cancelApprovals, pendingCount } from "./approvalstore.js";
import { sha256Hex } from "./purchase.js";
import { raise, lower } from "./attention.js";
import { pageOf, chatAppend, chatPatch } from "./chat.js";
import { busy, isPaused } from "./background.js";
import { connected } from "./link.js";

const QUEUE_NOTICE = "queue"; // the one desktop notification for the whole queue

// ---------------------------------------------------------------- indicator
async function paint() {
  const paused = await isPaused();
  const acting = busy > 0;
  const waiting = await pendingCount();
  const asking = waiting > 0;
  let text = "";
  let badge = "#1E293B";
  if (asking) { text = String(Math.min(waiting, 99)); badge = "#D93025"; }
  else if (acting) { text = "AGT"; badge = "#D93025"; }
  else if (paused) { text = "II"; badge = "#5F6368"; }
  else if (!connected) { text = "off"; badge = "#5F6368"; }
  await chrome.action.setBadgeBackgroundColor({ color: badge });
  await chrome.action.setBadgeText({ text });
  const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
  if (pinned != null) {
    const color = asking || acting ? "red" : paused ? "grey" : "blue";
    await chrome.tabGroups.update(pinned, { color }).catch(() => {});
  }
}

// ------------------------------------------------------- the approvals queue
// A command that needs his yes does not wait for it: it is put in the queue
// (approvals.js) and the agent is told `pending: <id>` at once. He answers in
// the side panel when he has time. So that he cannot miss it: the badge shows
// the count, one desktop notification is raised when the queue stops being
// empty (attention.js; it has no buttons), and the items are pinned at the
// top of the panel.
const CHANGED = { ok: false, error: "denied: what was asked has changed since the request was queued; nothing was done" };

// The question, reached while a command is handled.
//   first time (approved == null): the command is queued; returns the answer for the agent.
//   after his yes (approved = the item): returns null when this is the question he
//   answered, by its fingerprint; otherwise the refusal.
// parts: what the question was built from (see fingerprint() in approvals.js).
async function queued(msg, approved, tab, text, kind, parts) {
  const print = fingerprint(kind, parts);
  if (approved) return sameRequest(approved, kind, print) ? null : { ...CHANGED };
  const id = Date.now() * 100 + Math.floor(Math.random() * 100);
  // The hash he sees for an item: for a reload, the hash of the staged folder as the relay computed it.
  const hash = kind === "reload" ? String(parts[0]) : await sha256Hex(print);
  const item = newItem({ id, now: Date.now(), msg, text, kind, print, hash, tab });
  const before = await pendingCount();
  await addApproval(item);
  await chatAppend({ kind: "ask", id, agent: item.agent, text, answer: "" });
  // one notification for the whole queue, not one per item
  if (before === 0) raise(QUEUE_NOTICE, text);
  paint().catch(() => {});
  return { ok: true, pending: id, kind: item.kind, expires: item.expires, note: "waiting for the owner; ask with `approvals wait " + id + "`" };
}

// An item has been answered or has ended: say so in the chat, clear the notice.
async function settled(item, answer, result) {
  await chatPatch(item.id, { answer });
  if (result && !result.ok) await chatAppend({ kind: "sys", text: "実行しませんでした: " + String(result.error || "").slice(0, 200) });
  if ((await pendingCount()) === 0) lower(QUEUE_NOTICE);
  paint().catch(() => {});
}

// Ends what has ended (time, tab closed, another page) and returns the queue.
async function sweepApprovals() {
  const r = await liveApprovals();
  for (const it of r.ended) await settled(it, "expired");
  return r.items;
}

// Pause and a new pairing cancel everything that is still waiting.
function denyAllConfirms(reason) {
  cancelApprovals(reason || "paused").then(async (gone) => {
    for (const it of gone) await settled(it, "cancelled");
  }).catch(() => {});
}

function question(cmd, agent, args, element) {
  if (cmd === "open") return agent + ": " + pageOf(args.url) + " を開いてよいですか？";
  const what = element.kind === "link" ? "リンク" : "ボタン";
  return agent + ": " + what + "「" + (element.label || String(args.selector || "").slice(0, 60)) + "」を押してよいですか？";
}

export { paint, CHANGED, queued, settled, sweepApprovals, denyAllConfirms, question };
