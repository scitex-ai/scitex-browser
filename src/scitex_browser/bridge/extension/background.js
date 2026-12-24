// SciTeX Browser Bridge (v3) - service worker.
//
// Connects OUT to the local bridge on the loopback interface, using a pairing
// secret this worker generates itself and keeps in chrome.storage, and runs
// agent commands on the tabs the operator has placed in the agent tab group.
// Every command passes authorize() in guard.js, against tab and group data
// read fresh from the browser, when it arrives and again immediately before it
// acts. This worker never moves or closes tabs, never touches a tab the operator did
// not put in the group, and never opens a window. When the group is missing it makes
// it again with one new tab (group.js). A tab is activated only by his own click on the toolbar icon or on a notification,
// to show him the agent group (attention.js); never for an agent command.
//
// Operator-only controls (pairing, pause, timer, chat, yes/no answers, the
// 30-minute unlock of a mail or console site, and the 30-minute no-ask of one
// tab) arrive from the side panel page of this extension only (isPanelSender).
// No agent command reaches them.
//
// What is kept where:
//   chrome.storage.local    pairing secret and its time, paused, the optional timer's end;
//                           for the moment of a reload he approved, the hand-over (carry.js)
//   chrome.storage.session  the chat of the current conversation (chat.js);
//                           the owner's unlocks (unlockstore.js)
//                           the owner's no-asks, 30 minutes each (noaskstore.js)
// There is no key, anywhere, that turns the yes/no question off for good, and
// nothing turns it off for money.

import {
  GROUP_TITLE, WRITE_COMMANDS, FIELD_RULES, authorize,
  accessGranted, actExpired, confirmReason, sensitiveField,
  isLoginUrl, auditRecord, isPanelSender, unlockCovers, denialReason,
  RELOAD_COMMAND, reloadDecision, reloadQuestion, RELOAD_GO_MS,
  signInPress, signInQuestion, withoutValues, STILL_SIGN_IN,
} from "./guard.js";
import { urlDenial } from "./denylist.js";
import { unlockedQuestion } from "./unlock.js";
import { merchantOf, purchaseQuestion, orderKey, orderReceipt, LEFT_MERCHANT, PAYMENT_PAGE } from "./purchase.js";
import { purchaseGate, ledgerAdd } from "./purchasestore.js";
import { listen } from "./attention.js";
import { openOwnGroup } from "./group.js";
import {
  APPROVALS_COMMAND, PENDING, RUNNING, DENIED, cancelled, controlPrint,
  agentView, ownItem,
} from "./approvals.js";
import { claimApproval, finishApproval } from "./approvalstore.js";
import { watchPanels, syncPanels, scopeNow } from "./panelscope.js";
import { pageSnapshot, pageAct } from "./page.js";
import {
  pageOf, loginNotice, scanGroup, resetConversation,
} from "./chat.js";
import { sleep, Stopped, resolveTarget, waitComplete, inject } from "./target.js";
// The connection to the relay, the owner's panel controls and the approvals
// queue live in their own modules (link.js, owner.js, queue.js).
import { ws, startPairing, chatSend, linkOpen, ownerAudit, connect, armReload } from "./link.js";
import { unlocksNow, relock, unlockHost, relockHost, noAskOn, noAskStart, noAskStop, panelState, setTimer, setCaps } from "./owner.js";
import { paint, CHANGED, queued, settled, sweepApprovals, denyAllConfirms, question } from "./queue.js";

const VERSION = chrome.runtime.getManifest().version;
const PANEL_URL = chrome.runtime.getURL("panel.html");

let busy = 0;
let killGen = 0; // bumped when the operator pauses: in-flight actions stop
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


async function newConversation() {
  denyAllConfirms("new conversation");
  await resetConversation();
  await scanGroup().catch(() => {});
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
  // His no-ask for this tab (noask.js): read fresh, like the unlocks.
  const noAsk = !!t.tab && Number.isInteger(t.tab.id) && await noAskOn(t.tab.id);
  return { ...t, decision, unlocks, noAsk };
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
    const wait = await queued(msg, approved, null, reloadQuestion(agent, VERSION, args.staged, args.stagedVersion, args.whatsNew), "reload",
      [String(args.staged), String(args.stagedVersion)]);
    if (wait) return wait;
    if (stopped()) throw new Stopped();
    // Not reloaded here: the relay checks the folder once more and says go (below).
    armReload({ staged: args.staged, until: Date.now() + RELOAD_GO_MS });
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

  // Money and irreversible actions: one yes/no item each, every time. On a
  // host he unlocked, every fill and every click that is not a plain link is
  // asked, with what is about to be sent. On a tab under his no-ask only money
  // is asked (confirmReason); the sign-in press and the purchase above stay asked.
  const unlocked = t.decision.unlocked || "";
  const noAsk = t.noAsk === true;
  let confirmed = "";
  if (press) {
    // Never skipped, never answered by a timer or an unlock: his yes, this time.
    const wait = await queued(msg, approved, t.tab, signInQuestion(agent, new URL(t.tab.url).hostname, press.kind, element.label), "signin",
      [press.kind, pageOf(t.tab.url), controlPrint(element)]);
    if (wait) return wait;
    if (stopped()) throw new Stopped();
    confirmed = "asked";
  } else if (buy) {
    // Never skipped, never answered by a timer or a site permission: his yes, for this order.
    const wait = await queued(msg, approved, t.tab, purchaseQuestion(agent, buy.merchant, buy.order, buy.caps, buy.spent), "purchase",
      [buy.merchant, orderKey(buy.order)]);
    if (wait) return wait;
    if (stopped()) throw new Stopped();
    confirmed = "asked";
  } else if (confirmReason({ cmd, targetUrl: args.url, element, unlocked, noAsk })) {
    // Asked every time, each by itself: nothing remembers an earlier yes.
    const text = unlocked && cmd !== "open"
      ? unlockedQuestion({ cmd, agent, host: unlocked, element, value: args.value, selector: args.selector })
      : question(cmd, agent, args, element);
    const wait = await queued(msg, approved, t.tab, text, unlocked ? "unlocked" : "plain", [
      cmd, pageOf(t.tab.url), unlocked, cmd === "open" ? String(args.url) : controlPrint(element),
      unlocked && element ? element.formFields : null, cmd === "fill" ? String(args.value ?? "") : null,
    ]);
    if (wait) return wait;
    if (stopped()) throw new Stopped();
    confirmed = "asked";
  }
  // After his yes the command must have arrived at the question he answered
  // (queued() above). If the page now leads to no question, or to another one, nothing is done.
  if (approved && confirmed !== "asked") return { ...CHANGED };
  // Decide again on fresh data immediately before acting, asked or not.
  t = await check(msg, args);
  if (!t.decision.ok) return { ok: false, error: "denied: " + t.decision.reason };
  if ((t.decision.unlocked || "") !== unlocked) return { ok: false, error: "denied: the page changed while the command was waiting; send the command again" };
  if (noAsk && t.noAsk !== true) return { ok: false, error: "denied: the owner's no-ask ended while the command was waiting; send the command again" };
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
      return landed(await waitComplete(tab.id, timeout, stopped), { confirmed, unlocked, noAsk });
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
      const out = await landed(await waitComplete(tab.id, timeout, stopped), { confirmed, unlocked, ...(press ? { signInPress: press.kind } : {}), ...(buy ? { order: await orderReceipt(buy.merchant, buy.order) } : {}), noAsk });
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

// An `open` refused because the group is gone: the group is made again (group.js,
// which decides). Outside handle(), so the order of its checks stays as it is.
async function makeGroupFor(msg, stopped) {
  if (msg.cmd !== "open") return null;
  const args = msg.args || {};
  const tab = await openOwnGroup({
    cmd: msg.cmd, targetUrl: args.url, paused: await isPaused(), expired: (await timerState()).expired, access: await hasAccess(),
  });
  if (!tab) return null;
  return landed(await waitComplete(tab.id, Math.min(Number(args.timeoutMs) || 30000, 120000), stopped), { madeGroup: true });
}

async function run(msg, approved) {
  const gen = killGen;
  const stopped = () => gen !== killGen;
  busy++;
  await paint().catch(() => {});
  let result;
  try {
    result = await handle(msg, stopped, approved);
    if (!result.ok && !approved) result = (await makeGroupFor(msg, stopped)) || result;
    if (stopped() && result.ok) result = { ok: false, error: "stopped by the operator (pause)" };
  } catch (e) {
    result = e instanceof Stopped
      ? { ok: false, error: "stopped by the operator (pause)" }
      : { ok: false, error: String((e && e.message) || e).slice(0, 300) };
  }
  if (!result.confirmed) delete result.confirmed;
  if (!result.unlocked) delete result.unlocked;
  if (result.noAsk !== true) delete result.noAsk;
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


chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.paused) {
    if (changes.paused.newValue !== false) {
      killGen++;
      armReload(null);
      denyAllConfirms();
      relock("paused");
    }
    paint().catch(() => {});
  }
  if (area === "local" && (changes.pairSecret || changes.pairedAt)) relock("pairing changed");
  if (area === "local" && (changes.pairSecret || changes.pairedAt)) denyAllConfirms("pairing changed");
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
  });
});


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
  if (m.type === "chat-send") return send(chatSend(m.text, m.images));
  if (m.type === "confirm-answer") return send(answer(m));
  // The owner's unlock: this listener is its only caller (see the gate above).
  if (m.type === "unlock-host") return send(unlockHost(m, sender));
  if (m.type === "relock-host") return send(relockHost(m));
  // The owner's no-ask: this listener is its only caller (see the gate above).
  if (m.type === "noask-start") return send(noAskStart(m, sender));
  if (m.type === "noask-stop") return send(noAskStop(m));
  if (m.type === "purchase-caps") return send(setCaps(m));
  return false;
});
watchPanels();
listen(scopeNow, syncPanels);
connect(false);

// For link.js, owner.js and queue.js.
export { VERSION, PANEL_URL, busy, isPaused, timerState, hasAccess, run };
