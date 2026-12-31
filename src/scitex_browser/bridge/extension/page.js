// Functions injected into agent-group pages with chrome.scripting.executeScript.
// Each one is serialized on its own, so each must be fully self-contained.
// `rules` is FIELD_RULES from guard.js: which fields are secret.

export function pageSnapshot(maxText, rules) {
  // A field named like a user name is a credential where there is something to sign in to.
  // Only a frame-free document with no password inputs and a non-sign-in
  // address can treat a username as an ordinary field.
  const passwordInputs = document.querySelectorAll("input[type=password]").length;
  const hasFrames = window.length > 0 || document.querySelector("iframe, frame") !== null;
  const loginUrl = new RegExp(rules.loginHost, "i").test(location.hostname) || new RegExp(rules.loginPath, "i").test(location.pathname);
  const plainUser = (type, ident) => type === "text" && passwordInputs === 0 && !hasFrames && !loginUrl && new RegExp(rules.username, "i").test(ident) && !new RegExp(rules.identOther, "i").test(ident);
  const labelOf = (el) => {
    const lab = el.closest("label") || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]'));
    return lab ? (lab.innerText || "").replace(/\s+/g, " ").trim().slice(0, 80) : "";
  };
  const secret = (el) => {
    const t = (el.getAttribute("type") || "text").toLowerCase();
    if (rules.types.includes(t)) return true;
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    if (ac && new RegExp(rules.autocomplete, "i").test(ac)) return true;
    const own = [el.getAttribute("name"), el.id].map((v) => v || "").join(" ");
    const ident = new RegExp(rules.describes, "i").test(own) ? own : [own, labelOf(el), el.getAttribute("placeholder") || ""].join(" ");
    const seen = rules.dateTypes.includes(t) ? ident.replace(new RegExp(rules.dateNotSecret, "gi"), "") : ident;
    return new RegExp(rules.ident, "i").test(seen) && !plainUser(t, seen);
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
  // On a page that shows a password box no field value is returned at all.
  const onSignIn = [...document.querySelectorAll("input[type=password]")].some(visible);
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
      if (onSignIn) o.value = "[HIDDEN]";
      else if (secret(el)) o.value = "[HIDDEN]";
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
    signIn: onSignIn,
    // Account and member numbers printed next to their label are masked.
    text: (document.body ? document.body.innerText : "").replace(/\n{3,}/g, "\n\n")
      .replace(/((?:ID|会員番号|お客様番号|顧客番号|契約者番号|アカウント番号|Account (?:No\.?|Number|ID)|Member (?:No\.?|ID)|Customer (?:No\.?|ID))\s*[:：]\s*)[A-Za-z0-9_-]{4,}/gi, "$1[HIDDEN]")
      .replace(/\b(?:\d[ -]?){13,19}\b/g, "[HIDDEN]") // anything shaped like a card number
      .slice(0, maxText),
    elements,
  };
}

// action: "click" | "fill" | "exists" | "describe".  selector: CSS, or "text=Visible text".
export function pageAct(action, selector, value, rules) {
  // A field named like a user name is a credential where there is something to sign in to.
  // Only a frame-free document with no password inputs and a non-sign-in
  // address can treat a username as an ordinary field.
  const passwordInputs = document.querySelectorAll("input[type=password]").length;
  const hasFrames = window.length > 0 || document.querySelector("iframe, frame") !== null;
  const loginUrl = new RegExp(rules.loginHost, "i").test(location.hostname) || new RegExp(rules.loginPath, "i").test(location.pathname);
  const plainUser = (type, ident) => type === "text" && passwordInputs === 0 && !hasFrames && !loginUrl && new RegExp(rules.username, "i").test(ident) && !new RegExp(rules.identOther, "i").test(ident);
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const signIn = () => [...document.querySelectorAll("input[type=password]")].some(shown);
  const clip = (t) => (t || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const labelOf = (el) => {
    const lab = el.closest("label") || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]'));
    return lab ? clip(lab.innerText) : "";
  };
  const fieldInfo = (el) => ({
    type: (el.getAttribute("type") || "text").toLowerCase(),
    autocomplete: (el.getAttribute("autocomplete") || "").toLowerCase(),
    name: el.getAttribute("name") || "", id: el.id || "",
    label: labelOf(el), placeholder: el.getAttribute("placeholder") || "", passwordInputs, hasFrames, loginUrl,
  });
  const secretWhy = (el) => {
    const f = fieldInfo(el);
    if (rules.types.includes(f.type)) return f.type + " field";
    if (f.autocomplete && new RegExp(rules.autocomplete, "i").test(f.autocomplete)) return "autocomplete=" + f.autocomplete;
    const own = [f.name, f.id].join(" ");
    const ident = new RegExp(rules.describes, "i").test(own) ? own : [own, f.label, f.placeholder].join(" ");
    const seen = rules.dateTypes.includes(f.type) ? ident.replace(new RegExp(rules.dateNotSecret, "gi"), "") : ident;
    const m = new RegExp(rules.ident, "i").exec(seen);
    return m && !plainUser(f.type, seen) ? "field named like a secret (" + m[0] + ")" : "";
  };
  let matches;
  if (selector.startsWith("text=")) {
    const want = selector.slice(5).replace(/\s+/g, " ").trim();
    const q = "a, button, input[type=submit], input[type=button], [role=button], [role=link], [role=tab], [role=menuitem], label, summary";
    const all = [...document.querySelectorAll(q)].filter(shown);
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
  // The control that acts when this is clicked: the button or link around it.
  const el = matches[0].closest("button, a[href], input, select, textarea, [role=button]") || matches[0];
  const tag = el.tagName;
  const type = (el.getAttribute("type") || "").toLowerCase();
  const isField = (tag === "INPUT" && !["submit", "button", "image", "reset", "checkbox", "radio"].includes(type)) ||
    tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable === true;
  if (action === "describe") {
    const near = () => labelOf(el) || (el.previousElementSibling ? clip(el.previousElementSibling.innerText) : "");
    const human = clip(el.innerText) || clip(el.getAttribute("aria-label")) || near() ||
      clip(el.getAttribute("placeholder")) || clip(el.getAttribute("title")) || (isField ? "" : clip(el.value));
    const link = el.closest("a[href]");
    const href = link ? link.href : "";
    const isLink = !!link && /^https:/i.test(href) && !link.getAttribute("onclick") && !el.getAttribute("onclick");
    const form = el.closest("form");
    // Inside a dialog (ARIA dialog, aria-modal, or an open <dialog>): where a page
    // puts the last step of something that cannot be undone. Read by confirmReason().
    const inDialog = !!el.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]');
    const submits = !!form && !isField && !link &&
      ((tag === "BUTTON" && type !== "button" && type !== "reset") || (tag === "INPUT" && ["submit", "image"].includes(type)));
    // What pressing this control would send: the visible fields of its form
    // (or, without a form, of the nearest block that holds fields). Shown to
    // the owner in the yes/no question; a secret field's value never leaves the page.
    const formFields = [];
    const onSignIn = signIn();
    // Facts for signInPress() in guard.js: is this the page's own sign-in button?
    const passwords = [...document.querySelectorAll("input[type=password]")].filter(shown);
    const said = (b) => clip(b.innerText) || clip(b.getAttribute("aria-label")) || clip(b.value);
    const twins = [...document.querySelectorAll("button, input[type=submit], input[type=button], input[type=image], [role=button]")]
      .filter((b) => shown(b) && said(b) === human).length;
    let scope = form;
    for (let p = el.parentElement; !scope && p; p = p.parentElement) {
      if (p.querySelector("input, select, textarea")) scope = p;
    }
    if (scope && !isField && !isLink) {
      const long = (t) => {
        const v = String(t || "").replace(/\s+/g, " ").trim();
        return v.length > 300 ? v.slice(0, 300) + "…（全" + v.length + "文字）" : v;
      };
      for (const f of scope.querySelectorAll("input, select, textarea")) {
        const ft = (f.getAttribute("type") || "text").toLowerCase();
        if (["submit", "button", "image", "reset", "hidden", "file"].includes(ft) || !shown(f)) continue;
        if (ft === "radio" && !f.checked) continue;
        const why = secretWhy(f);
        const sel = f.tagName === "SELECT" && f.selectedOptions[0] ? f.selectedOptions[0].text : "";
        formFields.push({
          label: labelOf(f) || clip(f.getAttribute("aria-label")) || f.getAttribute("name") || f.id || "",
          value: why ? "[HIDDEN]" : onSignIn ? "[HIDDEN]" : ft === "checkbox" ? (f.checked ? "オン" : "オフ") : f.tagName === "SELECT" ? long(sel) : long(f.value),
          field: fieldInfo(f), secret: why,
        });
        if (formFields.length >= 40) break;
      }
    }
    return {
      ok: true, label: human, kind: isLink ? "link" : isField ? "field" : "button",
      href: isLink ? href.split("#")[0] : "", isLink, isField, submits,
      formMethod: submits ? (el.getAttribute("formmethod") || form.getAttribute("method") || "get").toLowerCase() : "",
      formAction: submits ? (el.formAction || form.action || "") : "",
      field: isField ? fieldInfo(el) : null, secret: isField ? secretWhy(el) : "", formFields,
      signIn: onSignIn, inDialog,
      control: tag === "BUTTON" ? "button" : tag === "INPUT" ? "input:" + (type || "text") : "other",
      hasForm: !!form, inPasswordForm: !!form && passwords.some((p) => p.form === form),
      formPasswords: form ? passwords.filter((p) => p.form === form).length : 0,
      pagePasswords: passwords.length, loosePasswords: passwords.filter((p) => !p.form).length, twins,
      // The name other elements give this control (aria-labelledby): read by orderControl() in purchase.js.
      named: clip((el.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => (id ? document.getElementById(id) : null))
        .filter(Boolean).map((n) => n.innerText).join(" ")),
    };
  }
  // The one exception on a sign-in page: pressing its own sign-in button. The
  // worker decides that this is that button (signInPress in guard.js) and asks
  // the owner every time; here it is still held to a real button, never a
  // field, never a link.
  if (action === "press") {
    const button = tag === "BUTTON" || (tag === "INPUT" && ["submit", "button", "image"].includes(type));
    if (!button || isField || el.closest("a[href]")) return { ok: false, error: "sign-in page: only its sign-in button can be pressed" };
    el.scrollIntoView({ block: "center" });
    el.click();
    return { ok: true };
  }
  // Signing in is the operator's: nothing on a page that shows a password box
  // is clicked or filled.
  if (signIn()) return { ok: false, error: "sign-in page: the operator signs in himself" };
  if (action === "click") {
    el.scrollIntoView({ block: "center" });
    el.click();
    return { ok: true };
  }
  if (action === "fill") {
    if (!isField || !("value" in el)) return { ok: false, error: "element is not a form field" };
    const why = secretWhy(el);
    if (why) return { ok: false, error: "refusing to write a credential, one-time-code or payment field (" + why + ")" };
    el.focus();
    const proto = tag === "TEXTAREA" ? HTMLTextAreaElement.prototype
      : tag === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value); // works with React-controlled inputs too
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  }
  return { ok: false, error: "unknown page action " + action };
}
