// Injected into a merchant's page with chrome.scripting.executeScript: reads
// what an order confirmation page shows, for the owner's yes/no question.
// Serialized on its own, so it must be fully self-contained.
// cfg: MERCHANTS[host].page from purchase.js. Reads text the page displays;
// reads no field value except a quantity box, and writes nothing.

export function pageOrder(cfg) {
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const clip = (t, n) => String(t == null ? "" : t).replace(/\s+/g, " ").trim().slice(0, n);
  // The first selector of the list that finds something visible.
  const first = (selectors, root) => {
    for (const s of selectors) {
      let found = [];
      try {
        found = [...root.querySelectorAll(s)].filter(shown);
      } catch (e) {
        found = [];
      }
      if (found.length) return found;
    }
    return [];
  };

  // Grand total: a short piece of text that is exactly "<label> <amount>".
  const totalRe = new RegExp(
    "^(?:" + cfg.totalLabels + ")\\s*[:：]?\\s*(?:[（(]税込[)）])?\\s*[:：]?\\s*(?:[￥¥]\\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)|([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\\s*円)$", "i");
  const pageText = (document.body?.innerText || "").normalize("NFKC");
  const recurring = /定期(?:便|購読|購入|支払|契約|配送)?|毎[月年週]|自動(?:更新|継続)|無料(?:体験|トライアル)|サブスク|subscription|recurring|free trial|auto[ -]?renew|per (?:month|year|week)|monthly|annually|\/(?:mo|yr)\b/i.test(pageText);
  const ambiguous = /送料.{0,12}(?:後で|未定|別途)|送料別|税別|税抜|(?:円|¥[\d,]+)\s*(?:から|〜|~)|(?:from|starting at)\s*¥?\s*\d|(?:shipping|tax)(?:es)?[ :]*(?:(?:is|will be|to be) )?(?:extra|excluded|calculated later|calculated at checkout|at checkout)|plus (?:tax|shipping)|[€£$₩]|(?:\b(?:USD|EUR|GBP|CNY|AUD|CAD|KRW|HKD|SGD|CHF)\b)|米ドル|ユーロ/i.test(pageText);
  const totals = [];
  for (const el of document.querySelectorAll("tr, li, div, p, span, td, dl")) {
    if ((el.textContent || "").length > 200 || !shown(el)) continue;
    const m = totalRe.exec(clip(el.innerText, 80).normalize("NFKC"));
    if (m) totals.push({ element: el, amount: Number((m[1] || m[2]).replace(/,/g, "")) });
  }

  // For the limits only: does the page show any sum to pay, in any currency?
  const sumRe = cfg.anySum && new RegExp("(?:^|\\s)(?:" + cfg.anySum + ")\\s*:?\\s*(?:\\([^)]{1,10}\\))?\\s*:?\\s*(?:(?:US)?[¥$€£₩]\\s*[0-9]|(?:JPY|USD|EUR|GBP|CNY|AUD|CAD|KRW|HKD|SGD|CHF)\\s*[0-9]|[0-9][0-9.,]*\\s*(?:円|ドル|ユーロ|JPY|USD|EUR|GBP|CNY|AUD|CAD|KRW|HKD|SGD|CHF))", "i");
  const sumShown = !!sumRe && [...document.querySelectorAll("tr, li, div, p, span, td, dl, section, strong, b, h1, h2, h3, h4")]
    .some((el) => (el.textContent || "").length <= 300 && shown(el) && sumRe.test(clip(el.innerText, 300).normalize("NFKC")));

  const items = [];
  for (const node of first(cfg.items, document).slice(0, 30)) {
    let box = null;
    for (const s of cfg.itemBox) {
      box = node.closest(s);
      if (box) break;
    }
    let qty = null;
    const q = box ? first(cfg.quantity, box)[0] : null;
    if (q) {
      const raw = q.tagName === "SELECT" ? (q.selectedOptions[0] ? q.selectedOptions[0].text : "")
        : q.tagName === "INPUT" ? q.value : q.innerText;
      const m = /^\D{0,12}(\d{1,3})\D{0,4}$/.exec(clip(raw, 30));
      if (m) qty = Number(m[1]);
    }
    items.push({ title: clip(node.innerText, 120), qty });
  }

  const where = first(cfg.address, document);
  const address = where.length === 1 ? clip(where[0].innerText, 200) : "";

  // A visible box for card or bank details: the owner's hands.
  const cardRe = new RegExp(cfg.cardIdent, "i");
  const cardEntry = [...document.querySelectorAll("input, select")].some((f) => {
    const t = (f.getAttribute("type") || "text").toLowerCase();
    if (["hidden", "submit", "button", "checkbox", "radio", "image", "reset"].includes(t) || !shown(f)) return false;
    if (/^cc-/.test((f.getAttribute("autocomplete") || "").toLowerCase())) return true;
    return cardRe.test([f.getAttribute("name"), f.id, f.getAttribute("placeholder"), f.getAttribute("aria-label")].join(" "));
  });

  const orderRe = cfg.generic ? null : new RegExp(cfg.orderExact, "i");
  const names = (b) => [
    b.innerText, b.getAttribute("aria-label"), b.value,
    (b.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => (id ? document.getElementById(id) : null))
      .filter(Boolean).map((n) => n.innerText).join(" "),
  ].map((t) => clip(t, 80));
  const orderButtons = [...document.querySelectorAll("button, input[type=submit], input[type=button], input[type=image]")]
    .filter((b) => shown(b) && names(b).some((n) => orderRe ? orderRe.test(n) : n.toLowerCase() === cfg.orderLabel.toLowerCase())).length;

  const amounts = totals.filter(({ element }) =>
    !totals.some((other) => other.element !== element && element.contains(other.element)))
    .map(({ amount }) => amount);
  return {
    ok: true, url: location.href, totals: cfg.generic ? amounts : [...new Set(amounts)],
    items, address, cardEntry, orderButtons, recurring, ambiguous, sumShown,
    generic: cfg.generic === true, addressAmbiguous: where.length > 1,
  };
}
