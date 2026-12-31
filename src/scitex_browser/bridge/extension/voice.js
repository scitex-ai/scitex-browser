// Voice input for the chat box: the owner dictates, the words are put into
// the textarea for him to read and correct. Nothing here can send a message:
// this file has no way to reach the service worker, the bridge or an agent.
//
// How it works, stated plainly:
//   - It uses Chrome's built-in speech recognition (webkitSpeechRecognition).
//     Chrome sends the microphone audio to Google's speech service and gets
//     text back. That is Chrome's own channel; the extension never holds the
//     audio, and no audio goes through the bridge or reaches an agent. Only
//     the text he then sends himself, with Enter or the send button, does.
//   - The microphone is used only between his press on the button and the
//     next press, a sent message, or the panel being hidden.
//   - No manifest permission is added. Chrome asks him for the microphone,
//     for this extension, the first time (see mic.html: a side panel cannot
//     always show that question, so there is a page that can).
//
// No chrome.* here. The recognizer class is passed in, so the logic is tested
// with a hand-written stand-in (composer.test.mjs).

export const VOICE_LANG = "ja-JP";

// Shown once, before the first recording of a panel session; he presses again to start.
export const VOICE_NOTICE = "音声入力: 音声は Chrome の音声認識（Google のサーバー）に送られて文字になります。" +
  "ブリッジやエージェントに音声は届きません。文字は入力欄に入るだけで、自動では送信しません。もう一度マイクを押すと始めます。";

export const VOICE_TITLE = "音声入力（日本語）。音声は Chrome の音声認識（Google のサーバー）で文字になります。自動では送信しません。";

// code: SpeechRecognitionErrorEvent.error, or one of ours ("unsupported",
// "start-failed"). Returns { text, setup }: what to tell him, and whether the
// microphone permission page is the way out. "aborted" (he stopped it) says nothing.
export function voiceError(code) {
  const c = String(code || "unknown");
  if (c === "aborted") return { text: "", setup: false };
  if (c === "not-allowed" || c === "service-not-allowed") {
    return { text: "マイクが許可されていません。下の「マイクの許可を設定する」を開いて許可してから、もう一度押してください。", setup: true };
  }
  const known = {
    unsupported: "このブラウザでは音声入力を使えません（Chrome の音声認識が見つかりません）。",
    "start-failed": "音声入力を始められませんでした。少し待ってからもう一度押してください。",
    "audio-capture": "マイクが見つかりません。マイクの接続と Windows の設定を確認してください。",
    network: "音声認識サービス（Google）に接続できませんでした。",
    "no-speech": "声が聞こえませんでした。もう一度押して話してください。",
    "language-not-supported": "日本語の音声認識を使えません。",
  };
  return { text: known[c] || "音声入力が止まりました（" + c.slice(0, 40) + "）。", setup: false };
}

// Recognition: the recognizer class (webkitSpeechRecognition), or undefined.
// onFinal(text): a finished phrase. onInterim(text): what is being heard, ""
// when there is none. onState(on): recording or not. onError(code).
export function createDictation({ Recognition, lang, onFinal, onInterim, onState, onError }) {
  let rec = null;

  function stop() {
    if (!rec) return;
    const r = rec;
    rec = null; // from here on its late events are ignored
    try {
      r.stop();
    } catch {
      // already stopped
    }
    onInterim("");
    onState(false);
  }

  function start() {
    if (rec) return true;
    if (typeof Recognition !== "function") {
      onError("unsupported");
      return false;
    }
    let r;
    let failed = false;
    try {
      r = new Recognition();
      r.lang = lang || VOICE_LANG;
      r.continuous = true;
      r.interimResults = true;
      r.maxAlternatives = 1;
    } catch {
      onError("unsupported");
      return false;
    }
    r.onresult = (ev) => {
      if (rec !== r || !ev || !ev.results) return;
      let interim = "";
      for (let i = ev.resultIndex || 0; i < ev.results.length; i++) {
        const res = ev.results[i];
        const text = res && res[0] && typeof res[0].transcript === "string" ? res[0].transcript : "";
        if (res && res.isFinal) onFinal(text);
        else interim += text;
      }
      onInterim(interim);
    };
    r.onerror = (ev) => {
      if (rec !== r) return;
      failed = true;
      onError(String((ev && ev.error) || "unknown"));
    };
    r.onend = () => {
      if (rec !== r) return;
      rec = null;
      if (!failed) onInterim(""); // an error message stays on screen
      onState(false);
    };
    rec = r;
    try {
      r.start();
    } catch {
      rec = null;
      onError("start-failed");
      return false;
    }
    onState(true);
    return true;
  }

  return { start, stop, active: () => rec !== null };
}
