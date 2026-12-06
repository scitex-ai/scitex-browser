// Side panel: a chat, a pause button and one status line. Everything shown
// here is written with textContent; nothing from a web page is ever inserted
// as HTML. The input box is the only source of operator -> agent messages.
import { BROAD_ORIGIN, panelTitle, linkAdvice } from "./guard.js";
import { COMPOSER_MAX, sendsOnEnter, insertAt } from "./composer.js";
import { shortHash } from "./approvals.js";
import { createAttachments } from "./attach.js";
import { VOICE_LANG, VOICE_NOTICE, VOICE_TITLE, voiceError, createDictation } from "./voice.js";

const $ = (id) => document.getElementById(id);
const send = (m) => chrome.runtime.sendMessage(m).catch(() => null);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
let lastKey = "";

// "SciTeX Agents (vN.N.N)": the version is the loaded manifest's, read here.
$("title").textContent = panelTitle(chrome.runtime.getManifest().version);
let unlockKey = "";
let pendingKey = "";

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
    if (m.text) d.append(el("span", "", m.text));
    if (m.images) {
      // The small previews kept with the line; an image without one is counted in words.
      const pics = el("div", "pics");
      for (const t of (m.thumbs || []).filter((t) => typeof t === "string" && t.startsWith("data:image/jpeg;base64,"))) {
        const img = document.createElement("img");
        img.src = t;
        img.alt = "";
        pics.append(img);
      }
      if (!pics.childElementCount) pics.append(el("span", "", "（画像 " + m.images + " 枚）"));
      d.append(pics);
    }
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
      // A question on a site he unlocked is asked every time: no third button.
      const choices = [["はい", "yes", true, false], ["いいえ", "", false, false], ["この会話中は聞かない", "", true, true]];
      for (const [label, cls, approve, skip] of m.noSkip ? choices.slice(0, 2) : choices) {
        const b = el("button", cls, label);
        b.dataset.answer = skip ? "skip" : approve ? "yes" : "no";
        b.addEventListener("click", () => send({ type: "confirm-answer", id: m.id, approve, skip }).then(render));
        d.append(b);
      }
    } else {
      const said = { yes: "→ はい", no: "→ いいえ", cancelled: "→ 取り消し（実行していません）" };
      d.append(el("span", "", said[m.answer] || "→ 期限切れ（実行していません）"));
    }
    return d;
  }
  return el("div", "msg sys", m.text);
}

// Everything waiting for his yes, pinned at the top in one list: who asks, on
// which site, what, since when, and the item's own hash. Each item has its own
// はい / いいえ. One button approves several at once, and only the items the
// worker marked as `batchable` (never a purchase, a sign-in, a reload or
// anything on a site he unlocked); it sends exactly the ids listed here.
const KIND_JA = { purchase: "注文", signin: "ログイン", reload: "拡張機能の再読み込み", unlocked: "許可したサイトでの操作", plain: "操作" };
function renderPending(st) {
  const open = st.approvals;
  const since = (m) => "確認待ち・" + Math.max(0, Math.floor((st.now - m.created) / 60000)) + " 分前から（答えるまで実行しません）";
  const box = $("pending");
  box.hidden = !open.length;
  const key = JSON.stringify(open.map((m) => m.id));
  if (key === pendingKey) {
    // same questions: only the clock moves, so a click never lands on a replaced button
    for (const m of open) {
      const span = box.querySelector('[data-left="' + m.id + '"]');
      if (span) span.textContent = since(m);
    }
    return;
  }
  pendingKey = key;
  const rows = open.map((m) => {
    const q = el("div", "q");
    const clock = el("span", "left", since(m));
    clock.dataset.left = String(m.id);
    const hash = shortHash(m.hash);
    q.append(clock, el("div", "meta", [m.agent, m.origin, KIND_JA[m.kind] || KIND_JA.unlocked, hash ? "#" + hash : ""].filter(Boolean).join(" ・ ")), el("div", "t", m.text));
    const choices = [["はい", "yes", true, false], ["いいえ", "", false, false], ["この会話中は聞かない", "", true, true]];
    for (const [label, cls, approve, skip] of m.noSkip ? choices.slice(0, 2) : choices) {
      const b = el("button", cls, label);
      b.addEventListener("click", () => send({ type: "confirm-answer", id: m.id, approve, skip }).then(render));
      q.append(b);
    }
    return q;
  });
  const ids = open.filter((m) => m.batchable).map((m) => m.id);
  if (ids.length > 1) {
    const all = el("button", "yes", "すべて確認して承認（" + ids.length + " 件・注文／ログイン／再読み込みは含みません）");
    all.id = "approveAll";
    all.addEventListener("click", () => send({ type: "confirm-batch", ids }).then(render));
    rows.push(all);
  }
  box.replaceChildren(...rows);
}

// Mail and console tabs in the group: one button allows the agent on that
// site for 30 minutes; while it holds, the time left and a stop button.
function renderUnlock(st) {
  const on = st.unlocked || [];
  const off = st.unlockable || [];
  const left = (u) => Math.max(1, Math.ceil((u.until - st.now) / 60000));
  const key = JSON.stringify([on.map((u) => [u.tabId, u.host, left(u)]), off.map((u) => [u.tabId, u.host])]);
  if (key === unlockKey) return;
  unlockKey = key;
  const rows = [];
  const fail = (r) => {
    if (r && !r.ok) $("chatMsg").textContent = "できませんでした（" + (r.error || "no reply") + "）";
    render();
  };
  for (const u of on) {
    const row = el("div", "row on");
    row.append(el("span", "", "操作を許可中: " + u.host + "（残り " + left(u) + " 分）"));
    const b = el("button", "", "やめる");
    b.addEventListener("click", () => send({ type: "relock-host", host: u.host, tabId: u.tabId }).then(fail));
    row.append(b);
    rows.push(row);
  }
  for (const u of off) {
    const row = el("div", "row");
    row.append(el("span", "", u.host + "（" + u.category + "）"));
    const b = el("button", "go", "このサイトをエージェントに操作させる（30分）");
    b.addEventListener("click", () => send({ type: "unlock-host", tabId: u.tabId }).then(fail));
    row.append(b);
    rows.push(row);
  }
  $("unlock").replaceChildren(...rows);
  $("unlock").hidden = !rows.length;
}

// Spending caps for purchases: set here, by him, and nowhere else.
const yen = (n) => "￥" + Number(n).toLocaleString("ja-JP");
function renderCaps(st) {
  const p = st.purchase || {};
  $("capInfo").textContent = p.caps
    ? "現在: 1回 " + yen(p.caps.perOrder) + " ／ 24時間 " + yen(p.caps.perWindow) + (p.spent == null ? "" : "（使用済み " + yen(p.spent) + "）")
    : "未設定（購入はできません）";
}
const capsDone = (r) => {
  if (r && r.ok) return render();
  $("capInfo").textContent = "設定できませんでした（1円以上の整数、1回 ≦ 24時間）";
  return null;
};
$("capsOpen").addEventListener("click", () => { $("caps").hidden = !$("caps").hidden; });
$("capSave").addEventListener("click", () => {
  send({ type: "purchase-caps", perOrder: Number($("capOrder").value), perWindow: Number($("capWindow").value) }).then(capsDone);
});
$("capClear").addEventListener("click", () => send({ type: "purchase-caps", clear: true }).then(capsDone));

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
    : needPair ? linkAdvice(st.link, st.configured) : "";
  $("timerOff").textContent = (st.actUntil ? "" : "✓ ") + "タイマーなし（グループ内は常に）";
  $("askSep").hidden = $("askAlways").hidden = !st.skipping;
  renderUnlock(st);
  renderPending(st);
  renderCaps(st);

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

// The box starts about four lines high and grows with what he writes, up to
// the height set in the stylesheet (40% of the panel); past that it scrolls.
function fit() {
  const box = $("chatText");
  box.style.height = "auto";
  box.style.height = box.scrollHeight + "px";
}

// Voice input (voice.js): his words go into the box for him to read. It is
// never sent from here: sending stays Enter or the send button, his own.
let voiceTold = false;
const dictation = createDictation({
  Recognition: globalThis.webkitSpeechRecognition || globalThis.SpeechRecognition,
  lang: VOICE_LANG,
  onFinal: (heard) => {
    const box = $("chatText");
    const r = insertAt(box.value, box.selectionStart, box.selectionEnd, heard, COMPOSER_MAX);
    box.value = r.value;
    box.setSelectionRange(r.caret, r.caret);
    fit();
  },
  onInterim: (hearing) => {
    $("chatMsg").textContent = hearing ? "聞き取り中: " + hearing
      : dictation.active() ? "聞いています。もう一度「音声」を押すと止まります（送信はしません）。" : "";
  },
  onState: (on) => {
    $("voice").classList.toggle("on", on);
    $("voice").setAttribute("aria-pressed", on ? "true" : "false");
    $("voice").textContent = on ? "停止" : "音声";
  },
  onError: (code) => {
    const e = voiceError(code);
    if (e.text) $("chatMsg").textContent = e.text;
    $("micSetup").hidden = !e.setup;
  },
});
$("voice").title = VOICE_TITLE;
$("voice").addEventListener("click", () => {
  if (dictation.active()) {
    dictation.stop();
    return;
  }
  $("micSetup").hidden = true;
  if (!voiceTold) {
    // First press: say where the audio goes. The second press starts.
    voiceTold = true;
    $("chatMsg").textContent = VOICE_NOTICE;
    return;
  }
  if (dictation.start()) $("chatMsg").textContent = "聞いています。もう一度「音声」を押すと止まります（送信はしません）。";
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) dictation.stop();
});

// Images: paste into the box, drop on it, or the 画像 button. Nothing is sent
// until he sends the message.
const attachments = createAttachments({
  strip: $("attached"), picker: $("attachFile"), box: $("chatText"), zone: $("composer"),
  say: (t) => { $("chatMsg").textContent = t; },
});
$("attachBtn").addEventListener("click", () => $("attachFile").click());

async function sendChat() {
  dictation.stop();
  const text = $("chatText").value;
  if (!text.trim() && !attachments.count()) return;
  const r = await send({ type: "chat-send", text, images: await attachments.take() });
  if (r && r.ok) {
    attachments.clear();
    $("chatText").value = "";
    fit();
    $("chatMsg").textContent = "";
  } else {
    $("chatMsg").textContent = "送れませんでした（" + ((r && r.error) || "no reply") + "）";
  }
  render();
}
$("chatSend").addEventListener("click", sendChat);
$("chatText").addEventListener("input", fit);
// Enter sends, Shift+Enter breaks the line; an Enter that confirms a Japanese
// conversion never sends (sendsOnEnter in composer.js).
$("chatText").addEventListener("keydown", (e) => {
  if (!sendsOnEnter(e)) return;
  e.preventDefault();
  sendChat();
});

render();
setInterval(render, 1000);
