import assert from "node:assert/strict";
import test from "node:test";
import { authorize, GROUP_TITLE, UNLOCK_MS } from "../../../src/scitex_browser/bridge/extension/guard.js";
import { recordSharedSite, wasSharedOnSite } from "../../../src/scitex_browser/bridge/extension/group.js";
import { ownsTab } from "../../../src/scitex_browser/bridge/extension/tabowners.js";
import { confirmReason } from "../../../src/scitex_browser/bridge/extension/confirm.js";
import {
  changeHost, delegatesAction, delegationRows, delegationSites, liveDelegation, makeDelegation,
} from "../../../src/scitex_browser/bridge/extension/delegation.js";

const group = { id: 7, title: GROUP_TITLE, windowId: 1 };
const page = (id, host, groupId = 7) => ({ id, groupId, windowId: 1, url: "https://" + host + "/" });
const selected = page(1, "marked.example");
const another = page(2, "other.example");
const bank = page(3, "bitwarden.com");
const ctx = { tabs: [selected, another, bank, page(4, "marked.example"), page(5, "personal.example", -1)],
  groups: [group], pinnedGroupId: 7, pairedAt: 17, now: 1000, paused: false, expired: false, access: true };
const record = makeDelegation(ctx, ["marked.example"]);

test("the chooser lists each eligible site only once", () => {
  assert.deepEqual(delegationSites(ctx), ["marked.example", "other.example"]);
});

test("direct commands still fail on an ungrouped tab", () => {
  const tab = page(6, "marked.example", -1);
  const decisions = ["snapshot", "click", "save-pdf", "capture-page"].map((cmd) =>
    authorize({ ...ctx, cmd, tab, group, allowWrite: true, delegated: true }).ok);
  assert.deepEqual(decisions, [false, false, false, false]);
});

test("agent-created tabs use the site selection while they belong to the group", () => {
  const tabs = [page(8, "marked.example"), page(9, "other.example")];
  assert.deepEqual(delegationRows(record, { ...ctx, tabs }).map((row) => row.tabId), [8]);
});

test("site navigation restores consent on return, and a new check keeps the original deadline", () => {
  const away = { ...ctx, tabs: [page(1, "other.example")] };
  const next = changeHost(record, away, "other.example", true);
  assert.deepEqual([
    delegationRows(record, away), delegationRows(record, ctx).map((row) => row.tabId),
    next.hosts, next.until,
  ], [[], [1, 4], ["marked.example", "other.example"], record.until]);
});

test("removal from the group, stop, timeout, restart and re-pair remove applicable grants", () => {
  const away = { ...ctx, tabs: [page(1, "marked.example", -1)] };
  assert.deepEqual([
    delegationRows(record, away),
    liveDelegation(null, ctx),
    liveDelegation(record, { ...ctx, now: 1000 + UNLOCK_MS }),
    liveDelegation(null, { ...ctx, now: 2000 }),
    liveDelegation(record, { ...ctx, pairedAt: 18 }),
  ], [[], null, null, null, null]);
});

test("Bitwarden stays blocked even in the group and even with a delegated command", () => {
  assert.deepEqual(["open", "snapshot", "capture-page"].map((cmd) =>
    authorize({ ...ctx, cmd, tab: bank, targetUrl: bank.url, group, allowWrite: true, delegated: true }).ok),
  [false, false, false]);
});

test("known destinations must be selected and a page can handle its own Send button", () => {
  const elements = ["Buy", "Send", "Publish"].map((label) => ({ label, formAction: selected.url }));
  const check = (element) => confirmReason({ cmd: "click", element, noAsk: true, delegated: delegatesAction(record, selected.url, "", element) });
  assert.deepEqual(elements.map((el) => [
    check(el) === "",
    check({ ...el, formAction: another.url }) === "",
    check({ ...el, frameDestination: another.url }) === "",
    check({ ...el, formAction: "" }) === "",
  ]), [[true, false, false, false], [true, false, false, true], [true, false, false, false]]);
});

test("only the creator in the same group and job can close a tab", () => {
  const owner = { agent: "shop-agent", job: "one", groupId: 7 };
  const request = { agent: "shop-agent", job: { id: "one" } };
  assert.deepEqual([
    ownsTab(owner, request, 7), ownsTab(undefined, request, 7),
    ownsTab(owner, { ...request, agent: "other" }, 7),
    ownsTab(owner, { ...request, job: { id: "two" } }, 7), ownsTab(owner, request, 9),
  ], [true, false, false, false, false]);
});

test("order details are readable without approving a purchase", () => {
  const urls = ["https://shop.example/orders/123", "https://shop.example/account/order-details?number=123",
    "https://shop.example/orders/123/confirm"];
  assert.deepEqual(urls.map((targetUrl) => Boolean(confirmReason({ cmd: "open", targetUrl }))), [false, false, true]);
});

test("only the protected host present at grouping can be read without selection", async () => {
  // Arrange
  const mail = { ...page(8, "mail.example.test"), status: "complete" };
  const other = { ...mail, url: "https://console.example.test/" };
  const data = {};
  globalThis.chrome = { storage: { session: {
    get: async (defaults) => ({ ...defaults, ...data }),
    set: async (values) => Object.assign(data, values),
  } } };

  // Act
  await recordSharedSite(mail.id, group.id, mail);
  const during = [await wasSharedOnSite(mail, mail.url), await wasSharedOnSite(other, other.url)];
  await recordSharedSite(mail.id, -1);

  // Assert
  assert.deepEqual([during, await wasSharedOnSite(mail, mail.url)], [[true, false], false]);
});
