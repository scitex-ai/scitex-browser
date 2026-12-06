// Side panel: the operator's only control surface. Everything shown here is
// written with textContent; nothing from a web page is ever inserted as HTML.
// The chat input is the only source of operator -> agent messages.
import { parseSite } from "./guard.js";

const $ = (id) => document.getElementById(id);
const send = (m) => chrome.runtime.sendMessage(m).catch(() => null);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const mmss = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(s % 60).padStart(2, "0");
};
let lastKey = "";

function confirmCard(c, now) {
  const card = el("div", "card");
  card.dataset.id = String(c.id);
  const nav = c.kind === "navigation";
  card.append(el("div", "q", nav ? "このページを開きますか？" : c.cmd === "fill" ? "この欄に入力しますか？" : "ここをクリックしますか？"));
  card.append(el("div", "main", nav ? c.target : c.element || c.selector));
  if (!nav) {
    card.append(el("div", "small", (c.href ? c.href + "  ／  " : "") + c.selector));
    card.append(el("div", "small", "ページ: " + c.page));
    if (c.cmd === "fill") card.append(el("div", "", "入力する値: " + c.value));
  }
  const row = el("div", "row");
  const deny = el("button", "quiet grow", "拒否");
  const ok = el("button", "grow", "許可（この1回だけ）");
  deny.dataset.act = "deny";
  ok.dataset.act = "approve";
  deny.addEventListener("click", () => send({ type: "confirm-answer", id: c.id, approve: false }).then(render));
  ok.addEventListener("click", () => send({ type: "confirm-answer", id: c.id, approve: true }).then(render));
  row.append(deny, ok);
  card.append(row);
  const foot = el("div", "small", "エージェント: " + c.agent + " ／ ");
  foot.append(el("span", String(c.why).includes("sensitive") ? "warn" : "", c.why));
  const left = el("span", "", mmss(c.deadline - now));
  left.dataset.deadline = String(c.deadline);
  foot.append(document.createTextNode(" ／ あと "), left, document.createTextNode(" で自動拒否"));
  card.append(foot);
  return card;
}

async function render() {
  const st = await send({ type: "state" });
  if (!st) {
    $("state").textContent = "拡張と通信できません";
    return;
  }
  $("group").textContent = st.group;
  const link = !st.configured ? "未ペアリング" : st.connected ? "接続中" : "未接続（" + st.link + "）";
  $("state").textContent = (st.paused ? "一時停止中 — エージェントは何もできません" : "稼働中") + " ／ ブリッジ: " + link +
    (st.groupFound ? "" : " ／ グループ「" + st.group + "」がありません");
  $("toggle").textContent = st.paused ? "再開する" : "一時停止する";
  $("toggle").className = st.paused ? "" : "stop";
  $("toggle").style.width = "100%";
  $("toggle").dataset.paused = st.paused ? "1" : "";
  $("pair").hidden = !!st.connected;

  // Prompts and lists are rebuilt only when they change, so a click never
  // lands on a button that has just been replaced.
  if (st.grant) $("grantLeft").textContent = mmss(st.grant.expiresAt - st.now);
  for (const s of document.querySelectorAll("[data-deadline]")) s.textContent = mmss(Number(s.dataset.deadline) - st.now);
  // Patterns Chrome still holds that this version does not honour (for
  // example a wildcard kept from an older version). Shown so he can drop them.
  const held = (await chrome.permissions.getAll().catch(() => ({ origins: [] }))).origins || [];
  const stale = held.filter((o) => !st.hosts.some((h) => o === "https://" + h + "/*"));
  const key = JSON.stringify([st.confirms.map((c) => c.id), st.grant && st.grant.expiresAt, st.tabs, st.hosts, stale, st.chat.length, st.log.length, st.paused]);
  if (key === lastKey) return;
  lastKey = key;

  $("confirms").replaceChildren(...st.confirms.map((c) => confirmCard(c, st.now)));
  $("noConfirms").hidden = st.confirms.length > 0;

  $("grantOn").hidden = !st.grant;
  $("grantOff").hidden = !!st.grant;
  if (st.grant) $("grantOrigin").textContent = st.grant.origin;
  const rows = [];
  for (const t of st.tabs) {
    const row = el("div", "row");
    row.append(el("span", "grow", t.origin ? t.origin : "（未許可のサイト: 下で追加）"));
    if (t.denied) row.append(el("span", "bad", "禁止: " + t.denied));
    else if (t.granted) {
      for (const [choice, label] of [["10m", "10分"], ["1h", "1時間"], ["session", "止めるまで"]]) {
        const b = el("button", "", label);
        b.dataset.grant = choice;
        b.disabled = st.paused;
        b.addEventListener("click", async () => {
          const r = await send({ type: "grant-start", choice, tabId: t.tabId });
          if (r && !r.ok) $("siteMsg").textContent = r.error;
          render();
        });
        row.append(b);
      }
    }
    rows.push(row);
  }
  if (!rows.length) rows.push(el("div", "muted", "グループにタブがありません。"));
  $("grantTabs").replaceChildren(...rows);

  $("hosts").replaceChildren(...(st.hosts.length ? st.hosts : [""]).map((h) => {
    const li = el("li", "row");
    li.append(el("span", "grow", h || "まだありません"));
    if (h) {
      const b = el("button", "quiet", "削除");
      b.dataset.host = h;
      b.addEventListener("click", async () => {
        await chrome.permissions.remove({ origins: ["https://" + h + "/*"] }).catch(() => false);
        render();
      });
      li.append(b);
    }
    return li;
  }), ...stale.map((o) => {
    const li = el("li", "row");
    li.append(el("span", "grow muted", o + " — 旧版の名残・効力なし"));
    const b = el("button", "quiet", "削除");
    b.addEventListener("click", async () => {
      await chrome.permissions.remove({ origins: [o] }).catch(() => false);
      render();
    });
    li.append(b);
    return li;
  }));

  const chat = $("chat");
  chat.replaceChildren(...st.chat.map((m) => {
    const d = el("div", "msg " + (m.dir === "out" ? "out" : "in"));
    d.append(el("span", "who", (m.dir === "out" ? "あなた" : m.agent || "agent") + " " + new Date(m.ts).toTimeString().slice(0, 5)));
    d.append(document.createTextNode(m.text));
    return d;
  }));
  chat.scrollTop = chat.scrollHeight;

  $("log").replaceChildren(...st.log.slice().reverse().map((r) => {
    const li = el("li", r.ok ? "" : "bad");
    li.textContent = [new Date(r.ts).toTimeString().slice(0, 8), r.agent || "", r.cmd, r.ok ? (r.auto ? "ok(自動)" : "ok") : "refused/failed", r.url || r.target || "", r.error || ""].join("  ");
    return li;
  }));
}

$("toggle").addEventListener("click", async () => {
  await send({ type: "pause", value: $("toggle").dataset.paused !== "1" });
  render();
});
$("pair").addEventListener("click", async () => {
  $("pair").disabled = true;
  await send({ type: "pair" });
  setTimeout(() => {
    $("pair").disabled = false;
    render();
  }, 1500);
});
$("grantStop").addEventListener("click", () => send({ type: "grant-stop" }).then(render));

// Adding a site: Chrome's own permission dialog, raised by this click only.
$("siteAdd").addEventListener("click", () => {
  const site = parseSite($("site").value);
  if (site.error) {
    $("siteMsg").textContent = site.denied ? "このサイトは追加できません（禁止リスト: " + site.denied + "）" : "サイト名を確認してください（" + site.error + "）";
    return;
  }
  // Say what the grant means before Chrome's own dialog is answered.
  const meaning = site.host + " — 禁止リストの確認: 該当なし。エージェントがこのサイトを読む・ページを開くことができるようになります（クリック・入力は毎回承認）。";
  $("siteMsg").textContent = meaning;
  chrome.permissions.request({ origins: [site.pattern] }).then((granted) => {
    $("siteMsg").textContent = (granted ? "追加しました: " : "追加しませんでした: ") + meaning;
    if (granted) $("site").value = "";
    render();
  }, (e) => { $("siteMsg").textContent = String((e && e.message) || e); });
});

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
  if (e.key === "Enter" && !e.isComposing) sendChat();
});

render();
setInterval(render, 1000);
