// Where the owner's spending caps and the record of placed orders live, and
// the reading of an order page.
//
// chrome.storage.local, keys `purchaseCaps` and `purchaseLedger`. An agent
// reaches this extension only through bridge commands (list, open, snapshot,
// wait, click, fill, reload-extension); none of them writes storage.
// writeCaps() is called from one place: the side-panel listener in
// background.js, behind isPanelSender. The ledger is written only when an
// order button is pressed after the owner's yes.

import { serial } from "./chat.js";
import {
  MERCHANTS, merchantOf, orderControl, purchaseDecision, cleanCaps, withPurchase, spentInWindow, ON_REVIEW_PAGE,
} from "./purchase.js";
import { pageOrder } from "./orderpage.js";

export async function readCaps() {
  const s = await chrome.storage.local.get({ purchaseCaps: null });
  const c = Array.isArray(s.purchaseCaps) ? s.purchaseCaps : [];
  return cleanCaps({ perOrder: c[0], perWindow: c[1] });
}

// caps: already cleaned (cleanCaps), or null to remove them (purchases refused).
export function writeCaps(caps) {
  return serial(async () => {
    const purchaseCaps = caps ? [caps.perOrder, caps.perWindow] : null;
    if (purchaseCaps) await chrome.storage.local.set({ purchaseCaps });
    else await chrome.storage.local.remove(["purchaseCaps"]);
  });
}

export async function readLedger() {
  const s = await chrome.storage.local.get({ purchaseLedger: [] });
  return s.purchaseLedger;
}

export function ledgerAdd(entry) {
  return serial(async () => {
    const s = await chrome.storage.local.get({ purchaseLedger: [] });
    const purchaseLedger = withPurchase(s.purchaseLedger, entry, entry.ts);
    await chrome.storage.local.set({ purchaseLedger });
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
export async function purchaseGate({ tab, element, inject }) {
  const merchant = merchantOf(tab.url);
  const oc = orderControl({ cmd: "click", url: tab.url, element });
  if (!merchant) return oc.order ? { refuse: oc.reason } : {};
  if (!oc.order && element && element.isLink === true) return {};
  const page = await inject(tab.id, pageOrder, [MERCHANTS[merchant].page]);
  if (!oc.order) {
    if (!page || page.ok !== true) return { refuse: "the page could not be read" };
    const review = (Array.isArray(page.totals) && page.totals.length > 0) || page.orderButtons !== 0;
    return review ? { refuse: ON_REVIEW_PAGE } : {};
  }
  if (!oc.ok) return { refuse: oc.reason };
  const d = purchaseDecision({ merchant, page, caps: await readCaps(), ledger: await readLedger(), now: Date.now() });
  if (!d.ok) return d.ownersHands ? { refuse: d.reason, ownersHands: true } : { refuse: d.reason };
  return { buy: { merchant, order: d.order, caps: d.caps, spent: d.spent } };
}
