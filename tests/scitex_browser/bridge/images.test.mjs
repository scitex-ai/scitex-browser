// Images in the panel chat (images.js, attach.js, panel.js, chatSend() in
// background.js). The relay's side is in test__files.py and test__server.py.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  sniffImage, base64Bytes, cleanImage, cleanImages, attachRefusal, keepThumbs,
  IMAGE_MAX_BYTES, IMAGES_MAX, THUMB_MAX_CHARS, THUMB_LINES, IMAGE_ACCEPT,
} from "../../../src/scitex_browser/bridge/extension/images.js";

const ALL = "../../../src/scitex_browser/bridge/";
// The service worker is background.js and the modules split out of it
// (link.js, owner.js, queue.js): read as one text wherever a test reads background.js.
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(ALL + "extension/" + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");
const pkg = (name) => readFile(new URL(ALL + name, import.meta.url), "utf8");

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const head = (text) => Uint8Array.from(Buffer.from(text, "base64"));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(32).fill(0)];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, ...new Array(32).fill(0)];
const WEBP = [...Buffer.from("RIFF"), 0x24, 0, 0, 0, ...Buffer.from("WEBPVP8 "), ...new Array(24).fill(0)];
const THUMB = "data:image/jpeg;base64," + b64(JPEG);

test("TYPE: PNG, JPEG and WebP by their first bytes; nothing else", () => {
  assert.equal(sniffImage(PNG), "png");
  assert.equal(sniffImage(JPEG), "jpeg");
  assert.equal(sniffImage(WEBP), "webp");
  for (const other of [Buffer.from("GIF89a........"), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'>"), Buffer.from("MZ\x90\x00........"),
    Buffer.from("#!/bin/sh\nrm -rf ~"), Buffer.from("%PDF-1.7......"), Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "), Buffer.from("<html><script>"), [], null, undefined]) {
    assert.equal(sniffImage(other), "", String(other));
  }
  assert.equal(IMAGE_ACCEPT, "image/png,image/jpeg,image/webp");
});

test("SIZE: one image fits one relay message; the count is capped", async () => {
  assert.equal(IMAGE_MAX_BYTES, 4 * 1024 * 1024);
  assert.equal(IMAGES_MAX, 4);
  // base64 of the largest image, with its JSON wrapper, is under the relay's message limit
  const relay = await pkg("_server.py");
  assert.match(relay, /^MAX_SIZE = 8 \* 1024 \* 1024$/m);
  assert.ok(Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 1024 < 8 * 1024 * 1024);
  // the relay holds the same caps
  const files = await pkg("_files.py");
  assert.match(files, /^IMAGE_MAX_BYTES = 4 \* 1024 \* 1024$/m);
  assert.match(files, /^IMAGES_MAX = 4$/m);
  assert.equal(base64Bytes(b64(PNG)), PNG.length);
  assert.equal(base64Bytes("QQ=="), 1);
  assert.equal(base64Bytes("QUI="), 2);
  for (const bad of ["", "abc", "ab!d", "QQ==\n", "data:image/png;base64,AAAA", null, undefined, 5, {}]) assert.equal(base64Bytes(bad), -1, String(bad));
});

test("CHECK: an attached image is accepted only as a small enough PNG, JPEG or WebP", () => {
  const ok = cleanImage({ base64: b64(PNG), thumb: THUMB, name: "../../etc/passwd", mime: "text/html" }, head);
  assert.deepEqual(ok, { ok: true, kind: "png", base64: b64(PNG), thumb: THUMB, bytes: PNG.length });
  assert.equal(cleanImage({ base64: b64(JPEG) }, head).kind, "jpeg");
  assert.equal(cleanImage({ base64: b64(WEBP) }, head).kind, "webp");
  // the type the sender claims is not read at all: these bytes are not an image
  for (const bytes of [Buffer.from("GIF89a" + "x".repeat(30)), Buffer.from("<svg onload=alert(1)>" + " ".repeat(30)), Buffer.from("#!/bin/sh\n" + "x".repeat(30))]) {
    assert.deepEqual(cleanImage({ base64: b64(bytes), mime: "image/png" }, head), { ok: false, reason: "only PNG, JPEG and WebP images can be sent" });
  }
  for (const bad of [null, undefined, "x", {}, { base64: "" }, { base64: "!!!!" }, { base64: b64(PNG.slice(0, 8)) }, { base64: 5 }]) {
    assert.equal(cleanImage(bad, head).ok, false, JSON.stringify(bad));
  }
  const big = b64(Buffer.concat([Buffer.from(PNG), Buffer.alloc(IMAGE_MAX_BYTES)]));
  assert.deepEqual(cleanImage({ base64: big }, head), { ok: false, reason: "larger than 4 MB" });
  assert.equal(cleanImage({ base64: b64(PNG) }, () => { throw new Error("x"); }).ok, false);
  // the preview is kept only as a small JPEG data URL; anything else is dropped, the image still goes
  for (const thumb of ["javascript:alert(1)", "data:text/html;base64,AAAA", "data:image/svg+xml;base64,AAAA", "https://evil.example/x.jpg",
    "data:image/jpeg;base64," + "A".repeat(THUMB_MAX_CHARS), 5, null]) {
    assert.deepEqual([cleanImage({ base64: b64(PNG), thumb }, head).ok, cleanImage({ base64: b64(PNG), thumb }, head).thumb], [true, ""], String(thumb).slice(0, 30));
  }
});

test("CHECK: the whole list is good or the message is not sent", () => {
  assert.deepEqual(cleanImages(undefined, head), { ok: true, images: [] });
  assert.deepEqual(cleanImages(null, head), { ok: true, images: [] });
  assert.equal(cleanImages([{ base64: b64(PNG) }, { base64: b64(JPEG) }], head).images.length, 2);
  assert.equal(cleanImages([{ base64: b64(PNG) }, { base64: b64(Buffer.from("not an image at all....")) }], head).ok, false);
  assert.deepEqual(cleanImages(new Array(IMAGES_MAX + 1).fill({ base64: b64(PNG) }), head), { ok: false, reason: "at most 4 images per message" });
  for (const bad of ["x", 5, {}]) assert.equal(cleanImages(bad, head).ok, false);
});

test("PANEL: what he chooses is checked before it is shown", () => {
  assert.equal(attachRefusal({ type: "image/png", size: 1000 }, 0), "");
  assert.equal(attachRefusal({ type: "image/webp", size: IMAGE_MAX_BYTES }, 3), "");
  assert.equal(attachRefusal({ type: "image/png", size: 1000 }, IMAGES_MAX), "画像は1回に4枚までです");
  for (const type of ["image/gif", "image/svg+xml", "application/pdf", "text/html", "", undefined]) {
    assert.equal(attachRefusal({ type, size: 1000 }, 0), "PNG・JPEG・WebP の画像だけ送れます", String(type));
  }
  for (const size of [0, IMAGE_MAX_BYTES + 1, NaN, undefined]) assert.equal(attachRefusal({ type: "image/png", size }, 0), "画像は1枚 4 MB までです", String(size));
  assert.equal(attachRefusal(null, 0), "PNG・JPEG・WebP の画像だけ送れます");
});

test("CHAT STORE: only the newest lines keep their previews", () => {
  const chat = Array.from({ length: THUMB_LINES + 5 }, (_, i) => ({ kind: "out", text: "m" + i, thumbs: [THUMB], images: 1 }));
  chat.splice(3, 0, { kind: "in", text: "reply" });
  const kept = keepThumbs(chat);
  assert.equal(kept.length, chat.length);
  assert.equal(kept.filter((m) => m.thumbs).length, THUMB_LINES);
  assert.deepEqual(kept[0], { kind: "out", text: "m0", images: 1 });
  assert.deepEqual(kept[kept.length - 1], chat[chat.length - 1]);
  assert.deepEqual(kept[3], { kind: "in", text: "reply" });
  assert.deepEqual(keepThumbs(null), []);
  // worst case stays far under the 10 MB of chrome.storage.session
  assert.ok(THUMB_LINES * IMAGES_MAX * THUMB_MAX_CHARS < 5 * 1024 * 1024);
});

test("WORKER: images are checked, sent one per message, and never become anything but chat", async () => {
  const bg = await code("background.js");
  const fn = bg.slice(bg.indexOf("async function chatSend("), bg.indexOf("function linkOpen("));
  assert.match(fn, /const pics = cleanImages\(attached, \(b64\) => Uint8Array\.from\(atob\(b64\), \(c\) => c\.charCodeAt\(0\)\)\);\s*if \(!pics\.ok\) return \{ ok: false, error: pics\.reason \};/);
  assert.ok(fn.indexOf("if (!pics.ok) return") < fn.indexOf("ws.send("));
  assert.match(fn, /ws\.send\(JSON\.stringify\(\{ type: "chat-image", id: ids\[i\], kind: p\.kind, data: p\.base64 \}\)\)/);
  assert.match(fn, /const line = \{ type: "chat", text, ref \};\s*if \(ids\.length\) line\.images = ids;\s*ws\.send\(JSON\.stringify\(line\)\);/);
  // the chat line keeps previews, never the image itself
  assert.match(fn, /await chatAppend\(\{ kind: "out", text, ref, \.\.\.\(ids\.length \? \{ thumbs: pics\.images\.map\(\(p\) => p\.thumb\), images: ids\.length \} : \{\}\) \}\);/);
  for (const bad of ["confirm", "approve", "unlock", "inject(", "chrome.tabs", "chrome.scripting", "eval(", "importScripts", "fetch("]) assert.equal(fn.includes(bad), false, bad);
  // only the side panel page reaches chatSend
  const listener = bg.slice(bg.indexOf("chrome.runtime.onMessage.addListener("));
  const gate = listener.indexOf("if (!m || !isPanelSender(sender, chrome.runtime.id, PANEL_URL)) return false;");
  assert.ok(gate > 0 && gate < listener.indexOf('if (m.type === "chat-send") return send(chatSend(m.text, m.images));'));
  assert.equal([...bg.matchAll(/chatSend\(/g)].length, 2);
  // the relay's answer about refused images becomes one fixed line; its text is not shown
  assert.match(bg, /if \(msg\.type === "chat-saved"\) \{\s*await chatDelivered\(String\(msg\.ref \|\| ""\), String\(msg\.to \|\| ""\)\.slice\(0, 40\), msg\.stored !== false\);\s*const refused = Number\(msg\.refused\) \|\| 0;\s*if \(refused > 0\) await chatAppend\(\{ kind: "sys", text: "画像 " \+ refused \+ " 枚は保存できませんでした（形式またはサイズ）" \}\);\s*return;/);
});

test("PANEL: paste, drop and a button; previews with a remove button; nothing leaves before he sends", async () => {
  const html = await src("panel.html");
  assert.match(html, /<div id="attached" hidden><\/div>\s*<div id="composer">/);
  assert.match(html, /<button id="attachBtn" type="button"[^>]*>画像<\/button>\s*<input id="attachFile" type="file" multiple hidden>/);
  const attach = await code("attach.js");
  for (const ev of ['box.addEventListener("paste"', 'picker.addEventListener("change"', 'zone.addEventListener("drop"', 'zone.addEventListener("dragover"',
    'document.addEventListener("drop", (e) => e.preventDefault());', 'document.addEventListener("dragover", (e) => e.preventDefault());']) {
    assert.ok(attach.includes(ev), ev);
  }
  // a paste without an image is left to the text box
  assert.match(attach, /if \(!files\.length\) return;[^\n]*\n\s*e\.preventDefault\(\);/);
  assert.match(attach, /const why = attachRefusal\(file, held\.length\);\s*if \(why\) \{\s*say\(why\);\s*return;/);
  assert.match(attach, /x\.addEventListener\("click", \(\) => remove\(item\)\);/);
  // attach.js talks to nobody: no message, no storage, no network, no HTML from strings
  for (const bad of ["chrome.", "sendMessage", "fetch(", "XMLHttpRequest", "innerHTML", "insertAdjacentHTML", "WebSocket", "eval("]) assert.equal(attach.includes(bad), false, bad);
  const panel = await code("panel.js");
  const sendChat = panel.slice(panel.indexOf("async function sendChat("), panel.indexOf('$("chatSend").addEventListener'));
  assert.match(sendChat, /if \(!text\.trim\(\) && !attachments\.count\(\)\) return;\s*const r = await send\(\{ type: "chat-send", text, images: await attachments\.take\(\) \}\);\s*if \(r && r\.ok\) \{\s*attachments\.clear\(\);/);
  assert.equal([...panel.matchAll(/attachments\.take\(\)/g)].length, 1);
  // a chat line shows only JPEG data previews, set as an image source
  const line = panel.slice(panel.indexOf("function line("), panel.indexOf("function renderPending("));
  assert.match(line, /\.filter\(\(t\) => typeof t === "string" && t\.startsWith\("data:image\/jpeg;base64,"\)\)/);
  assert.equal(/innerHTML|insertAdjacentHTML/.test(line), false);
  // no permission was added
  const m = JSON.parse(await src("manifest.json"));
  assert.deepEqual([...m.permissions].sort(), ["alarms", "notifications", "scripting", "sidePanel", "storage", "tabGroups"]);
});

test("RELAY: saves under its own name, in its own folder, and runs nothing", async () => {
  const files = await pkg("_files.py");
  for (const bad of ["subprocess", "os.system", "exec(", "eval(", "import shutil", "urllib", "socket", "open(path, \"r", "chmod(path, 0o7"]) assert.equal(files.includes(bad), false, bad);
  assert.match(files, /os\.open\(path, os\.O_WRONLY \| os\.O_CREAT \| os\.O_EXCL, 0o600\)/);
  assert.match(files, /path = os\.path\.join\(folder, "%013d-%d%s" % \(stamp, int\(seq\), SUFFIX\[kind\]\)\)/);
  const relay = await pkg("_server.py");
  // only inside the paired extension's connection loop
  const ext = relay.slice(relay.indexOf('if role == "extension":'), relay.indexOf("finally:", relay.indexOf('if role == "extension":')));
  assert.ok(ext.includes('if msg.get("type") == "chat-image":'));
  assert.equal([...relay.matchAll(/save_image\(/g)].length, 1);
  assert.equal([...relay.matchAll(/claim_files\(/g)].length, 1);
  assert.ok(relay.indexOf("save_image(") > relay.indexOf('if role == "extension":') && relay.indexOf("save_image(") < relay.indexOf("finally:", relay.indexOf('if role == "extension":')));
  // the CLI prints the saved path and does nothing else with it
  const cli = await pkg("_cli.py");
  assert.match(cli, /for path in m\.get\("files"\) or \[\]:\s*_out\("image \(on the browser host\): %s" % path\)/);
});
