// The chat input box: when Enter sends, and how dictated text is put in.
// Pure functions, no chrome.* and no DOM, so they are unit-tested with plain
// data (composer.test.mjs).

export const COMPOSER_MAX = 20000; // the textarea's maxlength

// Enter sends; Shift+Enter breaks the line. An Enter that confirms a Japanese
// conversion (IME composing; reported as keyCode 229 on some builds) never
// sends. e: a keydown event, or anything shaped like one.
export function sendsOnEnter(e) {
  if (!e || e.key !== "Enter" || e.shiftKey === true) return false;
  return e.isComposing !== true && e.keyCode !== 229;
}

// Puts `text` into `value` in place of the selection [start, end), the way
// typing would. Returns { value, caret }. Never longer than `max`; a text that
// does not fit is cut, the existing text is kept.
export function insertAt(value, start, end, text, max = COMPOSER_MAX) {
  const v = typeof value === "string" ? value : "";
  const add = typeof text === "string" ? text.trim() : "";
  const clamp = (n, fallback) => (Number.isInteger(n) ? Math.min(Math.max(n, 0), v.length) : fallback);
  const a = clamp(start, v.length);
  const b = Math.max(a, clamp(end, a));
  const room = Math.max(0, max - (v.length - (b - a)));
  const put = add.slice(0, room);
  return { value: v.slice(0, a) + put + v.slice(b), caret: a + put.length };
}
