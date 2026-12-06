// Images in the panel chat: what may be sent. Pure functions, no chrome.* and
// no DOM, so every rule is unit-tested with plain data (images.test.mjs).
//
// The owner pastes, drops or picks an image; it travels panel -> worker ->
// relay, where it is saved as a file for the agent. Rules, checked here in
// the worker and again in the relay (_files.py):
//   - PNG, JPEG or WebP only, told by the file's first bytes, never by its
//     name or by the type the page claimed;
//   - at most IMAGE_MAX_BYTES each and IMAGES_MAX per message;
//   - the relay names the file itself; nothing from the image is run, opened
//     or forwarded.

export const IMAGE_MAX_BYTES = 4 * 1024 * 1024; // one image fits one relay message (8 MiB) as base64
export const IMAGES_MAX = 4;
export const THUMB_MAX_CHARS = 40000; // the small preview kept with the chat line
export const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp";

// bytes: the first bytes of the file (Uint8Array or array). "" = not one of ours.
export function sniffImage(bytes) {
  const b = bytes || [];
  const at = (i, ...want) => want.every((v, k) => b[i + k] === v);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  return "";
}

// The byte length a base64 string decodes to; -1 when it is not plain base64.
export function base64Bytes(text) {
  if (typeof text !== "string" || !text || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return -1;
  return (text.length / 4) * 3 - (text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0);
}

const no = (reason) => ({ ok: false, reason });

// image: { base64, thumb } as the panel sent it. head: decodes base64 text to
// bytes (atob in the worker). Returns { ok, kind, base64, thumb, bytes }.
export function cleanImage(image, head) {
  const o = image && typeof image === "object" ? image : {};
  const bytes = base64Bytes(o.base64);
  if (bytes < 12) return no("not an image");
  if (bytes > IMAGE_MAX_BYTES) return no("larger than " + IMAGE_MAX_BYTES / 1048576 + " MB");
  let first;
  try {
    first = head(o.base64.slice(0, 24));
  } catch (e) {
    return no("not an image");
  }
  const kind = sniffImage(first);
  if (!kind) return no("only PNG, JPEG and WebP images can be sent");
  const thumb = typeof o.thumb === "string" && o.thumb.length <= THUMB_MAX_CHARS &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(o.thumb) ? o.thumb : "";
  return { ok: true, kind, base64: o.base64, thumb, bytes };
}

// The whole list of one message: all good, or the first reason why not.
export function cleanImages(list, head) {
  if (list == null) return { ok: true, images: [] };
  if (!Array.isArray(list)) return no("not an image");
  if (list.length > IMAGES_MAX) return no("at most " + IMAGES_MAX + " images per message");
  const images = [];
  for (const one of list) {
    const r = cleanImage(one, head);
    if (!r.ok) return r;
    images.push(r);
  }
  return { ok: true, images };
}

// Why a file the owner chose is not taken; "" when it can be.
export function attachRefusal(file, held) {
  if (held >= IMAGES_MAX) return "画像は1回に" + IMAGES_MAX + "枚までです";
  if (!file || !IMAGE_ACCEPT.split(",").includes(file.type)) return "PNG・JPEG・WebP の画像だけ送れます";
  if (!(file.size > 0 && file.size <= IMAGE_MAX_BYTES)) return "画像は1枚 " + IMAGE_MAX_BYTES / 1048576 + " MB までです";
  return "";
}

// The chat lives in chrome.storage.session (10 MB in all): only the newest
// THUMB_LINES lines keep their previews; older ones say how many images.
export const THUMB_LINES = 20;
export function keepThumbs(chat) {
  let left = THUMB_LINES;
  const out = [];
  for (const m of [...(Array.isArray(chat) ? chat : [])].reverse()) {
    if (m && Array.isArray(m.thumbs) && left-- <= 0) {
      const { thumbs, ...rest } = m;
      out.push(rest);
    } else {
      out.push(m);
    }
  }
  return out.reverse();
}
