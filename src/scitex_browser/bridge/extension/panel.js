// Side panel: a chat, a pause button and one status line. Everything shown
// here is written with textContent; nothing from a web page is ever inserted
// as HTML. The input box is the only source of operator -> agent messages.
import { BROAD_ORIGIN, panelTitle } from "./guard.js";
import { STRINGS, pickLang, panelStep, keepPairing, toggleLabel, deliveryLine } from "./steps.js";
import { COMPOSER_MAX, sendsOnEnter, insertAt } from "./composer.js";
import { shortHash, KIND_JA } from "./approvals.js";
import { createAttachments } from "./attach.js";
import { sizeText } from "./files.js";
import { textBlocks, isLong, foldSummary } from "./textblocks.js";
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
// The status line and the next action speak the panel's own language (panel.html
// lang), not Chrome's: on an English Chrome they were English in a Japanese panel.
const LANG = pickLang(document.documentElement.lang);
const T = STRINGS[LANG];
let lastState = null;
let pressing = false;
let triedAt = 0; // his last press of the pairing button: an unanswered one is said so
// The pairing steps stay on screen from the moment pairing is needed (or he
// presses the button) until this Chrome is connected or he presses "cancel"
// (keepPairing in steps.js). Kept for the browser session, so closing and
// reopening the panel, or the bridge restarting, does not take them away.
let pairSteps = false;
const pairStepsLoaded = chrome.storage.session.get({ pairSteps: false })
  .then((s) => { pairSteps = pairSteps || s.pairSteps === true; }, () => {});
function setPairSteps(v) {
  if (pairSteps === v) return;
  pairSteps = v;
  chrome.storage.session.set({ pairSteps: v }).catch(() => {});
}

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

// One status line, and under it the one thing to do next (steps.js).
let stepKey = "";
function renderStep(st) {
  const s = panelStep(st, LANG);
  $("dot").className = s.dot;
  $("statusText").textContent = s.status;
  const n = s.next;
  $("setup").hidden = !n;
  if (!n) {
    stepKey = "";
    return;
  }
  // Rebuilt only when it changes: text he is selecting or copying stays put.
  const key = JSON.stringify([n, pressing]);
  if (key === stepKey) return;
  stepKey = key;
  $("stepTitle").textContent = n.title;
  $("setupText").textContent = n.body;
  $("stepDetail").replaceChildren(...n.steps.map((t) => el("div", t.startsWith("%") ? "path" : "", t)));
  $("pair").hidden = n.button !== "pair";
  $("pair").textContent = pressing ? T.pairing : T.pairButton;
  $("pair").disabled = pressing;
  $("enable").hidden = n.button !== "enable";
  $("enable").textContent = T.accessButton;
  $("stepAlt").hidden = !n.alt;
  $("stepAlt").textContent = n.alt === "cancel" ? T.pairCancel : n.alt === "again" ? T.pairAgain : "";
  $("stepAlt").dataset.alt = n.alt || "";
}

// Long text folds into <details>; what he opened stays open across re-renders.
const expanded = new Set();
function folded(tag, cls, text, key) {
  if (!isLong(text)) return el(tag, cls, text);
  const det = el("details", "fold");
  det.open = expanded.has(key);
  det.addEventListener("toggle", () => { if (det.open) expanded.add(key); else expanded.delete(key); });
  det.append(el("summary", "", foldSummary(text)), el(tag, cls, text));
  return det;
}

function line(m, open, now) {
  if (m.kind === "out") {
    const d = el("div", "msg out");
    if (m.text) {
      const bubble = el("span", "");
      bubble.append(folded("div", "", m.text, m.id + ":out"));
      d.append(bubble);
    }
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
    // A document: its name and size, never its content.
    for (const f of m.docs || []) d.append(el("div", "doc", f.name + "（" + sizeText(f.size) + "）"));
    // Under his line: who it went to, and whether that agent has read it.
    const said = deliveryLine(m, now, LANG);
    if (said) d.append(el("div", "said", said));
    return d;
  }
  if (m.kind === "in") {
    const d = el("div", "msg in");
    d.append(el("span", "who", m.agent || "agent"));
    for (const [i, b] of textBlocks(m.text).entries()) {
      if (!b.code) { d.append(folded("div", "txt", b.text, m.id + ":" + i)); continue; }
      const box = el("div", "code");
      const copy = el("button", "copy", "コピー");
      copy.addEventListener("click", () => navigator.clipboard.writeText(b.text).then(() => { copy.textContent = "コピーしました"; }, () => {}));
      box.append(folded("pre", "", b.text, m.id + ":" + i), copy);
      d.append(box);
    }
    return d;
  }
  if (m.kind === "ask") {
    const d = el("div", "msg ask");
    d.dataset.ask = String(m.id);
    d.append(el("div", "", m.text));
    if (!m.answer && open.includes(m.id)) {
      // Two answers, for this item only. Nothing here says "do not ask".
      for (const [label, cls, approve] of [["はい", "yes", true], ["いいえ", "", false]]) {
        const b = el("button", cls, label);
        b.dataset.answer = approve ? "yes" : "no";
        b.addEventListener("click", () => send({ type: "confirm-answer", id: m.id, approve }).then(render));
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
// はい / いいえ, and that is the only way to answer: there is no button that
// answers several. (His no-ask, renderNoAsk below, keeps new questions from
// being raised on one tab for 30 minutes, money excepted; it answers none.)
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
    for (const [label, cls, approve] of [["はい", "yes", true], ["いいえ", "", false]]) {
      const b = el("button", cls, label);
      b.addEventListener("click", () => send({ type: "confirm-answer", id: m.id, approve }).then(render));
      q.append(b);
    }
    return q;
  });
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

// Each tab in the group: one button lets the agent go on there for 30 minutes
// without his yes, except for money (noask.js); while it holds, the time left
// and a stop button.
let noAskKey = "";
function renderNoAsk(st) {
  const on = st.noAsk || [];
  const off = st.noAskable || [];
  const left = (u) => Math.max(1, Math.ceil((u.until - st.now) / 60000));
  const key = JSON.stringify([on.map((u) => [u.tabId, u.host, left(u)]), off.map((u) => [u.tabId, u.host])]);
  if (key === noAskKey) return;
  noAskKey = key;
  const fail = (r) => {
    if (r && !r.ok) $("chatMsg").textContent = "できませんでした（" + (r.error || "no reply") + "）";
    render();
  };
  const rows = [];
  for (const u of on) {
    const row = el("div", "row on");
    row.append(el("span", "", "確認なしで任せ中（残り " + left(u) + " 分）: " + u.host + "　お金に関わる操作と送信・公開は毎回確認します"));
    const b = el("button", "", "やめる");
    b.addEventListener("click", () => send({ type: "noask-stop", tabId: u.tabId }).then(fail));
    row.append(b);
    rows.push(row);
  }
  for (const u of off) {
    const row = el("div", "row");
    row.append(el("span", "", u.host));
    const b = el("button", "go", "確認なしで任せる（30 分）");
    b.addEventListener("click", () => send({ type: "noask-start", tabId: u.tabId }).then(fail));
    row.append(b);
    rows.push(row);
  }
  $("noask").replaceChildren(...rows);
  $("noask").hidden = !rows.length;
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
  if (st) setPairSteps(keepPairing(pairSteps, st));
  if (st && st.connected) triedAt = 0; // that press worked: a later drop is not "it did not connect"
  lastState = st;
  renderStep(st && { ...st, pairing: pairSteps, triedAt });
  if (!st) return;
  $("toggle").textContent = toggleLabel(st.paused, LANG);
  $("toggle").dataset.paused = st.paused ? "1" : "";

  $("timerOff").textContent = (st.actUntil ? "" : "✓ ") + "タイマーなし（グループ内は常に）";
  $("work").hidden = !st.bridgeWork;
  $("work").textContent = st.bridgeWork ? st.bridgeWork.agent + " · " + st.bridgeWork.task : "";
  $("jobRequests").setAttribute("aria-pressed", st.jobRequests ? "true" : "false");
  $("jobRequests").textContent = "他の担当からの利用申請（" + (st.jobRequests ? "受付中" : "停止中") + "）";
  renderUnlock(st);
  renderPending(st);
  renderNoAsk(st);
  renderCaps(st);

  // The list is rebuilt only when it changes, so a click never lands on a
  // button that has just been replaced.
  const key = JSON.stringify([st.chat.length, st.chat.map((m) => m.answer || deliveryLine(m, st.now, LANG)), st.open]);
  if (key === lastKey) return;
  lastKey = key;
  const chat = $("chat");
  const rows = st.chat.map((m) => line(m, st.open, st.now));
  chat.replaceChildren(...(rows.length ? rows : [el("div", "", "「" + st.group + "」グループに入れたタブを、AI が操作します。")]));
  if (!rows.length) chat.firstChild.id = "empty";
  chat.scrollTop = chat.scrollHeight;
}

$("toggle").addEventListener("click", async () => {
  await send({ type: "pause", value: $("toggle").dataset.paused !== "1" });
  render();
});

// Chrome's own dialog asks him for access to https sites: on the pairing
// button the first time, or on its own button if the access was removed.
// Which tabs agents may touch is decided by the tab group and the denylist.
const askAccess = () => chrome.permissions.request({ origins: [BROAD_ORIGIN] }).catch(() => false);
$("enable").addEventListener("click", () => askAccess().then(render));
$("pair").addEventListener("click", async () => {
  pressing = true;
  triedAt = Date.now();
  setPairSteps(true);
  renderStep(lastState && { ...lastState, pairing: true });
  if (lastState && !lastState.access) await askAccess();
  await send({ type: "pair" });
  setTimeout(() => {
    pressing = false;
    render();
  }, 1500);
});
// "cancel" puts the pairing steps away (the previous pairing stays in use);
// "pair again" brings them back. Neither changes the pairing itself.
$("stepAlt").addEventListener("click", () => {
  setPairSteps($("stepAlt").dataset.alt === "again");
  render();
});

document.addEventListener("click", (e) => {
  if (!e.target.closest("#menuToggle summary")) $("menuToggle").open = false;
});
$("jobRequests").addEventListener("click", (event) => {
  if (event.isTrusted && lastState) send({ type: "job-requests", enabled: !lastState.jobRequests }).then(render);
});
$("newChat").addEventListener("click", () => send({ type: "new-conversation" }).then(render));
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

// Files: paste into the box, drop on it, or the ファイル button. Nothing is sent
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

pairStepsLoaded.then(() => {
  render();
  setInterval(render, 1000);
});
