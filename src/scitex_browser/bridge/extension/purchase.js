// Owner-confirmed purchases on a merchant site. Pure functions, no chrome.*
// calls, so every rule is unit-tested with plain data (purchase.test.mjs).
// Fail-closed: anything that is not positively read and recognised is refused.
//
// What a purchase is here:
//   - Only on a merchant in MERCHANTS: an exact https host, written in this
//     reviewed file. Nothing in storage, in a message, in a config file or on
//     the command line adds one. A look-alike host matches nothing.
//   - The merchant is a tier-1 host (denylist.js, category "merchant"): the
//     owner unlocks it from the side panel for 30 minutes, and every fill and
//     every click that is not a plain link is asked (unlock.js).
//   - The final order button is asked on its own, every time, with no "not
//     in this conversation" button and no timer or unlock that answers it.
//     The question is built from what the extension reads on the merchant's
//     page (orderpage.js): items, quantities, total, delivery address.
//     Nothing an agent sends is in it except its name.
//   - The owner sets two caps in the side panel: per order, and per 24 hours.
//     Over a cap the order is refused, not asked. No caps = refused.
//   - Card, CVV, expiry and bank fields are secret fields (FIELD_RULES in
//     guard.js): never read, never filled. A page that asks for them is the
//     owner's hands.
//   - One yes = one press on one order page. The page is read again just
//     before the press; any difference cancels.
//   - The audit line carries the origin, a hash of the item summary, the
//     total and the agent. No address, no payment detail.

import { hostDenial } from "./denylist.js";
import { webUrl } from "./guard.js";

export const PURCHASE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const CAP_MAX = 10000000; // a typing slip above this is not a cap
const ITEMS_MAX = 20;

// The final order button: its visible name is exactly one of these.
const ORDER_EXACT_SRC = "^(注文を確定する|ご注文を確定する|注文を確定|place your order)$";
// Anything that reads like buying. On a merchant only ORDER_EXACT is pressed;
// everywhere else all of it is refused.
const ORDER_LIKE = new RegExp([
  "注文(を|の)?確定|購入(を|の)?確定|注文する|購入する|今すぐ(買う|購入)|1-?click|ワンクリック",
  "place (your |the |an )?order|buy (it )?now|(complete|confirm|submit) (your |the )?(purchase|order)|pay now|支払いを確定|お支払いを確定",
].join("|"), "i");
const ORDER_EXACT = new RegExp(ORDER_EXACT_SRC, "i");
const BUTTON_CONTROLS = ["button", "input:submit", "input:button", "input:image"];

// The reviewed list. `page` is handed to pageOrder() in orderpage.js: where
// the order confirmation page shows what is bought. The selectors are guesses
// until read on the real page; a wrong one makes the order unreadable, and an
// unreadable order is refused.
export const MERCHANTS = Object.freeze({
  "www.amazon.co.jp": Object.freeze({
    name: "Amazon.co.jp", currency: "JPY",
    page: Object.freeze({
      orderExact: ORDER_EXACT_SRC,
      totalLabels: "ご請求額|注文合計|ご注文合計|お支払い合計|order total",
      items: Object.freeze(["[data-testid='item-title']", ".lineitem-title-text", ".item-title", "[data-csa-c-slot-id*='item-title']"]),
      itemBox: Object.freeze(["[data-testid='line-item']", ".lineitem-container", ".item-row"]),
      quantity: Object.freeze(["[data-testid*='quantity']", ".quantity-display", "select[name*='quantity' i]"]),
      address: Object.freeze(["[data-testid='address-text']", "#deliver-to-address-text", ".displayAddressUL", "#addressSummary"]),
      cardIdent: "card.?(number|no|num)|cardnumber|cvv|cvc|csc|security.?code|expir|カード番号|セキュリティコード|有効期限|口座番号",
    }),
  }),
});

// The merchant host when this URL is exactly a listed merchant, else "".
export function merchantOf(url) {
  if (typeof url !== "string" || !webUrl(url)) return "";
  const host = new URL(url).hostname;
  const d = hostDenial(host);
  if (d.host !== host || d.category !== "merchant" || d.tier !== 1) return "";
  return Object.prototype.hasOwnProperty.call(MERCHANTS, host) ? host : "";
}

const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const refuse = (reason, extra) => ({ order: true, ok: false, reason, ...extra });

// Is this click the placing of an order?
//   { order: false }                      no: the ordinary rules apply
//   { order: true, ok: false, reason }    yes, or it reads like one: refused
//   { order: true, ok: true, merchant }   the final order button of a merchant
// element: what describe() in page.js reports.
export function orderControl({ cmd, url, element }) {
  if (cmd !== "click" || !element || typeof element !== "object") return { order: false };
  const names = [element.label, element.named].map(norm).filter(Boolean);
  const exact = names.some((n) => ORDER_EXACT.test(n));
  if (!exact && !names.some((n) => ORDER_LIKE.test(n))) return { order: false };
  const merchant = merchantOf(url);
  if (!merchant) return refuse("placing an order is possible only on a merchant on the reviewed list; this is the owner's");
  if (!exact) return refuse("only the final order button of the order confirmation page is pressed; one-step buying is the owner's");
  if (element.isLink !== false || element.isField !== false || !BUTTON_CONTROLS.includes(element.control)) {
    return refuse("the order control is not a plain button");
  }
  return { order: true, ok: true, merchant };
}

// ---------------------------------------------------------------------- caps
// caps: { perOrder, perWindow }, whole yen, set by the owner in the panel.
export function cleanCaps(input) {
  const o = input && typeof input === "object" ? input : {};
  const perOrder = Number(o.perOrder);
  const perWindow = Number(o.perWindow);
  const whole = (n) => Number.isInteger(n) && n >= 1 && n <= CAP_MAX;
  if (!whole(perOrder) || !whole(perWindow) || perOrder > perWindow) return null;
  return { perOrder, perWindow };
}

// Yen counted against the window. An unreadable ledger counts as everything.
export function spentInWindow(ledger, now) {
  if (!Array.isArray(ledger) || !Number.isFinite(now)) return Infinity;
  let sum = 0;
  for (const e of ledger) {
    if (!e || !Number.isFinite(e.ts) || !Number.isInteger(e.total) || e.total < 0) return Infinity;
    if (e.ts > now - PURCHASE_WINDOW_MS) sum += e.total; // an entry dated in the future counts too
  }
  return sum;
}

export function withPurchase(ledger, entry, now) {
  const kept = (Array.isArray(ledger) ? ledger : []).filter((e) => e && Number.isFinite(e.ts) && e.ts > now - PURCHASE_WINDOW_MS);
  return kept.concat([{ ts: entry.ts, total: entry.total, merchant: entry.merchant }]).slice(-200);
}

// --------------------------------------------------------------- the order
// page: what pageOrder() returned. Returns { ok: true, order } only when every
// part was read: exactly one grand total, every item with a title and a
// quantity, one delivery address, and one or two order buttons.
export function readOrder(page) {
  const bad = (reason, extra) => ({ ok: false, reason, ...extra });
  if (!page || typeof page !== "object" || page.ok !== true) return bad("the order page could not be read");
  if (page.cardEntry !== false) {
    return bad("the merchant asks for card or bank details: the owner's hands", { ownersHands: true });
  }
  if (!Number.isInteger(page.orderButtons) || page.orderButtons < 1 || page.orderButtons > 2) return bad("the order button could not be told apart");
  const totals = Array.isArray(page.totals) ? page.totals : [];
  if (totals.length !== 1 || !Number.isInteger(totals[0]) || totals[0] < 1) return bad("the order total could not be read as one amount");
  const raw = Array.isArray(page.items) ? page.items : [];
  if (raw.length < 1 || raw.length > ITEMS_MAX) return bad("the items could not be read");
  const items = [];
  for (const it of raw) {
    const title = norm(it && it.title).slice(0, 120);
    if (!title) return bad("an item title could not be read");
    if (!it || !Number.isInteger(it.qty) || it.qty < 1 || it.qty > 999) return bad("an item quantity could not be read");
    items.push({ title, qty: it.qty });
  }
  const address = norm(page.address).slice(0, 200);
  if (!address) return bad("the delivery address could not be read");
  return { ok: true, order: { items, total: totals[0], address } };
}

// The decision on pressing the order button. Refuses; never "ask".
export function purchaseDecision({ merchant, page, caps, ledger, now }) {
  const no = (reason, extra) => ({ ok: false, reason, ...extra });
  if (!merchant || !Object.prototype.hasOwnProperty.call(MERCHANTS, merchant)) return no("not a merchant on the reviewed list");
  if (!page || merchantOf(page.url) !== merchant) return no("the order page is not on the merchant");
  const limit = cleanCaps(caps);
  if (!limit) return no("no spending cap is set: the owner sets it in the side panel first");
  const r = readOrder(page);
  if (!r.ok) return no(r.reason, r.ownersHands ? { ownersHands: true } : {});
  const total = r.order.total;
  if (total > limit.perOrder) return no("over the owner's per-order cap (" + yen(total) + " > " + yen(limit.perOrder) + ")");
  const spent = spentInWindow(ledger, now);
  if (!(spent + total <= limit.perWindow)) {
    return no("over the owner's 24-hour cap (" + yen(total) + " now, " + (Number.isFinite(spent) ? yen(spent) : "unreadable") + " already, cap " + yen(limit.perWindow) + ")");
  }
  return { ok: true, order: { ...r.order, currency: MERCHANTS[merchant].currency }, caps: limit, spent };
}

export function yen(n) {
  return "￥" + String(Math.trunc(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// Two readings of the page are the same order.
export function orderKey(order) {
  const o = order || {};
  return JSON.stringify([(o.items || []).map((i) => [i.title, i.qty]), o.total, o.currency, o.address]);
}

// What is hashed for the audit line: titles and quantities, nothing else.
export function itemSummary(order) {
  return ((order && order.items) || []).map((i) => i.qty + " x " + i.title).join("\n");
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// What the agent and the audit get: no address, no item text.
export async function orderReceipt(merchant, order) {
  return { origin: "https://" + merchant, items: await sha256Hex(itemSummary(order)), total: order.total, currency: order.currency };
}

// The question. The first line (the only one a desktop notification shows,
// attention.js) carries the site and the total; the address is further down.
export function purchaseQuestion(agent, merchant, order, caps, spent) {
  const lines = [String(agent || "agent").slice(0, 60) + ": [" + merchant + "] 注文を確定してよいですか？ 合計 " + yen(order.total)];
  lines.push("商品:");
  for (const i of order.items) lines.push("・" + i.title + " × " + i.qty);
  lines.push("お届け先: " + order.address);
  lines.push("上限: 1回 " + yen(caps.perOrder) + " ／ 24時間 " + yen(caps.perWindow) + "（使用済み " + yen(spent) + "）");
  lines.push("「はい」1回で、この注文1件だけを確定します。支払いはサイトに保存済みの方法で、エージェントはカード情報を読みも入力もしません。");
  return lines.join("\n");
}

export const LEFT_MERCHANT = "the page left the merchant (a payment or 3-D Secure page?): stop; this is the owner's hands";
export const PAYMENT_PAGE = "this is a bank, payment or sign-in-provider page: stop; nothing is done there, it is the owner's hands";
export const ON_REVIEW_PAGE = "on the order confirmation page only the final order button is pressed (asked of the owner); any other control there is the owner's";
