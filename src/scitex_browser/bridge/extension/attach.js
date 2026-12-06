// Image attachments of the panel's chat box: paste, drag-and-drop and a file
// button; small previews with a remove button before sending. The interaction
// follows the agent chat of scitex-hub (image-input.ts, file-drop.ts), written
// here without a build step.
//
// Nothing here sends anything: take() hands the images to sendChat() in
// panel.js, and only the owner's send does that.

import { attachRefusal, IMAGE_ACCEPT } from "./images.js";

const THUMB_PX = 160;

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

// A small JPEG of the image, kept with the chat line. "" when it cannot be drawn.
async function thumbOf(file) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, THUMB_PX / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.7);
  } catch (e) {
    return "";
  }
}

// strip: where previews go. picker: <input type=file>. box: the textarea.
// zone: the element that takes drops. say(text): one line under the box.
export function createAttachments({ strip, picker, box, zone, say }) {
  const held = []; // { file, url, row }
  picker.accept = IMAGE_ACCEPT;

  function remove(item) {
    const i = held.indexOf(item);
    if (i >= 0) held.splice(i, 1);
    URL.revokeObjectURL(item.url);
    item.row.remove();
    strip.hidden = held.length === 0;
  }

  function add(file) {
    const why = attachRefusal(file, held.length);
    if (why) {
      say(why);
      return;
    }
    const item = { file, url: URL.createObjectURL(file), row: document.createElement("span") };
    item.row.className = "thumb";
    const img = document.createElement("img");
    img.src = item.url;
    img.alt = "";
    const x = document.createElement("button");
    x.type = "button";
    x.textContent = "×";
    x.title = "この画像を外す";
    x.addEventListener("click", () => remove(item));
    item.row.append(img, x);
    strip.append(item.row);
    strip.hidden = false;
    held.push(item);
    say("");
  }

  const images = (list) => [...(list || [])].filter((f) => f && String(f.type).startsWith("image/"));

  box.addEventListener("paste", (e) => {
    const files = images([...((e.clipboardData && e.clipboardData.items) || [])].map((i) => (i.kind === "file" ? i.getAsFile() : null)));
    if (!files.length) return; // plain text: the box pastes it as usual
    e.preventDefault();
    files.forEach(add);
  });
  picker.addEventListener("change", () => {
    images(picker.files).forEach(add);
    picker.value = "";
  });
  // A file dropped anywhere in the panel must not navigate the panel away.
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => e.preventDefault());
  zone.addEventListener("dragover", (e) => {
    e.preventDefault();
    zone.classList.add("drop");
  });
  zone.addEventListener("dragleave", (e) => {
    if (!zone.contains(e.relatedTarget)) zone.classList.remove("drop");
  });
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("drop");
    const files = images(e.dataTransfer && e.dataTransfer.files);
    if (!files.length) say("画像ファイルだけ受け取れます");
    files.forEach(add);
  });

  return {
    count: () => held.length,
    // The images as the worker takes them: { base64, thumb }.
    async take() {
      const out = [];
      for (const item of held) out.push({ base64: await readBase64(item.file), thumb: await thumbOf(item.file) });
      return out;
    },
    clear() {
      for (const item of [...held]) remove(item);
    },
  };
}
