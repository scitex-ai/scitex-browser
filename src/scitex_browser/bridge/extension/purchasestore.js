// Where the owner's spending caps and the record of placed orders live, and
// the reading of an order page.
//
// Only the side panel sets spending caps. The worker records each
// approved or delegated order attempt before pressing its button.

import { serial } from "./chat.js";
import {
  MERCHANTS, merchantOf, orderControl, purchaseDecision, cleanCaps, withPurchase, spentInWindow, ON_REVIEW_PAGE, PURCHASE_CAPS_REQUIRED, ANY_TOTAL, lastStep, payingRoute, harmlessOnPayment, closingStep, receiptControl, SUM_WORD,
} from "./purchase.js";
import { pageOrder } from "./orderpage.js";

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
    const purchaseLedger = withPurchase(s.purchaseLedger, entry, entry.ts);
    await chrome.storage.local.set({ purchaseLedger });
    return true;
  });
}

// For the panel: the caps and what the last 24 hours used.
export async function capsState(now) {
  const caps = await readCaps();
  const spent = spentInWindow(await readLedger(), now);
  return { caps, spent: Number.isFinite(spent) ? spent : null };
}

// The gate every click passes (background.js handle()).
//   {}                              not about buying: the ordinary rules apply
//   { refuse, ownersHands? }        refused outright
//   { buy: { merchant, order, caps, spent } }   the final order button, within the caps
// inject: target.js inject(tabId, fn, args). element: describe() of the target.
export async function purchaseGate({ tab, element, inject, delegated = false, ticked = delegated }) {
  const merchant = merchantOf(tab.url);
  const oc = orderControl({ cmd: "click", url: tab.url, element, delegated, ticked });
  const caps = oc.order ? await readCaps() : null;
  if (oc.order) {
    if (!caps) return { refuse: PURCHASE_CAPS_REQUIRED };
    if (!oc.ok) return { refuse: oc.reason };
    if (merchant !== caps.merchant || (element.formAction && merchantOf(element.formAction) !== merchant)) {
      return { refuse: "the store or payment destination is outside the purchase settings" };
    }
  }
  if (!merchant) {
    // A button with a neutral name (次へ, 確定, OK) can still place the order: the page tells.
    if (!element || element.isToggle) return {};
    const harmless = harmlessOnPayment(element, tab.url);
    if (ticked ? harmless : element.isLink === true && !lastStep(element)) return {};
    const last = lastStep(element);
    const reads = Object.values(MERCHANTS)[0].page;
    const page = await inject(tab.id, pageOrder, [{ ...reads, sumWord: SUM_WORD, ...(last ? { totalLabels: ANY_TOTAL } : {}) }]).catch(() => null);
    if (!page || page.ok !== true) return { refuse: "the page could not be read" };
    if (!page.cardEntry && !page.totals.length && !page.orderButtons &&
        !(ticked && (page.sumShown || page.payFrame || (page.priceShown && closingStep(element)))) && !((last || ticked) && payingRoute(tab.url))) return {};
    return { refuse: await readCaps() ? "the store or payment destination is outside the purchase settings" : PURCHASE_CAPS_REQUIRED };
  }
  if (!oc.order && element && (element.isLink === true || (ticked && receiptControl(element)))) return {};
  const reads = MERCHANTS[merchant].page;
  const page = await inject(tab.id, pageOrder, [oc.order ? reads : { ...reads, sumWord: SUM_WORD }]);
  if (!oc.order) {
    if (!page || page.ok !== true) return { refuse: "the page could not be read" };
    const review = (Array.isArray(page.totals) && page.totals.length > 0) || page.orderButtons !== 0 ||
      (ticked && page.sumShown === true && closingStep(element));
    return review ? { refuse: ON_REVIEW_PAGE } : {};
  }
  if (delegated && page?.cardEntry === true) {
    return { refuse: "card or bank details require the operator", ownersHands: true };
  }
  const d = purchaseDecision({ merchant, page, caps, ledger: await readLedger(), now: Date.now() });
  if (!d.ok) return d.ownersHands ? { refuse: d.reason, ownersHands: true } : { refuse: d.reason };
  return { buy: { merchant, order: d.order, caps: d.caps, spent: d.spent } };
}
