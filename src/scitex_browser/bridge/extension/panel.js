// Side panel: a chat, a pause button and one status line. Everything shown
// here is written with textContent; nothing from a web page is ever inserted
// as HTML. The input box is the only source of operator -> agent messages.
import { BROAD_ORIGIN } from "./guard.js";

const $ = (id) => document.getElementById(id);
const send = (m) => chrome.runtime.sendMessage(m).catch(() => null);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
let lastKey = "";

// While this page is open the service worker knows the panel is open.
function hold() {
  const port = chrome.runtime.connect({ name: "panel" });
  port.onDisconnect.addListener(() => setTimeout(hold, 1000));
}
hold();

function statusOf(st) {
  if (st.paused) return ["hold", "一時停止中"];
  if (!st.access) return ["", "未設定"];
  if (!st.configured) return ["", "未ペアリング"];
  if (!st.connected) return ["", "未接続"];
  if (st.expired) return ["hold", "時間切れ"];
  if (!st.groupFound || !st.tabCount) return ["", "グループにタブなし"];
  if (st.actUntil) return ["on", "接続中・あと" + Math.max(1, Math.ceil((st.actUntil - st.now) / 60000)) + "分"];
  return ["on", "接続中"];
}

function line(m, open) {
  if (m.kind === "out") {
    const d = el("div", "msg out");
    d.append(el("span", "", m.text));
    return d;
  }
  if (m.kind === "in") {
    const d = el("div", "msg in");
    d.append(el("span", "who", m.agent || "agent"), document.createTextNode(m.text));
    return d;
  }
  if (m.kind === "ask") {
    const d = el("div", "msg ask");
    d.dataset.ask = String(m.id);
    d.append(el("div", "", m.text));
    if (!m.answer && open.includes(m.id)) {
      for (const [label, cls, approve, skip] of [["はい", "yes", true, false], ["いいえ", "", false, false], ["この会話中は聞かない", "", true, true]]) {
        const b = el("button", cls, label);
        b.dataset.answer = skip ? "skip" : approve ? "yes" : "no";
        b.addEventListener("click", () => send({ type: "confirm-answer", id: m.id, approve, skip }).then(render));
        d.append(b);
      }
    } else {
      d.append(el("span", "", m.answer === "yes" ? "→ はい" : m.answer === "no" ? "→ いいえ" : "→ 時間切れ（実行していません）"));
    }
    return d;
  }
  return el("div", "msg sys", m.text);
}

async function render() {
  const st = await send({ type: "state" });
  if (!st) {
    $("statusText").textContent = "拡張と通信できません";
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
  $("timerOff").textContent = (st.actUntil ? "" : "✓ ") + "タイマーなし（グループ内は常に）";
  $("askSep").hidden = $("askAlways").hidden = !st.skipping;

  // The list is rebuilt only when it changes, so a click never lands on a
  // button that has just been replaced.
  const key = JSON.stringify([st.chat.length, st.chat.map((m) => m.answer || ""), st.open]);
  if (key === lastKey) return;
  lastKey = key;
  const chat = $("chat");
  const rows = st.chat.map((m) => line(m, st.open));
  chat.replaceChildren(...(rows.length ? rows : [el("div", "", "グループ「" + st.group + "」に入れたタブを、エージェントが操作します。")]));
  if (!rows.length) chat.firstChild.id = "empty";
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

async function sendChat() {
  const text = $("chatText").value;
  if (!text.trim()) return;
  const r = await send({ type: "chat-send", text });
  if (r && r.ok) {
    $("chatText").value = "";
    $("chatMsg").textContent = "";
  } else {
    $("chatMsg").textContent = "送れませんでした（" + ((r && r.error) || "no reply") + "）";
  }
  render();
}
$("chatSend").addEventListener("click", sendChat);
$("chatText").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendChat();
  }
});

render();
setInterval(render, 1000);
