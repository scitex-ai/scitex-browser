// Files in the panel chat: which ones may be sent. Pure functions, no chrome.*
// and no DOM, so every rule is unit-tested with plain data (files.test.mjs).
//
// He drops, pastes or picks a file; it travels panel -> worker -> relay,
// where it is saved for the agent. Images follow images.js. Documents are
// decided here, in the panel and again in the worker, and once more in the
// relay (_files.py), which holds the same rules:
//   - the type is told by the bytes: %PDF- for a PDF; valid UTF-8 without NUL,
//     or Shift_JIS without control characters (Japanese Excel), for text; for Office a ZIP that lists [Content_Types].xml and exactly
//     one of word/, xl/, ppt/;
//   - the file name's extension must be on the list and agree with that;
//   - refused, by name and by content: macro files, HTML, SVG, scripts and
//     programs. Nothing in a file is run, opened, unpacked or previewed;
//   - at most DOC_MAX_BYTES each (images: IMAGE_MAX_BYTES), FILES_MAX a message.
// Every refusal names the file and says why, in his language.

import { sniffImage, base64Bytes, cleanImage, IMAGE_MAX_BYTES, IMAGES_MAX } from "./images.js";

export const DOC_MAX_BYTES = 5 * 1024 * 1024; // as base64 it fits one relay message (8 MiB)
export const FILES_MAX = IMAGES_MAX; // images and documents together
export const NAME_MAX = 80;

const IMAGE_EXT = ["png", "jpg", "jpeg", "webp"];
const DOC_EXT = {
  pdf: "pdf", txt: "text", md: "text", csv: "text", tsv: "text", json: "text", log: "text", yaml: "text", yml: "text",
  docx: "docx", xlsx: "xlsx", pptx: "pptx",
};
export const FILE_ACCEPT = [...IMAGE_EXT, ...Object.keys(DOC_EXT)].map((e) => "." + e).join(",");

const MACRO = ["docm", "dotm", "xlsm", "xltm", "xlam", "xlsb", "pptm", "potm", "ppsm", "ppam", "sldm"];
const OLD_OFFICE = ["doc", "xls", "ppt"];
const MARKUP = ["html", "htm", "xhtml", "mht", "mhtml", "svg", "svgz"];
const PROGRAM = ["exe", "msi", "com", "scr", "dll", "bat", "cmd", "ps1", "vbs", "vbe", "js", "mjs", "jse", "wsf", "hta", "lnk", "reg",
  "jar", "sh", "bash", "py", "pl", "rb", "php", "apk", "dmg", "deb", "rpm", "elf", "so"];

const MB = 1048576;
const WHY = {
  macro: "マクロ付きの Office ファイルは受け取りません",
  old: "古い形式の Office ファイルです。docx・xlsx・pptx で保存し直してください",
  markup: "HTML・SVG は受け取りません",
  program: "プログラムやスクリプトは受け取りません",
  kind: "この種類は受け取れません。送れるのは、画像（PNG・JPEG・WebP）、PDF、テキスト（txt・md・csv・tsv・json・log・yaml）、Office（docx・xlsx・pptx）です",
  empty: "中身が空です",
  unreadable: "読み取れませんでした",
  encoding: "文字コードが UTF-8 でも Shift_JIS でもありません。UTF-8 で保存し直してください",
  mismatch: "名前の拡張子と中身が合いません",
  imageSize: "画像は1枚 " + IMAGE_MAX_BYTES / MB + " MB までです",
  docSize: "書類は1件 " + DOC_MAX_BYTES / MB + " MB までです",
};
export const TOO_MANY = "ファイルは1回に" + FILES_MAX + "件までです";

// The name as it is shown and sent: the last path part, without control or
// text-direction characters, at most NAME_MAX characters, extension kept.
export function cleanName(name) {
  const base = String(name == null ? "" : name).split(/[\\/]/).pop()
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "").trim().replace(/[. ]+$/, "");
  const chars = [...base];
  if (chars.length <= NAME_MAX) return base;
  const ext = extOf(base);
  return chars.slice(0, NAME_MAX - ext.length - 2).join("") + "…" + (ext ? "." + ext : "");
}

export function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ""));
  return m ? m[1].toLowerCase() : "";
}

export function sizeText(bytes) {
  if (!(bytes >= 1024)) return Math.max(0, Number(bytes) || 0) + " B";
  return bytes >= MB ? (bytes / MB).toFixed(1) + " MB" : Math.round(bytes / 1024) + " KB";
}

const asBytes = (b) => (b instanceof Uint8Array ? b : Uint8Array.from(b || []));

// The entry names of a ZIP, from its central directory; null when it is not a
// plain one. Nothing is unpacked.
export function zipNames(bytes) {
  const b = asBytes(bytes);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 22 || v.getUint32(0, true) !== 0x04034b50) return null;
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff) && end < 0; i--) {
    if (v.getUint32(i, true) === 0x06054b50 && i + 22 + v.getUint16(i + 20, true) === b.length) end = i;
  }
  if (end < 0) return null;
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const names = [];
  const text = new TextDecoder("utf-8");
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || v.getUint32(at, true) !== 0x02014b50) return null;
    const len = v.getUint16(at + 28, true);
    if (at + 46 + len > end) return null;
    names.push(text.decode(b.subarray(at + 46, at + 46 + len)));
    at += 46 + len + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return names;
}

const OFFICE = { "word/": "docx", "xl/": "xlsx", "ppt/": "pptx" };

function officeKind(bytes) {
  const names = zipNames(bytes);
  if (!names) return { kind: "", why: WHY.mismatch };
  if (names.some((n) => /(^|\/)vba[^/]*$|(^|\/)macrosheets\//i.test(n))) return { kind: "", why: WHY.macro };
  const dirs = Object.keys(OFFICE).filter((dir) => names.some((n) => n.startsWith(dir)));
  if (!names.includes("[Content_Types].xml") || dirs.length !== 1) return { kind: "", why: WHY.mismatch };
  return { kind: OFFICE[dirs[0]], why: "" };
}

// Text that a program would read as a page, whatever its name says.
const PAGE = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<(?:!doctype\s+(?:html|svg)|(?:html|head|body|script|svg)\b)/i;

// UTF-8 first; then Shift_JIS, where any control character means it is not text.
function decodeText(b) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch { /* not UTF-8 */ }
  try {
    const text = new TextDecoder("shift_jis", { fatal: true }).decode(b);
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}

// bytes: the whole file. Returns { kind: "pdf" | "text" | "docx" | "xlsx" | "pptx" | "", why }.
export function sniffDocument(bytes) {
  const b = asBytes(bytes);
  const starts = (...want) => want.every((x, i) => b[i] === x);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return { kind: "pdf", why: "" };
  if (starts(0x50, 0x4b, 0x03, 0x04)) return officeKind(b);
  if (starts(0x7f, 0x45, 0x4c, 0x46) || (starts(0x4d, 0x5a) && b.includes(0))) return { kind: "", why: WHY.program };
  const text = decodeText(b);
  if (text === null || b.includes(0)) return { kind: "", why: WHY.encoding };
  const head = text.slice(0, 1024);
  if (head.startsWith("#!")) return { kind: "", why: WHY.program };
  if (PAGE.test(head)) return { kind: "", why: WHY.markup };
  return { kind: "text", why: "" };
}

const refuse = (name, why) => ({ ok: false, reason: "「" + (name || "名前のないファイル") + "」は送れません：" + why });

// What the name and the size alone already rule out; "" when the bytes decide.
function early(ext, size) {
  if (MACRO.includes(ext)) return WHY.macro;
  if (OLD_OFFICE.includes(ext)) return WHY.old;
  if (MARKUP.includes(ext)) return WHY.markup;
  if (PROGRAM.includes(ext)) return WHY.program;
  const image = IMAGE_EXT.includes(ext) || ext === "";
  if (!image && !Object.hasOwn(DOC_EXT, ext)) return WHY.kind;
  if (!(size > 0)) return WHY.empty;
  if (size > (image ? IMAGE_MAX_BYTES : DOC_MAX_BYTES)) return image ? WHY.imageSize : WHY.docSize;
  return "";
}

// Before a file is read into memory. "" or the line for him.
export function earlyRefusal(name, size) {
  const n = cleanName(name);
  const why = early(extOf(n), size);
  return why ? refuse(n, why).reason : "";
}

// The decision on one file: its name and all its bytes.
// Returns { ok, group: "image" | "document", kind, name, size } or { ok: false, reason }.
export function checkFile(name, bytes) {
  const n = cleanName(name);
  const ext = extOf(n);
  const size = bytes ? bytes.length : 0;
  const why = early(ext, size);
  if (why) return refuse(n, why);
  const image = sniffImage(bytes);
  if (image) {
    if (ext && !IMAGE_EXT.includes(ext)) return refuse(n, WHY.mismatch);
    return { ok: true, group: "image", kind: image, name: n, size };
  }
  if (!Object.hasOwn(DOC_EXT, ext)) return refuse(n, ext ? WHY.mismatch : WHY.kind);
  const got = sniffDocument(bytes);
  if (!got.kind) return refuse(n, got.why);
  if (got.kind !== DOC_EXT[ext]) return refuse(n, WHY.mismatch);
  return { ok: true, group: "document", kind: got.kind, name: n, size };
}

// In the worker: the whole list of one message, all good or the first reason why not.
// list: [{ base64, thumb, name }] from the panel; decode: base64 -> bytes.
export function cleanFiles(list, decode) {
  if (list == null) return { ok: true, files: [] };
  if (!Array.isArray(list)) return { ok: false, reason: WHY.unreadable };
  if (list.length > FILES_MAX) return { ok: false, reason: TOO_MANY };
  const files = [];
  for (const one of list) {
    const o = one && typeof one === "object" ? one : {};
    const name = cleanName(o.name);
    const size = base64Bytes(o.base64);
    if (size < 1) return refuse(name, WHY.unreadable);
    const soon = earlyRefusal(name, size);
    if (soon) return { ok: false, reason: soon };
    let bytes;
    try {
      bytes = decode(o.base64);
    } catch {
      return refuse(name, WHY.unreadable);
    }
    const r = checkFile(name, bytes);
    if (!r.ok) return r;
    if (r.group === "image") {
      const pic = cleanImage(o, decode);
      if (!pic.ok) return refuse(name, WHY.unreadable);
      files.push({ ...r, base64: pic.base64, thumb: pic.thumb });
    } else {
      files.push({ ...r, base64: o.base64, thumb: "" });
    }
  }
  return { ok: true, files };
}
