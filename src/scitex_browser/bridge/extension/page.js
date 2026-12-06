// Functions injected into agent-group pages with chrome.scripting.executeScript.
// Each one is serialized on its own, so each must be fully self-contained.

export function pageSnapshot(maxText, safeNames) {
  const safe = (el) => {
    const t = (el.getAttribute("type") || "text").toLowerCase();
    if (["password", "hidden", "file"].includes(t)) return false;
    return [el.getAttribute("name"), el.id].some((v) => v && (safeNames || []).includes(v));
  };
  const sensitive = (el) => {
    const t = (el.getAttribute("type") || "").toLowerCase();
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    const id = ((el.getAttribute("name") || "") + " " + (el.id || "")).toLowerCase();
    return t === "password" || /^cc-|password|username|one-time-code|webauthn/.test(ac) ||
      /passw|login|user.?(id|name)|card.?(no|num)|cardnumber|cvv|cvc|security.?code|secret|otp|passkey/.test(id);
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const clip = (s, n) => (s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const cssPath = (el) => {
    if (el.id && document.querySelectorAll("#" + CSS.escape(el.id)).length === 1) {
      return "#" + CSS.escape(el.id);
    }
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      if (e.id && document.querySelectorAll("#" + CSS.escape(e.id)).length === 1) {
        parts.unshift("#" + CSS.escape(e.id));
        break;
      }
      let i = 1;
      for (let s = e.previousElementSibling; s; s = s.previousElementSibling) {
        if (s.tagName === e.tagName) i++;
      }
      parts.unshift(e.tagName.toLowerCase() + ":nth-of-type(" + i + ")");
    }
    return parts.join(" > ");
  };
  const elements = [];
  const q = "a[href], button, input, select, textarea, [role=button], [role=link], [role=tab], [role=menuitem]";
  for (const el of document.querySelectorAll(q)) {
    if (!visible(el)) continue;
    const tag = el.tagName.toLowerCase();
    const o = { tag, sel: cssPath(el) };
    const type = el.getAttribute("type");
    if (type) o.type = type;
    const name = el.getAttribute("name");
    if (name) o.name = name;
    const text = clip(
      el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") ||
      el.getAttribute("alt") || el.getAttribute("placeholder"), 80);
    if (text) o.text = text;
    if (tag === "a") o.href = el.href.split("#")[0];
    if (tag === "input" || tag === "textarea" || tag === "select") {
      if (!safe(el) || sensitive(el)) o.value = "[HIDDEN]"; // only reviewed fields are readable
      else if (type === "checkbox" || type === "radio") o.checked = el.checked;
      else o.value = clip(el.value, 80);
    }
    if (el.disabled) o.disabled = true;
    elements.push(o);
    if (elements.length >= 400) break;
  }
  return {
    url: location.href,
    title: document.title,
    // Account and member numbers printed next to their label are masked.
    text: (document.body ? document.body.innerText : "").replace(/\n{3,}/g, "\n\n")
      .replace(/((?:ID|会員番号|お客様番号|顧客番号|契約者番号|アカウント番号|Account (?:No\.?|Number|ID)|Member (?:No\.?|ID)|Customer (?:No\.?|ID))\s*[:：]\s*)[A-Za-z0-9_-]{4,}/gi, "$1[HIDDEN]")
      .slice(0, maxText),
    elements,
  };
}

// action: "click" | "fill" | "exists" | "describe".  selector: CSS, or "text=Visible text".
export function pageAct(action, selector, value, safeNames) {
  const sensitiveWhy = (el) => {
    const t = (el.getAttribute("type") || "").toLowerCase();
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    const id = ((el.getAttribute("name") || "") + " " + (el.id || "")).toLowerCase();
    if (t === "password") return "password field";
    if (/^cc-|password|username|one-time-code|webauthn/.test(ac)) return "autocomplete=" + ac;
    if (/passw|login|user.?(id|name)|card.?(no|num)|cardnumber|cvv|cvc|security.?code|secret|otp|passkey/.test(id)) return "field " + id.trim();
    return "";
  };
  let matches;
  if (selector.startsWith("text=")) {
    const want = selector.slice(5).replace(/\s+/g, " ").trim();
    const q = "a, button, input[type=submit], input[type=button], [role=button], [role=link], [role=tab], [role=menuitem], label, summary";
    const all = [...document.querySelectorAll(q)].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const label = (el) => (el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    matches = all.filter((el) => label(el) === want);
    if (!matches.length) matches = all.filter((el) => label(el).includes(want));
  } else {
    try {
      matches = [...document.querySelectorAll(selector)];
    } catch (e) {
      return { ok: false, error: "bad selector: " + selector };
    }
  }
  if (action === "exists") return { ok: true, count: matches.length };
  if (!matches.length) return { ok: false, error: "no element matches " + selector };
  if (matches.length > 1) return { ok: false, error: matches.length + " elements match " + selector + "; use the `sel` from snapshot" };
  const el = matches[0];
  const fieldSafe = (e) => {
    const t = (e.getAttribute("type") || "text").toLowerCase();
    if (["password", "hidden", "file"].includes(t)) return false;
    return [e.getAttribute("name"), e.id].some((v) => v && (safeNames || []).includes(v));
  };
  if (action === "describe") {
    const clip = (t) => (t || "").replace(/\s+/g, " ").trim().slice(0, 80);
    const near = () => {
      const lab = el.closest("label") || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]'));
      if (lab) return clip(lab.innerText);
      const prev = el.previousElementSibling;
      return prev ? clip(prev.innerText) : "";
    };
    const isField = "value" in el && el.tagName !== "BUTTON" && !["submit", "button"].includes(el.type);
    const human = clip(el.innerText) || clip(el.getAttribute("aria-label")) || near() ||
      clip(el.getAttribute("placeholder")) || clip(el.getAttribute("title")) || (isField ? "" : clip(el.value));
    const kind = el.tagName === "A" ? "リンク" : isField ? "入力欄" : "ボタン";
    return {
      ok: true, label: kind + (human ? " 「" + human + "」" : ""),
      field: el.getAttribute("name") || el.id || "", href: el.tagName === "A" ? el.href.split("?")[0] : "",
      isField, safe: fieldSafe(el), sensitive: sensitiveWhy(el),
    };
  }
  if (action === "click") {
    el.scrollIntoView({ block: "center" });
    el.click();
    return { ok: true };
  }
  if (action === "fill") {
    const why = sensitiveWhy(el);
    if (why) return { ok: false, error: "refusing to write a credential/payment field (" + why + ")" };
    if (!fieldSafe(el)) return { ok: false, error: "field is not on the reviewed safe-field list" };
    if (!("value" in el)) return { ok: false, error: "element is not a form field" };
    el.focus();
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype
      : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value); // works with React-controlled inputs too
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  }
  return { ok: false, error: "unknown page action " + action };
}
