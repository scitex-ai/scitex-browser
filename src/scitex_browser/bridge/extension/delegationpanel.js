export function delegationPanel({ section, sites, button, active, send, render, onError }) {
  const unchecked = new Set();
  let listed = [];
  let selection = null;
  let pending = false;
  let key = "";
  const paint = () => {
    button.textContent = selection ? "やめる" : "全部任せる";
    button.disabled = pending || (!selection && listed.every((host) => unchecked.has(host)));
    for (const input of sites.querySelectorAll("input")) input.disabled = pending;
  };
  const change = async (message) => {
    if (pending) return;
    pending = true;
    paint();
    try {
      const reply = await send(message);
      if (!reply?.ok) onError(reply?.error || "応答がありません");
      key = "";
      await render();
    } finally {
      pending = false;
      paint();
    }
  };

  button.addEventListener("click", () => change(selection ? { type: "delegate-stop" } : {
    type: "delegate-start", hosts: listed.filter((host) => !unchecked.has(host)),
  }));

  return (state) => {
    if (selection && !state.delegation) unchecked.clear();
    selection = state.delegation || null;
    const selected = selection?.sites || [];
    listed = [...new Set([...(state.delegationSites || []), ...selected])].sort();
    section.hidden = !selection && (!listed.length || !state.connected || !state.access || state.paused || state.expired);
    const left = selection ? Math.max(1, Math.ceil((selection.until - state.now) / 60000)) : null;
    active.textContent = selection ? "任せています（残り " + left + " 分）" : "";
    const current = JSON.stringify([Boolean(selection), listed, selected]);
    if (key !== current) {
      key = current;
      const rows = listed.map((host) => {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = selection ? selected.includes(host) : !unchecked.has(host);
        input.addEventListener("change", () => {
          if (selection) {
            change({ type: "delegate-update", host, enabled: input.checked });
          } else {
            if (input.checked) unchecked.delete(host);
            else unchecked.add(host);
            paint();
          }
        });
        label.append(input, host);
        return label;
      });
      sites.replaceChildren(...rows);
    }
    paint();
  };
}
