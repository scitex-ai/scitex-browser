// What this version changes, in one line of Japanese, for the question that
// asks the owner to load it. The relay reads this line out of the staged
// folder while it hashes it (_pin.py), so what he reads is part of what the
// hash covers. Data only: nothing imports this file, and the text is shown as
// text. Keep the exact form of the line below; `version` must be the
// manifest's (a test holds both).
export const WHATS_NEW = { version: "0.4.24", text: "入力に合わせてページの選択肢やボタンが更新されます。入力後に反映を確かめ、フォーム送信を止めたときはお知らせします。" };
