// How an agent's chat line is laid out in the side panel: plain text, and
// fenced code (``` ... ```) shown monospace with a copy button. Pure function,
// no DOM: panel.js turns the parts into elements with textContent only, so no
// markup from an agent (or a page) is ever interpreted.

const FENCE = /^\s*```[\w-]*\s*$/;

// text -> [{ code: false, text }, { code: true, text }, ...]
// An unclosed fence runs to the end of the message (still shown as code).
export function textBlocks(text) {
  const parts = [];
  let code = false;
  let buf = [];
  const flush = () => {
    const t = buf.join("\n");
    if (code ? buf.length : t.trim()) parts.push({ code, text: code ? t : t.replace(/^\n+|\n+$/g, "") });
    buf = [];
  };
  for (const line of String(text ?? "").split("\n")) {
    if (FENCE.test(line)) {
      flush();
      code = !code;
    } else {
      buf.push(line);
    }
  }
  flush();
  return parts;
}

// Long text is folded in the panel (operator 2026-12-22: 長い文章は自動で折りたたむ).
export const FOLD_LINES = 8;
export const FOLD_CHARS = 600;
export const isLong = (text) => {
  const t = String(text ?? "");
  return t.split("\n").length > FOLD_LINES || t.length > FOLD_CHARS;
};

// The line shown while folded: the first non-empty line, clipped, and the size.
export function foldSummary(text) {
  const t = String(text ?? "");
  const first = (t.split("\n").find((l) => l.trim()) || "").trim();
  const head = first.length > 40 ? first.slice(0, 40) + "…" : first;
  return head + "（全 " + t.split("\n").length + " 行・クリックで開く）";
}
