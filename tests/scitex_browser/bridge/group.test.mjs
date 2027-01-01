// The missing agent group is made again with one new tab (group.js).
import test from "node:test";
import assert from "node:assert/strict";
import { openOwnGroup } from "../../../src/scitex_browser/bridge/extension/group.js";

const OWNER = { agent: "test-agent" };
const ASK = { cmd: "open", paused: false, expired: false, access: true, targetUrl: "https://www.example.com/a" };
// A hand-written stand-in that keeps the groups it is given, like the browser does.
function fakeChrome(groups = []) {
  const data = {};
  const c = { groups, created: [], grouped: [], navigated: [] };
  c.storage = { session: {
    get: async (defaults) => ({ ...defaults, ...data }),
    set: async (values) => Object.assign(data, values),
  } };
  c.tabGroups = {
    query: async () => c.groups.map((g) => ({ ...g })),
    update: async (id, o) => { Object.assign(c.groups.find((g) => g.id === id), o); },
  };
  c.tabs = {
    update: async (id, options) => {
      c.navigated.push([id, options.url]);
      return { id, ...options };
    },
    create: async (o) => { c.created.push(o); return { id: 100 + c.created.length, ...o }; },
    group: async (o) => { c.grouped.push(o.tabIds); c.groups.push({ id: 7 + c.groups.length, title: "" }); return c.groups.at(-1).id; },
  };
  globalThis.chrome = c;
  return c;
}

test("no group: one background tab, alone in a new group with the title", async () => {
  const c = fakeChrome([{ id: 1, title: "Work" }]);
  const tab = await openOwnGroup(ASK, OWNER);
  assert.equal(tab.id, 101);
  assert.deepEqual(c.created, [{ url: "about:blank", active: false }]);
  assert.deepEqual(c.navigated, [[101, ASK.targetUrl]]);
  assert.deepEqual(c.grouped, [[101]]);
  assert.deepEqual(c.groups.map((g) => g.title), ["Work", "SciTeX Agents"]);
});

test("two agents at once make one group", async () => {
  const c = fakeChrome();
  const made = await Promise.all([openOwnGroup(ASK, OWNER), openOwnGroup(ASK, OWNER)]);
  assert.equal(c.created.length, 1);
  assert.equal(made.filter(Boolean).length, 1);
});

test("refused: nothing is created", async () => {
  for (const bad of [{ paused: true }, { cmd: "click" }, { targetUrl: "http://x.example/" }]) {
    const c = fakeChrome();
    assert.equal(await openOwnGroup({ ...ASK, ...bad }, OWNER), null);
    assert.deepEqual(c.created, []);
  }
});
