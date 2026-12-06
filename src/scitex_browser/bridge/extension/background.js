// SciTeX Browser Bridge (v3) - service worker.
//
// Connects OUT to the local bridge on the loopback interface, using a pairing
// secret this worker generates itself and keeps in chrome.storage, and runs
// agent commands on the tabs the operator has placed in the agent tab group.
// Every command passes authorize() in guard.js, against tab and group data
// read fresh from the browser, when it arrives and again immediately before it
// acts. This worker never creates, moves, groups or closes tabs and never
// opens a window: the operator places tabs in the group by hand. A tab is
// activated only by his own click on the toolbar icon or on a notification,
// to show him the agent group (attention.js); never for an agent command.
//
// Operator-only controls (pairing, pause, timer, chat, yes/no answers, and the
// 30-minute unlock of a mail or console site) arrive from the side panel page
// of this extension only (isPanelSender). No agent command reaches them.
//
// What is kept where:
//   chrome.storage.local    pairing secret and its time, paused, the optional timer's end
//   chrome.storage.session  the chat of the current conversation (chat.js);
//                           the owner's unlocks (unlockstore.js)
//   memory only             "don't ask again in this conversation"
// There is no key, anywhere, that turns the yes/no question off for good.

import {
  GROUP_TITLE, WRITE_COMMANDS, FIELD_RULES, resolvePinnedGroup, authorize,
  accessGranted, actDeadline, actExpired, confirmReason, skipApplies, sensitiveField,
  isLoginUrl, auditRecord, isPanelSender, cleanChatText, unlockCovers, denialReason, UNLOCK_MS,
  RELOAD_COMMAND, reloadDecision, reloadQuestion, reloadGo, RELOAD_GO_MS, LINK,
  signInPress, signInQuestion, withoutValues, STILL_SIGN_IN,
} from "./guard.js";
import { urlDenial, CATEGORY_JA } from "./denylist.js";
import { unlockDecision, unlockable, unlockAudit, unlockedQuestion, RELOCK_JA } from "./unlock.js";
import { liveUnlocks, addUnlock, dropUnlock, auditKeep, auditTake } from "./unlockstore.js";
import { merchantOf, purchaseQuestion, orderKey, orderReceipt, cleanCaps, yen, sha256Hex, LEFT_MERCHANT, PAYMENT_PAGE } from "./purchase.js";
import { purchaseGate, writeCaps, ledgerAdd, capsState } from "./purchasestore.js";
import { raise, lower, listen } from "./attention.js";
import {
  APPROVALS_COMMAND, PENDING, RUNNING, DENIED, cancelled, fingerprint, controlPrint, newItem, sameRequest,
  agentView, ownItem, panelView, batchIds, pendingOf,
} from "./approvals.js";
import { liveApprovals, addApproval, claimApproval, finishApproval, cancelApprovals, pendingCount } from "./approvalstore.js";
import { cleanImages } from "./images.js";
import { watchPanels, syncPanels, scopeNow } from "./panelscope.js";
import { pageSnapshot, pageAct } from "./page.js";
import { BRIDGE_PORT } from "./config.js";
import {
  pageOf, conversationId, chatAppend, chatPatch, loginNotice, scanGroup, resetConversation,
} from "./chat.js";
import { sleep, Stopped, resolveTarget, waitComplete, inject } from "./target.js";

const KEEPALIVE_MS = 20000;
const RETRY_MS = 3000; // after a connection drops; the alarm retries every 30 s after that
const QUEUE_NOTICE = "queue"; // the one desktop notification for the whole queue
const RELOAD_AFTER_MS = 800; // the answer and its audit line leave first
const VERSION = chrome.runtime.getManifest().version;
const PANEL_URL = chrome.runtime.getURL("panel.html");
let lastLink = "never connected";

let ws = null;
let keepalive = null;
let connected = false;
let busy = 0;
let killGen = 0; // bumped when the operator pauses: in-flight actions stop
let skip = null; // { conversationId }: memory only, see guard.js
let reloadArmed = null; // { staged, until }: his yes to a reload, waiting for the relay's go
const panels = new Set(); // open side panel ports

// The toolbar icon is handled here, not by Chrome: on a group tab it opens the
// side panel; on any other tab it takes him to the group and opens it there
// (listen() in attention.js). The panel is shown on group tabs only (panelscope.js).
if (chrome.sidePanel) chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});

async function isPaused() {
  const s = await chrome.storage.local.get({ paused: false });
  return s.paused !== false;
}

async function timerState() {
  const s = await chrome.storage.local.get({ actUntil: null });
  return { actUntil: s.actUntil, expired: actExpired(s.actUntil, Date.now()) };
}

// Host access is what Chrome says the operator enabled, read each time.
async function hasAccess() {
  const p = await chrome.permissions.getAll();
  return accessGranted(p.origins);
}

// The pairing secret is generated here, on the operator's click, and lives only
// in chrome.storage (his Chrome profile). It is never written to a file in the
// extension folder and never shown to an agent.
async function loadConfig() {
  const s = await chrome.storage.local.get({ pairSecret: null });
  return s.pairSecret ? { token: s.pairSecret, port: BRIDGE_PORT } : null;
}

async function startPairing() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const secret = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  // Nothing is stored yet. The pairing he has stays until the bridge accepts
  // this new secret, which it does only while its pairing window is open.
  if (ws) ws.close();
  ws = null;
  await connect(true, secret);
}

async function newConversation() {
  skip = null;
  denyAllConfirms("new conversation");
  await resetConversation();
  await scanGroup().catch(() => {});
}

// Operator -> agents. The text comes from the panel's own input box and from
// nowhere else; it is sent only over the paired connection.
// images: what he attached in the panel ({ base64, thumb } each). Each is
// checked (images.js) and sent to the relay in its own message, then the
// line that names them. The chat keeps only the small previews.
async function chatSend(raw, attached) {
  const text = cleanChatText(raw);
  const pics = cleanImages(attached, (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  if (!pics.ok) return { ok: false, error: pics.reason };
  if (!text && !pics.images.length) return { ok: false, error: "empty" };
  if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return { ok: false, error: "bridge not connected" };
  const ids = pics.images.map((_, i) => Date.now() + "-" + i);
  pics.images.forEach((p, i) => ws.send(JSON.stringify({ type: "chat-image", id: ids[i], kind: p.kind, data: p.base64 })));
  const line = { type: "chat", text };
  if (ids.length) line.images = ids;
  ws.send(JSON.stringify(line));
  await chatAppend({ kind: "out", text, ...(ids.length ? { thumbs: pics.images.map((p) => p.thumb), images: ids.length } : {}) });
  return { ok: true };
}

// ------------------------------------------------------------- owner unlock
// The owner allows one tier-1 host on one tab for 30 minutes (unlock.js). The
// request comes from the side panel page only; the host is read from the tab.
function linkOpen() {
  return connected && ws && ws.readyState === WebSocket.OPEN;
}

// The relay shows the current unlocks in `status`. It decides nothing with them.
function pushUnlocks(unlocks) {
  if (linkOpen()) ws.send(JSON.stringify({ type: "unlocks", unlocks: unlocks.map((r) => ({ host: r.host, until: r.until })) }));
}

async function ownerAudit(rec) {
  if (linkOpen()) ws.send(JSON.stringify({ type: "audit", audit: rec }));
  else await auditKeep(rec);
}

async function announce(event, rec, reason) {
  const text = event === "unlock"
    ? "操作を許可しました: " + rec.host + "（" + UNLOCK_MS / 60000 + "分）"
    : "操作の許可を終了しました: " + rec.host + "（" + (RELOCK_JA[reason] || reason) + "）";
  await chatAppend({ kind: "sys", text });
  await ownerAudit(unlockAudit(event, rec, reason, Date.now()));
}

// The unlocks that hold at this moment. Ended ones are dropped, said and audited.
async function unlocksNow(force) {
  const r = await liveUnlocks(force);
  for (const e of r.ended) await announce("relock", e.rec, e.reason);
  if (r.ended.length) pushUnlocks(r.unlocks);
  return r.unlocks;
}
const relock = (force) => unlocksNow(force).catch(() => {});

async function unlockHost(m, sender) {
  const t = await resolveTarget({ tabId: Number(m.tabId) });
  const s = await chrome.storage.local.get({ pairedAt: null });
  const d = unlockDecision({
    sender, runtimeId: chrome.runtime.id, panelUrl: PANEL_URL, tab: t.tab, group: t.group,
    pinnedGroupId: t.pinnedGroupId, paused: await isPaused(), pairedAt: s.pairedAt, now: Date.now(),
  });
  if (!d.ok) return { ok: false, error: d.reason };
  await addUnlock(d.record);
  await announce("unlock", d.record, "");
  pushUnlocks(await unlocksNow());
  scanGroup().catch(() => {});
  return { ok: true, host: d.record.host, until: d.record.until };
}

async function relockHost(m) {
  for (const rec of await dropUnlock(String(m.host || ""), Number(m.tabId))) await announce("relock", rec, "owner");
  pushUnlocks(await unlocksNow());
  scanGroup().catch(() => {});
  return { ok: true };
}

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
async function skipNow(unlocked) {
  return skipApplies({
    skip, conversationId: await conversationId(), panelOpen: panels.size > 0, paused: await isPaused(),
    unlocked: unlocked === true,
  });
}

const CHANGED = { ok: false, error: "denied: what was asked has changed since the request was queued; nothing was done" };

// The question, reached while a command is handled.
//   first time (approved == null): the command is queued; returns the answer for the agent.
//   after his yes (approved = the item): returns null when this is the question he
//   answered, by its fingerprint; otherwise the refusal.
// parts: what the question was built from (see fingerprint() in approvals.js).
async function queued(msg, approved, tab, text, noSkip, kind, parts) {
  const print = fingerprint(kind, parts);
  if (approved) return sameRequest(approved, kind, print) ? null : { ...CHANGED };
  const id = Date.now() * 100 + Math.floor(Math.random() * 100);
  // The hash he sees for an item: for a reload, the hash of the staged folder as the relay computed it.
  const hash = kind === "reload" ? String(parts[0]) : await sha256Hex(print);
  const item = newItem({ id, now: Date.now(), msg, text, noSkip, kind, print, hash, tab });
  const before = await pendingCount();
  await addApproval(item);
  await chatAppend({ kind: "ask", id, agent: item.agent, text, answer: "", noSkip: item.noSkip });
  if (before === 0) raise(QUEUE_NOTICE, text); // one notification for a batch, not one per item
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

// ----------------------------------------------------------------- dispatch
async function check(msg, args) {
  const t = await resolveTarget(args);
  const unlocks = await unlocksNow();
  const decision = authorize({
    cmd: msg.cmd, allowWrite: msg.allowWrite === true, paused: await isPaused(),
    expired: (await timerState()).expired, access: await hasAccess(),
    tab: t.tab, group: t.group, pinnedGroupId: t.pinnedGroupId, targetUrl: args.url,
    unlocks, now: Date.now(),
  });
  return { ...t, decision, unlocks };
}

const SIGN_IN = "denied: sign-in page; the operator signs in himself, agents never touch a sign-in form";

// What the agent gets back after an action that may have landed on a sign-in page.
async function landed(tab, extra) {
  const out = { ok: true, tabId: tab.id, url: tab.url || "", title: tab.title || "", ...extra };
  if (isLoginUrl(tab.url || "")) {
    await loginNotice(tab);
    out.signInRequired = true;
  }
  // A bank, payment-processor or sign-in-provider page: nothing more is done there.
  if (urlDenial(tab.url || "").tier === 2) {
    out.ownersHands = true;
    out.note = PAYMENT_PAGE;
  }
  return out;
}

async function handle(msg, stopped, approved) {
  const cmd = msg.cmd;
  const args = msg.args || {};
  const agent = String(msg.agent || "unknown").slice(0, 60);

  // An agent reads and cancels its own queued items. There is no operation that approves.
  if (cmd === APPROVALS_COMMAND) {
    const mine = (await sweepApprovals()).filter((it) => ownItem(it, agent));
    const op = String(args.op || "list");
    if (op === "list") return { ok: true, approvals: mine.map(agentView) };
    const it = mine.find((x) => x.id === Number(args.id));
    if (!it) return { ok: false, error: "no such approval of yours" };
    if (op === "status") return { ok: true, approval: agentView(it) };
    if (op !== "cancel") return { ok: false, error: "unknown approvals operation" };
    const gone = await finishApproval(it.id, [PENDING], "cancelled", cancelled("cancelled by the agent"));
    if (!gone) return { ok: false, error: "not pending any more" };
    await settled(gone, "cancelled");
    return { ok: true, approval: agentView(gone) };
  }

  // Loading new extension code is his decision, every time: this never passes
  // authorize(), is never skipped, and no timer or unlock answers it for him.
  if (cmd === RELOAD_COMMAND) {
    const d = reloadDecision({
      allowWrite: msg.allowWrite === true, paused: await isPaused(), expired: (await timerState()).expired, staged: args.staged,
    });
    if (!d.ok) return { ok: false, error: "denied: " + d.reason };
    const wait = await queued(msg, approved, null, reloadQuestion(agent, VERSION, args.staged, args.stagedVersion), true, "reload",
      [String(args.staged), String(args.stagedVersion)]);
    if (wait) return wait;
    if (stopped()) throw new Stopped();
    // Not reloaded here: the relay checks the folder once more and says go (below).
    reloadArmed = { staged: args.staged, until: Date.now() + RELOAD_GO_MS };
    return { ok: true, reloading: true, version: VERSION, confirmed: "asked" };
  }

  let t = await check(msg, args);
  if (!t.decision.ok) return { ok: false, error: "denied: " + t.decision.reason };
  // His yes was for a control in one tab: the command must resolve to that tab again.
  if (approved && t.tab.id !== approved.tabId) return { ...CHANGED };

  const describe = () => inject(t.tab.id, pageAct, ["describe", String(args.selector || ""), "", FIELD_RULES]);
  let element = null;
  // On a sign-in page nothing is filled and nothing is clicked, except - asked
  // of him every time - its own sign-in button (signInPress in guard.js).
  let press = null;
  if (WRITE_COMMANDS.includes(cmd)) {
    const signInPage = isLoginUrl(t.tab.url);
    const refuse = async () => {
      await loginNotice(t.tab);
      return { ok: false, error: SIGN_IN, signInRequired: true };
    };
    if (signInPage && cmd !== "click") return refuse();
    element = await describe();
    if (signInPage && (!element || !element.ok)) return refuse();
    if (!element || !element.ok) return { ok: false, error: (element && element.error) || "element not found" };
    if (signInPage || element.signIn) {
      press = signInPress({ cmd, element });
      if (!press.ok) return refuse();
    }
    if (cmd === "fill") {
      if (!element.isField) return { ok: false, error: "element is not a form field" };
      const secret = element.secret || sensitiveField(element.field);
      if (secret) return { ok: false, error: "denied: credential, one-time-code and payment fields are never written by agents (" + secret + ")", ownersHands: true };
    }
  }

  // Buying: only the final order button of a listed merchant, within the
  // owner's caps, asked every time (purchase.js). Anything else that reads
  // like placing an order is refused here, not asked.
  let buy = null;
  if (cmd === "click" && !press) {
    const g = await purchaseGate({ tab: t.tab, element, inject });
    if (g.refuse) return { ok: false, error: "denied: " + g.refuse, ...(g.ownersHands ? { ownersHands: true } : {}) };
    buy = g.buy || null;
  }

  // Money and irreversible actions: one yes/no line, unless he said "not in
  // this conversation" and that still holds at this moment. On a host he
  // unlocked, every fill and every click that is not a plain link is asked,
  // with what is about to be sent, and that memory does not apply.
  const unlocked = t.decision.unlocked || "";
  let confirmed = "";
  if (press) {
    // Never skipped, never answered by a timer or an unlock: his yes, this time.
    const wait = await queued(msg, approved, t.tab, signInQuestion(agent, new URL(t.tab.url).hostname, press.kind, element.label), true, "signin",
      [press.kind, pageOf(t.tab.url), controlPrint(element)]);
    if (wait) return wait;
    if (stopped()) throw new Stopped();
    confirmed = "asked";
  } else if (buy) {
    // Never skipped, never answered by a timer or a site permission: his yes, for this order.
    const wait = await queued(msg, approved, t.tab, purchaseQuestion(agent, buy.merchant, buy.order, buy.caps, buy.spent), true, "purchase",
      [buy.merchant, orderKey(buy.order)]);
    if (wait) return wait;
    if (stopped()) throw new Stopped();
    confirmed = "asked";
  } else if (confirmReason({ cmd, targetUrl: args.url, element, unlocked })) {
    if (!approved && await skipNow(!!unlocked)) {
      confirmed = "not asked this conversation";
    } else {
      const text = unlocked && cmd !== "open"
        ? unlockedQuestion({ cmd, agent, host: unlocked, element, value: args.value, selector: args.selector })
        : question(cmd, agent, args, element);
      const wait = await queued(msg, approved, t.tab, text, !!unlocked, unlocked ? "unlocked" : "plain", [
        cmd, pageOf(t.tab.url), unlocked, cmd === "open" ? String(args.url) : controlPrint(element),
        unlocked && element ? element.formFields : null, cmd === "fill" ? String(args.value ?? "") : null,
      ]);
      if (wait) return wait;
      if (stopped()) throw new Stopped();
      confirmed = "asked";
    }
  }
  // After his yes the command must have arrived at the question he answered
  // (queued() above). If the page now leads to no question, or to another one, nothing is done.
  if (approved && confirmed !== "asked") return { ...CHANGED };
  // Decide again on fresh data immediately before acting, asked or not.
  t = await check(msg, args);
  if (!t.decision.ok) return { ok: false, error: "denied: " + t.decision.reason };
  if ((t.decision.unlocked || "") !== unlocked) return { ok: false, error: "denied: the page changed while the command was waiting; send the command again" };
  if (stopped()) throw new Stopped();
  if (element && confirmed === "asked") {
    // He said yes to what the page showed then: it must still be that,
    // and on an unlocked host the fields he was shown must be unchanged.
    const now = await describe();
    const same = now && now.ok && ["label", "kind", "href", "formAction", "formMethod", "submits"].every((k) => now[k] === element[k]) &&
      (!unlocked || JSON.stringify(now.formFields) === JSON.stringify(element.formFields));
    // A sign-in page must still be one, with the same sign-in button; any other page must not have become one.
    const still = !!now && (press ? now.signIn === element.signIn && signInPress({ cmd, element: now }).kind === press.kind : !now.signIn);
    if (!same || !still) return { ok: false, error: "denied: the page changed after the operator answered; send the command again" };
  }
  if (buy) {
    // One yes = this order. The page, the caps and the record are read again; any difference cancels.
    const again = await purchaseGate({ tab: t.tab, element: await describe(), inject });
    if (!again.buy || again.buy.merchant !== buy.merchant || orderKey(again.buy.order) !== orderKey(buy.order)) {
      return { ok: false, error: "denied: the order changed after the operator answered; nothing was pressed" };
    }
    if (stopped()) throw new Stopped();
  }

  const tab = t.tab;
  const timeout = Math.min(Number(args.timeoutMs) || 30000, 120000);
  switch (cmd) {
    case "list": {
      const tabs = [];
      for (const x of await chrome.tabs.query({ groupId: t.pinnedGroupId })) {
        const d = x.url ? urlDenial(x.url) : null;
        const c = d && d.category && !unlockCovers(t.unlocks, x.id, x.url, Date.now()) ? denialReason(d) : "";
        tabs.push({ tabId: x.id, url: c ? "(denied: " + c + ")" : x.url || "(not readable)", title: c ? "" : x.title || "" });
      }
      const timer = await timerState();
      return {
        ok: true, group: GROUP_TITLE, tabs, enabled: await hasAccess(), actUntil: timer.actUntil,
        unlocked: t.unlocks.map((r) => ({ host: r.host, tabId: r.tabId, until: r.until })),
      };
    }
    case "open": {
      await chrome.tabs.update(tab.id, { url: args.url });
      return landed(await waitComplete(tab.id, timeout, stopped), { confirmed, unlocked });
    }
    case "snapshot": {
      const snap = await inject(tab.id, pageSnapshot, [Number(args.maxText) || 20000, FIELD_RULES]);
      if (!snap) return { ok: false, error: "the page could not be read" };
      const out = { ok: true, tabId: tab.id, ...snap };
      delete out.signIn;
      if (snap.signIn || isLoginUrl(snap.url)) {
        out.elements = withoutValues(out.elements); // no field value leaves a sign-in page
        await loginNotice({ id: tab.id, url: snap.url });
        out.signInRequired = true;
      }
      return out;
    }
    case "click":
    case "fill": {
      // Counted before the press: a press that may have gone through is money spent.
      if (buy) await ledgerAdd({ ts: Date.now(), total: buy.order.total, merchant: buy.merchant });
      const r = await inject(tab.id, pageAct, [press || buy ? "press" : cmd, String(args.selector || ""), String(args.value ?? ""), FIELD_RULES]);
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || "page action failed" };
      await sleep(500);
      const out = await landed(await waitComplete(tab.id, timeout, stopped), { confirmed, unlocked, ...(press ? { signInPress: press.kind } : {}), ...(buy ? { order: await orderReceipt(buy.merchant, buy.order) } : {}) });
      if (press && out.signInRequired) out.note = STILL_SIGN_IN;
      if (buy && merchantOf(out.url) !== buy.merchant) {
        out.ownersHands = true;
        out.note = LEFT_MERCHANT;
      }
      return out;
    }
    case "wait": {
      if (!args.selector) return landed(await waitComplete(tab.id, timeout, stopped));
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (stopped()) throw new Stopped();
        const r = await inject(tab.id, pageAct, ["exists", String(args.selector), "", FIELD_RULES]).catch(() => null);
        if (r && r.ok && r.count > 0) return { ok: true, tabId: tab.id, count: r.count, url: tab.url };
        await sleep(300);
      }
      return { ok: false, error: "timeout waiting for " + args.selector };
    }
  }
  return { ok: false, error: "denied: unhandled command" };
}

async function run(msg, approved) {
  const gen = killGen;
  const stopped = () => gen !== killGen;
  busy++;
  await paint().catch(() => {});
  let result;
  try {
    result = await handle(msg, stopped, approved);
    if (stopped() && result.ok) result = { ok: false, error: "stopped by the operator (pause)" };
  } catch (e) {
    result = e instanceof Stopped
      ? { ok: false, error: "stopped by the operator (pause)" }
      : { ok: false, error: String((e && e.message) || e).slice(0, 300) };
  }
  if (!result.confirmed) delete result.confirmed;
  if (!result.unlocked) delete result.unlocked;
  // The audit record travels with the answer and is written to disk outside
  // the browser. Nothing of it is kept or shown here.
  result.audit = auditRecord(msg.cmd, msg.args, result, result && result.url, msg.agent);
  scanGroup().catch(() => {});
  setTimeout(() => {
    busy = Math.max(0, busy - 1);
    paint().catch(() => {});
  }, 1200);
  return result;
}

// --------------------------------------------------------------- connection
// secret: a new pairing secret to try (startPairing); otherwise the stored one is used.
async function connect(pairing, secret) {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const cfg = secret ? { token: secret, port: BRIDGE_PORT } : await loadConfig();
  if (!cfg) {
    lastLink = "not paired";
    return;
  }
  const sock = new WebSocket("ws://127.0.0.1:" + Number(cfg.port) + "/");
  ws = sock;
  sock.onopen = () => {
    sock.send(JSON.stringify({
      role: "extension", token: cfg.token, pair: pairing === true, version: VERSION,
    }));
    paint().catch(() => {});
    clearInterval(keepalive);
    keepalive = setInterval(() => {
      if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: "ping" }));
    }, KEEPALIVE_MS);
  };
  sock.onmessage = async (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === "welcome") {
      if (secret) await chrome.storage.local.set({ pairSecret: secret, pairedAt: Date.now() });
      connected = true;
      lastLink = "paired and connected";
      paint().catch(() => {});
      // Unlock and relock lines written while the bridge was away, then the current state.
      for (const rec of await auditTake()) sock.send(JSON.stringify({ type: "audit", audit: rec }));
      pushUnlocks(await unlocksNow());
      return;
    }
    // The relay hashed the staged folder again after his yes and it is unchanged.
    // Used once; void after a few seconds, after a pause, or for another hash.
    if (msg.type === "reload-go") {
      const armed = reloadArmed;
      reloadArmed = null;
      if (!reloadGo(armed, msg, Date.now(), await isPaused())) return;
      // Every 30-minute unlock ends with the reload (session storage is cleared); say so in the audit log.
      await relock("extension reloaded");
      setTimeout(() => chrome.runtime.reload(), RELOAD_AFTER_MS);
      return;
    }
    if (msg.type === "reload-refused") {
      // The relay hashed the staged folder after his yes and it is not what he was shown.
      reloadArmed = null;
      await chatAppend({ kind: "sys", text: "再読み込みしませんでした: " + cleanChatText(String(msg.error || "")).slice(0, 200) });
      return;
    }
    if (msg.type === "chat-saved") {
      // The relay says how many of the attached images it kept.
      const refused = Number(msg.refused) || 0;
      if (refused > 0) await chatAppend({ kind: "sys", text: "画像 " + refused + " 枚は保存できませんでした（形式またはサイズ）" });
      return;
    }
    if (msg.type === "chat-reply") {
      const text = cleanChatText(msg.text);
      if (text) await chatAppend({ kind: "in", agent: String(msg.agent || "agent").slice(0, 60), text });
      return;
    }
    if (msg.id == null || typeof msg.cmd !== "string") return;
    const result = await run(msg);
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ id: msg.id, ...result }));
  };
  sock.onclose = (ev) => {
    const was = connected && ws === sock;
    if (ws === sock || ws === null) {
      if (ev.code === 4001) lastLink = secret ? LINK.closed : LINK.unpaired;
      else if (ev.code === 4003) lastLink = LINK.busy;
      else lastLink = connected ? "disconnected" : "bridge not reachable";
    }
    if (ws === sock) {
      ws = null;
      connected = false;
      clearInterval(keepalive);
      paint().catch(() => {});
    }
    // A new secret the bridge refused: the pairing he had still stands, use it.
    if (secret && ev.code === 4001) connect(false);
    else if (was && ev.code !== 4001 && ev.code !== 4003) setTimeout(() => connect(false), RETRY_MS);
  };
  sock.onerror = () => {};
}

chrome.alarms.create("reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== "reconnect") return;
  connect(false);
  relock(); // an unlock whose 30 minutes are over ends here at the latest
  scanGroup().then(() => paint()).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  relock("Chrome restarted"); // session storage is already empty; this says so in the audit if not
  connect(false);
});
chrome.runtime.onInstalled.addListener(() => {
  // Left over from earlier versions: the in-browser log and the timed grant.
  chrome.storage.local.remove(["log"]).catch(() => {});
  chrome.storage.session.remove(["grant"]).catch(() => {});
  connect(false);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.paused) {
    if (changes.paused.newValue !== false) {
      killGen++;
      skip = null;
      reloadArmed = null;
      denyAllConfirms();
      relock("paused");
    }
    paint().catch(() => {});
  }
  if (area === "local" && (changes.pairSecret || changes.pairedAt)) {
    relock("pairing changed");
    denyAllConfirms("pairing changed");
  }
});
chrome.tabs.onUpdated.addListener((id, info) => {
  if (info.groupId != null) relock(); // a tab that left the group loses its unlock
  if (info.url) sweepApprovals().catch(() => {}); // a queued item for the page it left ends
  if (info.url || info.groupId != null || info.status === "complete") scanGroup().catch(() => {});
});
chrome.tabs.onRemoved.addListener(() => {
  relock(); // a closed tab loses its unlock
  sweepApprovals().catch(() => {}); // and its queued items end
  scanGroup().catch(() => {});
});

// The side panel holds a port open while it is open. When the last one
// closes, "don't ask again in this conversation" ends.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "panel" || !isPanelSender(port.sender, chrome.runtime.id, PANEL_URL)) {
    port.disconnect();
    return;
  }
  panels.add(port);
  port.onDisconnect.addListener(() => {
    panels.delete(port);
    if (panels.size === 0) skip = null;
  });
});

async function panelState() {
  const waiting = pendingOf(await sweepApprovals());
  const cfg = await loadConfig();
  const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
  const tabCount = await scanGroup().catch(() => 0);
  const timer = await timerState();
  const { chat } = await chrome.storage.session.get({ chat: [] });
  const unlocks = await unlocksNow();
  const inGroup = pinned == null ? [] : await chrome.tabs.query({ groupId: pinned });
  const unlockableTabs = (await isPaused()) ? [] : unlockable(inGroup, unlocks, Date.now())
    .map((u) => ({ tabId: u.tabId, host: u.host, category: CATEGORY_JA[u.category] || u.category }));
  return {
    unlocked: unlocks.map((r) => ({ host: r.host, tabId: r.tabId, until: r.until })), unlockable: unlockableTabs,
    connected, configured: !!cfg, link: lastLink, group: GROUP_TITLE, groupFound: pinned != null, tabCount,
    paused: await isPaused(), access: await hasAccess(), actUntil: timer.actUntil, expired: timer.expired,
    skipping: await skipNow(), now: Date.now(), open: waiting.map((it) => it.id), approvals: waiting.map(panelView), chat, purchase: await capsState(Date.now()),
  };
}

async function setTimer(choice) {
  if (choice === "off") {
    await chrome.storage.local.set({ actUntil: null });
    return { ok: true };
  }
  const until = actDeadline(choice, Date.now());
  if (until == null) return { ok: false, error: "unknown choice" };
  await chrome.storage.local.set({ actUntil: until });
  return { ok: true };
}

// The spending caps for purchases. The side-panel listener below is the only caller.
async function setCaps(m) {
  const caps = m.clear === true ? null : cleanCaps(m);
  if (!caps && m.clear !== true) return { ok: false, error: "caps must be whole yen, 1 or more, per order not above per 24 hours" };
  await writeCaps(caps);
  await chatAppend({
    kind: "sys", text: caps ? "購入の上限を設定しました: 1回 " + yen(caps.perOrder) + " ／ 24時間 " + yen(caps.perWindow) : "購入の上限を消しました（購入はできません）",
  });
  await ownerAudit({
    ts: new Date().toISOString(), cmd: "owner-purchase-caps", ok: true, by: "owner (side panel)",
    perOrder: caps ? caps.perOrder : null, perWindow: caps ? caps.perWindow : null,
  });
  return { ok: true };
}

// His answer to one item. The side-panel listener below is the only caller.
// yes: the item is claimed (once), and its command runs again from the top
// with the item at hand; handle() does the work only if it arrives at the same
// question (queued()). no: the item ends; nothing runs.
async function answer(m) {
  const id = Number(m.id);
  await sweepApprovals();
  if (m.approve !== true) {
    const gone = await finishApproval(id, [PENDING], "denied", { ...DENIED });
    if (!gone) return { ok: false, error: "no longer open" };
    await ownerAudit({ ...auditRecord(gone.msg.cmd, gone.msg.args, gone.result, gone.page, gone.agent), approval: { id, hash: gone.hash, kind: gone.kind, answer: "no" } });
    await settled(gone, "no");
    return { ok: true };
  }
  const entry = await claimApproval(id);
  if (!entry) return { ok: false, error: "no longer open" };
  // "Not in this conversation" is taken only together with a yes, from the open panel.
  // Never for a question on a host he unlocked.
  if (m.approve === true && m.skip === true && panels.size > 0 && entry.noSkip !== true) skip = { conversationId: await conversationId() };
  const result = await run(entry.msg, entry);
  const audit = result.audit;
  delete result.audit;
  await ownerAudit({ ...audit, approval: { id, hash: entry.hash, kind: entry.kind, answer: "yes", queuedMs: Date.now() - entry.created } });
  const done = await finishApproval(id, [RUNNING], "done", result);
  await settled(done || entry, "yes", result);
  // A reload: the relay hashes the staged folder now, and only it says go.
  if (entry.kind === "reload" && result.ok && result.reloading && linkOpen()) {
    ws.send(JSON.stringify({ type: "reload-approved", staged: String(entry.msg.args.staged || ""), agent: entry.agent }));
  }
  return result.ok ? { ok: true, ran: true } : { ok: true, ran: false, error: result.error };
}

// Several at once: only items of the class that can be silenced for a
// conversation, and only the ids the panel listed when he clicked.
async function answerBatch(m) {
  const ids = batchIds(await sweepApprovals(), m.ids);
  if (!ids) return { ok: false, error: "these cannot be approved together" };
  const out = [];
  for (const id of ids) out.push({ id, ...(await answer({ id, approve: true })) });
  return { ok: true, answers: out };
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  // Operator controls: only the side panel page of this extension.
  if (!m || !isPanelSender(sender, chrome.runtime.id, PANEL_URL)) return false;
  const send = (p) => { p.then(reply, (e) => reply({ ok: false, error: String((e && e.message) || e) })); return true; };
  const done = () => ({ ok: true });
  if (m.type === "state") return send(panelState());
  if (m.type === "pair") return send(startPairing().then(done));
  if (m.type === "pause") return send(chrome.storage.local.set({ paused: m.value !== false }).then(done));
  if (m.type === "timer") return send(setTimer(String(m.choice)));
  if (m.type === "new-conversation") return send(newConversation().then(done));
  if (m.type === "ask-always") { skip = null; reply(done()); return false; }
  if (m.type === "chat-send") return send(chatSend(m.text, m.images));
  if (m.type === "confirm-answer") return send(answer(m));
  if (m.type === "confirm-batch") return send(answerBatch(m));
  // The owner's unlock: this listener is its only caller (see the gate above).
  if (m.type === "unlock-host") return send(unlockHost(m, sender));
  if (m.type === "relock-host") return send(relockHost(m));
  if (m.type === "purchase-caps") return send(setCaps(m));
  return false;
});
watchPanels();
listen(scopeNow, syncPanels);
connect(false);
