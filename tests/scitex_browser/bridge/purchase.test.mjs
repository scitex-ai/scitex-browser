// Owner-confirmed purchases on a merchant site (purchase.js, purchasestore.js,
// orderpage.js, handle() in background.js). Every bound is a refusal first.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  MERCHANTS, merchantOf, orderControl, cleanCaps, spentInWindow, withPurchase, readOrder, purchaseDecision,
  orderKey, itemSummary, sha256Hex, orderReceipt, purchaseQuestion, yen, PURCHASE_WINDOW_MS, CAP_MAX, PURCHASE_CAPS_REQUIRED,
} from "../../../src/scitex_browser/bridge/extension/purchase.js";
import { purchaseGate, readCaps, writeCaps, ledgerAdd, readLedger, capsState } from "../../../src/scitex_browser/bridge/extension/purchasestore.js";
import { hostDenial, urlDenial, TIER1_CATEGORIES } from "../../../src/scitex_browser/bridge/extension/denylist.js";
import { authorize, auditRecord, sensitiveField, isPanelSender, FIELD_RULES } from "../../../src/scitex_browser/bridge/extension/guard.js";
import { unlockDecision } from "../../../src/scitex_browser/bridge/extension/unlock.js";
import { attentionNotice } from "../../../src/scitex_browser/bridge/extension/attention.js";

const ALL = "../../../src/scitex_browser/bridge/";
// The service worker is background.js and the modules split out of it
// (link.js, owner.js, queue.js): read as one text wherever a test reads background.js.
const WORKER = ["link.js", "owner.js", "queue.js", "background.js"];
const read = (n) => readFile(new URL(ALL + "extension/" + n, import.meta.url), "utf8");
const src = async (name) => (name === "background.js" ? (await Promise.all(WORKER.map(read))).join("\n") : read(name));
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");

const cache = {};
for (const name of ["purchase.js", "orderpage.js", "purchasestore.js", "background.js", "panel.js", "page.js"]) cache[name] = await code(name);
function await0(name) { return cache[name]; }

const M = "www.amazon.co.jp";
const URL_REVIEW = "https://www.amazon.co.jp/gp/buy/spc/handlers/display.html";
const NOW = 1800000000000;
const button = (extra = {}) => ({ ok: true, label: "注文を確定する", named: "", kind: "button", isLink: false, isField: false, control: "input:submit", ...extra });
const page = (extra = {}) => ({
  ok: true, url: URL_REVIEW, totals: [3980], items: [{ title: "USB-C ケーブル 2m", qty: 2 }], address: "渡邉 裕亮 静岡県浜松市…",
  cardEntry: false, orderButtons: 2, ...extra,
});
const CAPS = { perOrder: 5000, perWindow: 10000, merchant: M };
const decide = (extra = {}) => purchaseDecision({ merchant: M, page: page(), caps: CAPS, ledger: [], now: NOW, ...extra });

// A hand-written chrome.storage.local, enough for purchasestore.js.
function fakeChrome(data = {}) {
  const local = {
    data,
    get: async (defaults) => ({ ...defaults, ...Object.fromEntries(Object.keys(defaults).filter((k) => k in local.data).map((k) => [k, local.data[k]])) }),
    set: async (o) => { Object.assign(local.data, JSON.parse(JSON.stringify(o))); },
    remove: async (keys) => { for (const k of keys) delete local.data[k]; },
  };
  return { storage: { local } };
}

// ======================================================= the merchant list
test("MERCHANT: one exact host on a reviewed list; a look-alike gets nothing", () => {
  assert.deepEqual(Object.keys(MERCHANTS), [M]);
  assert.ok(Object.isFrozen(MERCHANTS) && Object.isFrozen(MERCHANTS[M]) && Object.isFrozen(MERCHANTS[M].page));
  assert.equal(merchantOf(URL_REVIEW), M);
  for (const url of ["https://amazon.co.jp/", "https://smile.amazon.co.jp/", "https://www.amazon.co.jp.evil.example/", "https://www.amazon.com/",
    "https://www.amaz0n.co.jp/", "https://www.amazon.co.jp.", "https://wwwamazon.co.jp/", "https://www.amazon-co.jp/", "https://www.аmazon.co.jp/",
    "https://www.amazon.co.jp:8443/", "http://www.amazon.co.jp/", "https://user@www.amazon.co.jp/", "https://pay.amazon.co.jp/",
    "https://www.amazon.co.jp@evil.example/", "https://evil.example/www.amazon.co.jp", "junk", "", null, undefined, 5]) {
    assert.equal(merchantOf(url), "", String(url));
  }
  // every merchant is a tier-1 host: denied until the owner allows it from the side panel
  assert.deepEqual(hostDenial(M), { host: M, category: "merchant", tier: 1 });
  assert.ok(TIER1_CATEGORIES.includes("merchant"));
  for (const host of Object.keys(MERCHANTS)) assert.equal(hostDenial(host).category, "merchant", host);
  // the merchant's own payment host stays tier 2
  assert.equal(urlDenial("https://pay.amazon.co.jp/").tier, 2);
  // the list is not built from storage, messages or configuration
  for (const name of ["purchase.js", "orderpage.js"]) assert.equal(/chrome\.|storage|import\(|fetch\(/.test(await0(name)), false, name);
});

test("MERCHANT: a shared tab uses the merchant rules and a tab outside the group is refused", () => {
  const group = { id: 5, title: "SciTeX Agents" };
  const tab = { id: 1, groupId: 5, url: URL_REVIEW };
  const base = { allowWrite: true, paused: false, expired: false, access: true, tab, group, pinnedGroupId: 5, now: NOW };
  for (const cmd of ["snapshot", "click", "fill", "open"]) {
    const shared = authorize({ ...base, cmd, targetUrl: URL_REVIEW, unlocks: [] });
    const outside = authorize({ ...base, cmd, tab: { ...tab, groupId: -1 }, targetUrl: URL_REVIEW });
    assert.deepEqual([shared, outside.ok], [{ ok: true, unlocked: M }, false], cmd);
  }
  const unlocks = [{ host: M, tabId: 1, tier: 1, since: NOW, until: NOW + 60000 }];
  assert.deepEqual(authorize({ ...base, cmd: "click", unlocks }), { ok: true, unlocked: M });
  assert.equal(authorize({ ...base, cmd: "click", allowWrite: false, unlocks }).ok, false);
  const ID = "abcdefghijklmnopabcdefghijklmnop";
  const PANEL = "chrome-extension://" + ID + "/panel.html";
  const ask = (sender) => unlockDecision({ sender, runtimeId: ID, panelUrl: PANEL, tab, group, pinnedGroupId: 5, paused: false, pairedAt: 1, now: NOW });
  assert.equal(ask({ id: ID, url: PANEL }).ok, true);
  assert.equal(ask({ id: ID, url: URL_REVIEW, tab: { id: 1 } }).ok, false); // a script in the merchant's page
});

// ======================================================= the order control
test("ORDER: only the exact final order button of a merchant is the order control", () => {
  assert.deepEqual(orderControl({ cmd: "click", url: URL_REVIEW, element: button() }), { order: true, ok: true, merchant: M });
  for (const label of ["注文を確定する", "ご注文を確定する", "Place your order", "  注文を確定する  "]) {
    assert.equal(orderControl({ cmd: "click", url: URL_REVIEW, element: button({ label }) }).ok, true, label);
  }
  // named by another element (aria-labelledby), with no text of its own
  assert.equal(orderControl({ cmd: "click", url: URL_REVIEW, element: button({ label: "", named: "注文を確定する" }) }).ok, true);
  // reads like buying, but is not that button: refused, never asked
  for (const label of ["今すぐ買う", "今すぐ購入", "Buy Now", "1-Clickで今すぐ買う", "注文する", "購入する", "注文を確定して次へ", "Pay now", "Complete purchase", "お支払いを確定"]) {
    const r = orderControl({ cmd: "click", url: URL_REVIEW, element: button({ label }) });
    assert.deepEqual([r.order, r.ok], [true, false], label);
  }
  // the right words on the wrong kind of control
  for (const extra of [{ isLink: true, kind: "link" }, { isField: true }, { control: "other" }, { control: "input:checkbox" }, { control: undefined }, { isLink: undefined }]) {
    assert.equal(orderControl({ cmd: "click", url: URL_REVIEW, element: button(extra) }).ok, false, JSON.stringify(extra));
  }
  // ordinary controls are not about buying
  for (const label of ["カートに入れる", "レジに進む", "次に進む", "この住所を使う", "数量を変更", "検索", ""]) {
    assert.deepEqual(orderControl({ cmd: "click", url: URL_REVIEW, element: button({ label }) }), { order: false }, label);
  }
  for (const cmd of ["fill", "open", "snapshot", undefined]) assert.deepEqual(orderControl({ cmd, url: URL_REVIEW, element: button() }), { order: false });
});

test("ORDER: on every other site an order button is refused outright", () => {
  for (const url of ["https://shop.example.jp/cart", "https://www.amazon.co.jp.evil.example/gp/buy", "https://www.amazon.com/gp/buy", "https://smile.amazon.co.jp/"]) {
    for (const label of ["注文を確定する", "Place your order", "今すぐ買う", "購入する"]) {
      const r = orderControl({ cmd: "click", url, element: button({ label }) });
      assert.deepEqual([r.order, r.ok, /only on a merchant on the reviewed list/.test(r.reason)], [true, false, true], url + " " + label);
    }
  }
});

// ============================================================== the caps
test("CAPS: whole yen, per order not above per 24 hours; anything else is no cap", () => {
  assert.deepEqual(cleanCaps({ ...CAPS, extra: 1 }), CAPS);
  assert.deepEqual(cleanCaps({ perOrder: 1, perWindow: 1, merchant: M }), { perOrder: 1, perWindow: 1, merchant: M });
  for (const bad of [null, undefined, {}, "x", { perOrder: 0, perWindow: 10 }, { perOrder: -1, perWindow: 10 }, { perOrder: 1.5, perWindow: 10 },
    { perOrder: 20, perWindow: 10 }, { perOrder: "abc", perWindow: 10 }, { perOrder: 5, perWindow: Infinity }, { perOrder: NaN, perWindow: 10 },
    { perOrder: 5 }, { perWindow: 5 }, { perOrder: 5, perWindow: CAP_MAX + 1 }]) {
    assert.equal(cleanCaps(bad && typeof bad === "object" ? { merchant: M, ...bad } : bad), null, JSON.stringify(bad));
  }
  assert.equal(PURCHASE_WINDOW_MS, 24 * 60 * 60 * 1000);
});

test("CAPS: no cap = refused; over a cap = refused; neither is ever asked", () => {
  assert.equal(decide().ok, true);
  for (const caps of [null, undefined, {}, { perOrder: 0, perWindow: 0 }, { perOrder: 20, perWindow: 10 }]) {
    assert.equal(decide({ caps }).reason, PURCHASE_CAPS_REQUIRED, JSON.stringify(caps));
  }
  assert.match(decide({ page: page({ totals: [5001] }) }).reason, /^over the owner's per-order cap/);
  assert.equal(decide({ page: page({ totals: [5000] }) }).ok, true);
  // the 24-hour window: earlier orders count, older ones do not
  const ledger = [{ ts: NOW - 1000, total: 4000 }, { ts: NOW - PURCHASE_WINDOW_MS - 1, total: 9000 }];
  assert.equal(spentInWindow(ledger, NOW), 4000);
  assert.equal(decide({ ledger }).ok, true); // 4000 + 3980 <= 10000
  assert.match(decide({ ledger: ledger.concat([{ ts: NOW - 5, total: 2021 }]) }).reason, /^over the owner's 24-hour cap/);
  assert.equal(decide({ ledger: ledger.concat([{ ts: NOW - 5, total: 2020 }]) }).ok, true);
  assert.equal(spentInWindow([{ ts: NOW + 99999, total: 7 }], NOW), 7); // dated in the future: counted
  // an unreadable record counts as everything spent
  for (const bad of [null, "x", {}, [null], [{ ts: "a", total: 1 }], [{ ts: NOW, total: 1.5 }], [{ ts: NOW, total: -1 }], [{ ts: NOW }]]) {
    assert.equal(spentInWindow(bad, NOW), Infinity, JSON.stringify(bad));
    assert.equal(decide({ ledger: bad }).ok, false, JSON.stringify(bad));
  }
  assert.equal(decide({ now: NaN }).ok, false);
  // a refusal is a plain refusal: the decision has no "ask" outcome
  for (const d of [decide({ caps: null }), decide({ page: page({ totals: [999999] }) })]) assert.deepEqual(Object.keys(d), ["ok", "reason"]);
  assert.deepEqual(withPurchase([{ ts: NOW - PURCHASE_WINDOW_MS - 1, total: 1 }, { ts: NOW - 1, total: 2, merchant: M }], { ts: NOW, total: 3, merchant: M, address: "x" }, NOW),
    [{ ts: NOW - 1, total: 2, merchant: M }, { ts: NOW, total: 3, merchant: M }]);
});

// ===================================================== reading the order
test("ORDER PAGE: anything not read with certainty refuses", () => {
  assert.deepEqual(readOrder(page()), { ok: true, order: { items: [{ title: "USB-C ケーブル 2m", qty: 2 }], total: 3980, address: "渡邉 裕亮 静岡県浜松市…" } });
  const no = (extra, re) => assert.match(readOrder(page(extra)).reason, re, JSON.stringify(extra));
  for (const totals of [[], [3980, 4980], [0], [-5], [39.8], ["3980"], null, undefined]) no({ totals }, /total could not be read as one amount/);
  for (const items of [[], null, undefined, Array.from({ length: 21 }, () => ({ title: "x", qty: 1 }))]) no({ items }, /items could not be read/);
  for (const items of [[{ title: "", qty: 1 }], [{ title: "   ", qty: 1 }], [null]]) no({ items }, /item title could not be read/);
  for (const qty of [null, undefined, 0, -1, 1.5, "2", 1000]) no({ items: [{ title: "x", qty }] }, /item quantity could not be read/);
  for (const address of ["", "   ", null, undefined]) no({ address }, /delivery address could not be read/);
  for (const orderButtons of [0, 3, null, undefined, "1"]) no({ orderButtons }, /order button could not be told apart/);
  for (const bad of [null, undefined, "x", {}, { ok: false }]) assert.equal(readOrder(bad).ok, false);
  // the page must be the merchant's own
  for (const url of ["https://www.amazon.co.jp.evil.example/gp/buy", "https://pay.amazon.co.jp/x", undefined]) {
    assert.match(decide({ page: page({ url }) }).reason, /not on the merchant/, String(url));
  }
  assert.equal(decide({ merchant: "shop.example.jp" }).ok, false);
  assert.equal(decide().order.currency, "JPY");
});

test("CARD: a page asking for card or bank details is the owner's hands; such fields are secret", async () => {
  for (const cardEntry of [true, undefined, null, "no"]) {
    const d = decide({ page: page({ cardEntry }) });
    assert.deepEqual([d.ok, d.ownersHands, /owner's hands/.test(d.reason)], [false, true, true], String(cardEntry));
  }
  for (const f of [{ autocomplete: "cc-number" }, { autocomplete: "cc-csc" }, { autocomplete: "cc-exp" }, { autocomplete: "cc-name" }, { name: "cardNumber" },
    { name: "cvv" }, { id: "securityCode" }, { name: "expiryMonth" }, { label: "カード番号" }, { label: "セキュリティコード" }, { label: "有効期限" },
    { label: "口座番号" }, { name: "kouzaBangou" }]) {
    assert.notEqual(sensitiveField(f), "", JSON.stringify(f));
  }
  const pageJs = await src("page.js");
  assert.match(pageJs, /if \(passwordForm\) o\.value = "\[HIDDEN\]";\s*else if \(secretWhy\(el\)\) o\.value = "\[HIDDEN\]";/); // snapshot
  assert.match(pageJs, /if \(why\) return refuse\(why\);/); // fill, in the page
  assert.match(cache["background.js"], /never written by agents \(" \+ secret \+ "\)", ownersHands: true \};/); // fill, in the worker
  assert.ok(new RegExp(MERCHANTS[M].page.cardIdent, "i").test("cardNumber") && new RegExp(FIELD_RULES.ident, "i").test("cardNumber"));
  // the page reader writes nothing and presses nothing
  const reader = cache["orderpage.js"];
  for (const bad of [".click(", "dispatchEvent", ".value =", "submit(", "focus(", "setAttribute", "innerHTML", "chrome."]) assert.equal(reader.includes(bad), false, bad);
});

// ========================================================== the question
test("QUESTION: built from the page - items, quantity, total, address; the address never reaches the notification", () => {
  const order = decide().order;
  const q = purchaseQuestion("kkj", M, order, CAPS, 4000);
  assert.deepEqual(q.split("\n"), [
    "kkj: [www.amazon.co.jp] 注文を確定してよいですか？ 合計 ￥3,980",
    "商品:",
    "・USB-C ケーブル 2m × 2",
    "お届け先: 渡邉 裕亮 静岡県浜松市…",
    "上限: 1回 ￥5,000 ／ 24時間 ￥10,000（使用済み ￥4,000）",
    "「はい」1回で、この注文1件だけを確定します。支払いはサイトに保存済みの方法で、エージェントはカード情報を読みも入力もしません。",
  ]);
  const n = attentionNotice(q);
  assert.equal(JSON.stringify(n).includes("渡邉") || JSON.stringify(n).includes("浜松") || JSON.stringify(n).includes("ケーブル"), false);
  assert.ok(n.title.includes("合計 ￥3,980"));
  assert.equal(yen(1234567), "￥1,234,567");
});

test("QUESTION: outside site delegation, each order has its own approval", () => {
  const bg = cache["background.js"];
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  const block = handle.slice(handle.indexOf("} else if (buy && !delegatedPurchase) {"), handle.indexOf("} else if (confirmReason("));
  assert.match(block, /const wait = await queued\(msg, approved, t\.tab, purchaseQuestion\(agent, buy\.merchant, buy\.order, buy\.caps, buy\.spent\), "purchase",\s*\[buy\.merchant, orderKey\(buy\.order\)\]\);/);
  assert.match(block, /if \(wait\) return wait;\s*if \(stopped\(\)\) throw new Stopped\(\);\s*confirmed = "asked";/);
  for (const bad of ["skipNow", "skipApplies", "unlocked", "actUntil", "timerState", "confirmReason", "args."]) assert.equal(block.includes(bad), false, bad);
  // `buy` comes from one place, the gate, which reads the page itself
  assert.equal([...handle.matchAll(/buy = /g)].length, 2); // `let buy = null` and the gate's result
  assert.match(handle, /let buy = null;\s*if \(cmd === "click" && !press\) \{\s*const g = await purchaseGate\(\{ tab: t\.tab, element, inject, delegated: delegatedPurchase, ticked \}\);\s*if \(g\.refuse\) return \{ ok: false, error: g\.refuse === PURCHASE_CAPS_REQUIRED \? g\.refuse : "denied: " \+ g\.refuse, \.\.\.\(g\.ownersHands \? \{ ownersHands: true \} : \{\}\) \};\s*buy = g\.buy \|\| null;/);
  // the gate runs before any question, so a refusal is never a question
  assert.ok(handle.indexOf("purchaseGate(") < handle.indexOf("queued(", handle.indexOf("let buy = null;")));
  // the host decision (pause, timer, group, denylist, --allow-write) comes first and again after his answer
  assert.ok(handle.indexOf("let t = await check(msg, args);") < handle.indexOf("purchaseGate("));
  assert.ok(handle.lastIndexOf("\n  t = await check(msg, args);") > handle.indexOf("purchaseQuestion("));
  // the question text goes to the panel's chat only: never over the socket
  const ask = bg.slice(bg.indexOf("async function queued("), bg.indexOf("async function settled("));
  assert.ok(ask.length > 200);
  assert.equal(/ws\.send|sock\.send/.test(ask), false);
});

test("ONE YES = ONE ORDER: read again just before the press; any difference cancels", () => {
  const a = decide().order;
  assert.equal(orderKey(a), orderKey(decide().order));
  for (const extra of [{ totals: [3981] }, { items: [{ title: "USB-C ケーブル 2m", qty: 3 }] }, { items: [{ title: "USB-C ケーブル 3m", qty: 2 }] },
    { items: [{ title: "USB-C ケーブル 2m", qty: 2 }, { title: "おまけ", qty: 1 }] }, { address: "別の住所" }]) {
    assert.notEqual(orderKey(readOrder(page(extra)).order), orderKey(a), JSON.stringify(extra));
  }
  const bg = cache["background.js"];
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  const again = handle.indexOf("const again = await purchaseGate({ tab, element: current, inject, delegated: delegatedPurchase, ticked });");
  const reserve = handle.indexOf("const recorded = await ledgerAdd(");
  const latest = handle.indexOf("const latest = await check(msg, args);", reserve);
  const press = handle.indexOf("return inject(tab.id, pageAct, pageArgs);", latest);
  assert.ok(again > handle.indexOf("switch (cmd)") && reserve > again && latest > reserve && press > latest);
  assert.match(handle, /orderKey\(again\.buy\.order\) !== orderKey\(buy\.order\)/);
  assert.match(handle, /const action = press \|\| buy \? "press" /);
  assert.match(handle, /const pageArgs = \[action, /);
  // a press never takes the way of a field edit
  assert.match(handle, /if \(element\.hasPassword && \(action === "fill" \|\| action === "toggle"\)\) \{/);
  assert.equal([...handle.matchAll(/inject\(tab\.id, pageAct, pageArgs\)/g)].length, 1);
  assert.equal(/for \(|while \(/.test(handle.slice(handle.indexOf('case "click":'), handle.indexOf('case "wait":'))), false);
  assert.match(cache["page.js"], /if \(action === "press"\) \{\s*const button = tag === "BUTTON" \|\| \(tag === "INPUT" && \["submit", "button", "image"\]\.includes\(type\)\);/);
});

// ================================================== the gate, with a fake page
test("GATE: what a click on a merchant page becomes", async () => {
  globalThis.chrome = fakeChrome({ purchaseCaps: [5000, 10000, M], purchaseLedger: [] });
  const tab = { id: 1, url: URL_REVIEW };
  let seen = [];
  const inject = (p) => async (tabId, fn, args) => { seen.push([tabId, fn.name, args.length, args[0] === MERCHANTS[M].page]); return p; };
  // the order button, readable order, within caps
  const g = await purchaseGate({ tab, element: button(), inject: inject(page()) });
  assert.deepEqual([g.buy.merchant, g.buy.order.total, g.buy.caps, g.buy.spent], [M, 3980, CAPS, 0]);
  assert.deepEqual(seen, [[1, "pageOrder", 1, true]]);
  // unreadable page, card entry, over cap: refused
  assert.match((await purchaseGate({ tab, element: button(), inject: inject(undefined) })).refuse, /not on the merchant/);
  assert.deepEqual(await purchaseGate({ tab, element: button(), inject: inject(page({ cardEntry: true })) }),
    { refuse: "the merchant asks for card or bank details: the owner's hands", ownersHands: true });
  assert.match((await purchaseGate({ tab, element: button(), inject: inject(page({ totals: [5001] })) })).refuse, /per-order cap/);
  // on the order confirmation page nothing but the order button is pressed
  for (const p of [page(), page({ totals: [] }), page({ orderButtons: 1, totals: [] }), page({ orderButtons: undefined, totals: [] })]) {
    assert.match((await purchaseGate({ tab, element: button({ label: "数量を変更" }), inject: inject(p) })).refuse, /only the final order button/);
  }
  assert.match((await purchaseGate({ tab, element: button({ label: "数量を変更" }), inject: inject(null) })).refuse, /could not be read/);
  // elsewhere on the merchant an ordinary button falls to the ordinary per-action question
  assert.deepEqual(await purchaseGate({ tab, element: button({ label: "カートに入れる" }), inject: inject(page({ totals: [], orderButtons: 0 })) }), {});
  // a plain link is not read at all; one-step buying is refused without reading
  seen = [];
  assert.deepEqual(await purchaseGate({ tab, element: button({ label: "商品の詳細", isLink: true, kind: "link" }), inject: inject(page()) }), {});
  assert.match((await purchaseGate({ tab, element: button({ label: "今すぐ買う" }), inject: inject(page()) })).refuse, /one-step buying/);
  // another site: an order button is refused, anything else is not our business
  const other = { id: 2, url: "https://shop.example.jp/cart" };
  assert.match((await purchaseGate({ tab: other, element: button(), inject: inject(page()) })).refuse, /reviewed list/);
  assert.equal(seen.length, 0); // the page is read only for controls that can proceed
  const plain = page({ totals: [], orderButtons: 0, cardEntry: false });
  assert.deepEqual(await purchaseGate({ tab: other, element: button({ label: "検索" }), inject: inject(plain) }), {});
  // a neutral name on a page that shows a total, and paying words on a delegated store, are orders
  assert.match((await purchaseGate({ tab: other, element: button({ label: "次へ" }), inject: inject(page()) })).refuse, /outside the purchase settings/);
  for (const label of ["購入を完了する", "決済を実行", "送金する", "定期購入を始める", "Order now", "Confirm and pay", "Subscribe"]) {
    assert.match((await purchaseGate({ tab: other, element: button({ label }), inject: inject(plain), delegated: true })).refuse, /outside the purchase settings/, label);
  }
  // no caps stored: refused
  globalThis.chrome = fakeChrome({});
  assert.equal((await purchaseGate({ tab, element: button(), inject: inject(page()) })).refuse, PURCHASE_CAPS_REQUIRED);
});

test("CAPS STORE: only the owner's side panel writes the caps", async () => {
  const c = fakeChrome({});
  globalThis.chrome = c;
  assert.equal(await readCaps(), null);
  await writeCaps(CAPS);
  assert.deepEqual(c.storage.local.data, { purchaseCaps: [5000, 10000, M] });
  assert.deepEqual(await readCaps(), CAPS);
  await ledgerAdd({ ts: NOW, total: 3980, merchant: M });
  assert.deepEqual(await readLedger(), [{ ts: NOW, total: 3980, merchant: M }]);
  assert.deepEqual(await capsState(NOW + 1), { caps: CAPS, spent: 3980 });
  c.storage.local.data.purchaseCaps = [9, 1]; // a damaged record is no cap
  assert.equal(await readCaps(), null);
  await writeCaps(null);
  assert.equal("purchaseCaps" in c.storage.local.data, false);
  // who writes: writeCaps is the only writer of the key, setCaps its only caller, the panel listener setCaps's only caller
  const all = ["background.js", "purchasestore.js", "panel.js", "page.js", "purchase.js", "orderpage.js"];
  for (const name of all) {
    const n = [...cache[name].matchAll(/purchaseCaps/g)].length;
    assert.equal(n, name === "purchasestore.js" ? 9 : 0, name);
  }
  const bg = cache["background.js"];
  assert.equal([...bg.matchAll(/writeCaps\(/g)].length, 1);
  assert.equal([...bg.matchAll(/setCaps\(/g)].length, 2); // its definition and the listener
  const listener = bg.slice(bg.indexOf("chrome.runtime.onMessage.addListener("));
  const gate = listener.indexOf("if (!m || !isPanelSender(sender, chrome.runtime.id, PANEL_URL)) return false;");
  assert.ok(gate > 0 && gate < listener.indexOf('if (m.type === "purchase-caps") return send(setCaps(m));'));
  const ID = "abcdefghijklmnopabcdefghijklmnop";
  assert.equal(isPanelSender({ id: ID, url: URL_REVIEW, tab: { id: 1 } }, ID, "chrome-extension://" + ID + "/panel.html"), false);
  // no bridge command and no relay message reaches it
  const handle = bg.slice(bg.indexOf("async function handle("), bg.indexOf("async function run("));
  assert.equal(/setCaps|writeCaps|cleanCaps/.test(handle), false);
  const socket = bg.slice(bg.indexOf("sock.onmessage"), bg.indexOf("sock.onclose"));
  assert.ok(socket.length > 100);
  assert.equal(/setCaps|writeCaps|purchase/.test(socket), false);
  for (const name of ["_cli.py", "_server.py"]) {
    const text = await readFile(new URL(ALL + name, import.meta.url), "utf8");
    for (const bad of ["purchase-caps", "purchaseCaps", "perOrder", "perWindow"]) assert.equal(text.includes(bad), false, name + ": " + bad);
  }
});

// =============================================================== the audit
test("AUDIT: origin, a hash of the item summary, total, time, agent - no address, no payment detail", async () => {
  const order = decide().order;
  assert.equal(itemSummary(order), "2 x USB-C ケーブル 2m");
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const receipt = await orderReceipt(M, order);
  assert.deepEqual(receipt, { origin: "https://www.amazon.co.jp", items: await sha256Hex("2 x USB-C ケーブル 2m"), total: 3980, currency: "JPY" });
  const rec = auditRecord("click", { selector: "#placeOrder" }, { ok: true, confirmed: "asked", unlocked: M, order: { ...receipt, address: order.address, card: "4111" } }, URL_REVIEW + "?x=1", "kkj");
  assert.deepEqual(rec.order, receipt);
  assert.deepEqual([rec.agent, rec.confirmed, rec.url, typeof rec.ts], ["kkj", "asked", URL_REVIEW, "string"]);
  const text = JSON.stringify(rec);
  for (const bad of ["渡邉", "浜松", "ケーブル", "4111", "address"]) assert.equal(text.includes(bad), false, bad);
  assert.equal(auditRecord("click", {}, { ok: true, order: { items: "not-a-hash", total: "1" } }, "", "a").order.items, "");
  assert.equal(auditRecord("click", {}, { ok: true }, "", "a").order, undefined);
  const bg = cache["background.js"];
  assert.match(bg, /\.\.\.\(buy \? \{ order: await orderReceipt\(buy\.merchant, buy\.order, new URL\(tab\.url\)\.origin\) \} : \{\}\)/);
  // a change of the caps is audited too
  assert.match(bg, /cmd: "owner-purchase-caps", ok: true, by: "owner \(side panel\)"/);
});

test("PAYMENT PAGES: processors, banks and sign-in providers stay refused; leaving the merchant stops", () => {
  const group = { id: 5, title: "SciTeX Agents" };
  for (const url of ["https://pay.amazon.co.jp/checkout", "https://www.paypal.com/checkoutnow", "https://acs.smbc-card.com/3ds", "https://secure.example-bank.co.jp/",
    "https://checkout.stripe.com/pay", "https://accounts.google.com/"]) {
    assert.equal(urlDenial(url).tier, 2, url);
    const d = authorize({ cmd: "click", allowWrite: true, paused: false, expired: false, access: true, tab: { id: 1, groupId: 5, url }, group, pinnedGroupId: 5,
      unlocks: [{ host: new URL(url).hostname, tabId: 1, tier: 1, since: NOW, until: NOW + 1000 }], now: NOW });
    assert.match(d.reason, /^hard-denied site/, url);
  }
  const bg = cache["background.js"];
  assert.match(bg, /if \(buy && \(!webUrl\(out\.url\) \|\| new URL\(out\.url\)\.hostname !== buy\.merchant\)\) \{\s*out\.ownersHands = true;\s*out\.note = LEFT_MERCHANT;/);
  assert.match(bg, /if \(urlDenial\(tab\.url \|\| ""\)\.tier === 2\) \{\s*out\.ownersHands = true;/);
});

test("PANEL: the caps are typed by him; no permission was added", async () => {
  const html = await src("panel.html");
  for (const id of ["caps", "capsOpen", "capOrder", "capMerchant", "capWindow", "capSave", "capClear", "capInfo"]) assert.ok(html.includes('id="' + id + '"'), id);
  const panel = cache["panel.js"];
  assert.match(panel, /send\(\{ type: "purchase-caps", perOrder: Number\(\$\("capOrder"\)\.value\), perWindow: Number\(\$\("capWindow"\)\.value\), merchant: capMerchant\.value \}\)/);
  const m = JSON.parse(await src("manifest.json"));
  assert.deepEqual([...m.permissions].sort(), ["alarms", "notifications", "scripting", "sidePanel", "storage", "tabGroups"]);
  for (const name of Object.keys(cache)) assert.equal(/chrome\.debugger|\bfetch\(|XMLHttpRequest/.test(cache[name]), false, name);
});

test("only one simultaneous order can reserve the remaining 24-hour budget", async () => {
  // Arrange
  const caps = { perOrder: 5000, perWindow: 5000, merchant: M };
  globalThis.chrome = fakeChrome({ purchaseCaps: [5000, 5000, M] });
  const order = { ts: NOW, total: 3980, merchant: M };

  // Act
  const reservations = await Promise.all([ledgerAdd(order, caps), ledgerAdd(order, caps)]);

  // Assert
  assert.deepEqual([reservations, await readLedger()], [[true, false], [order]]);
});

test("an order of unknown value counts against a new cap until the window ends", () => {
  // Arrange
  const ledger = [{ ts: NOW, total: null, merchant: "shop.example.test" }];

  // Act
  const spent = [spentInWindow(ledger, NOW + 1), spentInWindow(ledger, NOW + PURCHASE_WINDOW_MS)];

  // Assert
  assert.deepEqual(spent, [Infinity, 0]);
});


test("unreadable purchase storage refuses even a delegated payment", async () => {
  // Arrange
  globalThis.chrome = fakeChrome();
  chrome.storage.local.get = async () => { throw new Error("unreadable"); };

  // Act
  const result = await purchaseGate({
    tab: { id: 1, url: URL_REVIEW }, element: button({ label: "支払う" }), delegated: true,
  });

  // Assert
  assert.deepEqual(result, { refuse: PURCHASE_CAPS_REQUIRED });
});

for (const label of ["確定する", "上記内容で確定", "Confirm", "次へ", "Continue"]) {
  test(`GATE: "${label}" on an unlisted checkout is refused, also when its total is not read`, async () => {
    // Arrange
    globalThis.chrome = fakeChrome({});
    const tab = { id: 1, url: "https://shop.example/checkout/review" };
    const unread = page({ totals: [], orderButtons: 0, cardEntry: false });

    // Act
    const result = await purchaseGate({ tab, element: button({ label }), inject: async () => unread, delegated: true });

    // Assert
    assert.deepEqual(result, { refuse: PURCHASE_CAPS_REQUIRED });
  });
}

for (const [label, refused] of [
  ["注文内容を確定する", true], ["確定する", true], ["購入を完了する", true], ["Confirm and pay", true],
  ["お支払いについて", false], ["ご注文の流れ", false], ["注文履歴", false], ["Order history", false],
]) {
  test(`GATE: the link "${label}" on an unlisted checkout is ${refused ? "refused" : "followed"}`, async () => {
    // Arrange
    globalThis.chrome = fakeChrome({});
    const tab = { id: 1, url: "https://shop.example/checkout/review" };
    const element = button({ label, isLink: true, kind: "link", control: "a", href: "https://shop.example/checkout/review#", formAction: "", submits: false });

    // Act
    const result = await purchaseGate({ tab, element, inject: async () => page({ totals: [980] }), delegated: true });

    // Assert
    assert.deepEqual(result, refused ? { refuse: PURCHASE_CAPS_REQUIRED } : {});
  });
}

for (const [label, kind, refused] of [
  ["Order now", "a", true], ["購入を完了する", "a", true], ["決済を実行", "button", true],
  ["ご注文の流れ", "a", false], ["申し込む", "button", false],
]) {
  test(`GATE: "${label}" (${kind}) on a ticked site without a form is ${refused ? "refused" : "no order"}`, async () => {
    // Arrange
    globalThis.chrome = fakeChrome({});
    const tab = { id: 1, url: "https://shop.example/plan" };
    const isLink = kind === "a";
    const element = button({ label, isLink, control: kind, href: isLink ? "https://shop.example/plan#" : "", formAction: "", submits: false });
    const unread = page({ totals: [], orderButtons: 0, cardEntry: false });

    // Act: as background.js calls it, a control without a form is not a delegated purchase
    const result = await purchaseGate({ tab, element, inject: async () => unread, delegated: false, ticked: true });

    // Assert
    assert.deepEqual(result, refused ? { refuse: PURCHASE_CAPS_REQUIRED } : {});
  });
}

for (const [label, href, refused] of [
  ["", "", true], ["確 定 す る", "", true], ["参加する", "", true], ["", "https://shop.example/pay#", true],
  ["検索", "", false], ["カートに入れる", "", false], ["会社概要", "https://shop.example/about", false],
]) {
  test(`GATE: "${label}" ${href} on a payment page of a ticked site is ${refused ? "refused" : "pressed"}`, async () => {
    // Arrange
    globalThis.chrome = fakeChrome({});
    const tab = { id: 1, url: "https://shop.example/pay" };
    const element = button({ label, isLink: !!href, control: href ? "a" : "button", href, formAction: "", submits: false });
    const unread = page({ totals: [], orderButtons: 0, cardEntry: false });

    // Act
    const result = await purchaseGate({ tab, element, inject: async () => unread, delegated: false, ticked: true });

    // Assert
    assert.deepEqual(result, refused ? { refuse: PURCHASE_CAPS_REQUIRED } : {});
  });
}
