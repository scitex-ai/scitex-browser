// What the side panel says about the connection: ONE status line and ONE next
// action, in plain words, numbered as the steps he does once. Pure: it reads
// the worker's state (panelState in background.js) and returns text; panel.js
// writes it with textContent. In the panel's language: panel.html says which it is.
import { LINK, GROUP_TITLE } from "./guard.js";

export const FOLDER = String.raw`%USERPROFILE%\scitex-browser-bridge`;
export const TRY_MS = 2500; // a press that has not connected after this did not work
export const WINDOW_MS = 180000; // the launcher's pairing window: 3 minutes
export const UNREAD_MS = 5 * 60000; // a line no agent has answered after this is said to be unread

export const STRINGS = {
  ja: {
    noWorker: "拡張と通信できません。Chrome を開き直してください。",
    setupFirst: "未接続：まだペアリングしていません",
    setupAgain: "未接続：もう一度ペアリングが必要です",
    setupLate: "未接続：つながりませんでした。手順 2 をしてから、3分以内にもう一度押してください",
    access: "接続済み：ただし Chrome の許可が外れていて、AI はタブを操作できません",
    waiting: "未接続：自動でつなぎ直しています",
    busy: "未接続：別の Chrome がすでにつながっています",
    paused: "接続済み・一時停止中：AI はどのタブも操作しません",
    expired: "接続済み・停止中：タイマーの時間が終わったので、AI はどのタブも操作しません",
    noTabs: "接続済み：AI が操作できるタブはまだありません",
    ready: (n) => "接続済み：AI が操作できるのは「" + GROUP_TITLE + "」グループのタブ（" + n + " 個）だけです",
    minutesLeft: (m) => "（あと " + m + " 分）",
    pairTitle: "① ペアリングする",
    pairBody: "この Chrome を、パソコンで動いている SciTeX とつなぎます（最初の1回だけ）。",
    pairSteps: [
      "1. Win＋E を押し、上のアドレス欄に次を貼り付けて Enter を押す：",
      FOLDER,
      "2. 開いたフォルダーの「ペアリング開始」をダブルクリックする（黒い画面が開きます）",
      "3. 3分以内に、下の「ペアリングする」を押す",
    ],
    pairButton: "ペアリングする",
    pairing: "つないでいます…",
    pairCancel: "やめる（前の接続を使う）",
    accessTitle: "Chrome の許可を戻す",
    accessBody: "下のボタンを押し、Chrome の確認で「許可」を選んでください。",
    accessButton: "許可する",
    waitTitle: "操作は不要です",
    waitBody: "30秒ごとに自動でつなぎ直します。送れなかったメッセージは、つながってからもう一度送ってください。",
    busyTitle: "もう一方の Chrome を閉じてください",
    busyBody: "SciTeX につなげる Chrome は1つだけです。もう一方を閉じると、30秒以内にこちらがつながります。",
    pairAgain: "つながらないときは：ペアリングし直す",
    groupTitle: "② 操作させたいタブを「" + GROUP_TITLE + "」グループに入れる",
    groupBody: "AI が操作するのは、このグループに入れたタブだけです。",
    groupSteps: [
      "1. 操作させたいタブを右クリックする",
      "2. 「タブを新しいグループに追加」を選ぶ",
      "3. グループ名に " + GROUP_TITLE + " と入力して Enter を押す",
      "2つ目からは、右クリック →「タブをグループに追加」→「" + GROUP_TITLE + "」を選びます。",
    ],
    expiredTitle: "また動かすには",
    expiredBody: "右上の「…」から「15分だけ動かす」などを選んでください。",
    pause: "AI を一時停止",
    resume: "AI の操作を再開",
    delivered: (to) => to + " に届きました",
    unread: (to) => to + " に届きました。まだ読まれていません",
    read: (to) => to + " が読みました",
    noAddressee: "届きましたが、受け取る AI が決まっていません",
    lost: "届きませんでした。もう一度送ってください",
  },
  en: {
    noWorker: "Cannot reach the extension. Please reopen Chrome.",
    setupFirst: "Not connected: not paired yet",
    setupAgain: "Not connected: please pair again",
    setupLate: "Not connected: it did not connect. Do step 2, then press again within 3 minutes",
    access: "Connected, but Chrome's permission was removed: the AI cannot operate any tab",
    waiting: "Not connected: reconnecting automatically",
    busy: "Not connected: another Chrome is already connected",
    paused: "Connected, paused: the AI does not operate any tab",
    expired: "Connected, stopped: the timer has run out, so the AI does not operate any tab",
    noTabs: "Connected: there is no tab for the AI to operate yet",
    ready: (n) => "Connected: the AI can operate only the " + n + " tab(s) in the \"" + GROUP_TITLE + "\" group",
    minutesLeft: (m) => " (" + m + " min left)",
    pairTitle: "1. Pair",
    pairBody: "Connects this Chrome to SciTeX running on your computer (once only).",
    pairSteps: [
      "1. Press Win+E, paste this into the address bar and press Enter:",
      FOLDER,
      "2. Double-click \"ペアリング開始\" (Start pairing) in that folder; a black window opens",
      "3. Within 3 minutes, press \"Pair\" below",
    ],
    pairButton: "Pair",
    pairing: "Connecting…",
    pairCancel: "Cancel (keep the previous connection)",
    accessTitle: "Give Chrome's permission back",
    accessBody: "Press the button below and choose \"Allow\" in Chrome's dialog.",
    accessButton: "Allow",
    waitTitle: "Nothing to do",
    waitBody: "It reconnects by itself every 30 seconds. Resend any message that did not go through once it is connected.",
    busyTitle: "Please close the other Chrome",
    busyBody: "Only one Chrome can connect to SciTeX. Close the other one and this one connects within 30 seconds.",
    pairAgain: "Still not connected? Pair again",
    groupTitle: "2. Put the tabs the AI may use into the \"" + GROUP_TITLE + "\" group",
    groupBody: "The AI operates only the tabs in this group.",
    groupSteps: [
      "1. Right-click the tab",
      "2. Choose \"Add tab to new group\"",
      "3. Type " + GROUP_TITLE + " as the group name and press Enter",
      "For more tabs: right-click, \"Add tab to group\", \"" + GROUP_TITLE + "\".",
    ],
    expiredTitle: "To run it again",
    expiredBody: "Choose \"15分だけ動かす\" (run 15 min) or another time from the \"…\" menu at the top right.",
    pause: "Pause the AI",
    resume: "Resume the AI",
    delivered: (to) => "Delivered to " + to,
    unread: (to) => "Delivered to " + to + ". Not read yet",
    read: (to) => "Read by " + to,
    noAddressee: "Delivered, but no AI is set to receive it",
    lost: "Not delivered. Please send it again",
  },
};

export function pickLang(ui) {
  return /^ja\b/i.test(String(ui || "")) ? "ja" : "en";
}

// The pairing steps stay on screen until the bridge has welcomed this Chrome
// or he presses "cancel": a bridge that is restarting (the launcher restarts
// it) or not yet running does not take them away.
export function needsPairing(st) {
  return st.configured !== true || st.pairing === true || st.link === LINK.unpaired || st.link === LINK.closed;
}

// prev: whether the steps were on screen; st: the worker's state now.
export function keepPairing(prev, st) {
  if (!st) return prev === true;
  if (st.connected) return false;
  return prev === true || needsPairing({ ...st, pairing: false });
}

// st: the worker's panelState(), with the panel's own pairing (steps on screen) and triedAt (last press). Returns
//   status: the one status line; dot: "" | "on" | "hold"
//   next:   null, or { title, body, steps: [lines], button: "pair" | "enable" | null, alt: "cancel" | "again" | null }
export function panelStep(st, lang = "ja") {
  const t = STRINGS[lang] || STRINGS.ja;
  if (!st) return { dot: "", status: t.noWorker, next: null };
  if (!st.connected) {
    if (needsPairing(st)) {
      // he pressed the button and it did not connect (no pairing window, or no bridge yet)
      const since = st.now - (st.triedAt || 0);
      const failed = st.link === LINK.closed || (st.triedAt > 0 && since > TRY_MS && since < WINDOW_MS);
      const status = failed ? t.setupLate : st.configured === true ? t.setupAgain : t.setupFirst;
      // "cancel" only where there is a previous pairing to go back to
      const alt = st.configured === true && st.link !== LINK.unpaired && st.link !== LINK.closed ? "cancel" : null;
      return { dot: "", status, next: { title: t.pairTitle, body: t.pairBody, steps: t.pairSteps, button: "pair", alt } };
    }
    if (st.link === LINK.busy) return { dot: "", status: t.busy, next: { title: t.busyTitle, body: t.busyBody, steps: [], button: null, alt: "again" } };
    return { dot: "", status: t.waiting, next: { title: t.waitTitle, body: t.waitBody, steps: [], button: null, alt: "again" } };
  }
  if (!st.access) return { dot: "", status: t.access, next: { title: t.accessTitle, body: t.accessBody, steps: [], button: "enable", alt: null } };
  if (st.paused) return { dot: "hold", status: t.paused, next: null };
  if (st.expired) return { dot: "hold", status: t.expired, next: { title: t.expiredTitle, body: t.expiredBody, steps: [], button: null, alt: null } };
  if (!st.groupFound || !st.tabCount) return { dot: "", status: t.noTabs, next: { title: t.groupTitle, body: t.groupBody, steps: t.groupSteps, button: null, alt: null } };
  const left = st.actUntil ? t.minutesLeft(Math.max(1, Math.ceil((st.actUntil - st.now) / 60000))) : "";
  return { dot: "on", status: t.ready(st.tabCount) + left, next: null };
}

export function toggleLabel(paused, lang = "ja") {
  const t = STRINGS[lang] || STRINGS.ja;
  return paused ? t.resume : t.pause;
}

// The line under a message he sent: who it was delivered to, then whether
// that agent has read it (an answer from it counts as read). "" while the
// relay has not said yet (an older relay never says).
export function deliveryLine(m, now, lang = "ja") {
  const t = STRINGS[lang] || STRINGS.ja;
  if (!m || m.kind !== "out") return "";
  if (m.lost) return t.lost;
  if (!m.deliveredAt) return "";
  if (!m.to) return t.noAddressee;
  if (m.readAt) return t.read(m.to);
  return now - m.deliveredAt >= UNREAD_MS ? t.unread(m.to) : t.delivered(m.to);
}
