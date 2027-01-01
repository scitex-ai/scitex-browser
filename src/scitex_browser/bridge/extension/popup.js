// Observe only window.open calls made during the selected click.
function popupProbe(key, expectedUrl, finish) {
  if (location.href !== expectedUrl) return false;
  if (finish) {
    const probe = window[key];
    if (!probe) return false;
    if (window.open === probe.wrapper) window.open = probe.original;
    delete window[key];
    return probe.blocked;
  }
  const probe = { original: window.open, blocked: false };
  probe.wrapper = function (url, target, features) {
    const child = Reflect.apply(probe.original, this, arguments);
    if (!child && !/\b(?:noopener|noreferrer)\b/i.test(String(features || ""))) probe.blocked = true;
    return child;
  };
  Object.defineProperty(window, key, { value: probe, configurable: true });
  window.open = probe.wrapper;
  setTimeout(() => {
    if (window.open === probe.wrapper) window.open = probe.original;
    if (window[key] === probe) delete window[key];
  }, 2000);
  return true;
}

export async function clickWithPopupCheck(tab, click) {
  const key = "bridge-popup-" + crypto.randomUUID();
  const first = await chrome.scripting.executeScript({
    world: "MAIN", target: { tabId: tab.id }, func: popupProbe, args: [key, tab.url, false],
  }).catch(() => []);
  if (!first[0]?.result || !first[0].documentId) return click();
  let result;
  let blocked;
  try {
    result = await click();
  } finally {
    const reply = await chrome.scripting.executeScript({
      world: "MAIN", target: { tabId: tab.id, documentIds: [first[0].documentId] },
      func: popupProbe, args: [key, tab.url, true],
    }).catch(() => []);
    blocked = reply[0]?.result === true;
  }
  if (blocked) return { ok: false, popupBlocked: true, error: "No file arrived. Chrome blocked the popup." };
  return result;
}
