// SciTeX Browser Bridge (v3) - service worker.
//
// Connects OUT to the local bridge on the loopback interface, using a pairing
// secret this worker generates itself and keeps in chrome.storage, and runs
// agent commands in the SciTeX Agents group. It checks the live group,
// page and site delegation before acting.
//
// The extension panel is the only place to pair, pause, set limits,
// delegate sites, or answer a queued question.

import {
  GROUP_TITLE, WRITE_COMMANDS, FIELD_RULES, authorize, webUrl, resolvePinnedGroup,
  accessGranted, actExpired, confirmReason, sensitiveField,
  isLoginUrl, auditRecord, isPanelSender, denialReason,
  RELOAD_COMMAND, reloadDecision, reloadQuestion, RELOAD_GO_MS,
  signInPress, signInQuestion, withoutValues, STILL_SIGN_IN,
} from "./guard.js";
import { urlDenial } from "./denylist.js";
import { unlockedQuestion } from "./unlock.js";
import { purchaseQuestion, orderKey, orderReceipt, LEFT_MERCHANT, PAYMENT_PAGE, purchaseUrl, PURCHASE_CAPS_REQUIRED } from "./purchase.js";
import { isPaymentPage, purchaseGate, ledgerAdd, readCaps, acknowledgeOrder } from "./purchasestore.js";
import { listen } from "./attention.js";
import { forgetPopup, isPendingPopup, keepPagePopupPrivate, openOwnGroup, recordSharedSite, wasSharedOnSite } from "./group.js";
import {
  APPROVALS_COMMAND, PENDING, RUNNING, DENIED, cancelled, controlPrint,
  agentView, ownItem,
} from "./approvals.js";
import { claimApproval, finishApproval } from "./approvalstore.js";
import { watchPanels, syncPanels, scopeNow } from "./panelscope.js";
import { editWithFormHold } from "./formhold.js";
import { pageAct } from "./page.js";
import { pdfSource, readPdf } from "./savepdf.js";
import {
  pageOf, loginNotice, scanGroup, resetConversation, serial,
} from "./chat.js";
import { sleep, Stopped, resolveTarget, waitComplete, inject } from "./target.js";
// The connection to the relay, the owner's panel controls and the approvals
// queue live in their own modules (link.js, owner.js, queue.js).
import { pdfRelay, ws, startPairing, chatSend, linkOpen, ownerAudit, connect, armReload } from "./link.js";
import { unlocksNow, relock, reportNoAsks, delegateStart, delegateUpdate, delegateStop, panelState, setTimer, setCaps } from "./owner.js";
import { delegatesAction, delegatesUrl } from "./delegation.js";
import { navigationConfirmation } from "./confirm.js";
import { clickWithPopupCheck } from "./popup.js";
import { capturePage } from "./capture.js";
import { forgetTabOwner, ownsTab, rememberTabOwner } from "./tabowners.js";
import { currentDelegation } from "./delegationstore.js";
import { paint, CHANGED, queued, settled, sweepApprovals, denyAllConfirms, question } from "./queue.js";

const activeEdits = new Set();
const VERSION = chrome.runtime.getManifest().version;
const PANEL_URL = chrome.runtime.getURL("panel.html");

let busy = 0;
let killGen = 0; // bumped when the operator pauses: in-flight actions stop
const jobGrants = new Map();
const JOB_MS = 30 * 60 * 1000;
const taskNames = {
  list: "共有タブを確認", open: "ページを開く", snapshot: "ページを読む", wait: "ページを待つ",
  fill: "フォームに入力", click: "ページを操作", "save-pdf": "PDFを保存", "capture-page": "ページを画像で保存", "close-tab": "自分のタブを閉じる",
  "new-tab": "新しいタブを開く", "print-page": "印刷画面を開く",
};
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
  jobGrants.clear();
  await chrome.storage.session.remove("bridgeWork");
  denyAllConfirms("new conversation");
  await resetConversation();
  await scanGroup().catch(() => {});
}






function storeBackEntry(tabId, entry) {
  return serial(async () => {
    const { bridgeBack } = await chrome.storage.session.get({ bridgeBack: {} });
    if (entry) bridgeBack[tabId] = entry;
    else delete bridgeBack[tabId];
    await chrome.storage.session.set({ bridgeBack });
  });
}

const PROTECTED_SITE = "the owner must select this protected site in the side panel";

async function protectedSiteDenied(tab, selection, url = tab?.url) {
  if (urlDenial(url).tier !== 1) return false;
  if (selection?.until > Date.now() && (!tab || selection.groupId === tab.groupId) &&
      delegatesUrl(selection, url)) return false;
  return !tab || !await wasSharedOnSite(tab, url);
}

// ----------------------------------------------------------------- dispatch
async function check(msg, args) {
  const t = await resolveTarget(args);
  const unlocks = await unlocksNow();
  const selection = await currentDelegation();
  const delegation = t.tab && selection?.rows.find((row) => row.tabId === t.tab.id &&
    webUrl(t.tab.url) && row.origin === new URL(t.tab.url).origin);
  const decision = authorize({
    cmd: msg.cmd, allowWrite: msg.allowWrite === true, paused: await isPaused(),
    expired: (await timerState()).expired, access: await hasAccess(),
    tab: t.tab, group: t.group, pinnedGroupId: t.pinnedGroupId, targetUrl: args.url,
    unlocks, now: Date.now(), delegated: !!delegation,
  });
  if (decision.ok) {
    if (t.tab && msg.cmd !== "list" && msg.cmd !== "new-tab" && isPendingPopup(t.tab.id)) {
      return { ...t, decision: { ok: false, reason: "the new tab has not been shared by the operator" } };
    }
    const opensProtected = msg.cmd === "new-tab"
      ? await protectedSiteDenied(null, selection, args.url)
      : msg.cmd === "open" && await protectedSiteDenied(t.tab, selection, args.url);
    const readsProtected = t.tab && !["list", "new-tab", "close-tab"].includes(msg.cmd) &&
      await protectedSiteDenied(t.tab, selection);
    if (opensProtected || readsProtected) {
      return { ...t, decision: { ok: false, reason: PROTECTED_SITE } };
    }
  }
  // His no-ask for this tab (noask.js): read fresh, like the unlocks.
  let grant;
  if (msg.job && msg.cmd !== "ask-browser" && decision.ok) {
    const { jobRequests } = await chrome.storage.local.get({ jobRequests: false });
    grant = jobGrants.get(msg.job.id);
    const origin = t.tab && new URL(t.tab.url).origin;
    if (!jobRequests || !grant || grant.agent !== msg.job.agent || grant.task !== msg.job.task ||
        grant.jobUntil !== msg.job.until || Date.now() >= Math.min(grant.until, msg.job.until) ||
        t.tab?.id !== grant.tabId || origin !== grant.origin || t.pinnedGroupId !== grant.groupId ||
        (msg.cmd === "open" && new URL(args.url).origin !== grant.origin)) {
      return { ...t, decision: { ok: false, reason: "the job needs a current 30-minute browser approval for this tab" } };
    }
  }
  const live = selection && selection.until > Date.now();
  const current = live ? delegation : null;
  if (decision.ok && ["save-pdf", "download", "capture-page"].includes(msg.cmd) && !current) {
    return { ...t, decision: { ok: false, reason: "Select the site in the side panel and press 「全部任せる」 to save files" } };
  }
  const noAsk = !!current;
  return { ...t, decision, unlocks, noAsk, grant, delegation: current, selection: live ? selection : null };
}

const SIGN_IN = "denied: the operator handles sign-in and other buttons on this page";

// What the agent gets back after an action that may have landed on a sign-in page.
async function landed(tab, extra) {
  if (urlDenial(tab.url).tier === 1 && (tab.groupId !== resolvePinnedGroup(await chrome.tabGroups.query({})) ||
      await protectedSiteDenied(tab, await currentDelegation()))) {
    return { ok: false, tabId: tab.id, error: "denied: " + PROTECTED_SITE,
      ...(extra?.order ? { order: extra.order } : {}) };
  }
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

async function saveShownPdf(msg, t, args, stopped) {
  if (!pdfRelay) return { ok: false, error: "update the local relay before saving PDFs" };
  const { tab } = t;
  const record = t.delegation;
  if (!record) return { ok: false, error: "the site permission ended" };
  const anyDocument = msg.cmd === "download";
  const selector = String(args.selector || "");
  const page = tab.url.split("#")[0];
  if (selector) {
    const element = await inject(tab.id, pageAct, ["describe", selector, "", FIELD_RULES]);
    if (!element?.ok || element.signIn || confirmReason({ cmd: "click", element })) {
      return { ok: false, error: "Open the PDF using its View or Download button, then run save-pdf again" };
    }
  }
  const source = await inject(tab.id, pdfSource, [page, selector, anyDocument]);
  if (!source || isLoginUrl(source) || urlDenial(source).tier === 2) return { ok: false, error: "Open the PDF using its View or Download button, or pass the selector for a same-site PDF link" };
  const before = await check(msg, { tabId: tab.id });
  const stillOnPage = (fresh) => fresh.decision.ok && fresh.tab.url.split("#")[0] === page &&
    fresh.delegation?.until === record.until && fresh.delegation.origin === record.origin;
  if (stopped() || !stillOnPage(before) || Date.now() >= record.until) {
    return { ok: false, error: "the page or site permission changed" };
  }
  const { actUntil } = await timerState();
  const until = Math.min(record.until, actUntil || Infinity, before.grant?.until || Infinity);
  const pdf = await readPdf(source, until, anyDocument);
  const currentSource = await inject(tab.id, pdfSource, [page, selector, anyDocument]);
  await reportNoAsks();
  const after = await check(msg, { tabId: tab.id });
  if (stopped() || currentSource !== source || !stillOnPage(after) || Date.now() >= until) {
    return { ok: false, error: "the document or site permission changed" };
  }
  return { ok: true, url: pageOf(source), unlocked: record.host,
    [anyDocument ? "download" : "pdf"]: { ...pdf, until, unlockUntil: record.until, tabId: tab.id, host: record.host, delegated: true } };
}

async function openGroupedTab(msg, target, args, stopped, approved) {
  const url = args.url;
  const groupId = target.pinnedGroupId;
  const group = await chrome.tabGroups.get(groupId);
  const delegated = delegatesUrl(target.selection, url);
  const needsAnswer = confirmReason({ cmd: "new-tab", targetUrl: url, delegated });
  if (needsAnswer) {
    const wait = await queued(msg, approved, null,
      msg.agent + ": " + pageOf(url) + " を新しいタブで開いてよいですか？",
      "plain", [groupId, url]);
    if (wait) return wait;
  } else if (approved) return { ...CHANGED };
  if (stopped()) throw new Stopped();
  const fresh = await check(msg, args);
  if (!fresh.decision.ok || fresh.pinnedGroupId !== groupId || stopped()) return { ...CHANGED };
  const tab = await chrome.tabs.create({ windowId: group.windowId, url: "about:blank", active: false });
  let navigated = false;
  try {
    await chrome.tabs.group({ groupId, tabIds: [tab.id] });
    const ready = await check(msg, args);
    if (!ready.decision.ok || ready.pinnedGroupId !== groupId || stopped() ||
        (delegated && !delegatesUrl(ready.selection, url))) return { ...CHANGED };
    const grouped = await chrome.tabs.get(tab.id);
    if (grouped.groupId !== groupId || stopped()) return { ...CHANGED };
    await rememberTabOwner(tab.id, msg, groupId);
    await chrome.tabs.update(tab.id, { url });
    navigated = true;
  } finally {
    if (!navigated) {
      const unused = await chrome.tabs.get(tab.id).catch(() => null);
      if (unused?.url === "about:blank" && !unused.pendingUrl) await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
  return landed(await waitComplete(tab.id, Math.min(Number(args.timeoutMs) || 30000, 120000), stopped), needsAnswer ? { confirmed: "asked" } : {});
}

async function openPrintPreview(msg, target, stopped, approved) {
  const { tab } = target;
  if (isLoginUrl(tab.url)) return { ok: false, error: SIGN_IN };
  const wait = await queued(msg, approved, tab,
    msg.agent + ": " + pageOf(tab.url) + " の印刷画面を開いてよいですか？", "plain", ["print-page", tab.url]);
  if (wait) return wait;
  const fresh = await check(msg, { tabId: tab.id });
  if (!fresh.decision.ok || fresh.tab.url !== tab.url || stopped()) return { ...CHANGED };
  const opened = await inject(tab.id, pageAct, ["print", tab.url, null, FIELD_RULES]);
  if (!opened?.ok) return opened || { ok: false, error: "print preview could not be opened" };
  return { ok: true, printPreviewRequested: true, confirmed: "asked", url: pageOf(tab.url) };
}

async function handle(msg, stopped, approved) {
  const cmd = msg.cmd;
  const args = msg.args || {};
  const agent = String(msg.agent || "unknown").slice(0, 60);

  if (cmd === "ask-browser") {
    const { jobRequests, jobRequestsSince } = await chrome.storage.local.get({ jobRequests: false, jobRequestsSince: 0 });
    const job = msg.job;
    if (!jobRequests || !job || Date.now() >= job.until) {
      return { ok: false, error: "job browser requests are unavailable" };
    }
    const target = await check({ cmd: "snapshot" }, args);
    if (!target.decision.ok || isLoginUrl(target.tab.url)) {
      return { ok: false, error: "the owner must share an allowed tab before a job asks" };
    }
    const origin = new URL(target.tab.url).origin;
    const text = agent + "「" + job.task + "」に、このタブを30分貸しますか？";
    const wait = await queued(msg, approved, target.tab, text, "browser",
      [job.id, job.task, target.tab.id, origin, jobRequestsSince]);
    if (wait) return wait;
    const setting = await chrome.storage.local.get({ jobRequests: false, jobRequestsSince: 0 });
    if (stopped() || !setting.jobRequests || setting.jobRequestsSince !== jobRequestsSince || Date.now() >= job.until) {
      return { ...CHANGED };
    }
    const until = Math.min(Date.now() + JOB_MS, job.until);
    for (const [id, grant] of jobGrants) if (grant.until <= Date.now()) jobGrants.delete(id);
    jobGrants.set(job.id, { tabId: target.tab.id, groupId: target.pinnedGroupId, origin, until, agent: job.agent, task: job.task, jobUntil: job.until });
    const bridgeWork = { agent, task: job.task };
    await chrome.storage.session.set({ bridgeWork });
    return { ok: true, confirmed: "asked", until, tabId: target.tab.id };
  }

  if (msg.job && !(await chrome.storage.local.get({ jobRequests: false })).jobRequests) {
    return { ok: false, error: "job browser requests are unavailable" };
  }

  // An agent reads and cancels its own queued items. There is no operation that approves.
  if (cmd === APPROVALS_COMMAND) {
    const mine = (await sweepApprovals()).filter((it) => ownItem(it, agent) && it.msg.job?.id === msg.job?.id);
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
  const task = msg.job?.task || String(msg.task || "").trim().slice(0, 100) || taskNames[cmd];
  const bridgeWork = { agent, task };
  if (task) await chrome.storage.session.set({ bridgeWork });
  if (["open", "new-tab"].includes(cmd) && purchaseUrl(args.url)) {
    const caps = await readCaps();
    return { ok: false, error: caps ? "the order cannot be verified from a URL" : PURCHASE_CAPS_REQUIRED };
  }
  if (cmd === "list") {
    const tabs = [];
    for (const x of await chrome.tabs.query({ groupId: t.pinnedGroupId })) {
      if (isPendingPopup(x.id)) continue;
      const d = x.url ? urlDenial(x.url) : null;
      const restricted = await protectedSiteDenied(x, t.selection);
      const c = restricted ? PROTECTED_SITE :
        d?.tier === 2 ? denialReason(d) : webUrl(x.url) ? "" : "the page is not a plain https page";
      tabs.push({ tabId: x.id, url: c ? "(denied: " + c + ")" : x.url || "(not readable)", title: c ? "" : x.title || "" });
    }
    const timer = await timerState();
    return {
      ok: true, group: GROUP_TITLE, tabs, enabled: await hasAccess(), actUntil: timer.actUntil,
      unlocked: t.unlocks.map((r) => ({ host: r.host, tabId: r.tabId, until: r.until })),
    };
  }
  if (cmd === "new-tab") return openGroupedTab(msg, t, args, stopped, approved);
  if (cmd === "close-tab") {
    if (!Number.isInteger(args.tabId)) return { ok: false, error: "name the tab to close with --tab" };
    const fresh = await check(msg, args);
    const { tabOwners } = await chrome.storage.session.get({ tabOwners: {} });
    if (stopped() || !fresh.decision.ok || fresh.tab.id !== t.tab.id ||
        !ownsTab(tabOwners[t.tab.id], msg, fresh.pinnedGroupId)) {
      return { ok: false, error: "agents can close only a shared tab they opened" };
    }
    const latest = await resolveTarget(args);
    if (stopped() || latest.tab?.id !== fresh.tab.id || latest.tab.groupId !== fresh.pinnedGroupId ||
        latest.group?.id !== fresh.pinnedGroupId || latest.pinnedGroupId !== fresh.pinnedGroupId) return { ...CHANGED };
    await chrome.tabs.remove(fresh.tab.id);
    return { ok: true, tabId: fresh.tab.id };
  }
  if (["switch-tab", "back", "scroll", "key", "hover", "upload"].includes(cmd)) {
    const { tab } = t;
    const result = (ok, extra = {}) => ({ ok, tabId: tab.id, ...extra });
    const sendPage = (action, selector, value = "") =>
      inject(tab.id, pageAct, [action, selector, value, FIELD_RULES, tab.url]);
    const fresh = await check(msg, args);
    if (!fresh.decision.ok || fresh.tab.id !== tab.id || fresh.tab.url !== tab.url || stopped()) return { ...CHANGED };
    if (cmd === "switch-tab") {
      await chrome.tabs.update(tab.id, { active: true });
      return result(true);
    }
    if (cmd === "back" || (cmd === "key" && args.value === "Enter")) {
      // Enter can send what was typed: on a site he did not select, the click on the button asks him.
      if (cmd === "key" && !fresh.delegation) return result(false, { error: "Enter needs the site selected in the side panel; use click for the button" });
      const payment = await isPaymentPage(tab, inject, cmd === "key");
      if (payment !== false) return result(false, { error: payment
        ? "Enter and Back are left to the operator on payment pages"
        : "the page could not be checked for payment controls" });
      if (cmd === "key" && isLoginUrl(tab.url)) return result(false, { error: SIGN_IN });
      const latest = await check(msg, args);
      if (!latest.decision.ok || latest.tab.id !== tab.id || latest.tab.url !== tab.url || stopped()) return { ...CHANGED };
    }
    if (cmd === "back") {
      const mark = await sendPage("history-entry", "");
      const { bridgeBack } = await chrome.storage.session.get({ bridgeBack: {} });
      const stored = bridgeBack[tab.id];
      const previous = mark?.previous || (mark?.key && stored?.key === mark.key &&
        stored?.length === mark.length && stored?.groupId === tab.groupId ? stored.previous : "");
      if (!webUrl(previous)) return result(false, { error: "Chrome did not expose a verifiable HTTPS history entry" });
      const latest = await check(msg, args);
      if (!latest.decision.ok || latest.tab.id !== tab.id || latest.tab.url !== tab.url || stopped()) return { ...CHANGED };
      if (urlDenial(previous).tier === 2 || purchaseUrl(previous) ||
          // An address that open would ask him about is not reached by Back without asking.
          (!delegatesUrl(latest.selection, previous) && navigationConfirmation(previous)) ||
          await protectedSiteDenied(tab, latest.selection, previous) ||
          (latest.grant && new URL(previous).origin !== latest.grant.origin)) {
        return result(false, { error: "the previous page is outside the allowed browsing scope" });
      }
      if (stopped() || await sendPage("history-back", "", mark) !== true) return { ...CHANGED };
      const after = await waitComplete(tab.id, Math.min(Number(args.timeoutMs) || 30000, 120000), stopped, previous);
      return after?.url === previous ? landed(after) : { ok: false, error: "the tab did not reach the expected history entry" };
    }
    if (cmd === "upload" && !fresh.delegation) {
      return result(false, { error: "adding a file requires a live selection for the site" });
    }
    return await sendPage(cmd, String(args.selector || ""), cmd === "upload" ? {
      name: args.name, data: args.data, type: args.type, selectedSites: fresh.selection.hosts,
    } : args.value) || { ...CHANGED };
  }
  if (cmd === "print-page") {
    if (approved && t.tab.id !== approved.tabId) return { ...CHANGED };
    return openPrintPreview(msg, t, stopped, approved);
  }
  // His yes was for a control in one tab: the command must resolve to that tab again.
  if (approved && t.tab.id !== approved.tabId) return { ...CHANGED };

  if (cmd === "save-pdf" || cmd === "download") return saveShownPdf(msg, t, args, stopped);
  if (cmd === "capture-page") {
    const { tab, delegation } = t;
    const stillAllowed = async () => {
      const fresh = await check(msg, { tabId: tab.id });
      return !stopped() && fresh.decision.ok && fresh.tab.url === tab.url &&
        fresh.delegation?.until === delegation.until;
    };
    try {
      const capture = await capturePage(tab, stillAllowed, inject);
      await reportNoAsks();
      if (!(await stillAllowed())) return { ok: false, error: "the page capture was discarded" };
      const { actUntil } = await timerState();
      const until = Math.min(delegation.until, actUntil || Infinity, t.grant?.until || Infinity);
      return { ok: true, url: pageOf(tab.url), seconds: capture.seconds, frames: capture.frames, capture: {
        ...capture, until, unlockUntil: delegation.until, tabId: tab.id, host: delegation.host, delegated: true,
      } };
    } catch (error) {
      return { ok: false, error: "page capture failed: " + error.message };
    }
  }

  const describe = () => inject(t.tab.id, pageAct, ["describe", String(args.selector || ""), "", FIELD_RULES, t.tab.url]);
  let element = null;
  // Classify input fields individually. On a sign-in page other controls
  // still use the existing sign-in button check and approval.
  let press = null;
  if (WRITE_COMMANDS.includes(cmd)) {
    const signInPage = isLoginUrl(t.tab.url);
    const refuse = async () => {
      await loginNotice(t.tab);
      return { ok: false, error: SIGN_IN, signInRequired: true };
    };
    element = await describe();
    if (signInPage && (!element || !element.ok)) return refuse();
    if (!element || !element.ok) return { ok: false, error: (element && element.error) || "element not found" };
    if (cmd === "click" && !element.isToggle && (signInPage || element.signIn)) {
      press = signInPress({ cmd, element });
      if (!press.ok) return refuse();
    }
    if (cmd === "fill" && !element.isField) return { ok: false, error: "element is not a form field" };
    if (cmd === "fill") {
      const secret = element.secret || sensitiveField(element.field);
      if (secret) return { ok: false, error: "denied: credential, one-time-code and payment fields are never written by agents (" + secret + ")", ownersHands: true };
    }
  }

  const unlocked = t.decision.unlocked || "";
  const noAsk = t.noAsk === true;
  const navigation = cmd === "open" ? args.url : "";
  const delegated = delegatesAction(t.selection, t.tab.url, navigation, element);
  const delegatedPurchase = delegated && !!element?.formAction;
  const ticked = delegatesUrl(t.selection, t.tab.url);
  let buy = null;
  if (cmd === "click" && !press) {
    const g = await purchaseGate({ tab: t.tab, element, inject, delegated: delegatedPurchase, ticked });
    if (g.refuse) return { ok: false, error: g.refuse === PURCHASE_CAPS_REQUIRED ? g.refuse : "denied: " + g.refuse, ...(g.ownersHands ? { ownersHands: true } : {}) };
    buy = g.buy || null;
  }
  let confirmed = "";
  if (press) {
    // Never skipped, never answered by a timer or an unlock: his yes, this time.
    const wait = await queued(msg, approved, t.tab, signInQuestion(agent, new URL(t.tab.url).hostname, press.kind, element.label), "signin",
      [press.kind, pageOf(t.tab.url), controlPrint(element)]);
    if (wait) return wait;
    if (stopped()) throw new Stopped();
    confirmed = "asked";
  } else if (buy && !delegatedPurchase) {
    const wait = await queued(msg, approved, t.tab, purchaseQuestion(agent, buy.merchant, buy.order, buy.caps, buy.spent), "purchase",
      [buy.merchant, orderKey(buy.order)]);
    if (wait) return wait;
    if (stopped()) throw new Stopped();
    confirmed = "asked";
  } else if (confirmReason({ cmd, targetUrl: args.url, element, unlocked, noAsk: noAsk && delegated, delegated })) {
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
    const same = now && now.ok && ["label", "kind", "control", "href", "formAction", "formMethod", "submits", "frameDestination", "unknownFrameTarget", "formTarget"].every((k) => now[k] === element[k]) &&
      (!unlocked || JSON.stringify(now.formFields) === JSON.stringify(element.formFields));
    // A sign-in page must still be one, with the same sign-in button; any other page must not have become one.
    const still = !!now && (press
      ? now.signIn === element.signIn && signInPress({ cmd, element: now }).kind === press.kind
      : element.isToggle ? now.isToggle : !now.signIn);
    if (!same || !still) return { ok: false, error: "denied: the page changed after the operator answered; send the command again" };
  }
  if (delegated) {
    const sameDestination = (before, after) => ["href", "formAction", "frameDestination", "unknownFrameTarget", "formTarget"]
      .every((key) => before?.[key] === after?.[key]);
    const liveElement = cmd === "click" ? await describe() : element;
    const ready = await check(msg, args);
    if (stopped() || !ready.decision.ok || ready.tab.id !== t.tab.id || ready.tab.url !== t.tab.url ||
        (cmd === "click" && (!liveElement?.ok || !sameDestination(element, liveElement))) ||
        !delegatesAction(ready.selection, ready.tab.url, navigation, liveElement)) return { ...CHANGED };
  }
  const tab = t.tab;
  const timeout = Math.min(Number(args.timeoutMs) || 30000, 120000);
  switch (cmd) {
    case "open": {
      const trackBack = new URL(tab.url).origin !== new URL(args.url).origin;
      const prior = trackBack ? await inject(tab.id, pageAct, ["history-entry", "", "", FIELD_RULES, tab.url]).catch(() => null) : null;
      if (trackBack) {
        const latest = await check(msg, args);
        if (!latest.decision.ok || latest.tab.id !== tab.id || latest.tab.url !== tab.url ||
            (delegated && !delegatesAction(latest.selection, tab.url, navigation, element)) || stopped()) return { ...CHANGED };
      }
      await chrome.tabs.update(tab.id, { url: args.url });
      const after = await waitComplete(tab.id, timeout, stopped);
      // Chrome's Navigation API hides cross-origin entries. Record only a
      // cross-origin step this worker just added to this shared tab.
      if (prior?.key && after.url === new URL(args.url).href && after.groupId === tab.groupId) {
        const mark = await inject(tab.id, pageAct, ["history-entry", "", "", FIELD_RULES, after.url]).catch(() => null);
        if (mark?.key && !mark.previous && mark.length === prior.length + 1) {
          await storeBackEntry(tab.id, {
            key: mark.key, length: mark.length, groupId: tab.groupId, previous: tab.url,
          });
        }
      }
      return landed(after, { confirmed, unlocked, noAsk });
    }
    case "snapshot": {
      const snap = await inject(tab.id, pageAct, ["snapshot", "", Number(args.maxText) || 20000, FIELD_RULES, tab.url]);
      if (!snap) return { ok: false, error: "the page could not be read" };
      const out = { ok: true, tabId: tab.id, ...snap };
      delete out.signIn;
      delete out.passwordForm;
      const needsSignIn = snap.signIn || isLoginUrl(snap.url);
      if (snap.passwordForm || needsSignIn) out.elements = withoutValues(out.elements);
      if (needsSignIn) {
        await loginNotice({ id: tab.id, url: snap.url });
        out.signInRequired = true;
      }
      return out;
    }
    case "click":
    case "fill": {
      const action = press || buy ? "press" : element.isToggle ? "toggle" : cmd;
      if (activeEdits.has(tab.id)) return { ok: false, error: "the tab is finishing another field edit" };
      const pageArgs = [action, String(args.selector || ""), String(args.value ?? ""), FIELD_RULES, tab.url];
      if (buy || (delegated && cmd === "click" && !press && !element.isToggle)) {
        pageArgs.push(null, {
          href: element.href, formAction: element.formAction,
          frameDestination: element.frameDestination, unknownFrameTarget: element.unknownFrameTarget,
          formTarget: element.formTarget,
        });
      }
      let r;
      if (element.hasPassword && (action === "fill" || action === "toggle")) {
        activeEdits.add(tab.id);
        try {
          r = await editWithFormHold(tab, { func: pageAct, args: pageArgs }, async () => {
            const latest = await check(msg, args);
            return !stopped() && latest.decision.ok && latest.tab.id === tab.id && latest.tab.url === tab.url &&
              (latest.decision.unlocked || "") === unlocked && (!noAsk || latest.noAsk === true);
          });
        } finally {
          activeEdits.delete(tab.id);
        }
      } else {
        const act = async () => {
          if (buy) {
            const current = await describe();
            const again = await purchaseGate({ tab, element: current, inject, delegated: delegatedPurchase, ticked });
            if (again.refuse === PURCHASE_CAPS_REQUIRED) return { ok: false, error: again.refuse };
            if (!again.buy || JSON.stringify(controlPrint(current)) !== JSON.stringify(controlPrint(element)) ||
                again.buy.merchant !== buy.merchant ||
                orderKey(again.buy.order) !== orderKey(buy.order) ||
                JSON.stringify(again.buy.caps) !== JSON.stringify(buy.caps)) {
              return { ok: false, error: "denied: the order or spending cap changed; nothing was pressed" };
            }
          }
          const ready = await check(msg, args);
          if (!ready.decision.ok || stopped() || ready.tab.id !== tab.id || ready.tab.url !== tab.url ||
              (delegated && !delegatesAction(ready.selection, tab.url, "", element))) return { ...CHANGED };
          if (buy) {
            // Reserve the spend and log the attempt before the press.
            const recorded = await ledgerAdd({ ts: Date.now(), total: buy.order.total, merchant: buy.merchant, key: buy.key }, buy.caps);
            if (typeof recorded === "string") return { ok: false, error: recorded, ownersHands: true };
            if (!recorded) return {
              ok: false,
              error: await readCaps() ? "denied: the spending cap no longer allows this order" : PURCHASE_CAPS_REQUIRED,
            };
            const latest = await check(msg, args);
            if (!latest.decision.ok || stopped() || latest.tab.id !== tab.id || latest.tab.url !== tab.url ||
                (delegated && !delegatesAction(latest.selection, tab.url, "", element))) return { ...CHANGED };
            const caps = await readCaps();
            if (!caps) return { ok: false, error: PURCHASE_CAPS_REQUIRED };
            if (JSON.stringify(caps) !== JSON.stringify(buy.caps) || stopped()) return { ...CHANGED };
          }
          return inject(tab.id, pageAct, pageArgs);
        };
        r = cmd === "click" && /download|receipt|領収書|ダウンロード/i.test(element.label || "")
          ? await clickWithPopupCheck(tab, act) : await act();
      }
      if (!r || !r.ok) return { ok: false, ...(r?.popupBlocked ? { popupBlocked: true } : {}), error: r?.error || "page action failed" };
      await sleep(500);
      const out = await landed(await waitComplete(tab.id, timeout, stopped), { confirmed, unlocked, ...(press ? { signInPress: press.kind } : {}), ...(buy ? { order: await orderReceipt(buy.merchant, buy.order, new URL(tab.url).origin) } : {}), noAsk });
      if (r.note) out.note = r.note;
      if (press && out.signInRequired) out.note = STILL_SIGN_IN;
      if (buy && (!webUrl(out.url) || new URL(out.url).hostname !== buy.merchant)) {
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
        const fresh = await check(msg, args);
        if (!fresh.decision.ok || fresh.tab.id !== tab.id || fresh.tab.url !== tab.url) return { ...CHANGED };
        const r = await inject(tab.id, pageAct, ["exists", String(args.selector), "", FIELD_RULES, tab.url]).catch(() => null);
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
  if (msg.cmd !== "open" || msg.job) return null;
  const args = msg.args || {};
  const tab = await openOwnGroup({
    cmd: msg.cmd, targetUrl: args.url, paused: await isPaused(), expired: (await timerState()).expired, access: await hasAccess(),
  }, msg);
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
  if (area === "session" && (changes.noAsks || changes.groupDelegation)) reportNoAsks().catch(() => {});
  if (area === "local" && changes.paused) {
    if (changes.paused.newValue !== false) {
      killGen++;
      jobGrants.clear();
      armReload(null);
      denyAllConfirms();
      relock("paused");
    }
    paint().catch(() => {});
  }
  if (area === "local" && (changes.pairSecret || changes.pairedAt)) relock("pairing changed");
  if (area === "local" && (changes.pairSecret || changes.pairedAt)) jobGrants.clear();
  if (area === "local" && (changes.pairSecret || changes.pairedAt)) denyAllConfirms("pairing changed");
});
chrome.tabs.onCreated.addListener((tab) => { keepPagePopupPrivate(tab).catch(() => {}); });
chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (info.groupId != null) {
    recordSharedSite(id, info.groupId, isPendingPopup(id) ? null : tab).catch(() => {});
    forgetTabOwner(id, info.groupId).catch(() => {});
    relock();
    reportNoAsks().catch(() => {});
  } // a tab that left the group loses its unlock
  keepPagePopupPrivate(tab, info).catch(() => {});
  if (info.url) {
    sweepApprovals().catch(() => {});
    reportNoAsks().catch(() => {});
  } // a queued item for the page it left ends
  if (info.url || info.groupId != null || info.status === "complete") scanGroup().catch(() => {});
});
chrome.tabs.onDetached.addListener((id) => { recordSharedSite(id, -1).catch(() => {}); });
chrome.tabs.onRemoved.addListener((id) => {
  forgetPopup(id);
  recordSharedSite(id, -1).catch(() => {});
  forgetTabOwner(id).catch(() => {});
  storeBackEntry(id, null).catch(() => {});
  relock(); // a closed tab loses its access
  reportNoAsks().catch(() => {});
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
  if (m.type === "job-requests") {
    jobGrants.clear();
    return send(chrome.storage.local.set({ jobRequests: m.enabled === true, jobRequestsSince: Date.now() }).then(done));
  }
  if (m.type === "new-conversation") return send(newConversation().then(done));
  if (m.type === "chat-send") return send(chatSend(m.text, m.images));
  if (m.type === "confirm-answer") return send(answer(m));
  if (m.type === "delegate-start") return send(delegateStart(m));
  if (m.type === "delegate-update") return send(delegateUpdate(m));
  if (m.type === "delegate-stop") return send(delegateStop());
  if (m.type === "purchase-caps") return send(setCaps(m));
  if (m.type === "purchase-checked") return send(acknowledgeOrder(m.key, m.ts));
  return false;
});
watchPanels();
listen(scopeNow, syncPanels);
connect(false);

// For link.js, owner.js and queue.js.
export { VERSION, PANEL_URL, busy, isPaused, timerState, hasAccess, run };
