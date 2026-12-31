// An agent's message and a page that stopped answering reach him as desktop
// notifications; only his click opens a tab (attention.js, target.js).
import test from "node:test";
import assert from "node:assert/strict";
import { tell, stuck, listen } from "../../../src/scitex_browser/bridge/extension/attention.js";
import { inject, PageSilent } from "../../../src/scitex_browser/bridge/extension/target.js";
import { sensitiveField } from "../../../src/scitex_browser/bridge/extension/fields.js";

const tick = () => new Promise((r) => setTimeout(r, 10));
// A hand-written stand-in for the chrome areas used here.
function fakeChrome({ focused = true, active = 99, panel = false, answer = () => new Promise(() => {}) } = {}) {
  const c = { created: [], cleared: [], activated: [], focused: [], click: null };
  c.action = { onClicked: { addListener: () => {} } };
  c.runtime = { lastError: undefined, getURL: (p) => p, getContexts: async () => (panel ? [{ windowId: 1 }] : []) };
  c.windows = { getLastFocused: async () => ({ id: 1, focused }), update: async (id, o) => { c.focused.push([id, o]); } };
  c.tabs = {
    query: async () => [{ id: active }], get: async (id) => ({ id, windowId: 1, groupId: id < 20 ? 5 : -1, active: id === active }),
    update: async (id, o) => { c.activated.push([id, o]); },
  };
  c.scripting = { executeScript: answer };
  c.sidePanel = { open: async () => {} };
  c.notifications = {
    create: (id, options) => { c.created.push({ id, ...options }); },
    clear: (id) => { c.cleared.push(id); },
    onClicked: { addListener: (fn) => { c.click = fn; } },
  };
  globalThis.chrome = c;
  const scope = { pinned: 5, ids: [11, 12], target: { id: 12, windowId: 1 } };
  listen(() => scope, async () => scope);
  return c;
}

test("message: one button-less notification per agent, cut short", async () => {
  const c = fakeChrome();
  await tell("cc-affairs", "入力できました。\n" + "x".repeat(900));
  assert.equal(c.created[0].id, "say-cc-affairs");
  assert.equal(c.created[0].title, "cc-affairs からのメッセージ");
  assert.ok(c.created[0].message.startsWith("入力できました。 x") && c.created[0].message.length <= 180);
  assert.equal(c.created[0].buttons, undefined);
});

test("message: quiet only while he looks at an agent tab with the panel open", async () => {
  for (const [state, raised] of [
    [{ active: 11, panel: true }, 0],
    [{ active: 11, panel: false }, 1],
    [{ active: 99, panel: true }, 1],
    [{ active: 11, panel: true, focused: false }, 1],
  ]) {
    const c = fakeChrome(state);
    await tell("a", "hello");
    assert.equal(c.created.length, raised, JSON.stringify(state));
  }
});

test("silent page: its tab is shown, then its window; still silent: a reason for the agent, a notification for him", async () => {
  const c = fakeChrome();
  await assert.rejects(inject(11, () => 1, [], 80), PageSilent);
  assert.deepEqual(c.activated[0], [11, { active: true }]);
  assert.deepEqual(c.focused, [[1, { focused: true }]]);
  assert.equal(c.created[0].id, "stuck-11-1");
});

test("silent page: the call that was waiting answers once the tab is shown, and was sent once", async () => {
  let sent = 0;
  let go;
  const c = fakeChrome({ answer: () => { sent++; return new Promise((r) => { go = r; }); } });
  const update = c.tabs.update;
  c.tabs.update = async (...a) => { await update(...a); go([{ result: "ok" }]); };
  assert.equal(await inject(11, () => 1, [], 400), "ok");
  assert.equal(sent, 1);
  assert.deepEqual([c.focused, c.created], [[], []]);
});

test("silent page: a tab outside his agent group is never shown", async () => {
  const c = fakeChrome();
  await assert.rejects(inject(77, () => 1, [], 40), PageSilent);
  assert.deepEqual([c.activated, c.focused], [[], []]);
});

test("silent page: his click opens exactly that tab, and only while it is in the group", async () => {
  const c = fakeChrome();
  stuck({ id: 11, windowId: 1 });
  c.click("stuck-11-1");
  await tick();
  assert.deepEqual(c.activated, [[11, { active: true }]]);
  c.click("stuck-77-1");
  await tick();
  assert.deepEqual(c.activated[1], [12, { active: true }]);
  assert.deepEqual(c.cleared, ["stuck-11-1", "stuck-77-1"]);
});

test("a page that answers raises nothing", async () => {
  const c = fakeChrome({ answer: async () => [{ result: 7 }] });
  assert.equal(await inject(11, () => 7, [], 50), 7);
  assert.deepEqual(c.created, []);
});

test("postal and country codes are ordinary; every other code stays secret", () => {
  const f = (name, label) => sensitiveField({ type: "text", name, id: name, label, placeholder: "", passwordInputs: 0, loginUrl: false });
  for (const [n, l] of [["headquartersAddressPostalCode", "Postal Code"], ["zip_code", "ZIP code"], ["x", "Country Code"], ["y", "Post-code"]]) assert.equal(f(n, l), "", l);
  for (const [n, l] of [["a", "Code"], ["b", "Enter the code"], ["c", "Security code"], ["d", "Verification code"], ["e", "Postal code or PIN"], ["f", "code"]]) assert.notEqual(f(n, l), "", l);
});
