// Chromium serializes this function on its own for isolated-world injection.
export function pageAct(action, selector, value, rules, expectedUrl, holdKey, approvalScope) {
  function sensitiveField(field) {
    if (!field || typeof field !== "object") return "unknown field";
    const type = String(field.type || "text").toLowerCase();
    if (rules.types.includes(type)) return type + " field";
    if (field.wasPassword) return "password field";
    const ac = String(field.autocomplete || "").toLowerCase();
    const registrationId = type === "text" && field.loginUrl === false &&
      field.registrationUsername === true && /^(?:section-\S+\s+)?username$/.test(ac);
    if (ac && new RegExp(rules.autocomplete, "i").test(ac) && !registrationId) return "autocomplete=" + ac;
    if (field.loginContact === true) return "sign-in contact";
    const own = [field.name, field.id].map((v) => String(v || "")).join(" ");
    const ident = new RegExp(rules.describes, "i").test(own) ? own
      : [field.name, field.id, field.label, field.placeholder].map((v) => String(v || "")).join(" ");
    const seen = rules.dateTypes.includes(type) ? ident.replace(new RegExp(rules.dateNotSecret, "gi"), "") : ident;
    const match = new RegExp(rules.ident, "i").exec(seen);
    if (!match || (registrationId && !new RegExp(rules.identOther, "i").test(ident))) return "";
    const ordinaryUsername = type === "text" && field.passwordInputs === 0 &&
      field.hasFrames === false && field.loginUrl === false &&
      new RegExp(rules.username, "i").test(seen) && !new RegExp(rules.identOther, "i").test(seen);
    return ordinaryUsername ? "" : "field named like a secret (" + match[0] + ")";
  }

  if (action === "classify") return sensitiveField(selector);
  const samePage = () => expectedUrl === undefined || location.href === expectedUrl;
  if (!samePage()) return { ok: false, error: "the page changed before the action" };

  // Kept only in the extension's isolated world for this document.
  const history = globalThis.bridgePasswordHistory ??= {
    nodes: new WeakSet(), ids: new Set(), names: new Set(), values: new Set(),
    roots: new WeakSet(), observer: null, typed: new Map(), erasing: new WeakSet(),
  };
  const remember = (el, edited = false) => {
    history.nodes.add(el);
    if (el.id) history.ids.add(el.id);
    if (el.name) history.names.add(el.name);
    const last = history.typed.get(el) || "";
    const value = edited ? el.value : el.value || last;
    if (value !== last) {
      // Remember what was there before the first deletion, not each shorter prefix.
      if (last && !value.startsWith(last) && !history.erasing.has(el)) history.values.add(last);
      if (last.startsWith(value)) history.erasing.add(el);
      else history.erasing.delete(el);
    }
    if (el.isConnected && value) history.typed.set(el, value);
    else {
      if (value) history.values.add(value);
      history.typed.delete(el);
    }
  };
  const observe = (records) => {
    for (const record of records) {
      // A box taken out of the page still holds what was typed into it.
      for (const node of record.removedNodes) {
        const boxes = node instanceof Element ? [node, ...node.querySelectorAll("input")] : [];
        for (const box of boxes) {
          if (box instanceof HTMLInputElement && (box.type === "password" || history.nodes.has(box))) remember(box);
        }
      }
      const el = record.target;
      if (el instanceof HTMLInputElement && (el.type === "password" ||
          record.oldValue?.toLowerCase() === "password")) remember(el);
    }
  };
  history.observer ??= new MutationObserver(observe);
  // The page may take a box away before the next look: keep what was typed last.
  const typed = (event) => {
    const el = event.composedPath()[0];
    if (el instanceof HTMLInputElement && (el.type === "password" || history.nodes.has(el))) {
      remember(el, true);
    }
  };
  const passwordValues = () => new Set([...history.values, ...history.typed.values()]);
  const seenPassword = (el) => history.nodes.has(el) ||
    (el instanceof HTMLInputElement && (
      (el.id && history.ids.has(el.id)) || (el.name && history.names.has(el.name)) ||
      (el.value && passwordValues().has(el.value))
    ));
  function loginContext() {
    const passwords = [];
    let embedded = 0;
    const inputs = [];
    observe(history.observer.takeRecords());
    for (const el of history.typed.keys()) if (!el.isConnected) remember(el);
    const dom = globalThis.chrome?.dom;
    const canInspectClosedRoots = typeof dom?.openOrClosedShadowRoot === "function";
    let complete = canInspectClosedRoots;
    let childCount;
    try {
      // Only the native getter can confirm an empty child-frame list.
      const getter = Object.getOwnPropertyDescriptor(window, "length")?.get;
      if (getter && Function.prototype.toString.call(getter) === "function get length() { [native code] }") {
        childCount = Reflect.apply(getter, window, []);
      }
    } catch {
      // An unavailable frame count leaves the exception disabled.
    }
    try {
      const roots = [document];
      while (roots.length) {
        const root = roots.pop();
        if (!history.roots.has(root)) {
          history.observer.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ["type"] });
          root.addEventListener("input", typed, true);
          history.roots.add(root);
        }
        for (const el of root.querySelectorAll("*")) {
          if (el instanceof HTMLInputElement) {
            if (el.type === "password" || history.nodes.has(el)) remember(el);
            inputs.push(el);
          }
          if (el.matches("iframe, frame, object, embed")) embedded++;
          // The extension API also sees closed roots on ordinary HTML elements.
          const open = el.shadowRoot;
          if (!open && el.localName.includes("-")) complete = false;
          const shadow = open ?? (canInspectClosedRoots && el instanceof HTMLElement
            ? dom.openOrClosedShadowRoot(el) : null);
          if (shadow instanceof ShadowRoot) roots.push(shadow);
          else if (shadow !== null) complete = false;
        }
      }
    } catch {
      complete = false;
    }
    for (const el of inputs) if (seenPassword(el)) passwords.push(el);
    return {
      passwords,
      passwordInputs: complete ? passwords.length : null,
      hasFrames: embedded > 0 ? true : complete && childCount === 0 ? false : null,
      loginUrl: new RegExp(rules.loginHost, "i").test(location.hostname) ||
        new RegExp(rules.loginPath, "i").test(location.pathname),
    };
  }

  let context;
  const pageContext = () => context ??= loginContext();
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const visibility = getComputedStyle(el).visibility;
    return r.width > 0 && r.height > 0 && visibility !== "hidden" && visibility !== "collapse";
  };
  const signIn = () => pageContext().passwords.some(shown);
  const clip = (t) => (t || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const labelOf = (el) => {
    const lab = el.closest("label") || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]'));
    return lab ? clip(maskText(lab.innerText)) : "";
  };
  const maskText = (text) => {
    let masked = String(text ?? "");
    const values = [...passwordValues()].sort((a, b) => b.length - a.length);
    for (const secret of values) {
      if ([...secret].length >= 4) {
        masked = masked.split(secret).join("[HIDDEN]");
      } else {
        // Short secrets are only masked when displayed as a whole value.
        const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const valueLine = new RegExp("^(\\s*(?:(?:password|パスワード)\\s*[:：]\\s*)?)" +
          escaped + "(?=\\s*$)", "gim");
        masked = masked.replace(valueLine, "$1[HIDDEN]");
      }
    }
    return masked;
  };
  const maskLink = (href) => {
    if (!URL.canParse(href)) return maskText(href);
    const url = new URL(href);
    const decode = (part) => part.replace(/(?:%[\da-f]{2})+/gi, (escapes) => {
      try { return decodeURIComponent(escapes); } catch { return escapes; }
    });
    const path = decode(url.pathname);
    const parts = [
      ...url.pathname.split("/").map(decode),
      ...[...url.searchParams].flat(),
      decode(url.username), decode(url.password),
    ];
    for (const secret of passwordValues()) {
      const short = [...secret].length < 4;
      if (!short && path.includes(secret)) return "[HIDDEN]";
      if (parts.some((part) => short ? part === secret : part.includes(secret))) return "[HIDDEN]";
    }
    return maskText(href);
  };
  const registrationUsername = (el, facts) => {
    if (facts.loginUrl || !el.form || facts.passwordInputs == null) return false;
    const passwords = facts.passwords.filter((input) => input.form === el.form);
    if (!passwords.length || passwords.some((input) => input.autocomplete.toLowerCase().split(/\s+/).includes("current-password"))) {
      return false;
    }
    const newPassword = passwords.every((input) => input.autocomplete.toLowerCase().split(/\s+/).includes("new-password"));
    const registrationPath = new RegExp(rules.registrationPath, "i");
    let action;
    try { action = new URL(el.form.action); } catch { return false; }
    if (new RegExp(rules.loginPath, "i").test(action.pathname) ||
        new RegExp(rules.loginHost, "i").test(action.hostname)) return false;
    return action.origin === location.origin &&
      (registrationPath.test(location.pathname) || registrationPath.test(action.pathname)) &&
      (newPassword || passwords.length >= 2);
  };
  const fieldInfo = (el, facts = pageContext()) => ({
    type: (el.getAttribute("type") || "text").toLowerCase(),
    wasPassword: seenPassword(el),
    autocomplete: (el.getAttribute("autocomplete") || "").toLowerCase(),
    registrationUsername: registrationUsername(el, facts),
    loginContact: facts.loginUrl && el.tagName === "INPUT" && ["email", "tel"].includes(el.type) &&
      facts.passwords.some((password) => password.form === el.form),
    name: el.getAttribute("name") || "", id: el.id || "",
    label: labelOf(el), placeholder: el.getAttribute("placeholder") || "", passwordInputs: facts.passwordInputs, hasFrames: facts.hasFrames, loginUrl: facts.loginUrl,
  });
  const secretWhy = (el, facts) => sensitiveField(fieldInfo(el, facts));

  if (action === "capture-start") {
    if (globalThis.bridgeCapture || typeof chrome.dom?.openOrClosedShadowRoot !== "function") return false;
    globalThis.bridgeCapture = { x: scrollX, y: scrollY, styles: new Map(), covers: [] };
    return true;
  }
  if (action === "capture-scroll") {
    if (!globalThis.bridgeCapture) return null;
    window.scrollTo({ top: value, left: 0, behavior: "instant" });
    return new Promise((resolve) => setTimeout(() => resolve({
      top: scrollY, viewport: innerHeight,
      height: document.documentElement.scrollHeight, viewportWidth: innerWidth,
    }), 100));
  }
  if (["capture-mask", "capture-verify", "capture-finish"].includes(action)) {
    const capture = globalThis.bridgeCapture;
    if (!capture) return false;
    if (action === "capture-verify") {
      const stable = capture.observer && !capture.changed && capture.observer.takeRecords().length === 0;
      capture.observer?.disconnect();
      return !!stable;
    }
    capture.observer?.disconnect();
    for (const cover of capture.covers) cover.remove();
    capture.covers = [];
    if (action === "capture-finish") {
      for (const [el, [opacity, priority]] of capture.styles) {
        if (opacity) el.style.setProperty("opacity", opacity, priority);
        else el.style.removeProperty("opacity");
      }
      window.scrollTo({ top: capture.y, left: capture.x, behavior: "instant" });
      delete globalThis.bridgeCapture;
      return true;
    }
    loginContext();
    const hide = (el) => {
      if (!el?.style) return;
      if (!capture.styles.has(el)) {
        capture.styles.set(el, [el.style.getPropertyValue("opacity"), el.style.getPropertyPriority("opacity")]);
      }
      const rect = el.getBoundingClientRect();
      el.style.setProperty("opacity", "0", "important");
      if (rect.width > 0 && rect.height > 0) {
        const cover = document.createElement("div");
        const styles = {
          position: "absolute", top: rect.top + scrollY + "px", left: rect.left + scrollX + "px",
          width: rect.width + "px", height: rect.height + "px", background: "black",
          "z-index": "2147483647", "pointer-events": "none",
        };
        for (const [property, value] of Object.entries(styles)) cover.style.setProperty(property, value, "important");
        document.documentElement.append(cover);
        capture.covers.push(cover);
      }
    };
    const roots = [document];
    for (const root of roots) {
      for (const el of root.querySelectorAll("*")) {
        const shadow = el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null;
        if (shadow) roots.push(shadow);
        if (el.matches("input, textarea, select, [contenteditable], iframe, frame, object, embed, canvas, video") ||
            el.localName.includes("bitwarden")) hide(el);
      }
      const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        if (maskText(node.data) !== node.data) hide(node.parentElement);
      }
    }
    if (![...capture.styles.keys()].every((el) => !el.isConnected || getComputedStyle(el).opacity === "0")) return false;
    capture.changed = false;
    capture.observer = new MutationObserver(() => { capture.changed = true; });
    for (const root of roots) {
      capture.observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    }
    return new Promise((resolve) => {
      const deadline = setTimeout(() => resolve(false), 3000);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        clearTimeout(deadline);
        resolve(!capture.changed && capture.observer.takeRecords().length === 0);
      }));
    });
  }

  if (action === "history-entry" || action === "history-back") {
    const entry = window.navigation?.currentEntry;
    const previous = window.navigation?.entries().find((item) => item.index === entry?.index - 1);
    const mark = { key: entry?.key || "", length: window.history.length, previous: previous?.url || "" };
    if (action === "history-entry") return mark;
    if (!mark.key || mark.key !== value?.key || mark.length !== value.length || mark.previous !== value.previous) return false;
    // The toolbar Back can skip entries without user interaction.
    window.history.back();
    return true;
  }
  if (action === "scroll") {
    if (value === "top" || value === "bottom") {
      window.scrollTo(0, value === "top" ? 0 : document.documentElement.scrollHeight);
    } else if (Number.isFinite(value) && Math.abs(value) <= 10000) {
      window.scrollBy(0, value);
    } else return { ok: false, error: "scroll expects top, bottom, or a pixel offset between -10000 and 10000" };
    return { ok: true, scrollY: window.scrollY };
  }
  if (action === "key") {
    const deltas = { ArrowUp: -40, ArrowDown: 40, PageUp: -innerHeight, PageDown: innerHeight };
    const target = document.activeElement || document.body;
    if (value === "Enter" && (target !== document.body && secretWhy(target) || pageContext().passwords.length)) {
      return { ok: false, error: "the operator handles Enter on pages with sign-in or secret fields" };
    }
    // A button or link goes through click, which knows what it does and what it may cost.
    const typing = target.isContentEditable || target.matches("textarea, select") ||
      (target.matches("input") && !["button", "submit", "image", "reset", "checkbox", "radio", "file", "color", "range"].includes(target.type));
    if (value === "Enter" && target !== document.body && !typing) {
      return { ok: false, error: "use click for this control; Enter is for a text field" };
    }
    if (!Object.hasOwn(deltas, value) && !["Enter", "Escape", "Tab", "ArrowLeft", "ArrowRight", "Home", "End"].includes(value)) {
      return { ok: false, error: "use a supported page navigation key, or fill for text" };
    }
    const allowed = target.dispatchEvent(new KeyboardEvent("keydown", {
      key: value, bubbles: true, composed: true, cancelable: true,
    }));
    if (allowed && Object.hasOwn(deltas, value)) window.scrollBy(0, deltas[value]);
    if (allowed && value === "Tab") {
      const candidates = [...document.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")]
        .filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && shown(el) && !secretWhy(el));
      const next = candidates[(candidates.indexOf(target) + 1) % candidates.length];
      next?.focus();
    }
    if (allowed && value === "ArrowLeft") window.scrollBy(-40, 0);
    if (allowed && value === "ArrowRight") window.scrollBy(40, 0);
    if (allowed && value === "Home") window.scrollTo(0, 0);
    if (allowed && value === "End") window.scrollTo(0, document.documentElement.scrollHeight);
    target.dispatchEvent(new KeyboardEvent("keyup", { key: value, bubbles: true, composed: true }));
    return { ok: true };
  }
  if (action === "hover" || action === "upload") {
    const elements = document.querySelectorAll(selector);
    if (elements.length !== 1 || !shown(elements[0])) return { ok: false, error: "choose one visible element" };
    const el = elements[0];
    if (action === "hover") {
      el.dispatchEvent(new PointerEvent("pointerover", { pointerType: "mouse", bubbles: true, composed: true }));
      el.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
      el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, composed: true }));
      el.dispatchEvent(new MouseEvent("mouseenter"));
      return { ok: true };
    }
    if (!(el instanceof HTMLInputElement) || el.type !== "file" || el.disabled || !el.form) {
      return { ok: false, error: "choose an enabled file input in a form" };
    }
    const to = new URL(el.form.action, location.href);
    if (to.origin !== location.origin || !value?.selectedSites?.includes(to.hostname) || signIn() ||
        !/^[^/\\]{1,120}$/.test(value.name || "") || typeof value.data !== "string" || value.data.length > 2_800_000) {
      return { ok: false, error: "file selection needs a safe file and a delegated same-origin form" };
    }
    const bytes = Uint8Array.from(atob(value.data), (byte) => byte.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], value.name, { type: value.type }));
    el.files = transfer.files;
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: el.files?.length === 1 };
  }

  if (action === "snapshot") {
    const visible = (el) => {
      const style = getComputedStyle(el);
      return shown(el) && style.visibility !== "hidden" && style.display !== "none";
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
    const visiblePasswords = pageContext().passwords.filter(visible).length;
    const passwordForm = visiblePasswords > 0;
    const elements = [];
    const q = "a[*|href], button, input, select, textarea, [role=button], [role=link], [role=tab], [role=menuitem]";
    for (const el of document.querySelectorAll(q)) {
      if (!visible(el)) continue;
      const tag = el.tagName.toLowerCase();
      const o = { tag, sel: cssPath(el) };
      const type = el.getAttribute("type");
      if (type) o.type = type;
      const name = el.getAttribute("name");
      if (name) o.name = maskText(name);
      const text = clip(
        maskText(el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") ||
          el.getAttribute("alt") || el.getAttribute("placeholder") ||
          (el instanceof SVGElement ? el.textContent : "")), 80);
      if (text) o.text = text;
      if (tag === "a") {
        const href = typeof el.href === "string" ? el.href : el.href?.baseVal;
        o.href = href && URL.canParse(href, el.baseURI)
          ? maskLink(new URL(href, el.baseURI).href.split("#")[0]) : "";
      }
      if (tag === "input" || tag === "textarea" || tag === "select") {
        if (passwordForm) o.value = "[HIDDEN]";
        else if (secretWhy(el)) o.value = "[HIDDEN]";
        else if (type === "checkbox" || type === "radio") o.checked = el.checked;
        else o.value = clip(maskText(el.value), 80);
      }
      if (el.disabled) o.disabled = true;
      elements.push(o);
      if (elements.length >= 400) break;
    }
    return {
      url: location.href,
      title: maskText(document.title),
      signIn: visiblePasswords === 1, passwordForm,
      // Account and member numbers printed next to their label are masked.
      text: maskText(document.body?.innerText).replace(/\n{3,}/g, "\n\n")
        .replace(/((?:ID|会員番号|お客様番号|顧客番号|契約者番号|アカウント番号|Account (?:No\.?|Number|ID)|Member (?:No\.?|ID)|Customer (?:No\.?|ID))\s*[:：]\s*)[A-Za-z0-9_-]{4,}/gi, "$1[HIDDEN]")
        .replace(/\b(?:\d[ -]?){13,19}\b/g, "[HIDDEN]") // anything shaped like a card number
        .slice(0, value),
      elements,
    };
  }

  if (action === "print") {
    if (location.href !== selector || signIn()) return { ok: false, error: "cannot print this page" };
    setTimeout(() => { if (location.href === selector) window.print(); }, 0);
    return { ok: true };
  }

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
  const labelled = matches[0].closest("label")?.control;
  const labelledToggle = labelled?.matches('input[type="checkbox"], input[type="radio"]') ? labelled : null;
  const el = matches[0].closest("button, a[href], input, select, textarea, [role=button]") || labelledToggle || matches[0];
  const tag = el.tagName;
  const type = (el.getAttribute("type") || "").toLowerCase();
  const isField = (tag === "INPUT" && !["submit", "button", "image", "reset", "checkbox", "radio"].includes(type)) ||
    tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable === true;
  const isToggle = tag === "INPUT" && ["checkbox", "radio"].includes(type);
  const inputControl = isField || isToggle;
  const nativeSubmit = (tag === "BUTTON" && el.type === "submit") ||
    (tag === "INPUT" && ["submit", "image"].includes(type));
  const fieldChanged = { ok: false, error: "the page did not retain the requested value" };
  const tellPage = async (change, readBack) => {
    const needsHold = pageContext().passwords.length > 0;
    if (needsHold && (!holdKey || document.dispatchEvent(new Event(holdKey, { cancelable: true })))) {
      return { ok: false, error: "could not hold form submissions; retry the edit" };
    }
    let blocked = false;
    const hold = (event) => {
      blocked = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    if (needsHold) window.addEventListener("submit", hold, true);
    try {
      const failure = change();
      loginContext();
      await new Promise((resolve) => setTimeout(resolve, 180));
      loginContext();
      await new Promise((resolve) => setTimeout(resolve, 320));
      const current = loginContext();
      if (blocked) return { ok: false, blocked: true };
      return failure || { ...readBack(current), held: needsHold };
    } finally {
      window.removeEventListener("submit", hold, true);
    }
  };
  const destination = () => {
    const link = el.closest("a[href]");
    const form = el.form || el.closest("form");
    const submits = !!form && nativeSubmit;
    const chosen = (submits ? el.getAttribute("formtarget") || form.target : link?.target) ||
      document.querySelector("base[target]")?.target || "";
    const frame = chosen && [...document.querySelectorAll("iframe[name], frame[name]")]
      .find((item) => item.name === chosen);
    let frameDestination = "";
    let unknownFrameTarget = false;
    if (frame) {
      try { frameDestination = frame.contentWindow?.location.href || ""; }
      catch { unknownFrameTarget = true; }
    }
    return {
      href: typeof link?.href === "string" ? link.href : "",
      formAction: submits ? (el.hasAttribute("formaction") ? el.formAction : form.action || location.href) : "",
      frameDestination, unknownFrameTarget, formTarget: submits ? chosen : "",
    };
  };
  if (approvalScope) {
    const current = destination();
    if (!Object.keys(current).every((key) => current[key] === approvalScope[key])) {
      return { ok: false, error: "the action destination changed" };
    }
  }
  if (action === "describe") {
    const near = () => labelOf(el) || (el.previousElementSibling ? clip(el.previousElementSibling.innerText) : "");
    const human = clip(el.innerText) || clip(el.getAttribute("aria-label")) || clip(el.querySelector("img[alt]")?.getAttribute("alt")) || near() ||
      clip(el.getAttribute("placeholder")) || clip(el.getAttribute("title")) || (inputControl ? "" : clip(el.value));
    const link = el.closest("a[href]");
    const href = link ? link.href : "";
    const isLink = !!link && /^https:/i.test(href) && !link.getAttribute("onclick") && !el.getAttribute("onclick");
    const form = el.form || el.closest("form");
    // Inside a dialog (ARIA dialog, aria-modal, or an open <dialog>): where a page
    // puts the last step of something that cannot be undone. Read by confirmReason().
    const inDialog = !!el.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]');
    const submits = !!form && nativeSubmit;
    // What pressing this control would send: the visible fields of its form
    // (or, without a form, of the nearest block that holds fields). Shown to
    // the owner in the yes/no question; a secret field's value never leaves the page.
    const formFields = [];
    const onSignIn = signIn();
    // Facts for signInPress() in guard.js: is this the page's own sign-in button?
    const passwords = pageContext().passwords.filter(shown);
    const topPasswords = passwords.filter((input) => input.getRootNode() === document);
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
          label: labelOf(f) || clip(maskText(f.getAttribute("aria-label") || f.getAttribute("name") || f.id)),
          value: why || onSignIn ? "[HIDDEN]" : ft === "checkbox" ? (f.checked ? "オン" : "オフ") : long(maskText(f.tagName === "SELECT" ? sel : f.value)),
          field: fieldInfo(f), secret: why,
        });
        if (formFields.length >= 40) break;
      }
    }
    return {
      ok: true, label: maskText(human), hasPassword: pageContext().passwords.length > 0, kind: isLink ? "link" : isField ? "field" : "button",
      ...destination(), isLink, isField, submits,
      formMethod: submits ? (el.getAttribute("formmethod") || form.getAttribute("method") || "get").toLowerCase() : "",
      field: inputControl ? fieldInfo(el) : null, secret: inputControl ? secretWhy(el) : "", formFields,
      signIn: onSignIn, inDialog, isToggle,
      control: tag === "BUTTON" ? "button" : tag === "INPUT" ? "input:" + (type || "text") : "other",
      hasForm: !!form, inPasswordForm: !!form && topPasswords.some((p) => p.form === form),
      formPasswords: form ? topPasswords.filter((p) => p.form === form).length : 0,
      pagePasswords: passwords.length, loosePasswords: topPasswords.filter((p) => !p.form).length, twins,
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
    if (approvalScope && (signIn() || pageContext().loginUrl ||
        (nativeSubmit && el.form && pageContext().passwords.some((field) => field.form === el.form)))) {
      return { ok: false, error: "the operator must press the submit button on a password form" };
    }
    el.scrollIntoView({ block: "center" });
    el.click();
    loginContext();
    return { ok: true };
  }
  if (action === "toggle") {
    if (!isToggle || el.matches(":disabled")) return { ok: false, error: "refusing to change this choice field" };
    const wanted = type === "radio" || !el.checked;
    return tellPage(() => { el.click(); }, () =>
      el.isConnected && samePage() && el.type === type && el.checked === wanted ? { ok: true } : fieldChanged);
  }
  if (action === "click") {
    if (signIn() || pageContext().loginUrl) {
      return { ok: false, error: "sign-in page: this control needs the operator" };
    }
    if (nativeSubmit && el.form && pageContext().passwords.some((field) => field.form === el.form)) {
      return { ok: false, error: "the operator must press the submit button on a password form" };
    }
    el.scrollIntoView({ block: "center" });
    // Some menu buttons open on pointerdown and never handle a click.
    const menu = el.getAttribute("aria-haspopup");
    if ((menu === "menu" || menu === "true") && el.getAttribute("aria-expanded") === "false" && !el.closest("a[href]")) {
      const click = el.dispatchEvent(new PointerEvent("pointerdown", {
        bubbles: true, cancelable: true, composed: true,
        pointerType: "mouse", isPrimary: true, button: 0, buttons: 1,
      }));
      if (!click || el.getAttribute("aria-expanded") === "true") {
        loginContext();
        return { ok: true };
      }
    }
    el.click();
    loginContext();
    return { ok: true };
  }
  if (action === "fill") {
    if (!isField || !("value" in el)) return { ok: false, error: "element is not a form field" };
    function refuse(why) {
      return { ok: false, error: "refusing to write a credential, one-time-code or payment field (" + why + ")" };
    }
    const why = secretWhy(el);
    if (why) return refuse(why);
    if (el.matches(":disabled") || el.readOnly) return { ok: false, error: "this field cannot be edited" };
    if (!["INPUT", "TEXTAREA", "SELECT"].includes(tag)) {
      return { ok: false, error: "this field type cannot be edited" };
    }
    const isSelect = tag === "SELECT";
    let expected = value;
    return tellPage(() => {
      el.focus();
      // Focus handlers can synchronously change the form before the write.
      const current = loginContext();
      const afterFocus = secretWhy(el, current);
      if (afterFocus) return refuse(afterFocus);
      if (!pageContext().passwords.length && current.passwords.length) {
        return { ok: false, error: "a password field appeared; retry the edit" };
      }
      if (!el.isConnected || !samePage() || (el.getAttribute("type") || "").toLowerCase() !== type) {
        return { ok: false, error: "the field or page changed before input" };
      }
      if (el.matches(":disabled") || el.readOnly) return fieldChanged;
      if (isSelect) {
        const options = [...el.options];
        const normal = (text) => text.replace(/\s+/g, " ").trim();
        const exact = options.filter((option) => option.value === value);
        const matches = exact.length ? exact : options.filter((option) => normal(option.label) === normal(value));
        if (matches.length !== 1 || matches[0].matches(":disabled")) {
          return { ok: false, error: "choose one enabled option by its value or label" };
        }
        expected = matches[0].value;
        el.selectedIndex = matches[0].index;
      } else {
        const proto = tag === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
      }
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      const afterInput = secretWhy(el, loginContext());
      if (afterInput) return refuse(afterInput);
      if (el.isConnected && samePage()) el.dispatchEvent(new Event("change", { bubbles: true }));
    }, (current) => {
      if (!el.isConnected || !samePage()) return fieldChanged;
      const why = secretWhy(el, current);
      if (why) return refuse(why);
      if (el.value === expected && (!isSelect || el.selectedIndex >= 0)) return { ok: true };
      const normalize = (text) => text.normalize("NFKC").replace(/[\s\p{Dash_Punctuation}]/gu, "");
      if (!isSelect && el.value && normalize(el.value) === normalize(expected)) {
        return { ok: true, note: "the page reformatted the entered value" };
      }
      return fieldChanged;
    });
  }
  return { ok: false, error: "unknown page action " + action };
}
