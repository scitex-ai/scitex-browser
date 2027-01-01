// Runs in the page world because the site's handlers use its form prototype.
function formHold(key, expectedUrl, finish) {
  if (finish) return window[key]?.finish() ?? null;
  if (location.href !== expectedUrl || Object.hasOwn(window, key)) return false;
  const proto = HTMLFormElement.prototype;
  const methods = new Map();
  let active = false;
  let blocked = false;
  const stop = (event) => {
    if (!active) return;
    blocked = true;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const start = (event) => {
    if (
      location.href !== expectedUrl ||
      active ||
      [...methods].some(([name, method]) => proto[name] !== method.wrapper)
    )
      return;
    active = true;
    event.preventDefault();
  };
  const timer = setTimeout(cleanup, 3000);
  function cleanup() {
    active = false;
    clearTimeout(timer);
    document.removeEventListener(key, start, true);
    window.removeEventListener("submit", stop, true);
    for (const [name, { original, wrapper }] of methods) {
      if (Object.getOwnPropertyDescriptor(proto, name)?.value === wrapper) {
        Object.defineProperty(proto, name, original);
      }
    }
    delete window[key];
  }

  try {
    for (const name of ["submit", "requestSubmit"]) {
      const original = Object.getOwnPropertyDescriptor(proto, name);
      if (typeof original?.value !== "function")
        throw new Error("form method unavailable");
      const wrapper = function (...args) {
        if (!active) return Reflect.apply(original.value, this, args);
        blocked = true;
      };
      Object.defineProperty(proto, name, { ...original, value: wrapper });
      methods.set(name, { original, wrapper });
    }
    document.addEventListener(key, start, true);
    window.addEventListener("submit", stop, true);
    Object.defineProperty(window, key, {
      configurable: true,
      value: {
        finish() {
          const result = { active, blocked };
          cleanup();
          return result;
        },
      },
    });
    return true;
  } catch {
    cleanup();
    return false;
  }
}

export async function editWithFormHold(tab, edit, stillAllowed) {
  const key = "scitex-form-" + crypto.randomUUID();
  const [arm] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    func: formHold,
    args: [key, tab.url, false],
  });
  if (!arm?.result || !arm.documentId) {
    return {
      ok: false,
      error: "could not hold form submissions; the field was not edited",
    };
  }
  const target = { tabId: tab.id, documentIds: [arm.documentId] };
  let result;
  let status;
  try {
    if (!(await stillAllowed()))
      return {
        ok: false,
        error: "the page permission changed before the edit",
      };
    const [reply] = await chrome.scripting.executeScript({
      target,
      world: "ISOLATED",
      func: edit.func,
      args: [...edit.args, key],
    });
    result = reply?.result;
  } finally {
    const [reply] = await chrome.scripting
      .executeScript({
        target,
        world: "MAIN",
        func: formHold,
        args: [key, tab.url, true],
      })
      .catch(() => []);
    status = reply?.result;
  }
  if (status?.blocked || result?.blocked) {
    return {
      ok: false,
      error:
        "the page wanted to send; the operator must press the submit button",
    };
  }
  if (!result?.ok) return result;
  if (result.held && !status?.active)
    return {
      ok: false,
      error: "could not confirm the form stayed held during the edit",
    };
  return result;
}
