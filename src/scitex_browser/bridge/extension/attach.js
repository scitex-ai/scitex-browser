// Attachments of the panel's chat box: paste, drag-and-drop and a file button.
// An image shows as a small preview, a document as its name and size (never
// its content), each with a remove button before sending. The interaction
// follows the agent chat of scitex-hub (image-input.ts, file-drop.ts), written
// here without a build step.
//
// Nothing here sends anything: take() hands the files to sendChat() in
// panel.js, and only the owner's send does that.

import { checkFile, earlyRefusal, sizeText, FILE_ACCEPT, FILES_MAX, TOO_MANY } from "./files.js";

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
// zone: the element that takes drops. say(text): the line under the box.
export function createAttachments({ strip, picker, box, zone, say }) {
  const held = []; // { file, name, url, row }; url: a preview, images only
  let reading = Promise.resolve(); // files are read and checked one after another
  let waiting = 0;
  picker.accept = FILE_ACCEPT;

  function remove(item) {
    const i = held.indexOf(item);
    if (i >= 0) held.splice(i, 1);
    if (item.url) URL.revokeObjectURL(item.url);
    item.row.remove();
    strip.hidden = held.length === 0;
  }

  // Puts one file into the strip; returns the line that says why not, or "".
  async function add(file) {
    if (held.length >= FILES_MAX) return TOO_MANY;
    const soon = earlyRefusal(file.name, file.size);
    if (soon) return soon;
    // The bytes decide what it is, never the type the system claims.
    const checked = checkFile(file.name, new Uint8Array(await file.arrayBuffer()));
    if (!checked.ok) return checked.reason;
    const image = checked.group === "image";
    const item = { file, name: checked.name, url: image ? URL.createObjectURL(file) : "", row: document.createElement("span") };
    item.row.className = image ? "thumb" : "doc";
    const shown = document.createElement(image ? "img" : "span");
    if (image) {
      shown.src = item.url;
      shown.alt = "";
    } else {
      shown.textContent = checked.name + "（" + sizeText(checked.size) + "）";
    }
    const x = document.createElement("button");
    x.type = "button";
    x.textContent = "×";
    x.title = "このファイルを外す";
    x.addEventListener("click", () => remove(item));
    item.row.append(shown, x);
    strip.append(item.row);
    strip.hidden = false;
    held.push(item);
    return "";
  }

  // All files of one drop, paste or choice. Every refused one is named.
  function addAll(files) {
    waiting++;
    reading = reading.then(async () => {
      const refused = [];
      for (const file of files) {
        const why = await add(file).catch(() => "「" + file.name + "」を読み取れませんでした");
        if (why && !refused.includes(why)) refused.push(why);
      }
      waiting--;
      say(refused.join("\n"));
    });
  }

  const present = (list) => [...(list || [])].filter(Boolean);

  box.addEventListener("paste", (e) => {
    const files = present([...((e.clipboardData && e.clipboardData.items) || [])].map((i) => (i.kind === "file" ? i.getAsFile() : null)));
    if (!files.length) return; // plain text: the box pastes it as usual
    e.preventDefault();
    addAll(files);
  });
  picker.addEventListener("change", () => {
    addAll(present(picker.files));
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
    const files = present(e.dataTransfer && e.dataTransfer.files);
    if (files.length) addAll(files);
    else say("ファイルをドロップしてください");
  });

  return {
    count: () => held.length + waiting,
    // The files as the worker takes them: { base64, thumb, name }.
    async take() {
      await reading;
      const out = [];
      for (const item of held) out.push({ base64: await readBase64(item.file), thumb: item.url ? await thumbOf(item.file) : "", name: item.name });
      return out;
    },
    clear() {
      for (const item of [...held]) remove(item);
    },
  };
}
