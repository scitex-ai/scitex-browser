// SciTeX Browser Bridge (v3) - service worker.
//
// Connects OUT to the local bridge on the loopback interface, using a pairing
// secret this worker generates itself and keeps in chrome.storage, and runs
// agent commands on the tabs the operator has placed in the agent tab group.
// Every command passes authorize() in guard.js, against tab and group data
// read fresh from the browser, when it arrives and again immediately before it
// acts. This worker never creates, moves, groups, activates or closes tabs and
// never opens a window: the operator places tabs in the group by hand.
//
// Operator-only controls (pairing, pause, timer, chat, yes/no answers) arrive
// from the side panel page of this extension only (isPanelSender). No agent
// command reaches them.
//
// What is kept where:
//   chrome.storage.local    pairing secret, paused, the optional timer's end
//   chrome.storage.session  the chat of the current conversation (chat.js)
//   memory only             "don't ask again in this conversation"
// There is no key, anywhere, that turns the yes/no question off for good.

import {
  GROUP_TITLE, WRITE_COMMANDS, FIELD_RULES, resolvePinnedGroup, authorize,
  accessGranted, actDeadline, actExpired, confirmReason, skipApplies, sensitiveField,
  isLoginUrl, auditRecord, isPanelSender, cleanChatText, cleanVersion, newerVersion,
} from "./guard.js";
import { deniedCategory } from "./denylist.js";
import { pageSnapshot, pageAct } from "./page.js";
import { BRIDGE_PORT } from "./config.js";
import {
  pageOf, conversationId, chatAppend, chatPatch, loginNotice, scanGroup, resetConversation,
} from "./chat.js";
import { sleep, Stopped, resolveTarget, waitComplete, inject } from "./target.js";
import { watchPanels } from "./panelscope.js";

const KEEPALIVE_MS = 20000;
const VERSION = chrome.runtime.getManifest().version;
let staged = ""; // version of the copy on disk, as the bridge reports it
const CONFIRM_MS = 120000;
const PANEL_URL = chrome.runtime.getURL("panel.html");
let lastLink = "never connected";

let ws = null;
let keepalive = null;
let connected = false;
let busy = 0;
let killGen = 0; // bumped when the operator pauses: in-flight actions stop
let skip = null; // { conversationId }: memory only, see guard.js
const panels = new Set(); // open side panel ports
const confirms = new Map(); // id -> { deadline, resolve }

// Clicking the toolbar icon opens the side panel (the operator's gesture) on a
// tab in the agent group; on any other tab there is no panel (panelscope.js).
if (chrome.sidePanel) chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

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
  await chrome.storage.local.set({ pairSecret: secret });
  if (ws) ws.close();
  ws = null;
  await connect(true);
}

async function newConversation() {
  skip = null;
  denyAllConfirms();
  await resetConversation();
  await scanGroup().catch(() => {});
}

// Operator -> agents. The text comes from the panel's own input box and from
// nowhere else; it is sent only over the paired connection.
async function chatSend(raw) {
  const text = cleanChatText(raw);
  if (!text) return { ok: false, error: "empty" };
  if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return { ok: false, error: "bridge not connected" };
  ws.send(JSON.stringify({ type: "chat", text }));
  await chatAppend({ kind: "out", text });
  return { ok: true };
}

// ---------------------------------------------------------------- indicator
async function paint() {
  const paused = await isPaused();
  const acting = busy > 0;
  const asking = confirms.size > 0;
  let text = "";
  let badge = "#1E293B";
  if (asking) { text = "?"; badge = "#D93025"; }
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

// ----------------------------------------------------------- yes/no question
// One line in the chat. No window is created, so nothing takes the keyboard or
// the pointer away from what he is doing. Unanswered = no.
async function skipNow() {
  return skipApplies({
    skip, conversationId: await conversationId(), panelOpen: panels.size > 0, paused: await isPaused(),
  });
}

async function askOperator(text, agent) {
  const id = Date.now() * 100 + Math.floor(Math.random() * 100);
  const deadline = Date.now() + CONFIRM_MS;
  await chatAppend({ kind: "ask", id, agent, text, deadline, answer: "" });
  const answer = await new Promise((resolve) => {
    const done = (v) => {
      if (!confirms.has(id)) return;
      confirms.delete(id);
      resolve(v);
    };
    confirms.set(id, { deadline, resolve: done });
    paint().catch(() => {});
    setTimeout(() => done("timeout"), CONFIRM_MS);
  });
  await chatPatch(id, { answer });
  paint().catch(() => {});
  return answer === "yes";
}

function denyAllConfirms() {
  for (const entry of [...confirms.values()]) entry.resolve("no");
}

function question(cmd, agent, args, element) {
  if (cmd === "open") return agent + ": " + pageOf(args.url) + " を開いてよいですか？";
  const what = element.kind === "link" ? "リンク" : "ボタン";
  return agent + ": " + what + "「" + (element.label || String(args.selector || "").slice(0, 60)) + "」を押してよいですか？";
}

// ----------------------------------------------------------------- dispatch
async function check(msg, args) {
  const t = await resolveTarget(args);
  const decision = authorize({
    cmd: msg.cmd, allowWrite: msg.allowWrite === true, paused: await isPaused(),
    expired: (await timerState()).expired, access: await hasAccess(),
    tab: t.tab, group: t.group, pinnedGroupId: t.pinnedGroupId, targetUrl: args.url,
  });
  return { ...t, decision };
}

const SIGN_IN = "denied: sign-in page; the operator signs in himself, agents never touch a sign-in form";

// What the agent gets back after an action that may have landed on a sign-in page.
async function landed(tab, extra) {
  const out = { ok: true, tabId: tab.id, url: tab.url || "", title: tab.title || "", ...extra };
  if (isLoginUrl(tab.url || "")) {
    await loginNotice(tab);
    out.signInRequired = true;
  }
  return out;
}

async function handle(msg, stopped) {
  const cmd = msg.cmd;
  const args = msg.args || {};
  const agent = String(msg.agent || "unknown").slice(0, 60);

  let t = await check(msg, args);
  if (!t.decision.ok) return { ok: false, error: "denied: " + t.decision.reason };

  const describe = () => inject(t.tab.id, pageAct, ["describe", String(args.selector || ""), "", FIELD_RULES]);
  let element = null;
  if (WRITE_COMMANDS.includes(cmd)) {
    if (isLoginUrl(t.tab.url)) {
      await loginNotice(t.tab);
      return { ok: false, error: SIGN_IN, signInRequired: true };
    }
    element = await describe();
    if (!element || !element.ok) return { ok: false, error: (element && element.error) || "element not found" };
    if (element.signIn) {
      await loginNotice(t.tab);
      return { ok: false, error: SIGN_IN, signInRequired: true };
    }
    if (cmd === "fill") {
      if (!element.isField) return { ok: false, error: "element is not a form field" };
      const secret = element.secret || sensitiveField(element.field);
      if (secret) return { ok: false, error: "denied: credential, one-time-code and payment fields are never written by agents (" + secret + ")" };
    }
  }

  // Money and irreversible actions: one yes/no line, unless he said "not in
  // this conversation" and that still holds at this moment.
  let confirmed = "";
  if (confirmReason({ cmd, targetUrl: args.url, element })) {
    if (await skipNow()) {
      confirmed = "not asked this conversation";
    } else {
      const yes = await askOperator(question(cmd, agent, args, element), agent);
      if (stopped()) throw new Stopped();
      if (!yes) return { ok: false, error: "denied: the operator did not say yes to this action" };
      confirmed = "asked";
    }
  }
  // Decide again on fresh data immediately before acting, asked or not.
  t = await check(msg, args);
  if (!t.decision.ok) return { ok: false, error: "denied: " + t.decision.reason };
  if (stopped()) throw new Stopped();
  if (element && confirmed === "asked") {
    // He said yes to what the page showed then: it must still be that.
    const now = await describe();
    const same = now && now.ok && ["label", "kind", "href", "formAction", "formMethod", "submits"].every((k) => now[k] === element[k]);
    if (!same || now.signIn) return { ok: false, error: "denied: the page changed after the operator answered; send the command again" };
  }

  const tab = t.tab;
  const timeout = Math.min(Number(args.timeoutMs) || 30000, 120000);
  switch (cmd) {
    case "list": {
      const tabs = [];
      for (const x of await chrome.tabs.query({ groupId: t.pinnedGroupId })) {
        const c = x.url ? deniedCategory(x.url) : "";
        tabs.push({ tabId: x.id, url: c ? "(hard-denied: " + c + ")" : x.url || "(not readable)", title: c ? "" : x.title || "" });
      }
      const timer = await timerState();
      return { ok: true, group: GROUP_TITLE, tabs, enabled: await hasAccess(), actUntil: timer.actUntil };
    }
    case "open": {
      await chrome.tabs.update(tab.id, { url: args.url });
      return landed(await waitComplete(tab.id, timeout, stopped), { confirmed });
    }
    case "snapshot": {
      const snap = await inject(tab.id, pageSnapshot, [Number(args.maxText) || 20000, FIELD_RULES]);
      if (!snap) return { ok: false, error: "the page could not be read" };
      const out = { ok: true, tabId: tab.id, ...snap };
      delete out.signIn;
      if (snap.signIn || isLoginUrl(snap.url)) {
        await loginNotice({ id: tab.id, url: snap.url });
        out.signInRequired = true;
      }
      return out;
    }
    case "click":
    case "fill": {
      const r = await inject(tab.id, pageAct, [cmd, String(args.selector || ""), String(args.value ?? ""), FIELD_RULES]);
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || "page action failed" };
      await sleep(500);
      return landed(await waitComplete(tab.id, timeout, stopped), { confirmed });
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

async function run(msg) {
  const gen = killGen;
  const stopped = () => gen !== killGen;
  busy++;
  await paint().catch(() => {});
  let result;
  try {
    result = await handle(msg, stopped);
    if (stopped() && result.ok) result = { ok: false, error: "stopped by the operator (pause)" };
  } catch (e) {
    result = e instanceof Stopped
      ? { ok: false, error: "stopped by the operator (pause)" }
      : { ok: false, error: String((e && e.message) || e).slice(0, 300) };
  }
  if (!result.confirmed) delete result.confirmed;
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
async function connect(pairing) {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const cfg = await loadConfig();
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
    if (msg.type === "staged") {
      staged = cleanVersion(msg.version);
      return;
    }
    if (msg.type === "welcome") {
      staged = cleanVersion(msg.staged);
      connected = true;
      lastLink = "paired and connected";
      paint().catch(() => {});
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
    if (ev.code === 4001) lastLink = "refused by the bridge: not paired with it";
    else if (ev.code === 4003) lastLink = "refused: another extension is already connected";
    else lastLink = connected ? "disconnected" : "bridge not reachable";
    if (ws === sock) {
      ws = null;
      connected = false;
      clearInterval(keepalive);
      paint().catch(() => {});
    }
  };
  sock.onerror = () => {};
}

chrome.alarms.create("reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== "reconnect") return;
  connect(false);
  scanGroup().then(() => paint()).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => connect(false));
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
      denyAllConfirms();
    }
    paint().catch(() => {});
  }
});
chrome.tabs.onUpdated.addListener((id, info) => {
  if (info.url || info.groupId != null || info.status === "complete") scanGroup().catch(() => {});
});
chrome.tabs.onRemoved.addListener(() => { scanGroup().catch(() => {}); });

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
  const cfg = await loadConfig();
  const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
  const tabCount = await scanGroup().catch(() => 0);
  const timer = await timerState();
  const { chat } = await chrome.storage.session.get({ chat: [] });
  return {
    connected, configured: !!cfg, link: lastLink, group: GROUP_TITLE, groupFound: pinned != null, tabCount,
    paused: await isPaused(), access: await hasAccess(), actUntil: timer.actUntil, expired: timer.expired,
    skipping: await skipNow(), now: Date.now(), open: [...confirms.keys()], chat,
    staged, update: newerVersion(staged, VERSION),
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

async function answer(m) {
  const entry = confirms.get(Number(m.id));
  if (!entry) return { ok: false, error: "no longer open" };
  // "Not in this conversation" is taken only together with a yes, from the open panel.
  if (m.approve === true && m.skip === true && panels.size > 0) skip = { conversationId: await conversationId() };
  entry.resolve(m.approve === true ? "yes" : "no");
  return { ok: true };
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
  if (m.type === "chat-send") return send(chatSend(m.text));
  if (m.type === "confirm-answer") return send(answer(m));
  // Update: load this extension again from its own folder. Nothing is fetched.
  if (m.type === "update") { setTimeout(() => chrome.runtime.reload(), 200); reply(done()); return false; }
  return false;
});
watchPanels();
connect(false);
