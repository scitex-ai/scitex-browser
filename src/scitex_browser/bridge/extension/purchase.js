// Purchase controls, spending limits and receipts. Delegation can skip the
// confirmation for an order whose store, destination and total are verified.

import { hostDenial, urlDenial } from "./denylist.js";
import { webUrl } from "./guard.js";

export const PURCHASE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const CAP_MAX = 10000000; // a typing slip above this is not a cap
const ITEMS_MAX = 20;
export const PURCHASE_CAPS_REQUIRED = "購入の上限が未設定です。拡張機能の画面で決めてください";

// The final order button: its visible name is exactly one of these.
const ORDER_EXACT_SRC = "^(注文を確定する|ご注文を確定する|注文を確定|place your order)$";
// Outside delegation, only the exact reviewed final-order controls can be pressed.
const ORDER_LIKE = new RegExp([
  "契約する|予約を確定|\\bbook now\\b",
  "注文(を|の)?確定|購入(を|の)?確定|注文する|購入する|今すぐ(買う|購入)|1-?click|ワンクリック",
  "place (your |the |an )?order|buy (it )?now|(complete|confirm|submit) (your |the )?(purchase|order|payment)",
  "\\bpay (?:now|[¥￥$€£]|[0-9])|^(buy|purchase|pay|order|支払う|お支払い|購入|注文|決済)(?:[!.。]|$)|(?:お?支払(?:い)?|決済)(?:を)?(?:する|確定|完了)",
].join("|"), "i");
const FINAL_GENERIC = /^(?:確定する|上記内容で確定|(?:ご?注文|ご?購入|お?支払い|決済|予約)(?:を)?(?:確定する?|する|実行)|place (?:your |the )?order|confirm (?:and pay|(?:your |the )?(?:order|purchase|payment))|complete (?:your |the )?(?:order|purchase)|(?:order|buy|pay|book) now)$/i;
const PURCHASE_ROUTE = /(?:^|[/#?&=])(?:(?:place|confirm|submit|complete|finalize)[_/-]?(?:order|purchase|payment)|(?:purchase|payment|order)[_/-]?(?:confirm|submit|complete|finalize)|buy[_/-]?now|pay[_/-]?now)(?:$|[/#?&=])/i;
// A button that speaks of paying is an order, also when its name is not a known one.
// Not meant: looking at past orders, the way of paying, and (on a listed store, where
// the next page is read) going on to the checkout.
const PAYING = /購入|注文|決済|支払|課金|振込|送金|寄付|入札|有料|レジ|\b(?:pay|payment|purchase|buy|order|checkout|check out|subscribe|subscription|donate|bid|upgrade|renew)\b/i;
const VIEWING = /履歴|詳細|一覧|検索|方法|history|details?|search|track|sort/i;
const PROCEED = /^(?:ご?購入手続きに進む|レジ[にへ]進む|(?:proceed|go|continue) to checkout|check ?out)$/i;
const PAYING_ROUTE = /(?:^|[/_?&=.-])(?:checkout|pay|payments?|purchase|orders?|subscribe|kounyu|kessai|shiharai|chu?umon|moushikomi)(?:$|[/_?&=.-])/i;
// The same in the other places a store writes its step: #/checkout, ?step=payment.
const PAYING_STEP = /#[!/]*(?:[^?#]*\/)?(?:checkout|pay|payments?|purchase)(?:$|[/?&])|[?&](?:step|page|view|mode|action|stage)=(?:checkout|pay|payment|purchase)(?:$|[&#])|\/checkoutnow(?:$|[/?#])|\/(?:cart|billing|plan|subscription)\/confirm(?:$|[/?#])/i;
const ORDER_EXACT = new RegExp(ORDER_EXACT_SRC, "i");
const BUTTON_CONTROLS = ["button", "input:submit", "input:button", "input:image"];

// The reviewed list. `page` is handed to pageOrder() in orderpage.js: where
// the order confirmation page shows what is bought. The selectors are guesses
// until read on the real page; a wrong one makes the order unreadable, and an
// unreadable order is refused.
export const MERCHANTS = Object.freeze({
  "www.amazon.co.jp": Object.freeze({
    currency: "JPY",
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

export function purchaseHost(host) {
  if (typeof host !== "string") return false;
  const url = "https://" + host;
  return webUrl(url) && new URL(url).hostname === host && urlDenial(url).tier !== 2;
}

export function samePurchaseSite(url, destination) {
  return webUrl(url) && webUrl(destination) &&
    new URL(url).origin === new URL(destination).origin;
}

export function genericOrderPage(element) {
  const name = [element.label, element.named].map(norm).find((label) => FINAL_GENERIC.test(label));
  if (!name) return null;
  return {
    orderLabel: name,
    totalLabels: "注文合計|ご?請求額|お支払い合計|お支払い総額|お支払い金額|総合計|合計|総額|(?:grand |order )?total|total due|amount due",
    items: ["[itemprop='orderedItem'] [itemprop='name']", "[data-testid='item-title']", ".order-item .item-title"],
    itemBox: ["[itemprop='orderedItem']", "[data-testid='line-item']", ".order-item"],
    quantity: ["[itemprop='orderQuantity']", "[data-testid='quantity']", ".quantity-display", ".item-quantity"],
    address: ["[itemprop='deliveryAddress']", "[data-testid='address-text']"],
    cardIdent: MERCHANTS["www.amazon.co.jp"].page.cardIdent,
    generic: true,
  };
}

export function purchaseUrl(url) {
  if (!webUrl(url)) return false;
  const u = new URL(url);
  try {
    return PURCHASE_ROUTE.test(decodeURIComponent(u.pathname + u.search + u.hash));
  } catch {
    return false;
  }
}

export function payingRoute(url) {
  try {
    const u = new URL(url);
    return PAYING_ROUTE.test(decodeURIComponent(u.pathname)) || PAYING_STEP.test(decodeURIComponent(u.pathname + u.search + u.hash));
  } catch {
    return false;
  }
}

// A store nobody reviewed: a last word (確定, Confirm, 次へ) orders when its page is a
// checkout or shows any total. Used for the limits only, never to read an order.
export const ANY_TOTAL = "(?:ご?注文|お?支払い?|ご?請求|購入|総)?(?:合計|総額|金額)(?:金額|額)?|ご?請求額|(?:grand |order |sub)?total|(?:total |amount )(?:due|to pay)";
const LAST_WORD = /確定|完了|実行|申し?込|^(?:次へ|進む|送信|はい|ok|yes|next|continue|confirm|submit|complete|finish|done)(?:$|[^a-z])/i;
// A link can carry the order, too: a store's script hangs on it. Most links that
// speak of paying only lead to a page about it, so here the last step must be named.
const ORDERING_LINK = /確定|完了|実行|する$|(?:confirm|complete|submit|place|finish).*(?:pay|purchase|order|checkout|subscription)|(?:order|buy|pay|subscribe|book|upgrade|renew) now|confirm and/i;
// Names as they read: "確 定" is 確定.
const CJK = "[\\u3040-\\u30ff\\u4e00-\\u9fff]";
const SPACED = new RegExp("(?<=" + CJK + ")\\s+(?=" + CJK + ")", "g");
const wordsOf = (element) => [element?.label, element?.named].map((n) => norm(n).normalize("NFKC").replace(SPACED, "")).filter(Boolean);
// Words beside an amount of money that make it a sum to pay.
export const SUM_WORD = "合計|総額|小計|お?会計|請求|支払|ご?利用料|月額|年額|\\b(?:sub|grand )?total\\b|\\bamount\\b|\\byou pay\\b|\\bto pay\\b|\\bdue\\b";
// Where only a price is seen, these words still close a deal. 次へ and OK do not: a list of goods has them.
const CLOSING = /確定|完了|実行|同意|承諾|契約|申し?込|\b(?:agree|accept|confirm|complete|submit|finish)\b/i;
export function closingStep(element) {
  return wordsOf(element).some((n) => CLOSING.test(n));
}
// On a payment page whose store nobody reviewed, only what is known to order nothing
// is pressed: a control by one of these names, or a link that leads to another page.
const HARMLESS = /^(?:検索|絞り込み|並べ替え|保存|下書き保存|追加|編集|変更|削除|戻る|前へ|閉じる|キャンセル|取り消し|詳細|一覧|再計算|印刷|コピー|ヘルプ|メニュー|ログアウト|カートに入れる|カートに追加|買い物を続ける|[+＋−-]|search|filter|sort|save|save draft|add|edit|change|delete|remove|back|previous|close|cancel|details|refresh|recalculate|print|copy|help|menu|log ?out|sign ?out|add to cart|continue shopping)(?:する)?$/i;
// The same with what it is done to. Each thing is named: 座席を追加 or 980円で追加 costs money.
const HARMLESS_MORE = /^(?:検索する|クーポンを適用|数量を変更|(?:お?届け先|配送先|住所)の?を?(?:変更|編集|追加)|お気に入りに追加|(?:あと|後)で買う|詳細を(?:見る|表示)|(?:前のページ|前の画面|カート|一覧)[にへ]戻る|絞り込む|apply coupon|change (?:address|quantity)|(?:edit|add) address|view details|back to (?:cart|list)|save for later)(?:する)?$/i;
// Receipts, turning pages and the language: looked at and fetched on pages with a total.
const RECEIPT = /^(?:(?:この|ご?注文の?|お?支払い?の?|ご?利用の?|ご?購入の?|電子|適格)?(?:領収書|請求書|明細書?|レシート)等?\s*(?:PDF)?\s*(?:の|を|で)?\s*(?:PDF)?\s*(?:の|を|で)?\s*(?:表示|見る|確認|ダウンロード|保存|印刷|発行|再発行)?(?:する)?|(?:PDF|CSV)?\s*(?:を|で)?\s*(?:ダウンロード|表示)(?:する)?|(?:(?:view|download|print|get|save|show|open) )?(?:your |the |my )?(?:pdf |vat |tax )?(?:receipt|invoice|statement)s?(?: \(?pdf\)?| as pdf)?|(?:download|view)(?: pdf)?|pdf)$/i;
const BROWSING = /^(?:\d{1,3}|(?:\d{4}年)?\d{1,2}月分?|[<>‹›«»]|(?:前|次)のページへ?|最初|最後|もっと見る|(?:next|previous) page|(?:show|view|see|load) more|言語|日本語|language|english)$/i;
export function receiptControl(element) {
  const names = wordsOf(element);
  return names.length > 0 && names.every((n) => RECEIPT.test(n));
}
const COOKIES = /^(?:(?:すべて|全て|必須)の)?\s*(?:cookies?|クッキー)\s*(?:を|の)?(?:受け入れる|許可|拒否|設定)(?:する)?$|^(?:accept|reject|allow|decline|manage) (?:(?:all|only|necessary|essential|optional) )*cookies?$/i;
const PAGE_OF_LIST = /[?&](?:page|p|offset|start)=[0-9]+(?:$|[&#])/i;
// A plain address that by itself completes a payment.
const COMPLETING = /\/(?:execute|complete|confirm|submit|finish|capture)(?:$|[/?#])/i;
const harmlessName = (n) => [HARMLESS, HARMLESS_MORE, RECEIPT, BROWSING, COOKIES].some((known) => known.test(n));
const ABOUT = /(?:について|流れ|履歴|ご?案内|規約|ポリシー|history|terms(?: of (?:use|service))?|policy|guide|faq)$/i;
export function harmlessOnPayment(element, url) {
  const names = wordsOf(element);
  if (!names.length) return false;
  if (names.every(harmlessName)) return true;
  if (element.isLink !== true) return false;
  if (lastStep(element)) return PAGE_OF_LIST.test(String(element.href || "")) && names.every((n) => /^(?:次へ|next)$/i.test(n));
  if (names.every((n) => ABOUT.test(n))) return true;
  const bare = (u) => String(u || "").split("#")[0];
  return bare(element.href) !== bare(url) && !(payingRoute(element.href) && COMPLETING.test(element.href));
}
// An application can be free or paid: its name does not tell, the page does. Only the
// address of an application form says nothing about paying.
export function applicationControl(element) {
  return wordsOf(element).some((name) => /申し?込/.test(name));
}

export function payingRouteFor(element, url) {
  return payingRoute(applicationControl(element) ? String(url || "").replace(/moushikomi/gi, "") : url);
}

export function lastStep(element) {
  return wordsOf(element).some((n) => LAST_WORD.test(n));
}

const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const refuse = (reason, extra) => ({ order: true, ok: false, reason, ...extra });

// Is this click the placing of an order?
//   { order: false }                      no: the ordinary rules apply
//   { order: true, ok: false, reason }    yes, or it reads like one: refused
//   { order: true, ok: true, merchant }   the final order button of a merchant
// element: what describe() in page.js reports.
export function orderControl({ cmd, url, element, delegated = false, generic = false }) {
  if (cmd !== "click" || !element || typeof element !== "object") return { order: false };
  const names = wordsOf(element);
  const exact = names.some((n) => ORDER_EXACT.test(n));
  if (element.isToggle) return { order: false };
  const destination = element.formAction || element.href;
  const merchant = merchantOf(url);
  const link = element.isLink === true;
  const paying = (merchant || delegated || generic) && !(link && merchant) && !receiptControl(element) &&
    // On the listed store an application is a paid plan: an order, as its page may show only a price.
    (names.some((n) => (PAYING.test(n) || (merchant && applicationControl(element))) && !VIEWING.test(n) && !(merchant && PROCEED.test(n)) && (!link || (n.length <= 40 && ORDERING_LINK.test(n)))) ||
      (!merchant && String(element.formMethod || "").toLowerCase() === "post" && payingRouteFor(element, destination)));
  if (!exact && !paying && !names.some((n) => ORDER_LIKE.test(n)) && !purchaseUrl(destination)) return { order: false };
  if (!merchant && !delegated && !generic) return refuse("placing an order is possible only on a merchant on the reviewed list; this is the owner's");
  if (merchant && !exact && !delegated) return refuse("only the final order button of the order confirmation page is pressed; one-step buying is the owner's");
  if (element.isLink !== false || element.isField !== false || !BUTTON_CONTROLS.includes(element.control)) {
    return refuse("the order control is not a plain button");
  }
  return { order: true, ok: true, merchant };
}

// ---------------------------------------------------------------------- caps
// Both whole-yen limits and the selected store are required.
export function cleanCaps(input) {
  const o = input && typeof input === "object" ? input : {};
  const perOrder = o.perOrder;
  const perWindow = o.perWindow;
  const whole = (n) => Number.isInteger(n) && n >= 1 && n <= CAP_MAX;
  if (!whole(perOrder) || !whole(perWindow) || perOrder > perWindow) return null;
  if (!purchaseHost(o.merchant)) return null;
  return { perOrder, perWindow, merchant: o.merchant };
}

// Yen counted against the window. An unreadable ledger counts as everything.
export function spentInWindow(ledger, now) {
  if (!Array.isArray(ledger) || !Number.isFinite(now)) return Infinity;
  let sum = 0;
  for (const e of ledger) {
    if (!e || !Number.isFinite(e.ts)) return Infinity;
    if (e.ts <= now - PURCHASE_WINDOW_MS) continue;
    if (!Number.isInteger(e.total) || e.total < 0) return Infinity;
    sum += e.total;
  }
  return sum;
}

export function withPurchase(ledger, entry, now) {
  const kept = (Array.isArray(ledger) ? ledger : []).filter((e) => e && Number.isFinite(e.ts) && (e.pending === true || e.ts > now - PURCHASE_WINDOW_MS));
  const record = { ts: entry.ts, total: entry.total, merchant: entry.merchant };
  if (entry.key) Object.assign(record, { key: entry.key, pending: true });
  return kept.concat([record]);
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
  if (totals.length !== 1 || !Number.isInteger(totals[0]) || totals[0] < 1) return bad("the order total could not be read as one amount; ask the operator", { ownersHands: true });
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
  if (page.addressAmbiguous || (!page.generic && !address)) return bad("the delivery address could not be read");
  return { ok: true, order: { items, total: totals[0], address } };
}

// The decision on pressing the order button. Refuses; never "ask".
export function purchaseDecision({ merchant, page, caps, ledger, now }) {
  const no = (reason, extra) => ({ ok: false, reason, ...extra });
  if (!purchaseHost(merchant)) return no("the store is not eligible for purchases");
  const limit = cleanCaps(caps);
  if (!limit) return no(PURCHASE_CAPS_REQUIRED);
  if (limit.merchant !== merchant) return no("the store is outside the purchase settings");
  if (!page || !samePurchaseSite("https://" + merchant, page.url)) return no("the order page is not on the merchant");
  if (page.recurring) return no("recurring payments and free trials need the operator", { ownersHands: true });
  if (page.ambiguous) return no("the complete total in yen could not be verified; ask the operator", { ownersHands: true });
  const r = readOrder(page);
  if (!r.ok) return no(r.reason, r.ownersHands ? { ownersHands: true } : {});
  const total = r.order.total;
  if (total > limit.perOrder) return no("over the owner's per-order cap (" + yen(total) + " > " + yen(limit.perOrder) + ")");
  const spent = spentInWindow(ledger, now);
  if (!(spent + total <= limit.perWindow)) {
    return no("over the owner's 24-hour cap (" + yen(total) + " now, " + (Number.isFinite(spent) ? yen(spent) : "unreadable") + " already, cap " + yen(limit.perWindow) + ")");
  }
  return { ok: true, order: { ...r.order, currency: MERCHANTS[merchant]?.currency || "JPY" }, caps: limit, spent };
}

export function yen(n) {
  return "￥" + String(Math.trunc(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// Two readings of the page are the same order.
export function orderAttemptKey(merchant, order) {
  const items = order.items.map(({ title, qty }) => JSON.stringify([title.normalize("NFKC").toLowerCase(), qty])).sort();
  return sha256Hex(JSON.stringify([merchant, items, order.address.normalize("NFKC").toLowerCase()]));
}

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
export async function orderReceipt(merchant, order, origin = "https://" + merchant) {
  if (!order) return { origin, items: "", total: null, currency: "" };
  return { origin, items: await sha256Hex(itemSummary(order)), total: order.total, currency: order.currency };
}

// The question. The first line (the only one a desktop notification shows,
// attention.js) carries the site and the total; the address is further down.
export function purchaseQuestion(agent, merchant, order, caps, spent) {
  const lines = [String(agent || "agent").slice(0, 60) + ": [" + merchant + "] 注文を確定してよいですか？ 合計 " + yen(order.total)];
  lines.push("商品:");
  for (const i of order.items) lines.push("・" + i.title + " × " + i.qty);
  if (order.address) lines.push("お届け先: " + order.address);
  lines.push("上限: 1回 " + yen(caps.perOrder) + " ／ 24時間 " + yen(caps.perWindow) + "（使用済み " + yen(spent) + "）");
  lines.push("「はい」1回で、この注文1件だけを確定します。支払いはサイトに保存済みの方法で、エージェントはカード情報を読みも入力もしません。");
  return lines.join("\n");
}

export const LEFT_MERCHANT = "the page left the merchant (a payment or 3-D Secure page?): stop; this is the owner's hands";
export const PAYMENT_PAGE = "this is a bank, payment or sign-in-provider page: stop; nothing is done there, it is the owner's hands";
export const ON_REVIEW_PAGE = "on the order confirmation page only the final order button is pressed (asked of the owner); any other control there is the owner's";
