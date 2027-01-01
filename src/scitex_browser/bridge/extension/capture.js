// Collect visible slices at the Chrome limit and join them in memory.
import { pageAct } from "./page.js";
import { FIELD_RULES } from "./fields.js";
import { CAPTURE_ORIGIN } from "./guard.js";

const MAX_HEIGHT = 16000;
const MAX_PIXELS = 24_000_000;
const MAX_BYTES = 4 * 1024 * 1024;
const GAP_MS = 550;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let busy = false;
let lastShot = -Infinity;

async function assemble(page, windowId, stillAllowed) {
  let canvas;
  let scale;
  let painted = 0;
  let frames = 0;
  for (;;) {
    await stillAllowed();
    const view = await page("capture-scroll", scale ? painted / scale : 0);
    if (!view || !view.viewport || !view.viewportWidth ||
        view.height > MAX_HEIGHT || view.viewportWidth * view.height > MAX_PIXELS) {
      throw new Error("the page changed or is too large for one PNG");
    }
    await sleep(Math.max(0, GAP_MS - (performance.now() - lastShot)));
    await stillAllowed();
    if (!await page("capture-mask")) throw new Error("could not hide private fields");
    await stillAllowed();
    lastShot = performance.now();
    const uri = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
    await stillAllowed();
    if (!await page("capture-verify")) throw new Error("the page changed while being photographed");
    if (!uri.startsWith("data:image/png;base64,")) throw new Error("Chrome returned an unexpected image");

    const raw = Uint8Array.from(atob(uri.split(",")[1]), (byte) => byte.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([raw], { type: "image/png" }));
    try {
      scale ??= bitmap.width / view.viewportWidth;
      const height = Math.ceil(view.height * scale);
      const top = Math.round(view.top * scale);
      if (bitmap.width * height > MAX_PIXELS || height > MAX_HEIGHT || top > painted + 1 ||
          (canvas && canvas.width !== bitmap.width) || height < painted) {
        throw new Error("the page changed size or is too large for one PNG");
      }
      if (!canvas || canvas.height !== height) {
        const next = new OffscreenCanvas(bitmap.width, height);
        if (canvas) next.getContext("2d").drawImage(canvas, 0, 0);
        canvas = next;
      }
      const overlap = Math.max(0, painted - top);
      const rows = Math.min(bitmap.height - overlap, height - painted);
      if (rows <= 0) throw new Error("the page could not be scrolled");
      canvas.getContext("2d").drawImage(bitmap, 0, overlap, bitmap.width, rows, 0, painted, bitmap.width, rows);
      painted += rows;
      frames += 1;
      if (painted >= height) return { canvas, frames };
    } finally {
      bitmap.close();
    }
  }
}

export async function capturePage(tab, check, inject) {
  if (busy) throw new Error("another page capture is running");
  busy = true;
  const started = performance.now();
  const page = (action, value = "") => inject(tab.id, pageAct, [action, "", value, FIELD_RULES, tab.url]);
  let changed = false;
  let activating = false;
  let previous;
  let window;
  let prepared = false;
  const onActive = ({ tabId, windowId }) => {
    if (windowId !== tab.windowId) return;
    if (activating && tabId === tab.id) activating = false;
    else changed = true;
  };
  const onUpdate = (id, info) => {
    if (id === tab.id && ("url" in info || "groupId" in info || info.status === "loading")) changed = true;
  };
  const onRemove = (id) => { if (id === tab.id) changed = true; };
  const onFocus = (id) => { if (id >= 0 && id !== tab.windowId) changed = true; };
  const listeners = [
    [chrome.tabs.onActivated, onActive], [chrome.tabs.onUpdated, onUpdate],
    [chrome.tabs.onRemoved, onRemove], [chrome.tabs.onDetached, onRemove],
    [chrome.windows.onFocusChanged, onFocus],
  ];
  const active = async () => (await chrome.tabs.query({ windowId: tab.windowId, active: true }))[0];
  const capturePermission = () => chrome.permissions.contains({ origins: [CAPTURE_ORIGIN] });
  const stillAllowed = async () => {
    if (changed || !await capturePermission() || !(await check()) || (await active())?.id !== tab.id || changed) {
      throw new Error("the tab or page changed during capture");
    }
  };
  try {
    if (!await capturePermission()) throw new Error("press 「画面の写しを許可」 in the side panel menu first");
    if (!(await check())) throw new Error("the tab or page changed before capture");
    previous = await active();
    window = await chrome.windows.getLastFocused();
    for (const [event, listener] of listeners) event.addListener(listener);
    if (window?.id !== tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
    if (previous?.id !== tab.id) {
      activating = true;
      await chrome.tabs.update(tab.id, { active: true });
    }
    await stillAllowed();
    prepared = !!await page("capture-start");
    if (!prepared) throw new Error("the page could not be prepared for capture");

    const { canvas, frames } = await assemble(page, tab.windowId, stillAllowed);
    const png = await canvas.convertToBlob({ type: "image/png" });
    await stillAllowed();
    if (png.size > MAX_BYTES) throw new Error("the PNG is too large to save");
    const bytes = new Uint8Array(await png.arrayBuffer());
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 8192) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
    }
    return { name: "page-capture.png", data: btoa(chunks.join("")), frames, seconds: Math.ceil((performance.now() - started) / 1000) };
  } finally {
    try {
      if (prepared) await page("capture-finish").catch(() => {});
      for (const [event, listener] of listeners) event.removeListener(listener);
      if ((await active().catch(() => null))?.id === tab.id && previous && previous.id !== tab.id) {
        await chrome.tabs.update(previous.id, { active: true }).catch(() => {});
      }
      if (!changed && window?.id != null && window.id !== tab.windowId) {
        await chrome.windows.update(window.id, { focused: true }).catch(() => {});
      }
    } finally {
      busy = false;
    }
    if (changed) throw new Error("the tab or page changed during capture");
  }
}
