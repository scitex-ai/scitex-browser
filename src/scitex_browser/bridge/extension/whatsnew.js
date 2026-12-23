// What this version changes, in one line of Japanese, for the question that
// asks the owner to load it. The relay reads this line out of the staged
// folder while it hashes it (_pin.py), so what he reads is part of what the
// hash covers. Data only: nothing imports this file, and the text is shown as
// text. Keep the exact form of the line below; `version` must be the
// manifest's (a test holds both).
export const WHATS_NEW = { version: "0.4.17", text: "エージェントの返事を Chrome の通知でお知らせします。止まったページは、自分で開いて続けます。" };
