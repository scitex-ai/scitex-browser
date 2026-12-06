// SciTeX Browser Bridge - service worker.
//
// Connects OUT to the local bridge on the loopback interface, using a pairing
// secret this worker generates itself and keeps in chrome.storage, and runs
// agent commands. Every command passes authorize() in guard.js, against tab,
// group and granted-site data read fresh from the browser, both when it
// arrives and again immediately before it acts. This worker never creates,
// moves, groups, activates or closes tabs, and never opens a window: the
// operator places tabs in the group by hand and answers prompts in the side
// panel.
//
// Operator-only controls (pairing, pause, time-boxed grant, chat, answers to
// prompts) arrive as runtime messages and are accepted only from the side
// panel page of this extension (isPanelSender). No agent command reaches them.

import {
  GROUP_TITLE, WRITE_COMMANDS, hostsFromPatterns, resolvePinnedGroup, soleTab,
  authorize, needsConfirm, auditRecord, safeFieldsFor, originOf, makeGrant,
  grantValid, grantCovers, isPanelSender, cleanChatText, hostAllowed,
} from "./guard.js";
import { deniedCategory } from "./denylist.js";
import { pageSnapshot, pageAct } from "./page.js";
import { BRIDGE_PORT } from "./config.js";

const KEEPALIVE_MS = 20000;
const CONFIRM_MS = 120000;
const LOG_MAX = 50;
const CHAT_KEEP = 60;
const PANEL_URL = chrome.runtime.getURL("panel.html");
let lastLink = "never connected";

let ws = null;
let keepalive = null;
let connected = false;
let busy = 0;
let killGen = 0; // bumped when the operator pauses: in-flight actions stop
let confirmSeq = 0;
const confirms = new Map(); // id -> { details, deadline, resolve }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Stopped extends Error {}

// Clicking the toolbar icon opens the side panel (the operator's gesture).
if (chrome.sidePanel) chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

async function isPaused() {
  const s = await chrome.storage.local.get({ paused: false });
  return s.paused !== false;
}

// The allowlist is what Chrome says the operator granted, read each time.
async function allowedHosts() {
  const p = await chrome.permissions.getAll();
  return hostsFromPatterns(p.origins);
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
  await clearGrant("pairing changed");
  if (ws) ws.close();
  ws = null;
  await connect(true);
}

// ------------------------------------------------------- time-boxed grant
// Lives in chrome.storage.session: gone when Chrome restarts.
async function readTab(tabId) {
  const tab = await chrome.tabs.get(Number(tabId)).catch(() => null);
  let group = null;
  if (tab && Number.isInteger(tab.groupId) && tab.groupId >= 0) {
    group = await chrome.tabGroups.get(tab.groupId).catch(() => null);
  }
  const pinnedGroupId = resolvePinnedGroup(await chrome.tabGroups.query({}));
  return { tab, group, pinnedGroupId };
}

async function clearGrant(why) {
  const { grant } = await chrome.storage.session.get({ grant: null });
  if (!grant) return;
  await chrome.storage.session.remove("grant");
  await logLine({ ts: new Date().toISOString(), cmd: "grant-end", ok: true, url: grant.origin, error: why });
  paint().catch(() => {});
}

// Returns the grant when it is still valid, else clears it and returns null.
async function liveGrant() {
  const { grant } = await chrome.storage.session.get({ grant: null });
  if (!grant) return null;
  const t = await readTab(grant.tabId);
  const ok = !(await isPaused()) && grantValid({
    grant, now: Date.now(), tab: t.tab, group: t.group, pinnedGroupId: t.pinnedGroupId,
    allowedHosts: await allowedHosts(),
  });
  if (ok) return grant;
  await clearGrant("expired, paused, or the tab left the site or the group");
  return null;
}

async function startGrant(choice, tabId) {
  if (await isPaused()) return { ok: false, error: "paused" };
  const t = await readTab(tabId);
  const grant = makeGrant({
    choice, tab: t.tab, group: t.group, pinnedGroupId: t.pinnedGroupId,
    allowedHosts: await allowedHosts(), now: Date.now(),
  });
  if (!grant) return { ok: false, error: "that tab is not a granted site inside the agent group" };
  await chrome.storage.session.set({ grant });
  await logLine({ ts: new Date().toISOString(), cmd: "grant-start", ok: true, url: grant.origin, error: choice });
  paint().catch(() => {});
  return { ok: true, grant };
}

// ---------------------------------------------------------------- indicator
async function paint() {
  const paused = await isPaused();
  const acting = busy > 0;
  const asking = confirms.size > 0;
  const { grant } = await chrome.storage.session.get({ grant: null });
  const left = grant ? Math.max(0, Math.ceil((grant.expiresAt - Date.now()) / 60000)) : 0;
  let text = "";
  let badge = "#1E293B";
  if (asking) { text = "?"; badge = "#D93025"; }
  else if (acting) { text = "AGT"; badge = "#D93025"; }
  else if (paused) { text = "II"; badge = "#5F6368"; }
  else if (!connected) { text = "off"; badge = "#5F6368"; }
  else if (grant && left > 0) { text = left + "m"; badge = "#B45309"; }
  await chrome.action.setBadgeBackgroundColor({ color: badge });
  await chrome.action.setBadgeText({ text });
  const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
  if (pinned != null) {
    const color = asking || acting ? "red" : paused ? "grey" : grant && left > 0 ? "orange" : "blue";
    await chrome.tabGroups.update(pinned, { color }).catch(() => {});
  }
}

async function logLine(rec) {
  const { log } = await chrome.storage.local.get({ log: [] });
  log.push(rec);
  await chrome.storage.local.set({ log: log.slice(-LOG_MAX) });
}

// ------------------------------------------------------- operator confirmation
// Shown in the side panel. No window is created, so nothing takes the
// keyboard or the pointer away from what he is doing. Unanswered = refused.
function askOperator(details) {
  return new Promise((resolve) => {
    const id = ++confirmSeq;
    const done = (v) => {
      if (!confirms.has(id)) return;
      confirms.delete(id);
      paint().catch(() => {});
      resolve(v);
    };
    confirms.set(id, { details, deadline: Date.now() + CONFIRM_MS, resolve: done });
    paint().catch(() => {});
    setTimeout(() => done(false), CONFIRM_MS);
  });
}

function denyAllConfirms() {
  for (const entry of [...confirms.values()]) entry.resolve(false);
}

// ------------------------------------------------------------------ helpers
// Read the target tab and its group from the browser. The agent supplies at
// most a tab id; group membership is never taken from the agent.
async function resolveTarget(args) {
  const pinnedGroupId = resolvePinnedGroup(await chrome.tabGroups.query({}));
  let tab = null;
  let group = null;
  const explicit = args.tabId != null;
  if (explicit) {
    tab = await chrome.tabs.get(Number(args.tabId)).catch(() => null);
  } else if (pinnedGroupId != null) {
    tab = soleTab(await chrome.tabs.query({ groupId: pinnedGroupId }));
  }
  if (tab && Number.isInteger(tab.groupId) && tab.groupId >= 0) {
    group = await chrome.tabGroups.get(tab.groupId).catch(() => null);
  }
  return { pinnedGroupId, tab, group, explicit };
}

async function check(msg, args) {
  const t = await resolveTarget(args);
  const hosts = await allowedHosts();
  const decision = authorize({
    cmd: msg.cmd, allowWrite: msg.allowWrite === true, paused: await isPaused(),
    tab: t.tab, group: t.group, pinnedGroupId: t.pinnedGroupId,
    allowedHosts: hosts, targetUrl: args.url,
  });
  return { ...t, hosts, decision };
}

async function waitComplete(tabId, timeoutMs, stopped) {
  const end = Date.now() + timeoutMs;
  await sleep(150);
  for (;;) {
    if (stopped()) throw new Stopped();
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error("tab closed");
    if (t.status === "complete" || Date.now() >= end) return t;
    await sleep(200);
  }
}

async function inject(tabId, func, args) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return res ? res.result : null;
}

// ----------------------------------------------------------------- dispatch
async function handle(msg, stopped) {
  const cmd = msg.cmd;
  const args = msg.args || {};

  let t = await check(msg, args);
  if (!t.decision.ok) return { ok: false, error: "denied: " + t.decision.reason };

  let elementLabel = "";
  let elementHref = "";
  const safeNames = t.tab && t.tab.url ? safeFieldsFor(t.tab.url, t.hosts) : [];
  if (WRITE_COMMANDS.includes(cmd)) {
    const d = await inject(t.tab.id, pageAct, ["describe", String(args.selector || ""), "", safeNames]);
    if (!d || !d.ok) return { ok: false, error: (d && d.error) || "element not found" };
    if (cmd === "fill" && d.sensitive) {
      return { ok: false, error: "denied: credential/payment fields are never written by agents (" + d.sensitive + ")" };
    }
    if (cmd === "fill" && !d.safe) {
      return { ok: false, error: "denied: field \"" + d.field + "\" is not on the reviewed safe-field list" };
    }
    elementLabel = d.label;
    elementHref = d.href;
  }

  // Floor first, grant second: needsConfirm() decides, the grant can only
  // remove the prompt of a non-sensitive navigation inside its own origin.
  const grant = await liveGrant();
  const covered = grantCovers({ grantOk: grant != null, grant, cmd, tab: t.tab, targetUrl: args.url });
  const why = needsConfirm({ cmd, tabUrl: t.tab && t.tab.url, targetUrl: args.url, covered });
  if (why) {
    const approved = await askOperator({
      why, cmd, kind: cmd === "open" ? "navigation" : "action", href: elementHref,
      agent: String(msg.agent || "unknown").slice(0, 60),
      page: t.tab && t.tab.url ? t.tab.url.split("?")[0] : "", target: args.url || "",
      element: elementLabel, selector: String(args.selector || "").slice(0, 200),
      value: cmd === "fill" ? String(args.value ?? "") : "",
    });
    if (stopped()) throw new Stopped();
    if (!approved) return { ok: false, error: "denied: the operator did not approve this action" };
  }
  // Decide again on fresh data immediately before acting, prompted or not.
  t = await check(msg, args);
  if (!t.decision.ok) return { ok: false, error: "denied: " + t.decision.reason };
  if (stopped()) throw new Stopped();
  const auto = covered && !why;
  if (auto) {
    // Unprompted only while the grant still stands at the moment of acting.
    const now = await liveGrant();
    if (!grantCovers({ grantOk: now != null, grant: now, cmd, tab: t.tab, targetUrl: args.url })) {
      return { ok: false, error: "denied: the time-boxed grant ended; send the command again to ask the operator" };
    }
  }

  const tab = t.tab;
  const timeout = Math.min(Number(args.timeoutMs) || 30000, 120000);
  switch (cmd) {
    case "list": {
      const tabs = [];
      for (const x of await chrome.tabs.query({ groupId: t.pinnedGroupId })) {
        tabs.push({ tabId: x.id, url: x.url || "(site not granted: hidden)", title: x.title || "" });
      }
      return { ok: true, group: GROUP_TITLE, tabs, allowedHosts: t.hosts, grant: grant ? { origin: grant.origin, expiresAt: grant.expiresAt } : null };
    }
    case "open": {
      await chrome.tabs.update(tab.id, { url: args.url });
      const after = await waitComplete(tab.id, timeout, stopped);
      await liveGrant(); // a redirect off the site ends the grant at once
      return { ok: true, tabId: tab.id, url: after.url || "", title: after.title || "", auto };
    }
    case "snapshot": {
      const snap = await inject(tab.id, pageSnapshot, [Number(args.maxText) || 20000, safeNames]);
      return { ok: true, tabId: tab.id, ...snap };
    }
    case "click":
    case "fill": {
      const r = await inject(tab.id, pageAct, [cmd, String(args.selector || ""), String(args.value ?? ""), safeNames]);
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || "page action failed" };
      await sleep(500);
      const after = await waitComplete(tab.id, timeout, stopped);
      await liveGrant();
      return { ok: true, tabId: tab.id, url: after.url || "", title: after.title || "" };
    }
    case "wait": {
      if (!args.selector) {
        const after = await waitComplete(tab.id, timeout, stopped);
        return { ok: true, tabId: tab.id, url: after.url || "", title: after.title || "" };
      }
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (stopped()) throw new Stopped();
        const r = await inject(tab.id, pageAct, ["exists", String(args.selector), "", []]).catch(() => null);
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
  await logLine(auditRecord(msg.cmd, msg.args, result, result && result.url, msg.agent));
  setTimeout(() => {
    busy = Math.max(0, busy - 1);
    paint().catch(() => {});
  }, 1200);
  return result;
}

// ---------------------------------------------------------------------- chat
async function chatAppend(entry) {
  const { chat } = await chrome.storage.session.get({ chat: [] });
  chat.push(entry);
  await chrome.storage.session.set({ chat: chat.slice(-CHAT_KEEP) });
}

// Operator -> agents. The text comes from the panel's own input box and from
// nowhere else; it is sent only over the paired connection.
async function chatSend(raw) {
  const text = cleanChatText(raw);
  if (!text) return { ok: false, error: "empty" };
  if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return { ok: false, error: "bridge not connected" };
  ws.send(JSON.stringify({ type: "chat", text }));
  await chatAppend({ dir: "out", text, ts: Date.now() });
  return { ok: true };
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
      role: "extension", token: cfg.token, pair: pairing === true, version: chrome.runtime.getManifest().version,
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
      connected = true;
      lastLink = "paired and connected";
      paint().catch(() => {});
      return;
    }
    if (msg.type === "chat-reply") {
      const text = cleanChatText(msg.text);
      if (text) await chatAppend({ dir: "in", agent: String(msg.agent || "agent").slice(0, 60), text, ts: Date.now() });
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
  liveGrant().then(() => paint()).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.session.remove("grant").catch(() => {});
  connect(false);
});
chrome.runtime.onInstalled.addListener(() => connect(false));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.paused) {
    if (changes.paused.newValue !== false) {
      killGen++;
      denyAllConfirms();
      clearGrant("paused").catch(() => {});
    }
    paint().catch(() => {});
  }
});
// The grant ends the moment its tab navigates away, leaves the group or closes,
// or the site is removed from the granted list.
chrome.tabs.onUpdated.addListener(() => { liveGrant().catch(() => {}); });
chrome.tabs.onRemoved.addListener(() => { liveGrant().catch(() => {}); });
chrome.permissions.onRemoved.addListener(() => { liveGrant().catch(() => {}); });

async function panelState() {
  const cfg = await loadConfig();
  const hosts = await allowedHosts();
  const pinned = resolvePinnedGroup(await chrome.tabGroups.query({}));
  const tabs = [];
  if (pinned != null) {
    for (const x of await chrome.tabs.query({ groupId: pinned })) {
      const origin = originOf(x.url || "");
      tabs.push({
        tabId: x.id, title: (x.title || "").slice(0, 80), origin,
        granted: !!origin && hostAllowed(x.url, hosts), denied: origin ? deniedCategory(x.url) : "",
      });
    }
  }
  const grant = await liveGrant();
  const s = await chrome.storage.local.get({ paused: false, log: [] });
  const { chat } = await chrome.storage.session.get({ chat: [] });
  return {
    connected, configured: !!cfg, link: lastLink, group: GROUP_TITLE, groupFound: pinned != null,
    paused: s.paused !== false, hosts, tabs, grant, now: Date.now(),
    confirms: [...confirms.entries()].map(([id, e]) => ({ id, deadline: e.deadline, ...e.details })),
    chat, log: s.log.slice(-20),
  };
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  // Operator controls: only the side panel page of this extension.
  if (!m || !isPanelSender(sender, chrome.runtime.id, PANEL_URL)) return false;
  const answer = (p) => { p.then(reply, (e) => reply({ ok: false, error: String((e && e.message) || e) })); return true; };
  if (m.type === "state") return answer(panelState());
  if (m.type === "pair") return answer(startPairing().then(() => ({ ok: true })));
  if (m.type === "pause") return answer(chrome.storage.local.set({ paused: m.value !== false }).then(() => ({ ok: true })));
  if (m.type === "grant-start") return answer(startGrant(String(m.choice), Number(m.tabId)));
  if (m.type === "grant-stop") return answer(clearGrant("stopped by the operator").then(() => ({ ok: true })));
  if (m.type === "chat-send") return answer(chatSend(m.text));
  if (m.type === "confirm-answer") {
    const entry = confirms.get(Number(m.id));
    if (entry) entry.resolve(m.approve === true);
    reply({ ok: true });
    return false;
  }
  return false;
});
connect(false);
