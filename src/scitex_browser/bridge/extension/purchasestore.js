// Where the owner's spending caps and the record of placed orders live, and
// the reading of an order page.
//
// Only the side panel sets spending caps. The worker records each
// approved or delegated order attempt before pressing its button.

import { serial } from "./chat.js";
import {
  MERCHANTS, merchantOf, orderControl, purchaseDecision, cleanCaps, withPurchase, spentInWindow, ON_REVIEW_PAGE, PURCHASE_CAPS_REQUIRED, ANY_TOTAL, lastStep, applicationControl, payingRoute, harmlessOnPayment, closingStep, receiptControl, SUM_WORD, purchaseUrl, genericOrderPage, samePurchaseSite, orderAttemptKey,
} from "./purchase.js";
import { pageOrder } from "./orderpage.js";

// priced: any amount of money counts, too. A page script can turn Enter into an order, and no button name tells.
export async function isPaymentPage(tab, inject, priced = false) {
  if (payingRoute(tab.url) || purchaseUrl(tab.url)) return true;
  const reads = MERCHANTS[merchantOf(tab.url)]?.page || Object.values(MERCHANTS)[0].page;
  const page = await inject(tab.id, pageOrder, [{ ...reads, sumWord: SUM_WORD }]).catch(() => null);
  return page?.ok ? !!(page.cardEntry || page.payFrame || page.sumShown || page.orderButtons || (priced && page.priceShown)) : null;
}

export async function readCaps() {
  try {
    const { purchaseCaps } = await chrome.storage.local.get({ purchaseCaps: null });
    if (!Array.isArray(purchaseCaps) || purchaseCaps.length !== 3) return null;
    const [perOrder, perWindow, merchant] = purchaseCaps;
    return cleanCaps({ perOrder, perWindow, merchant });
  } catch {
    return null;
  }
}

// caps: already cleaned (cleanCaps), or null to remove them.
export function writeCaps(caps) {
  return serial(async () => {
    const purchaseCaps = caps ? [caps.perOrder, caps.perWindow, caps.merchant] : null;
    if (purchaseCaps) await chrome.storage.local.set({ purchaseCaps });
    else await chrome.storage.local.remove(["purchaseCaps"]);
  });
}

export async function readLedger() {
  const s = await chrome.storage.local.get({ purchaseLedger: [] });
  return s.purchaseLedger;
}

export const PENDING_ORDER = "the outcome of this order still needs the operator to verify it in the panel";

function pendingAttempt(ledger, key) {
  return Array.isArray(ledger) && ledger.some((record) => record?.pending === true && record.key === key);
}

export function acknowledgeOrder(id, ts) {
  return serial(async () => {
    const ledger = await readLedger();
    if (!Array.isArray(ledger)) return { ok: false };
    const match = (entry) => entry?.pending === true && entry.key === id && entry.ts === ts;
    if (!ledger.some(match)) return { ok: false };
    const purchaseLedger = ledger.map((entry) => match(entry) ? { ...entry, pending: false } : entry);
    await chrome.storage.local.set({ purchaseLedger });
    return { ok: true };
  });
}

export function ledgerAdd(entry, expectedCaps) {
  return serial(async () => {
    const s = await chrome.storage.local.get({ purchaseLedger: [] });
    if (expectedCaps !== undefined) {
      const latest = await readCaps();
      if (!latest || JSON.stringify(latest) !== JSON.stringify(expectedCaps)) return false;
      if (entry.merchant !== latest.merchant || !Number.isInteger(entry.total) || entry.total < 1 ||
          entry.total > latest.perOrder ||
          !(spentInWindow(s.purchaseLedger, entry.ts) + entry.total <= latest.perWindow)) return false;
    }
    if (entry.key && pendingAttempt(s.purchaseLedger, entry.key)) return PENDING_ORDER;
    const purchaseLedger = withPurchase(s.purchaseLedger, entry, entry.ts);
    await chrome.storage.local.set({ purchaseLedger });
    return true;
  });
}

// For the panel: the caps and what the last 24 hours used.
export async function capsState(now) {
  const caps = await readCaps();
  const ledger = await readLedger();
  const spent = spentInWindow(ledger, now);
  const state = { caps, spent: Number.isFinite(spent) ? spent : null };
  if (!Array.isArray(ledger)) return state;
  const pending = ledger.filter((entry) => entry?.pending === true)
    .map(({ key, ts, merchant, total }) => ({ key, ts, merchant, total }));
  return pending.length ? { ...state, pending } : state;
}

// The gate every click passes (background.js handle()).
//   {}                              not about buying: the ordinary rules apply
//   { refuse, ownersHands? }        refused outright
//   { buy: { merchant, order, caps, spent } }   the final order button, within the caps
// inject: target.js inject(tabId, fn, args). element: describe() of the target.
export async function purchaseGate({ tab, element, inject, delegated = false, ticked = delegated }) {
  const reviewed = merchantOf(tab.url);
  const merchant = new URL(tab.url).hostname;
  const oc = orderControl({ cmd: "click", url: tab.url, element, delegated, generic: true });
  if (!element || element.isToggle) return {};
  const application = !oc.order && applicationControl(element);
  if (!oc.order && !application) {
    if (!reviewed && ticked) {
      if (harmlessOnPayment(element, tab.url)) return {};
    } else if ((element.isLink === true && (reviewed || !lastStep(element))) ||
        (reviewed && ticked && receiptControl(element))) return {};
  }

  const inspect = (cfg) => inject(tab.id, pageOrder, [cfg]).catch(() => null);
  if (application) {
    const strict = Object.values(MERCHANTS)[0].page;
    const page = await inspect({ ...strict, totalLabels: ANY_TOTAL, sumWord: SUM_WORD });
    if (!page?.ok) return { refuse: "the page could not be read" };
    if (!page.cardEntry && !page.totals.length && !page.sumShown && !page.payFrame) return {};
  } else if (!oc.order && !reviewed) {
    const last = lastStep(element);
    const strict = Object.values(MERCHANTS)[0].page;
    const page = await inspect({ ...strict, sumWord: SUM_WORD, ...(last ? { totalLabels: ANY_TOTAL } : {}) });
    if (!page?.ok) return { refuse: "the page could not be read" };
    if (!page.cardEntry && !page.totals.length && !page.orderButtons &&
        !(ticked && (page.sumShown || page.payFrame || (page.priceShown && closingStep(element)))) && !((last || ticked) && payingRoute(tab.url))) return {};
  } else if (!oc.order && reviewed) {
    const page = await inspect({ ...MERCHANTS[reviewed].page, sumWord: SUM_WORD });
    if (!page?.ok) return { refuse: "the page could not be read" };
    const review = page.totals.length > 0 || page.orderButtons !== 0 ||
      (ticked && page.sumShown === true && closingStep(element));
    return review ? { refuse: ON_REVIEW_PAGE } : {};
  }

  const caps = await readCaps();
  if (!caps) return { refuse: PURCHASE_CAPS_REQUIRED };
  if (merchant !== caps.merchant || (element.formAction && !samePurchaseSite(tab.url, element.formAction)) ||
      element.frameDestination || element.unknownFrameTarget) {
    return { refuse: "the store or payment destination is outside the purchase settings" };
  }
  if (oc.order && !oc.ok) return { refuse: oc.reason };
  const cfg = reviewed ? MERCHANTS[reviewed].page : genericOrderPage(element);
  if (!cfg || (!reviewed && (!element.submits || !element.formAction || element.formMethod !== "post" ||
      element.formTarget && !["_self", "_top"].includes(element.formTarget.toLowerCase())))) {
    return { refuse: "the final order and its destination could not be verified; ask the operator", ownersHands: true };
  }
  const page = await inspect(cfg);
  if (delegated && page?.cardEntry === true) {
    return { refuse: "card or bank details require the operator", ownersHands: true };
  }
  if (!reviewed && page?.orderButtons !== 1) {
    return { refuse: "the final order button could not be verified; ask the operator", ownersHands: true };
  }
  const ledger = await readLedger();
  const d = purchaseDecision({ merchant, page, caps, ledger, now: Date.now() });
  if (!d.ok) return d.ownersHands ? { refuse: d.reason, ownersHands: true } : { refuse: d.reason };
  const key = await orderAttemptKey(merchant, d.order);
  if (pendingAttempt(ledger, key)) return { refuse: PENDING_ORDER, ownersHands: true };
  return { buy: { merchant, order: d.order, caps: d.caps, spent: d.spent, key } };
}
