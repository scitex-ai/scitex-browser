// A small markdown reader for agent replies. parseMarkdown() is pure (text in,
// plain data out) and buildMarkdown() turns that data into DOM nodes with
// createElement and textContent only: no HTML string is ever built or
// inserted, so nothing an agent or a page writes can become markup.
//
// Supported: paragraphs, # headings, - and 1. lists, ``` code blocks,
// `inline code`, **bold**, [text](https://…) and bare https:// links.
// Links are https only; anything else stays plain text.

const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)|(https:\/\/[^\s<>"'`）」』】、。]+)/g;

export function parseInline(text) {
  const out = [];
  const s = String(text || "");
  let last = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index > last) out.push({ t: "text", text: s.slice(last, m.index) });
    if (m[1] != null) out.push({ t: "code", text: m[1] });
    else if (m[2] != null) out.push({ t: "b", text: m[2] });
    else if (m[3] != null) out.push({ t: "a", text: m[3], href: m[4] });
    else out.push({ t: "a", text: m[5], href: m[5] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: "text", text: s.slice(last) });
  return out;
}

export function parseMarkdown(text) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let para = [];
  const flush = () => {
    if (para.length) blocks.push({ t: "p", inl: parseInline(para.join("\n")) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flush();
      const body = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
      blocks.push({ t: "code", text: body.join("\n") });
      continue;
    }
    const h = /^(#{1,4})\s+(.+)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ t: "h", level: h[1].length, inl: parseInline(h[2]) });
      continue;
    }
    const li = /^\s*(?:([-*・])|(\d{1,3})[.)])\s+(.+)$/.exec(line);
    if (li) {
      flush();
      const kind = li[1] ? "ul" : "ol";
      const prev = blocks[blocks.length - 1];
      const list = prev && prev.t === kind && prev.open ? prev : { t: kind, items: [], open: true };
      if (list !== prev) blocks.push(list);
      list.items.push(parseInline(li[3]));
      continue;
    }
    for (const b of blocks) delete b.open;
    if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  for (const b of blocks) delete b.open;
  return blocks;
}

function inline(doc, parts) {
  const frag = doc.createDocumentFragment();
  for (const p of parts) {
    if (p.t === "code") {
      const e = doc.createElement("code");
      e.textContent = p.text;
      frag.append(e);
    } else if (p.t === "b") {
      const e = doc.createElement("strong");
      e.textContent = p.text;
      frag.append(e);
    } else if (p.t === "a" && /^https:\/\//.test(p.href)) {
      const e = doc.createElement("a");
      e.textContent = p.text;
      e.href = p.href;
      e.target = "_blank";
      e.rel = "noopener noreferrer";
      frag.append(e);
    } else {
      frag.append(doc.createTextNode(p.text));
    }
  }
  return frag;
}

export function buildMarkdown(doc, text) {
  const root = doc.createElement("div");
  root.className = "md";
  for (const b of parseMarkdown(text)) {
    if (b.t === "code") {
      const pre = doc.createElement("pre");
      const code = doc.createElement("code");
      code.textContent = b.text;
      pre.append(code);
      root.append(pre);
    } else if (b.t === "ul" || b.t === "ol") {
      const list = doc.createElement(b.t);
      for (const item of b.items) {
        const li = doc.createElement("li");
        li.append(inline(doc, item));
        list.append(li);
      }
      root.append(list);
    } else {
      const tag = b.t === "h" ? "h" + Math.min(6, b.level + 2) : "p";
      const e = doc.createElement(tag);
      e.append(inline(doc, b.inl));
      root.append(e);
    }
  }
  return root;
}
