// Side panel: a chat, a pause button and one status line. Everything shown
// here is written with textContent or built node by node (markdown.js);
// nothing from a web page or an agent is ever inserted as HTML. The input box
// is the only source of operator -> agent messages.
import { BROAD_ORIGIN } from "./guard.js";
import { buildMarkdown } from "./markdown.js";

const $ = (id) => document.getElementById(id);
const send = (m) => chrome.runtime.sendMessage(m).catch(() => null);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const VERSION = chrome.runtime.getManifest().version;
const hhmm = (ts) => {
  const d = new Date(ts);
  return Number.isFinite(d.getTime()) ? String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") : "";
};
let lastKey = "";

// Which build is loaded: in the header, so a stale load is visible at a glance.
$("version").textContent = "(v" + VERSION + ")";

// While this page is open the service worker knows the panel is open.
function hold() {
  const port = chrome.runtime.connect({ name: "panel" });
  port.onDisconnect.addListener(() => setTimeout(hold, 1000));
}
hold();

function statusOf(st) {
  if (st.paused) return ["hold", "一時停止中 — エージェントは何もできません"];
  if (!st.access) return ["", "未設定"];
  if (!st.configured) return ["", "未ペアリング"];
  if (!st.connected) return ["", "未接続"];
  if (st.expired) return ["hold", "時間切れ — メニューから再開"];
  if (!st.groupFound || !st.tabCount) return ["", "グループにタブなし"];
  if (st.actUntil) return ["on", "接続中・あと" + Math.max(1, Math.ceil((st.actUntil - st.now) / 60000)) + "分"];
  return ["on", "接続中"];
}

function stamp(ts) {
  const t = el("time", "", hhmm(ts));
  return t;
}

function line(m, open) {
  if (m.kind === "out") {
    const d = el("div", "msg out");
    d.append(el("div", "bubble", m.text), stamp(m.ts));
    return d;
  }
  if (m.kind === "in") {
    const d = el("div", "msg in");
    const avatar = el("img", "avatar");
    avatar.src = "icons/icon-48.png";
    avatar.alt = "";
    const body = el("div", "body");
    const meta = el("div", "meta");
    meta.append(el("span", "who", m.agent || "agent"), stamp(m.ts));
    body.append(meta, buildMarkdown(document, m.text));
    d.append(avatar, body);
    return d;
  }
  if (m.kind === "ask") {
    const d = el("div", "msg ask");
    d.dataset.ask = String(m.id);
    d.append(el("div", "label", "確認 ・ " + hhmm(m.ts)), el("div", "", m.text));
    if (!m.answer && open.includes(m.id)) {
      const row = el("div", "buttons");
      for (const [label, cls, approve, skip] of [["はい", "yes", true, false], ["いいえ", "", false, false], ["この会話中は聞かない", "", true, true]]) {
        const b = el("button", cls, label);
        b.dataset.answer = skip ? "skip" : approve ? "yes" : "no";
        b.addEventListener("click", () => send({ type: "confirm-answer", id: m.id, approve, skip }).then(render));
        row.append(b);
      }
      d.append(row);
    } else {
      d.append(el("div", "result", m.answer === "yes" ? "→ はい" : m.answer === "no" ? "→ いいえ（実行していません）" : "→ 時間切れ（実行していません）"));
    }
    return d;
  }
  return el("div", "msg sys", m.text);
}

function emptyState(group) {
  const d = el("div");
  d.id = "empty";
  const img = el("img");
  img.src = "icons/icon-128.png";
  img.alt = "";
  d.append(img, el("b", "", "エージェントに指示できます"),
    document.createTextNode("グループ「" + group + "」に入れたタブを、エージェントが操作します。下の欄に書いて Enter。"));
  return d;
}

async function render() {
  const st = await send({ type: "state" });
  if (!st) {
    $("dot").className = "";
    $("statusText").textContent = "拡張と通信できません — 更新してください";
    return;
  }
  const [dot, text] = statusOf(st);
  $("dot").className = dot;
  $("statusText").textContent = text;
  $("toggle").textContent = st.paused ? "再開" : "一時停止";
  $("toggle").dataset.paused = st.paused ? "1" : "";

  const needPair = st.access && !st.connected;
  $("setup").hidden = st.access && !needPair;
  $("enable").hidden = st.access;
  $("pair").hidden = !needPair;
  $("setupText").textContent = !st.access
    ? "最初に1回だけ押してください（Chrome の確認が出ます）。"
    : needPair ? (st.configured ? "ブリッジに接続できません。" : "ブリッジとつなぎます。") : "";
  $("update").hidden = !st.update;
  $("updateText").textContent = st.update ? "新しい版 v" + st.staged + " があります。更新後、アイコンを押して開き直してください。" : "";
  $("about").textContent = "この版 v" + VERSION + (st.staged ? " ／ 配置済み v" + st.staged : "");
  $("timerOff").textContent = (st.actUntil ? "" : "✓ ") + "タイマーなし（グループ内は常に）";
  $("askSep").hidden = $("askAlways").hidden = !st.skipping;

  // The list is rebuilt only when it changes, so a click never lands on a
  // button that has just been replaced.
  const key = JSON.stringify([st.chat.length, st.chat.map((m) => m.answer || ""), st.open, st.group]);
  if (key === lastKey) return;
  lastKey = key;
  const chat = $("chat");
  const rows = st.chat.map((m) => line(m, st.open));
  chat.replaceChildren(...(rows.length ? rows : [emptyState(st.group)]));
  chat.scrollTop = chat.scrollHeight;
}

$("toggle").addEventListener("click", async () => {
  await send({ type: "pause", value: $("toggle").dataset.paused !== "1" });
  render();
});

// One click, once: Chrome's own dialog asks him for access to https sites.
// Which tabs agents may touch is decided by the tab group and the denylist.
$("enable").addEventListener("click", () => {
  chrome.permissions.request({ origins: [BROAD_ORIGIN] }).then(render, (e) => {
    $("setupText").textContent = String((e && e.message) || e);
  });
});
$("pair").addEventListener("click", async () => {
  $("pair").disabled = true;
  await send({ type: "pair" });
  setTimeout(() => {
    $("pair").disabled = false;
    render();
  }, 1500);
});

// Update: reloads this already-installed extension from its own folder.
// Nothing is downloaded. The panel closes; the toolbar icon opens it again.
const update = () => send({ type: "update" });
$("updateNow").addEventListener("click", update);
$("reload").addEventListener("click", update);

$("more").addEventListener("click", (e) => {
  e.stopPropagation();
  $("menu").hidden = !$("menu").hidden;
});
document.addEventListener("click", () => { $("menu").hidden = true; });
$("newChat").addEventListener("click", () => send({ type: "new-conversation" }).then(render));
$("askAlways").addEventListener("click", () => send({ type: "ask-always" }).then(render));
for (const b of document.querySelectorAll("[data-timer]")) {
  b.addEventListener("click", () => send({ type: "timer", choice: b.dataset.timer }).then(render));
}

// The box grows with what he writes, up to the height set in the stylesheet.
function fit() {
  const box = $("chatText");
  box.style.height = "auto";
  box.style.height = box.scrollHeight + "px";
}

async function sendChat() {
  const text = $("chatText").value;
  if (!text.trim()) return;
  const r = await send({ type: "chat-send", text });
  if (r && r.ok) {
    $("chatText").value = "";
    fit();
    $("chatMsg").textContent = "";
  } else {
    $("chatMsg").textContent = "送れませんでした（" + ((r && r.error) || "no reply") + "）。文章は残してあります。";
  }
  render();
}
$("chatText").addEventListener("input", fit);
$("chatSend").addEventListener("click", sendChat);
$("composer").addEventListener("click", (e) => {
  if (e.target === $("composer")) $("chatText").focus();
});
// Enter sends, Shift+Enter breaks the line. An Enter that confirms a Japanese
// conversion (IME composing; keyCode 229 on some builds) never sends.
$("chatText").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey) return;
  if (e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  sendChat();
});

render();
setInterval(render, 1000);
