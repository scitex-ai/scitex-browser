#!/usr/bin/env python3
"""The one script the driver runs inside a page.

It reads the page for ``snapshot`` and finds an element for ``click`` and
``fill``. It never reads ``document.cookie`` or storage, and it does not read
the value of a field the rules call secret: the rules (``_fields.FIELD_RULES``)
are passed in, so such a value never leaves the page.
"""

from __future__ import annotations

import json

from ._fields import FIELD_RULES, HIDDEN

__all__ = ["PAGE_JS", "expression"]

PAGE_JS = r"""
(op, arg, rules, hidden) => {
  const acRe = new RegExp(rules.autocomplete, "i");
  const idRe = new RegExp(rules.ident, "i");
  const FIELD = ["INPUT", "TEXTAREA", "SELECT"];
  const CAPTION = ["submit", "button", "reset"];
  const clean = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const labelOf = (el) => {
    let t = el.getAttribute("aria-label") || "";
    if (!t && el.labels && el.labels.length) t = el.labels[0].innerText;
    if (!t && el.tagName === "INPUT" && CAPTION.includes(el.type)) t = el.value;
    if (!t && el.tagName === "INPUT" && el.type === "image") t = el.alt;
    if (!t && !FIELD.includes(el.tagName)) t = el.innerText || el.title || "";
    return clean(t);
  };
  const selectorOf = (el) => {
    if (el.id && document.querySelectorAll("#" + CSS.escape(el.id)).length === 1) {
      return "#" + CSS.escape(el.id);
    }
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      let i = 1;
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        if (s.tagName === n.tagName) i++;
      }
      parts.unshift(n.tagName.toLowerCase() + ":nth-of-type(" + i + ")");
    }
    return "html > " + parts.join(" > ");
  };
  const describe = (el) => {
    const type = (el.getAttribute("type") || "").toLowerCase();
    const d = {
      sel: selectorOf(el), tag: el.tagName.toLowerCase(), type,
      role: el.getAttribute("role") || "", name: el.getAttribute("name") || "",
      id: el.id || "", autocomplete: el.getAttribute("autocomplete") || "",
      placeholder: el.getAttribute("placeholder") || "", label: labelOf(el),
    };
    if (el.tagName === "A") d.href = el.href;
    if (FIELD.includes(el.tagName) && !CAPTION.includes(type) && type !== "image") {
      const ident = [d.name, d.id, d.label, d.placeholder].join(" ");
      const secret = rules.types.includes(type) || acRe.test(d.autocomplete) || idRe.test(ident);
      if (type === "checkbox" || type === "radio") d.checked = el.checked;
      else d.value = secret ? hidden : String(el.value || "").slice(0, 200);
    }
    return d;
  };
  const CONTROLS = "a[href], button, input, select, textarea, [role=button], [role=link]";
  const find = (selector) => {
    let found;
    if (selector.startsWith("text=")) {
      const want = clean(selector.slice(5));
      const all = [...document.querySelectorAll(CONTROLS + ", label")].filter(visible);
      found = all.filter((el) => labelOf(el) === want);
      if (!found.length) found = all.filter((el) => labelOf(el).includes(want));
    } else {
      try {
        found = [...document.querySelectorAll(selector)].filter(visible);
      } catch (e) {
        return { ok: false, error: "selector not understood" };
      }
    }
    if (!found.length) return { ok: false, error: "no visible element matches" };
    return { ok: true, el: found[0], count: found.length };
  };

  if (op === "snapshot") {
    const els = [...document.querySelectorAll(CONTROLS)].filter(visible).slice(0, 300);
    return {
      ok: true, url: location.href, title: document.title,
      text: (document.body ? document.body.innerText : "").slice(0, 20000),
      elements: els.map(describe),
    };
  }
  const hit = find(String(arg || ""));
  if (!hit.ok) return hit;
  const el = hit.el;
  if (op === "resolve") {
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { ok: true, count: hit.count, el: describe(el), x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  if (op === "focus") {
    el.focus();
    if (typeof el.select === "function") el.select();
    return { ok: document.activeElement === el, error: "the field did not take focus" };
  }
  return { ok: false, error: "unknown operation" };
}
"""


def expression(op: str, arg: str = "") -> str:
    """The expression handed to ``Runtime.evaluate`` for one operation."""
    params = ", ".join(json.dumps(v) for v in (op, arg, FIELD_RULES, HIDDEN))
    return f"({PAGE_JS})({params})"
