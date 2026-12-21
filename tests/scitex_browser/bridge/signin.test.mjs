// Sign-in pages: agents fill nothing, read no field value and click nothing -
// except, asked of the owner every time, the page's own sign-in button
// (signInPress in guard.js; handle() in background.js; page.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  signInPress, signInQuestion, withoutValues, STILL_SIGN_IN, auditRecord, authorize, isLoginUrl,
  READ_COMMANDS, WRITE_COMMANDS,
} from "../../../src/scitex_browser/bridge/extension/guard.js";
import { urlDenial } from "../../../src/scitex_browser/bridge/extension/denylist.js";

const ALL = "../../../src/scitex_browser/bridge/";
// The service worker is background.js and the modules split out of it
// (link.js, owner.js, queue.js): read as one text wherever a test reads background.js.
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(ALL + "extension/" + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");

// What describe() reports for the 「ログイン」 button of a page like navi.onamae.com/login.
const loginButton = (extra = {}) => ({
  ok: true, label: "ログイン", kind: "button", isLink: false, isField: false, submits: true, control: "button",
  hasForm: true, inPasswordForm: true, formPasswords: 1, pagePasswords: 1, loosePasswords: 0, twins: 1, signIn: true, ...extra,
});
const press = (element, cmd = "click") => signInPress({ cmd, element });

// ============================================================ what is allowed
test("PRESS: the sign-in button of the form that holds the password box may be pressed", () => {
  assert.deepEqual(press(loginButton()), { ok: true, kind: "submit" });
  for (const label of ["ログイン", "ログインする", "サインイン", "Log in", "Login", "LOGIN", "Sign in", "signin", "  ログイン  "]) {
    assert.deepEqual(press(loginButton({ label })), { ok: true, kind: "submit" }, label);
  }
  for (const control of ["button", "input:submit", "input:button", "input:image"]) {
    assert.equal(press(loginButton({ control })).ok, true, control);
  }
  // a page built without <form>: one password box on the page, and it is outside any form too
  assert.deepEqual(press(loginButton({ hasForm: false, inPasswordForm: false, formPasswords: 0, loosePasswords: 1, submits: false })),
    { ok: true, kind: "submit" });
});

test("PRESS: a passkey sign-in button may be pressed", () => {
  for (const label of ["パスキーでログイン", "パスキーでサインイン", "パスキーでログインする", "Sign in with a passkey", "Log in with passkey"]) {
    assert.deepEqual(press(loginButton({ label, submits: false, hasForm: false, inPasswordForm: false, formPasswords: 0 })),
      { ok: true, kind: "passkey" }, label);
  }
});

// ============================================================ what is refused
test("PRESS: only a click - never fill, and no other command reaches a sign-in form", () => {
  for (const cmd of ["fill", "type", "select", "key", "press", "open", "snapshot", "list", "wait", "", null]) {
    assert.equal(press(loginButton(), cmd).ok, false, String(cmd));
  }
  assert.deepEqual(WRITE_COMMANDS, ["click", "fill"]);
  assert.deepEqual(READ_COMMANDS, ["list", "open", "snapshot", "wait"]);
});

test("PRESS: nothing else on a sign-in page is clicked", () => {
  const no = (extra, why) => assert.equal(press(loginButton(extra)).ok, false, why);
  // links: password reset, account creation, help
  no({ kind: "link", isLink: true, label: "パスワードをお忘れの方", control: "other" }, "reset link");
  no({ kind: "link", isLink: true, label: "ログイン", control: "other" }, "a link that says ログイン");
  // fields, checkboxes, toggles
  no({ kind: "field", isField: true, label: "お名前ID", control: "input:text" }, "the id field");
  no({ kind: "field", isField: true, label: "パスワード", control: "input:password" }, "the password field");
  no({ control: "input:checkbox", label: "ログイン状態を保持" }, "remember me");
  no({ control: "input:text" }, "a text input");
  no({ control: "other" }, "role=button or anything that is not a real button");
  for (const label of ["パスワードを表示", "表示", "Show password", "パスワードをお忘れの方", "新規会員登録", "アカウント作成", "Create account",
    "Sign up", "次へ", "Next", "続ける", "送信", "OK", "", "ログインできない方", "ログインID を忘れた", "Googleでログイン", "ログイン情報を保存"]) {
    no({ label }, label);
  }
  // unclear which button: refused
  no({ twins: 2 }, "two buttons with this label");
  no({ twins: 0 }, "label not found among the buttons");
  no({ twins: undefined }, "unknown");
  // not the form with the password box; or a sign-up / change-password form (two boxes)
  no({ inPasswordForm: false, formPasswords: 0 }, "another form");
  no({ formPasswords: 2, pagePasswords: 2 }, "two password boxes");
  no({ hasForm: false, inPasswordForm: false, formPasswords: 0, loosePasswords: 0 }, "formless button, password inside a form");
  no({ hasForm: false, inPasswordForm: false, formPasswords: 0, pagePasswords: 2, loosePasswords: 2 }, "formless, two boxes");
  no({ hasForm: false, inPasswordForm: false, formPasswords: 0, pagePasswords: 0, loosePasswords: 0 }, "no password box at all");
  no({ hasForm: undefined }, "unknown form");
  // unreadable
  for (const element of [null, undefined, {}, { ok: false }, "button"]) assert.equal(press(element).ok, false, JSON.stringify(element));
  for (const k of ["isLink", "isField", "kind", "control", "label"]) no({ [k]: undefined }, k + " unknown");
});

test("PRESS: banking, payment, password-manager and sign-in-provider hosts stay refused, for this click too", async () => {
  const group = { id: 5, title: "SciTeX Agents" };
  for (const url of ["https://accounts.google.com/signin", "https://entra.microsoft.com/", "https://login.microsoftonline.com/common",
    "https://appleid.apple.com/sign-in", "https://www.paypal.com/signin", "https://my.1password.com/signin"]) {
    assert.equal(urlDenial(url).tier, 2, url);
    const d = authorize({
      cmd: "click", allowWrite: true, paused: false, expired: false, access: true, tab: { id: 1, groupId: 5, url }, group,
      pinnedGroupId: 5, unlocks: [{ host: new URL(url).hostname, tabId: 1, until: 9e15, since: 0, tier: 1 }], now: 1,
    });
    assert.equal(d.ok, false, url);
    assert.match(d.reason, /^hard-denied site/, url);
  }
  // the worker decides the host first; the sign-in press is never reached for a denied one
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  const first = handle.indexOf('let t = await check(msg, args);\n  if (!t.decision.ok) return { ok: false, error: "denied: " + t.decision.reason };');
  assert.ok(first > 0 && first < handle.indexOf("signInPress("));
  // and again on fresh data after his yes, before the press
  assert.ok(handle.lastIndexOf("t = await check(msg, args);") > handle.indexOf("signInQuestion("));
  assert.ok(handle.lastIndexOf("t = await check(msg, args);") < handle.indexOf('press || buy ? "press" : cmd'));
});

// ============================================================== always asked
test("PRESS: the owner is asked every time; no skip, timer or unlock answers for him", async () => {
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  const block = handle.slice(handle.indexOf("if (press) {"), handle.indexOf("} else if (confirmReason("));
  assert.ok(block.length > 200);
  // asked through the queue; the block never consults the timer or an unlock
  assert.match(block, /const wait = await queued\(msg, approved, t\.tab, signInQuestion\(agent, new URL\(t\.tab\.url\)\.hostname, press\.kind, element\.label\), "signin",\s*\[press\.kind, pageOf\(t\.tab\.url\), controlPrint\(element\)\]\);/);
  assert.match(block, /if \(wait\) return wait;\s*if \(stopped\(\)\) throw new Stopped\(\);\s*confirmed = "asked";/);
  for (const bad of ["skipNow", "skipApplies", "unlocked", "actUntil", "timerState", "confirmReason"]) assert.equal(block.includes(bad), false, bad);
  // there is no way to a press that does not pass that question
  assert.equal([...handle.matchAll(/press = signInPress\(/g)].length, 1);
  assert.equal([...handle.matchAll(/"press"/g)].length, 1);
  assert.match(handle, /inject\(tab\.id, pageAct, \[press \|\| buy \? "press" : cmd, /);
  assert.ok(handle.indexOf("if (press) {") < handle.indexOf('press || buy ? "press" : cmd'));
  // --allow-write is required as for every click (authorize), and a pause stops it
  const d = authorize({ cmd: "click", allowWrite: false, paused: false, expired: false, access: true,
    tab: { id: 1, groupId: 5, url: "https://www.example.com/login" }, group: { id: 5, title: "SciTeX Agents" }, pinnedGroupId: 5, unlocks: [], now: 1 });
  assert.equal(d.ok, false);
  assert.match(d.reason, /write/);
});

test("PRESS: the question names the site and says what happens to the ID and password", () => {
  const q = signInQuestion("kkj", "navi.onamae.com", "submit", "ログイン");
  assert.equal(q, "kkj: [navi.onamae.com] ボタン「ログイン」を押してよいですか？\n" +
    "ログインボタンを押します。ID・パスワードはブラウザーに保存済みのものが使われ、エージェントは読みも入力もしません。");
  const p = signInQuestion("kkj", "navi.onamae.com", "passkey", "パスキーでログイン");
  assert.ok(p.includes("パスキーのログインボタンを押します。ID・パスワードはブラウザーに保存済みのものが使われ、エージェントは読みも入力もしません。"));
  assert.ok(signInQuestion(undefined, "", "submit", undefined).startsWith("agent: [不明なサイト] ボタン「」"));
  assert.ok(signInQuestion("a".repeat(500), "h".repeat(900), "submit", "l".repeat(500)).length < 500);
});

test("PRESS: a yes is void if the page or its sign-in button changed meanwhile", async () => {
  const bg = await code("background.js");
  assert.match(bg, /const still = !!now && \(press \? now\.signIn === element\.signIn && signInPress\(\{ cmd, element: now \}\)\.kind === press\.kind : !now\.signIn\);\s*if \(!same \|\| !still\) return \{ ok: false, error: "denied: the page changed/);
  // an ordinary page that turned into a sign-in page is still refused, as before
  assert.equal(press(loginButton({ label: "保存" })).ok, false);
});

// ===================================================== nothing else changed
test("SIGN-IN: every other write on a sign-in page is refused before anything is asked", async () => {
  const bg = await code("background.js");
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.match(handle, /if \(signInPage && cmd !== "click"\) return refuse\(\);/); // fill: refused without reading the page
  assert.match(handle, /if \(signInPage && \(!element \|\| !element\.ok\)\) return refuse\(\);/);
  assert.match(handle, /if \(signInPage \|\| element\.signIn\) \{\s*press = signInPress\(\{ cmd, element \}\);\s*if \(!press\.ok\) return refuse\(\);\s*\}/);
  assert.match(handle, /const refuse = async \(\) => \{\s*await loginNotice\(t\.tab\);\s*return \{ ok: false, error: SIGN_IN, signInRequired: true \};\s*\};/);
  assert.ok(handle.indexOf("return refuse();") < handle.indexOf("if (press) {"));
  assert.match(bg, /const SIGN_IN = "denied: sign-in page; the operator signs in himself, agents never touch a sign-in form";/);
  // in the page: fill and plain click are still stopped by the password-box floor;
  // "press" is held to a real button, never a field or a link, and types nothing
  const page = await src("page.js");
  const act = page.slice(page.indexOf("export function pageAct("));
  const pressAt = act.indexOf('if (action === "press") {');
  const floorAt = act.indexOf('if (signIn()) return { ok: false, error: "sign-in page: the operator signs in himself" };');
  assert.ok(pressAt > act.indexOf('if (action === "describe")') && pressAt < floorAt);
  assert.ok(floorAt < act.indexOf('if (action === "click")') && floorAt < act.indexOf('if (action === "fill")'));
  const pressBody = act.slice(pressAt, floorAt);
  assert.match(pressBody, /const button = tag === "BUTTON" \|\| \(tag === "INPUT" && \["submit", "button", "image"\]\.includes\(type\)\);\s*if \(!button \|\| isField \|\| el\.closest\("a\[href\]"\)\) return \{ ok: false/);
  for (const bad of ["value", "setter", "dispatchEvent", "focus(", "KeyboardEvent", "submit()", "requestSubmit"]) assert.equal(pressBody.includes(bad), false, bad);
  assert.equal([...pressBody.matchAll(/el\.click\(\)/g)].length, 1);
});

test("SIGN-IN: a snapshot of a sign-in page returns no field value at all - not the login id either", async () => {
  const elements = [
    { tag: "input", sel: "#loginId", name: "loginId", type: "text", value: "12345678" },
    { tag: "input", sel: "#pw", type: "password", value: "[HIDDEN]" },
    { tag: "input", sel: "#keep", type: "checkbox", checked: true },
    { tag: "select", sel: "#lang", value: "日本語" },
    { tag: "button", sel: "#btnPcLoginSubmit > button", text: "ログイン" },
    { tag: "a", sel: "a:nth-of-type(1)", text: "パスワードをお忘れの方", href: "https://navi.onamae.com/reminder" },
  ];
  const out = withoutValues(elements);
  assert.deepEqual(out.filter((o) => "value" in o).map((o) => o.value), ["[HIDDEN]", "[HIDDEN]", "[HIDDEN]"]);
  assert.equal(out.some((o) => "checked" in o), false);
  assert.equal(JSON.stringify(out).includes("12345678") || JSON.stringify(out).includes("日本語"), false);
  assert.deepEqual(out[4], elements[4]); // buttons and links are still listed, so the agent can name the button
  assert.equal(elements[0].value, "12345678"); // a copy: the input is not changed
  for (const bad of [null, undefined, "x", 5]) assert.deepEqual(withoutValues(bad), []);
  assert.deepEqual(withoutValues([null, "x"]), [null, "x"]);
  // applied by the worker for a sign-in address or a password box, and in the page itself
  const bg = await code("background.js");
  assert.match(bg, /if \(snap\.signIn \|\| isLoginUrl\(snap\.url\)\) \{\s*out\.elements = withoutValues\(out\.elements\);/);
  assert.equal(isLoginUrl("https://navi.onamae.com/login"), true);
  const page = await src("page.js");
  const snap = page.slice(page.indexOf("export function pageSnapshot("), page.indexOf("export function pageAct("));
  assert.match(snap, /const onSignIn = \[\.\.\.document\.querySelectorAll\("input\[type=password\]"\)\]\.some\(visible\);/);
  assert.match(snap, /if \(onSignIn\) o\.value = "\[HIDDEN\]";\s*else if \(secret\(el\)\) o\.value = "\[HIDDEN\]";/);
  // and the fields that describe() collects for a question carry no value on a sign-in page
  assert.match(page, /value: why \? "\[HIDDEN\]" : onSignIn \? "\[HIDDEN\]" : /);
  // the question for a press is built from the host, the kind and the button's label only
  assert.equal((await code("guard.js")).slice((await code("guard.js")).indexOf("export function signInQuestion")).split("export function withoutValues")[0].includes("formFields"), false);
});

test("PRESS: audited, and the agent is told when the page is still a sign-in page", async () => {
  const rec = auditRecord("click", { selector: "#btnPcLoginSubmit > button" },
    { ok: true, url: "https://navi.onamae.com/login?x=1", confirmed: "asked", signInPress: "submit" }, "https://navi.onamae.com/login?x=1", "kkj");
  assert.equal(rec.signInPress, "submit");
  assert.equal(rec.confirmed, "asked");
  assert.equal(rec.agent, "kkj");
  assert.equal(rec.url, "https://navi.onamae.com/login");
  assert.equal(auditRecord("click", {}, { ok: true }, "", "kkj").signInPress, undefined);
  const bg = await code("background.js");
  assert.match(bg, /\{ confirmed, unlocked, \.\.\.\(press \? \{ signInPress: press\.kind \} : \{\}\), /);
  assert.match(bg, /if \(press && out\.signInRequired\) out\.note = STILL_SIGN_IN;/);
  assert.ok(STILL_SIGN_IN.includes("Chrome may hold back a saved password from a scripted click"));
});

test("PRESS: no new permission, no debugger, no trusted-input API", async () => {
  const m = JSON.parse(await src("manifest.json"));
  assert.deepEqual([...m.permissions].sort(), ["alarms", "notifications", "scripting", "sidePanel", "storage", "tabGroups"]);
  for (const name of ["background.js", "page.js", "guard.js", "target.js"]) {
    const text = await code(name);
    for (const bad of ["chrome.debugger", "Input.dispatch", "dispatchKeyEvent", "requestSubmit", ".submit()", "navigator.credentials", "PasswordCredential"]) {
      assert.equal(text.includes(bad), false, name + ": " + bad);
    }
  }
});
