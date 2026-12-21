// The chat input box and voice input (composer.js, voice.js, mic.js, panel.js).
// Voice input puts words into the box; nothing in it can send a message.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { COMPOSER_MAX, sendsOnEnter, insertAt } from "../../../src/scitex_browser/bridge/extension/composer.js";
import { cleanChatText } from "../../../src/scitex_browser/bridge/extension/guard.js";
import {
  VOICE_LANG, VOICE_NOTICE, VOICE_TITLE, voiceError, createDictation,
} from "../../../src/scitex_browser/bridge/extension/voice.js";

const EXT = "../../../src/scitex_browser/bridge/extension/";
// The service worker is background.js and the modules split out of it
// (link.js, owner.js, queue.js): read as one text wherever a test reads background.js.
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(EXT + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");

// ==================================================================== Enter
test("composer: Enter sends, Shift+Enter breaks the line", () => {
  assert.equal(sendsOnEnter({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 }), true);
  assert.equal(sendsOnEnter({ key: "Enter" }), true);
  assert.equal(sendsOnEnter({ key: "Enter", shiftKey: true, isComposing: false, keyCode: 13 }), false);
  for (const key of ["a", "Tab", "Escape", " ", "NumpadEnter", "", undefined]) assert.equal(sendsOnEnter({ key }), false, String(key));
  for (const e of [null, undefined, "Enter", 13]) assert.equal(sendsOnEnter(e), false, String(e));
});

test("composer: an Enter that confirms a Japanese conversion NEVER sends", () => {
  // the IME is composing: Enter picks the candidate
  assert.equal(sendsOnEnter({ key: "Enter", shiftKey: false, isComposing: true, keyCode: 229 }), false);
  assert.equal(sendsOnEnter({ key: "Enter", shiftKey: false, isComposing: true, keyCode: 13 }), false);
  // some builds report the composing Enter with keyCode 229 and isComposing false
  assert.equal(sendsOnEnter({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 229 }), false);
  // the next Enter, with the conversion finished, sends
  assert.equal(sendsOnEnter({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 }), true);
});

test("composer: the box's Enter handler is that rule and nothing else sends", async () => {
  const panel = await code("panel.js");
  assert.match(panel, /\$\("chatText"\)\.addEventListener\("keydown", \(e\) => \{\s*if \(!sendsOnEnter\(e\)\) return;\s*e\.preventDefault\(\);\s*sendChat\(\);\s*\}\);/);
  // one keydown listener; sendChat runs from that Enter and from the send button only
  assert.equal([...panel.matchAll(/addEventListener\("keydown"/g)].length, 1);
  assert.equal([...panel.matchAll(/\bsendChat\b/g)].length, 3); // definition, Enter, send button
  assert.match(panel, /\$\("chatSend"\)\.addEventListener\("click", sendChat\);/);
  assert.equal(/isComposing|keyCode/.test(panel), false); // the rule lives in composer.js, tested above
});

// ===================================================================== size
test("composer: about four lines high, grows to 40% of the panel, then scrolls", async () => {
  const html = await src("panel.html");
  assert.match(html, /<textarea id="chatText" rows="4" maxlength="20000"/);
  assert.match(html, /#chatText \{[^}]*line-height: 1\.55; min-height: 6\.2em; max-height: 40vh; overflow-y: auto; \}/);
  assert.equal(COMPOSER_MAX, 20000);
  const panel = await code("panel.js");
  assert.match(panel, /function fit\(\) \{\s*const box = \$\("chatText"\);\s*box\.style\.height = "auto";\s*box\.style\.height = box\.scrollHeight \+ "px";\s*\}/);
  assert.match(panel, /\$\("chatText"\)\.addEventListener\("input", fit\);/);
  assert.match(panel, /\$\("chatText"\)\.value = "";\s*fit\(\);/); // back to four lines after a send
});

// ================================================================ insertion
test("insertAt: dictated text goes where the cursor is, replaces the selection, keeps the rest", () => {
  assert.deepEqual(insertAt("", 0, 0, "こんにちは"), { value: "こんにちは", caret: 5 });
  assert.deepEqual(insertAt("AB", 1, 1, "x"), { value: "AxB", caret: 2 });
  assert.deepEqual(insertAt("ABCD", 1, 3, "x"), { value: "AxD", caret: 2 });
  assert.deepEqual(insertAt("AB", 2, 2, "  続き \n"), { value: "AB続き", caret: 4 });
  // a cursor that is unknown or out of range: at the end
  for (const pos of [undefined, null, NaN, "1", 99]) assert.deepEqual(insertAt("AB", pos, pos, "x"), { value: "ABx", caret: 3 }, String(pos));
  assert.deepEqual(insertAt("AB", -5, -5, "x"), { value: "xAB", caret: 1 });
  assert.deepEqual(insertAt("AB", 2, 0, "x"), { value: "ABx", caret: 3 }); // end before start
  for (const t of [undefined, null, 5, {}, "", "   "]) assert.deepEqual(insertAt("AB", 1, 1, t), { value: "AB", caret: 1 }, String(t));
  assert.deepEqual(insertAt(undefined, 0, 0, "x"), { value: "x", caret: 1 });
});

test("insertAt: never longer than the box allows; what he typed is kept", () => {
  const full = "a".repeat(19998);
  assert.deepEqual(insertAt(full, 19998, 19998, "xyz"), { value: full + "xy", caret: 20000 });
  assert.equal(insertAt("a".repeat(20000), 5, 5, "xyz").value, "a".repeat(20000));
  assert.equal(insertAt("abc", 3, 3, "defgh", 5).value, "abcde");
  assert.equal(insertAt("x".repeat(10), 0, 10, "y".repeat(50000)).value.length, 20000);
});

// ==================================================================== voice
// A hand-written stand-in for Chrome's recognizer class.
function fakeRecognition(log, { failStart = false, failNew = false } = {}) {
  return class {
    constructor() {
      if (failNew) throw new Error("no recognizer");
      log.made.push(this);
    }
    start() {
      if (failStart) throw new Error("already started");
      log.calls.push("start");
    }
    stop() { log.calls.push("stop"); }
  };
}
const result = (text, isFinal) => Object.assign([{ transcript: text }], { isFinal });
function rig(options) {
  const log = { made: [], calls: [], final: [], interim: [], state: [], errors: [] };
  const d = createDictation({
    Recognition: fakeRecognition(log, options), lang: VOICE_LANG,
    onFinal: (t) => log.final.push(t), onInterim: (t) => log.interim.push(t),
    onState: (on) => log.state.push(on), onError: (c) => log.errors.push(c),
  });
  return { d, log };
}

test("voice: starts Chrome's recognizer in Japanese and hands finished phrases to the box", () => {
  const { d, log } = rig();
  assert.equal(VOICE_LANG, "ja-JP");
  assert.equal(d.active(), false);
  assert.equal(d.start(), true);
  assert.equal(d.active(), true);
  const r = log.made[0];
  assert.deepEqual([r.lang, r.continuous, r.interimResults, r.maxAlternatives], ["ja-JP", true, true, 1]);
  assert.deepEqual(log.calls, ["start"]);
  assert.deepEqual(log.state, [true]);
  r.onresult({ resultIndex: 0, results: [result("見積", false)] });
  assert.deepEqual([log.final, log.interim], [[], ["見積"]]);
  r.onresult({ resultIndex: 0, results: [result("見積書を確認して", true), result("くだ", false)] });
  assert.deepEqual(log.final, ["見積書を確認して"]);
  assert.equal(log.interim.at(-1), "くだ");
  // only results from resultIndex on are new
  r.onresult({ resultIndex: 1, results: [result("見積書を確認して", true), result("ください", true)] });
  assert.deepEqual(log.final, ["見積書を確認して", "ください"]);
  // a second start while recording does nothing
  assert.equal(d.start(), true);
  assert.equal(log.made.length, 1);
});

test("voice: stop ends it at once and whatever arrives late is dropped", () => {
  const { d, log } = rig();
  d.start();
  const r = log.made[0];
  d.stop();
  assert.equal(d.active(), false);
  assert.deepEqual(log.calls, ["start", "stop"]);
  assert.deepEqual(log.state, [true, false]);
  r.onresult({ resultIndex: 0, results: [result("遅れて届いた文", true)] });
  r.onerror({ error: "network" });
  r.onend();
  assert.deepEqual([log.final, log.errors, log.state], [[], [], [true, false]]);
  d.stop(); // twice is harmless
  assert.deepEqual(log.calls, ["start", "stop"]);
  // malformed events are ignored
  const again = rig();
  again.d.start();
  for (const ev of [null, undefined, {}, { results: [null, [], [{}]] }]) again.log.made[0].onresult(ev);
  assert.deepEqual(again.log.final, []);
});

test("voice: when it cannot start or stops, the reason is reported and it is off", () => {
  // Chrome ends it (silence, error): off, with the reason
  const a = rig();
  a.d.start();
  a.log.made[0].onerror({ error: "not-allowed" });
  a.log.made[0].onend();
  assert.deepEqual([a.log.errors, a.log.state, a.d.active()], [["not-allowed"], [true, false], false]);
  // no recognizer in this browser
  const log = { errors: [], state: [] };
  const none = createDictation({ Recognition: undefined, onFinal: () => {}, onInterim: () => {},
    onState: (on) => log.state.push(on), onError: (c) => log.errors.push(c) });
  assert.equal(none.start(), false);
  assert.deepEqual([log.errors, log.state, none.active()], [["unsupported"], [], false]);
  // the class cannot be built, or start() throws
  const b = rig({ failNew: true });
  assert.equal(b.d.start(), false);
  assert.deepEqual([b.log.errors, b.d.active()], [["unsupported"], false]);
  const c = rig({ failStart: true });
  assert.equal(c.d.start(), false);
  assert.deepEqual([c.log.errors, c.log.state, c.d.active()], [["start-failed"], [], false]);
});

test("voiceError: every failure has words; a refused microphone points to the permission page", () => {
  for (const c of ["not-allowed", "service-not-allowed"]) {
    const e = voiceError(c);
    assert.equal(e.setup, true, c);
    assert.ok(e.text.includes("マイクが許可されていません") && e.text.includes("マイクの許可を設定する"), c);
  }
  for (const c of ["unsupported", "start-failed", "audio-capture", "network", "no-speech", "language-not-supported", "something-new", "", undefined]) {
    const e = voiceError(c);
    assert.equal(e.setup, false, String(c));
    assert.ok(e.text.length > 5, String(c));
  }
  assert.ok(voiceError("network").text.includes("Google"));
  assert.deepEqual(voiceError("aborted"), { text: "", setup: false }); // he stopped it himself
  assert.ok(voiceError("x".repeat(500)).text.length < 80);
});

test("voice: he is told, before any audio, that Chrome sends it to Google", async () => {
  for (const t of [VOICE_NOTICE, VOICE_TITLE]) {
    assert.ok(t.includes("Google") && t.includes("Chrome"), t);
    assert.ok(t.includes("自動では送信しません"), t);
  }
  assert.ok(VOICE_NOTICE.includes("エージェントに音声は届きません"));
  const panel = await code("panel.js");
  assert.match(panel, /\$\("voice"\)\.title = VOICE_TITLE;/);
  // the first press of a panel session only shows the notice; recording starts on the next
  const click = panel.slice(panel.indexOf('$("voice").addEventListener("click"'), panel.indexOf('document.addEventListener("visibilitychange"'));
  assert.match(click, /if \(!voiceTold\) \{\s*voiceTold = true;\s*\$\("chatMsg"\)\.textContent = VOICE_NOTICE;\s*return;\s*\}\s*if \(dictation\.start\(\)\)/);
  assert.equal([...panel.matchAll(/dictation\.start\(/g)].length, 1);
  assert.match(panel, /^let voiceTold = false;/m); // memory only: told again each time the panel opens
  const mic = await src("mic.html");
  assert.ok(mic.includes("Google のサーバーに送られて") && mic.includes("エージェントに音声は届きません"));
});

test("SAFETY: voice input cannot send a message and no audio reaches the bridge", async () => {
  // voice.js has no way out: no chrome.*, no network, no storage, no recording
  const voice = await code("voice.js");
  for (const bad of ["chrome.", "sendMessage", "fetch(", "WebSocket", "XMLHttpRequest", "sendBeacon", "MediaRecorder", "getUserMedia",
    "AudioContext", "storage", "postMessage", "import "]) {
    assert.equal(voice.includes(bad), false, bad);
  }
  // in the panel its callbacks write to the box and the message line only
  const panel = await code("panel.js");
  const wiring = panel.slice(panel.indexOf("const dictation = createDictation("), panel.indexOf("async function sendChat()"));
  assert.ok(wiring.length > 400);
  for (const bad of ["sendChat", "send(", "chat-send", "sendMessage", "connect(", "storage"]) assert.equal(wiring.includes(bad), false, bad);
  assert.match(wiring, /const r = insertAt\(box\.value, box\.selectionStart, box\.selectionEnd, heard, COMPOSER_MAX\);\s*box\.value = r\.value;/);
  // the microphone goes off with a sent message and when the panel is hidden
  assert.match(panel, /async function sendChat\(\) \{\s*dictation\.stop\(\);/);
  assert.match(panel, /document\.addEventListener\("visibilitychange", \(\) => \{\s*if \(document\.hidden\) dictation\.stop\(\);\s*\}\);/);
  // the one message that carries his text is unchanged, and no audio API is used anywhere else
  assert.equal([...panel.matchAll(/type: "chat-send"/g)].length, 1);
  for (const name of ["background.js", "chat.js", "target.js", "page.js", "guard.js", "panel.js", "attention.js", "panelscope.js"]) {
    const text = await code(name);
    for (const bad of ["getUserMedia", "MediaRecorder", "AudioContext", "tabCapture", "desktopCapture"]) assert.equal(text.includes(bad), false, name + ": " + bad);
    if (name !== "panel.js") assert.equal(/SpeechRecognition/.test(text), false, name);
  }
});

test("SAFETY: the permission page only asks for the microphone; no new manifest permission", async () => {
  const mic = await code("mic.js");
  assert.match(mic, /const stream = await navigator\.mediaDevices\.getUserMedia\(\{ audio: true \}\);\s*for \(const track of stream\.getTracks\(\)\) track\.stop\(\);/);
  for (const bad of ["chrome.", "sendMessage", "fetch(", "WebSocket", "XMLHttpRequest", "MediaRecorder", "AudioContext", "storage", "video", "import "]) {
    assert.equal(mic.includes(bad), false, bad);
  }
  const html = await src("mic.html");
  assert.equal([...html.matchAll(/<script\b[^>]*>/g)].length, 1);
  assert.match(html, /<script type="module" src="mic\.js"><\/script>/);
  assert.equal(/\son[a-z]+\s*=|javascript:|https?:\/\//i.test(html), false);
  // he opens it himself, by an ordinary link in the panel; no code opens a tab
  const panelHtml = await src("panel.html");
  assert.match(panelHtml, /<a id="micSetup" href="mic\.html" target="_blank" rel="noopener" hidden>マイクの許可を設定する<\/a>/);
  assert.match(panelHtml, /<button id="voice" type="button" aria-pressed="false" aria-label="音声入力">音声<\/button>/);
  const m = JSON.parse(await src("manifest.json"));
  for (const p of ["audioCapture", "audio", "microphone", "tabCapture", "desktopCapture", "tabs"]) assert.equal(m.permissions.includes(p), false, p);
  assert.equal(m.host_permissions, undefined);
  assert.equal(m.web_accessible_resources, undefined);
  assert.equal(m.content_security_policy, undefined);
});

test("SAFETY: dictated or typed words are chat text only - they can NEVER answer a pending yes/no", async () => {
  // 1. A transcript is a string put into the box. Saying はい is the same as typing it: text.
  for (const word of ["はい", "いいえ", "yes", "Yes", "YES", "no", "ok", "OK", "承認", "許可します", "y"]) {
    assert.deepEqual(insertAt("", 0, 0, word), { value: word, caret: word.length });
    assert.equal(cleanChatText(word), word);
  }
  // 2. From the box there is one way out: the chat-send message, with the text and nothing else.
  const panel = await code("panel.js");
  const sendChat = panel.slice(panel.indexOf("async function sendChat()"), panel.indexOf('$("chatText").addEventListener("input", fit);'));
  assert.match(sendChat, /const text = \$\("chatText"\)\.value;\s*if \(!text\.trim\(\) && !attachments\.count\(\)\) return;\s*const r = await send\(\{ type: "chat-send", text, images: await attachments\.take\(\) \}\);/);
  assert.deepEqual([...sendChat.matchAll(/type: "([a-z-]+)"/g)].map((m) => m[1]), ["chat-send"]);
  for (const bad of ["confirm-answer", "approve", "skip", "unlock"]) assert.equal(sendChat.includes(bad), false, bad);
  // 3. A yes/no is sent by the question's own buttons only: fixed booleans, the question's id,
  //    never the box, the transcript or any text.
  const answers = [...panel.matchAll(/^.*type: "confirm-answer".*$/gm)].map((m) => m[0].trim());
  assert.equal(answers.length, 2); // in the chat and pinned at the top
  for (const line of answers) {
    assert.equal(line, 'b.addEventListener("click", () => send({ type: "confirm-answer", id: m.id, approve }).then(render));');
  }
  assert.equal([...panel.matchAll(/for \(const \[label, cls, approve\] of \[\["はい", "yes", true\], \["いいえ", "", false\]\]\) \{/g)].length, 2);
  assert.equal(/approve\s*[:=]\s*[^,=\s]*(text|value|heard|chatText|transcript)/.test(panel), false);
  for (const name of ["voice.js", "composer.js", "mic.js"]) {
    const text = await code(name);
    for (const bad of ["confirm", "approve", "はい", "yes", "chat-send", "sendMessage"]) assert.equal(text.includes(bad), false, name + ": " + bad);
  }
  // 4. In the worker, chat text goes through cleanChatText to the relay's inbox and touches no question.
  const bg = await code("background.js");
  const chatSend = bg.slice(bg.indexOf("async function chatSend(raw, attached)"), bg.indexOf("function linkOpen()"));
  assert.match(chatSend, /async function chatSend\(raw, attached\) \{\s*const text = cleanChatText\(raw\);[\s\S]{0,260}if \(!text && !pics\.images\.length\) return/);
  assert.match(chatSend, /const line = \{ type: "chat", text, ref \};\s*if \(ids\.length\) line\.images = ids;\s*ws\.send\(JSON\.stringify\(line\)\);/);
  for (const bad of ["confirms", "resolve", "answer", "approve", "skip", "askOperator", "unlock"]) assert.equal(chatSend.includes(bad), false, bad);
  assert.match(bg, /if \(m\.type === "chat-send"\) return send\(chatSend\(m\.text, m\.images\)\);/);
  // 5. A question is answered in one place, by the boolean of the button; it reads no text.
  const answer = bg.slice(bg.indexOf("async function answer(m)"), bg.indexOf("chrome.runtime.onMessage.addListener("));
  assert.match(answer, /if \(m\.approve !== true\) \{/);
  assert.match(answer, /const entry = await claimApproval\(id\);/);
  for (const bad of ["text", "cleanChatText", "chat", "includes(", "match(", "test("]) assert.equal(answer.includes(bad), false, bad);
  assert.equal([...bg.matchAll(/claimApproval\(/g)].length, 1);
  assert.match(bg, /if \(m\.type === "confirm-answer"\) return send\(answer\(m\)\);/);
  // nothing that arrives from the relay (an agent's reply, a chat line) can answer either
  const onmessage = bg.slice(bg.indexOf("sock.onmessage = async (ev) => {"), bg.indexOf("sock.onclose = "));
  for (const bad of ["confirms", "answer(", "approve", "claimApproval", "finishApproval"]) assert.equal(onmessage.includes(bad), false, bad);
});
