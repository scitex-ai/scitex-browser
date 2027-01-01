// The worker's connection to the local relay (split out of background.js):
// the pairing secret and the pairing press, the one WebSocket, what the relay
// sends (agent commands, chat replies, the reload go), the operator's chat
// lines going out, and the reconnect alarm. Agent commands are handed to
// run() in background.js; nothing here decides what an agent may do.
import { tell } from "./attention.js";
import { LINK, cleanChatText, reloadGo } from "./guard.js";
import { auditKeep, auditTake } from "./unlockstore.js";
import { cleanFiles } from "./files.js";
import { currentDelegation } from "./delegationstore.js";
import { BRIDGE_PORT } from "./config.js";
import { chatAppend, chatDelivered, chatReadBy, scanGroup } from "./chat.js";
import { VERSION, isPaused, run } from "./background.js";
import { unlocksNow, reportNoAsks, relock, handOver, restoreCarry, discardCarry } from "./owner.js";
import { writeCarry, dropOldCarry } from "./carry.js";
import { paint } from "./queue.js";

const KEEPALIVE_MS = 20000;
const RETRY_MS = 3000; // after a connection drops; the alarm retries every 30 s after that
const RELOAD_AFTER_MS = 800; // the answer and its audit line leave first
let lastLink = "never connected";
let ws = null;
let keepalive = null;
let connected = false;
let reloadArmed = null; // { staged, until }: his yes to a reload, waiting for the relay's go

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

// Operator -> agents. The text comes from the panel's own input box and from
// nowhere else; it is sent only over the paired connection.
// attached: what he attached in the panel ({ base64, thumb, name } each). Each
// is checked (files.js) and sent to the relay in its own message, then the
// line that names them. The chat keeps only the small previews of images, and
// the name and size of documents.
async function chatSend(raw, attached) {
  const text = cleanChatText(raw);
  const sent = cleanFiles(attached, (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  if (!sent.ok) return { ok: false, error: sent.reason };
  if (!text && !sent.files.length) return { ok: false, error: "中身がありません" };
  if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return { ok: false, error: "いまは未接続です。つながってからもう一度送ってください" };
  const pics = sent.files.filter((f) => f.group === "image");
  const docs = sent.files.filter((f) => f.group === "document").map((f) => ({ name: f.name, size: f.size }));
  const ids = sent.files.map((_, i) => Date.now() + "-" + i);
  // The relay answers chat-saved with this key: who the line was stored for.
  const ref = "c" + Date.now() + "-" + Math.floor(Math.random() * 1e6);
  sent.files.forEach((p, i) => ws.send(JSON.stringify(p.group === "image"
    ? { type: "chat-image", id: ids[i], kind: p.kind, data: p.base64 }
    : { type: "chat-file", id: ids[i], name: p.name, data: p.base64 })));
  const line = { type: "chat", text, ref };
  if (ids.length) line.images = ids;
  ws.send(JSON.stringify(line));
  await chatAppend({ kind: "out", text, ref, ...(pics.length ? { thumbs: pics.map((p) => p.thumb), images: pics.length } : {}), ...(docs.length ? { docs } : {}) });
  return { ok: true };
}

// The relay link is open (the owner's unlocks and audit lines travel on it).
function linkOpen() {
  return connected && ws && ws.readyState === WebSocket.OPEN;
}

// The relay shows the current unlocks in `status`. It decides nothing with them.
function pushUnlocks(unlocks) {
  if (linkOpen()) ws.send(JSON.stringify({ type: "unlocks", unlocks: unlocks.map((r) => ({ host: r.host, until: r.until, tabId: r.tabId })) }));
}

function pushNoAsks(noAsks) {
  if (linkOpen()) ws.send(JSON.stringify({ type: "no-asks", noAsks, delegated: noAsks }));
}

async function ownerAudit(rec) {
  if (linkOpen()) ws.send(JSON.stringify({ type: "audit", audit: rec }));
  else await auditKeep(rec);
}

// --------------------------------------------------------------- connection
// secret: a new pairing secret to try (startPairing); otherwise the stored one is used.
let pdfRelay = false;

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
      await currentDelegation("relay reconnected");
      pdfRelay = msg.savePdf === true;
      connected = true;
      lastLink = "paired and connected";
      paint().catch(() => {});
      // Unlock and relock lines written while the bridge was away, then the current state.
      for (const rec of await auditTake()) sock.send(JSON.stringify({ type: "audit", audit: rec }));
      pushUnlocks(await unlocksNow());
      await reportNoAsks();
      return;
    }
    // The relay hashed the staged folder again after his yes and it is unchanged.
    // Used once; void after a few seconds, after a pause, or for another hash.
    if (msg.type === "reload-go") {
      const armed = reloadArmed;
      reloadArmed = null;
      if (!reloadGo(armed, msg, Date.now(), await isPaused())) return;
      // The one place that hands his unlocks, no-asks and chat to the next worker
      // (carry.js). Written now, so the audit line leaves first, and once more
      // right before the reload: what he ended in between is not carried.
      await handOver().catch(() => {});
      setTimeout(() => writeCarry().catch(() => {}).finally(() => chrome.runtime.reload()), RELOAD_AFTER_MS);
      return;
    }
    if (msg.type === "reload-refused") {
      // The relay hashed the staged folder after his yes and it is not what he was shown.
      reloadArmed = null;
      await chatAppend({ kind: "sys", text: "再読み込みしませんでした: " + cleanChatText(String(msg.error || "")).slice(0, 200) });
      return;
    }
    if (msg.type === "chat-saved") {
      // The relay stored his line and says for whom (shown under it), and how
      // many of the attached files it kept.
      await chatDelivered(String(msg.ref || ""), String(msg.to || "").slice(0, 40), msg.stored !== false);
      const refused = Number(msg.refused) || 0;
      if (refused > 0) await chatAppend({ kind: "sys", text: "ファイル " + refused + " 件は保存できませんでした（形式またはサイズ）" });
      return;
    }
    if (msg.type === "chat-reply") {
      const text = cleanChatText(msg.text);
      const agent = String(msg.agent || "agent").slice(0, 60);
      if (text) await chatAppend({ kind: "in", agent, text });
      if (text) tell(agent, text).catch(() => {});
      // His lines to that agent have been read: it answered.
      if (text) await chatReadBy(agent);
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
      currentDelegation("relay disconnected").catch(() => {});
      pdfRelay = false;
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
  dropOldCarry().catch(() => {});
  scanGroup().then(() => paint()).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  relock("Chrome restarted"); // session storage is already empty; this says so in the audit if not
  discardCarry("Chrome restarted").catch(() => {});
  connect(false);
});
chrome.runtime.onInstalled.addListener((d) => {
  // Loaded again: the only start that may use a hand-over record.
  if (d && d.reason === "update") restoreCarry().catch(() => {});
  else discardCarry("not a reload").catch(() => {});
  // Left over from earlier versions: the in-browser log and the timed grant.
  chrome.storage.local.remove(["log"]).catch(() => {});
  chrome.storage.session.remove(["grant"]).catch(() => {});
  connect(false);
});

// The one other writer of reloadArmed: his yes to a reload (handle()) and a pause.
function armReload(value) {
  reloadArmed = value;
}

export { pdfRelay, ws, connected, lastLink, loadConfig, startPairing, chatSend, linkOpen, pushUnlocks, pushNoAsks, ownerAudit, connect, armReload };
