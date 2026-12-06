// The microphone permission page (mic.html). A side panel cannot always show
// Chrome's "allow the microphone?" question; an ordinary tab of this extension
// can. He opens this page himself, from the link in the side panel, presses
// the button once, and Chrome remembers the answer for this extension.
// The stream is stopped at once: nothing is recorded, kept or sent from here.

const result = document.getElementById("result");

document.getElementById("allow").addEventListener("click", async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    result.textContent = "許可されました。このタブを閉じて、サイドパネルのマイクボタンを押してください。";
  } catch (e) {
    const name = String((e && e.name) || "error").slice(0, 40);
    result.textContent = "許可されませんでした（" + name + "）。アドレスバー左のアイコンからマイクを「許可」にして、もう一度押してください。";
  }
});
