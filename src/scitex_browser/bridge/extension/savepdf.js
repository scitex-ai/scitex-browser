// Inspect the actual browser document, including the top-level PDF viewer.
export function pdfSource(page, selector, anyDocument = false) {
  if (location.href.split("#")[0] !== page) return null;
  if (!selector) return document.contentType === "application/pdf" ? page : null;
  const matches = document.querySelectorAll(selector);
  if (matches.length !== 1) return null;
  const control = matches[0].closest("a[href], button, input[type=submit]");
  if (!control?.getClientRects().length) return null;
  const link = control.matches("a[href]");
  const form = control.form;
  const method = (control.getAttribute("formmethod") || form?.method || "").toLowerCase();
  const named = form && Array.from(form.elements).some((item) => item.name && !item.disabled);
  if (!link && (!form || control.disabled || control.type !== "submit" || method !== "get" || named)) return null;
  const url = new URL(link ? control.href : (control.getAttribute("formaction") || form.action), page);
  if (url.origin !== location.origin || url.username || url.password ||
      (!control.hasAttribute("download") && !(anyDocument
        ? /\.(?:pdf|txt|csv|png|jpe?g|webp|docx|xlsx|pptx)$/i.test(url.pathname)
        : url.pathname.toLowerCase().endsWith(".pdf")))) return null;
  if (!link) url.search = ""; // a GET form with no successful controls
  url.hash = "";
  return url.href;
}

const LIMIT = 5 * 1024 * 1024;

export async function readPdf(url, until, anyDocument = false) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), Math.max(0, Math.min(until - Date.now(), 15000)));
  try {
    if (Date.now() >= until) throw new Error("PDF permission ended");
    const response = await fetch(url, {
      credentials: "include", redirect: "error", cache: "no-store", signal: abort.signal,
    });
    const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const supported = mime === "application/pdf" || (anyDocument &&
      /^(?:text\/(?:plain|csv)|image\/(?:png|jpeg|webp)|application\/vnd\.openxmlformats-officedocument\.)/.test(mime || ""));
    if (response.status !== 200 || response.url !== url || !supported) {
      throw new Error(anyDocument ? "the link did not return a supported file" : "the shown address did not return a PDF");
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > LIMIT) throw new Error("PDF exceeds 5 MiB");
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (!anyDocument && new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("invalid PDF");
    const name = new URL(url).pathname.split("/").pop();
    const pieces = [];
    for (let i = 0; i < bytes.length; i += 8192) {
      pieces.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
    }
    return { name, data: btoa(pieces.join("")) };
  } finally {
    abort.abort();
    clearTimeout(timer);
  }
}
